import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, eq, gte, isNull } from "drizzle-orm";
import { config, isInstagramLive } from "../config.ts";
import { db } from "../db/index.ts";
import { auditLog, channels, conversations, customers, escalations, igComments, messages } from "../db/schema.ts";
import { isAutomationPaused } from "../lib/conversation.ts";
import { AppError } from "../lib/errors.ts";
import { logger } from "../lib/logger.ts";
import { enqueueProcessMessage } from "../queue/enqueue.ts";
import { enqueueProcessIgComment } from "../queue/enqueueIgComment.ts";
import { applyWhatsAppStatus } from "../services/deliveryReceipts.ts";
import { handleOptKeyword } from "../services/optOut.ts";
import {
  extractWhatsAppMedia,
  fetchInstagramInboundMedia,
  fetchWhatsAppInboundMedia,
  type InboundMediaKind,
} from "../services/meta/inboundMedia.ts";
import {
  fetchInstagramDisplayName,
  type IgMedia,
  INSTAGRAM_MAX_TEXT_BYTES,
  fetchCommenterProfilePic,
  listRecentMedia,
  splitInstagramText,
} from "../services/meta/instagram.ts";
import { emitConversationUpdated, emitEscalationNew, emitIgCommentNew, emitMessageNew } from "../realtime/events.ts";
import { notifyEscalation } from "../services/notify.ts";
import {
  digitsOnly,
  isWebhookRequestAuthorized,
  validateSignature,
  verifyHandshake,
} from "../services/meta/webhook.ts";

// Kept for backwards compatibility with existing imports.
export { validateSignature };

declare module "fastify" {
  interface FastifyRequest {
    /** Raw request bytes, captured only inside the webhook route scope. */
    rawBody?: Buffer;
  }
}

type ChannelType = "whatsapp" | "instagram";

const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Never log message text outside development; log its length instead. */
function textForLog(text: string): Record<string, unknown> {
  return config.NODE_ENV === "development" ? { text } : { textLength: text.length };
}

async function findChannel(type: ChannelType) {
  const [chan] = await db
    .select()
    .from(channels)
    .where(and(eq(channels.businessId, config.BUSINESS_ID), eq(channels.type, type)));
  return chan;
}

async function findOrCreateChannel(type: ChannelType, identifier: string) {
  const existing = await findChannel(type);
  if (existing) return existing;
  const [created] = await db
    .insert(channels)
    .values({ businessId: config.BUSINESS_ID, type, identifier, status: "active" })
    .onConflictDoNothing()
    .returning();
  return created ?? (await findChannel(type));
}

async function findCustomer(channelId: string, handleOrPhone: string) {
  const [customer] = await db
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.businessId, config.BUSINESS_ID),
        eq(customers.channelId, channelId),
        eq(customers.handleOrPhone, handleOrPhone),
      ),
    );
  return customer;
}

async function findConversation(customerId: string) {
  const [conv] = await db
    .select()
    .from(conversations)
    .where(
      and(eq(conversations.businessId, config.BUSINESS_ID), eq(conversations.customerId, customerId)),
    );
  return conv;
}

