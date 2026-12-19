import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  auditLog,
  channels,
  conversations,
  customers,
  escalations,
  messages,
  users,
} from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAdmin } from "../middleware/requireAdmin.ts";
import { requireStaffOrAdmin } from "../middleware/requireStaffOrAdmin.ts";
import { emitEscalationAssigned, emitEscalationClaimed } from "../realtime/events.ts";
import { notifyEscalationAssigned, notifyEscalationClaimed } from "../services/notify.ts";

const escalationsQuerySchema = z.object({
  resolved: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  from: z.string().optional(),
  to: z.string().optional(),
});

const noteSchema = z.string().trim().max(500).optional();

const assignSchema = z.object({
  userId: z.string().min(1).nullable(),
  note: noteSchema,
});

const claimSchema = z.object({
  note: noteSchema,
});

/** Audit actions shown in an escalation's history. */
const HISTORY_ACTIONS = [
  "escalation_created",
  "escalation_claimed",
  "escalation_assigned",
  "escalation_unassigned",
  "conversation_resolved",
];

/** Admin who assigned an escalation (second join on users). */
const assigner = alias(users, "assigner");

async function userName(businessId: string, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.businessId, businessId)));
  return row?.name ?? null;
}

export const escalationRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /escalations - Admin sees all; staff sees only open assigned to them + unassigned
  app.get(
    "/escalations",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const parsed = escalationsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid query parameters", "VALIDATION_ERROR");
      }

      const isResolved = parsed.data.resolved ? true : false;
      const { from, to } = parsed.data;
      const businessId = request.user.businessId;

      const conditions = [eq(escalations.businessId, businessId)];

      if (request.user.role === "admin") {
        conditions.push(isResolved ? isNotNull(escalations.resolvedAt) : isNull(escalations.resolvedAt));
      } else {
        // Staff can only see unresolved escalations (assigned to them or unassigned)
        conditions.push(
          isNull(escalations.resolvedAt),
          or(
            eq(escalations.assignedToUserId, request.user.sub),
            isNull(escalations.assignedToUserId),
          )!,
        );
      }

      if (from) {
        const fromDate = new Date(from);
        if (!isNaN(fromDate.getTime())) {
          if (from.length === 10) {
            fromDate.setHours(0, 0, 0, 0);
          }
          conditions.push(gte(escalations.createdAt, fromDate));
        }
      }

      if (to) {
        const toDate = new Date(to);
        if (!isNaN(toDate.getTime())) {
          if (to.length === 10) {
            toDate.setHours(23, 59, 59, 999);
          }
          conditions.push(lte(escalations.createdAt, toDate));
        }
      }

      const whereClause = and(...conditions);

      // Latest message per conversation, fetched in the same query (no per-row queries).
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

      // Sort: oldest open first (most urgent)
      const rows = await db
        .select({
          lastMessage: {
            content: lastMessage.content,
            senderType: lastMessage.senderType,
            createdAt: lastMessage.createdAt,
          },
          escalation: escalations,
          conversation: conversations,
          customer: customers,
          channel: channels,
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
        .innerJoin(conversations, eq(escalations.conversationId, conversations.id))
        .innerJoin(customers, eq(conversations.customerId, customers.id))
        .leftJoin(channels, eq(conversations.channelId, channels.id))
        .leftJoin(users, eq(escalations.assignedToUserId, users.id))
        .leftJoin(assigner, eq(escalations.assignedByUserId, assigner.id))
        .leftJoinLateral(lastMessage, sql`true`)
        .where(whereClause)
        .orderBy(asc(escalations.createdAt));

      const enriched = rows.map((row) => {
        const lastMsg = row.lastMessage?.createdAt ? row.lastMessage : null;
        return {
          ...row.escalation,
          assignNote: row.escalation.assignNote ?? null,
          assignedTo: row.assignedTo?.id ? row.assignedTo : null,
          // null when self-claimed or unassigned
          assignedBy: row.assignedBy?.id ? row.assignedBy : null,
          conversation: {
            id: row.conversation.id,
            state: row.conversation.state,
            tag: row.conversation.tag,
            windowClosesAt: row.conversation.windowClosesAt,
            lastCustomerMessageAt: row.conversation.lastCustomerMessageAt,
            channelType: (row.channel?.type || "whatsapp") as "instagram" | "whatsapp",
            customer: {
              id: row.customer.id,
              name: row.customer.name,
              handleOrPhone: row.customer.handleOrPhone,
            },
            lastMessage: lastMsg,
          },
        };
      });

      return { escalations: enriched };
    },
  );

  // POST /escalations/:id/assign - Admin only
  app.post<{ Params: { id: string } }>(
    "/escalations/:id/assign",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const parsed = assignSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError(400, "Invalid assign payload", "VALIDATION_ERROR");
      }

      const { userId } = parsed.data;
      const note = userId === null ? null : parsed.data.note || null;

      // 1. Verify escalation exists in this business
      const [existing] = await db
        .select()
        .from(escalations)
        .where(
          and(
            eq(escalations.id, id),
            eq(escalations.businessId, businessId),
          ),
        );

      if (!existing) {
        throw new AppError(404, "Escalation not found", "NOT_FOUND");
      }

      if (existing.resolvedAt) {
        throw new AppError(409, "Escalation is already resolved", "ESCALATION_RESOLVED");
      }

      let assignedUserRef: { id: string; name: string } | null = null;

      // 2. If assigning, the target must be an active staff member of this business.
      //    userId null unassigns (any staff can pick it up).
      if (userId !== null) {
        const [targetUser] = await db
          .select({
            id: users.id,
            name: users.name,
            role: users.role,
            active: users.active,
            businessId: users.businessId,
          })
          .from(users)
          .where(
            and(
              eq(users.id, userId),
              eq(users.businessId, businessId),
              eq(users.role, "staff"),
              eq(users.active, true),
            ),
          );

        // Re-check in code as well as in SQL (defence in depth).
        if (
          !targetUser ||
          targetUser.id !== userId ||
          targetUser.businessId !== businessId ||
          targetUser.role !== "staff" ||
          !targetUser.active
        ) {
          throw new AppError(400, "Assignee must be an active staff member of this business", "INVALID_ASSIGNEE");
        }
        assignedUserRef = { id: targetUser.id, name: targetUser.name };
      }

      // 3. Update escalation, only while still open and still held by the assignee we
      //    read above (compare-and-set), so a concurrent claim/assign is not overwritten.
      const previousAssigneeId = existing.assignedToUserId ?? null;
      const [updated] = await db
        .update(escalations)
        .set({
          assignedToUserId: userId,
          assignedByUserId: userId === null ? null : request.user.sub,
          assignedAt: userId === null ? null : new Date(),
          assignNote: note,
        })
        .where(
          and(
            eq(escalations.id, id),
            eq(escalations.businessId, businessId),
            isNull(escalations.resolvedAt),
            previousAssigneeId === null
              ? isNull(escalations.assignedToUserId)
              : eq(escalations.assignedToUserId, previousAssigneeId),
          ),
        )
        .returning();

      if (!updated) {
        const [current] = await db
          .select({ resolvedAt: escalations.resolvedAt })
          .from(escalations)
          .where(and(eq(escalations.id, id), eq(escalations.businessId, businessId)));
        if (!current || current.resolvedAt) {
          throw new AppError(409, "Escalation is already resolved", "ESCALATION_RESOLVED");
        }
        throw new AppError(409, "Escalation was changed by someone else. Refresh and try again.", "ESCALATION_CHANGED");
      }

      // 4. Audit log
      const fromUserName = await userName(businessId, previousAssigneeId);
      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: userId === null ? "escalation_unassigned" : "escalation_assigned",
        conversationId: existing.conversationId,
        escalationId: id,
        targetUserId: userId ?? undefined,
        details: {
          assignedToUserId: userId,
          note,
          fromUserId: previousAssigneeId,
          fromUserName,
          toUserId: userId,
          toUserName: assignedUserRef?.name ?? null,
          method: userId === null ? "unassigned" : "assigned",
        },
      });

      // 5. Emit real-time event
      emitEscalationAssigned(businessId, {
        escalationId: id,
        conversationId: existing.conversationId,
        assignedToUserId: userId,
      }, existing.assignedToUserId);

      // 6. Tell the new assignee (best-effort, never blocks the response)
      if (userId !== null && userId !== previousAssigneeId) {
        void notifyEscalationAssigned({
          businessId,
          conversationId: existing.conversationId,
          assigneeUserId: userId,
          assignedByName: request.user.name,
          note,
        });
      }

      return {
        escalation: {
          ...updated,
          assignedTo: assignedUserRef,
        },
      };
    },
  );

  // POST /escalations/:id/claim - Staff or admin picks up an unassigned open escalation
  app.post<{ Params: { id: string } }>(
    "/escalations/:id/claim",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;
      const me = request.user.sub;

      const parsed = claimSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid claim payload", "VALIDATION_ERROR");
      }
      const note = parsed.data.note || null;

      // 1. Atomic claim: only an open, unassigned escalation of this business can be taken.
      const [updated] = await db
        .update(escalations)
        .set({
          assignedToUserId: me,
          assignedByUserId: null, // null = self-claimed
          assignedAt: new Date(),
          assignNote: note,
        })
        .where(
          and(
            eq(escalations.id, id),
            eq(escalations.businessId, businessId),
            isNull(escalations.resolvedAt),
            isNull(escalations.assignedToUserId),
          ),
        )
        .returning();

      // 2. Lost: explain why.
      if (!updated) {
        const [existing] = await db
          .select()
          .from(escalations)
          .where(and(eq(escalations.id, id), eq(escalations.businessId, businessId)));
        if (!existing) {
          throw new AppError(404, "Escalation not found", "NOT_FOUND");
        }
        if (existing.resolvedAt) {
          throw new AppError(409, "Escalation is already resolved", "ESCALATION_RESOLVED");
        }
        const holder = await userName(businessId, existing.assignedToUserId);
        throw new AppError(409, `Already picked up by ${holder ?? "someone else"}`, "ESCALATION_ALREADY_CLAIMED");
      }

      const myName = (await userName(businessId, me)) ?? request.user.name;

      // 3. Audit log
      await db.insert(auditLog).values({
        businessId,
        actorId: me,
        actorType: request.user.role,
        action: "escalation_claimed",
        conversationId: updated.conversationId,
        escalationId: id,
        targetUserId: me,
        details: {
          note,
          fromUserId: null,
          fromUserName: null,
          toUserId: me,
          toUserName: myName,
          method: "claimed",
        },
      });

      // 4. Real-time: everyone in the business sees it is taken; subscriptions re-checked.
      emitEscalationClaimed(businessId, {
        escalationId: id,
        conversationId: updated.conversationId,
        assignedToUserId: me,
      });

      // 5. Tell the admins when staff pick something up (best-effort).
      if (request.user.role === "staff") {
        void notifyEscalationClaimed({
          businessId,
          conversationId: updated.conversationId,
          claimedByUserId: me,
          claimedByName: myName,
          note,
        });
      }

      return {
        escalation: {
          ...updated,
          assignedTo: { id: me, name: myName },
        },
      };
    },
  );

  // GET /escalations/:id/history - assign/claim/resolve trail of one escalation
  app.get<{ Params: { id: string } }>(
    "/escalations/:id/history",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const [esc] = await db
        .select()
        .from(escalations)
        .where(and(eq(escalations.id, id), eq(escalations.businessId, businessId)));
      if (!esc) {
        throw new AppError(404, "Escalation not found", "NOT_FOUND");
      }
      if (request.user.role !== "admin" && esc.assignedToUserId !== request.user.sub) {
        throw new AppError(403, "Not assigned to you", "FORBIDDEN");
      }

      const rows = await db
        .select({
          id: auditLog.id,
          action: auditLog.action,
          actorId: auditLog.actorId,
          actorType: auditLog.actorType,
          details: auditLog.details,
          createdAt: auditLog.createdAt,
        })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.escalationId, id),
            eq(auditLog.businessId, businessId),
            inArray(auditLog.action, HISTORY_ACTIONS),
          ),
        )
        .orderBy(asc(auditLog.createdAt));

      const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
      const items = rows.map((r) => {
        const d = (r.details ?? {}) as Record<string, unknown>;
        return {
          row: r,
          fromUserId: str(d.fromUserId),
          // Older assign rows only carry assignedToUserId.
          toUserId: str(d.toUserId) ?? str(d.assignedToUserId),
          note: str(d.note),
          method: str(d.method),
        };
      });

      // Display names for actors and from/to users, in one lookup.
      const ids = [...new Set(items.flatMap((i) => [i.row.actorId, i.fromUserId, i.toUserId]))].filter(
        (v): v is string => Boolean(v),
      );
      const names = new Map<string, string>();
      if (ids.length > 0) {
        const found = await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(and(inArray(users.id, ids), eq(users.businessId, businessId)));
        for (const u of found) names.set(u.id, u.name);
      }
      const nameOf = (userId: string | null) => (userId ? names.get(userId) ?? null : null);

      return {
        history: items.map(({ row, fromUserId, toUserId, note, method }) => ({
          id: row.id,
          action: row.action,
          at: new Date(row.createdAt).toISOString(),
          actorId: row.actorId ?? null,
          actorName: nameOf(row.actorId ?? null),
          actorType: row.actorType,
          fromUserId,
          fromUserName: nameOf(fromUserId),
          toUserId,
          toUserName: nameOf(toUserId),
          note,
          method,
        })),
      };
    },
  );
};
