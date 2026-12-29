import { useState } from "react";
import { FileText, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../../lib/cn.ts";
import { Modal } from "../ui/Modal.tsx";
import { api } from "../../api/client.ts";
import type { DbOrder } from "../../types/index.ts";

interface InvoiceButtonProps {
  order: DbOrder;
  businessName?: string;
  businessSettings?: { gstin?: string | null; address?: string | null };
  upiId?: string | null;
  className?: string;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function InvoiceButton({ order, businessName, businessSettings, upiId, className }: InvoiceButtonProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const totalAmount = Number(order.totalAmount ?? 0);
  const totalPaid = order.paymentSummary?.totalPaid ?? 0;
  const balanceDue = order.paymentSummary?.balanceDue ?? Math.max(0, totalAmount - totalPaid);
  const fullyPaid = balanceDue === 0 && totalPaid > 0;
  const isGstOrder = order.invoiceType === "gst";

  const missingGstin = isGstOrder && fullyPaid && !businessSettings?.gstin;

  const confirmDescription = fullyPaid
    ? isGstOrder
      ? `Generate GST Tax Invoice for Order ${order.orderNo} (${inr(totalAmount)}).`
      : `Generate Normal Invoice for Order ${order.orderNo} (${inr(totalAmount)}).`
    : `Payment not cleared yet (${inr(balanceDue)} balance due). Generating a Purchase Order instead.`;

  const handleGenerate = async () => {
    setConfirmOpen(false);
    setIsGenerating(true);
    try {
      let gstInvoiceNumber = order.gstInvoiceNumber ?? undefined;

      // Assign GST invoice number if needed
      if (isGstOrder && fullyPaid && !gstInvoiceNumber) {
        const res = await api.post<{ gstInvoiceNumber: string }>(`/orders/${order.id}/gst-invoice-number`);
        gstInvoiceNumber = res.gstInvoiceNumber;
      }

      const [{ pdf }, { InvoiceDocument }] = await Promise.all([
        import("@react-pdf/renderer"),
        import("./InvoiceDocument.tsx"),
      ]);

      const blob = await pdf(
        <InvoiceDocument
          order={order}
          businessName={businessName ?? "Saba Art"}
          {...(businessSettings !== undefined && { businessSettings })}
          upiId={upiId ?? null}
          invoiceMode={fullyPaid ? (isGstOrder ? "gst" : "normal") : "normal"}
          {...(gstInvoiceNumber !== undefined && { gstInvoiceNumber })}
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
        title={fullyPaid ? `Generate ${isGstOrder ? "GST Tax Invoice" : "Invoice"}` : "Payment pending — generate Purchase Order"}
      >
        {isGenerating ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Generating…
          </>
        ) : (
          <>
            <FileText className="w-3.5 h-3.5" />
            {fullyPaid ? (isGstOrder ? "GST Invoice" : "Invoice") : "Purchase Order"}
          </>
        )}
      </button>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={fullyPaid ? (isGstOrder ? "Generate GST Tax Invoice" : "Generate Invoice") : "Generate Purchase Order"}
        description={confirmDescription}
        className="sm:max-w-md bg-surface text-text border border-border"
      >
        <div className="p-5 space-y-4">
          {missingGstin && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="text-12">
                Your shop GSTIN is not set. Go to <strong>Settings → Business Info</strong> to add it before generating a GST invoice.
              </p>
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
              disabled={missingGstin}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-12 font-semibold text-white cursor-pointer disabled:opacity-50",
                fullyPaid ? "bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-600" : "bg-primary hover:bg-amber-600",
              )}
            >
              {fullyPaid
                ? (isGstOrder ? "Generate GST Invoice" : "Generate Invoice")
                : "Generate Purchase Order"}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
