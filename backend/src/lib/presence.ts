/**
 * Pure presence helpers (no DB, no I/O): settings parsing, status derivation
 * and local-day arithmetic. The server derives status from timestamps only;
 * the client never reports a status (just an `active` boolean per heartbeat).
 */

export type PresenceStatus = "online" | "idle" | "offline";

export const MANUAL_STATUSES = ["available", "busy", "dnd", "brb", "away", "offline"] as const;
export type ManualStatus = (typeof MANUAL_STATUSES)[number];

export type EffectivePresenceStatus = "available" | "busy" | "dnd" | "brb" | "away" | "idle" | "offline";

/**
 * Product decision: employees can also see the effective Teams-style status (not history)
 * of members of their own team(s) via GET /presence?includeTeam=true and manual realtime updates.
 */
export const EMPLOYEE_SEES_OWN_TEAM_PRESENCE = true;

export const MAX_STATUS_MESSAGE_LENGTH = 100;
export const MAX_MANUAL_STATUS_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

export const ZERO_EFFECTIVE_BREAKDOWN: Record<EffectivePresenceStatus, number> = {
  available: 0,
  busy: 0,
  dnd: 0,
  brb: 0,
  away: 0,
  idle: 0,
  offline: 0,
};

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

export interface ManualPresenceFields {
  manualStatus?: string | null | undefined;
  statusMessage?: string | null | undefined;
  manualStatusExpiresAt?: Date | string | null | undefined;
  manualStatusSetAt?: Date | string | null | undefined;
}

export const isManualStatus = (v: unknown): v is ManualStatus =>
  typeof v === "string" && (MANUAL_STATUSES as readonly string[]).includes(v);

/**
 * Inspect manual status + expiry against `now`.
 * When `now >= manualStatusExpiresAt`, returns null fields and `expired: true`.
 */
export function activeManualPresence(
  now: Date,
  row: ManualPresenceFields | null | undefined,
): {
  manualStatus: ManualStatus | null;
  statusMessage: string | null;
  expiresAt: Date | null;
  expired: boolean;
} {
  if (!row || !isManualStatus(row.manualStatus)) {
    return { manualStatus: null, statusMessage: null, expiresAt: null, expired: false };
  }
  const expMs = toMs(row.manualStatusExpiresAt);
  if (expMs !== null && now.getTime() >= expMs) {
    return { manualStatus: null, statusMessage: null, expiresAt: null, expired: true };
  }
  return {
    manualStatus: row.manualStatus,
    statusMessage: typeof row.statusMessage === "string" && row.statusMessage.length > 0 ? row.statusMessage : null,
    expiresAt: expMs !== null ? new Date(expMs) : null,
    expired: false,
  };
}

/**
 * Resolve effective Teams-style presence shown to others:
 * - Automatic Offline (no heartbeat / logged out) ALWAYS shows Offline (and Appear offline forces Offline).
 * - Otherwise active non-expired manual status wins ("away" shows Away even when active).
 * - Without manual status, Online -> Available, Idle -> Idle, Offline -> Offline.
 */
export function deriveEffectiveStatus(
  now: Date,
  row: (PresenceTimestamps & ManualPresenceFields) | null | undefined,
  settings: PresenceSettings = DEFAULT_PRESENCE_SETTINGS,
): {
  automaticStatus: PresenceStatus;
  manualStatus: ManualStatus | null;
  statusMessage: string | null;
  expiresAt: Date | null;
  effectiveStatus: EffectivePresenceStatus;
  expired: boolean;
} {
  const automaticStatus = deriveStatus(now, row, settings);
  const active = activeManualPresence(now, row);

  let effectiveStatus: EffectivePresenceStatus;
  if (automaticStatus === "offline") {
    effectiveStatus = "offline";
  } else if (active.manualStatus !== null) {
    effectiveStatus = active.manualStatus;
  } else {
    effectiveStatus = automaticStatus === "online" ? "available" : "idle";
  }

  return {
    automaticStatus,
    manualStatus: active.manualStatus,
    statusMessage: active.statusMessage,
    expiresAt: active.expiresAt,
    effectiveStatus,
    expired: active.expired,
  };
}

/** Collapse an effective status into the legacy 3-bucket {online, idle, offline} summary counters. */
export function effectiveCountBucket(effectiveStatus: EffectivePresenceStatus): PresenceStatus {
  if (effectiveStatus === "available" || effectiveStatus === "busy" || effectiveStatus === "dnd") return "online";
  if (effectiveStatus === "idle" || effectiveStatus === "brb" || effectiveStatus === "away") return "idle";
  return "offline";
}

/** Local midnight at the end of `now`'s calendar day in `tz`. */
export function endOfLocalDay(now: Date, tz: string): Date {
  return localDayRange(localDateKey(now, tz), tz).end;
}

/** End of Sunday (start of next Monday 00:00) in `tz`. */
export function endOfLocalWeek(now: Date, tz: string): Date {
  const key = localDateKey(now, tz);
  const dow = new Date(`${key}T00:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
  const daysToSunday = dow === 0 ? 0 : 7 - dow;
  const sundayKey = new Date(Date.parse(`${key}T00:00:00Z`) + daysToSunday * 24 * 3_600_000).toISOString().slice(0, 10);
  return localDayRange(sundayKey, tz).end;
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
