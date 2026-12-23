import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  auditLog,
  customFieldScopeEnum,
  customFieldTypeEnum,
  expenseCategories,
  expenseEntries,
  expenseFieldDefinitions,
  ledgerEntryTypeEnum,
  ledgerPaymentMethodEnum,
  ledgerStatusEnum,
  payments,
} from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import {
  buildExpensesCsv,
  computeExpenseSummary,
  DEFAULT_EXPENSE_CATEGORIES,
  roundMoney,
  slugifyFieldKey,
  validateCustomFields,
} from "../lib/expenses.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAdmin } from "../middleware/requireAdmin.ts";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const listQuerySchema = z.object({
  type: z.enum(ledgerEntryTypeEnum.enumValues).optional(),
  categoryId: z.string().trim().min(1).optional(),
  status: z.enum(ledgerStatusEnum.enumValues).optional(),
  paymentMethod: z.enum(ledgerPaymentMethodEnum.enumValues).optional(),
  from: z.string().regex(DATE_REGEX).optional(),
  to: z.string().regex(DATE_REGEX).optional(),
  search: z.string().trim().max(100).optional(),
  sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc"]).default("date_desc"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const summaryQuerySchema = z.object({
  from: z.string().regex(DATE_REGEX).optional(),
  to: z.string().regex(DATE_REGEX).optional(),
});

const createEntrySchema = z.object({
  type: z.enum(ledgerEntryTypeEnum.enumValues),
  categoryId: z.string().trim().min(1, "Category is required"),
  title: z.string().trim().min(1, "Title is required").max(160),
  amount: z.coerce.number().finite().positive("Amount must be greater than 0").max(999_999_999.99),
  entryDate: z.string().regex(DATE_REGEX, "entryDate must be YYYY-MM-DD"),
  paymentMethod: z.enum(ledgerPaymentMethodEnum.enumValues).default("upi"),
  status: z.enum(ledgerStatusEnum.enumValues).default("paid"),
  partyName: z.string().trim().max(160).optional().nullable(),
  referenceNo: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  receiptUrl: z.string().trim().max(500).optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).optional().default({}),
});

const updateEntrySchema = createEntrySchema.partial();

const createCategorySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  type: z.enum(ledgerEntryTypeEnum.enumValues),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a hex code like #10B981")
    .default("#64748B"),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(100),
});

const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

const createFieldSchema = z.object({
  label: z.string().trim().min(1, "Label is required").max(60),
  key: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,48}$/, "Key must be lowercase letters, numbers, underscores")
    .optional(),
  fieldType: z.enum(customFieldTypeEnum.enumValues).default("text"),
  appliesTo: z.enum(customFieldScopeEnum.enumValues).default("all"),
  options: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  required: z.boolean().default(false),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(100),
});

