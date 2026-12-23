import { useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import { ChevronDown, Loader2, Receipt } from "lucide-react";
import { toast } from "sonner";
import { Modal } from "../ui/Modal.tsx";
import { useCreateExpense, useUpdateExpense } from "../../hooks/useExpenses.ts";
import {
  PAYMENT_METHOD_LABELS,
  LEDGER_STATUS_LABELS,
  type ExpenseCategory,
  type ExpenseEntry,
  type ExpenseFieldDefinition,
  type LedgerEntryType,
  type LedgerPaymentMethod,
  type LedgerStatus,
} from "../../types/expenses.ts";

interface ExpenseEntryModalProps {
  open: boolean;
  onClose: () => void;
  entry?: ExpenseEntry | null;
  defaultType?: LedgerEntryType;
  categories: ExpenseCategory[];
  fields: ExpenseFieldDefinition[];
}

export function ExpenseEntryModal({
  open,
  onClose,
  entry,
  defaultType = "expense",
  categories,
  fields,
}: ExpenseEntryModalProps) {
  const createMut = useCreateExpense();
  const updateMut = useUpdateExpense();
  const isEditing = Boolean(entry);

  const [type, setType] = useState<LedgerEntryType>(defaultType);
  const [categoryId, setCategoryId] = useState("");
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [entryDate, setEntryDate] = useState(() => dayjs().format("YYYY-MM-DD"));
  const [paymentMethod, setPaymentMethod] = useState<LedgerPaymentMethod>("upi");
  const [status, setStatus] = useState<LedgerStatus>("paid");
  const [partyName, setPartyName] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [notes, setNotes] = useState("");
  const [receiptUrl, setReceiptUrl] = useState("");
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});

  const availableCategories = useMemo(
    () => categories.filter((c) => c.type === type && (c.active || c.id === entry?.categoryId)),
    [categories, type, entry?.categoryId],
  );

  const applicableFields = useMemo(
    () => fields.filter((f) => f.active && (f.appliesTo === "all" || f.appliesTo === type)),
    [fields, type],
  );

  useEffect(() => {
    if (!open) return;
    if (entry) {
      setType(entry.type);
      setCategoryId(entry.categoryId);
      setTitle(entry.title);
      setAmount(String(entry.amount));
      setEntryDate(entry.entryDate);
      setPaymentMethod(entry.paymentMethod);
      setStatus(entry.status);
      setPartyName(entry.partyName ?? "");
      setReferenceNo(entry.referenceNo ?? "");
      setNotes(entry.notes ?? "");
      setReceiptUrl(entry.receiptUrl ?? "");
      setCustomValues({ ...(entry.customFields ?? {}) });
    } else {
      setType(defaultType);
      const firstCat = categories.find((c) => c.type === defaultType && c.active);
      setCategoryId(firstCat?.id ?? "");
      setTitle("");
      setAmount("");
      setEntryDate(dayjs().format("YYYY-MM-DD"));
      setPaymentMethod("upi");
      setStatus("paid");
      setPartyName("");
      setReferenceNo("");
      setNotes("");
      setReceiptUrl("");
      setCustomValues({});
    }
  }, [open, entry, defaultType, categories]);

  useEffect(() => {
    if (!open) return;
    if (!availableCategories.some((c) => c.id === categoryId)) {
      setCategoryId(availableCategories[0]?.id ?? "");
    }
  }, [availableCategories, categoryId, open]);

  const busy = createMut.isPending || updateMut.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!title.trim()) {
      toast.error("Title is required");
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      toast.error("Enter a valid positive amount");
      return;
    }
    if (!categoryId) {
      toast.error("Select a category");
      return;
    }

    const cleanedCustom: Record<string, unknown> = {};
    for (const f of applicableFields) {
      const val = customValues[f.key];
      const empty = val === undefined || val === null || (typeof val === "string" && val.trim() === "");
      if (empty) {
        if (f.required) {
          toast.error(`"${f.label}" is required`);
          return;
        }
        continue;
      }
      if (f.fieldType === "number") {
        const n = Number(val);
        if (!Number.isFinite(n)) {
          toast.error(`"${f.label}" must be a valid number`);
          return;
        }
        cleanedCustom[f.key] = n;
      } else if (f.fieldType === "boolean") {
        cleanedCustom[f.key] = Boolean(val);
      } else {
        cleanedCustom[f.key] = String(val).trim();
      }
    }

    const payload = {
      type,
      categoryId,
      title: title.trim(),
      amount: numericAmount,
      entryDate,
      paymentMethod,
      status,
      partyName: partyName.trim() || null,
      referenceNo: referenceNo.trim() || null,
      notes: notes.trim() || null,
      receiptUrl: receiptUrl.trim() || null,
      customFields: cleanedCustom,
    };

    if (entry) {
      updateMut.mutate(
        { id: entry.id, body: payload },
        {
          onSuccess: () => {
            toast.success("Entry updated");
            onClose();
          },
          onError: (err) => toast.error("Update failed", { description: err.message }),
        },
      );
    } else {
      createMut.mutate(payload, {
        onSuccess: () => {
          toast.success(type === "income" ? "Income recorded" : "Expense recorded");
          onClose();
        },
        onError: (err) => toast.error("Failed to save entry", { description: err.message }),
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEditing ? "Edit Ledger Entry" : "Add Ledger Entry"}
      description="Record a sale, raw material purchase, rent, utility bill, or any custom expense."
      className="sm:max-w-xl max-h-[90vh] overflow-y-auto bg-surface text-text border border-border"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Type toggle */}
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-surface-muted p-1">
          <button
            type="button"
            onClick={() => setType("expense")}
            className={`py-2 rounded-lg text-xs font-bold transition cursor-pointer ${
              type === "expense"
                ? "bg-rose-500 text-white shadow-xs"
                : "text-text-muted hover:text-text"
            }`}
          >
            Expense / Purchase
          </button>
          <button
            type="button"
            onClick={() => setType("income")}
            className={`py-2 rounded-lg text-xs font-bold transition cursor-pointer ${
              type === "income"
                ? "bg-emerald-600 text-white shadow-xs"
                : "text-text-muted hover:text-text"
            }`}
          >
            Income / Sale
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-text-muted mb-1">Title *</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={type === "income" ? "e.g. Custom resin clock order" : "e.g. Epoxy resin bulk purchase / Studio rent"}
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Amount (₹) *</label>
            <input
              type="number"
              required
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Date *</label>
            <input
              type="date"
              required
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Category *</label>
            <div className="relative">
              <select
                required
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/40 transition cursor-pointer"
              >
                {availableCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Payment Method</label>
            <div className="relative">
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as LedgerPaymentMethod)}
                className="w-full h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/40 transition cursor-pointer"
              >
                {(Object.keys(PAYMENT_METHOD_LABELS) as LedgerPaymentMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Status</label>
            <div className="relative">
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as LedgerStatus)}
                className="w-full h-10 appearance-none rounded-xl border border-border bg-surface-muted/40 pl-3 pr-9 text-sm text-text hover:bg-surface-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/40 transition cursor-pointer"
              >
                {(Object.keys(LEDGER_STATUS_LABELS) as LedgerStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {LEDGER_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              {type === "income" ? "Customer / Party" : "Vendor / Payee"}
            </label>
            <input
              type="text"
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
              placeholder={type === "income" ? "e.g. Walk-in customer" : "e.g. ResinCraft Supplies"}
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Invoice / Bill / UTR #</label>
            <input
              type="text"
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="Optional reference"
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">Receipt Link (optional)</label>
            <input
              type="url"
              value={receiptUrl}
              onChange={(e) => setReceiptUrl(e.target.value)}
              placeholder="https://..."
              className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
            />
          </div>
        </div>

        {/* Dynamic admin-defined custom fields */}
        {applicableFields.length > 0 && (
          <div className="rounded-xl border border-border bg-surface-muted/30 p-3.5 space-y-3">
            <p className="text-xs font-bold uppercase tracking-wider text-text-muted">Custom Fields</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {applicableFields.map((f) => {
                const value = customValues[f.key];
                const setVal = (v: unknown) => setCustomValues((prev) => ({ ...prev, [f.key]: v }));

                if (f.fieldType === "boolean") {
                  return (
                    <label key={f.id} className="flex items-center gap-2 text-sm text-text cursor-pointer pt-5">
                      <input
                        type="checkbox"
                        checked={Boolean(value)}
                        onChange={(e) => setVal(e.target.checked)}
                        className="h-4 w-4 rounded border-border accent-primary"
                      />
                      <span>
                        {f.label}
                        {f.required ? " *" : ""}
                      </span>
                    </label>
                  );
                }

                if (f.fieldType === "select") {
                  return (
                    <div key={f.id}>
                      <label className="block text-xs font-semibold text-text-muted mb-1">
                        {f.label}
                        {f.required ? " *" : ""}
                      </label>
                      <div className="relative">
                        <select
                          value={typeof value === "string" ? value : ""}
                          required={f.required}
                          onChange={(e) => setVal(e.target.value)}
                          className="w-full h-10 appearance-none rounded-xl border border-border bg-surface pl-3 pr-9 text-sm text-text hover:bg-surface-muted/40 focus:outline-none focus:ring-2 focus:ring-primary/40 transition cursor-pointer"
                        >
                          <option value="">Select…</option>
                          {f.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="w-4 h-4 text-text-muted pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={f.id}>
                    <label className="block text-xs font-semibold text-text-muted mb-1">
                      {f.label}
                      {f.required ? " *" : ""}
                    </label>
                    <input
                      type={f.fieldType === "number" ? "number" : f.fieldType === "date" ? "date" : "text"}
                      step={f.fieldType === "number" ? "any" : undefined}
                      required={f.required}
                      value={value === undefined || value === null ? "" : String(value)}
                      onChange={(e) => setVal(e.target.value)}
                      className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-text-muted mb-1">Notes</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional details about this transaction…"
            className="w-full rounded-xl border border-border bg-surface-muted/40 px-3 py-2 text-sm text-text"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-border text-sm font-medium text-text hover:bg-surface-muted cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:brightness-105 disabled:opacity-50 cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
            <span>{isEditing ? "Save Changes" : "Add Entry"}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
