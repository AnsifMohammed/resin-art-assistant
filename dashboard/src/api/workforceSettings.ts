import type { AttendanceSettings, PresenceSettings } from "../types/workforce.ts";
import { api } from "./client.ts";

/** Accepts either the flat settings object or one wrapped under `key` (contract says "effective settings"). */
function unwrap<T>(res: unknown, key: string): T {
  const wrapped = (res as Record<string, unknown> | null)?.[key];
  return (wrapped && typeof wrapped === "object" ? wrapped : res) as T;
}

/** GET /settings/attendance (HR+). */
export const getAttendanceSettings = (signal?: AbortSignal) =>
  api.get<unknown>("/settings/attendance", undefined, signal).then((r) => unwrap<AttendanceSettings>(r, "attendance"));
/** PUT /settings/attendance (HR+). Returns the effective settings. */
export const putAttendanceSettings = (body: AttendanceSettings) =>
  api.put<unknown>("/settings/attendance", body).then((r) => unwrap<AttendanceSettings>(r, "attendance"));

/** GET /settings/presence (HR+). */
export const getPresenceSettings = (signal?: AbortSignal) =>
  api.get<unknown>("/settings/presence", undefined, signal).then((r) => unwrap<PresenceSettings>(r, "presence"));
/** PUT /settings/presence (HR+). Returns the effective settings. */
export const putPresenceSettings = (body: PresenceSettings) =>
  api.put<unknown>("/settings/presence", body).then((r) => unwrap<PresenceSettings>(r, "presence"));
