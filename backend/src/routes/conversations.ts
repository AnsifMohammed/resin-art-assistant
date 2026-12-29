import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  aiDecisions,
  auditLog,
  channels,
  conversations,
  convStateEnum,
  convTagEnum,
  customers,
  escalations,
  messages,
  orderItems,
  orders,
  products,
  users,
} from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAdmin } from "../middleware/requireAdmin.ts";
import { requireStaffOrAdmin } from "../middleware/requireStaffOrAdmin.ts";
import { staffCanAccessConversation } from "../realtime/access.ts";
import { emitConversationUpdated } from "../realtime/events.ts";
import {
  extractOrderDraftFromMessages,
  summarizeConversationMessages,
} from "../services/conversationInsights.ts";

const conversationsQuerySchema = z.object({
  state: z.enum(convStateEnum.enumValues).optional(),
  tag: z.enum(convTagEnum.enumValues).optional(),
  channel: z.enum(["instagram", "whatsapp"]).optional(),
  type: z.enum(["all", "customer", "lead", "follow_up"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  // Empty search is ignored rather than rejected.
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
  unread: z.enum(["true", "false"]).optional(),
});

/** Escape LIKE wildcards so user input matches literally. */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, "\\$&");

/** A customer message arrived after the admin last opened the conversation. */
const unreadCondition = () =>
  and(
    isNotNull(conversations.lastCustomerMessageAt),
    or(
      isNull(conversations.adminLastReadAt),
      sql`${conversations.lastCustomerMessageAt} > ${conversations.adminLastReadAt}`,
    ),
  );

const isUnread = (c: { lastCustomerMessageAt: Date | null; adminLastReadAt: Date | null }) =>
  c.lastCustomerMessageAt !== null &&
  (!c.adminLastReadAt || c.lastCustomerMessageAt > c.adminLastReadAt);

type ConversationRow = typeof conversations.$inferSelect;
type AiDecisionRow = typeof aiDecisions.$inferSelect;

/** AI decision summary shown to admins next to the customer message it answered. */
const toAiDecisionSummary = (d: AiDecisionRow) => ({
  intent: d.intent,
  escalate: d.escalate,
  escalateReason: d.escalateReason,
  factsUsed: d.factsUsed,
  missingFacts: d.missingFacts,
  languageDetected: d.languageDetected,
  suggestedTag: d.suggestedTag,
  sent: d.sent,
  createdAt: d.createdAt,
});

type ThreadMessage = typeof messages.$inferSelect & {
  aiDecision?: ReturnType<typeof toAiDecisionSummary>;
};

async function findConversation(id: string, businessId: string): Promise<ConversationRow> {
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.businessId, businessId)));
  if (!conv) {
    throw new AppError(404, "Conversation not found", "NOT_FOUND");
  }
  return conv;
}

type ConvState = ConversationRow["state"];

/**
 * Admin state change (pause/resume). The update is guarded on the expected
 * states so a concurrent change (e.g. an escalation) is not overwritten.
 */
async function changeState(actorId: string, conv: ConversationRow, from: ConvState[], to: ConvState) {
  const [updated] = await db
    .update(conversations)
    .set({ state: to })
    .where(
      and(
        eq(conversations.id, conv.id),
        eq(conversations.businessId, conv.businessId),
        inArray(conversations.state, from),
      ),
    )
    .returning({ id: conversations.id });

  if (!updated) {
    throw new AppError(409, "Conversation state changed, please retry", "STATE_CONFLICT");
  }

  await db.insert(auditLog).values({
    businessId: conv.businessId,
    actorId,
    actorType: "admin",
    action: to === "paused" ? "conversation_paused" : "conversation_resumed",
    conversationId: conv.id,
    details: { from: conv.state, to },
  });

  emitConversationUpdated(conv.businessId, { conversationId: conv.id, state: to, tag: conv.tag });

  return { conversation: { id: conv.id, state: to, tag: conv.tag } };
}

/** Admin who assigned an escalation (second join on users). */
const assigner = alias(users, "assigner");

