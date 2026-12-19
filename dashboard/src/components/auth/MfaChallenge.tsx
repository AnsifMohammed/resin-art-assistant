import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ArrowLeft, KeyRound, ShieldCheck } from "lucide-react";
import { isApiError } from "../../api/client.ts";
import { useAuth } from "../../context/AuthContext.tsx";
import type { AuthUser } from "../../types/index.ts";
import { ResinSpinner } from "../shared/Loaders.tsx";

export function mfaErrorMessage(err: unknown, recovery: boolean): { message: string; locked: boolean } {
  if (isApiError(err)) {
    if (err.status === 429 || err.code === "MFA_LOCKED") {
      return {
        message: "Too many incorrect attempts. Go back and sign in again to get a new code prompt.",
        locked: true,
      };
    }
    if (err.status === 401 || err.status === 400) {
      return {
        message: recovery
          ? "That recovery code is not valid, or it has already been used."
          : "That code is incorrect or has expired. Check your authenticator app and try again.",
        locked: false,
      };
    }
    if (err.isNetworkError) return { message: "Can't reach the server", locked: false };
    return { message: err.message || "Something went wrong. Please try again.", locked: false };
  }
  return { message: "Something went wrong. Please try again.", locked: false };
}

interface MfaChallengeProps {
  challengeToken: string;
  onBack: () => void;
  onVerified: (user: AuthUser) => void;
}

/** Second login step: 6-digit authenticator code (auto-submits) or a one-time recovery code. */
export function MfaChallenge({ challengeToken, onBack, onVerified }: MfaChallengeProps) {
  const { verifyMfa } = useAuth();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [recovery]);

  async function submit(value: string) {
    if (loading || locked) return;
    const trimmed = value.trim();
    if (!trimmed) {
      setError(recovery ? "Enter a recovery code." : "Enter the 6-digit code.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const user = await verifyMfa(
        recovery ? { challengeToken, recoveryCode: trimmed } : { challengeToken, code: trimmed },
      );
      onVerified(user);
    } catch (err) {
      const { message, locked: isLocked } = mfaErrorMessage(err, recovery);
      setError(message);
      setLocked(isLocked);
      setLoading(false);
      setCode("");
      inputRef.current?.focus();
    }
  }

  function onChange(raw: string) {
    if (recovery) {
      setCode(raw);
      return;
    }
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (error) setError(null);
    if (digits.length === 6) void submit(digits);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submit(code);
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
          {recovery ? <KeyRound size={20} /> : <ShieldCheck size={20} />}
        </span>
        <div>
          <h1 className="font-['Outfit',sans-serif] text-[24px] sm:text-[26px] font-semibold tracking-tight leading-tight text-stone-900 dark:text-[#F1F5F9]">
            Two-step verification
          </h1>
          <p className="mt-1 text-[14px] leading-normal text-stone-500 dark:text-[#94A3B8]">
            {recovery
              ? "Enter one of your saved recovery codes. Each code works once."
              : "Enter the 6-digit code from your authenticator app."}
          </p>
        </div>
      </div>

      <div>
        <label
          htmlFor="mfa-code"
          className="mb-1.5 block text-[13px] font-medium text-stone-700 dark:text-[#F1F5F9]"
        >
          {recovery ? "Recovery code" : "Authentication code"}
        </label>
        <input
          ref={inputRef}
          id="mfa-code"
          name="one-time-code"
          type="text"
          inputMode={recovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={recovery ? 32 : 6}
          pattern={recovery ? undefined : "[0-9]*"}
          value={code}
          disabled={loading || locked}
          onChange={(e) => onChange(e.target.value)}
          placeholder={recovery ? "xxxx-xxxx" : "000000"}
          aria-describedby={error ? "mfa-error" : undefined}
          aria-invalid={error ? true : undefined}
          className={`h-[52px] w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-stone-900 transition placeholder:text-stone-300 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:opacity-60 dark:border-[rgba(255,255,255,0.08)] dark:bg-[#1A2335] dark:text-[#F1F5F9] dark:placeholder:text-stone-600 ${
            recovery ? "text-[16px]" : "text-center font-mono text-[24px] tracking-[0.5em]"
          }`}
        />
      </div>

      {error && (
        <div
          id="mfa-error"
          role="alert"
          className="flex items-start gap-2 rounded-[8px] border border-rose-500/20 bg-rose-500/10 p-2.5 text-[13px] font-medium text-rose-700 dark:text-rose-400"
        >
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {(recovery || code.length > 0) && !locked && (
        <button
          type="submit"
          disabled={loading}
          className="flex h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-sky-500 font-['Outfit',sans-serif] text-[15px] font-semibold text-white shadow-sm transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-70 sm:h-[48px]"
        >
          {loading ? (
            <>
              <ResinSpinner size="sm" tone="current" />
              <span>Verifying...</span>
            </>
          ) : (
            <span>Verify</span>
          )}
        </button>
      )}
      {!recovery && loading && (
        <p className="flex items-center justify-center gap-2 text-[13px] text-stone-500 dark:text-[#94A3B8]" aria-live="polite">
          <ResinSpinner size="sm" tone="current" /> Verifying...
        </p>
      )}

      <div className="flex flex-col items-center gap-2 text-[13px]">
        {!locked && (
          <button
            type="button"
            onClick={() => {
              setRecovery((v) => !v);
              setCode("");
              setError(null);
            }}
            className="cursor-pointer font-medium text-sky-600 hover:underline dark:text-sky-400"
          >
            {recovery ? "Use authenticator code instead" : "Use a recovery code"}
          </button>
        )}
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1 text-stone-500 hover:text-stone-800 dark:text-[#94A3B8] dark:hover:text-stone-100"
        >
          <ArrowLeft size={14} /> Back to sign in
        </button>
      </div>
    </form>
  );
}
