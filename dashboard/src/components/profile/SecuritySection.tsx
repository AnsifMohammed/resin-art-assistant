import { useEffect, useState, type FormEvent } from "react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { AlertCircle, Check, Copy, Download, Eye, EyeOff, Lock, ShieldCheck, ShieldOff } from "lucide-react";
import { isApiError } from "../../api/client.ts";
import { useAuth } from "../../context/AuthContext.tsx";
import { useMfaDisable, useMfaEnable, useMfaSetup } from "../../hooks/useMfa.ts";
import type { MfaSetupResponse } from "../../types/index.ts";
import { Button } from "../ui/Button.tsx";
import { Field, inputClass } from "./ProfileFields.tsx";

type Phase = "idle" | "scan" | "codes" | "disable";

async function copyText(text: string, okMessage: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(okMessage);
  } catch {
    toast.error("Couldn't copy. Select the text and copy it manually.");
  }
}

export function enableErrorMessage(err: unknown): string {
  if (isApiError(err)) {
    if (err.isNetworkError) return "Can't reach the server. Try again.";
    if (err.status === 400 || err.status === 401) return "That code isn't right. Check your authenticator app and try the new code.";
    if (err.status === 429) return "Too many attempts. Wait a moment and try again.";
    return err.message;
  }
  return "Something went wrong. Please try again.";
}

export function disableErrorMessage(err: unknown): string {
  if (isApiError(err)) {
    if (err.code === "MFA_REQUIRED") {
      return "HR requires two-step verification for your account, so it can't be turned off. Ask HR to remove the requirement first.";
    }
    if (err.isNetworkError) return "Can't reach the server. Try again.";
    if (err.status === 400 || err.status === 401 || err.status === 403) {
      return "Your password or code is incorrect.";
    }
    if (err.status === 429) return "Too many attempts. Wait a moment and try again.";
    return err.message;
  }
  return "Something went wrong. Please try again.";
}

interface SecuritySectionProps {
  /** Called after 2FA was enabled and the recovery codes acknowledged (used by /security-setup to leave). */
  onEnabled?: () => void;
}

