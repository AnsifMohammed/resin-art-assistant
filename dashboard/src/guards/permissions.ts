import type { Role } from "../types/index.ts";

/**
 * Single source of truth for route-level permissions in the Knowvya dashboard.
 * Used by Sidebar, MobileBottomNav, CommandPalette, and route guards (roleHome.ts / App.tsx).
 * Mirrored in backend route middleware so frontend nav and backend guards never drift.
 */
export const ROLE_ROUTE_PATTERNS: Record<Role, RegExp[]> = {
  super_admin: [/.*/],
  hr_manager: [
    /^\/analytics(\/|$)/,
    /^\/inbox(\/|$)/,
    /^\/escalations(\/|$)/,
    /^\/conversations\/[^/]+$/,
    /^\/customers(\/|$)/,
    /^\/tasks(\/|$)/,
    /^\/hr(\/|$)/,
    /^\/broadcast(\/|$)/,
    /^\/templates(\/|$)/,
    /^\/ig-comments(\/|$)/,
    /^\/knowledge-base(\/|$)/,
    /^\/users(\/|$)/,
    /^\/login-activity(\/|$)/,
    /^\/teams(\/|$)/,
    /^\/profile(\/|$)/,
    /^\/change-password(\/|$)/,
  ],
  team_lead: [
    /^\/inbox(\/|$)/,
    /^\/escalations(\/|$)/,
    /^\/conversations\/[^/]+$/,
    /^\/customers(\/|$)/,
    /^\/tasks(\/|$)/,
    /^\/hr(\/|$)/,
    /^\/broadcast(\/|$)/,
    /^\/profile(\/|$)/,
    /^\/change-password(\/|$)/,
  ],
  employee: [
    /^\/inbox(\/|$)/,
    /^\/escalations(\/|$)/,
    /^\/conversations\/[^/]+$/,
    /^\/tasks(\/|$)/,
    /^\/hr(\/|$)/,
    /^\/profile(\/|$)/,
    /^\/change-password(\/|$)/,
  ],
};

export function canAccessRoute(role: Role | null | undefined, path: string): boolean {
  if (!role) return false;
  if (path === "/login") return false;
  const patterns = ROLE_ROUTE_PATTERNS[role] ?? [];
  return patterns.some((re) => re.test(path));
}
