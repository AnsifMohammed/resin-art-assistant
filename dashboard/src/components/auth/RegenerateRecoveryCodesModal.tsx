import { useState, type FormEvent } from "react";
import { AlertCircle, Check, Copy, Download, KeyRound, X } from "lucide-react";
import { toast } from "sonner";
import * as authApi from "../../api/auth.ts";
import { isApiError } from "../../api/client.ts";
import { ResinSpinner } from "../shared/Loaders.tsx";

interface RegenerateRecoveryCodesModalProps {
  isOpen: boolean;
  onClose: () => void;
  email?: string | undefined;
  remainingCount?: number | undefined;
}

export function RegenerateRecoveryCodesModal({
  isOpen,
  onClose,
  email,
  remainingCount,
}: RegenerateRecoveryCodesModalProps) {
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  function handleClose() {
    setCode("");
    setError(null);
    setRecoveryCodes(null);
    setCopied(false);
    setLoading(false);
    onClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    const digits = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(digits)) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await authApi.regenerateRecoveryCodes(digits);
      setRecoveryCodes(res.recoveryCodes);
      toast.success("New backup codes generated");
    } catch (err) {
      setError(
        isApiError(err) ? err.message : "Couldn't generate new backup codes."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!recoveryCodes) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setCopied(true);
      toast.success("Backup codes copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy codes");
    }
  }

  function handleDownload() {
    if (!recoveryCodes) return;
    const content = [
      "Saba Art Assistant — Two-Step Verification Backup Codes",
      ...(email ? [`Account: ${email}`] : []),
      `Generated: ${new Date().toISOString()}`,
      "",
      "Each code can only be used once. Previous backup codes are now invalid.",
      "",
      ...recoveryCodes,
      "",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "saba-art-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div
        className="w-full max-w-md rounded-2xl bg-surface p-6 shadow-xl border border-border space-y-4 animate-in zoom-in-95 duration-150"
        role="dialog"
        aria-modal="true"
        aria-label="Backup recovery codes"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
              <KeyRound size={18} />
            </div>
            <div>
              <h3 className="font-display font-bold text-base text-text">
                Backup recovery codes
              </h3>
              <p className="text-xs text-text-muted">
                {typeof remainingCount === "number"
                  ? `${remainingCount} unused code${remainingCount === 1 ? "" : "s"} remaining`
                  : "Replace your existing single-use backup codes"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted transition cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!recoveryCodes ? (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <p className="text-xs text-text-muted leading-relaxed">
              Enter your current 6-digit authenticator code to generate 8 new backup codes. Your old codes will stop working immediately.
            </p>

            <div>
              <label
                htmlFor="regen-mfa-code"
                className="block text-xs font-semibold text-text mb-1.5"
              >
                Current 6-digit code
              </label>
              <input
                id="regen-mfa-code"
                type="text"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                className="w-full h-11 px-3 rounded-lg text-center font-mono text-lg tracking-[0.25em] bg-surface-muted border border-border text-text focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-xs font-medium"
              >
                <AlertCircle size={14} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-lg border border-border bg-surface text-text text-xs font-medium hover:bg-surface-muted cursor-pointer transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:brightness-105 cursor-pointer transition disabled:opacity-60"
              >
                {loading && <ResinSpinner size="sm" tone="current" />}
                <span>Generate new codes</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-text-muted leading-relaxed">
              Save these 8 codes in a safe place. Each can be used once if you lose access to your authenticator app.
            </p>

            <div className="grid grid-cols-2 gap-2 p-3 rounded-xl border border-border bg-surface-muted/60">
              {recoveryCodes.map((rc) => (
                <div
                  key={rc}
                  className="py-1.5 px-2 rounded-lg bg-surface border border-border text-center font-mono text-xs font-semibold tracking-wider text-text select-all"
                >
                  {rc}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-text text-xs font-medium hover:bg-surface-muted transition cursor-pointer"
              >
                {copied ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                <span>{copied ? "Copied" : "Copy all"}</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-text text-xs font-medium hover:bg-surface-muted transition cursor-pointer"
              >
                <Download size={14} />
                <span>Download .txt</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleClose}
              className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:brightness-105 transition cursor-pointer"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
