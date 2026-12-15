import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.ts";

export function RequireHR() {
  const { user } = useAuth();
  if (user?.role !== "super_admin" && user?.role !== "hr_manager") {
    return <Navigate to="/inbox" replace />;
  }
  return <Outlet />;
}