interface InboundCustomerMessage {
  channelType: ChannelType;
  channelIdentifier: string;
  handleOrPhone: string;
  customerName: string;
  text: string;
  /** Permanent (Cloudinary) URLs for any photo/video/audio/document sent with the message. */
  mediaUrls?: string[] | undefined;
  /**
   * True when the message had a media attachment but it could not be downloaded.
   * The message will be stored with a note in the content and escalated without
   * calling the AI pipeline.
   */
  mediaFailed?: boolean | undefined;
  metaMessageId: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/** A normal customer message: store it, bump the 24h window and queue AI processing. */
async function handleCustomerMessage(m: InboundCustomerMessage): Promise<void> {
  const chan = await findOrCreateChannel(m.channelType, m.channelIdentifier);
  if (!chan) throw new Error("Could not resolve channel");

  let customer = await findCustomer(chan.id, m.handleOrPhone);
  if (!customer) {
    const [inserted] = await db
      .insert(customers)
      .values({
        businessId: config.BUSINESS_ID,
        channelId: chan.id,
        name: m.customerName,
        handleOrPhone: m.handleOrPhone,
      })
      .onConflictDoNothing()
      .returning();
    customer = inserted ?? (await findCustomer(chan.id, m.handleOrPhone));
  }
  if (!customer) throw new Error("Could not resolve customer");

  // Instagram webhooks only carry the sender's id; look up their name/@username and
  // profile picture. Name is fetched once; picture is always refreshed because
  // Instagram CDN URLs expire after ~24 hours.
  if (m.channelType === "instagram" && isInstagramLive(config)) {
    const needsName = !customer.name || customer.name === customer.handleOrPhone;

    const [displayName, profilePicUrl] = await Promise.all([
      needsName ? fetchInstagramDisplayName(m.handleOrPhone).catch(() => null) : Promise.resolve(null),
      fetchCommenterProfilePic(m.handleOrPhone, config.BUSINESS_ID).catch(() => null),
    ]);

    const updates: Record<string, unknown> = {};
    if (displayName) updates.name = displayName;
    if (profilePicUrl) updates.profilePicUrl = profilePicUrl;

    if (Object.keys(updates).length > 0) {
      const [updated] = await db
        .update(customers)
        .set(updates)
        .where(eq(customers.id, customer.id))
        .returning();
      if (updated) customer = updated;
    }
  }

  const now = new Date();
  const windowClosesAt = new Date(now.getTime() + WINDOW_MS);

  let conv = await findConversation(customer.id);
  const isNewConv = !conv;
  if (!conv) {
    const [insertedConv] = await db
      .insert(conversations)
      .values({
        businessId: config.BUSINESS_ID,
        customerId: customer.id,
        channelId: chan.id,
        state: "ai_active",
        lastCustomerMessageAt: now,
        lastMessageAt: now,
        windowClosesAt,
      })
      .onConflictDoNothing()
      .returning();
    conv = insertedConv ?? (await findConversation(customer.id));
  }
  if (!conv) throw new Error("Could not resolve conversation");

  // When the media attachment could not be downloaded, annotate the content and
  // set the mediaFailed flag in metadata so the inbox can render an indicator.
  const storedContent = m.mediaFailed
    ? (m.text ? `${m.text}\n[Photo could not be downloaded]` : "[Photo could not be downloaded]")
    : m.text;
  const storedMetadata = m.mediaFailed ? { ...(m.metadata ?? {}), mediaFailed: true } : (m.metadata ?? {});

  // Duplicate prevention: the unique index on meta_message_id makes this atomic.
  const [inserted] = await db
    .insert(messages)
    .values({
      conversationId: conv.id,
      businessId: config.BUSINESS_ID,
      direction: "inbound",
      senderType: "customer",
      content: storedContent,
      mediaUrls: m.mediaUrls ?? [],
      metaMessageId: m.metaMessageId,
      deliveryStatus: "delivered",
      metadata: storedMetadata,
    })
    .onConflictDoNothing()
    .returning();

  if (!inserted) {
    logger.info({ metaMessageId: m.metaMessageId }, "Duplicate Meta message ignored");
    // Re-queue AI processing if the conversation is still ai_active — the original
    // job may have been dropped before it ran (e.g. worker restart mid-flight).
    if (conv.state === "ai_active") {
      await enqueueProcessMessage({ conversationId: conv.id, businessId: config.BUSINESS_ID });
    }
    return;
  }

  if (!isNewConv) {
    await db
      .update(conversations)
      .set({ lastCustomerMessageAt: now, lastMessageAt: now, windowClosesAt })
      .where(eq(conversations.id, conv.id));
  }

  logger.info(
    { metaMessageId: m.metaMessageId, messageId: inserted.id, conversationId: conv.id, ...textForLog(m.text) },
    "Stored inbound customer message",
  );
  emitMessageNew(inserted);

  // STOP / START: update the opt-out flag and acknowledge; never sent to the AI.
  const optAction = await handleOptKeyword({
    businessId: config.BUSINESS_ID,
    customer,
    conversationId: conv.id,
    channelType: m.channelType,
    recipient: m.handleOrPhone,
    text: m.text,
    messageId: inserted.id,
  });
  if (optAction) {
    logger.info({ messageId: inserted.id, conversationId: conv.id, optAction }, "Opt keyword handled; AI skipped");
    return;
  }

  // When media download failed, escalate directly without calling the AI pipeline.
  // The AI cannot act on a photo it never saw, and asking the customer to resend
  // before a human reviews is a poor experience.
  if (m.mediaFailed && conv.state === "ai_active") {
    if (await isAutomationPaused(config.BUSINESS_ID)) {
      logger.info({ conversationId: conv.id }, "Media failure escalation skipped: automation paused");
    } else {
      const customerDisplayName = m.customerName || m.handleOrPhone;
      await escalateMediaFailed({
        businessId: config.BUSINESS_ID,
        conversationId: conv.id,
        convTag: conv.tag ?? null,
        customerName: customerDisplayName,
        lastMessage: storedContent,
        messageId: inserted.id,
      });
    }
    return;
  }

  // The job re-checks state and the pause switch before doing anything.
  if (conv.state === "ai_active") {
    await enqueueProcessMessage({ conversationId: conv.id, businessId: config.BUSINESS_ID });
  }
}

/** How far back an echo is matched against our own recent outbound messages. */
const OWN_ECHO_LOOKBACK_MS = 10 * 60 * 1000;

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } } | undefined;
  return e?.code === "23505" || e?.cause?.code === "23505";
};

