import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  aiDecisions,
  auditLog,
  broadcastSegmentEnum,
  channels,
  conversations,
  customers,
  escalations,
  messages,
  orderItems,
  orders,
  users,
} from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import {
  lastOrderAtSql,
  orderStatsSubquery,
  ordersCountSql,
  segmentCountsSelect,
  SEGMENTS,
  segmentsFor,
  segmentWhere,
  totalSpendSql,
  type OrderStats,
  type Segment,
} from "../lib/segments.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireTeamLeadOrAbove as requireAdmin } from "../middleware/requireTeamLeadOrAbove.ts";
import { emitCustomerUpdated } from "../realtime/events.ts";

type CustomerRow = typeof customers.$inferSelect;

const listQuerySchema = z.object({
  segment: z.enum(SEGMENTS).default("all"),
  // Empty search is ignored rather than rejected.
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
  city: z.string().trim().max(80).optional().transform((v) => v || undefined),
  language: z.string().trim().max(40).optional().transform((v) => v || undefined),
  channel: z.enum(["whatsapp", "instagram"]).optional(),
  type: z.enum(["all", "customer", "lead"]).default("all"),
  leadStage: z.enum(["new", "screened", "shortlisted", "interview", "placed", "rejected"]).optional(),
  experienceLevel: z.string().trim().max(40).optional(),
  leadCategory: z.string().trim().max(60).optional(),
  assignedToUserId: z.string().trim().max(60).optional(),
  sort: z.enum(["recent", "spend", "orders", "name"]).default("recent"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === "" ? null : v));

const patchSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).nullable(),
  city: nullableText(80),
  notes: nullableText(2000),
  isFavourite: z.boolean(),
  isPriority: z.boolean(),
  optedOut: z.boolean(),
  contactTypeOverride: z.enum(["customer"]).nullable(),
  leadStage: z.enum(["new", "screened", "shortlisted", "interview", "placed", "rejected"]),
  experienceYears: z.number().int().min(0).max(50).nullable(),
  experienceLevel: nullableText(40),
  jobPreferences: z.object({
    roles: z.array(z.string()).optional(),
    shift: z.string().optional(),
    locations: z.array(z.string()).optional(),
    expectedCtc: z.string().optional(),
  }),
  skills: z.array(z.string()),
  leadCategory: nullableText(60),
  fitScore: z.number().int().min(0).max(100).nullable(),
  resumeUrl: nullableText(500),
  assignedToUserId: nullableText(60),
}).partial();

const createLeadSchema = z.object({
  name: z.string().trim().min(1).max(100),
  handleOrPhone: z.string().trim().min(3).max(80),
  channel: z.enum(["whatsapp", "instagram"]).default("whatsapp"),
  city: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  leadStage: z.enum(["new", "screened", "shortlisted", "interview", "placed", "rejected"]).default("new"),
  experienceYears: z.coerce.number().int().min(0).max(50).optional().nullable(),
  experienceLevel: z.string().trim().max(40).optional().nullable(),
  skills: z.array(z.string()).optional().default([]),
  jobPreferences: z
    .object({
      roles: z.array(z.string()).optional(),
      shift: z.string().optional(),
      locations: z.array(z.string()).optional(),
      expectedCtc: z.string().optional(),
    })
    .optional()
    .default({}),
  leadCategory: z.string().trim().max(60).optional().nullable(),
  fitScore: z.coerce.number().int().min(0).max(100).optional().nullable(),
  assignedToUserId: z.string().trim().max(60).optional().nullable(),
});

const importLeadsSchema = z.object({
  leads: z.array(createLeadSchema).min(1).max(500),
});

function parseOrThrow<T extends z.ZodType>(schema: T, data: unknown, message: string): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(
      400,
      message,
      "VALIDATION_ERROR",
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return parsed.data;
}

/** Escape LIKE wildcards so user input matches literally. */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, "\\$&");

const qb = new QueryBuilder();

/** Latest conversation per customer (LATERAL join on the outer customers row). */
const latestConversation = () =>
  qb
    .select({
      id: conversations.id,
      state: conversations.state,
      lastMessageAt: conversations.lastMessageAt,
    })
    .from(conversations)
    .where(eq(conversations.customerId, customers.id))
    .orderBy(sql`${conversations.lastMessageAt} desc nulls last`, desc(conversations.createdAt))
    .limit(1)
    .as("latest_conv");

