import { useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../../lib/cn.ts";
import { Modal } from "../ui/Modal.tsx";
import type { DbOrder } from "../../types/index.ts";

interface InvoiceButtonProps {
  order: DbOrder;
  businessName?: string;
  upiId?: string;
  className?: string;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function InvoiceButton({ order, businessName, upiId, className }: InvoiceButtonProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [invoiceMode, setInvoiceMode] = useState<"normal" | "gst">(
    order.invoiceType === "gst" ? "gst" : "normal",
  );

  // Mirrors the derivation in InvoiceDocument so the dialog and the PDF agree.
  const totalAmount = Number(order.totalAmount ?? 0);
  const totalPaid = order.paymentSummary?.totalPaid ?? 0;
  const balanceDue = order.paymentSummary?.balanceDue ?? Math.max(0, totalAmount - totalPaid);
  const fullyPaid = balanceDue === 0 && totalPaid > 0;

  const confirmDescription = fullyPaid
    ? `Order ${order.orderNo} is fully paid (${inr(totalAmount)}). Choose Normal Invoice or GST Invoice below.`
    : `Payment is not cleared yet (${inr(balanceDue)} balance due out of ${inr(totalAmount)}). Generating a Purchase Order — Invoice unlocks once full payment is cleared.`;

  const handleGenerate = async () => {
    setConfirmOpen(false);
    setIsGenerating(true);
    try {
      const [{ pdf }, { InvoiceDocument }] = await Promise.all([
        import("@react-pdf/renderer"),
        import("./InvoiceDocument.tsx"),
      ]);

      const blob = await pdf(
        <InvoiceDocument
          order={order}
          businessName={businessName ?? "Saba Art"}
          upiId={upiId ?? "sabaart@upi"}
          invoiceMode={fullyPaid ? invoiceMode : "normal"}
        />
      ).toBlob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      console.error("Document generation failed", err);
      toast.error("Could not generate the PDF. Please try again.");
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        disabled={isGenerating}
        className={cn(
          "px-2.5 py-1 rounded-lg border text-11 font-semibold inline-flex items-center gap-1 shadow-xs transition-colors cursor-pointer disabled:opacity-50",
          fullyPaid
            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20"
            : "bg-surface-muted border-border text-text hover:bg-surface",
          className,
        )}
        title={fullyPaid ? "Payment cleared — generate Invoice" : "Payment pending — generate Purchase Order"}
      >
        {isGenerating ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Generating…
          </>
        ) : (
          <>
            <FileText className="w-3.5 h-3.5" />
            {fullyPaid ? "Invoice" : "Purchase Order"}
          </>
        )}
      </button>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={fullyPaid ? "Generate Invoice" : "Generate Purchase Order"}
        description={confirmDescription}
        className="sm:max-w-md bg-surface text-text border border-border"
      >
        <div className="p-5 space-y-4">
          {fullyPaid && (
            <div className="space-y-1.5">
              <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">
                Invoice Format
              </p>
              <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-muted p-1">
                <button
                  type="button"
                  onClick={() => setInvoiceMode("normal")}
                  className={cn(
                    "flex-1 rounded-md px-3 py-2 text-12 font-semibold transition-colors cursor-pointer",
                    invoiceMode === "normal"
                      ? "bg-surface text-text shadow-xs border border-border"
                      : "text-text-muted hover:text-text",
                  )}
                >
                  Normal Invoice
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceMode("gst")}
                  className={cn(
                    "flex-1 rounded-md px-3 py-2 text-12 font-semibold transition-colors cursor-pointer",
                    invoiceMode === "gst"
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-text-muted hover:text-text",
                  )}
                >
                  GST Invoice
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="px-3 py-1.5 rounded-lg border border-border bg-surface text-12 font-medium text-text hover:bg-surface-muted cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleGenerate()}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-12 font-semibold text-white cursor-pointer",
                fullyPaid ? "bg-emerald-600 hover:bg-emerald-700" : "bg-primary hover:bg-amber-600",
              )}
            >
              {fullyPaid
                ? `Generate ${invoiceMode === "gst" ? "GST " : ""}Invoice`
                : "Generate Purchase Order"}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
