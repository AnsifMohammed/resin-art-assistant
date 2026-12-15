import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.ts";

/** UX only (the backend enforces roles). Employees are sent to their inbox. */
export function RequireAdmin() {
  const { user } = useAuth();
  const allowed =
    user?.role === "super_admin" ||
    user?.role === "hr_manager" ||
    user?.role === "team_lead";
  if (!allowed) return <Navigate to="/inbox" replace />;
  return <Outlet />;
}