/** Fields for CustomerListItem: customer + channel + latest conversation + order stats. */
function itemFields(stats: OrderStats, latest: ReturnType<typeof latestConversation>) {
  return {
    customer: customers,
    channelType: channels.type,
    conversationId: latest.id,
    conversationState: latest.state,
    lastMessageAt: latest.lastMessageAt,
    ordersCount: ordersCountSql(stats),
    totalSpend: totalSpendSql(stats),
    lastOrderAt: lastOrderAtSql(stats),
  };
}

interface ItemRow {
  customer: CustomerRow;
  channelType: "whatsapp" | "instagram" | null;
  conversationId: string | null;
  conversationState: string | null;
  lastMessageAt: Date | null;
  ordersCount: number | null;
  totalSpend: number | string | null;
  lastOrderAt: Date | null;
}

/** Public CustomerListItem shape (docs/contracts.md, "Customers"). */
export function toCustomerItem(row: ItemRow, now: Date = new Date()) {
  const c = row.customer;
  const ordersCount = Number(row.ordersCount ?? 0);
  const lastOrderAt = row.lastOrderAt ?? null;
  return {
    id: c.id,
    name: c.name,
    handleOrPhone: c.handleOrPhone,
    channel: (row.channelType ?? "whatsapp") as "whatsapp" | "instagram",
    city: c.city ?? null,
    language: c.language ?? null,
    notes: c.notes ?? null,
    isFavourite: Boolean(c.isFavourite),
    isPriority: Boolean(c.isPriority),
    optedOut: Boolean(c.optedOut),
    optedOutAt: c.optedOutAt ?? null,
    createdAt: c.createdAt,
    conversationId: row.conversationId ?? null,
    conversationState: row.conversationState ?? null,
    lastMessageAt: row.lastMessageAt ?? null,
    ordersCount,
    contactType: c.contactTypeOverride === "customer" || ordersCount > 0 ? ("customer" as const) : ("lead" as const),
    leadStage: c.leadStage ?? "new",
    experienceYears: c.experienceYears ?? null,
    experienceLevel: c.experienceLevel ?? null,
    jobPreferences: c.jobPreferences ?? {},
    skills: Array.isArray(c.skills) ? c.skills : [],
    leadCategory: c.leadCategory ?? null,
    fitScore: c.fitScore ?? null,
    resumeUrl: c.resumeUrl ?? null,
    assignedToUserId: c.assignedToUserId ?? null,
    totalSpend: Number(row.totalSpend ?? 0),
    lastOrderAt,
    segments: segmentsFor(
      {
        isFavourite: Boolean(c.isFavourite),
        isPriority: Boolean(c.isPriority),
        leadStage: c.leadStage,
        createdAt: c.createdAt,
        ordersCount,
        lastOrderAt,
      },
      now,
    ),
  };
}

const ORDER_BY: Record<"recent" | "spend" | "orders" | "name", (s: OrderStats, l: ReturnType<typeof latestConversation>) => SQL[]> = {
  recent: (_s, l) => [sql`${l.lastMessageAt} desc nulls last`, desc(customers.createdAt), asc(customers.id)],
  spend: (s) => [sql`${totalSpendSql(s)} desc`, desc(customers.createdAt), asc(customers.id)],
  orders: (s) => [sql`${ordersCountSql(s)} desc`, desc(customers.createdAt), asc(customers.id)],
  name: () => [sql`${customers.name} asc nulls last`, asc(customers.id)],
};

/** One customer as a CustomerListItem, or 404. */
async function loadCustomerItem(id: string, businessId: string) {
  const stats = orderStatsSubquery(businessId);
  const latest = latestConversation();
  const [row] = await db
    .select(itemFields(stats, latest))
    .from(customers)
    .leftJoin(channels, eq(channels.id, customers.channelId))
    .leftJoin(stats, eq(stats.customerId, customers.id))
    .leftJoinLateral(latest, sql`true`)
    .where(and(eq(customers.id, id), eq(customers.businessId, businessId)));
  if (!row) throw new AppError(404, "Customer not found", "NOT_FOUND");
  return toCustomerItem(row as ItemRow);
}

