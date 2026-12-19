import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { getPasswordStatus } from "../api/account.ts";
import { getToken } from "../api/client.ts";
import { AppFrameSkeleton } from "../components/layout/AppFrameSkeleton.tsx";
import { useAuth } from "../hooks/useAuth.ts";
import { queryKeys } from "../lib/queryKeys.ts";

/** Redirects to /login (remembering the target) unless signed in. */
export function RequireAuth() {
  const { status, user } = useAuth();
  const location = useLocation();
  const passwordStatus = useQuery({
    queryKey: queryKeys.passwordStatus,
    queryFn: ({ signal }) => getPasswordStatus(signal),
    enabled: status === "authenticated",
    staleTime: 60_000,
    retry: false,
  });

  if (status === "loading") {
    // The stored token already says who this is, so show the real sidebar and let the page load.
    if (user) return <Outlet />;
    const hasToken = Boolean(getToken());
    if (hasToken) {
      return <AppFrameSkeleton />;
    }
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  if (status === "anonymous") return <Navigate to="/login" replace state={{ from: location }} />;

  // UX-only redirects (the server enforces real access). Forced password change first, then 2FA, then profile wizard.
  const path = location.pathname;
  if (passwordStatus.data?.mustChangePassword === true && path !== "/change-password") {
    return <Navigate to="/change-password" replace />;
  }
  if (user?.mustSetupMfa === true && path !== "/security-setup" && path !== "/change-password") {
    return <Navigate to="/security-setup" replace />;
  }
  if (needsOnboarding(user) && path !== "/onboarding" && path !== "/security-setup") {
    return <Navigate to="/onboarding" replace />;
  }
  return <Outlet />;
}

/** Employees and team leads must complete their profile; HR and super admins are exempt. */
export function needsOnboarding(user: { role: string; profileCompleted?: boolean | undefined } | null): boolean {
  return (user?.role === "employee" || user?.role === "team_lead") && user.profileCompleted === false;
}