export const conversationRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /conversations - Admin only
  app.get(
    "/conversations",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const parsed = conversationsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid query parameters", "VALIDATION_ERROR");
      }

      const { state, tag, channel, type, page, limit, search, unread } = parsed.data;
      const businessId = request.user.businessId;
      const offset = (page - 1) * limit;

      const ordersCountExpr = sql<number>`(select count(*)::int from ${orders} where ${orders.customerId} = ${conversations.customerId} and ${orders.businessId} = ${businessId} and ${orders.isDeleted} = false and ${orders.status} <> 'cancelled')`;

      const conditions = [eq(conversations.businessId, businessId)];
      if (state) conditions.push(eq(conversations.state, state));
      if (tag) conditions.push(eq(conversations.tag, tag));
      if (channel) conditions.push(eq(channels.type, channel));
      if (unread === "true") conditions.push(unreadCondition()!);
      if (type === "customer") conditions.push(sql`${ordersCountExpr} >= 1`);
      if (type === "lead") conditions.push(sql`${ordersCountExpr} = 0`);
      if (type === "follow_up") {
        conditions.push(
          or(
            eq(conversations.tag, "follow_up"),
            and(
              sql`${conversations.state} <> 'paused'`,
              sql`${ordersCountExpr} = 0`,
            ),
          )!,
        );
      }
      if (search) {
        const pattern = `%${escapeLike(search)}%`;
        // The latest message is a correlated subquery so the count query can share the filter.
        conditions.push(
          or(
            sql`${customers.name} ilike ${pattern}`,
            sql`${customers.handleOrPhone} ilike ${pattern}`,
            sql`(select ${messages.content} from ${messages}
                 where ${messages.conversationId} = ${conversations.id}
                 order by ${messages.createdAt} desc limit 1) ilike ${pattern}`,
          )!,
        );
      }

      const whereClause = and(...conditions);

      // Latest message and open escalation per row via LATERAL joins: one round trip for the page
      // (plus the count, in parallel) instead of two extra queries per conversation.
      const lastMessage = db
        .select({
          content: messages.content,
          senderType: messages.senderType,
          createdAt: messages.createdAt,
        })
        .from(messages)
        .where(eq(messages.conversationId, conversations.id))
        .orderBy(desc(messages.createdAt))
        .limit(1)
        .as("last_message");

      const openEscalation = db
        .select({
          id: escalations.id,
          reason: escalations.reason,
          assignedToUserId: escalations.assignedToUserId,
          assignNote: escalations.assignNote,
          createdAt: escalations.createdAt,
        })
        .from(escalations)
        .where(and(eq(escalations.conversationId, conversations.id), isNull(escalations.resolvedAt)))
        .limit(1)
        .as("open_escalation");

      const [items, countResult] = await Promise.all([
        db
          .select({
            conversation: conversations,
            customer: customers,
            channel: channels,
            ordersCount: ordersCountExpr,
            lastMessage: {
              content: lastMessage.content,
              senderType: lastMessage.senderType,
              createdAt: lastMessage.createdAt,
            },
            openEscalation: {
              id: openEscalation.id,
              reason: openEscalation.reason,
              assignedToUserId: openEscalation.assignedToUserId,
              assignNote: openEscalation.assignNote,
              createdAt: openEscalation.createdAt,
            },
          })
          .from(conversations)
          .innerJoin(customers, eq(conversations.customerId, customers.id))
          .leftJoin(channels, eq(conversations.channelId, channels.id))
          .leftJoinLateral(lastMessage, sql`true`)
          .leftJoinLateral(openEscalation, sql`true`)
          .where(whereClause)
          .orderBy(
            sql`${conversations.lastMessageAt} desc nulls last`,
            desc(conversations.createdAt),
          )
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(conversations)
          .innerJoin(customers, eq(conversations.customerId, customers.id))
          .leftJoin(channels, eq(conversations.channelId, channels.id))
          .where(whereClause),
      ]);

      const total = countResult[0]?.count ?? 0;

      const enrichedConversations = items.map((item) => {
        const ordersCount = Number((item as any).ordersCount ?? 0);
        const contactType = item.customer.contactTypeOverride === "customer" || ordersCount > 0 ? ("customer" as const) : ("lead" as const);
        const isEnded = item.conversation.state === "paused" || item.conversation.tag === "order_confirmed";
        const needsFollowUp =
          item.conversation.tag === "follow_up" ||
          (!isEnded &&
            (ordersCount === 0 ||
              item.lastMessage?.senderType === "customer" ||
              item.conversation.tag === "new_lead" ||
              item.conversation.tag === "custom_order" ||
              item.conversation.tag === "payment_pending"));

        const fallbackSnippet = item.lastMessage?.content
          ? `${item.customer.name || "Lead"}: "${item.lastMessage.content.slice(0, 120)}"`
          : null;

        return {
          ...item.conversation,
          customer: {
            id: item.customer.id,
            name: item.customer.name,
            handleOrPhone: item.customer.handleOrPhone,
            profilePicUrl: item.customer.profilePicUrl ?? null,
          },
          channelType: (item.channel?.type || "whatsapp") as "instagram" | "whatsapp",
          lastMessage: item.lastMessage ?? null,
          openEscalation: item.openEscalation ?? null,
          unread: isUnread(item.conversation),
          ordersCount,
          contactType,
          needsFollowUp,
          aiSummary: item.conversation.aiSummary ?? fallbackSnippet,
        };
      });

      return {
        conversations: enrichedConversations,
        pagination: {
          page,
          limit,
          total,
        },
      };
    },
  );

  // GET /conversations/:id - Admin or assigned staff
  app.get<{ Params: { id: string } }>(
    "/conversations/:id",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const [conv] = await db
        .select({
          conversation: conversations,
          customer: customers,
          channel: channels,
        })
        .from(conversations)
        .innerJoin(customers, eq(conversations.customerId, customers.id))
        .leftJoin(channels, eq(conversations.channelId, channels.id))
        .where(
          and(
            eq(conversations.id, id),
            eq(conversations.businessId, businessId),
          ),
        );

      if (!conv) {
        throw new AppError(404, "Conversation not found", "NOT_FOUND");
      }

      // Open escalation check (and staff authorization check)
      const openEscalations = await db
        .select({
          escalation: escalations,
          assignedTo: {
            id: users.id,
            name: users.name,
          },
          assignedBy: {
            id: assigner.id,
            name: assigner.name,
          },
        })
        .from(escalations)
        .leftJoin(users, eq(escalations.assignedToUserId, users.id))
        .leftJoin(assigner, eq(escalations.assignedByUserId, assigner.id))
        .where(
          and(
            eq(escalations.conversationId, id),
            eq(escalations.businessId, businessId),
            isNull(escalations.resolvedAt),
          ),
        );

      const openEscalationRow = openEscalations[0];

      if (request.user.role === "staff") {
        const canAccess =
          openEscalationRow &&
          (openEscalationRow.escalation.assignedToUserId === request.user.sub ||
            openEscalationRow.escalation.assignedToUserId === null);

        if (!canAccess) {
          throw new AppError(403, "Not assigned to you", "FORBIDDEN");
        }
      }

      const convMessages = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(messages.createdAt);

      // Admins see the AI decision behind each customer message. Staff never do.
      let threadMessages: ThreadMessage[] = convMessages;
      if (request.user.role === "admin") {
        const decisions = await db
          .select()
          .from(aiDecisions)
          .where(and(eq(aiDecisions.conversationId, id), eq(aiDecisions.businessId, businessId)))
          .orderBy(asc(aiDecisions.createdAt));

        // Oldest first, so the latest decision per message wins.
        const byMessage = new Map(decisions.map((d) => [d.messageId, d]));
        threadMessages = convMessages.map((m) => {
          const decision = m.direction === "inbound" && m.senderType === "customer" ? byMessage.get(m.id) : undefined;
          return decision ? { ...m, aiDecision: toAiDecisionSummary(decision) } : m;
        });
      }

      const openEscalation = openEscalationRow
        ? {
            ...openEscalationRow.escalation,
            assignNote: openEscalationRow.escalation.assignNote ?? null,
            assignedTo: openEscalationRow.assignedTo?.id ? openEscalationRow.assignedTo : null,
            // null when self-claimed or unassigned
            assignedBy: openEscalationRow.assignedBy?.id ? openEscalationRow.assignedBy : null,
          }
        : null;

      return {
        conversation: {
          ...conv.conversation,
          customer: conv.customer,
          channelType: (conv.channel?.type || "whatsapp") as "instagram" | "whatsapp",
          messages: threadMessages,
          openEscalation,
        },
      };
    },
  );

  // POST /conversations/:id/read - Admin marks the conversation as read
  app.post<{ Params: { id: string } }>(
    "/conversations/:id/read",
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const [updated] = await db
        .update(conversations)
        .set({ adminLastReadAt: new Date() })
        .where(
          and(
            eq(conversations.id, request.params.id),
            eq(conversations.businessId, request.user.businessId),
          ),
        )
        .returning({ id: conversations.id });

      if (!updated) {
        throw new AppError(404, "Conversation not found", "NOT_FOUND");
      }
      return reply.status(204).send();
    },
  );

  // POST /conversations/:id/pause - Admin stops the AI for one conversation
  app.post<{ Params: { id: string } }>(
    "/conversations/:id/pause",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const businessId = request.user.businessId;
      const conv = await findConversation(request.params.id, businessId);

      if (conv.state === "paused") {
        return { conversation: { id: conv.id, state: conv.state, tag: conv.tag } };
      }
      if (conv.state === "escalated") {
        throw new AppError(409, "Resolve the escalation before pausing", "ESCALATION_OPEN");
      }

      return changeState(request.user.sub, conv, ["ai_active", "owner_handling"], "paused");
    },
  );

  // POST /conversations/:id/resume - Admin hands a paused conversation back to the AI
  app.post<{ Params: { id: string } }>(
    "/conversations/:id/resume",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const conv = await findConversation(request.params.id, request.user.businessId);

      if (conv.state !== "paused") {
        throw new AppError(409, "Conversation is not paused", "NOT_PAUSED");
      }

      return changeState(request.user.sub, conv, ["paused"], "ai_active");
    },
  );

  // GET /conversations/:id/orders - Customer orders for this conversation (admin + assigned staff)
  app.get<{ Params: { id: string } }>(
    "/conversations/:id/orders",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const [conv] = await db
        .select({
          id: conversations.id,
          customerId: conversations.customerId,
          businessId: conversations.businessId,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, id),
            eq(conversations.businessId, businessId),
          ),
        );

      if (!conv) {
        throw new AppError(404, "Conversation not found", "NOT_FOUND");
      }

      if (request.user.role === "staff") {
        const canAccess = await staffCanAccessConversation(
          businessId,
          request.user.sub,
          id,
        );
        if (!canAccess) {
          throw new AppError(403, "Not assigned to you", "FORBIDDEN");
        }
      }

      if (!conv.customerId) {
        return { orders: [] };
      }

      const customerOrders = await db
        .select({
          id: orders.id,
          orderNo: orders.orderNo,
          status: orders.status,
          totalAmount: orders.totalAmount,
          createdAt: orders.createdAt,
          expectedDeliveryDate: orders.expectedDeliveryDate,
        })
        .from(orders)
        .where(
          and(
            eq(orders.businessId, businessId),
            eq(orders.customerId, conv.customerId),
            eq(orders.isDeleted, false),
          ),
        )
        .orderBy(desc(orders.createdAt));

      if (customerOrders.length === 0) {
        return { orders: [] };
      }

      const orderIds = customerOrders.map((o) => o.id);
      const items = await db
        .select({
          orderId: orderItems.orderId,
          productName: orderItems.productName,
          quantity: orderItems.quantity,
        })
        .from(orderItems)
        .where(
          and(
            inArray(orderItems.orderId, orderIds),
            eq(orderItems.isDeleted, false),
          ),
        );

      const itemsByOrderId = new Map<string, Array<{ productName: string; quantity: number }>>();
      for (const item of items) {
        const list = itemsByOrderId.get(item.orderId) ?? [];
        list.push({ productName: item.productName, quantity: item.quantity });
        itemsByOrderId.set(item.orderId, list);
      }

      const formattedOrders = customerOrders.map((o) => ({
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        totalAmount: Number(o.totalAmount),
        createdAt: o.createdAt,
        expectedDeliveryDate: o.expectedDeliveryDate,
        items: itemsByOrderId.get(o.id) ?? [],
      }));

      return { orders: formattedOrders };
    },
  );

  // PATCH /conversations/:id/tag - Mark conversation as follow_up or another category
  app.patch<{ Params: { id: string } }>(
    "/conversations/:id/tag",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;
      const bodySchema = z.object({
        tag: z.enum(convTagEnum.enumValues).nullable(),
      });
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid category tag", "VALIDATION_ERROR");
      }

      // Bug 4.3: staff must have an open escalation assigned to them or unassigned.
      if (request.user.role === "staff") {
        const canAccess = await staffCanAccessConversation(businessId, request.user.sub, id);
        if (!canAccess) {
          throw new AppError(403, "Not assigned to you", "FORBIDDEN");
        }
      }

      const conv = await findConversation(id, businessId);
      const nextTag = parsed.data.tag;

      await db
        .update(conversations)
        .set({ tag: nextTag })
        .where(and(eq(conversations.id, id), eq(conversations.businessId, businessId)));

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "conversation_tagged",
        conversationId: id,
        details: { from: conv.tag, to: nextTag },
      });

      emitConversationUpdated(businessId, { conversationId: id, state: conv.state, tag: nextTag });

      return { conversation: { id, state: conv.state, tag: nextTag } };
    },
  );

  // POST /conversations/:id/summarize - Generate & cache AI summary for popup
  app.post<{ Params: { id: string } }>(
    "/conversations/:id/summarize",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      // Bug 4.3: staff must have an open escalation assigned to them or unassigned.
      if (request.user.role === "staff") {
        const canAccess = await staffCanAccessConversation(businessId, request.user.sub, id);
        if (!canAccess) {
          throw new AppError(403, "Not assigned to you", "FORBIDDEN");
        }
      }

      const conv = await findConversation(id, businessId);

      const [cust] = await db
        .select({ name: customers.name, handleOrPhone: customers.handleOrPhone })
        .from(customers)
        .where(eq(customers.id, conv.customerId));

      const recentMsgs = await db
        .select({
          direction: messages.direction,
          senderType: messages.senderType,
          content: messages.content,
          createdAt: messages.createdAt,
        })
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(asc(messages.createdAt));

      const customerName = cust?.name || cust?.handleOrPhone || "Lead";
      const summary = await summarizeConversationMessages(recentMsgs, customerName);

      await db
        .update(conversations)
        .set({ aiSummary: summary, aiSummaryUpdatedAt: new Date() })
        .where(eq(conversations.id, id));

      return { summary };
    },
  );

  // GET /conversations/:id/order-draft - Auto-populate order fields + AI summary from chat
  app.get<{ Params: { id: string } }>(
    "/conversations/:id/order-draft",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;
      const conv = await findConversation(id, businessId);

      const [[cust], [chan], recentMsgs, productRows] = await Promise.all([
        db.select().from(customers).where(eq(customers.id, conv.customerId)),
        db.select().from(channels).where(eq(channels.id, conv.channelId)),
        db
          .select({
            direction: messages.direction,
            senderType: messages.senderType,
            content: messages.content,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .where(eq(messages.conversationId, id))
          .orderBy(asc(messages.createdAt)),
        db
          .select({ name: products.name })
          .from(products)
          .where(and(eq(products.businessId, businessId), eq(products.isActive, true))),
      ]);

      const draft = await extractOrderDraftFromMessages({
        msgs: recentMsgs,
        customerName: cust?.name || cust?.handleOrPhone || "Customer",
        handleOrPhone: cust?.handleOrPhone || "",
        channelType: (chan?.type || "whatsapp") as "whatsapp" | "instagram",
        city: cust?.city ?? null,
        productNames: productRows.map((p) => p.name),
      });

      return {
        draft: {
          ...draft,
          customerId: cust?.id ?? null,
          conversationId: conv.id,
        },
      };
    },
  );
};

