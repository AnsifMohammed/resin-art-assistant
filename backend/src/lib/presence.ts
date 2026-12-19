/**
 * Pure presence helpers (no DB, no I/O): settings parsing, status derivation
 * and local-day arithmetic. The server derives status from timestamps only;
 * the client never reports a status (just an `active` boolean per heartbeat).
 */

export type PresenceStatus = "online" | "idle" | "offline";

export interface PresenceSettings {
  enabled: boolean;
  /** Minutes without activity (while the heartbeat is alive) before a user counts as idle. */
  idleMinutes: number;
}

export const DEFAULT_PRESENCE_SETTINGS: PresenceSettings = { enabled: true, idleMinutes: 5 };

/** A heartbeat older than this means the user is offline (dashboard beats every 60s). */
export const HEARTBEAT_TTL_MS = 2 * 60 * 1000;

export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export interface PresenceTimestamps {
  lastHeartbeatAt: Date | string | null | undefined;
  lastActivityAt: Date | string | null | undefined;
}

const toMs = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

/** Read businesses.settings.presence, falling back to defaults for missing/invalid values. */
export function getPresenceSettings(settings: unknown): PresenceSettings {
  const root = settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const raw = root.presence && typeof root.presence === "object" ? (root.presence as Record<string, unknown>) : {};
  const idle = typeof raw.idleMinutes === "number" ? raw.idleMinutes : Number.NaN;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_PRESENCE_SETTINGS.enabled,
    idleMinutes: Number.isInteger(idle) && idle >= 1 && idle <= 60 ? idle : DEFAULT_PRESENCE_SETTINGS.idleMinutes,
  };
}

/**
 * online  = heartbeat younger than 2 min AND last activity within idleMinutes (inclusive)
 * idle    = heartbeat alive but no activity for more than idleMinutes (or never)
 * offline = no row, heartbeat 2 min old or older, or presence disabled for the business
 */
export function deriveStatus(
  now: Date,
  row: PresenceTimestamps | null | undefined,
  settings: PresenceSettings = DEFAULT_PRESENCE_SETTINGS,
): PresenceStatus {
  if (!settings.enabled || !row) return "offline";
  const hb = toMs(row.lastHeartbeatAt);
  if (hb === null || now.getTime() - hb >= HEARTBEAT_TTL_MS) return "offline";
  const act = toMs(row.lastActivityAt);
  if (act === null) return "idle";
  return now.getTime() - act <= settings.idleMinutes * 60_000 ? "online" : "idle";
}

/** When the user crossed into idle: last activity + idleMinutes (null if never active). */
export function idleStartMs(row: PresenceTimestamps, settings: PresenceSettings): number | null {
  const act = toMs(row.lastActivityAt);
  return act === null ? null : act + settings.idleMinutes * 60_000;
}

/** Heartbeat expiry instant: when a silent user is considered to have gone offline. */
export function offlineStartMs(row: PresenceTimestamps): number | null {
  const hb = toMs(row.lastHeartbeatAt);
  return hb === null ? null : hb + HEARTBEAT_TTL_MS;
}

export const isValidTimezone = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export function resolveTimezone(settings: unknown): string {
  const root = settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const att = root.attendance && typeof root.attendance === "object" ? (root.attendance as Record<string, unknown>) : {};
  return isValidTimezone(att.timezone) ? att.timezone : DEFAULT_TIMEZONE;
}

/** "YYYY-MM-DD" of an instant in the given timezone. */
export function localDateKey(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Offset (local minus UTC) of `tz` at the given instant, in ms. */
function tzOffsetMs(instantMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** UTC instant of local midnight at the start of "YYYY-MM-DD" in `tz`. */
function localMidnightUtc(dateKey: string, tz: string): number {
  const guess = Date.parse(`${dateKey}T00:00:00Z`);
  let instant = guess - tzOffsetMs(guess, tz);
  instant = guess - tzOffsetMs(instant, tz); // re-check across a DST boundary
  return instant;
}

/** [start, end) of the local calendar day "YYYY-MM-DD" in `tz`, as UTC instants. */
export function localDayRange(dateKey: string, tz: string): { start: Date; end: Date } {
  const next = new Date(Date.parse(`${dateKey}T00:00:00Z`) + 24 * 3_600_000).toISOString().slice(0, 10);
  return { start: new Date(localMidnightUtc(dateKey, tz)), end: new Date(localMidnightUtc(next, tz)) };
}

export const isRealDateKey = (key: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(key) && new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) === key;

export interface SessionLike {
  status: string;
  startedAt: Date | string;
  endedAt: Date | string | null;
}

/**
 * Minutes of online/idle inside [dayStart, dayEnd), clipping sessions to the day.
 * `openCap` bounds sessions that are still open (typically `now`, or the end of
 * a stale heartbeat) so an unswept session cannot run forever.
 */
export function clipSessionMinutes(
  sessions: SessionLike[],
  dayStart: Date,
  dayEnd: Date,
  openCap: Date,
): { activeMinutes: number; idleMinutes: number } {
  let active = 0;
  let idle = 0;
  for (const s of sessions) {
    const startMs = toMs(s.startedAt);
    if (startMs === null) continue;
    const endRaw = s.endedAt === null ? openCap.getTime() : (toMs(s.endedAt) ?? openCap.getTime());
    const from = Math.max(startMs, dayStart.getTime());
    const to = Math.min(endRaw, dayEnd.getTime());
    if (to <= from) continue;
    if (s.status === "online") active += to - from;
    else if (s.status === "idle") idle += to - from;
  }
  return { activeMinutes: Math.round(active / 60_000), idleMinutes: Math.round(idle / 60_000) };
}