const updateFieldSchema = z
  .object({
    label: z.string().trim().min(1).max(60).optional(),
    options: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    required: z.boolean().optional(),
    active: z.boolean().optional(),
    appliesTo: z.enum(customFieldScopeEnum.enumValues).optional(),
    sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

function toEntryResponse(
  e: typeof expenseEntries.$inferSelect,
  catMap: Map<string, typeof expenseCategories.$inferSelect>,
) {
  const cat = catMap.get(e.categoryId);
  return {
    id: e.id,
    type: e.type,
    categoryId: e.categoryId,
    categoryName: cat?.name ?? "Uncategorized",
    categoryColor: cat?.color ?? "#64748B",
    title: e.title,
    amount: roundMoney(Number(e.amount)),
    entryDate: e.entryDate,
    paymentMethod: e.paymentMethod,
    status: e.status,
    partyName: e.partyName ?? null,
    referenceNo: e.referenceNo ?? null,
    notes: e.notes ?? null,
    receiptUrl: e.receiptUrl ?? null,
    customFields: e.customFields ?? {},
    sourcePaymentId: e.sourcePaymentId ?? null,
    createdByUserId: e.createdByUserId ?? null,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/** Auto-seed default income/expense categories for a business on first use. */
async function ensureDefaultCategories(businessId: string): Promise<Array<typeof expenseCategories.$inferSelect>> {
  const existing = await db
    .select()
    .from(expenseCategories)
    .where(eq(expenseCategories.businessId, businessId))
    .orderBy(asc(expenseCategories.sortOrder), asc(expenseCategories.name));

  if (existing.length > 0) return existing;

  const inserted = await db
    .insert(expenseCategories)
    .values(
      DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
        businessId,
        name: c.name,
        type: c.type,
        color: c.color,
        isDefault: true,
        active: true,
        sortOrder: c.sortOrder,
      })),
    )
    .returning();

  return inserted;
}

function buildEntryConditions(
  businessId: string,
  query: {
    type?: "income" | "expense" | undefined;
    categoryId?: string | undefined;
    status?: "paid" | "pending" | "cancelled" | undefined;
    paymentMethod?: "cash" | "upi" | "bank_transfer" | "card" | "other" | undefined;
    from?: string | undefined;
    to?: string | undefined;
    search?: string | undefined;
  },
): SQL[] {
  const conditions: SQL[] = [eq(expenseEntries.businessId, businessId)];
  if (query.type) conditions.push(eq(expenseEntries.type, query.type));
  if (query.categoryId) conditions.push(eq(expenseEntries.categoryId, query.categoryId));
  if (query.status) conditions.push(eq(expenseEntries.status, query.status));
  if (query.paymentMethod) conditions.push(eq(expenseEntries.paymentMethod, query.paymentMethod));
  if (query.from) conditions.push(gte(expenseEntries.entryDate, query.from));
  if (query.to) conditions.push(lte(expenseEntries.entryDate, query.to));
  if (query.search) {
    const pattern = `%${query.search}%`;
    conditions.push(
      or(
        ilike(expenseEntries.title, pattern),
        ilike(expenseEntries.partyName, pattern),
        ilike(expenseEntries.referenceNo, pattern),
        ilike(expenseEntries.notes, pattern),
      )!,
    );
  }
  return conditions;
}

export const expenseRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  const adminOnly = { preHandler: [authenticate, requireAdmin] };

  // ─── Categories ─────────────────────────────────────────────────────────────

  app.get<{ Querystring: { includeInactive?: string } }>(
    "/expenses/categories",
    adminOnly,
    async (request) => {
      const businessId = request.user.businessId;
      const includeInactive = request.query?.includeInactive === "true";
      const rows = await ensureDefaultCategories(businessId);
      const categories = includeInactive ? rows : rows.filter((r) => r.active);
      return { categories };
    },
  );

  app.post("/expenses/categories", adminOnly, async (request, reply) => {
    const parsed = createCategorySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message ?? "Invalid category payload", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const existing = await ensureDefaultCategories(businessId);
    const dup = existing.find(
      (c) => c.type === parsed.data.type && c.name.toLowerCase() === parsed.data.name.toLowerCase(),
    );
    if (dup) {
      throw new AppError(409, "A category with this name and type already exists", "DUPLICATE_CATEGORY");
    }

    const [created] = await db
      .insert(expenseCategories)
      .values({
        businessId,
        name: parsed.data.name,
        type: parsed.data.type,
        color: parsed.data.color,
        sortOrder: parsed.data.sortOrder,
        isDefault: false,
        active: true,
      })
      .returning();

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_category_updated",
      details: { operation: "created", categoryId: created?.id, name: parsed.data.name, type: parsed.data.type },
    });

    return reply.status(201).send({ category: created });
  });

  app.patch<{ Params: { id: string } }>("/expenses/categories/:id", adminOnly, async (request) => {
    const parsed = updateCategorySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message ?? "Invalid category update", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const [existing] = await db
      .select()
      .from(expenseCategories)
      .where(and(eq(expenseCategories.id, request.params.id), eq(expenseCategories.businessId, businessId)));
    if (!existing) {
      throw new AppError(404, "Category not found", "NOT_FOUND");
    }

    const [updated] = await db
      .update(expenseCategories)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
        ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
      })
      .where(and(eq(expenseCategories.id, existing.id), eq(expenseCategories.businessId, businessId)))
      .returning();

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_category_updated",
      details: { operation: "updated", categoryId: existing.id, fields: Object.keys(parsed.data) },
    });

    return { category: updated };
  });

  // ─── Custom Field Definitions ───────────────────────────────────────────────

  app.get<{ Querystring: { includeInactive?: string } }>("/expenses/fields", adminOnly, async (request) => {
    const businessId = request.user.businessId;
    const includeInactive = request.query?.includeInactive === "true";
    const rows = await db
      .select()
      .from(expenseFieldDefinitions)
      .where(eq(expenseFieldDefinitions.businessId, businessId))
      .orderBy(asc(expenseFieldDefinitions.sortOrder), asc(expenseFieldDefinitions.label));

    return { fields: includeInactive ? rows : rows.filter((f) => f.active) };
  });

  app.post("/expenses/fields", adminOnly, async (request, reply) => {
    const parsed = createFieldSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message ?? "Invalid field payload", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    if (parsed.data.fieldType === "select" && parsed.data.options.length === 0) {
      throw new AppError(400, "Select fields require at least one option", "VALIDATION_ERROR");
    }

    const key = parsed.data.key ?? slugifyFieldKey(parsed.data.label);
    const existing = await db
      .select()
      .from(expenseFieldDefinitions)
      .where(and(eq(expenseFieldDefinitions.businessId, businessId), eq(expenseFieldDefinitions.key, key)));
    if (existing.length > 0) {
      throw new AppError(409, `A custom field with key "${key}" already exists`, "DUPLICATE_FIELD");
    }

    const [created] = await db
      .insert(expenseFieldDefinitions)
      .values({
        businessId,
        key,
        label: parsed.data.label,
        fieldType: parsed.data.fieldType,
        appliesTo: parsed.data.appliesTo,
        options: parsed.data.fieldType === "select" ? parsed.data.options : [],
        required: parsed.data.required,
        active: true,
        sortOrder: parsed.data.sortOrder,
      })
      .returning();

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_field_updated",
      details: { operation: "created", fieldId: created?.id, key, fieldType: parsed.data.fieldType },
    });

    return reply.status(201).send({ field: created });
  });

  app.patch<{ Params: { id: string } }>("/expenses/fields/:id", adminOnly, async (request) => {
    const parsed = updateFieldSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message ?? "Invalid field update", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const [existing] = await db
      .select()
      .from(expenseFieldDefinitions)
      .where(and(eq(expenseFieldDefinitions.id, request.params.id), eq(expenseFieldDefinitions.businessId, businessId)));
    if (!existing) {
      throw new AppError(404, "Custom field not found", "NOT_FOUND");
    }

    const [updated] = await db
      .update(expenseFieldDefinitions)
      .set({
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        ...(parsed.data.options !== undefined ? { options: parsed.data.options } : {}),
        ...(parsed.data.required !== undefined ? { required: parsed.data.required } : {}),
        ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
        ...(parsed.data.appliesTo !== undefined ? { appliesTo: parsed.data.appliesTo } : {}),
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
      })
      .where(and(eq(expenseFieldDefinitions.id, existing.id), eq(expenseFieldDefinitions.businessId, businessId)))
      .returning();

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_field_updated",
      details: { operation: "updated", fieldId: existing.id, fields: Object.keys(parsed.data) },
    });

    return { field: updated };
  });

  // ─── Summary ────────────────────────────────────────────────────────────────

  app.get("/expenses/summary", adminOnly, async (request) => {
    const parsed = summaryQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid summary query parameters", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const conditions: SQL[] = [eq(expenseEntries.businessId, businessId)];
    if (parsed.data.from) conditions.push(gte(expenseEntries.entryDate, parsed.data.from));
    if (parsed.data.to) conditions.push(lte(expenseEntries.entryDate, parsed.data.to));

    const payConditions: SQL[] = [eq(payments.businessId, businessId), eq(payments.status, "paid")];
    if (parsed.data.from) payConditions.push(gte(payments.paidAt, new Date(`${parsed.data.from}T00:00:00.000Z`)));
    if (parsed.data.to) payConditions.push(lte(payments.paidAt, new Date(`${parsed.data.to}T23:59:59.999Z`)));

    const [categories, entryRows] = await Promise.all([
      ensureDefaultCategories(businessId),
      db
        .select()
        .from(expenseEntries)
        .where(and(...conditions)),
    ]);

    let paidOrderPayments: Array<{ amount: number }> = [];
    try {
      paidOrderPayments = await db
        .select({ amount: payments.amount })
        .from(payments)
        .where(and(...payConditions));
    } catch {
      paidOrderPayments = [];
    }

    const catMap = new Map(categories.map((c) => [c.id, c]));
    const orderSalesTotal = paidOrderPayments.reduce((sum, p) => sum + Number(p.amount ?? 0), 0);

    return computeExpenseSummary(entryRows, catMap, orderSalesTotal);
  });

  // ─── CSV Export ─────────────────────────────────────────────────────────────

  app.get("/expenses/export", adminOnly, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid export query parameters", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const conditions = buildEntryConditions(businessId, parsed.data);

    const [categories, fieldDefs, entries] = await Promise.all([
      ensureDefaultCategories(businessId),
      db
        .select()
        .from(expenseFieldDefinitions)
        .where(eq(expenseFieldDefinitions.businessId, businessId))
        .orderBy(asc(expenseFieldDefinitions.sortOrder), asc(expenseFieldDefinitions.label)),
      db
        .select()
        .from(expenseEntries)
        .where(and(...conditions))
        .orderBy(desc(expenseEntries.entryDate), desc(expenseEntries.createdAt)),
    ]);

    const catMap = new Map(categories.map((c) => [c.id, c]));
    const csv = buildExpensesCsv(entries, catMap, fieldDefs);

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expenses_exported",
      details: {
        rowCount: entries.length,
        from: parsed.data.from ?? null,
        to: parsed.data.to ?? null,
        type: parsed.data.type ?? null,
      },
    });

    const suffix = parsed.data.from || parsed.data.to ? `${parsed.data.from ?? "start"}_to_${parsed.data.to ?? "today"}` : "all";
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="expenses-ledger-${suffix}.csv"`)
      .header("X-Content-Type-Options", "nosniff")
      .send(csv);
  });

  // ─── Entries CRUD ───────────────────────────────────────────────────────────

  app.get("/expenses", adminOnly, async (request) => {
    const parsed = listQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid query parameters", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const { page, limit, sort } = parsed.data;
    const offset = (page - 1) * limit;
    const conditions = buildEntryConditions(businessId, parsed.data);

    const orderBy =
      sort === "date_asc"
        ? [asc(expenseEntries.entryDate), asc(expenseEntries.createdAt)]
        : sort === "amount_desc"
          ? [desc(expenseEntries.amount), desc(expenseEntries.entryDate)]
          : sort === "amount_asc"
            ? [asc(expenseEntries.amount), asc(expenseEntries.entryDate)]
            : [desc(expenseEntries.entryDate), desc(expenseEntries.createdAt)];

    const [categories, rows, countRows] = await Promise.all([
      ensureDefaultCategories(businessId),
      db
        .select()
        .from(expenseEntries)
        .where(and(...conditions))
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
        .from(expenseEntries)
        .where(and(...conditions)),
    ]);

    const catMap = new Map(categories.map((c) => [c.id, c]));
    return {
      entries: rows.map((r) => toEntryResponse(r, catMap)),
      pagination: {
        page,
        limit,
        total: Number(countRows[0]?.count ?? rows.length),
      },
    };
  });

  app.post("/expenses", adminOnly, async (request, reply) => {
    const parsed = createEntrySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(
        400,
        parsed.error.issues[0]?.message ?? "Invalid expense entry payload",
        "VALIDATION_ERROR",
        parsed.error.issues,
      );
    }

    const businessId = request.user.businessId;
    const [categories, fieldDefs] = await Promise.all([
      ensureDefaultCategories(businessId),
      db
        .select()
        .from(expenseFieldDefinitions)
        .where(eq(expenseFieldDefinitions.businessId, businessId)),
    ]);

    const category = categories.find((c) => c.id === parsed.data.categoryId);
    if (!category) {
      throw new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
    }
    if (category.type !== parsed.data.type) {
      throw new AppError(400, `Category "${category.name}" is for ${category.type} entries`, "VALIDATION_ERROR");
    }

    const cfCheck = validateCustomFields(parsed.data.type, fieldDefs, parsed.data.customFields);
    if (!cfCheck.ok) {
      throw new AppError(400, cfCheck.error, "VALIDATION_ERROR");
    }

    const [created] = await db
      .insert(expenseEntries)
      .values({
        businessId,
        type: parsed.data.type,
        categoryId: category.id,
        title: parsed.data.title,
        amount: roundMoney(parsed.data.amount).toFixed(2),
        entryDate: parsed.data.entryDate,
        paymentMethod: parsed.data.paymentMethod,
        status: parsed.data.status,
        partyName: parsed.data.partyName?.trim() || null,
        referenceNo: parsed.data.referenceNo?.trim() || null,
        notes: parsed.data.notes?.trim() || null,
        receiptUrl: parsed.data.receiptUrl?.trim() || null,
        customFields: cfCheck.values,
        createdByUserId: request.user.sub,
        updatedByUserId: request.user.sub,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "Failed to create ledger entry", "INTERNAL_ERROR");
    }

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_created",
      details: {
        entryId: created.id,
        type: created.type,
        categoryId: created.categoryId,
        amount: Number(created.amount),
      },
    });

    const catMap = new Map(categories.map((c) => [c.id, c]));
    return reply.status(201).send({ entry: toEntryResponse(created, catMap) });
  });

  app.patch<{ Params: { id: string } }>("/expenses/:id", adminOnly, async (request) => {
    const parsed = updateEntrySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message ?? "Invalid update payload", "VALIDATION_ERROR");
    }

    const businessId = request.user.businessId;
    const [existing] = await db
      .select()
      .from(expenseEntries)
      .where(and(eq(expenseEntries.id, request.params.id), eq(expenseEntries.businessId, businessId)));
    if (!existing) {
      throw new AppError(404, "Ledger entry not found", "NOT_FOUND");
    }

    const [categories, fieldDefs] = await Promise.all([
      ensureDefaultCategories(businessId),
      db
        .select()
        .from(expenseFieldDefinitions)
        .where(eq(expenseFieldDefinitions.businessId, businessId)),
    ]);

    const nextType = parsed.data.type ?? existing.type;
    const nextCategoryId = parsed.data.categoryId ?? existing.categoryId;
    const category = categories.find((c) => c.id === nextCategoryId);
    if (!category) {
      throw new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
    }
    if (category.type !== nextType) {
      throw new AppError(400, `Category "${category.name}" is for ${category.type} entries`, "VALIDATION_ERROR");
    }

    let nextCustomFields = existing.customFields ?? {};
    if (parsed.data.customFields !== undefined || parsed.data.type !== undefined) {
      const merged = {
        ...(existing.customFields ?? {}),
        ...(parsed.data.customFields ?? {}),
      };
      const cfCheck = validateCustomFields(nextType, fieldDefs, merged);
      if (!cfCheck.ok) {
        throw new AppError(400, cfCheck.error, "VALIDATION_ERROR");
      }
      nextCustomFields = cfCheck.values;
    }

    const [updated] = await db
      .update(expenseEntries)
      .set({
        type: nextType,
        categoryId: nextCategoryId,
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.amount !== undefined ? { amount: roundMoney(parsed.data.amount).toFixed(2) } : {}),
        ...(parsed.data.entryDate !== undefined ? { entryDate: parsed.data.entryDate } : {}),
        ...(parsed.data.paymentMethod !== undefined ? { paymentMethod: parsed.data.paymentMethod } : {}),
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(parsed.data.partyName !== undefined ? { partyName: parsed.data.partyName?.trim() || null } : {}),
        ...(parsed.data.referenceNo !== undefined ? { referenceNo: parsed.data.referenceNo?.trim() || null } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes?.trim() || null } : {}),
        ...(parsed.data.receiptUrl !== undefined ? { receiptUrl: parsed.data.receiptUrl?.trim() || null } : {}),
        customFields: nextCustomFields,
        updatedByUserId: request.user.sub,
      })
      .where(and(eq(expenseEntries.id, existing.id), eq(expenseEntries.businessId, businessId)))
      .returning();

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_updated",
      details: { entryId: existing.id, fields: Object.keys(parsed.data) },
    });

    const catMap = new Map(categories.map((c) => [c.id, c]));
    return { entry: toEntryResponse(updated ?? existing, catMap) };
  });

  app.delete<{ Params: { id: string } }>("/expenses/:id", adminOnly, async (request) => {
    const businessId = request.user.businessId;
    const [existing] = await db
      .select()
      .from(expenseEntries)
      .where(and(eq(expenseEntries.id, request.params.id), eq(expenseEntries.businessId, businessId)));
    if (!existing) {
      throw new AppError(404, "Ledger entry not found", "NOT_FOUND");
    }

    await db
      .delete(expenseEntries)
      .where(and(eq(expenseEntries.id, existing.id), eq(expenseEntries.businessId, businessId)));

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: "admin",
      action: "expense_deleted",
      details: { entryId: existing.id, title: existing.title, amount: Number(existing.amount) },
    });

    return { ok: true, id: existing.id };
  });
};