/** Account security: 2FA status, set up (QR + recovery codes) and disable. */
export function SecuritySection({ onEnabled }: SecuritySectionProps) {
  const { user, refreshUser } = useAuth();
  const enabled = user?.mfaEnabled === true;
  const mustSetup = user?.mustSetupMfa === true;

  const [phase, setPhase] = useState<Phase>("idle");
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const setupMutation = useMfaSetup();
  const enableMutation = useMfaEnable();
  const disableMutation = useMfaDisable();

  useEffect(() => {
    if (!setup) {
      setQr(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(setup.otpauthUri, { width: 220, margin: 1, errorCorrectionLevel: "M" })
      .then((url) => {
        if (!cancelled) setQr(url);
      })
      .catch(() => {
        if (!cancelled) setQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [setup]);

  function reset() {
    setPhase("idle");
    setSetup(null);
    setCode("");
    setError(null);
    setRecoveryCodes([]);
    setAcknowledged(false);
    setPassword("");
  }

  function startSetup() {
    setError(null);
    setupMutation.mutate(undefined, {
      onSuccess: (res) => {
        setSetup(res);
        setCode("");
        setPhase("scan");
      },
      onError: (err) => setError(isApiError(err) ? err.message : "Couldn't start setup. Please try again."),
    });
  }

  function submitEnable(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    enableMutation.mutate(code, {
      onSuccess: (res) => {
        setRecoveryCodes(res.recoveryCodes);
        setSetup(null);
        setPhase("codes");
      },
      onError: (err) => {
        setError(enableErrorMessage(err));
        setCode("");
      },
    });
  }

  async function finishCodes() {
    reset();
    await refreshUser();
    toast.success("Two-step verification is on");
    onEnabled?.();
  }

  function downloadCodes() {
    const text =
      "Knowvya recovery codes\n" +
      "Each code can be used once if you lose access to your authenticator app.\n\n" +
      recoveryCodes.join("\n") +
      "\n";
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "knowvya-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  function submitDisable(e: FormEvent) {
    e.preventDefault();
    if (!password || code.length < 6) {
      setError("Enter your password and the current 6-digit code.");
      return;
    }
    setError(null);
    disableMutation.mutate(
      { password, code },
      {
        onSuccess: () => {
          reset();
          toast.success("Two-step verification turned off");
        },
        onError: (err) => {
          setError(disableErrorMessage(err));
          setCode("");
        },
      },
    );
  }

  return (
    <section aria-labelledby="security-heading" className="rounded-2xl border border-border bg-surface p-5 shadow-xs sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              enabled ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-surface-muted text-text-muted"
            }`}
          >
            {enabled ? <ShieldCheck size={20} /> : <ShieldOff size={20} />}
          </span>
          <div>
            <h2 id="security-heading" className="font-display text-base font-semibold text-text">
              Two-step verification
            </h2>
            <p className="mt-0.5 text-sm text-text-muted">
              Adds a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password) to your sign-in.
            </p>
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
            enabled
              ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : mustSetup
                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "border-border bg-surface-muted text-text-muted"
          }`}
        >
          {enabled ? "On" : mustSetup ? "Required" : "Off"}
        </span>
      </div>

      {mustSetup && phase !== "codes" && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
          HR requires two-step verification on your account. Set it up now to continue.
        </p>
      )}

      {error && (
        <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-danger/20 bg-danger/10 p-3 text-sm font-medium text-danger">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Idle */}
      {phase === "idle" && (
        <div className="mt-4">
          {enabled ? (
            <Button
              variant="outline"
              onClick={() => {
                setError(null);
                setCode("");
                setPhase("disable");
              }}
            >
              Turn off 2FA
            </Button>
          ) : (
            <Button onClick={startSetup} loading={setupMutation.isPending}>
              <Lock size={16} /> Set up 2FA
            </Button>
          )}
        </div>
      )}

      {/* Scan + confirm */}
      {phase === "scan" && setup && (
        <form onSubmit={submitEnable} className="mt-5 space-y-5" noValidate>
          <ol className="space-y-5 text-sm text-text">
            <li>
              <p className="font-semibold">1. Scan this QR code with your authenticator app</p>
              <div className="mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
                <div className="flex h-[236px] w-[236px] items-center justify-center rounded-xl border border-border bg-white p-2">
                  {qr ? (
                    <img src={qr} alt="QR code for your authenticator app" width={220} height={220} />
                  ) : (
                    <span className="text-xs text-gray-500">Generating…</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-xs text-text-muted">Can't scan? Enter this key manually:</p>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-lg border border-border bg-surface-muted px-3 py-2 font-mono text-xs tracking-wider text-text">
                      {setup.secret}
                    </code>
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Copy setup key"
                      onClick={() => void copyText(setup.secret, "Setup key copied")}
                    >
                      <Copy size={16} />
                    </Button>
                  </div>
                </div>
              </div>
            </li>
            <li>
              <p className="font-semibold">2. Enter the 6-digit code it shows</p>
              <Field label="Authentication code" htmlFor="mfa-enable-code" className="mt-2 max-w-xs">
                <input
                  id="mfa-enable-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                    if (error) setError(null);
                  }}
                  placeholder="000000"
                  className={`${inputClass} text-center font-mono text-lg tracking-[0.4em]`}
                />
              </Field>
            </li>
          </ol>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="ghost" onClick={reset} disabled={enableMutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={enableMutation.isPending} disabled={code.length !== 6}>
              Turn on 2FA
            </Button>
          </div>
        </form>
      )}

      {/* Recovery codes (shown once) */}
      {phase === "codes" && (
        <div className="mt-5 space-y-4">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
            <p className="font-semibold">Save your recovery codes now</p>
            <p className="mt-0.5">
              Each code works once if you lose your phone. They won't be shown again, so store them somewhere safe.
            </p>
          </div>
          <ul className="grid grid-cols-2 gap-2" aria-label="Recovery codes">
            {recoveryCodes.map((c) => (
              <li
                key={c}
                className="rounded-lg border border-border bg-surface-muted px-3 py-2 text-center font-mono text-sm tracking-wider text-text"
              >
                {c}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void copyText(recoveryCodes.join("\n"), "Recovery codes copied")}>
              <Copy size={16} /> Copy
            </Button>
            <Button variant="outline" onClick={downloadCodes}>
              <Download size={16} /> Download .txt
            </Button>
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 text-sm text-text">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
            />
            <span>I've saved these recovery codes in a safe place.</span>
          </label>
          <Button disabled={!acknowledged} onClick={() => void finishCodes()}>
            <Check size={16} /> Done
          </Button>
        </div>
      )}

      {/* Disable */}
      {phase === "disable" && (
        <form onSubmit={submitDisable} className="mt-5 space-y-4" noValidate>
          <p className="text-sm text-text-muted">Confirm your password and a current code to turn off two-step verification.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Password" htmlFor="mfa-disable-password" required>
              <div className="relative">
                <input
                  id="mfa-disable-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  className={`${inputClass} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center text-text-muted hover:text-text"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>
            <Field label="Authentication code" htmlFor="mfa-disable-code" required>
              <input
                id="mfa-disable-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                  if (error) setError(null);
                }}
                placeholder="000000"
                className={`${inputClass} font-mono tracking-[0.3em]`}
              />
            </Field>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="ghost" onClick={reset} disabled={disableMutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={disableMutation.isPending}>
              Turn off 2FA
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
