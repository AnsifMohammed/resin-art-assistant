/**
 * Pure helpers for the admin-only Expenses & Ledger module:
 * default categories, custom-field key/value validation, summary aggregation,
 * and formula-safe RFC 4180 CSV export.
 */

export type LedgerEntryType = "income" | "expense";
export type LedgerPaymentMethod = "cash" | "upi" | "bank_transfer" | "card" | "other";
export type LedgerStatus = "paid" | "pending" | "cancelled";
export type CustomFieldType = "text" | "number" | "date" | "select" | "boolean";
export type CustomFieldScope = "all" | "income" | "expense";

export interface DefaultCategorySpec {
  name: string;
  type: LedgerEntryType;
  color: string;
  sortOrder: number;
}

export const DEFAULT_EXPENSE_CATEGORIES: DefaultCategorySpec[] = [
  // Income
  { name: "Sales", type: "income", color: "#10B981", sortOrder: 10 },
  { name: "Custom Orders", type: "income", color: "#059669", sortOrder: 20 },
  { name: "Other Income", type: "income", color: "#14B8A6", sortOrder: 30 },
  // Expense
  { name: "Purchases / Raw Materials", type: "expense", color: "#F97316", sortOrder: 40 },
  { name: "Rent", type: "expense", color: "#EF4444", sortOrder: 50 },
  { name: "Utilities", type: "expense", color: "#F59E0B", sortOrder: 60 },
  { name: "Shipping & Packaging", type: "expense", color: "#3B82F6", sortOrder: 70 },
  { name: "Salaries", type: "expense", color: "#8B5CF6", sortOrder: 80 },
  { name: "Marketing & Ads", type: "expense", color: "#EC4899", sortOrder: 90 },
  { name: "Equipment", type: "expense", color: "#6366F1", sortOrder: 100 },
  { name: "Other Expenses", type: "expense", color: "#64748B", sortOrder: 110 },
];

export interface FieldDefLike {
  key: string;
  label: string;
  fieldType: CustomFieldType | string;
  appliesTo: CustomFieldScope | string;
  options: string[];
  required: boolean;
  active: boolean;
}

export interface CategoryLike {
  id: string;
  name: string;
  type: LedgerEntryType | string;
  color: string;
}

export interface EntryLike {
  id: string;
  type: LedgerEntryType | string;
  categoryId: string;
  title: string;
  amount: string | number;
  entryDate: string;
  paymentMethod: string;
  status: string;
  partyName: string | null;
  referenceNo: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
}

/** Generate a safe snake_case key for a custom field definition from its label. */
export function slugifyFieldKey(label: string): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return base || "custom_field";
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate `rawValues` against active field definitions applicable to `entryType`.
 * Returns `{ ok: true, values }` or `{ ok: false, error }`.
 */
export function validateCustomFields(
  entryType: LedgerEntryType,
  definitions: FieldDefLike[],
  rawValues: Record<string, unknown> | undefined,
): { ok: true; values: Record<string, unknown> } | { ok: false; error: string } {
  const input = rawValues && typeof rawValues === "object" && !Array.isArray(rawValues) ? rawValues : {};
  const cleaned: Record<string, unknown> = {};

  for (const def of definitions) {
    if (!def.active) continue;
    if (def.appliesTo !== "all" && def.appliesTo !== entryType) continue;

    const raw = input[def.key];
    const isEmpty = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");

    if (isEmpty) {
      if (def.required) {
        return { ok: false, error: `Custom field "${def.label}" is required` };
      }
      continue;
    }

    switch (def.fieldType) {
      case "text": {
        if (typeof raw !== "string") {
          return { ok: false, error: `Custom field "${def.label}" must be text` };
        }
        cleaned[def.key] = raw.trim().slice(0, 500);
        break;
      }
      case "number": {
        const num = typeof raw === "number" ? raw : Number(raw);
        if (!Number.isFinite(num)) {
          return { ok: false, error: `Custom field "${def.label}" must be a valid number` };
        }
        cleaned[def.key] = num;
        break;
      }
      case "date": {
        if (typeof raw !== "string" || !DATE_RE.test(raw.trim())) {
          return { ok: false, error: `Custom field "${def.label}" must be a YYYY-MM-DD date` };
        }
        cleaned[def.key] = raw.trim();
        break;
      }
      case "select": {
        if (typeof raw !== "string") {
          return { ok: false, error: `Custom field "${def.label}" must be a string option` };
        }
        const val = raw.trim();
        if (def.options.length > 0 && !def.options.includes(val)) {
          return { ok: false, error: `Custom field "${def.label}" must be one of: ${def.options.join(", ")}` };
        }
        cleaned[def.key] = val;
        break;
      }
      case "boolean": {
        if (typeof raw !== "boolean") {
          return { ok: false, error: `Custom field "${def.label}" must be true or false` };
        }
        cleaned[def.key] = raw;
        break;
      }
      default: {
        cleaned[def.key] = String(raw);
      }
    }
  }

  return { ok: true, values: cleaned };
}