/**
 * Meta echoes every message the business account sends, including the ones WE
 * sent through the API (AI auto-replies, dashboard replies, acknowledgements).
 * Those are normally de-duplicated by meta_message_id, but the echo can arrive
 * before the send call returns and the id is stored. So an echo whose text
 * equals one of our recent, still-queued outbound messages in this
 * conversation (or one part of a reply we split into several Instagram
 * messages) is treated as our own send:
 * the id is attached to that row if it has none yet, and nothing else happens
 * (no owner message, no owner_handling).
 */
async function claimOwnOutboundEcho(conversationId: string, text: string, metaMessageId: string | undefined): Promise<boolean> {
  const since = new Date(Date.now() - OWN_ECHO_LOOKBACK_MS);
  const rows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      content: messages.content,
      mediaUrls: messages.mediaUrls,
      metadata: messages.metadata,
      metaMessageId: messages.metaMessageId,
      deliveryStatus: messages.deliveryStatus,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, "outbound"),
        gte(messages.createdAt, since),
      ),
    );

  // 1. If this exact metaMessageId was already recorded on an outbound message,
  // it is unequivocally our own send. Ignore the echo.
  if (metaMessageId && rows.some((r) => r.metaMessageId === metaMessageId)) {
    logger.info({ metaMessageId, conversationId }, "Echo of our own outbound message already recorded; ignored");
    return true;
  }

  const cleanText = text.trim();

  // 2. Text-based match for an in-flight send that hasn't saved metaMessageId yet
  if (cleanText) {
    const isOwnText = (r: (typeof rows)[number]): boolean => {
      if (r.direction !== "outbound") return false;
      if (!(r.createdAt instanceof Date) || r.createdAt < since) return false;
      // Still in flight: the send has not returned (and stored its id) yet.
      if (typeof r.content === "string" && r.content === text && r.deliveryStatus === "queued" && !r.metaMessageId) {
        return true;
      }
      // One part of a long reply that was split into several Instagram messages.
      return (
        typeof r.content === "string" &&
        Buffer.byteLength(r.content, "utf8") > INSTAGRAM_MAX_TEXT_BYTES &&
        splitInstagramText(r.content).includes(text)
      );
    };

    const own = rows
      .filter(isOwnText)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))[0];

    if (own) {
      if (!own.metaMessageId && metaMessageId) {
        try {
          await db
            .update(messages)
            .set({ metaMessageId, deliveryStatus: "sent" })
            .where(and(eq(messages.id, own.id), isNull(messages.metaMessageId)));
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
      logger.info({ metaMessageId, messageId: own.id, conversationId }, "Echo of our own outbound text message claimed");
      return true;
    }
  }

  // 3. Media / Catalogue echo: echo has no text, or text is empty
  if (!cleanText) {
    // 3a. Check if there is an in-flight queued outbound message with media or catalogue share
    const isOwnMediaQueued = (r: (typeof rows)[number]): boolean => {
      if (r.direction !== "outbound") return false;
      if (!(r.createdAt instanceof Date) || r.createdAt < since) return false;
      if (r.deliveryStatus !== "queued" || r.metaMessageId) return false;
      const hasMedia = Array.isArray(r.mediaUrls) && r.mediaUrls.length > 0;
      const isCatalogue = Boolean(
        r.metadata && typeof r.metadata === "object" && (r.metadata as Record<string, unknown>).kind === "catalogue_share",
      );
      return hasMedia || isCatalogue;
    };

    const queuedMediaMsg = rows
      .filter(isOwnMediaQueued)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))[0];

    if (queuedMediaMsg) {
      if (!queuedMediaMsg.metaMessageId && metaMessageId) {
        try {
          await db
            .update(messages)
            .set({ metaMessageId, deliveryStatus: "sent" })
            .where(and(eq(messages.id, queuedMediaMsg.id), isNull(messages.metaMessageId)));
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
      logger.info(
        { metaMessageId, messageId: queuedMediaMsg.id, conversationId },
        "Echo of our own outbound media message claimed",
      );
      return true;
    }

    // 3b. Secondary media echo check:
    // If our system sent an outbound media message or catalogue card in the last 60 seconds,
    // any text-less echo arriving in this window is Meta's secondary attachment echo.
    const recentMediaOutbound = rows.find((r) => {
      if (!(r.createdAt instanceof Date)) return false;
      const ageMs = Date.now() - r.createdAt.getTime();
      if (ageMs > 60_000) return false;
      const hasMedia = Array.isArray(r.mediaUrls) && r.mediaUrls.length > 0;
      const isCatalogue = Boolean(
        r.metadata && typeof r.metadata === "object" && (r.metadata as Record<string, unknown>).kind === "catalogue_share",
      );
      return hasMedia || isCatalogue;
    });

    if (recentMediaOutbound) {
      logger.info(
        { metaMessageId, recentMessageId: recentMediaOutbound.id, conversationId },
        "Secondary media echo of our own recent outbound send ignored",
      );
      return true;
    }
  }

  return false;
}

