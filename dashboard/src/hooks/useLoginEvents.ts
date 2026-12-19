import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getLoginSummary, getMyLoginEvents, listLoginEvents } from "../api/loginEvents.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { LoginEventsParams } from "../types/workforce.ts";

/** HR+: GET /login-events (filterable, paginated). */
export function useLoginEvents(params: LoginEventsParams, enabled = true) {
  return useQuery({
    queryKey: queryKeys.loginEvents.list(params),
    queryFn: ({ signal }) => listLoginEvents(params, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** HR+: GET /login-events/summary. */
export function useLoginSummary(enabled = true) {
  return useQuery({
    queryKey: queryKeys.loginEvents.summary(),
    queryFn: ({ signal }) => getLoginSummary(signal),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });
}

/** Any user: own recent logins + today's first login and attendance. */
export function useMyLoginEvents(enabled = true) {
  return useQuery({
    queryKey: queryKeys.loginEvents.me(),
    queryFn: ({ signal }) => getMyLoginEvents(signal),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
