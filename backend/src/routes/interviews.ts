import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  auditLog,
  businesses,
  channels,
  conversations,
  customers,
  interviews,
  messages,
  messageTemplates,
  users,
} from "../db/schema.ts";
import { markMessageSent } from "../lib/conversation.ts";
import { AppError } from "../lib/errors.ts";
import { renderTemplate } from "../lib/templates.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireStaffOrAdmin } from "../middleware/requireStaffOrAdmin.ts";
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";
import {
  emitConversationUpdated,
  emitCustomerUpdated,
  emitMessageNew,
} from "../realtime/events.ts";
import { sendMessage } from "../services/send.ts";
import { ensureDefaultProductionTemplates } from "./templates.ts";

const IST_TIMEZONE = "Asia/Kolkata";

const listQuerySchema = z.object({
  status: z
    .enum(["upcoming", "scheduled", "rescheduled", "completed", "cancelled", "all"])
    .default("upcoming"),
  customerId: z.string().trim().min(1).max(80).optional(),
  interviewerUserId: z.string().trim().min(1).max(80).optional(),
  mine: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const createInterviewSchema = z
  .object({
    customerId: z.string().trim().min(1),
    scheduledAt: z.string().trim().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    durationMinutes: z.coerce.number().int().min(10).max(480).default(30),
    mode: z.enum(["online", "onsite"]).default("online"),
    locationOrLink: z.string().trim().max(500).optional().nullable(),
    interviewerUserId: z.string().trim().max(80).optional().nullable(),
    roleApplied: z.string().trim().max(120).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable(),
  })
  .refine((d) => Boolean(d.scheduledAt || (d.date && d.time)), {
    message: "Provide scheduledAt or both date and time",
  });

const updateInterviewSchema = z
  .object({
    scheduledAt: z.string().trim().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    durationMinutes: z.coerce.number().int().min(10).max(480).optional(),
    mode: z.enum(["online", "onsite"]).optional(),
    locationOrLink: z.string().trim().max(500).optional().nullable(),
    interviewerUserId: z.string().trim().max(80).optional().nullable(),
    roleApplied: z.string().trim().max(120).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable(),
    status: z.enum(["scheduled", "rescheduled", "completed", "cancelled"]).optional(),
    cancelReason: z.string().trim().max(500).optional().nullable(),
  })
  .partial();

const cancelSchema = z.object({
  reason: z.string().trim().max(500).optional().nullable(),
});

const sendConfirmationSchema = z.object({
  templateId: z.string().trim().min(1).optional(),
  variables: z.record(z.string(), z.string().max(500)).optional(),
});

function parseScheduledDate(input: { scheduledAt?: string; date?: string; time?: string }): Date {
  if (input.scheduledAt) {
    const d = new Date(input.scheduledAt);
    if (isNaN(d.getTime())) {
      throw new AppError(400, "Invalid scheduledAt date", "VALIDATION_ERROR");
    }
    return d;
  }
  if (input.date && input.time) {
    const d = new Date(`${input.date}T${input.time}:00+05:30`);
    if (isNaN(d.getTime())) {
      throw new AppError(400, "Invalid date or time", "VALIDATION_ERROR");
    }
    return d;
  }
  throw new AppError(400, "Interview date and time are required", "VALIDATION_ERROR");
}

function formatIstDate(d: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function formatIstTime(d: Date): string {
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: IST_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(d) + " IST"
  );
}

async function enrichInterviewRows(
  businessId: string,
  rows: Array<typeof interviews.$inferSelect>,
) {
  if (rows.length === 0) return [];

  const customerIds = [...new Set(rows.map((r) => r.customerId))];
  const interviewerIds = [
    ...new Set(rows.map((r) => r.interviewerUserId).filter((v): v is string => Boolean(v))),
  ];

  const [custRows, convRows, userRows] = await Promise.all([
    db
      .select({
        id: customers.id,
        name: customers.name,
        handleOrPhone: customers.handleOrPhone,
        channelId: customers.channelId,
        leadStage: customers.leadStage,
        roleApplied: customers.roleApplied,
        jobPreferences: customers.jobPreferences,
        leadCategory: customers.leadCategory,
      })
      .from(customers)
      .where(and(eq(customers.businessId, businessId), inArray(customers.id, customerIds))),
    db
      .select({
        id: conversations.id,
        customerId: conversations.customerId,
        channelId: conversations.channelId,
      })
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), inArray(conversations.customerId, customerIds))),
    interviewerIds.length > 0
      ? db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(and(eq(users.businessId, businessId), inArray(users.id, interviewerIds)))
      : Promise.resolve([]),
  ]);

  const channelIds = [...new Set(custRows.map((c) => c.channelId))];
  const chanRows =
    channelIds.length > 0
      ? await db
          .select({ id: channels.id, type: channels.type })
          .from(channels)
          .where(inArray(channels.id, channelIds))
      : [];

  const chanById = new Map(chanRows.map((ch) => [ch.id, ch.type]));
  const custById = new Map(custRows.map((c) => [c.id, c]));
  const convByCust = new Map(convRows.map((cv) => [cv.customerId, cv.id]));
  const userById = new Map(userRows.map((u) => [u.id, u]));

  return rows.map((iv) => {
    const c = custById.get(iv.customerId);
    const prefRole = Array.isArray(c?.jobPreferences?.roles) ? c.jobPreferences.roles[0] : undefined;
    const interviewer = iv.interviewerUserId ? (userById.get(iv.interviewerUserId) ?? null) : null;
    return {
      ...iv,
      candidate: c
        ? {
            id: c.id,
            name: c.name,
            handleOrPhone: c.handleOrPhone,
            channel: (chanById.get(c.channelId) ?? "whatsapp") as "whatsapp" | "instagram",
            leadStage: c.leadStage,
            roleApplied: iv.roleApplied ?? c.roleApplied ?? prefRole ?? c.leadCategory ?? null,
            conversationId: iv.conversationId ?? convByCust.get(c.id) ?? null,
          }
        : null,
      interviewer,
    };
  });
}

