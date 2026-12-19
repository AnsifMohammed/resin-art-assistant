/**
 * Login history + attendance seed for the Knowvya demo business.
 *
 * Generates ~10 days of realistic login_events for every ACTIVE user of the
 * business (morning logins between 09:00 and 10:15 local time, the odd second
 * login, a few failed attempts, mixed devices/IPs) and the matching
 * login-sourced attendance rows.
 *
 * Idempotent + deterministic: every random choice comes from a PRNG seeded by
 * userId + local date, event ids are "demo-kv-login-<userId>-<date>-<n>" and
 * attendance ids are "demo-kv-login-att-<userId>-<date>"; all inserts use
 * onConflictDoNothing, so re-runs never duplicate or overwrite anything.
 * Existing attendance rows (unique user_id + work_date) are never touched and
 * nothing is ever deleted. users.lastLoginAt is only moved forward.
 *
 * Exported for the combined seed runner:  await run(db, "knowvya-business-01")
 */
import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import type { Db } from "./index.ts";
import { attendanceRecords, businesses, loginEvents, users } from "./schema.ts";

const ID_PREFIX = "demo-kv-login-";
const ATT_ID_PREFIX = "demo-kv-login-att-";
const DAYS = 10;
const BATCH = 200;
const DEFAULT_TZ = "Asia/Kolkata";

// ─── Deterministic PRNG ──────────────────────────────────────────────────────

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const makeRng = (seed: string) => mulberry32(xmur3(seed)());
const randInt = (rng: () => number, min: number, max: number) => min + Math.floor(rng() * (max - min + 1));

// ─── Devices ─────────────────────────────────────────────────────────────────

interface Device {
  label: string;
  userAgent: string;
}

const DEVICES: Device[] = [
  {
    label: "Chrome on macOS",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  },
  {
    label: "Chrome on Windows",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  },
  {
    label: "Safari on iOS",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  },
  {
    label: "Firefox on Linux",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  },
  {
    label: "Edge on Windows",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  },
  {
    label: "Chrome on Android",
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  },
];

function makeIp(rng: () => number): string {
  const kind = rng();
  if (kind < 0.45) return `10.0.${randInt(rng, 0, 15)}.${randInt(rng, 2, 250)}`;
  if (kind < 0.9) return `192.168.${randInt(rng, 0, 5)}.${randInt(rng, 2, 250)}`;
  return `49.37.${randInt(rng, 0, 255)}.${randInt(rng, 2, 250)}`;
}

// ─── Settings + timezone helpers ─────────────────────────────────────────────

interface AttendanceCfg {
  timezone: string;
  workingDays: number[];
  shiftStartMinutes: number;
  lateGraceMinutes: number;
}

function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function readConfig(settings: unknown): AttendanceCfg {
  const root = settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const att =
    root.attendance && typeof root.attendance === "object" ? (root.attendance as Record<string, unknown>) : {};

  const timezone = validTimezone(att.timezone) ? att.timezone : DEFAULT_TZ;

  let workingDays = [1, 2, 3, 4, 5, 6];
  if (Array.isArray(att.workingDays)) {
    const days = att.workingDays.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6);
    if (days.length > 0) workingDays = days;
  }

  let shiftStartMinutes = 9 * 60 + 30;
  if (typeof att.shiftStart === "string") {
    const m = /^(\d{1,2}):(\d{2})$/.exec(att.shiftStart);
    if (m) {
      const h = Number(m[1]);
      const min = Number(m[2]);
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) shiftStartMinutes = h * 60 + min;
    }
  }

  const grace =
    typeof att.lateGraceMinutes === "number" && Number.isFinite(att.lateGraceMinutes) && att.lateGraceMinutes >= 0
      ? Math.floor(att.lateGraceMinutes)
      : 0;

  return { timezone, workingDays, shiftStartMinutes, lateGraceMinutes: grace };
}

/** Offset of `tz` from UTC (minutes, east positive) at the instant `ms`. */
function tzOffsetMinutes(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return (asUtc - Math.floor(ms / 1000) * 1000) / 60000;
}

