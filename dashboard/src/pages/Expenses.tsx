import { useMemo, useState } from "react";
import dayjs from "dayjs";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Download,
  FileText,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { downloadExpensesCsv } from "../api/expenses.ts";
import { ExpenseEntryModal } from "../components/expenses/ExpenseEntryModal.tsx";
import { downloadExpensesPdf } from "../components/expenses/ExpensesPdfReport.tsx";
import { ConfirmDialog } from "../components/shared/ConfirmDialog.tsx";
import {
  useCreateExpenseCategory,
  useCreateExpenseField,
  useDeleteExpense,
  useExpenseCategories,
  useExpenseFields,
  useExpenseSummary,
  useExpensesList,
  useUpdateExpense,
  useUpdateExpenseCategory,
  useUpdateExpenseField,
} from "../hooks/useExpenses.ts";
import {
  CUSTOM_FIELD_TYPE_LABELS,
  LEDGER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  type CustomFieldScope,
  type CustomFieldType,
  type ExpenseEntry,
  type LedgerEntryType,
  type LedgerPaymentMethod,
  type LedgerStatus,
} from "../types/expenses.ts";

type TabKey = "ledger" | "categories" | "fields";
type DatePreset = "this_month" | "last_month" | "this_year" | "all" | "custom";

const COLOR_SWATCHES = [
  "#10B981", "#059669", "#14B8A6", "#3B82F6", "#6366F1",
  "#8B5CF6", "#EC4899", "#F97316", "#F59E0B", "#EF4444", "#64748B",
];

const formatInr = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function presetDates(preset: DatePreset): { from?: string; to?: string; label: string } {
  const now = dayjs();
  switch (preset) {
    case "this_month":
      return {
        from: now.startOf("month").format("YYYY-MM-DD"),
        to: now.endOf("month").format("YYYY-MM-DD"),
        label: now.format("MMMM YYYY"),
      };
    case "last_month": {
      const prev = now.subtract(1, "month");
      return {
        from: prev.startOf("month").format("YYYY-MM-DD"),
        to: prev.endOf("month").format("YYYY-MM-DD"),
        label: prev.format("MMMM YYYY"),
      };
    }
    case "this_year":
      return {
        from: now.startOf("year").format("YYYY-MM-DD"),
        to: now.endOf("year").format("YYYY-MM-DD"),
        label: now.format("YYYY"),
      };
    case "all":
      return { label: "All Time" };
    case "custom":
      return { label: "Custom Range" };
  }
}

