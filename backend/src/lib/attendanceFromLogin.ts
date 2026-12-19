import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { attendanceRecords, businesses } from "../db/schema.ts";
import { logger } from "./logger.ts";

// ─── Attendance settings (businesses.settings.attendance) ────────────────────

export interface AttendanceSettings {
  autoAttendanceFromLogin: boolean;
  /** Late cut-off ("HH:mm", local time in `timezone`). */
  shiftStart: string;
  lateGraceMinutes: number;
  /** 0 = Sunday .. 6 = Saturday. */
  workingDays: number[];
  timezone: string;
}

export const ATTENDANCE_DEFAULTS: AttendanceSettings = {
  autoAttendanceFromLogin: true,
  shiftStart: "09:30",
  lateGraceMinutes: 0,
  workingDays: [1, 2, 3, 4, 5, 6],
  timezone: "Asia/Kolkata",
};

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected 24h time HH:mm");

export const attendanceSettingsSchema = z
  .object({
    autoAttendanceFromLogin: z.boolean(),
    shiftStart: hhmm,
    lateGraceMinutes: z.number().int().min(0).max(120),
    workingDays: z
      .array(z.number().int().min(0).max(6))
      .max(7)
      .refine((d) => new Set(d).size === d.length, "Working days must be unique"),
    timezone: z.string().refine(isValidTimezone, "Unknown IANA timezone"),
  })
  .strict();

/** Effective settings: stored values merged over defaults; invalid fields fall back individually. */
export function readAttendanceSettings(settings: unknown): AttendanceSettings {
  const root = settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const raw = root.attendance && typeof root.attendance === "object" ? (root.attendance as Record<string, unknown>) : {};
  const shape = attendanceSettingsSchema.shape;
  const pick = <K extends keyof AttendanceSettings>(key: K): AttendanceSettings[K] => {
    const parsed = shape[key].safeParse(raw[key]);
    return (parsed.success ? parsed.data : structuredClone(ATTENDANCE_DEFAULTS[key])) as AttendanceSettings[K];
  };
  return {
    autoAttendanceFromLogin: pick("autoAttendanceFromLogin"),
    shiftStart: pick("shiftStart"),
    lateGraceMinutes: pick("lateGraceMinutes"),
    workingDays: [...pick("workingDays")].sort((a, b) => a - b),
    timezone: pick("timezone"),
  };
}

export async function loadAttendanceSettings(businessId: string): Promise<AttendanceSettings> {
  const [biz] = await db
    .select({ settings: businesses.settings })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  return readAttendanceSettings(biz?.settings ?? {});
}

// ─── Local-time helpers ──────────────────────────────────────────────────────

export interface LocalParts {
  /** "YYYY-MM-DD" in the timezone. */
  date: string;
  /** 0 = Sunday .. 6 = Saturday. */
  weekday: number;
  /** Minutes since local midnight. */
  minutes: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(at: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: WEEKDAYS[get("weekday")] ?? 0,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

const toMinutes = (hm: string): number => {
  const [h, m] = hm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export interface LoginAttendanceDecision {
  workDate: string;
  isWorkingDay: boolean;
  status: "present" | "late";
  /** Minutes after shiftStart when late; null when on time. */
  lateByMinutes: number | null;
}

/**
 * Pure: classify a login at `at`. Late = strictly after shiftStart + grace
 * (minute precision). lateByMinutes is measured from shiftStart.
 */
export function decideLoginAttendance(at: Date, settings: AttendanceSettings): LoginAttendanceDecision {
  const local = localParts(at, settings.timezone);
  const start = toMinutes(settings.shiftStart);
  const late = local.minutes > start + settings.lateGraceMinutes;
  return {
    workDate: local.date,
    isWorkingDay: settings.workingDays.includes(local.weekday),
    status: late ? "late" : "present",
    lateByMinutes: late ? local.minutes - start : null,
  };
}

export type AttendanceFromLoginResult = "created" | "exists" | "disabled" | "non_working_day" | "error";

/**
 * First successful login of the local day creates today's attendance row
 * (status present/late, source 'login'). Never overwrites an existing row and
 * never throws: attendance must never fail a login.
 */
export async function recordAttendanceFromLogin(
  userId: string,
  businessId: string,
  at: Date = new Date(),
): Promise<AttendanceFromLoginResult> {
  try {
    const settings = await loadAttendanceSettings(businessId);
    if (!settings.autoAttendanceFromLogin) return "disabled";
    const decision = decideLoginAttendance(at, settings);
    if (!decision.isWorkingDay) return "non_working_day";

    const [existing] = await db
      .select({ id: attendanceRecords.id })
      .from(attendanceRecords)
      .where(and(eq(attendanceRecords.userId, userId), eq(attendanceRecords.workDate, decision.workDate)));
    if (existing) return "exists";

    // ON CONFLICT DO NOTHING on (user_id, work_date): a concurrent login or a
    // manual check-in that won the race is left untouched.
    const inserted = await db
      .insert(attendanceRecords)
      .values({
        userId,
        businessId,
        workDate: decision.workDate,
        checkInAt: at,
        status: decision.status,
        source: "login",
        lateByMinutes: decision.lateByMinutes,
      })
      .onConflictDoNothing()
      .returning({ id: attendanceRecords.id });
    return inserted.length > 0 ? "created" : "exists";
  } catch (err) {
    logger.warn({ userId, errCode: (err as { code?: unknown })?.code ?? null }, "attendance from login failed");
    return "error";
  }
}
