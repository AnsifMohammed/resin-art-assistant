import type {
  CreateCategoryPayload,
  CreateExpensePayload,
  CreateFieldPayload,
  ExpenseCategory,
  ExpenseEntry,
  ExpenseFieldDefinition,
  ExpenseListParams,
  ExpenseListResponse,
  ExpenseSummaryResponse,
  UpdateCategoryPayload,
  UpdateFieldPayload,
} from "../types/expenses.ts";
import { API_BASE_URL, ApiError, api, getToken } from "./client.ts";

function toQuery(params?: object): Record<string, string | number | undefined> | undefined {
  if (!params) return undefined;
  const out: Record<string, string | number | undefined> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      out[k] = v as string | number;
    }
  }
  return out;
}

// ─── Entries ──────────────────────────────────────────────────────────────────

export const listExpenses = (params: ExpenseListParams = {}, signal?: AbortSignal) =>
  api.get<ExpenseListResponse>("/expenses", toQuery(params), signal);

export const getExpenseSummary = (params: { from?: string | undefined; to?: string | undefined } = {}, signal?: AbortSignal) =>
  api.get<ExpenseSummaryResponse>("/expenses/summary", toQuery(params), signal);

export const createExpense = (body: CreateExpensePayload) =>
  api.post<{ entry: ExpenseEntry }>("/expenses", body);

export const updateExpense = (id: string, body: Partial<CreateExpensePayload>) =>
  api.patch<{ entry: ExpenseEntry }>(`/expenses/${encodeURIComponent(id)}`, body);

export const deleteExpense = (id: string) =>
  api.delete<{ ok: true; id: string }>(`/expenses/${encodeURIComponent(id)}`);

/** Download filtered CSV from GET /expenses/export with the authenticated Bearer token. */
export async function downloadExpensesCsv(params: ExpenseListParams = {}): Promise<void> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const url = `${API_BASE_URL}/expenses/export${qs.toString() ? `?${qs.toString()}` : ""}`;
  const token = getToken();
  const res = await fetch(url, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    throw new ApiError({
      status: res.status,
      code: "EXPORT_FAILED",
      message: `CSV export failed (${res.status})`,
    });
  }
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] ?? "expenses-ledger.csv";

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

// ─── Categories ───────────────────────────────────────────────────────────────

export const listExpenseCategories = (includeInactive = false, signal?: AbortSignal) =>
  api.get<{ categories: ExpenseCategory[] }>(
    "/expenses/categories",
    includeInactive ? { includeInactive: "true" } : undefined,
    signal,
  );

export const createExpenseCategory = (body: CreateCategoryPayload) =>
  api.post<{ category: ExpenseCategory }>("/expenses/categories", body);

export const updateExpenseCategory = (id: string, body: UpdateCategoryPayload) =>
  api.patch<{ category: ExpenseCategory }>(`/expenses/categories/${encodeURIComponent(id)}`, body);

// ─── Custom Fields ────────────────────────────────────────────────────────────

export const listExpenseFields = (includeInactive = false, signal?: AbortSignal) =>
  api.get<{ fields: ExpenseFieldDefinition[] }>(
    "/expenses/fields",
    includeInactive ? { includeInactive: "true" } : undefined,
    signal,
  );

export const createExpenseField = (body: CreateFieldPayload) =>
  api.post<{ field: ExpenseFieldDefinition }>("/expenses/fields", body);

export const updateExpenseField = (id: string, body: UpdateFieldPayload) =>
  api.patch<{ field: ExpenseFieldDefinition }>(`/expenses/fields/${encodeURIComponent(id)}`, body);