export const interviewRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /interviews - List interviews (role-scoped)
  app.get(
    "/interviews",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid query parameters", "VALIDATION_ERROR");
      }

      const { status, customerId, interviewerUserId, mine, page, limit } = parsed.data;
      const businessId = request.user.businessId;
      const offset = (page - 1) * limit;

      const conditions: SQL[] = [eq(interviews.businessId, businessId)];
      if (customerId) conditions.push(eq(interviews.customerId, customerId));
      if (interviewerUserId) conditions.push(eq(interviews.interviewerUserId, interviewerUserId));
      if (mine === "true") {
        conditions.push(eq(interviews.interviewerUserId, request.user.sub));
      }

      if (status === "upcoming") {
        const nowMinus1h = new Date(Date.now() - 60 * 60 * 1000);
        conditions.push(inArray(interviews.status, ["scheduled", "rescheduled"]));
        conditions.push(gte(interviews.scheduledAt, nowMinus1h));
      } else if (status !== "all") {
        conditions.push(eq(interviews.status, status));
      }

      if (request.user.role === "employee") {
        const assignedCustomers = db
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.businessId, businessId), eq(customers.assignedToUserId, request.user.sub)));
        conditions.push(
          or(
            eq(interviews.interviewerUserId, request.user.sub),
            inArray(interviews.customerId, assignedCustomers),
          )!,
        );
      } else if (request.user.role === "team_lead") {
        const teamEmployees = db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.businessId, businessId), eq(users.role, "employee")));
        const accessibleCustomers = db
          .select({ id: customers.id })
          .from(customers)
          .where(
            and(
              eq(customers.businessId, businessId),
              or(
                eq(customers.assignedToUserId, request.user.sub),
                isNull(customers.assignedToUserId),
                inArray(customers.assignedToUserId, teamEmployees),
              ),
            ),
          );
        conditions.push(
          or(
            eq(interviews.interviewerUserId, request.user.sub),
            inArray(interviews.customerId, accessibleCustomers),
          )!,
        );
      }

      const whereClause = and(...conditions);
      const orderExpr =
        status === "upcoming" ? asc(interviews.scheduledAt) : desc(interviews.scheduledAt);

      const [rows, countRows] = await Promise.all([
        db
          .select()
          .from(interviews)
          .where(whereClause)
          .orderBy(orderExpr)
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
          .from(interviews)
          .where(whereClause),
      ]);

      const enriched = await enrichInterviewRows(businessId, rows);
      return {
        interviews: enriched,
        pagination: {
          page,
          limit,
          total: Number(countRows[0]?.count ?? 0),
        },
      };
    },
  );

  // GET /customers/:id/interviews - Interviews for a single candidate
  app.get<{ Params: { id: string } }>(
    "/customers/:id/interviews",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const businessId = request.user.businessId;
      const [cust] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.id, request.params.id), eq(customers.businessId, businessId)));
      if (!cust) throw new AppError(404, "Candidate not found", "NOT_FOUND");

      const rows = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.businessId, businessId), eq(interviews.customerId, cust.id)))
        .orderBy(desc(interviews.scheduledAt));

      return { interviews: await enrichInterviewRows(businessId, rows) };
    },
  );

  // POST /interviews - Schedule a new interview
  app.post(
    "/interviews",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request, reply) => {
      const parsed = createInterviewSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(
          400,
          parsed.error.issues[0]?.message ?? "Invalid interview payload",
          "VALIDATION_ERROR",
          parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        );
      }

      const input = parsed.data;
      const businessId = request.user.businessId;
      const scheduledAt = parseScheduledDate({
        ...(input.scheduledAt !== undefined ? { scheduledAt: input.scheduledAt } : {}),
        ...(input.date !== undefined ? { date: input.date } : {}),
        ...(input.time !== undefined ? { time: input.time } : {}),
      });

      const [cust] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.id, input.customerId), eq(customers.businessId, businessId)));
      if (!cust) {
        throw new AppError(404, "Candidate not found", "NOT_FOUND");
      }

      if (input.interviewerUserId) {
        const [interviewer] = await db
          .select({ id: users.id, active: users.active })
          .from(users)
          .where(and(eq(users.id, input.interviewerUserId), eq(users.businessId, businessId)));
        if (!interviewer) {
          throw new AppError(404, "Interviewer not found", "USER_NOT_FOUND");
        }
        if (!interviewer.active) {
          throw new AppError(400, "Interviewer account is inactive", "USER_INACTIVE");
        }
      }

      const [conv] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.customerId, cust.id), eq(conversations.businessId, businessId)))
        .limit(1);

      const prefRole = Array.isArray(cust.jobPreferences?.roles) ? cust.jobPreferences.roles[0] : undefined;
      const roleApplied = input.roleApplied?.trim() || cust.roleApplied || prefRole || null;

      const [created] = await db
        .insert(interviews)
        .values({
          businessId,
          customerId: cust.id,
          conversationId: conv?.id ?? null,
          scheduledAt,
          durationMinutes: input.durationMinutes,
          mode: input.mode,
          locationOrLink: input.locationOrLink?.trim() || null,
          interviewerUserId: input.interviewerUserId || null,
          roleApplied,
          status: "scheduled",
          notes: input.notes?.trim() || null,
          createdByUserId: request.user.sub,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "Failed to schedule interview", "INTERNAL_ERROR");
      }

      if (cust.leadStage === "new" || cust.leadStage === "screened" || cust.leadStage === "shortlisted") {
        await db
          .update(customers)
          .set({ leadStage: "interview" })
          .where(and(eq(customers.id, cust.id), eq(customers.businessId, businessId)));

        await db.insert(auditLog).values({
          businessId,
          actorId: request.user.sub,
          actorType: request.user.role,
          action: "lead_stage_changed",
          details: { customerId: cust.id, fromStage: cust.leadStage, toStage: "interview" },
        });
      }

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "interview_scheduled",
        conversationId: conv?.id ?? null,
        details: {
          customerId: cust.id,
          interviewId: created.id,
          scheduledAt: scheduledAt.toISOString(),
          mode: created.mode,
          interviewerUserId: created.interviewerUserId,
        },
      });

      emitCustomerUpdated(businessId, { customerId: cust.id });

      const [enriched] = await enrichInterviewRows(businessId, [created]);
      return reply.status(201).send({ interview: enriched ?? created });
    },
  );

  // PATCH /interviews/:id - Reschedule or update an interview
  app.patch<{ Params: { id: string } }>(
    "/interviews/:id",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const parsed = updateInterviewSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid interview update payload", "VALIDATION_ERROR");
      }

      const input = parsed.data;
      const businessId = request.user.businessId;

      const [existing] = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, request.params.id), eq(interviews.businessId, businessId)));
      if (!existing) {
        throw new AppError(404, "Interview not found", "NOT_FOUND");
      }

      if (input.interviewerUserId) {
        const [interviewer] = await db
          .select({ id: users.id, active: users.active })
          .from(users)
          .where(and(eq(users.id, input.interviewerUserId), eq(users.businessId, businessId)));
        if (!interviewer) throw new AppError(404, "Interviewer not found", "USER_NOT_FOUND");
        if (!interviewer.active) throw new AppError(400, "Interviewer account is inactive", "USER_INACTIVE");
      }

      const updates: Partial<typeof interviews.$inferInsert> = {};
      let timeChanged = false;
      if (input.scheduledAt || (input.date && input.time)) {
        const nextDate = parseScheduledDate({
          ...(input.scheduledAt !== undefined ? { scheduledAt: input.scheduledAt } : {}),
          ...(input.date !== undefined ? { date: input.date } : {}),
          ...(input.time !== undefined ? { time: input.time } : {}),
        });
        if (nextDate.getTime() !== existing.scheduledAt.getTime()) {
          updates.scheduledAt = nextDate;
          timeChanged = true;
        }
      }
      if (input.durationMinutes !== undefined) updates.durationMinutes = input.durationMinutes;
      if (input.mode !== undefined) updates.mode = input.mode;
      if (input.locationOrLink !== undefined) updates.locationOrLink = input.locationOrLink?.trim() || null;
      if (input.interviewerUserId !== undefined) updates.interviewerUserId = input.interviewerUserId || null;
      if (input.roleApplied !== undefined) updates.roleApplied = input.roleApplied?.trim() || null;
      if (input.notes !== undefined) updates.notes = input.notes?.trim() || null;
      if (input.cancelReason !== undefined) updates.cancelReason = input.cancelReason?.trim() || null;

      if (input.status !== undefined) {
        updates.status = input.status;
      } else if (timeChanged && existing.status !== "cancelled" && existing.status !== "completed") {
        updates.status = "rescheduled";
      }

      if (Object.keys(updates).length > 0) {
        const [updated] = await db
          .update(interviews)
          .set(updates)
          .where(and(eq(interviews.id, existing.id), eq(interviews.businessId, businessId)))
          .returning();

        const action =
          updates.status === "cancelled"
            ? "interview_cancelled"
            : updates.status === "completed"
              ? "interview_completed"
              : timeChanged || updates.status === "rescheduled"
                ? "interview_rescheduled"
                : "interview_updated";

        await db.insert(auditLog).values({
          businessId,
          actorId: request.user.sub,
          actorType: request.user.role,
          action,
          conversationId: existing.conversationId ?? null,
          details: {
            customerId: existing.customerId,
            interviewId: existing.id,
            scheduledAt: (updates.scheduledAt ?? existing.scheduledAt).toISOString(),
            status: updates.status ?? existing.status,
          },
        });

        emitCustomerUpdated(businessId, { customerId: existing.customerId });
        const [enriched] = updated ? await enrichInterviewRows(businessId, [updated]) : [];
        return { interview: enriched ?? updated ?? existing };
      }

      const [enriched] = await enrichInterviewRows(businessId, [existing]);
      return { interview: enriched ?? existing };
    },
  );

  // POST /interviews/:id/cancel - Cancel an interview
  app.post<{ Params: { id: string } }>(
    "/interviews/:id/cancel",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const parsed = cancelSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid cancel payload", "VALIDATION_ERROR");
      }

      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, request.params.id), eq(interviews.businessId, businessId)));
      if (!existing) {
        throw new AppError(404, "Interview not found", "NOT_FOUND");
      }

      const [updated] = await db
        .update(interviews)
        .set({
          status: "cancelled",
          cancelReason: parsed.data.reason?.trim() || existing.cancelReason || null,
        })
        .where(and(eq(interviews.id, existing.id), eq(interviews.businessId, businessId)))
        .returning();

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "interview_cancelled",
        conversationId: existing.conversationId ?? null,
        details: {
          customerId: existing.customerId,
          interviewId: existing.id,
          reason: parsed.data.reason ?? null,
        },
      });

      emitCustomerUpdated(businessId, { customerId: existing.customerId });
      const [enriched] = updated ? await enrichInterviewRows(businessId, [updated]) : [];
      return { interview: enriched ?? updated ?? existing };
    },
  );

  // POST /interviews/:id/send-confirmation - Send confirmation via recruitment template
  app.post<{ Params: { id: string } }>(
    "/interviews/:id/send-confirmation",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const parsed = sendConfirmationSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid confirmation payload", "VALIDATION_ERROR");
      }

      const businessId = request.user.businessId;
      const [iv] = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, request.params.id), eq(interviews.businessId, businessId)));
      if (!iv) {
        throw new AppError(404, "Interview not found", "NOT_FOUND");
      }
      if (iv.status === "cancelled") {
        throw new AppError(409, "Cannot send confirmation for a cancelled interview", "INTERVIEW_CANCELLED");
      }

      const [cust] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.id, iv.customerId), eq(customers.businessId, businessId)));
      if (!cust) {
        throw new AppError(404, "Candidate not found", "NOT_FOUND");
      }

      const [chan] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.id, cust.channelId), eq(channels.businessId, businessId)));
      if (!chan) {
        throw new AppError(409, "Candidate channel not configured", "CHANNEL_NOT_FOUND");
      }

      const [biz] = await db
        .select({ id: businesses.id, name: businesses.name })
        .from(businesses)
        .where(eq(businesses.id, businessId));

      await ensureDefaultProductionTemplates(businessId);

      let template: typeof messageTemplates.$inferSelect | undefined;
      if (parsed.data.templateId) {
        [template] = await db
          .select()
          .from(messageTemplates)
          .where(
            and(
              eq(messageTemplates.id, parsed.data.templateId),
              eq(messageTemplates.businessId, businessId),
              eq(messageTemplates.isActive, true),
            ),
          );
      } else {
        const interviewTemplates = await db
          .select()
          .from(messageTemplates)
          .where(
            and(
              eq(messageTemplates.businessId, businessId),
              eq(messageTemplates.category, "interview"),
              eq(messageTemplates.isActive, true),
            ),
          );
        template =
          interviewTemplates.find((t) => t.name === "Interview Invitation") ??
          interviewTemplates.find((t) => t.name === "Interview Reminder") ??
          interviewTemplates[0];
      }

      if (!template) {
        throw new AppError(404, "No active interview template found", "TEMPLATE_NOT_FOUND");
      }

      const prefRole = Array.isArray(cust.jobPreferences?.roles) ? cust.jobPreferences.roles[0] : undefined;
      const vars: Record<string, string> = {
        CandidateName: cust.name || cust.handleOrPhone,
        JobTitle: iv.roleApplied || cust.roleApplied || prefRole || cust.leadCategory || "Open Role",
        CompanyName: biz?.name || "Knowvya",
        InterviewDate: formatIstDate(iv.scheduledAt),
        InterviewTime: formatIstTime(iv.scheduledAt),
        InterviewLocation:
          iv.locationOrLink || (iv.mode === "online" ? "Online Video Call" : "Knowvya Office"),
        ...(parsed.data.variables ?? {}),
      };

      const { text: renderedText, missing } = renderTemplate(template.body, vars);
      if (missing.length > 0) {
        throw new AppError(
          400,
          `Missing template variables: ${missing.join(", ")}`,
          "TEMPLATE_VARIABLES_MISSING",
        );
      }

      // Ensure conversation exists
      let [conv] = await db
        .select()
        .from(conversations)
        .where(and(eq(conversations.customerId, cust.id), eq(conversations.businessId, businessId)))
        .limit(1);

      if (!conv) {
        const [newConv] = await db
          .insert(conversations)
          .values({
            businessId,
            customerId: cust.id,
            channelId: chan.id,
            state: "owner_handling",
            tag: "interview_scheduled",
            lastMessageAt: new Date(),
          })
          .returning();
        conv = newConv;
      } else {
        await db
          .update(conversations)
          .set({
            state: "owner_handling",
            tag: "interview_scheduled",
            lastMessageAt: new Date(),
          })
          .where(eq(conversations.id, conv.id));
      }

      if (!conv) {
        throw new AppError(500, "Failed to locate conversation", "INTERNAL_ERROR");
      }

      const [queuedMsg] = await db
        .insert(messages)
        .values({
          conversationId: conv.id,
          businessId,
          direction: "outbound",
          senderType: "owner",
          senderId: request.user.sub,
          content: renderedText,
          mediaUrls: [],
          deliveryStatus: "queued",
          metadata: {
            templateId: template.id,
            templateName: template.name,
            interviewId: iv.id,
          },
        })
        .returning();

      let metaMessageId: string | null = null;
      try {
        const sent = await sendMessage({
          channelType: chan.type,
          recipient: cust.handleOrPhone,
          text: renderedText,
          mediaUrls: [],
          businessId,
          conversationId: conv.id,
        });
        metaMessageId = sent?.metaMessageId ?? null;
      } catch (err) {
        if (queuedMsg) {
          await db
            .update(messages)
            .set({ deliveryStatus: "failed" })
            .where(eq(messages.id, queuedMsg.id));
          emitMessageNew({ ...queuedMsg, deliveryStatus: "failed" });
        }
        throw new AppError(
          502,
          err instanceof Error ? err.message : "Failed to send interview confirmation",
          "SEND_FAILED",
        );
      }

      if (queuedMsg) {
        await markMessageSent(db, queuedMsg.id, metaMessageId);
      }
      const sentMsg = queuedMsg
        ? { ...queuedMsg, deliveryStatus: "sent" as const, ...(metaMessageId ? { metaMessageId } : {}) }
        : queuedMsg;

      const sentAt = new Date();
      const [updatedIv] = await db
        .update(interviews)
        .set({ confirmationSentAt: sentAt })
        .where(and(eq(interviews.id, iv.id), eq(interviews.businessId, businessId)))
        .returning();

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "interview_confirmation_sent",
        conversationId: conv.id,
        details: {
          customerId: cust.id,
          interviewId: iv.id,
          templateId: template.id,
          templateName: template.name,
          messageId: sentMsg?.id ?? null,
        },
      });

      emitMessageNew(sentMsg);
      emitConversationUpdated(businessId, {
        conversationId: conv.id,
        state: "owner_handling",
        tag: "interview_scheduled",
      });
      emitCustomerUpdated(businessId, { customerId: cust.id });

      const [enriched] = updatedIv ? await enrichInterviewRows(businessId, [updatedIv]) : [];
      return {
        ok: true,
        interview: enriched ?? updatedIv ?? iv,
        message: sentMsg,
        renderedText,
      };
    },
  );
};
