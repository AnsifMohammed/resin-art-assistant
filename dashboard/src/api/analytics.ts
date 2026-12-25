import type { AnalyticsParams, AnalyticsResponse, DigestSummary } from "../types/index.ts";
import { api } from "./client.ts";

/** GET /analytics?from&to&channel (admin only) */
export const getAnalytics = (params: AnalyticsParams = {}, signal?: AbortSignal) =>
  api.get<AnalyticsResponse>("/analytics", params, signal);

/** GET /analytics/digest?hours=N — live activity snapshot */
export const getDigest = (hours = 4) =>
  api.get<{ digest: DigestSummary }>(`/analytics/digest?hours=${hours}`);

/** POST /analytics/digest/send — manually trigger digest push */
export const sendDigestNow = () =>
  api.post<{ sent: true }>("/analytics/digest/send");
