import { useEffect, useRef, useState, type FormEvent } from "react";
import QRCode from "qrcode";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  ShieldCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import * as authApi from "../../api/auth.ts";
import { isApiError } from "../../api/client.ts";
import { ResinSpinner } from "../shared/Loaders.tsx";

type Step = "password" | "scan" | "codes";

interface EnableMfaModalProps {
  isOpen: boolean;
  onClose: () => void;
  onEnabled: () => void;
  email?: string | undefined;
}

export function EnableMfaModal({
  isOpen,
  onClose,
  onEnabled,
  email,
}: EnableMfaModalProps) {
  const [step, setStep] = useState<Step>("password");

  // password step
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // scan step
  const [secret, setSecret] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  // codes step
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  const passwordInputRef = useRef<HTMLInputElement>(null);
  const totpInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen && step === "password") {
      setTimeout(() => passwordInputRef.current?.focus(), 50);
    }
  }, [isOpen, step]);

  useEffect(() => {
    if (step === "scan") {
      setTimeout(() => totpInputRef.current?.focus(), 50);
    }
  }, [step]);

  if (!isOpen) return null;

  function handleClose() {
    setStep("password");
    setPassword("");
    setShowPassword(false);
    setPasswordLoading(false);
    setPasswordError(null);
    setSecret("");
    setQrDataUrl(null);
    setShowSecret(false);
    setTotpCode("");
    setConfirmLoading(false);
    setConfirmError(null);
    setRecoveryCodes([]);
    setCopied(false);
    onClose();
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    if (passwordLoading) return;
    if (!password) {
      setPasswordError("Enter your current password.");
      return;
    }
    setPasswordError(null);
    setPasswordLoading(true);
    try {
      const res = await authApi.startMfaEnable(password);
      setSecret(res.secret);
      const dataUrl = await QRCode.toDataURL(res.uri, {
        width: 220,
        margin: 1,
        color: { dark: "#111827", light: "#FFFFFF" },
      });
      setQrDataUrl(dataUrl);
      setStep("scan");
    } catch (err) {
      setPasswordError(
        isApiError(err) ? err.message : "Could not start 2FA setup. Please try again.",
      );
    } finally {
      setPasswordLoading(false);
    }
  }

  async function handleConfirmSubmit(e: FormEvent) {
    e.preventDefault();
    if (confirmLoading) return;
    const digits = totpCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(digits)) {
      setConfirmError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setConfirmError(null);
    setConfirmLoading(true);
    try {
      const res = await authApi.confirmMfaEnable(digits);
      setRecoveryCodes(res.recoveryCodes);
      toast.success("Two-factor authentication enabled");
      setStep("codes");
    } catch (err) {
      setConfirmError(
        isApiError(err) ? err.message : "Invalid code. Please try again.",
      );
    } finally {
      setConfirmLoading(false);
    }
  }

  async function handleCopy() {
    if (!recoveryCodes.length) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setCopied(true);
      toast.success("Backup codes copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy codes");
    }
  }

  function handleDownload() {
    if (!recoveryCodes.length) return;
    const content = [
      "Saba Art Assistant — Two-Step Verification Backup Codes",
      ...(email ? [`Account: ${email}`] : []),
      `Generated: ${new Date().toISOString()}`,
      "",
      "Each code can only be used once. Store them somewhere safe.",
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

  function handleDone() {
    handleClose();
    onEnabled();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div
        className="w-full max-w-md my-auto rounded-2xl bg-surface p-6 shadow-xl border border-border space-y-4 animate-in zoom-in-95 duration-150"
        role="dialog"
        aria-modal="true"
        aria-label="Enable two-factor authentication"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
              <ShieldCheck size={18} />
            </div>
            <div>
              <h3 className="font-display font-bold text-base text-text">
                Set up two-factor authentication
              </h3>
              <p className="text-xs text-text-muted">
                {step === "password" && "Confirm your password to begin"}
                {step === "scan" && "Scan the QR code with your authenticator app"}
                {step === "codes" && "Save your backup codes"}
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

        {/* Step indicators */}
        <div className="flex items-center gap-1.5">
          {(["password", "scan", "codes"] as Step[]).map((s, i) => (
            <div
              key={s}
              className={`h-1 flex-1 rounded-full transition-colors ${
                step === s
                  ? "bg-primary"
                  : i < (["password", "scan", "codes"] as Step[]).indexOf(step)
                    ? "bg-primary/40"
                    : "bg-surface-muted"
              }`}
            />
          ))}
        </div>

        {/* Step 1: password */}
        {step === "password" && (
          <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-4" noValidate>
            <p className="text-xs text-text-muted leading-relaxed">
              Enter your current password to verify it's you, then scan the QR code with an
              authenticator app (such as Google Authenticator or Authy).
            </p>

            <div>
              <label
                htmlFor="enable-mfa-password"
                className="block text-xs font-semibold text-text mb-1.5"
              >
                Current password
              </label>
              <div className="relative">
                <input
                  ref={passwordInputRef}
                  id="enable-mfa-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Your password"
                  className="w-full h-11 pl-3 pr-10 rounded-lg bg-surface-muted border border-border text-text focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text transition cursor-pointer"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            {passwordError && (
              <div
                role="alert"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-xs font-medium"
              >
                <AlertCircle size={14} className="shrink-0" />
                <span>{passwordError}</span>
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
                disabled={passwordLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:brightness-105 cursor-pointer transition disabled:opacity-60"
              >
                {passwordLoading && <ResinSpinner size="sm" tone="current" />}
                <span>Continue</span>
              </button>
            </div>
          </form>
        )}

        {/* Step 2: scan QR and enter code */}
        {step === "scan" && (
          <form onSubmit={(e) => void handleConfirmSubmit(e)} className="space-y-4" noValidate>
            <p className="text-xs text-text-muted leading-relaxed">
              Open your authenticator app, tap <strong className="text-text">+</strong> or{" "}
              <strong className="text-text">Add account</strong>, then scan the code below.
            </p>

            {/* QR code */}
            <div className="flex justify-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Authenticator QR code"
                  className="w-[180px] h-[180px] rounded-xl border border-border"
                />
              ) : (
                <div className="w-[180px] h-[180px] rounded-xl border border-border bg-surface-muted flex items-center justify-center">
                  <ResinSpinner size="md" />
                </div>
              )}
            </div>

            {/* Manual entry */}
            <div>
              <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-1">
                Can't scan? Enter this key manually
              </p>
              <div className="flex items-center gap-2 p-2 rounded-lg border border-border bg-surface-muted">
                <code className={`flex-1 text-xs font-mono text-text break-all ${showSecret ? "" : "blur-sm select-none"}`}>
                  {secret}
                </code>
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="text-text-muted hover:text-text transition cursor-pointer shrink-0"
                  aria-label={showSecret ? "Hide key" : "Show key"}
                >
                  {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            {/* TOTP code input */}
            <div>
              <label
                htmlFor="enable-mfa-totp"
                className="block text-xs font-semibold text-text mb-1.5"
              >
                Enter the 6-digit code from your app
              </label>
              <input
                ref={totpInputRef}
                id="enable-mfa-totp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                className="w-full h-11 px-3 rounded-lg text-center font-mono text-lg tracking-[0.25em] bg-surface-muted border border-border text-text focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
              />
            </div>

            {confirmError && (
              <div
                role="alert"
                className="flex items-center gap-2 p-2.5 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-xs font-medium"
              >
                <AlertCircle size={14} className="shrink-0" />
                <span>{confirmError}</span>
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
                disabled={confirmLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:brightness-105 cursor-pointer transition disabled:opacity-60"
              >
                {confirmLoading && <ResinSpinner size="sm" tone="current" />}
                <span>Enable 2FA</span>
              </button>
            </div>
          </form>
        )}

        {/* Step 3: recovery codes */}
        {step === "codes" && (
          <div className="space-y-4">
            <p className="text-xs text-text-muted leading-relaxed">
              Two-factor authentication is now active. Save these 8 backup codes in a safe place —
              each can be used once if you ever lose access to your authenticator app.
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
              onClick={handleDone}
              className="w-full h-10 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:brightness-105 transition cursor-pointer"
            >
              I've saved these — Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
