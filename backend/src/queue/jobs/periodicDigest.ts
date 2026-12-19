import { and, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { config } from "../../config.ts";
import { db } from "../../db/index.ts";
import {
  auditLog,
  businesses,
  conversations,
  escalations,
  messages,
  orders,
  pushSubscriptions,
  users,
} from "../../db/schema.ts";
import { logger } from "../../lib/logger.ts";
import { sendPushNotification } from "../../services/push.ts";

export interface DigestSummary {
  businessId: string;
  windowHours: number;
  notRepliedCount: number;
  newDmsCount: number;
  aiRepliedCount: number;
  escalatedCount: number;
  openEscalationsCount: number;
  leadsActiveCount: number;
  customersActiveCount: number;
  generatedAt: string;
}

/** Compute the periodic activity summary for a business over the last `windowHours`. */
export async function computeBusinessDigest(
  businessId: string,
  windowHours = 4,
): Promise<DigestSummary> {
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const [msgCounts, escCounts, notRepliedRows, openEscRows] = await Promise.all([
    db
      .select({
        newDms: sql<number>`count(*) filter (where ${messages.direction} = 'inbound')::int`,
        aiReplied: sql<number>`count(*) filter (where ${messages.direction} = 'outbound' and ${messages.senderType} = 'ai')::int`,
      })
      .from(messages)
      .where(and(eq(messages.businessId, businessId), gte(messages.createdAt, since))),

    db
      .select({
        escalated: sql<number>`count(*)::int`,
      })
      .from(escalations)
      .where(and(eq(escalations.businessId, businessId), gte(escalations.createdAt, since))),

    // Conversations whose latest message is inbound (not yet replied)
    db
      .select({
        convId: conversations.id,
        customerId: conversations.customerId,
        hasOrder: sql<boolean>`exists (select 1 from ${orders} where ${orders.customerId} = ${conversations.customerId} and ${orders.businessId} = ${businessId} and ${orders.isDeleted} = false and ${orders.status} <> 'cancelled')`,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.businessId, businessId),
          ne(conversations.state, "paused"),
          sql`(select ${messages.direction} from ${messages} where ${messages.conversationId} = ${conversations.id} order by ${messages.createdAt} desc limit 1) = 'inbound'`,
        ),
      ),

    db
      .select({ count: sql<number>`count(*)::int` })
      .from(escalations)
      .where(and(eq(escalations.businessId, businessId), isNull(escalations.resolvedAt))),
  ]);

  const notRepliedCount = notRepliedRows.length;
  const leadsActiveCount = notRepliedRows.filter((r) => !r.hasOrder).length;
  const customersActiveCount = notRepliedRows.filter((r) => r.hasOrder).length;

  return {
    businessId,
    windowHours,
    notRepliedCount,
    newDmsCount: Number(msgCounts[0]?.newDms ?? 0),
    aiRepliedCount: Number(msgCounts[0]?.aiReplied ?? 0),
    escalatedCount: Number(escCounts[0]?.escalated ?? 0),
    openEscalationsCount: Number(openEscRows[0]?.count ?? 0),
    leadsActiveCount,
    customersActiveCount,
    generatedAt: new Date().toISOString(),
  };
}

/** Run the periodic cron digest across all businesses and alert admins/staff. */
export async function runPeriodicDigest(windowHours = 4): Promise<DigestSummary[]> {
  const allBusinesses = await db.select({ id: businesses.id, name: businesses.name }).from(businesses);
  const summaries: DigestSummary[] = [];

  for (const biz of allBusinesses) {
    try {
      const summary = await computeBusinessDigest(biz.id, windowHours);
      summaries.push(summary);

      const hasActivity =
        summary.notRepliedCount > 0 ||
        summary.newDmsCount > 0 ||
        summary.aiRepliedCount > 0 ||
        summary.openEscalationsCount > 0;

      if (!hasActivity) continue;

      const body = [
        `Not replied: ${summary.notRepliedCount}`,
        `New DMs: ${summary.newDmsCount}`,
        `AI replied: ${summary.aiRepliedCount}`,
        `Escalated: ${summary.openEscalationsCount}`,
      ].join(" · ");

      // Send push notifications to active admins/staff
      const subs = await db
        .select({
          subscription: pushSubscriptions,
          userId: users.id,
          userActive: users.active,
        })
        .from(pushSubscriptions)
        .innerJoin(users, eq(pushSubscriptions.userId, users.id))
        .where(eq(pushSubscriptions.businessId, biz.id));

      for (const item of subs) {
        if (!item.userActive) continue;
        try {
          await sendPushNotification(
            {
              endpoint: item.subscription.endpoint,
              keys: {
                p256dh: item.subscription.p256dh,
                auth: item.subscription.auth,
              },
            },
            {
              title: `📊 ${biz.name} — ${windowHours}h Activity Alert`,
              body,
              url: `${config.DASHBOARD_URL}/inbox`,
            },
            { userId: item.userId, businessId: biz.id },
          );
        } catch (err) {
          logger.error({ err, endpoint: item.subscription.endpoint }, "Failed sending periodic digest push");
        }
      }

      await db.insert(auditLog).values({
        businessId: biz.id,
        actorType: "system",
        action: "periodic_digest_sent",
        details: summary as unknown as Record<string, unknown>,
      });
    } catch (err) {
      logger.error({ err, businessId: biz.id }, "Periodic digest failed for business");
    }
  }

  return summaries;
}
