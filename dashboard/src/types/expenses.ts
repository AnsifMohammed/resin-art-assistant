export type LedgerEntryType = "income" | "expense";
export type LedgerPaymentMethod = "cash" | "upi" | "bank_transfer" | "card" | "other";
export type LedgerStatus = "paid" | "pending" | "cancelled";
export type CustomFieldType = "text" | "number" | "date" | "select" | "boolean";
export type CustomFieldScope = "all" | "income" | "expense";

export const PAYMENT_METHOD_LABELS: Record<LedgerPaymentMethod, string> = {
  cash: "Cash",
  upi: "UPI",
  bank_transfer: "Bank Transfer",
  card: "Card",
  other: "Other",
};

export const LEDGER_STATUS_LABELS: Record<LedgerStatus, string> = {
  paid: "Paid",
  pending: "Pending",
  cancelled: "Cancelled",
};

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Dropdown",
  boolean: "Yes / No",
};

export interface ExpenseCategory {
  id: string;
  businessId: string;
  name: string;
  type: LedgerEntryType;
  color: string;
  isDefault: boolean;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseFieldDefinition {
  id: string;
  businessId: string;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  appliesTo: CustomFieldScope;
  options: string[];
  required: boolean;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseEntry {
  id: string;
  type: LedgerEntryType;
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  title: string;
  amount: number;
  entryDate: string;
  paymentMethod: LedgerPaymentMethod;
  status: LedgerStatus;
  partyName: string | null;
  referenceNo: string | null;
  notes: string | null;
  receiptUrl: string | null;
  customFields: Record<string, unknown>;
  sourcePaymentId: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseListParams {
  type?: LedgerEntryType | undefined;
  categoryId?: string | undefined;
  status?: LedgerStatus | undefined;
  paymentMethod?: LedgerPaymentMethod | undefined;
  from?: string | undefined;
  to?: string | undefined;
  search?: string | undefined;
  sort?: "date_desc" | "date_asc" | "amount_desc" | "amount_asc" | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

export interface ExpenseListResponse {
  entries: ExpenseEntry[];
  pagination: {
    page: number;
    limit: number;
    total: number;
  };
}

export interface ExpenseSummaryResponse {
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

export interface CreateExpensePayload {
  type: LedgerEntryType;
  categoryId: string;
  title: string;
  amount: number;
  entryDate: string;
  paymentMethod: LedgerPaymentMethod;
  status: LedgerStatus;
  partyName?: string | null | undefined;
  referenceNo?: string | null | undefined;
  notes?: string | null | undefined;
  receiptUrl?: string | null | undefined;
  customFields?: Record<string, unknown> | undefined;
}

export interface CreateCategoryPayload {
  name: string;
  type: LedgerEntryType;
  color: string;
  sortOrder?: number | undefined;
}

export interface UpdateCategoryPayload {
  name?: string | undefined;
  color?: string | undefined;
  active?: boolean | undefined;
  sortOrder?: number | undefined;
}

export interface CreateFieldPayload {
  label: string;
  fieldType: CustomFieldType;
  appliesTo: CustomFieldScope;
  options?: string[] | undefined;
  required?: boolean | undefined;
  sortOrder?: number | undefined;
}

export interface UpdateFieldPayload {
  label?: string | undefined;
  options?: string[] | undefined;
  required?: boolean | undefined;
  active?: boolean | undefined;
  appliesTo?: CustomFieldScope | undefined;
  sortOrder?: number | undefined;
}