async function findCustomer(id: string, businessId: string): Promise<CustomerRow> {
  const [row] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), eq(customers.businessId, businessId)));
  if (!row) throw new AppError(404, "Customer not found", "NOT_FOUND");
  return row;
}

export const customerRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /customers - Admin only. Paged list + per-segment counts.
  app.get("/customers", { preHandler: [authenticate, requireAdmin] }, async (request) => {
    const q = parseOrThrow(listQuerySchema, request.query, "Invalid query parameters");
    const businessId = request.user.businessId;
    const stats = orderStatsSubquery(businessId);
    const latest = latestConversation();

    const conditions: SQL[] = [segmentWhere(businessId, q.segment, { city: q.city, language: q.language }, stats)];
    if (q.type === "customer") conditions.push(sql`${ordersCountSql(stats)} >= 1`);
    if (q.type === "lead") conditions.push(sql`${ordersCountSql(stats)} = 0`);
    if (q.leadStage) conditions.push(eq(customers.leadStage, q.leadStage));
    if (q.experienceLevel) conditions.push(eq(customers.experienceLevel, q.experienceLevel));
    if (q.leadCategory) conditions.push(eq(customers.leadCategory, q.leadCategory));
    if (q.assignedToUserId) conditions.push(eq(customers.assignedToUserId, q.assignedToUserId));
    if (request.user.role === "team_lead") {
      // Team leads see their own leads, their team's (employees') leads, or unassigned leads.
      const teamEmployees = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.businessId, businessId), eq(users.role, "employee")));
      conditions.push(
        or(
          eq(customers.assignedToUserId, request.user.sub),
          isNull(customers.assignedToUserId),
          inArray(customers.assignedToUserId, teamEmployees),
        )!,
      );
    }
    if (q.channel) conditions.push(eq(channels.type, q.channel));
    if (q.search) {
      const pattern = `%${escapeLike(q.search)}%`;
      conditions.push(
        or(
          sql`${customers.name} ilike ${pattern}`,
          sql`${customers.handleOrPhone} ilike ${pattern}`,
          sql`${customers.city} ilike ${pattern}`,
        )!,
      );
    }
    const where = and(...conditions);

    const [rows, totalRows, countRows] = await Promise.all([
      db
        .select(itemFields(stats, latest))
        .from(customers)
        .leftJoin(channels, eq(channels.id, customers.channelId))
        .leftJoin(stats, eq(stats.customerId, customers.id))
        .leftJoinLateral(latest, sql`true`)
        .where(where)
        .orderBy(...ORDER_BY[q.sort](stats, latest))
        .limit(q.limit)
        .offset((q.page - 1) * q.limit),
      db
        .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
        .from(customers)
        .leftJoin(channels, eq(channels.id, customers.channelId))
        .leftJoin(stats, eq(stats.customerId, customers.id))
        .where(where),
      // Per-segment totals for the whole business (search and filters are not applied).
      db
        .select(segmentCountsSelect(stats))
        .from(customers)
        .leftJoin(stats, eq(stats.customerId, customers.id))
        .where(eq(customers.businessId, businessId)),
    ]);

    const now = new Date();
    const countsRow = (countRows[0] ?? {}) as Partial<Record<Segment, number>>;
    const counts = Object.fromEntries(
      SEGMENTS.map((s) => [s, Number(countsRow[s] ?? 0)]),
    ) as Record<Segment, number>;

    return {
      customers: rows.map((r) => toCustomerItem(r as ItemRow, now)),
      pagination: { page: q.page, limit: q.limit, total: Number(totalRows[0]?.count ?? 0) },
      counts,
      typeCounts: {
        all: counts.all,
        customers: counts.placed,
        leads: Math.max(0, counts.all - counts.placed),
      },
    };
  });

  // GET /customers/:id - Admin only
  app.get<{ Params: { id: string } }>(
    "/customers/:id",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => ({ customer: await loadCustomerItem(request.params.id, request.user.businessId) }),
  );

  // PATCH /customers/:id - Admin only. Profile, segment flags and opt-out.
  app.patch<{ Params: { id: string } }>(
    "/customers/:id",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const input = parseOrThrow(patchSchema, request.body ?? {}, "Invalid customer payload");
      const businessId = request.user.businessId;
      const existing = await findCustomer(request.params.id, businessId);

      const set: Partial<CustomerRow> = {};
      const changed: string[] = [];
      for (const key of [
        "name",
        "city",
        "notes",
        "isFavourite",
        "isPriority",
        "contactTypeOverride",
        "leadStage",
        "experienceYears",
        "experienceLevel",
        "jobPreferences",
        "skills",
        "leadCategory",
        "fitScore",
        "resumeUrl",
        "assignedToUserId",
      ] as const) {
        const value = input[key];
        if (value === undefined || value === existing[key]) continue;
        (set as Record<string, unknown>)[key] = value;
        changed.push(key);
      }

      const optChange =
        input.optedOut !== undefined && input.optedOut !== existing.optedOut ? input.optedOut : undefined;
      if (optChange !== undefined) {
        Object.assign(
          set,
          optChange
            ? { optedOut: true, optedOutAt: new Date(), optOutSource: "admin" }
            : { optedOut: false, optedOutAt: null, optOutSource: null },
        );
        changed.push("optedOut");
      }

      if (changed.length > 0) {
        const [updated] = await db
          .update(customers)
          .set(set)
          .where(and(eq(customers.id, existing.id), eq(customers.businessId, businessId)))
          .returning({ id: customers.id });
        if (!updated) throw new AppError(404, "Customer not found", "NOT_FOUND");

        const audit = (action: string, details: Record<string, unknown>) =>
          db.insert(auditLog).values({
            businessId,
            actorId: request.user.sub,
            actorType: request.user.role,
            action,
            details: { customerId: existing.id, ...details },
          });

        const profileFields = changed.filter((f) => f !== "optedOut");
        if (profileFields.length > 0) await audit("customer_updated", { fields: profileFields });
        if (optChange !== undefined) {
          await audit(optChange ? "customer_opted_out" : "customer_opted_in", { source: "admin" });
        }

        emitCustomerUpdated(businessId, { customerId: existing.id });
      }

      return { customer: await loadCustomerItem(existing.id, businessId) };
    },
  );

  // GET /customers/:id/orders - Admin only. Newest first, deleted orders excluded.
  app.get<{ Params: { id: string } }>(
    "/customers/:id/orders",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const businessId = request.user.businessId;
      const customer = await findCustomer(request.params.id, businessId);

      const rows = await db
        .select({
          id: orders.id,
          orderNo: orders.orderNo,
          status: orders.status,
          totalAmount: orders.totalAmount,
          createdAt: orders.createdAt,
          itemsCount: sql<number>`(select count(*)::int from ${orderItems}
            where ${orderItems.orderId} = ${orders.id} and ${orderItems.isDeleted} = false)`.mapWith(Number),
        })
        .from(orders)
        .where(
          and(eq(orders.businessId, businessId), eq(orders.customerId, customer.id), eq(orders.isDeleted, false)),
        )
        .orderBy(desc(orders.createdAt));

      return {
        orders: rows.map((o) => ({
          id: o.id,
          orderNo: o.orderNo,
          status: o.status,
          totalAmount: Number(o.totalAmount ?? 0),
          createdAt: o.createdAt,
          itemsCount: Number(o.itemsCount ?? 0),
        })),
      };
    },
  );

  // POST /customers - Manual lead creation
  app.post(
    "/customers",
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const input = parseOrThrow(createLeadSchema, request.body ?? {}, "Invalid lead payload");
      const businessId = request.user.businessId;

      const [chan] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.businessId, businessId), eq(channels.type, input.channel)));
      if (!chan) {
        throw new AppError(400, `No active ${input.channel} channel configured`, "CHANNEL_NOT_FOUND");
      }

      const [existing] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.channelId, chan.id), eq(customers.handleOrPhone, input.handleOrPhone)));
      if (existing) {
        throw new AppError(409, "A lead with this phone/handle already exists", "DUPLICATE_LEAD");
      }

      const [created] = await db
        .insert(customers)
        .values({
          businessId,
          channelId: chan.id,
          name: input.name,
          handleOrPhone: input.handleOrPhone,
          city: input.city ?? null,
          notes: input.notes ?? null,
          leadStage: input.leadStage,
          experienceYears: input.experienceYears ?? null,
          experienceLevel: input.experienceLevel ?? null,
          skills: input.skills,
          jobPreferences: input.jobPreferences as typeof customers.$inferInsert["jobPreferences"],
          leadCategory: input.leadCategory ?? null,
          fitScore: input.fitScore ?? null,
          assignedToUserId: input.assignedToUserId ?? null,
        })
        .returning();

      if (!created) throw new AppError(500, "Failed to create lead", "INTERNAL_ERROR");

      await db.insert(conversations).values({
        businessId,
        customerId: created.id,
        channelId: chan.id,
        state: "ai_active",
        tag: "new_enquiry",
      });

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "lead_created",
        details: { customerId: created.id, name: created.name, handleOrPhone: created.handleOrPhone },
      });

      return reply.status(201).send({ customer: await loadCustomerItem(created.id, businessId) });
    },
  );

  // POST /customers/import - Bulk CSV/JSON lead upload with duplicate detection
  app.post(
    "/customers/import",
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const input = parseOrThrow(importLeadsSchema, request.body ?? {}, "Invalid import payload");
      const businessId = request.user.businessId;

      const bizChannels = await db
        .select()
        .from(channels)
        .where(eq(channels.businessId, businessId));
      const channelByType = new Map(bizChannels.map((c) => [c.type, c.id]));

      let createdCount = 0;
      let skippedDuplicates = 0;
      const errors: Array<{ index: number; handleOrPhone: string; reason: string }> = [];

      await db.transaction(async (tx) => {
        for (let i = 0; i < input.leads.length; i++) {
          const row = input.leads[i]!;
          const channelId = channelByType.get(row.channel) ?? bizChannels[0]?.id;
          if (!channelId) {
            errors.push({ index: i, handleOrPhone: row.handleOrPhone, reason: "No channel available" });
            continue;
          }

          const [existing] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(and(eq(customers.channelId, channelId), eq(customers.handleOrPhone, row.handleOrPhone)));

          if (existing) {
            skippedDuplicates++;
            continue;
          }

          const [inserted] = await tx
            .insert(customers)
            .values({
              businessId,
              channelId,
              name: row.name,
              handleOrPhone: row.handleOrPhone,
              city: row.city ?? null,
              notes: row.notes ?? null,
              leadStage: row.leadStage,
              experienceYears: row.experienceYears ?? null,
              experienceLevel: row.experienceLevel ?? null,
              skills: row.skills,
              jobPreferences: row.jobPreferences as typeof customers.$inferInsert["jobPreferences"],
              leadCategory: row.leadCategory ?? null,
              fitScore: row.fitScore ?? null,
              assignedToUserId: row.assignedToUserId ?? null,
            })
            .returning({ id: customers.id });

          if (inserted) {
            await tx.insert(conversations).values({
              businessId,
              customerId: inserted.id,
              channelId,
              state: "ai_active",
              tag: "new_enquiry",
            });
            createdCount++;
          }
        }
      });

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "leads_imported",
        details: { createdCount, skippedDuplicates, errorCount: errors.length },
      });

      return reply.status(201).send({
        created: createdCount,
        skippedDuplicates,
        errors,
      });
    },
  );

  // DELETE /customers/:id - Delete a lead
  app.delete<{ Params: { id: string } }>(
    "/customers/:id",
    { preHandler: [authenticate, requireAdmin] },
    async (request, reply) => {
      const businessId = request.user.businessId;
      const existing = await findCustomer(request.params.id, businessId);

      await db.transaction(async (tx) => {
        const convRows = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.customerId, existing.id), eq(conversations.businessId, businessId)));
        const convIds = convRows.map((c) => c.id);

        if (convIds.length > 0) {
          await tx.delete(aiDecisions).where(inArray(aiDecisions.conversationId, convIds));
          await tx.delete(escalations).where(inArray(escalations.conversationId, convIds));
          await tx.delete(messages).where(inArray(messages.conversationId, convIds));
          await tx.delete(conversations).where(inArray(conversations.id, convIds));
        }

        await tx
          .delete(customers)
          .where(and(eq(customers.id, existing.id), eq(customers.businessId, businessId)));
      });

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "lead_deleted",
        details: { customerId: existing.id, name: existing.name },
      });

      return reply.status(204).send();
    },
  );
};
