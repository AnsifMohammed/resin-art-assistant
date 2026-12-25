import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getAnalytics, getDigest } from "../api/analytics.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { AnalyticsParams } from "../types/index.ts";

/** Admin only: GET /analytics?from&to&channel. The query key includes every param (channel too). */
export function useAnalytics(params: AnalyticsParams = {}) {
  return useQuery({
    queryKey: queryKeys.analytics.range(params),
    queryFn: ({ signal }) => getAnalytics(params, signal),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

/** Admin only: GET /analytics/digest?hours=N — live activity snapshot, auto-refreshes every 5 min. */
export function useDigest(hours = 4) {
  return useQuery({
    queryKey: ["analytics", "digest", hours],
    queryFn: () => getDigest(hours),
    refetchInterval: 15 * 60 * 1000, // auto-refresh every 15 min
    staleTime: 10 * 60 * 1000,
  });
}
