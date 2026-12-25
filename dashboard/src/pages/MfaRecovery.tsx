import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { confirmEmergencyReset } from "../api/auth.ts";
import { isApiError } from "../api/client.ts";
import { ResinSpinner } from "../components/shared/Loaders.tsx";
import { SabaLogo } from "../components/shared/SabaLogo.tsx";

export default function MfaRecovery() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token");

  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string>("Something went wrong. Please try again.");

  useEffect(() => {
    if (!token) {
      setStatus("error");
      setErrorMessage("Invalid or missing reset link. Please request a new one from the sign-in page.");
      return;
    }
    confirmEmergencyReset(token)
      .then(() => {
        setStatus("success");
      })
      .catch((err) => {
        setStatus("error");
        setErrorMessage(
          isApiError(err)
            ? err.message
            : "This reset link is invalid or has expired. Please request a new one.",
        );
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center bg-bg px-4 py-12">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="flex justify-center mb-8">
          <SabaLogo className="h-9 w-auto" />
        </div>

        <div className="rounded-2xl bg-surface border border-border shadow-xl p-8 flex flex-col items-center gap-5 text-center">
          {status === "loading" && (
            <>
              <ResinSpinner size="lg" />
              <p className="text-sm text-text-muted">Verifying your reset link...</p>
            </>
          )}

          {status === "success" && (
            <>
              <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 text-xl">
                ✓
              </div>
              <div className="space-y-1">
                <h1 className="font-display font-bold text-lg text-text">
                  2FA Disabled
                </h1>
                <p className="text-sm text-text-muted leading-relaxed">
                  Two-factor authentication has been disabled. You can now sign in normally.
                </p>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:brightness-105 transition"
              >
                Go to sign in →
              </Link>
            </>
          )}

          {status === "error" && (
            <>
              <div className="w-12 h-12 rounded-full bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-600 dark:text-rose-400 text-xl">
                ✕
              </div>
              <div className="space-y-1">
                <h1 className="font-display font-bold text-lg text-text">
                  Reset Failed
                </h1>
                <p className="text-sm text-text-muted leading-relaxed">
                  {errorMessage}
                </p>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-surface-muted border border-border text-text text-sm font-medium hover:bg-surface transition"
              >
                Go to sign in →
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