interface EchoMessage {
  channelType: ChannelType;
  recipientHandle: string | undefined;
  text: string;
  metaMessageId: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/**
 * The business replied from its own phone/app. Attach the message to the
 * recipient customer's existing conversation and hand it to the owner.
 * Never creates customers, never bumps the customer window, never queues AI.
 */
async function handleEcho(m: EchoMessage): Promise<void> {
  const logCtx = { metaMessageId: m.metaMessageId, channel: m.channelType };
  if (!m.recipientHandle) {
    logger.warn(logCtx, "Echo without recipient ignored");
    return;
  }

  const chan = await findChannel(m.channelType);
  const customer = chan ? await findCustomer(chan.id, m.recipientHandle) : undefined;
  const conv = customer ? await findConversation(customer.id) : undefined;
  if (!conv) {
    logger.warn(logCtx, "Echo for unknown customer/conversation ignored");
    return;
  }

  // Our own API send coming back: never an owner takeover.
  if (await claimOwnOutboundEcho(conv.id, m.text, m.metaMessageId)) return;

  // Never insert an empty text echo as an owner message
  if (!m.text || !m.text.trim()) {
    logger.info(logCtx, "Echo with empty text ignored (not an owner reply)");
    return;
  }

  const [inserted] = await db
    .insert(messages)
    .values({
      conversationId: conv.id,
      businessId: config.BUSINESS_ID,
      // An echo is our own message coming back from Meta. Unclaimed by
      // claimOwnOutboundEcho, it is the owner replying from the Instagram/
      // WhatsApp app, so it belongs on the outbound side of the inbox.
      direction: "outbound",
      senderType: "owner",
      content: m.text,
      metaMessageId: m.metaMessageId,
      deliveryStatus: "delivered",
      metadata: { echo: true },
    })
    .onConflictDoNothing()
    .returning();

  if (!inserted) {
    logger.info(logCtx, "Duplicate Meta echo ignored");
    return;
  }

  emitMessageNew(inserted);

  // One update bumps the inbox sort key and, if needed, hands the conversation to the owner.
  const stateChanged = conv.state !== "owner_handling";
  await db
    .update(conversations)
    .set({ lastMessageAt: new Date(), ...(stateChanged ? { state: "owner_handling" as const } : {}) })
    .where(eq(conversations.id, conv.id));

  if (stateChanged) {
    await db.insert(auditLog).values({
      businessId: config.BUSINESS_ID,
      actorId: null,
      actorType: "system",
      action: "state_changed",
      conversationId: conv.id,
      details: { from: conv.state, to: "owner_handling", reason: "echo", messageId: inserted.id },
    });
    emitConversationUpdated(config.BUSINESS_ID, { conversationId: conv.id, state: "owner_handling", tag: conv.tag ?? null });
  }

  logger.info(
    { ...logCtx, messageId: inserted.id, conversationId: conv.id, ...textForLog(m.text) },
    "Stored owner echo; conversation handed to owner",
  );
}

function resolveProductName(slug: string, rawTitle?: string): string {
  // If rawTitle is present and does not match standard action button titles, use it.
  const isButtonTitle =
    Boolean(rawTitle) &&
    (/sizes?\s*&?\s*price/i.test(rawTitle!) ||
      /customiz/i.test(rawTitle!) ||
      /book\s*\/?\s*order/i.test(rawTitle!) ||
      /enquir/i.test(rawTitle!));

  if (rawTitle && !isButtonTitle && rawTitle.trim().length > 0) {
    return rawTitle.trim();
  }

  // Convert slug (e.g. "ocean-resin-wall-clock" or "resin-clock-12in") to clean Title Case
  return slug
    .split(/[-_]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function parseProductAction(
  actionId: string,
  rawTitle?: string,
): { text: string; metadata: Record<string, unknown> } | null {
  if (actionId.startsWith("action:enquire:")) {
    const rawSlug = actionId.slice("action:enquire:".length);
    const slug = rawSlug.split(":")[0] || rawSlug;
    const prodName = resolveProductName(slug, rawTitle);
    return {
      text: `Hi, I'm interested in the ${prodName}. Could you share the available sizes, prices, colors, and customization options?`,
      metadata: { kind: "product_enquiry", intent: "product_info", slug, productName: prodName },
    };
  }
  if (actionId.startsWith("action:sizes:")) {
    const slug = actionId.slice("action:sizes:".length);
    const prodName = resolveProductName(slug, rawTitle);
    return {
      text: `What are the sizes and prices available for the ${prodName}?`,
      metadata: { kind: "product_enquiry", intent: "price", slug, productName: prodName },
    };
  }
  if (actionId.startsWith("action:custom:")) {
    const slug = actionId.slice("action:custom:".length);
    const prodName = resolveProductName(slug, rawTitle);
    return {
      text: `What are the customization options available for the ${prodName}?`,
      metadata: { kind: "product_enquiry", intent: "custom_order", slug, productName: prodName },
    };
  }
  if (actionId.startsWith("action:order:")) {
    const slug = actionId.slice("action:order:".length);
    const prodName = resolveProductName(slug, rawTitle);
    return {
      text: `I'd like to book/place an order for the ${prodName}. How do I proceed?`,
      metadata: { kind: "product_enquiry", intent: "order", slug, productName: prodName },
    };
  }
  if (actionId.startsWith("enquire:")) {
    const slug = actionId.slice("enquire:".length);
    const prodName = resolveProductName(slug, rawTitle);
    return {
      text: `Hi! Could you share more details about the ${prodName}?`,
      metadata: { kind: "product_enquiry", slug, productName: prodName },
    };
  }
  return null;
}

async function processWhatsApp(body: any): Promise<void> {
  for (const entry of body.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      const contacts: any[] = Array.isArray(value.contacts) ? value.contacts : [];
      const metadata = value.metadata ?? {};
      const businessPhoneId: string | undefined = metadata.phone_number_id;
      const businessDigits = digitsOnly(metadata.display_phone_number);

      const incoming: any[] = Array.isArray(value.messages) ? value.messages : [];
      // Coexistence / SMB app echoes arrive in a separate array and are always business-sent.
      const echoes: any[] = Array.isArray(value.message_echoes) ? value.message_echoes : [];

      // Delivery/read receipts for messages we sent (broadcasts, replies). Forward-only.
      const statuses: any[] = Array.isArray(value.statuses) ? value.statuses : [];
      for (const status of statuses) {
        try {
          await applyWhatsAppStatus(status);
        } catch (err) {
          logger.error({ err, metaMessageId: status?.id }, "Failed to apply WhatsApp status");
        }
      }

      const items = [
        ...incoming.map((msg) => ({ msg, forcedEcho: false })),
        ...echoes.map((msg) => ({ msg, forcedEcho: true })),
      ];

      for (const { msg, forcedEcho } of items) {
        const metaMessageId: string | undefined = msg?.id;
        try {
          const from: string = typeof msg?.from === "string" ? msg.from : "";
          let text: string = msg?.text?.body || msg?.caption || msg?.image?.caption || "";
          let metadata: Record<string, unknown> | undefined = undefined;

          // Interactive WhatsApp reply (buttons, lists, etc.)
          if (msg?.type === "interactive" && msg?.interactive) {
            const interactive = msg.interactive;
            let replyId = "";
            let replyTitle = "";
            if (interactive.type === "button_reply" && interactive.button_reply) {
              replyId = String(interactive.button_reply.id || "");
              replyTitle = String(interactive.button_reply.title || "");
            } else if (interactive.type === "list_reply" && interactive.list_reply) {
              replyId = String(interactive.list_reply.id || "");
              replyTitle = String(interactive.list_reply.title || "");
            }

            const parsedAction = parseProductAction(replyId, replyTitle);
            if (parsedAction) {
              text = parsedAction.text;
              metadata = parsedAction.metadata;
            } else if (replyTitle) {
              text = replyTitle;
            }
          }

          const isEcho =
            forcedEcho ||
            (businessDigits !== "" && digitsOnly(from) === businessDigits) ||
            (from !== "" && (from === config.WHATSAPP_PHONE_NUMBER_ID || from === businessPhoneId));

          if (isEcho) {
            const recipient: string | undefined =
              msg?.to ?? msg?.recipient_id ?? (contacts.length === 1 ? contacts[0]?.wa_id : undefined);
            await handleEcho({ channelType: "whatsapp", recipientHandle: recipient, text, metaMessageId });
            continue;
          }

          if (!from) {
            logger.warn({ metaMessageId }, "WhatsApp message without sender ignored");
            continue;
          }

          // Photos, voice notes and documents: pull the bytes from Meta and keep a
          // permanent copy. Media that cannot be fetched must never cost us the message.
          const mediaRef = extractWhatsAppMedia(msg);
          let mediaUrls: string[] = [];
          let mediaKinds: InboundMediaKind[] = [];
          let mediaFailed = false;
          if (mediaRef) {
            if (!text) {
              const caption = msg?.[mediaRef.kind]?.caption;
              if (typeof caption === "string") text = caption;
            }
            try {
              const media = await fetchWhatsAppInboundMedia({
                businessId: config.BUSINESS_ID,
                media: [mediaRef],
              });
              mediaUrls = media.urls;
              mediaKinds = media.kinds;
              mediaFailed = media.failed;
            } catch (mediaErr) {
              logger.error({ mediaErr, metaMessageId }, "Inbound WhatsApp media failed; storing the message without it");
              mediaFailed = true;
            }
          }

          const contact = contacts.find((c: any) => c?.wa_id === from);
          await handleCustomerMessage({
            channelType: "whatsapp",
            channelIdentifier: businessPhoneId || config.WHATSAPP_PHONE_NUMBER_ID || "whatsapp-main",
            handleOrPhone: from,
            customerName: contact?.profile?.name || from,
            text,
            mediaUrls,
            mediaFailed: mediaFailed || undefined,
            metaMessageId,
            metadata: mediaKinds.length > 0 ? { ...(metadata ?? {}), mediaTypes: mediaKinds } : metadata,
          });
        } catch (err) {
          logger.error({ err, metaMessageId }, "Failed to process WhatsApp message");
        }
      }
    }
  }
}

async function processInstagram(body: any): Promise<void> {
  for (const entry of body.entry ?? []) {
    const accountId: string | undefined = config.INSTAGRAM_ACCOUNT_ID || entry?.id;
    for (const event of entry?.messaging ?? []) {
      const message = event?.message;
      const postback = event?.postback;
      if (!message && !postback) continue; // reads, deliveries, reactions etc.
      const metaMessageId: string | undefined = message?.mid || postback?.mid;
      try {
        const senderId: string | undefined = event?.sender?.id;
        const recipientId: string | undefined = event?.recipient?.id;
        let text: string = typeof message?.text === "string" ? message.text : "";
        let metadata: Record<string, unknown> | undefined = undefined;

        if (postback) {
          const payload = typeof postback.payload === "string" ? postback.payload : "";
          const title = typeof postback.title === "string" ? postback.title : "";
          const parsedAction = parseProductAction(payload, title);
          if (parsedAction) {
            text = parsedAction.text;
            metadata = parsedAction.metadata;
          } else {
            text = title || payload || "Enquiry";
          }
        } else if (message?.quick_reply) {
          const payload = typeof message.quick_reply.payload === "string" ? message.quick_reply.payload : "";
          const parsedAction = parseProductAction(payload, text);
          if (parsedAction) {
            text = parsedAction.text;
            metadata = parsedAction.metadata;
          }
        }

        const isEcho = message?.is_echo === true || (!!accountId && senderId === accountId);

        if (isEcho) {
          await handleEcho({ channelType: "instagram", recipientHandle: recipientId, text, metaMessageId });
          continue;
        }

        if (!senderId) {
          logger.warn({ metaMessageId }, "Instagram message without sender ignored");
          continue;
        }

        // Instagram attachment URLs expire, so the bytes are copied to our own
        // storage before the message row is written.
        const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
        let media: { urls: string[]; kinds: InboundMediaKind[]; failed: boolean } = { urls: [], kinds: [], failed: false };
        if (attachments.length > 0) {
          try {
            media = await fetchInstagramInboundMedia({ businessId: config.BUSINESS_ID, attachments });
          } catch (mediaErr) {
            logger.error({ mediaErr, metaMessageId }, "Inbound Instagram media failed; storing the message without it");
            media = { urls: [], kinds: [], failed: true };
          }
        }

        await handleCustomerMessage({
          channelType: "instagram",
          channelIdentifier: accountId || "instagram-main",
          handleOrPhone: senderId,
          customerName: senderId,
          text,
          mediaUrls: media.urls,
          mediaFailed: media.failed || undefined,
          metaMessageId,
          metadata: media.kinds.length > 0 ? { ...(metadata ?? {}), mediaTypes: media.kinds } : metadata,
        });
      } catch (err) {
        logger.error({ err, metaMessageId }, "Failed to process Instagram message");
      }
    }

    // Process comments from entry.changes where field === "comments"
    const commentChanges = (entry?.changes ?? []).filter(
      (change: any) => change?.field === "comments" && change?.value?.id,
    );
    const uniqueMediaIds: string[] = Array.from(
      new Set(
        commentChanges
          .map((change: any) => change?.value?.media?.id)
          .filter((id: any): id is string => typeof id === "string" && id.length > 0),
      ),
    );

    const mediaMap = new Map<string, IgMedia | null>();
    if (uniqueMediaIds.length > 0) {
      const mediaResults = await Promise.all(
        uniqueMediaIds.map(async (mediaId) => {
          try {
            const recent = await listRecentMedia(30, config.BUSINESS_ID);
            const found = recent.find((m) => m.id === mediaId) ?? null;
            return [mediaId, found] as const;
          } catch (mediaErr) {
            logger.warn({ mediaErr, mediaId }, "Could not fetch media details for comment (continuing)");
            return [mediaId, null] as const;
          }
        }),
      );
      for (const [mId, mData] of mediaResults) {
        mediaMap.set(mId, mData);
      }
    }

    for (const change of entry?.changes ?? []) {
      if (change?.field !== "comments") continue;
      const value = change?.value;
      if (!value) continue;
      const commentId: string | undefined = value?.id;
      if (!commentId) continue;

      try {
        const fromId = value?.from?.id;
        const fromUsername = value?.from?.username;
        const text = typeof value?.text === "string" ? value.text : "";
        const mediaId = value?.media?.id || "";
        const parentId = value?.parent_id || null;
        const rawTime = value?.timestamp;
        const timestamp = rawTime
          ? new Date(typeof rawTime === "number" ? rawTime * 1000 : rawTime)
          : new Date();

        // Ignore comments where from.id === INSTAGRAM_ACCOUNT_ID (our own replies)
        if (config.INSTAGRAM_ACCOUNT_ID && fromId === config.INSTAGRAM_ACCOUNT_ID) {
          logger.info({ commentId, fromId }, "Ignoring own Instagram comment");
          continue;
        }

        // Fill media details from prefetched media map when available (best effort, don't fail)
        let mediaType: "reel" | "post" | "carousel" | null = null;
        let mediaPermalink: string | null = null;
        let mediaThumbnailUrl: string | null = null;
        let mediaCaption: string | null = null;

        const prodType = value?.media?.media_product_type;
        if (prodType === "REELS") {
          mediaType = "reel";
        }

        const found = mediaId ? mediaMap.get(mediaId) : null;
        if (found) {
          mediaType = found.mediaType;
          mediaPermalink = found.permalink;
          mediaThumbnailUrl = found.thumbnailUrl;
          mediaCaption = found.caption;
        }

        const commenterIgId = fromId || "unknown";
        const commenterProfilePicUrl = await fetchCommenterProfilePic(commenterIgId, config.BUSINESS_ID).catch(() => null);

        const [inserted] = await db
          .insert(igComments)
          .values({
            businessId: config.BUSINESS_ID,
            metaCommentId: commentId,
            parentCommentId: parentId,
            mediaId,
            mediaType,
            mediaPermalink,
            mediaThumbnailUrl,
            mediaCaption,
            commenterIgId,
            commenterUsername: fromUsername || null,
            commenterProfilePicUrl,
            text,
            commentedAt: timestamp,
            action: "pending",
          })
          .onConflictDoNothing()
          .returning();

        if (inserted) {
          emitIgCommentNew(config.BUSINESS_ID, { commentId: inserted.id });
          await enqueueProcessIgComment({
            commentId: inserted.id,
            businessId: config.BUSINESS_ID,
          });
        }
      } catch (err) {
        logger.error({ err, commentId }, "Failed to process Instagram comment webhook");
      }
    }
  }
}

/**
 * Classify an error as infrastructure/temporary (DB connection lost, network
 * refused) vs. bad-data/permanent (parse failure, missing field).
 * Temporary errors should propagate so Meta retries; permanent ones are ACK'd.
 */
function isTemporaryError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null | undefined;
  if (!e || typeof e !== "object") return false;
  // PostgreSQL connection/infrastructure error classes (08, 53, 57).
  if (typeof e.code === "string") {
    if (e.code.startsWith("08") || e.code === "53300" || e.code === "57014") return true;
  }
  // Node.js network errors
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("econnrefused") || msg.includes("econnreset") || msg.includes("etimedout")) return true;
  }
  return false;
}

