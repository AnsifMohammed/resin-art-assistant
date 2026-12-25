import { useRef, useState, type FormEvent } from "react";
import { AlertCircle, ShieldOff, X } from "lucide-react";
import { disableMfa } from "../../api/auth.ts";
import { isApiError } from "../../api/client.ts";
import { ResinSpinner } from "../shared/Loaders.tsx";

interface DisableMfaModalProps {
  open: boolean;
  onClose: () => void;
  onDisabled: () => void;
}

export function DisableMfaModal({ open, onClose, onDisabled }: DisableMfaModalProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  function handleClose() {
    setPassword("");
    setError(null);
    setLoading(false);
    onClose();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    if (!password) {
      setError("Enter your password to confirm.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await disableMfa(password);
      onDisabled();
    } catch (err) {
      setError(
        isApiError(err) ? err.message : "Could not disable 2FA. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div
        className="w-full max-w-sm my-auto rounded-2xl bg-surface p-6 shadow-xl border border-border space-y-4 animate-in zoom-in-95 duration-150"
        role="dialog"
        aria-modal="true"
        aria-label="Disable two-factor authentication"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
              <ShieldOff size={18} />
            </div>
            <div>
              <h3 className="font-display font-bold text-base text-text">
                Disable Two-Factor Authentication
              </h3>
              <p className="text-xs text-text-muted">Confirm your password to proceed</p>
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

        {/* Warning */}
        <div className="p-3 rounded-xl bg-rose-500/8 border border-rose-500/20 text-xs text-rose-700 dark:text-rose-400 leading-relaxed">
          This will remove 2FA from your account. You'll need to re-enroll to protect it again.
        </div>

        {/* Form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div>
            <label
              htmlFor="disable-mfa-password"
              className="block text-xs font-semibold text-text mb-1.5"
            >
              Confirm your password
            </label>
            <input
              ref={inputRef}
              id="disable-mfa-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Your password"
              className="w-full h-11 pl-3 pr-3 rounded-lg bg-surface-muted border border-border text-text focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500 transition"
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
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
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer transition disabled:opacity-60"
            >
              {loading && <ResinSpinner size="sm" tone="current" />}
              <span>Disable 2FA</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