/** UTC instant (ms) for a local calendar date + minute-of-day + seconds in `tz`. */
function localToUtcMs(y: number, m: number, d: number, minuteOfDay: number, sec: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, 0, minuteOfDay, sec);
  const off1 = tzOffsetMinutes(guess, tz);
  let t = guess - off1 * 60000;
  const off2 = tzOffsetMinutes(t, tz);
  if (off2 !== off1) t = guess - off2 * 60000;
  return t;
}

interface LocalDay {
  y: number;
  m: number;
  d: number;
  iso: string;
  weekday: number;
}

function localDayFor(y: number, m: number, d: number): LocalDay {
  const dt = new Date(Date.UTC(y, m - 1, d));
  const yy = dt.getUTCFullYear();
  const mm = dt.getUTCMonth() + 1;
  const dd = dt.getUTCDate();
  return {
    y: yy,
    m: mm,
    d: dd,
    iso: `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
    weekday: dt.getUTCDay(),
  };
}

/** Today's calendar date and local minute-of-day in `tz`. */
function localToday(nowMs: number, tz: string): LocalDay {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return localDayFor(get("year"), get("month"), get("day"));
}

// ─── Event generation ────────────────────────────────────────────────────────

interface PlannedEvent {
  atMs: number;
  success: boolean;
  failureReason: string | null;
  device: Device;
  ip: string;
  /** local minute-of-day (floor) of the event */
  minuteOfDay: number;
}

function planDay(
  userId: string,
  day: LocalDay,
  usual: { device: Device; ip: string },
  cfg: AttendanceCfg,
  nowMs: number,
): PlannedEvent[] {
  const rng = makeRng(`${userId}|${day.iso}`);
  const events: PlannedEvent[] = [];

  const pickSession = (): { device: Device; ip: string } => {
    if (rng() < 0.85) return usual;
    const device = DEVICES[randInt(rng, 0, DEVICES.length - 1)] ?? usual.device;
    return { device, ip: makeIp(rng) };
  };

  const at = (minuteOfDay: number, sec: number) =>
    localToUtcMs(day.y, day.m, day.d, minuteOfDay, sec, cfg.timezone);

  // Morning login: 09:00-10:15, ~72% on time (before 09:30), rest later.
  const minute = rng() < 0.72 ? randInt(rng, 9 * 60, 9 * 60 + 30) : randInt(rng, 9 * 60 + 31, 10 * 60 + 15);
  const sec = randInt(rng, 0, 59);
  const morning = pickSession();

  // Occasional failed attempts shortly before the success.
  if (rng() < 0.14) {
    const attempts = rng() < 0.25 ? 2 : 1;
    for (let i = 0; i < attempts; i++) {
      const back = randInt(rng, 1, 2) + i;
      const failMinute = Math.max(0, minute - back);
      events.push({
        atMs: at(failMinute, randInt(rng, 0, 59)),
        success: false,
        failureReason: rng() < 0.04 ? "rate_limited" : "invalid_credentials",
        device: morning.device,
        ip: morning.ip,
        minuteOfDay: failMinute,
      });
    }
  }

  events.push({
    atMs: at(minute, sec),
    success: true,
    failureReason: null,
    device: morning.device,
    ip: morning.ip,
    minuteOfDay: minute,
  });

  // Occasional second login later in the day (12:30-17:30).
  if (rng() < 0.25) {
    const m2 = randInt(rng, 12 * 60 + 30, 17 * 60 + 30);
    const second = pickSession();
    events.push({
      atMs: at(m2, randInt(rng, 0, 59)),
      success: true,
      failureReason: null,
      device: second.device,
      ip: second.ip,
      minuteOfDay: m2,
    });
  }

  return events.filter((e) => e.atMs < nowMs).sort((a, b) => a.atMs - b.atMs);
}

// ─── Runner ──────────────────────────────────────────────────────────────────

export async function run(db: Db, businessId: string): Promise<void> {
  const userRows = await db
    .select({ id: users.id, email: users.email, active: users.active, lastLoginAt: users.lastLoginAt })
    .from(users)
    .where(eq(users.businessId, businessId))
    .orderBy(asc(users.createdAt), asc(users.id));

  if (userRows.length === 0) {
    console.log(`[seed-employee-logins] no users for business ${businessId}, nothing to do`);
    return;
  }

  const [biz] = await db
    .select({ settings: businesses.settings })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .limit(1);
  const cfg = readConfig(biz?.settings);

  const nowMs = Date.now();
  const today = localToday(nowMs, cfg.timezone);
  const days: LocalDay[] = [];
  for (let i = DAYS - 1; i >= 0; i--) days.push(localDayFor(today.y, today.m, today.d - i));

  type EventRow = typeof loginEvents.$inferInsert;
  type AttendanceRow = typeof attendanceRecords.$inferInsert;
  const eventRows: EventRow[] = [];
  const attendanceRows: AttendanceRow[] = [];
  const latestSuccess = new Map<string, number>();
  const shiftLimit = cfg.shiftStartMinutes + cfg.lateGraceMinutes;

  for (const u of userRows) {
    if (!u.active) continue;

    // Each user has a "usual" device + IP, derived from their id only.
    const userRng = makeRng(`${u.id}|usual`);
    const usual = {
      device: DEVICES[randInt(userRng, 0, DEVICES.length - 1)] ?? DEVICES[0]!,
      ip: makeIp(userRng),
    };
    const email = u.email.toLowerCase();

    for (const day of days) {
      if (!cfg.workingDays.includes(day.weekday)) continue;
      const planned = planDay(u.id, day, usual, cfg, nowMs);

      planned.forEach((e, idx) => {
        eventRows.push({
          id: `${ID_PREFIX}${u.id}-${day.iso}-${idx + 1}`,
          businessId,
          userId: u.id,
          emailAttempted: email,
          success: e.success,
          failureReason: e.failureReason,
          mfaUsed: false,
          ip: e.ip,
          userAgent: e.device.userAgent,
          deviceLabel: e.device.label,
          createdAt: new Date(e.atMs),
        });
        if (e.success) {
          const prev = latestSuccess.get(u.id);
          if (prev === undefined || e.atMs > prev) latestSuccess.set(u.id, e.atMs);
        }
      });

      const first = planned.find((e) => e.success);
      // Keep today open for the emp demo login so the live check-in works (matches seed-knowvya-demo.ts).
      const keepTodayOpen = email === "emp@knowvya.com" && day.iso === days[days.length - 1]?.iso;
      if (first && !keepTodayOpen) {
        const late = first.minuteOfDay > shiftLimit;
        attendanceRows.push({
          id: `${ATT_ID_PREFIX}${u.id}-${day.iso}`,
          userId: u.id,
          businessId,
          workDate: day.iso,
          checkInAt: new Date(first.atMs),
          status: late ? "late" : "present",
          lateByMinutes: late ? first.minuteOfDay - cfg.shiftStartMinutes : null,
          source: "login",
        });
      }
    }
  }

  let eventsInserted = 0;
  for (let i = 0; i < eventRows.length; i += BATCH) {
    const res = await db
      .insert(loginEvents)
      .values(eventRows.slice(i, i + BATCH))
      .onConflictDoNothing()
      .returning({ id: loginEvents.id });
    eventsInserted += res.length;
  }

  let attendanceInserted = 0;
  for (let i = 0; i < attendanceRows.length; i += BATCH) {
    // No conflict target: an existing (user_id, work_date) row is never overwritten.
    const res = await db
      .insert(attendanceRecords)
      .values(attendanceRows.slice(i, i + BATCH))
      .onConflictDoNothing()
      .returning({ id: attendanceRecords.id });
    attendanceInserted += res.length;
  }

  let lastLoginUpdated = 0;
  for (const [userId, ms] of latestSuccess) {
    const instant = new Date(ms);
    const res = await db
      .update(users)
      .set({ lastLoginAt: instant })
      .where(and(eq(users.id, userId), or(isNull(users.lastLoginAt), lt(users.lastLoginAt, instant))))
      .returning({ id: users.id });
    lastLoginUpdated += res.length;
  }

  console.log(
    `[seed-employee-logins] business=${businessId} tz=${cfg.timezone} days=${days.length} ` +
      `users=${userRows.filter((u) => u.active).length}/${userRows.length} ` +
      `login_events: ${eventsInserted} new of ${eventRows.length} planned, ` +
      `attendance: ${attendanceInserted} new of ${attendanceRows.length} planned, ` +
      `lastLoginAt updated: ${lastLoginUpdated}`,
  );
}