/**
 * Minimal inline escalation for the media-download-failed path. Atomically
 * moves the conversation to escalated, records the escalation and emits events.
 * Never throws; logs failures internally.
 */
async function escalateMediaFailed(opts: {
  businessId: string;
  conversationId: string;
  convTag: string | null;
  customerName: string;
  lastMessage: string;
  messageId: string;
}): Promise<void> {
  const { businessId, conversationId, convTag, customerName, lastMessage, messageId } = opts;
  try {
    const result = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(conversations)
        .set({ state: "escalated" })
        .where(
          and(
            eq(conversations.id, conversationId),
            eq(conversations.businessId, businessId),
            eq(conversations.state, "ai_active"),
          ),
        )
        .returning({ id: conversations.id });

      if (!claimed) return null;

      let [escalationRow] = await tx
        .insert(escalations)
        .values({
          businessId,
          conversationId,
          reason: "missing_facts" as const,
          assignedToUserId: null,
          alertedAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();

      if (!escalationRow) {
        [escalationRow] = await tx
          .select()
          .from(escalations)
          .where(and(eq(escalations.conversationId, conversationId), isNull(escalations.resolvedAt)));
      }

      await tx.insert(auditLog).values({
        businessId,
        actorType: "system",
        action: "escalation_created",
        conversationId,
        details: {
          reason: "missing_facts",
          fromState: "ai_active",
          toState: "escalated",
          messageId,
          trigger: "media_download_failed",
        },
      });

      return { escalationId: escalationRow?.id ?? null };
    });

    if (!result) {
      logger.info({ conversationId }, "Media failure escalation aborted: conversation no longer ai_active");
      return;
    }

    if (result.escalationId) {
      emitEscalationNew(businessId, {
        escalationId: result.escalationId,
        conversationId,
        reason: "missing_facts",
        customerName,
      });
    }
    emitConversationUpdated(businessId, { conversationId, state: "escalated", tag: convTag });

    try {
      await notifyEscalation({ businessId, conversationId, reason: "missing_facts", customerName, lastMessage });
    } catch (notifyErr) {
      logger.error({ notifyErr, conversationId }, "Failed to notify media failure escalation");
    }
  } catch (err) {
    logger.error({ err, conversationId }, "escalateMediaFailed: DB transaction failed");
  }
}

