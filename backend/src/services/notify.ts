import { eq } from "drizzle-orm";
import { config } from "../config.ts";
import { db } from "../db/index.ts";
import { pushSubscriptions, users } from "../db/schema.ts";
import { logger } from "../lib/logger.ts";
import { sendEscalationAlert, sendIgCommentAlert } from "./email.ts";
import { sendPushNotification } from "./push.ts";

export interface NotifyEscalationParams {
  businessId: string;
  conversationId: string;
  reason: string;
  customerName: string;
  lastMessage: string;
  assignedToUserId?: string | null;
}

export async function notifyEscalation(params: NotifyEscalationParams): Promise<void> {
  const allUsers = await db
    .select()
    .from(users)
    .where(eq(users.businessId, params.businessId));

  const admins = allUsers.filter((u) => u.role === "admin" && u.active);
  const primaryAdmin = admins[0];

  // 1. Email notification: send to primary admin (and assigned staff if assigned)
  if (primaryAdmin) {
    await sendEscalationAlert({
      to: primaryAdmin.email,
      staffName: primaryAdmin.name,
      reason: params.reason,
      conversationId: params.conversationId,
      customerName: params.customerName,
      lastMessage: params.lastMessage.slice(0, 200),
      dashboardUrl: config.DASHBOARD_URL,
    });
  }

  if (params.assignedToUserId) {
    const assignedStaff = allUsers.find(
      (u) => u.id === params.assignedToUserId && u.active,
    );
    if (assignedStaff && assignedStaff.email !== primaryAdmin?.email) {
      await sendEscalationAlert({
        to: assignedStaff.email,
        staffName: assignedStaff.name,
        reason: params.reason,
        conversationId: params.conversationId,
        customerName: params.customerName,
        lastMessage: params.lastMessage.slice(0, 200),
        dashboardUrl: config.DASHBOARD_URL,
      });
    }
  }

  // 2. Web push notifications: filter by role and assignment
  const subs = await db
    .select({
      subscription: pushSubscriptions,
      userRole: users.role,
      userId: users.id,
      userActive: users.active,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(pushSubscriptions.userId, users.id))
    .where(eq(pushSubscriptions.businessId, params.businessId));

  const eligibleSubs = subs.filter((s) => {
    if (!s.userActive) return false;
    // Admins always receive escalation notifications
    if (s.userRole === "admin") return true;
    // If assigned to a specific staff member, ONLY that staff member receives it
    if (params.assignedToUserId) {
      return s.userId === params.assignedToUserId;
    }
    // If unassigned, all staff receive the alert to pick it up
    return true;
  });

  for (const item of eligibleSubs) {
    const sub = item.subscription;
    try {
      await sendPushNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        {
          title: `⚠️ New Escalation: ${params.customerName}`,
          body: params.lastMessage.slice(0, 100),
          url: `${config.DASHBOARD_URL}/escalations`,
        },
      );
    } catch (err) {
      logger.error({ err, endpoint: sub.endpoint }, "Failed sending filtered push notification");
    }
  }
}

export interface NotifyIgCommentAttentionParams {
  businessId: string;
  commentId: string;
  commenterUsername?: string | null;
  text: string;
  mediaCaption?: string | null;
}

export async function notifyIgCommentAttention(params: NotifyIgCommentAttentionParams): Promise<void> {
  const allUsers = await db
    .select()
    .from(users)
    .where(eq(users.businessId, params.businessId));

  const admins = allUsers.filter((u) => u.role === "admin" && u.active);
  const primaryAdmin = admins[0];

  if (primaryAdmin) {
    await sendIgCommentAlert({
      to: primaryAdmin.email,
      adminName: primaryAdmin.name,
      commenterUsername: params.commenterUsername,
      text: params.text,
      mediaCaption: params.mediaCaption,
      dashboardUrl: config.DASHBOARD_URL,
    });
  }

  const subs = await db
    .select({
      subscription: pushSubscriptions,
      userRole: users.role,
      userActive: users.active,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(pushSubscriptions.userId, users.id))
    .where(eq(pushSubscriptions.businessId, params.businessId));

  const eligibleSubs = subs.filter((s) => s.userActive && s.userRole === "admin");
  const handle = params.commenterUsername ? `@${params.commenterUsername}` : "Instagram user";

  for (const item of eligibleSubs) {
    const sub = item.subscription;
    try {
      await sendPushNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        {
          title: `⚠️ Comment Needs Attention: ${handle}`,
          body: params.text.slice(0, 100),
          url: `${config.DASHBOARD_URL}/ig-comments`,
        },
      );
    } catch (err) {
      logger.error({ err, endpoint: sub.endpoint }, "Failed sending IG comment push notification");
    }
  }
}

async function pushToUsers(
  businessId: string,
  pick: (u: { userId: string; userRole: "admin" | "staff" }) => boolean,
  payload: { title: string; body: string; url: string },
): Promise<void> {
  const subs = await db
    .select({
      subscription: pushSubscriptions,
      userRole: users.role,
      userId: users.id,
      userActive: users.active,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(pushSubscriptions.userId, users.id))
    .where(eq(pushSubscriptions.businessId, businessId));

  for (const item of subs.filter((s) => s.userActive && pick(s))) {
    const sub = item.subscription;
    try {
      await sendPushNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
    } catch (err) {
      logger.error({ err, endpoint: sub.endpoint }, "Failed sending escalation push notification");
    }
  }
}

/** Staff picked up an escalation: tell the admins. Best-effort, never throws. */
export async function notifyEscalationClaimed(params: {
  businessId: string;
  conversationId: string;
  claimedByUserId: string;
  claimedByName: string;
  note: string | null;
}): Promise<void> {
  try {
    await pushToUsers(
      params.businessId,
      (u) => u.userRole === "admin" && u.userId !== params.claimedByUserId,
      {
        title: `${params.claimedByName} picked up an escalation`,
        body: params.note ? params.note.slice(0, 100) : "They are handling the customer now.",
        url: `${config.DASHBOARD_URL}/escalations`,
      },
    );
  } catch (err) {
    logger.error({ err, conversationId: params.conversationId }, "Failed to notify escalation claim");
  }
}

/** Admin assigned an escalation: tell the assignee (with the note). Best-effort, never throws. */
export async function notifyEscalationAssigned(params: {
  businessId: string;
  conversationId: string;
  assigneeUserId: string;
  assignedByName: string;
  note: string | null;
}): Promise<void> {
  try {
    await pushToUsers(params.businessId, (u) => u.userId === params.assigneeUserId, {
      title: `${params.assignedByName} assigned you an escalation`,
      body: params.note ? params.note.slice(0, 100) : "Open it to reply to the customer.",
      url: `${config.DASHBOARD_URL}/escalations`,
    });
  } catch (err) {
    logger.error({ err, conversationId: params.conversationId }, "Failed to notify escalation assignment");
  }
}
