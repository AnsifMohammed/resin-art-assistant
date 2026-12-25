import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate, type Location } from "react-router-dom";
import QRCode from "qrcode";
import {
  Eye,
  EyeOff,
  AlertCircle,
  Sun,
  Moon,
  Shield,
  User,
  KeyRound,
  Copy,
  Check,
  Download,
  ArrowLeft,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import * as authApi from "../api/auth.ts";
import { isApiError } from "../api/client.ts";
import { useAuth } from "../context/AuthContext.tsx";
import { useTheme } from "../context/ThemeContext.tsx";
import { canVisit, roleHome } from "../guards/roleHome.ts";
import type { AuthUser, Role } from "../types/index.ts";
import { ResinSpinner } from "../components/shared/Loaders.tsx";
import { SabaLogo } from "../components/shared/SabaLogo.tsx";

type LoginStep = "credentials" | "verify" | "setup" | "recovery_codes";

interface PendingSession {
  token: string;
  user: AuthUser;
}

interface DemoAccount {
  role: Role;
  label: string;
  email: string;
  password: string;
}

const SHOW_DEMO_LOGINS = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_LOGINS === "true";

/**
 * Seeded demo accounts (backend seed). Offered in development builds or when VITE_ENABLE_DEMO_LOGINS is true.
 */
const DEMO_ACCOUNTS: DemoAccount[] = SHOW_DEMO_LOGINS
  ? [
    { role: "admin", label: "Demo admin", email: "asha@asharesins.com", password: "changeme123" },
    { role: "staff", label: "Demo staff", email: "priya@asharesins.com", password: "staffpass123" },
  ]
  : [];

function loginErrorMessage(err: unknown): string {
  if (!isApiError(err)) return "Something went wrong. Please try again.";
  if (err.status === 401) return "Invalid email or password";
  if (err.status === 403) return "Account deactivated";
  if (err.status === 429) return "Too many attempts — try again in a few minutes";
  // Network failure, or the dev proxy answering for an unreachable backend (no JSON error body).
  if (
    err.isNetworkError ||
    (err.status >= 502 && err.status <= 504) ||
    (err.status >= 500 && err.code.startsWith("HTTP_"))
  ) {
    return "Can't reach the server";
  }
  if (err.status === 400) return "Enter a valid email and password";
  return err.message || "Something went wrong. Please try again.";
}

function mfaErrorMessage(err: unknown): string {
  if (!isApiError(err)) return "Verification failed. Please try again.";
  if (err.code === "CHALLENGE_EXPIRED" || err.code === "INVALID_CHALLENGE") {
    return "Verification session expired. Please sign in again.";
  }
  if (err.status === 429) return "Too many attempts — try again in a few minutes";
  return err.message || "Invalid verification code";
}

function destinationFor(role: Role, from: Location | undefined): string {
  if (from && canVisit(role, from.pathname)) return `${from.pathname}${from.search}${from.hash}`;
  return roleHome(role);
}

export default function Login() {
  const { status, user, login, completeSession } = useAuth();
  const { toggleTheme, resolvedTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: Location } | null)?.from;

  const [step, setStep] = useState<LoginStep>("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shake, setShake] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);

  // MFA flow state
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [challengeEmail, setChallengeEmail] = useState<string>("");
  const [code, setCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);

  // Enrollment state
  const [setupLoading, setSetupLoading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Recovery codes state
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [pendingSession, setPendingSession] = useState<PendingSession | null>(null);

  // Emergency reset state
  const [showEmergencyReset, setShowEmergencyReset] = useState(false);
  const [emergencyEmail, setEmergencyEmail] = useState("");
  const [emergencyResetLoading, setEmergencyResetLoading] = useState(false);
  const [emergencyResetSent, setEmergencyResetSent] = useState(false);

  useEffect(() => {
    document.title =
      step === "credentials"
        ? "Sign in · Saba Art Assistant"
        : step === "setup"
          ? "Set up 2FA · Saba Art Assistant"
          : step === "recovery_codes"
            ? "Save backup codes · Saba Art Assistant"
            : "Verify identity · Saba Art Assistant";
  }, [step]);

  if (status === "authenticated" && user && step === "credentials") {
    return <Navigate to={destinationFor(user.role, from)} replace />;
  }

  function triggerShake(msg: string) {
    setError(msg);
    setShake(true);
    setTimeout(() => setShake(false), 300);
  }

  function resetToCredentials() {
    setStep("credentials");
    setChallengeToken(null);
    setChallengeEmail("");
    setCode("");
    setUseRecoveryCode(false);
    setQrDataUrl(null);
    setManualSecret(null);
    setRecoveryCodes([]);
    setPendingSession(null);
    setError(null);
    setLoading(false);
    setSetupLoading(false);
    setShowEmergencyReset(false);
    setEmergencyEmail("");
    setEmergencyResetSent(false);
  }

  async function handleEmergencyReset() {
    if (!emergencyEmail) return;
    setEmergencyResetLoading(true);
    try {
      await authApi.requestEmergencyReset(emergencyEmail);
      setEmergencyResetSent(true);
    } catch {
      // Always show success to prevent enumeration
      setEmergencyResetSent(true);
    } finally {
      setEmergencyResetLoading(false);
    }
  }

  async function beginMfaSetup(token: string) {
    setSetupLoading(true);
    setError(null);
    try {
      const setup = await authApi.startMfaSetup(token);
      setManualSecret(setup.secret);
      const dataUrl = await QRCode.toDataURL(setup.otpauthUri, {
        width: 220,
        margin: 1,
        color: { dark: "#111827", light: "#FFFFFF" },
      });
      setQrDataUrl(dataUrl);
    } catch (err) {
      triggerShake(mfaErrorMessage(err));
    } finally {
      setSetupLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    if (!email.trim() || !password) {
      triggerShake("Enter your email and password to sign in.");
      return;
    }

    setError(null);
    setLoading(true);
    try {
      // Role comes only from the backend response (and the JWT it signs).
      const result = await login(email, password);
      setLoading(false);
      if (result.mfaRequired) {
        setChallengeToken(result.challengeToken);
        setChallengeEmail(result.user.email || email.trim().toLowerCase());
        setCode("");
        setUseRecoveryCode(false);
        if (result.mfaSetupRequired) {
          setStep("setup");
          void beginMfaSetup(result.challengeToken);
        } else {
          setStep("verify");
        }
        return;
      }
      toast.success(
        `Signed in as ${result.user.name} (${result.user.role === "admin" ? "Admin" : "Staff"})`
      );
      navigate(destinationFor(result.user.role, from), { replace: true });
    } catch (err) {
      setLoading(false);
      triggerShake(loginErrorMessage(err));
    }
  }

  async function handleVerifySubmit(e: FormEvent) {
    e.preventDefault();
    if (loading || !challengeToken) return;
    const cleaned = code.trim();
    if (cleaned.length < 6) {
      triggerShake(
        useRecoveryCode
          ? "Enter a backup recovery code (e.g. ABCD-EFGH)."
          : "Enter the 6-digit code from your authenticator app."
      );
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await authApi.verifyMfa(challengeToken, cleaned);
      await completeSession(res.token, res.user);
      if (res.usedRecoveryCode) {
        toast.warning(
          `Signed in with a backup code (${res.remainingRecoveryCodes} remaining)`
        );
      } else {
        toast.success(
          `Signed in as ${res.user.name} (${res.user.role === "admin" ? "Admin" : "Staff"})`
        );
      }
      navigate(destinationFor(res.user.role, from), { replace: true });
    } catch (err) {
      setLoading(false);
      triggerShake(mfaErrorMessage(err));
      if (isApiError(err) && (err.code === "CHALLENGE_EXPIRED" || err.code === "INVALID_CHALLENGE")) {
        setChallengeToken(null);
      }
    }
  }

  async function handleConfirmSetup(e: FormEvent) {
    e.preventDefault();
    if (loading || !challengeToken) return;
    const digits = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(digits)) {
      triggerShake("Enter the 6-digit code shown in your authenticator app.");
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const res = await authApi.confirmMfaSetup(challengeToken, digits);
      setLoading(false);
      setRecoveryCodes(res.recoveryCodes);
      setPendingSession({ token: res.token, user: res.user });
      setStep("recovery_codes");
      toast.success("Two-step verification enabled");
    } catch (err) {
      setLoading(false);
      triggerShake(mfaErrorMessage(err));
    }
  }

  async function handleCopySecret() {
    if (!manualSecret) return;
    try {
      await navigator.clipboard.writeText(manualSecret);
      setCopiedSecret(true);
      toast.success("Setup key copied");
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      toast.error("Couldn't copy key");
    }
  }

  async function handleCopyRecoveryCodes() {
    if (recoveryCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setCopiedCodes(true);
      toast.success("Backup codes copied");
      setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      toast.error("Couldn't copy codes");
    }
  }

  function handleDownloadRecoveryCodes() {
    if (recoveryCodes.length === 0) return;
    const content = [
      "Saba Art Assistant — Two-Step Verification Backup Codes",
      `Account: ${challengeEmail}`,
      `Generated: ${new Date().toISOString()}`,
      "",
      "Each code can only be used once if you lose access to your authenticator app.",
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

  async function handleFinishEnrollment() {
    if (!pendingSession || loading) return;
    setLoading(true);
    await completeSession(pendingSession.token, pendingSession.user);
    toast.success(
      `Signed in as ${pendingSession.user.name} (${pendingSession.user.role === "admin" ? "Admin" : "Staff"})`
    );
    navigate(destinationFor(pendingSession.user.role, from), { replace: true });
  }

  function prefill(account: DemoAccount) {
    setEmail(account.email);
    setPassword(account.password);
    setError(null);
  }

  return (
    <div className="min-h-dvh flex flex-col lg:flex-row w-full bg-white dark:bg-[#111827] text-stone-900 dark:text-[#F1F5F9] transition-colors duration-200">
      {/* ─── LEFT HALF (Art Panel) ─────────────────────────────────────────
          Desktop (≥1024px): 50% - 55% wide, full screen height
          Mobile & Tablet (<1024px): Hidden completely as requested
      ──────────────────────────────────────────────────────────────────── */}
      <section
        className="hidden lg:block relative lg:w-[50%] xl:w-[55%] min-h-dvh shrink-0 overflow-hidden bg-stone-900 select-none"
        aria-label="Saba Art showcase"
      >
        <img
          src="/login-backdrop.jpg"
          alt="Amber, gold and teal resin pour"
          onLoad={() => setImageLoaded(true)}
          className={`w-full h-full object-cover transition-opacity duration-300 motion-reduce:transition-none ${
            imageLoaded ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Dark gradient overlay over bottom half */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "linear-gradient(to bottom, transparent 0%, transparent 40%, rgba(12, 10, 9, 0.75) 100%)",
          }}
        />

        {/* Bottom-left text block */}
        <div className="absolute bottom-0 left-0 p-8 lg:p-12 xl:p-14 text-white pointer-events-none">
          {/* Small caps label */}
          <p className="text-[12px] md:text-[13px] font-semibold tracking-[0.08em] uppercase text-white/95">
            HANDMADE RESIN ART · COIMBATORE
          </p>

          {/* Headline */}
          <h2 className="mt-2.5 text-[28px] xl:text-[34px] font-semibold leading-[1.2] max-w-[480px] lg:max-w-[520px] text-white font-['Outfit',sans-serif]">
            Every piece poured by hand. Every customer answered on time.
          </h2>
        </div>
      </section>

      {/* ─── RIGHT HALF (Form Panel) ────────────────────────────────────────
          Desktop (≥1024px): Right half (50% or 45% wide)
          Mobile & Tablet (<1024px): Takes full screen, cleanly centered
      ──────────────────────────────────────────────────────────────────── */}
      <section
        className="relative flex-1 w-full min-h-dvh flex flex-col items-center justify-center px-4 sm:px-6 md:px-10 lg:px-12 xl:px-16 py-8 sm:py-10 lg:py-12 bg-white dark:bg-[#111827] overflow-y-auto overscroll-contain pb-safe pt-safe"
        aria-label="Sign in form"
      >
        {/* Floating Theme Toggle in top-right corner */}
        <div className="absolute top-4 right-4 sm:top-5 sm:right-5 lg:top-6 lg:right-6 z-20">
          <button
            type="button"
            onClick={toggleTheme}
            className="p-2.5 min-w-[42px] min-h-[42px] sm:min-w-[40px] sm:min-h-[40px] flex items-center justify-center rounded-xl border border-stone-200 dark:border-[rgba(255,255,255,0.08)] bg-stone-50 dark:bg-[#1A2335] hover:bg-stone-100 dark:hover:bg-[#222e44] text-stone-600 dark:text-[#94A3B8] transition cursor-pointer"
            title={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
            aria-label="Toggle theme"
          >
            {resolvedTheme === "dark" ? (
              <Sun size={18} className="text-amber-400 shrink-0" />
            ) : (
              <Moon size={18} className="text-stone-700 shrink-0" />
            )}
          </button>
        </div>

        {/* Content Centered Container */}
        <div className="w-full max-w-[380px] sm:max-w-[400px] mx-auto my-auto flex flex-col gap-5 sm:gap-6 lg:gap-7">
          {/* 1. Logo Row */}
          <div
            className="flex items-center gap-2.5 animate-rise-fade"
            style={{ animationDelay: "0ms" }}
          >
            <SabaLogo className="w-8 h-8 rounded-sm" />
            <span className="font-['Outfit',sans-serif] text-[20px] sm:text-[22px] font-bold tracking-tight text-stone-900 dark:text-[#F1F5F9]">
              Saba Art
            </span>
          </div>

          {step === "credentials" && (
            <>
              {/* 2. Header Title & Subtitle */}
              <div className="animate-rise-fade" style={{ animationDelay: "40ms" }}>
                <h1 className="font-['Outfit',sans-serif] text-[26px] sm:text-[30px] md:text-[32px] font-semibold text-stone-900 dark:text-[#F1F5F9] tracking-tight leading-tight">
                  Welcome back
                </h1>
                <p className="text-[14px] sm:text-[15px] text-stone-500 dark:text-[#94A3B8] mt-1 sm:mt-1.5 leading-normal">
                  Sign in to answer customers and manage your shop.
                </p>
              </div>

              {/* 3. Form */}
              <form
                onSubmit={handleSubmit}
                className="flex flex-col gap-4 sm:gap-5 animate-rise-fade"
                style={{ animationDelay: "80ms" }}
                noValidate
              >
                {/* Email Field */}
                <div>
                  <label
                    htmlFor="email"
                    className="block text-[13px] font-medium text-stone-700 dark:text-[#F1F5F9] mb-1.5"
                  >
                    Email address
                  </label>
                  <input
                    id="email"
                    type="email"
                    name="email"
                    autoComplete="username"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@asharesins.com"
                    className="w-full h-[48px] px-3.5 rounded-[10px] text-[16px] md:text-[14px] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-[#F59E0B] transition"
                  />
                </div>

                {/* Password Field */}
                <div>
                  <label
                    htmlFor="password"
                    className="block text-[13px] font-medium text-stone-700 dark:text-[#F1F5F9] mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      name="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full h-[48px] pl-3.5 pr-12 rounded-[10px] text-[16px] md:text-[14px] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-[#F59E0B] transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="w-11 h-11 flex items-center justify-center absolute right-0.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer transition"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {/* Inline Error Notice */}
                {error && (
                  <div
                    role="alert"
                    className={`flex items-center gap-2 p-2.5 rounded-[8px] bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-[13px] font-medium ${
                      shake ? "animate-shake" : ""
                    }`}
                  >
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {/* "Sign in" Button */}
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-[50px] sm:h-[48px] rounded-[10px] bg-[#F59E0B] hover:bg-[#E58E00] active:scale-[0.99] text-[#111827] font-semibold font-['Outfit',sans-serif] text-[16px] sm:text-[15px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed mt-0.5 sm:mt-1"
                >
                  {loading ? (
                    <>
                      <ResinSpinner size="sm" tone="current" />
                      <span>Signing in...</span>
                    </>
                  ) : (
                    <span>Sign in</span>
                  )}
                </button>
              </form>

              {/* 4. Under Form Helper Note */}
              <div className="animate-rise-fade" style={{ animationDelay: "120ms" }}>
                <p className="text-[12px] sm:text-[13px] text-stone-500 dark:text-[#94A3B8] text-center leading-relaxed">
                  Owner and helpers use the same sign-in. Two-step verification is required for all accounts.
                </p>
              </div>

              {/* 5. Demo Chips (dev or when VITE_ENABLE_DEMO_LOGINS is enabled) */}
              {SHOW_DEMO_LOGINS && DEMO_ACCOUNTS.length > 0 && (
                <div
                  className="pt-3 sm:pt-4 border-t border-stone-200 dark:border-[rgba(255,255,255,0.08)] animate-rise-fade"
                  style={{ animationDelay: "160ms" }}
                >
                  <p className="text-[10px] sm:text-[11px] font-semibold text-center text-stone-400 dark:text-stone-500 uppercase tracking-wider mb-2">
                    Demo quick fill
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                    {DEMO_ACCOUNTS.map((account) => (
                      <button
                        key={account.role}
                        type="button"
                        onClick={() => prefill(account)}
                        title={`Fill in ${account.email}`}
                        className={`inline-flex items-center gap-1.5 py-1.5 px-3.5 sm:px-3 min-h-[38px] sm:min-h-[34px] rounded-full text-[13px] sm:text-[12px] font-medium border transition active:scale-[0.98] cursor-pointer ${
                          account.role === "admin"
                            ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/25 hover:bg-emerald-500/15"
                            : "bg-purple-500/10 text-purple-800 dark:text-purple-300 border-purple-500/25 hover:bg-purple-500/15"
                        }`}
                      >
                        {account.role === "admin" ? (
                          <Shield size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <User size={13} className="text-purple-600 dark:text-purple-400 shrink-0" />
                        )}
                        <span>{account.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {step === "verify" && (
            <div className="flex flex-col gap-5 animate-rise-fade">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/25 text-[11px] font-semibold uppercase tracking-wider mb-3">
                  <KeyRound size={12} />
                  <span>Two-Step Verification</span>
                </div>
                <h1 className="font-['Outfit',sans-serif] text-[24px] sm:text-[28px] font-semibold text-stone-900 dark:text-[#F1F5F9] tracking-tight leading-tight">
                  Enter verification code
                </h1>
                <p className="text-[13px] sm:text-[14px] text-stone-500 dark:text-[#94A3B8] mt-1.5 leading-normal">
                  {useRecoveryCode
                    ? `Enter one of your single-use backup codes for ${challengeEmail}.`
                    : `Open your authenticator app and enter the 6-digit code for ${challengeEmail}.`}
                </p>
              </div>

              <form onSubmit={handleVerifySubmit} className="flex flex-col gap-4" noValidate>
                <div>
                  <label
                    htmlFor="mfa-code"
                    className="block text-[13px] font-medium text-stone-700 dark:text-[#F1F5F9] mb-1.5"
                  >
                    {useRecoveryCode ? "Backup recovery code" : "6-digit authenticator code"}
                  </label>
                  <input
                    id="mfa-code"
                    type="text"
                    autoFocus
                    autoComplete="one-time-code"
                    inputMode={useRecoveryCode ? "text" : "numeric"}
                    maxLength={useRecoveryCode ? 12 : 6}
                    value={code}
                    onChange={(e) =>
                      setCode(
                        useRecoveryCode
                          ? e.target.value.toUpperCase()
                          : e.target.value.replace(/\D/g, "").slice(0, 6)
                      )
                    }
                    placeholder={useRecoveryCode ? "XXXX-XXXX" : "000000"}
                    className="w-full h-[52px] px-4 rounded-[10px] text-center font-mono text-[20px] tracking-[0.22em] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-[#F59E0B] transition"
                  />
                </div>

                {error && (
                  <div
                    role="alert"
                    className={`flex items-center gap-2 p-2.5 rounded-[8px] bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-[13px] font-medium ${
                      shake ? "animate-shake" : ""
                    }`}
                  >
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || !challengeToken}
                  className="w-full h-[48px] rounded-[10px] bg-[#F59E0B] hover:bg-[#E58E00] text-[#111827] font-semibold font-['Outfit',sans-serif] text-[15px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {loading ? (
                    <>
                      <ResinSpinner size="sm" tone="current" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <span>Verify &amp; sign in</span>
                  )}
                </button>
              </form>

              <div className="flex flex-col gap-2.5 pt-2 border-t border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-center">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecoveryCode(!useRecoveryCode);
                    setCode("");
                    setError(null);
                  }}
                  className="text-[13px] font-medium text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  {useRecoveryCode ? "Use authenticator app code instead" : "Lost your phone? Use a backup code"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowEmergencyReset(true)}
                  className="text-[12px] text-stone-400 dark:text-[#64748B] hover:text-stone-600 dark:hover:text-[#94A3B8] hover:underline cursor-pointer"
                >
                  Used all backup codes? Request emergency reset
                </button>
                {showEmergencyReset && (
                  <div className="mt-2 p-3 rounded-[10px] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] flex flex-col gap-3">
                    <p className="text-[12px] text-stone-600 dark:text-[#94A3B8]">
                      Enter your account email and we'll send a one-time reset link. The link expires in 15 minutes.
                    </p>
                    <input
                      type="email"
                      value={emergencyEmail}
                      onChange={(e) => setEmergencyEmail(e.target.value)}
                      placeholder="your@email.com"
                      className="w-full h-[40px] px-3 rounded-[8px] text-[13px] bg-white dark:bg-[#111827] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-[#F59E0B] transition"
                    />
                    {emergencyResetSent ? (
                      <p className="text-[12px] text-emerald-600 dark:text-emerald-400 font-medium">
                        If that email matches an account with 2FA enabled, we've sent a reset link. Check your inbox.
                      </p>
                    ) : (
                      <button
                        type="button"
                        disabled={!emergencyEmail || emergencyResetLoading}
                        onClick={() => void handleEmergencyReset()}
                        className="h-[36px] rounded-[8px] bg-stone-800 dark:bg-[#1E293B] text-white text-[13px] font-medium transition disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                      >
                        {emergencyResetLoading ? "Sending..." : "Send reset link"}
                      </button>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  onClick={resetToCredentials}
                  className="inline-flex items-center justify-center gap-1.5 text-[12px] text-stone-500 dark:text-[#94A3B8] hover:text-stone-800 dark:hover:text-white cursor-pointer"
                >
                  <ArrowLeft size={13} />
                  <span>Back to sign in</span>
                </button>
              </div>
            </div>
          )}

          {step === "setup" && (
            <div className="flex flex-col gap-4 animate-rise-fade">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-[11px] font-semibold uppercase tracking-wider mb-3">
                  <ShieldCheck size={12} />
                  <span>Required Setup</span>
                </div>
                <h1 className="font-['Outfit',sans-serif] text-[24px] sm:text-[26px] font-semibold text-stone-900 dark:text-[#F1F5F9] tracking-tight leading-tight">
                  Set up two-step verification
                </h1>
                <p className="text-[13px] text-stone-500 dark:text-[#94A3B8] mt-1 leading-normal">
                  Scan this QR code with Google Authenticator, Authy, or Microsoft Authenticator, then enter the 6-digit code below.
                </p>
              </div>

              <div className="rounded-xl border border-stone-200 dark:border-[rgba(255,255,255,0.08)] bg-stone-50 dark:bg-[#1A2335] p-4 flex flex-col items-center gap-3">
                {setupLoading ? (
                  <div className="w-[180px] h-[180px] flex items-center justify-center">
                    <ResinSpinner size="md" />
                  </div>
                ) : qrDataUrl ? (
                  <div className="bg-white p-2.5 rounded-xl border border-stone-200 shadow-xs">
                    <img src={qrDataUrl} alt="Authenticator app QR code" className="w-[180px] h-[180px] block" />
                  </div>
                ) : (
                  <p className="text-xs text-rose-500 py-8">Couldn&apos;t load QR code. Please try again.</p>
                )}

                {manualSecret && (
                  <div className="w-full space-y-1">
                    <p className="text-[11px] font-medium text-stone-500 dark:text-[#94A3B8] text-center">
                      Can&apos;t scan? Enter this key manually:
                    </p>
                    <div className="flex items-center gap-1.5 bg-white dark:bg-[#111827] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] rounded-lg px-2.5 py-1.5">
                      <code className="flex-1 text-[11px] font-mono text-stone-800 dark:text-stone-200 truncate text-center select-all">
                        {manualSecret}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopySecret()}
                        className="p-1 rounded text-stone-500 hover:text-stone-900 dark:hover:text-white cursor-pointer shrink-0"
                        aria-label="Copy setup key"
                        title="Copy setup key"
                      >
                        {copiedSecret ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <form onSubmit={handleConfirmSetup} className="flex flex-col gap-3.5" noValidate>
                <div>
                  <label
                    htmlFor="setup-code"
                    className="block text-[13px] font-medium text-stone-700 dark:text-[#F1F5F9] mb-1.5"
                  >
                    Enter 6-digit code to confirm
                  </label>
                  <input
                    id="setup-code"
                    type="text"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="000000"
                    className="w-full h-[50px] px-4 rounded-[10px] text-center font-mono text-[20px] tracking-[0.25em] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-[#F59E0B] transition"
                  />
                </div>

                {error && (
                  <div
                    role="alert"
                    className={`flex items-center gap-2 p-2.5 rounded-[8px] bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20 text-[13px] font-medium ${
                      shake ? "animate-shake" : ""
                    }`}
                  >
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || setupLoading || !manualSecret}
                  className="w-full h-[48px] rounded-[10px] bg-[#F59E0B] hover:bg-[#E58E00] text-[#111827] font-semibold font-['Outfit',sans-serif] text-[15px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {loading ? (
                    <>
                      <ResinSpinner size="sm" tone="current" />
                      <span>Enabling 2FA...</span>
                    </>
                  ) : (
                    <span>Verify &amp; enable 2FA</span>
                  )}
                </button>
              </form>

              <button
                type="button"
                onClick={resetToCredentials}
                className="inline-flex items-center justify-center gap-1.5 text-[12px] text-stone-500 dark:text-[#94A3B8] hover:text-stone-800 dark:hover:text-white cursor-pointer pt-1"
              >
                <ArrowLeft size={13} />
                <span>Back to sign in</span>
              </button>
            </div>
          )}

          {step === "recovery_codes" && (
            <div className="flex flex-col gap-4 animate-rise-fade">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/25 text-[11px] font-semibold uppercase tracking-wider mb-3">
                  <ShieldCheck size={12} />
                  <span>Save Backup Codes</span>
                </div>
                <h1 className="font-['Outfit',sans-serif] text-[24px] sm:text-[26px] font-semibold text-stone-900 dark:text-[#F1F5F9] tracking-tight leading-tight">
                  Keep these codes safe
                </h1>
                <p className="text-[13px] text-stone-500 dark:text-[#94A3B8] mt-1 leading-normal">
                  Each backup code can be used once to sign in if you lose access to your authenticator app. You won&apos;t see them again.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 p-3.5 rounded-xl border border-stone-200 dark:border-[rgba(255,255,255,0.08)] bg-stone-50 dark:bg-[#1A2335]">
                {recoveryCodes.map((rc) => (
                  <div
                    key={rc}
                    className="py-1.5 px-2 rounded-lg bg-white dark:bg-[#111827] border border-stone-200 dark:border-[rgba(255,255,255,0.06)] text-center font-mono text-[13px] font-semibold tracking-wider text-stone-800 dark:text-stone-100 select-all"
                  >
                    {rc}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyRecoveryCodes()}
                  className="h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-200 dark:border-[rgba(255,255,255,0.1)] bg-white dark:bg-[#1A2335] text-stone-700 dark:text-stone-200 text-[13px] font-medium hover:bg-stone-50 dark:hover:bg-[#222e44] transition cursor-pointer"
                >
                  {copiedCodes ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                  <span>{copiedCodes ? "Copied" : "Copy all"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadRecoveryCodes}
                  className="h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-200 dark:border-[rgba(255,255,255,0.1)] bg-white dark:bg-[#1A2335] text-stone-700 dark:text-stone-200 text-[13px] font-medium hover:bg-stone-50 dark:hover:bg-[#222e44] transition cursor-pointer"
                >
                  <Download size={14} />
                  <span>Download .txt</span>
                </button>
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => void handleFinishEnrollment()}
                className="w-full h-[48px] rounded-[10px] bg-[#F59E0B] hover:bg-[#E58E00] text-[#111827] font-semibold font-['Outfit',sans-serif] text-[15px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-70"
              >
                {loading ? (
                  <>
                    <ResinSpinner size="sm" tone="current" />
                    <span>Opening dashboard...</span>
                  </>
                ) : (
                  <span>I&apos;ve saved these codes — Continue</span>
                )}
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
