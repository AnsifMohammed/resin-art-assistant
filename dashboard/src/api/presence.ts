import type {
  MyPresenceStatusResponse,
  PresenceResponse,
  PresenceSummaryResponse,
  UpdateMyStatusRequest,
} from "../types/workforce.ts";
import { API_BASE_URL, api, getToken } from "./client.ts";

/** POST /presence/heartbeat. `active` is the only thing the client reports. */
export const sendHeartbeat = (active: boolean) =>
  api.post<{ status: string }>("/presence/heartbeat", { active });

/** GET /presence/me - own manual & automatic presence + effective status. */
export const getMyStatus = (signal?: AbortSignal) =>
  api.get<MyPresenceStatusResponse>("/presence/me", undefined, signal);

/** PUT /presence/me/status - set or reset own Teams-style status and message. */
export const updateMyStatus = (body: UpdateMyStatusRequest) =>
  api.put<MyPresenceStatusResponse>("/presence/me/status", body);

/** GET /presence (scoped server-side). */
export const getPresence = (signal?: AbortSignal, opts?: { includeTeam?: boolean }) =>
  api.get<PresenceResponse>(
    "/presence",
    opts?.includeTeam ? { includeTeam: "true" } : undefined,
    signal,
  );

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
