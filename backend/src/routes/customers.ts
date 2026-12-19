import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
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
  interviews,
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
import { authenticate, type JwtPayload } from "../middleware/authenticate.ts";
import { requireTeamLeadOrAbove as requireAdmin } from "../middleware/requireTeamLeadOrAbove.ts";
import { emitConversationUpdated, emitCustomerUpdated } from "../realtime/events.ts";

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
  mine: z.enum(["true", "false"]).optional(),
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
  roleApplied: nullableText(120),
  source: nullableText(60),
  assignedToUserId: nullableText(60),
}).partial();

const createLeadSchema = z.object({
  name: z.string().trim().min(1).max(100),
  handleOrPhone: z.string().trim().min(3).max(80),
  channel: z.enum(["whatsapp", "instagram"]).default("whatsapp"),
  city: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  roleApplied: z.string().trim().max(120).optional().nullable(),
  source: z.string().trim().max(60).optional().nullable(),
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

const importPreviewRowSchema = z.object({
  name: z.string().trim().optional().default(""),
  handleOrPhone: z.string().trim().optional().default(""),
  channel: z.string().trim().optional().default("whatsapp"),
  roleApplied: z.string().trim().max(120).optional().nullable(),
  source: z.string().trim().max(60).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  experienceYears: z.union([z.number(), z.string()]).optional().nullable(),
  skills: z.union([z.array(z.string()), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

const importPreviewSchema = z.object({
  rows: z.array(importPreviewRowSchema).min(1).max(500),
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

export interface CustomerEnrichment {
  assignedTo?: { id: string; name: string } | null;
  nextInterview?: {
    id: string;
    scheduledAt: Date;
    mode: string;
    status: string;
    locationOrLink: string | null;
    interviewerName: string | null;
  } | null;
}

/** Public CustomerListItem shape (docs/contracts.md, "Customers"). */
export function toCustomerItem(row: ItemRow, now: Date = new Date(), extra?: CustomerEnrichment) {
  const c = row.customer;
  const ordersCount = Number(row.ordersCount ?? 0);
  const lastOrderAt = row.lastOrderAt ?? null;
  const prefRoles = Array.isArray(c.jobPreferences?.roles) ? c.jobPreferences.roles : [];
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
    resumeFileName: c.resumeFileName ?? null,
    resumeMimeType: c.resumeMimeType ?? null,
    resumeSizeBytes: c.resumeSizeBytes ?? null,
    roleApplied: c.roleApplied ?? prefRoles[0] ?? null,
    source: c.source ?? null,
    assignedToUserId: c.assignedToUserId ?? null,
    assignedTo: extra?.assignedTo ?? null,
    nextInterview: extra?.nextInterview ?? null,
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

/** Batch-load assigned recruiter names and next upcoming interview for customer rows. */
async function loadEnrichmentMap(businessId: string, rows: ItemRow[]): Promise<Map<string, CustomerEnrichment>> {
  const out = new Map<string, CustomerEnrichment>();
  if (rows.length === 0) return out;

  const customerIds = rows.map((r) => r.customer.id);
  const assignedIds = [...new Set(rows.map((r) => r.customer.assignedToUserId).filter((v): v is string => Boolean(v)))];

  // Fetch upcoming interviews for these candidates
  const nowMinus1h = new Date(Date.now() - 60 * 60 * 1000);
  let upcomingRows: Array<{
    id: string;
    customerId: string;
    scheduledAt: Date;
    mode: string;
    status: string;
    locationOrLink: string | null;
    interviewerUserId: string | null;
  }> = [];
  try {
    upcomingRows = await db
      .select({
        id: interviews.id,
        customerId: interviews.customerId,
        scheduledAt: interviews.scheduledAt,
        mode: interviews.mode,
        status: interviews.status,
        locationOrLink: interviews.locationOrLink,
        interviewerUserId: interviews.interviewerUserId,
      })
      .from(interviews)
      .where(
        and(
          eq(interviews.businessId, businessId),
          inArray(interviews.customerId, customerIds),
          inArray(interviews.status, ["scheduled", "rescheduled"]),
          gte(interviews.scheduledAt, nowMinus1h),
        ),
      )
      .orderBy(asc(interviews.scheduledAt));
  } catch {
    upcomingRows = [];
  }

  const interviewerIds = upcomingRows
    .map((i) => i.interviewerUserId)
    .filter((v): v is string => Boolean(v));
  const allUserIds = [...new Set([...assignedIds, ...interviewerIds])];

  const userMap = new Map<string, { id: string; name: string }>();
  if (allUserIds.length > 0) {
    try {
      const userRows = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.businessId, businessId), inArray(users.id, allUserIds)));
      for (const u of userRows) userMap.set(u.id, u);
    } catch {
      // ignore if mocked without users table
    }
  }

  const nextInterviewByCustomer = new Map<string, CustomerEnrichment["nextInterview"]>();
  for (const iv of upcomingRows) {
    if (!nextInterviewByCustomer.has(iv.customerId)) {
      nextInterviewByCustomer.set(iv.customerId, {
        id: iv.id,
        scheduledAt: iv.scheduledAt,
        mode: iv.mode,
        status: iv.status,
        locationOrLink: iv.locationOrLink,
        interviewerName: iv.interviewerUserId ? (userMap.get(iv.interviewerUserId)?.name ?? null) : null,
      });
    }
  }

  for (const r of rows) {
    const uid = r.customer.assignedToUserId;
    out.set(r.customer.id, {
      assignedTo: uid ? (userMap.get(uid) ?? { id: uid, name: "Recruiter" }) : null,
      nextInterview: nextInterviewByCustomer.get(r.customer.id) ?? null,
    });
  }
  return out;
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
  const typedRow = row as ItemRow;
  const enrichment = await loadEnrichmentMap(businessId, [typedRow]);
  return toCustomerItem(typedRow, new Date(), enrichment.get(typedRow.customer.id));
}

async function assertTeamLeadCanAccessCustomer(user: JwtPayload, customer: CustomerRow): Promise<void> {
  if (user.role !== "team_lead") return;
  if (!customer.assignedToUserId || customer.assignedToUserId === user.sub) return;
  const [assignee] = await db
    .select({ role: users.role })
    .from(users)
    .where(and(eq(users.id, customer.assignedToUserId), eq(users.businessId, user.businessId)));
  if (assignee?.role === "employee") return;
  throw new AppError(403, "Not allowed to access this candidate", "FORBIDDEN");
}

async function assertCanAssignRecruiter(
  user: JwtPayload,
  businessId: string,
  targetUserId: string | null,
): Promise<void> {
  if (user.role !== "hr_manager" && user.role !== "super_admin") {
    throw new AppError(403, "Only HR Manager or Super Admin can assign recruiters", "FORBIDDEN");
  }
  if (targetUserId === null) return;
  const [target] = await db
    .select({ id: users.id, active: users.active })
    .from(users)
    .where(and(eq(users.id, targetUserId), eq(users.businessId, businessId)));
  if (!target) {
    throw new AppError(404, "Recruiter user not found", "USER_NOT_FOUND");
  }
  if (!target.active) {
    throw new AppError(400, "Cannot assign to a deactivated user", "USER_INACTIVE");
  }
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
    if (q.mine === "true") {
      conditions.push(eq(customers.assignedToUserId, request.user.sub));
    } else if (q.assignedToUserId === "unassigned") {
      conditions.push(isNull(customers.assignedToUserId));
    } else if (q.assignedToUserId) {
      conditions.push(eq(customers.assignedToUserId, q.assignedToUserId));
    }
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
    const typedRows = rows as ItemRow[];
    const enrichment = await loadEnrichmentMap(businessId, typedRows);
    const countsRow = (countRows[0] ?? {}) as Partial<Record<Segment, number>>;
    const counts = Object.fromEntries(
      SEGMENTS.map((s) => [s, Number(countsRow[s] ?? 0)]),
    ) as Record<Segment, number>;

    return {
      customers: typedRows.map((r) => toCustomerItem(r, now, enrichment.get(r.customer.id))),
      pagination: { page: q.page, limit: q.limit, total: Number(totalRows[0]?.count ?? 0) },
      counts,
      typeCounts: {
        all: counts.all,
        customers: counts.placed,
        leads: Math.max(0, counts.all - counts.placed),
      },
    };
  });

  // GET /customers/:id - Admin / Team Lead (scoped)
  app.get<{ Params: { id: string } }>(
    "/customers/:id",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const existing = await findCustomer(request.params.id, request.user.businessId);
      await assertTeamLeadCanAccessCustomer(request.user, existing);
      return { customer: await loadCustomerItem(request.params.id, request.user.businessId) };
    },
  );

  // PATCH /customers/:id - Admin only. Profile, segment flags and opt-out.
  app.patch<{ Params: { id: string } }>(
    "/customers/:id",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const input = parseOrThrow(patchSchema, request.body ?? {}, "Invalid customer payload");
      const businessId = request.user.businessId;
      const existing = await findCustomer(request.params.id, businessId);
      await assertTeamLeadCanAccessCustomer(request.user, existing);

      if (input.assignedToUserId !== undefined && input.assignedToUserId !== existing.assignedToUserId) {
        await assertCanAssignRecruiter(request.user, businessId, input.assignedToUserId);
      }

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
        "roleApplied",
        "source",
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

        if (changed.includes("leadStage")) {
          await audit("lead_stage_changed", {
            fromStage: existing.leadStage,
            toStage: input.leadStage,
          });
        }
        if (changed.includes("assignedToUserId")) {
          await audit("recruiter_assigned", {
            assignedToUserId: input.assignedToUserId ?? null,
            previousAssignedToUserId: existing.assignedToUserId ?? null,
          });
        }
        const profileFields = changed.filter(
          (f) => f !== "optedOut" && f !== "leadStage" && f !== "assignedToUserId",
        );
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

      if (input.assignedToUserId) {
        await assertCanAssignRecruiter(request.user, businessId, input.assignedToUserId);
      }

      const [chan] = await db
        .select()
        .from(channels)
        .where(and(eq(channels.businessId, businessId), eq(channels.type, input.channel)));
      if (!chan) {
        throw new AppError(400, `No active ${input.channel} channel configured`, "CHANNEL_NOT_FOUND");
      }

      const normalizedHandle = input.handleOrPhone.trim();
      const [existing] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.channelId, chan.id), eq(customers.handleOrPhone, normalizedHandle)));
      if (existing) {
        throw new AppError(409, "A candidate with this phone/handle already exists", "DUPLICATE_LEAD");
      }

      const roleApplied = input.roleApplied?.trim() || null;
      const mergedJobPrefs = {
        ...input.jobPreferences,
        ...(roleApplied && !(input.jobPreferences.roles?.length) ? { roles: [roleApplied] } : {}),
      };

      const [created] = await db
        .insert(customers)
        .values({
          businessId,
          channelId: chan.id,
          name: input.name,
          handleOrPhone: normalizedHandle,
          city: input.city ?? null,
          notes: input.notes ?? null,
          roleApplied,
          source: input.source?.trim() || "manual",
          leadStage: input.leadStage,
          experienceYears: input.experienceYears ?? null,
          experienceLevel: input.experienceLevel ?? null,
          skills: input.skills,
          jobPreferences: mergedJobPrefs as typeof customers.$inferInsert["jobPreferences"],
          leadCategory: input.leadCategory ?? null,
          fitScore: input.fitScore ?? null,
          assignedToUserId: input.assignedToUserId ?? null,
        })
        .returning();

      if (!created) throw new AppError(500, "Failed to create candidate", "INTERNAL_ERROR");

      const [conv] = await db
        .insert(conversations)
        .values({
          businessId,
          customerId: created.id,
          channelId: chan.id,
          state: "ai_active",
          tag: "new_enquiry",
          lastMessageAt: new Date(),
        })
        .returning({ id: conversations.id });

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "lead_created",
        conversationId: conv?.id ?? null,
        details: {
          customerId: created.id,
          name: created.name,
          handleOrPhone: created.handleOrPhone,
          channel: input.channel,
          roleApplied,
          source: created.source,
        },
      });

      emitCustomerUpdated(businessId, { customerId: created.id });
      if (conv) {
        emitConversationUpdated(businessId, {
          conversationId: conv.id,
          state: "ai_active",
          tag: "new_enquiry",
        });
      }

      return reply.status(201).send({ customer: await loadCustomerItem(created.id, businessId) });
    },
  );

  // GET /customers/import/template - Download CSV template
  app.get(
    "/customers/import/template",
    { preHandler: [authenticate, requireAdmin] },
    async (_request, reply) => {
      const csv = [
        "name,handleOrPhone,channel,roleApplied,source,city,experienceYears,skills,notes",
        'Priya Nair,919876543210,whatsapp,Full Stack Developer,LinkedIn,Coimbatore,3,"React;Node.js;TypeScript",Immediate joiner',
        'Arjun Menon,@arjun_menon,instagram,Inside Sales Executive,Referral,Kochi,1,"CRM;B2B Sales",Prefers day shift',
      ].join("\n");
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="knowvya-candidates-template.csv"')
        .send(csv);
    },
  );

  // POST /customers/import/preview - Validate CSV rows and check duplicates before import
  app.post(
    "/customers/import/preview",
    { preHandler: [authenticate, requireAdmin] },
    async (request) => {
      const input = parseOrThrow(importPreviewSchema, request.body ?? {}, "Invalid preview payload");
      const businessId = request.user.businessId;

      const existingRows = await db
        .select({ handleOrPhone: customers.handleOrPhone })
        .from(customers)
        .where(eq(customers.businessId, businessId));
      const existingHandles = new Set(existingRows.map((r) => r.handleOrPhone.trim().toLowerCase()));
      const seenInBatch = new Set<string>();

      const previewRows = input.rows.map((raw, idx) => {
        const rowNumber = idx + 1;
        const errors: string[] = [];
        const name = (raw.name ?? "").trim();
        const handleOrPhone = (raw.handleOrPhone ?? "").trim();
        const channelRaw = (raw.channel ?? "whatsapp").trim().toLowerCase();
        const channel = channelRaw === "instagram" ? "instagram" : channelRaw === "whatsapp" || channelRaw === "" ? "whatsapp" : null;

        if (!name) errors.push("Name is required");
        if (handleOrPhone.length < 3) errors.push("Phone or handle must be at least 3 characters");
        if (!channel) errors.push(`Unsupported channel "${raw.channel}" (use whatsapp or instagram)`);

        let experienceYears: number | null = null;
        if (raw.experienceYears !== undefined && raw.experienceYears !== null && String(raw.experienceYears).trim() !== "") {
          const parsedExp = Number(raw.experienceYears);
          if (!Number.isFinite(parsedExp) || parsedExp < 0 || parsedExp > 50) {
            errors.push("Experience years must be between 0 and 50");
          } else {
            experienceYears = Math.round(parsedExp);
          }
        }

        const skills = Array.isArray(raw.skills)
          ? raw.skills.map((s) => s.trim()).filter(Boolean)
          : typeof raw.skills === "string"
            ? raw.skills.split(/[;|]/).map((s) => s.trim()).filter(Boolean)
            : [];

        const normalizedKey = handleOrPhone.toLowerCase();
        let status: "valid" | "duplicate" | "error" = "valid";
        if (errors.length > 0) {
          status = "error";
        } else if (existingHandles.has(normalizedKey)) {
          status = "duplicate";
          errors.push("Already exists in directory");
        } else if (seenInBatch.has(normalizedKey)) {
          status = "duplicate";
          errors.push("Duplicate phone/handle in this CSV");
        } else {
          seenInBatch.add(normalizedKey);
        }

        return {
          rowNumber,
          status,
          errors,
          data: {
            name,
            handleOrPhone,
            channel: (channel ?? "whatsapp") as "whatsapp" | "instagram",
            roleApplied: raw.roleApplied?.trim() || null,
            source: raw.source?.trim() || "csv_import",
            city: raw.city?.trim() || null,
            experienceYears,
            skills,
            notes: raw.notes?.trim() || null,
          },
        };
      });

      return {
        totalRows: previewRows.length,
        validCount: previewRows.filter((r) => r.status === "valid").length,
        duplicateCount: previewRows.filter((r) => r.status === "duplicate").length,
        errorCount: previewRows.filter((r) => r.status === "error").length,
        rows: previewRows,
      };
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
      const seenBatch = new Set<string>();

      await db.transaction(async (tx) => {
        for (let i = 0; i < input.leads.length; i++) {
          const row = input.leads[i]!;
          const normalizedHandle = row.handleOrPhone.trim();
          const batchKey = normalizedHandle.toLowerCase();
          if (seenBatch.has(batchKey)) {
            skippedDuplicates++;
            continue;
          }
          seenBatch.add(batchKey);

          const channelId = channelByType.get(row.channel) ?? bizChannels[0]?.id;
          if (!channelId) {
            errors.push({ index: i, handleOrPhone: normalizedHandle, reason: "No channel available" });
            continue;
          }

          const [existing] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(
              and(
                eq(customers.businessId, businessId),
                sql`lower(btrim(${customers.handleOrPhone})) = ${batchKey}`,
              ),
            );

          if (existing) {
            skippedDuplicates++;
            continue;
          }

          const roleApplied = row.roleApplied?.trim() || null;
          const mergedJobPrefs = {
            ...row.jobPreferences,
            ...(roleApplied && !(row.jobPreferences.roles?.length) ? { roles: [roleApplied] } : {}),
          };

          const [inserted] = await tx
            .insert(customers)
            .values({
              businessId,
              channelId,
              name: row.name,
              handleOrPhone: normalizedHandle,
              city: row.city ?? null,
              notes: row.notes ?? null,
              roleApplied,
              source: row.source?.trim() || "csv_import",
              leadStage: row.leadStage,
              experienceYears: row.experienceYears ?? null,
              experienceLevel: row.experienceLevel ?? null,
              skills: row.skills,
              jobPreferences: mergedJobPrefs as typeof customers.$inferInsert["jobPreferences"],
              leadCategory: row.leadCategory ?? null,
              fitScore: row.fitScore ?? null,
              assignedToUserId: null,
            })
            .returning({ id: customers.id });

          if (inserted) {
            await tx.insert(conversations).values({
              businessId,
              customerId: inserted.id,
              channelId,
              state: "ai_active",
              tag: "new_enquiry",
              lastMessageAt: new Date(),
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
        createdCount,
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

        await tx.delete(interviews).where(eq(interviews.customerId, existing.id));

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
