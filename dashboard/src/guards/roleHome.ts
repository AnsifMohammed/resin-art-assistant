import type { Role } from "../types/index.ts";
import { canAccessRoute } from "./permissions.ts";

/** Landing page per role. */
export const roleHome = (role: Role | null | undefined): string => {
  if (role === "super_admin") return "/super-admin";
  if (role === "hr_manager") return "/analytics";
  return "/inbox";
};

/** Whether a role may land on a path (used to honour "from" after login). */
export function canVisit(role: Role, pathname: string): boolean {
  return canAccessRoute(role, pathname);
}
