import type { PresenceResponse, PresenceSummaryResponse } from "../types/workforce.ts";
import { API_BASE_URL, api, getToken } from "./client.ts";

/** POST /presence/heartbeat. `active` is the only thing the client reports. */
export const sendHeartbeat = (active: boolean) =>
  api.post<{ status: string }>("/presence/heartbeat", { active });

/** GET /presence (scoped server-side). */
export const getPresence = (signal?: AbortSignal) => api.get<PresenceResponse>("/presence", undefined, signal);

/** GET /presence/summary?date=YYYY-MM-DD (HR+). */
export const getPresenceSummary = (date: string, signal?: AbortSignal) =>
  api.get<PresenceSummaryResponse>("/presence/summary", { date }, signal);

/**
 * POST /presence/offline. Uses fetch keepalive so it survives page unload; sendBeacon cannot set
 * the Authorization header. Pass the token explicitly when the session was already cleared (logout).
 */
export function sendOffline(token: string | null = getToken()): void {
  if (!token) return;
  try {
    void fetch(`${API_BASE_URL}/presence/offline`, {
      method: "POST",
      keepalive: true,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => undefined);
  } catch {
    /* best effort */
  }
}