export default function Expenses() {
  const [tab, setTab] = useState<TabKey>("ledger");
  const [preset, setPreset] = useState<DatePreset>("this_month");
  const [customFrom, setCustomFrom] = useState(() => dayjs().startOf("month").format("YYYY-MM-DD"));
  const [customTo, setCustomTo] = useState(() => dayjs().endOf("month").format("YYYY-MM-DD"));

  // Filters
  const [typeFilter, setTypeFilter] = useState<LedgerEntryType | "">("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<LedgerStatus | "">("");
  const [methodFilter, setMethodFilter] = useState<LedgerPaymentMethod | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  // Modals & exports
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<ExpenseEntry | null>(null);
  const [entryDefaultType, setEntryDefaultType] = useState<LedgerEntryType>("expense");
  const [deletingEntry, setDeletingEntry] = useState<ExpenseEntry | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Category form state
  const [catName, setCatName] = useState("");
  const [catType, setCatType] = useState<LedgerEntryType>("expense");
  const [catColor, setCatColor] = useState("#F97316");

  // Custom field form state
  const [fieldLabel, setFieldLabel] = useState("");
  const [fieldType, setFieldType] = useState<CustomFieldType>("text");
  const [fieldScope, setFieldScope] = useState<CustomFieldScope>("all");
  const [fieldOptionsText, setFieldOptionsText] = useState("");
  const [fieldRequired, setFieldRequired] = useState(false);

  const range = useMemo(() => {
    if (preset === "custom") {
      return { from: customFrom || undefined, to: customTo || undefined, label: `${customFrom} to ${customTo}` };
    }
    return presetDates(preset);
  }, [preset, customFrom, customTo]);

  const listParams = useMemo(
    () => ({
      type: typeFilter || undefined,
      categoryId: categoryFilter || undefined,
      status: statusFilter || undefined,
      paymentMethod: methodFilter || undefined,
      from: range.from,
      to: range.to,
      search: search.trim() || undefined,
      page,
      limit: 50,
    }),
    [typeFilter, categoryFilter, statusFilter, methodFilter, range.from, range.to, search, page],
  );

  const categoriesQuery = useExpenseCategories(true);
  const fieldsQuery = useExpenseFields(true);
  const summaryQuery = useExpenseSummary({ from: range.from, to: range.to });
  const listQuery = useExpensesList(listParams);

  const updateEntryMut = useUpdateExpense();
  const deleteEntryMut = useDeleteExpense();
  const createCatMut = useCreateExpenseCategory();
  const updateCatMut = useUpdateExpenseCategory();
  const createFieldMut = useCreateExpenseField();
  const updateFieldMut = useUpdateExpenseField();

  const categories = categoriesQuery.data ?? [];
  const fields = fieldsQuery.data ?? [];
  const activeFields = useMemo(() => fields.filter((f) => f.active), [fields]);
  const entries = listQuery.data?.entries ?? [];
  const total = listQuery.data?.pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 50));
  const summary = summaryQuery.data;

  const expenseCatBreakdown = useMemo(
    () => (summary?.byCategory ?? []).filter((c) => c.type === "expense"),
    [summary],
  );
  const totalExpCat = useMemo(
    () => expenseCatBreakdown.reduce((s, c) => s + c.total, 0),
    [expenseCatBreakdown],
  );

  const handleExportCsv = async () => {
    setExportingCsv(true);
    try {
      await downloadExpensesCsv({
        type: typeFilter || undefined,
        categoryId: categoryFilter || undefined,
        status: statusFilter || undefined,
        paymentMethod: methodFilter || undefined,
        from: range.from,
        to: range.to,
        search: search.trim() || undefined,
      });
      toast.success("CSV exported");
    } catch (err) {
      toast.error("CSV export failed", { description: err instanceof Error ? err.message : undefined });
    } finally {
      setExportingCsv(false);
    }
  };

  const handleExportPdf = async () => {
    if (!summary) return;
    setExportingPdf(true);
    try {
      await downloadExpensesPdf({ entries, summary, rangeLabel: range.label });
      toast.success("PDF report downloaded");
    } catch (err) {
      toast.error("PDF export failed", { description: err instanceof Error ? err.message : undefined });
    } finally {
      setExportingPdf(false);
    }
  };

  const openAdd = (t: LedgerEntryType) => {
    setEditingEntry(null);
    setEntryDefaultType(t);
    setEntryModalOpen(true);
  };

  const handleCreateCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!catName.trim()) {
      toast.error("Category name is required");
      return;
    }
    createCatMut.mutate(
      { name: catName.trim(), type: catType, color: catColor },
      {
        onSuccess: () => {
          setCatName("");
          toast.success("Category created");
        },
        onError: (err) => toast.error("Couldn't add category", { description: err.message }),
      },
    );
  };

  const handleCreateField = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fieldLabel.trim()) {
      toast.error("Field label is required");
      return;
    }
    const options =
      fieldType === "select"
        ? fieldOptionsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    if (fieldType === "select" && options.length === 0) {
      toast.error("Add at least one comma-separated option for a dropdown field");
      return;
    }
    createFieldMut.mutate(
      {
        label: fieldLabel.trim(),
        fieldType,
        appliesTo: fieldScope,
        options,
        required: fieldRequired,
      },
      {
        onSuccess: () => {
          setFieldLabel("");
          setFieldOptionsText("");
          setFieldRequired(false);
          toast.success("Custom field created");
        },
        onError: (err) => toast.error("Couldn't add custom field", { description: err.message }),
      },
    );
  };

  return (
    <div className="space-y-5 pb-10 w-full">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h1 className="text-22 md:text-26 font-bold font-display text-text tracking-tight flex items-center gap-2">
            <Wallet className="w-6 h-6 text-primary" />
            <span>Expenses &amp; Ledger</span>
          </h1>
          <p className="text-sm text-text-muted mt-0.5">
            Admin-only tracker for sales, purchases, rent, custom expenses, and custom fields
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingCsv}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-surface hover:bg-surface-muted text-xs font-semibold text-text cursor-pointer disabled:opacity-50"
          >
            {exportingCsv ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            disabled={exportingPdf || !summary}
            onClick={() => void handleExportPdf()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-surface hover:bg-surface-muted text-xs font-semibold text-text cursor-pointer disabled:opacity-50"
          >
            {exportingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
            <span>Export PDF</span>
          </button>
          <button
            type="button"
            onClick={() => openAdd("income")}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Sale</span>
          </button>
          <button
            type="button"
            onClick={() => openAdd("expense")}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-primary hover:brightness-105 text-primary-foreground text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Expense</span>
          </button>
        </div>
      </div>

      {/* Tabs + Date Presets */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-border pb-3">
        <div className="inline-flex rounded-xl bg-surface-muted p-1 w-fit">
          {(
            [
              { id: "ledger", label: "Overview & Ledger", icon: TrendingUp },
              { id: "categories", label: "Categories", icon: FolderPlus },
              { id: "fields", label: "Custom Fields", icon: Settings2 },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  tab === t.id
                    ? "bg-surface text-text shadow-xs border border-border/60"
                    : "text-text-muted hover:text-text"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {tab === "ledger" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <select
                value={preset}
                onChange={(e) => {
                  setPreset(e.target.value as DatePreset);
                  setPage(1);
                }}
                aria-label="Date range preset"
                className="h-9 appearance-none rounded-xl border border-border bg-surface pl-3 pr-8 text-xs font-semibold text-text hover:bg-surface-muted/60 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
              >
                <option value="this_month">This Month</option>
                <option value="last_month">Last Month</option>
                <option value="this_year">This Year</option>
                <option value="all">All Time</option>
                <option value="custom">Custom Range</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
            {preset === "custom" && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-text"
                />
                <span className="text-xs text-text-muted">to</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-text"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* ─── TAB 1: Overview & Ledger ───────────────────────────────────────── */}
      {tab === "ledger" && (
        <div className="space-y-5">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="p-4 rounded-2xl border border-emerald-500/20 bg-surface">
              <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400">
                <span className="text-[11px] font-semibold uppercase tracking-wider">Total Sales / Income</span>
                <ArrowDownLeft className="w-4 h-4" />
              </div>
              <p className="mt-2 text-lg sm:text-xl font-bold text-text tabular-nums">
                {formatInr(summary?.totalIncome ?? 0)}
              </p>
              <p className="text-[11px] text-text-muted mt-0.5">Paid ledger income</p>
            </div>

            <div className="p-4 rounded-2xl border border-rose-500/20 bg-surface">
              <div className="flex items-center justify-between text-rose-600 dark:text-rose-400">
                <span className="text-[11px] font-semibold uppercase tracking-wider">Total Expenses</span>
                <ArrowUpRight className="w-4 h-4" />
              </div>
              <p className="mt-2 text-lg sm:text-xl font-bold text-text tabular-nums">
                {formatInr(summary?.totalExpense ?? 0)}
              </p>
              <p className="text-[11px] text-text-muted mt-0.5">Purchases, rent &amp; other</p>
            </div>

            <div className="p-4 rounded-2xl border border-border bg-surface">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Net Profit / Loss</span>
              <p
                className={`mt-2 text-lg sm:text-xl font-bold tabular-nums ${
                  (summary?.netProfit ?? 0) >= 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {formatInr(summary?.netProfit ?? 0)}
              </p>
              <p className="text-[11px] text-text-muted mt-0.5">{range.label}</p>
            </div>

            <div className="p-4 rounded-2xl border border-amber-500/20 bg-surface">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                Pending
              </span>
              <p className="mt-2 text-lg sm:text-xl font-bold text-text tabular-nums">
                {formatInr((summary?.pendingExpense ?? 0) + (summary?.pendingIncome ?? 0))}
              </p>
              <p className="text-[11px] text-text-muted mt-0.5">
                Due: {formatInr(summary?.pendingExpense ?? 0)}
              </p>
            </div>

            <div className="col-span-2 lg:col-span-1 p-4 rounded-2xl border border-sky-500/20 bg-sky-500/5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                Order Sales (Paid)
              </span>
              <p className="mt-2 text-lg sm:text-xl font-bold text-text tabular-nums">
                {formatInr(summary?.orderSalesTotal ?? 0)}
              </p>
              <p className="text-[11px] text-text-muted mt-0.5">From Orders (separate)</p>
            </div>
          </div>

          {/* Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl border border-border bg-surface">
              <h2 className="text-sm font-bold text-text mb-3">Income vs Expenses (Monthly)</h2>
              {(summary?.monthlyTrend.length ?? 0) === 0 ? (
                <p className="py-12 text-center text-xs text-text-muted">No paid entries in this period yet.</p>
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={summary?.monthlyTrend ?? []}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => formatInr(Number(v ?? 0))} />
                      <Bar dataKey="income" name="Income" fill="#10B981" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="expense" name="Expenses" fill="#F43F5E" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl border border-border bg-surface">
              <h2 className="text-sm font-bold text-text mb-3">Expenses by Category</h2>
              {expenseCatBreakdown.length === 0 ? (
                <p className="py-12 text-center text-xs text-text-muted">No paid expenses in this period yet.</p>
              ) : (
                <div className="space-y-3 max-h-56 overflow-y-auto pr-1">
                  {expenseCatBreakdown.map((c) => {
                    const pct = totalExpCat > 0 ? Math.round((c.total / totalExpCat) * 100) : 0;
                    return (
                      <div key={c.categoryId} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-2 font-medium text-text">
                            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                            {c.name}
                          </span>
                          <span className="font-semibold text-text tabular-nums">
                            {formatInr(c.total)} <span className="text-text-muted font-normal">({pct}%)</span>
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-muted overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${Math.max(4, pct)}%`, backgroundColor: c.color }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Filters */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 rounded-2xl border border-border bg-surface p-3 shadow-2xs">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search title, vendor, invoice #, notes…"
                className="w-full h-9 pl-9 pr-3 rounded-xl border border-border bg-surface-muted/40 text-xs font-medium text-text placeholder:text-text-muted/80 hover:border-border/90 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:bg-surface transition"
              />
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              <div className="relative">
                <select
                  value={typeFilter}
                  onChange={(e) => {
                    setTypeFilter(e.target.value as LedgerEntryType | "");
                    setPage(1);
                  }}
                  aria-label="Filter by type"
                  className="w-full sm:w-auto h-9 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-8 text-xs font-medium text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                >
                  <option value="">All Types</option>
                  <option value="income">Income / Sales</option>
                  <option value="expense">Expenses / Purchases</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>

              <div className="relative">
                <select
                  value={categoryFilter}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter by category"
                  className="w-full sm:w-auto sm:max-w-[190px] h-9 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-8 text-xs font-medium text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer truncate"
                >
                  <option value="">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>

              <div className="relative">
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as LedgerStatus | "");
                    setPage(1);
                  }}
                  aria-label="Filter by status"
                  className="w-full sm:w-auto h-9 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-8 text-xs font-medium text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                >
                  <option value="">All Status</option>
                  <option value="paid">Paid</option>
                  <option value="pending">Pending</option>
                  <option value="cancelled">Cancelled</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>

              <div className="relative">
                <select
                  value={methodFilter}
                  onChange={(e) => {
                    setMethodFilter(e.target.value as LedgerPaymentMethod | "");
                    setPage(1);
                  }}
                  aria-label="Filter by payment method"
                  className="w-full sm:w-auto h-9 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-8 text-xs font-medium text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                >
                  <option value="">All Methods</option>
                  {(Object.keys(PAYMENT_METHOD_LABELS) as LedgerPaymentMethod[]).map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
              </div>

              {(search || typeFilter || categoryFilter || statusFilter || methodFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setTypeFilter("");
                    setCategoryFilter("");
                    setStatusFilter("");
                    setMethodFilter("");
                    setPage(1);
                  }}
                  className="col-span-2 sm:col-span-1 h-9 inline-flex items-center justify-center gap-1 px-3 rounded-xl border border-border bg-surface hover:bg-surface-muted text-xs font-medium text-text-muted hover:text-text transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          {/* Entries Table (Desktop) + Cards (Mobile) */}
          <div className="rounded-2xl border border-border bg-surface overflow-hidden">
            {listQuery.isLoading ? (
              <div className="p-10 text-center text-sm text-text-muted">Loading ledger entries…</div>
            ) : entries.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <p className="text-sm font-semibold text-text">No entries match these filters</p>
                <p className="text-xs text-text-muted">Click Add Sale or Add Expense to start tracking.</p>
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-surface-muted/60 text-text-muted uppercase tracking-wider text-[10px]">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Date</th>
                        <th className="px-3 py-3 font-semibold">Title / Party</th>
                        <th className="px-3 py-3 font-semibold">Category</th>
                        <th className="px-3 py-3 font-semibold">Method</th>
                        <th className="px-3 py-3 font-semibold">Status</th>
                        {activeFields.slice(0, 2).map((f) => (
                          <th key={f.id} className="px-3 py-3 font-semibold">
                            {f.label}
                          </th>
                        ))}
                        <th className="px-3 py-3 font-semibold text-right">Amount</th>
                        <th className="px-4 py-3 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {entries.map((entry) => (
                        <tr key={entry.id} className="hover:bg-surface-muted/30 transition-colors">
                          <td className="px-4 py-3 whitespace-nowrap text-text-muted tabular-nums">
                            {entry.entryDate}
                          </td>
                          <td className="px-3 py-3">
                            <p className="font-semibold text-text">{entry.title}</p>
                            {(entry.partyName || entry.referenceNo) && (
                              <p className="text-[11px] text-text-muted">
                                {[entry.partyName, entry.referenceNo ? `#${entry.referenceNo}` : null]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-surface-muted border border-border text-[11px] font-medium text-text">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ backgroundColor: entry.categoryColor }}
                              />
                              {entry.categoryName}
                            </span>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap text-text-muted">
                            {PAYMENT_METHOD_LABELS[entry.paymentMethod]}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                                entry.status === "paid"
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                  : entry.status === "pending"
                                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                                    : "bg-stone-500/10 text-text-muted"
                              }`}
                            >
                              {LEDGER_STATUS_LABELS[entry.status]}
                            </span>
                          </td>
                          {activeFields.slice(0, 2).map((f) => {
                            const val = entry.customFields?.[f.key];
                            return (
                              <td key={f.id} className="px-3 py-3 text-text-muted whitespace-nowrap">
                                {val === undefined || val === null || val === ""
                                  ? "–"
                                  : typeof val === "boolean"
                                    ? val
                                      ? "Yes"
                                      : "No"
                                    : String(val)}
                              </td>
                            );
                          })}
                          <td
                            className={`px-3 py-3 text-right font-bold tabular-nums whitespace-nowrap ${
                              entry.type === "income"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }`}
                          >
                            {entry.type === "income" ? "+" : "-"}
                            {formatInr(entry.amount)}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {entry.status === "pending" && (
                                <button
                                  type="button"
                                  title="Mark Paid"
                                  onClick={() =>
                                    updateEntryMut.mutate(
                                      { id: entry.id, body: { status: "paid" } },
                                      { onSuccess: () => toast.success("Marked as paid") },
                                    )
                                  }
                                  className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-500/10 cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                title="Edit"
                                onClick={() => {
                                  setEditingEntry(entry);
                                  setEntryModalOpen(true);
                                }}
                                className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Delete"
                                onClick={() => setDeletingEntry(entry)}
                                className="p-1.5 rounded-lg text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards */}
                <div className="md:hidden divide-y divide-border/60">
                  {entries.map((entry) => (
                    <div key={entry.id} className="p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-text truncate">{entry.title}</p>
                          <p className="text-[11px] text-text-muted">
                            {entry.entryDate} · {entry.categoryName} · {LEDGER_STATUS_LABELS[entry.status]}
                          </p>
                        </div>
                        <p
                          className={`text-sm font-bold tabular-nums shrink-0 ${
                            entry.type === "income" ? "text-emerald-600" : "text-rose-600"
                          }`}
                        >
                          {entry.type === "income" ? "+" : "-"}
                          {formatInr(entry.amount)}
                        </p>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntry(entry);
                            setEntryModalOpen(true);
                          }}
                          className="text-xs font-medium text-text-muted hover:text-text px-2 py-1 rounded border border-border"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingEntry(entry)}
                          className="text-xs font-medium text-rose-600 px-2 py-1 rounded border border-rose-500/30"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-2.5 border-t border-border text-xs text-text-muted">
                    <span>
                      Page {page} of {totalPages} ({total} total)
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => p - 1)}
                        className="px-2.5 py-1 rounded border border-border disabled:opacity-40 cursor-pointer"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => p + 1)}
                        className="px-2.5 py-1 rounded border border-border disabled:opacity-40 cursor-pointer"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* ─── TAB 2: Categories ──────────────────────────────────────────────── */}
      {tab === "categories" && (
        <div className="space-y-5">
          <form onSubmit={handleCreateCategory} className="p-4 rounded-2xl border border-border bg-surface space-y-3">
            <h2 className="text-sm font-bold text-text">Add Custom Category</h2>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-semibold text-text-muted mb-1">Category Name</label>
                <input
                  type="text"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="e.g. Studio Maintenance, Wholesale Sales"
                  className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">Type</label>
                <div className="relative">
                  <select
                    value={catType}
                    onChange={(e) => setCatType(e.target.value as LedgerEntryType)}
                    className="h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">Color</label>
                <div className="flex items-center gap-1 py-1.5">
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setCatColor(hex)}
                      className={`w-5 h-5 rounded-full cursor-pointer ${catColor === hex ? "ring-2 ring-offset-1 ring-text" : ""}`}
                      style={{ backgroundColor: hex }}
                      aria-label={`Color ${hex}`}
                    />
                  ))}
                </div>
              </div>
              <button
                type="submit"
                disabled={createCatMut.isPending}
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                Add Category
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(["expense", "income"] as const).map((grp) => (
              <div key={grp} className="p-4 rounded-2xl border border-border bg-surface space-y-2.5">
                <h3 className="text-sm font-bold text-text capitalize">
                  {grp === "expense" ? "Expense Categories" : "Income / Sales Categories"}
                </h3>
                <div className="divide-y divide-border/60">
                  {categories
                    .filter((c) => c.type === grp)
                    .map((c) => (
                      <div key={c.id} className="flex items-center justify-between py-2.5 gap-2">
                        <div className={`flex items-center gap-2.5 min-w-0 ${c.active ? "" : "opacity-50"}`}>
                          <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                          <span className="text-sm font-medium text-text truncate">{c.name}</span>
                          {c.isDefault && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-muted text-text-muted">
                              Default
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            updateCatMut.mutate(
                              { id: c.id, body: { active: !c.active } },
                              { onSuccess: () => toast.success(c.active ? "Category archived" : "Category restored") },
                            )
                          }
                          className="text-xs font-medium px-2.5 py-1 rounded-lg border border-border hover:bg-surface-muted text-text cursor-pointer"
                        >
                          {c.active ? "Archive" : "Restore"}
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── TAB 3: Custom Fields ───────────────────────────────────────────── */}
      {tab === "fields" && (
        <div className="space-y-5">
          <form onSubmit={handleCreateField} className="p-4 rounded-2xl border border-border bg-surface space-y-3">
            <h2 className="text-sm font-bold text-text">Create Custom Field</h2>
            <p className="text-xs text-text-muted">
              Add your own inputs (e.g. GST %, Vendor City, Asset Tag, Warranty Date) to expense or sales entries.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">Field Label *</label>
                <input
                  type="text"
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder="e.g. GST %"
                  className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">Type</label>
                <div className="relative">
                  <select
                    value={fieldType}
                    onChange={(e) => setFieldType(e.target.value as CustomFieldType)}
                    className="w-full h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                  >
                    {(Object.keys(CUSTOM_FIELD_TYPE_LABELS) as CustomFieldType[]).map((ft) => (
                      <option key={ft} value={ft}>
                        {CUSTOM_FIELD_TYPE_LABELS[ft]}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">Applies To</label>
                <div className="relative">
                  <select
                    value={fieldScope}
                    onChange={(e) => setFieldScope(e.target.value as CustomFieldScope)}
                    className="w-full h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 transition cursor-pointer"
                  >
                    <option value="all">Both Income &amp; Expenses</option>
                    <option value="expense">Expenses Only</option>
                    <option value="income">Income / Sales Only</option>
                  </select>
                  <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>
              <div className="flex items-end gap-3">
                <label className="flex items-center gap-2 text-sm text-text pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fieldRequired}
                    onChange={(e) => setFieldRequired(e.target.checked)}
                    className="h-4 w-4 rounded accent-primary"
                  />
                  Required
                </label>
                <button
                  type="submit"
                  disabled={createFieldMut.isPending}
                  className="flex-1 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  Add Field
                </button>
              </div>
            </div>
            {fieldType === "select" && (
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">
                  Dropdown Options (comma-separated) *
                </label>
                <input
                  type="text"
                  value={fieldOptionsText}
                  onChange={(e) => setFieldOptionsText(e.target.value)}
                  placeholder="e.g. 0%, 5%, 12%, 18%"
                  className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
                />
              </div>
            )}
          </form>

          <div className="p-4 rounded-2xl border border-border bg-surface space-y-2">
            <h3 className="text-sm font-bold text-text">Configured Custom Fields ({fields.length})</h3>
            {fields.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-muted">No custom fields added yet.</p>
            ) : (
              <div className="divide-y divide-border/60">
                {fields.map((f) => (
                  <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className={f.active ? "" : "opacity-50"}>
                      <p className="text-sm font-semibold text-text">
                        {f.label}{" "}
                        <span className="text-[11px] font-normal text-text-muted">
                          ({CUSTOM_FIELD_TYPE_LABELS[f.fieldType]} · applies to {f.appliesTo})
                        </span>
                      </p>
                      {f.fieldType === "select" && f.options.length > 0 && (
                        <p className="text-[11px] text-text-muted">Options: {f.options.join(", ")}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          updateFieldMut.mutate({ id: f.id, body: { required: !f.required } })
                        }
                        className={`text-xs font-medium px-2.5 py-1 rounded-lg border cursor-pointer ${
                          f.required
                            ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            : "border-border text-text-muted"
                        }`}
                      >
                        {f.required ? "Required" : "Optional"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateFieldMut.mutate(
                            { id: f.id, body: { active: !f.active } },
                            { onSuccess: () => toast.success(f.active ? "Field disabled" : "Field enabled") },
                          )
                        }
                        className="text-xs font-medium px-2.5 py-1 rounded-lg border border-border hover:bg-surface-muted text-text cursor-pointer"
                      >
                        {f.active ? "Disable" : "Enable"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <ExpenseEntryModal
        open={entryModalOpen}
        onClose={() => setEntryModalOpen(false)}
        entry={editingEntry}
        defaultType={entryDefaultType}
        categories={categories}
        fields={fields}
      />

      <ConfirmDialog
        isOpen={Boolean(deletingEntry)}
        onClose={() => setDeletingEntry(null)}
        title="Delete ledger entry?"
        description={
          deletingEntry
            ? `Permanently delete "${deletingEntry.title}" (${formatInr(deletingEntry.amount)})?`
            : ""
        }
        confirmLabel="Delete"
        tone="danger"
        onConfirm={() => {
          if (!deletingEntry) return;
          deleteEntryMut.mutate(deletingEntry.id, {
            onSuccess: () => {
              toast.success("Entry deleted");
              setDeletingEntry(null);
            },
            onError: (err) => toast.error("Delete failed", { description: err.message }),
          });
        }}
      />
    </div>
  );
}
