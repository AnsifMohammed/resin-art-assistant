import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { getPresence, getPresenceSummary } from "../api/presence.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { PresenceCounts, PresenceUser } from "../types/workforce.ts";
import { useAuth } from "./useAuth.ts";

const EMPTY_COUNTS: PresenceCounts = { online: 0, idle: 0, offline: 0 };

/**
 * GET /presence, refetched every 30s (and on the realtime `presence:changed` event via usePresence).
 * The backend scopes the result (HR+ everyone, team lead their team, employee only self), so a user
 * without an entry in `map` simply renders no dot. Disabled for employees: nobody else's status is shown to them.
 */
export function usePresenceMap(opts: { enabled?: boolean } = {}) {
  const { role, isAuthenticated } = useAuth();
  const enabled = (opts.enabled ?? true) && isAuthenticated && role !== null && role !== "employee";
  const query = useQuery({
    queryKey: queryKeys.presence.map(),
    queryFn: ({ signal }) => getPresence(signal),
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
