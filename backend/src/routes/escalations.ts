import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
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
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";
import { emitEscalationAssigned } from "../realtime/events.ts";

const escalationsQuerySchema = z.object({
  resolved: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  from: z.string().optional(),
  to: z.string().optional(),
});

const assignSchema = z.object({
  userId: z.string().min(1).nullable(),
  handoffNotes: z.string().trim().max(1000).optional(),
});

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

      if (request.user.role !== "employee") {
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
        })
        .from(escalations)
        .innerJoin(conversations, eq(escalations.conversationId, conversations.id))
        .innerJoin(customers, eq(conversations.customerId, customers.id))
        .leftJoin(channels, eq(conversations.channelId, channels.id))
        .leftJoin(users, eq(escalations.assignedToUserId, users.id))
        .leftJoinLateral(lastMessage, sql`true`)
        .where(whereClause)
        .orderBy(asc(escalations.createdAt));

      const enriched = rows.map((row) => {
        const lastMsg = row.lastMessage?.createdAt ? row.lastMessage : null;
        return {
          ...row.escalation,
          assignedTo: row.assignedTo?.id ? row.assignedTo : null,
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

  // POST /escalations/:id/assign - Assign or transfer lead/escalation (Team Lead or above)
  app.post<{ Params: { id: string } }>(
    "/escalations/:id/assign",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const parsed = assignSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError(400, "Invalid assign payload", "VALIDATION_ERROR");
      }

      const { userId, handoffNotes } = parsed.data;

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
              eq(users.active, true),
            ),
          );

        // Re-check in code as well as in SQL (defence in depth).
        if (
          !targetUser ||
          targetUser.id !== userId ||
          targetUser.businessId !== businessId ||
          targetUser.role === "super_admin" ||
          !targetUser.active
        ) {
          throw new AppError(400, "Assignee must be an active non-super-admin member of this business", "INVALID_ASSIGNEE");
        }
        assignedUserRef = { id: targetUser.id, name: targetUser.name };
      }

      // 3. Update escalation (only while still open)
      const [updated] = await db
        .update(escalations)
        .set({
          assignedToUserId: userId,
          assignedByUserId: userId === null ? null : request.user.sub,
          assignedAt: userId === null ? null : new Date(),
        })
        .where(
          and(
            eq(escalations.id, id),
            eq(escalations.businessId, businessId),
            isNull(escalations.resolvedAt),
          ),
        )
        .returning();

      if (!updated) {
        throw new AppError(409, "Escalation is already resolved", "ESCALATION_RESOLVED");
      }

      // 3a. Persist lead ownership on customers.assignedToUserId
      const [convRow] = await db
        .select({ customerId: conversations.customerId })
        .from(conversations)
        .where(eq(conversations.id, existing.conversationId));
      if (convRow?.customerId) {
        await db
          .update(customers)
          .set({ assignedToUserId: userId })
          .where(and(eq(customers.id, convRow.customerId), eq(customers.businessId, businessId)));
      }

      // 4. Audit log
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
          ...(handoffNotes ? { handoffNotes } : {}),
        },
      });

      // 5. Emit real-time event
      emitEscalationAssigned(businessId, {
        escalationId: id,
        conversationId: existing.conversationId,
        assignedToUserId: userId,
      }, existing.assignedToUserId);

      return {
        escalation: {
          ...updated,
          assignedTo: assignedUserRef,
        },
      };
    },
  );
};
