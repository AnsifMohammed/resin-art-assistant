import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { LogOut } from "lucide-react";
import { SabaLogo } from "../components/shared/SabaLogo.tsx";
import { SecuritySection } from "../components/profile/SecuritySection.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { roleHome } from "../guards/roleHome.ts";
import { PrivacyNotice } from "./Profile.tsx";

/** Focused layout shown after login when HR requires 2FA and the user hasn't enabled it yet. */
export default function SecuritySetup() {
  const { role, logout } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    document.title = "Secure your account · Knowvya";
  }, []);

  return (
    <div className="min-h-dvh bg-bg text-text">
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-4 pt-6 pt-safe sm:px-6">
        <div className="flex items-center gap-2.5">
          <SabaLogo className="h-8 w-8 rounded-sm" />
          <span className="font-display text-lg font-bold tracking-tight">Knowvya</span>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text-muted transition hover:bg-surface-muted hover:text-text"
        >
          <LogOut size={14} /> Sign out
        </button>
      </header>
      <main className="mx-auto w-full max-w-2xl space-y-4 px-4 py-6 pb-safe sm:px-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-text">Secure your account</h1>
          <p className="mt-1 text-sm text-text-muted">Set up two-step verification to continue to your workspace.</p>
        </div>
        <SecuritySection onEnabled={() => navigate(roleHome(role), { replace: true })} />
        <PrivacyNotice />
      </main>
    </div>
  );
}