/**
 * Registered with app.register (no fastify-plugin), so the raw-body JSON parser
 * below is scoped to these routes only; other routes keep Fastify's default parser.
 */
export const webhookRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    const raw = body as Buffer;
    request.rawBody = raw;
    try {
      done(null, JSON.parse(raw.toString("utf8")));
    } catch {
      done(new AppError(400, "Invalid JSON body", "INVALID_JSON"), undefined);
    }
  });

  // GET /webhook - Meta verification handshake
  app.get("/webhook", async (request, reply) => {
    const challenge = verifyHandshake(request.query as Record<string, unknown>, config.META_VERIFY_TOKEN);
    if (challenge === null) {
      throw new AppError(403, "Verification token mismatch", "FORBIDDEN");
    }
    logger.info("Meta webhook verification handshake succeeded");
    return reply.status(200).type("text/plain").send(challenge);
  });

  // POST /webhook - Meta event delivery
  app.post("/webhook", async (request, reply) => {
    const header = request.headers["x-hub-signature-256"];
    const signature = Array.isArray(header) ? header[0] : header;

    const authorized = isWebhookRequestAuthorized({
      rawBody: request.rawBody,
      signature,
      secrets: [config.META_APP_SECRET, config.INSTAGRAM_APP_SECRET],
      demoMode: config.DEMO_MODE,
    });
    if (!authorized) {
      logger.warn({ hasSignature: !!signature }, "Meta webhook signature verification failed");
      throw new AppError(403, "Invalid signature", "FORBIDDEN");
    }

    const body = request.body as any;
    try {
      if (body?.object === "whatsapp_business_account") {
        await processWhatsApp(body);
      } else if (body?.object === "instagram") {
        await processInstagram(body);
      }
    } catch (err) {
      if (isTemporaryError(err)) {
        // Infrastructure failure (DB down, network outage). Let Fastify return 5xx
        // so Meta retries the delivery after a back-off.
        logger.error({ err }, "Temporary error processing Meta webhook; letting Meta retry");
        throw err;
      }
      // Bad-data or parse errors — no point retrying. Acknowledge so Meta stops.
      logger.error({ err }, "Permanent error processing Meta webhook event; acknowledged to prevent retry");
    }

    // Meta expects a 200 to avoid repeated retries.
    return reply.status(200).send({ status: "ok" });
  });
};
