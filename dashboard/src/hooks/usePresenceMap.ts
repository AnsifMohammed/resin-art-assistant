import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { getPresence, getPresenceSummary } from "../api/presence.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { PresenceBreakdown, PresenceCounts, PresenceUser } from "../types/workforce.ts";
import { useAuth } from "./useAuth.ts";

const EMPTY_COUNTS: PresenceCounts = { online: 0, idle: 0, offline: 0 };
const EMPTY_BREAKDOWN: PresenceBreakdown = {
  available: 0,
  busy: 0,
  dnd: 0,
  brb: 0,
  away: 0,
  idle: 0,
  offline: 0,
};

/**
 * GET /presence, refetched every 30s (and on the realtime `presence:changed` event via usePresence).
 * HR+ see everyone, team leads see their team, employees pass `includeTeam=true` to see their own team's
 * effective Teams-style statuses (never other teams or HR data).
 */
export function usePresenceMap(opts: { enabled?: boolean } = {}) {
  const { role, isAuthenticated } = useAuth();
  const enabled = (opts.enabled ?? true) && isAuthenticated && role !== null;
  const includeTeam = role === "employee";
  const query = useQuery({
    queryKey: [...queryKeys.presence.map(), includeTeam ? "team" : "role"] as const,
    queryFn: ({ signal }) => getPresence(signal, includeTeam ? { includeTeam: true } : undefined),
    enabled,
    refetchInterval: 30_000,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
  const users = query.data?.users;
  const map = useMemo(() => {
    const m = new Map<string, PresenceUser>();
    for (const u of users ?? []) m.set(u.userId, u);
    return m;
  }, [users]);
  return {
    map,
    users: users ?? [],
    counts: query.data?.counts ?? EMPTY_COUNTS,
    breakdown: query.data?.breakdown ?? EMPTY_BREAKDOWN,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** GET /presence/summary?date= (HR+): active/idle minutes per user. */
export function usePresenceSummary(date: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.presence.summary(date),
    queryFn: ({ signal }) => getPresenceSummary(date, signal),
    enabled,
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });
}
