import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.ts";

export function RequireSuperAdmin() {
  const { user } = useAuth();
  if (user?.role !== "super_admin") {
    return <Navigate to="/inbox" replace />;
  }
  return <Outlet />;
}