/** Round to 2 decimal places without floating-point noise. */
export const roundMoney = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;

export interface ExpenseSummaryResult {
  totalIncome: number;
  totalExpense: number;
  netProfit: number;
  pendingIncome: number;
  pendingExpense: number;
  orderSalesTotal: number;
  entryCount: number;
  byCategory: Array<{
    categoryId: string;
    name: string;
    type: LedgerEntryType;
    color: string;
    total: number;
    count: number;
  }>;
  monthlyTrend: Array<{
    month: string;
    income: number;
    expense: number;
  }>;
}

/** Compute KPI totals, category breakdown, and monthly trend from ledger entries. */
export function computeExpenseSummary(
  entries: EntryLike[],
  categoriesById: Map<string, CategoryLike>,
  orderSalesTotal = 0,
): ExpenseSummaryResult {
  let totalIncome = 0;
  let totalExpense = 0;
  let pendingIncome = 0;
  let pendingExpense = 0;

  const catTotals = new Map<
    string,
    { categoryId: string; name: string; type: LedgerEntryType; color: string; total: number; count: number }
  >();
  const monthly = new Map<string, { month: string; income: number; expense: number }>();

  let activeCount = 0;
  for (const e of entries) {
    if (e.status === "cancelled") continue;
    activeCount++;
    const amt = Number(e.amount);
    if (!Number.isFinite(amt)) continue;

    if (e.status === "pending") {
      if (e.type === "income") pendingIncome += amt;
      else pendingExpense += amt;
      continue;
    }

    // Paid entries count toward realized totals & charts
    if (e.type === "income") totalIncome += amt;
    else totalExpense += amt;

    const cat = categoriesById.get(e.categoryId);
    const key = e.categoryId;
    const existing = catTotals.get(key) ?? {
      categoryId: key,
      name: cat?.name ?? "Uncategorized",
      type: (e.type === "income" ? "income" : "expense") as LedgerEntryType,
      color: cat?.color ?? "#64748B",
      total: 0,
      count: 0,
    };
    existing.total += amt;
    existing.count += 1;
    catTotals.set(key, existing);

    const month = String(e.entryDate).slice(0, 7); // YYYY-MM
    const m = monthly.get(month) ?? { month, income: 0, expense: 0 };
    if (e.type === "income") m.income += amt;
    else m.expense += amt;
    monthly.set(month, m);
  }

  return {
    totalIncome: roundMoney(totalIncome),
    totalExpense: roundMoney(totalExpense),
    netProfit: roundMoney(totalIncome - totalExpense),
    pendingIncome: roundMoney(pendingIncome),
    pendingExpense: roundMoney(pendingExpense),
    orderSalesTotal: roundMoney(orderSalesTotal),
    entryCount: activeCount,
    byCategory: [...catTotals.values()]
      .map((c) => ({ ...c, total: roundMoney(c.total) }))
      .sort((a, b) => b.total - a.total),
    monthlyTrend: [...monthly.values()]
      .map((m) => ({ month: m.month, income: roundMoney(m.income), expense: roundMoney(m.expense) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  };
}

/**
 * RFC 4180 CSV cell escaping with spreadsheet formula-injection neutralization.
 * Prefixes cells beginning with =, +, -, @, tab, or CR with a leading apostrophe.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Build a complete CSV string for exported ledger entries including active/known custom fields. */
export function buildExpensesCsv(
  entries: EntryLike[],
  categoriesById: Map<string, CategoryLike>,
  fieldDefs: FieldDefLike[],
): string {
  const activeFields = fieldDefs.filter((f) => f.active);
  const headers = [
    "Date",
    "Type",
    "Category",
    "Title",
    "Amount",
    "Payment Method",
    "Status",
    "Party / Vendor",
    "Reference / Invoice #",
    "Notes",
    ...activeFields.map((f) => f.label),
  ];

  const lines = [headers.map(csvCell).join(",")];
  for (const e of entries) {
    const cat = categoriesById.get(e.categoryId);
    const cf = e.customFields ?? {};
    const row = [
      e.entryDate,
      e.type,
      cat?.name ?? "Uncategorized",
      e.title,
      roundMoney(Number(e.amount)).toFixed(2),
      e.paymentMethod,
      e.status,
      e.partyName ?? "",
      e.referenceNo ?? "",
      e.notes ?? "",
      ...activeFields.map((f) => cf[f.key] ?? ""),
    ];
    lines.push(row.map(csvCell).join(","));
  }
  return lines.join("\r\n");
}
