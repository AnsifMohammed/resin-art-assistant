import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate, type Location } from "react-router-dom";
import { Eye, EyeOff, AlertCircle, Sun, Moon, Shield, User } from "lucide-react";
import { toast } from "sonner";
import { isApiError } from "../api/client.ts";
import { useAuth } from "../context/AuthContext.tsx";
import { useTheme } from "../context/ThemeContext.tsx";
import { canVisit, roleHome } from "../guards/roleHome.ts";
import type { AuthUser, Role } from "../types/index.ts";
import { ResinSpinner } from "../components/shared/Loaders.tsx";
import { SabaLogo } from "../components/shared/SabaLogo.tsx";
import { MfaChallenge } from "../components/auth/MfaChallenge.tsx";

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
    { role: "super_admin", label: "Super Admin", email: "admin@knowvya.com", password: "admin123" },
    { role: "hr_manager", label: "HR Manager", email: "hr@knowvya.com", password: "hr123456" },
    { role: "team_lead", label: "Team Lead", email: "lead@knowvya.com", password: "lead1234" },
    { role: "employee", label: "Employee", email: "emp@knowvya.com", password: "emp12345" },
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

function destinationFor(user: Pick<AuthUser, "role" | "mustSetupMfa">, from: Location | undefined): string {
  // UX only: the server enforces real access. 2FA enrolment comes first when HR requires it.
  if (user.mustSetupMfa) return "/security-setup";
  if (from && canVisit(user.role, from.pathname)) return `${from.pathname}${from.search}${from.hash}`;
  return roleHome(user.role);
}

export default function Login() {
  const { status, user, login } = useAuth();
  const { toggleTheme, resolvedTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: Location } | null)?.from;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shake, setShake] = useState(false);
  /** Set when the password step answered { mfaRequired: true }: show the 6-digit code step. */
  const [challengeToken, setChallengeToken] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Sign in · Knowvya";
  }, []);

  if (status === "authenticated" && user) {
    return <Navigate to={destinationFor(user, from)} replace />;
  }

  function triggerShake(msg: string) {
    setError(msg);
    setShake(true);
    setTimeout(() => setShake(false), 300);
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
      const outcome = await login(email, password);
      if (outcome.kind === "mfa") {
        setChallengeToken(outcome.challengeToken);
        setPassword("");
        setLoading(false);
        return;
      }
      finishSignIn(outcome.user);
    } catch (err) {
      setLoading(false);
      triggerShake(loginErrorMessage(err));
    }
  }

  function finishSignIn(signedIn: AuthUser) {
    toast.success(`Signed in as ${signedIn.name} (${signedIn.role.replace("_", " ")})`);
    navigate(destinationFor(signedIn, from), { replace: true });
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
        className="hidden lg:flex flex-col justify-between relative lg:w-[50%] xl:w-[55%] min-h-dvh shrink-0 overflow-hidden bg-gradient-to-br from-slate-950 via-sky-950 to-teal-950 select-none p-10 xl:p-14"
        aria-label="Knowvya Recruitment CRM"
      >
        <div
          className="absolute inset-0 pointer-events-none opacity-40"
          style={{
            background:
              "radial-gradient(circle at 20% 20%, rgba(14, 165, 233, 0.35), transparent 55%), radial-gradient(circle at 80% 80%, rgba(15, 118, 110, 0.35), transparent 55%)",
          }}
        />
        <div className="relative z-10 flex items-center gap-3">
          <SabaLogo className="w-9 h-9 rounded-md" />
          <span className="font-['Outfit',sans-serif] font-bold text-lg text-white tracking-tight">
            Knowvya
          </span>
        </div>

        {/* Bottom-left text block */}
        <div className="relative z-10 text-white pointer-events-none">
          <p className="text-[12px] md:text-[13px] font-semibold tracking-[0.08em] uppercase text-sky-300">
            AI-POWERED RECRUITMENT · COIMBATORE
          </p>
          <h2 className="mt-2.5 text-[28px] xl:text-[34px] font-semibold leading-[1.2] max-w-[480px] lg:max-w-[520px] text-white font-['Outfit',sans-serif]">
            Every candidate screened. Every lead followed up.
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
              Knowvya
            </span>
          </div>

          {challengeToken ? (
            <MfaChallenge
              challengeToken={challengeToken}
              onBack={() => {
                setChallengeToken(null);
                setError(null);
              }}
              onVerified={finishSignIn}
            />
          ) : (
          <>
          {/* 2. Header Title & Subtitle */}
          <div className="animate-rise-fade" style={{ animationDelay: "40ms" }}>
            <h1 className="font-['Outfit',sans-serif] text-[26px] sm:text-[30px] md:text-[32px] font-semibold text-stone-900 dark:text-[#F1F5F9] tracking-tight leading-tight">
              Welcome back
            </h1>
            <p className="text-[14px] sm:text-[15px] text-stone-500 dark:text-[#94A3B8] mt-1 sm:mt-1.5 leading-normal">
              Sign in to manage candidates, leads and your team.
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
                placeholder="name@knowvya.com"
                className="w-full h-[48px] px-3.5 rounded-[10px] text-[16px] md:text-[14px] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40 focus:border-sky-500 transition"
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
                  className="w-full h-[48px] pl-3.5 pr-12 rounded-[10px] text-[16px] md:text-[14px] bg-stone-50 dark:bg-[#1A2335] border border-stone-200 dark:border-[rgba(255,255,255,0.08)] text-stone-900 dark:text-[#F1F5F9] placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-sky-500/40 focus:border-sky-500 transition"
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
              className="w-full h-[50px] sm:h-[48px] rounded-[10px] bg-sky-500 hover:bg-sky-600 active:scale-[0.99] text-white font-semibold font-['Outfit',sans-serif] text-[16px] sm:text-[15px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed mt-0.5 sm:mt-1"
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
              Contact your administrator to reset it.
            </p>
          </div>
          </>
          )}

          {/* 5. Demo Chips (dev or when VITE_ENABLE_DEMO_LOGINS is enabled) */}
          {!challengeToken && SHOW_DEMO_LOGINS && DEMO_ACCOUNTS.length > 0 && (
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
                      account.role !== "employee"
                        ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/25 hover:bg-emerald-500/15"
                        : "bg-purple-500/10 text-purple-800 dark:text-purple-300 border-purple-500/25 hover:bg-purple-500/15"
                    }`}
                  >
                    {account.role !== "employee" ? (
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
        </div>
      </section>
    </div>
  );
}
