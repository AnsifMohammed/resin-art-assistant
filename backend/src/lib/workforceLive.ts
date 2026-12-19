import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  attendanceRecords,
  businesses,
  employeeProfiles,
  loginEvents,
  userPresence,
  users,
} from "../db/schema.ts";
import {
  deriveEffectiveStatus,
  effectiveCountBucket,
  getPresenceSettings,
  localDateKey,
  resolveTimezone,
} from "./presence.ts";
import { computeCompletion } from "./profile.ts";

/**
 * "Workforce live" block of GET /analytics (executive dashboard): presence counts,
 * today's attendance, 7-day late trend, first-login average, profile completion,
 * 2FA adoption, failed logins and the top late arrivals. Everything is computed
 * from the employee-track tables, scoped by businessId and zero-safe.
 */

export interface WorkforceLive {
  presence: { online: number; idle: number; offline: number };
  attendanceToday: { present: number; late: number; absent: number; total: number; attendanceRate: number };
  lateTrend: Array<{ date: string; present: number; late: number }>;
  avgFirstLoginTime: string | null;
  profileCompletionAvg: number;
  mfaAdoption: { enabled: number; total: number; percent: number };
  failedLogins24h: number;
  topLate: Array<{ userId: string; name: string; lateCount: number }>;
}

export const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5, 6];

const DAY_MS = 24 * 60 * 60 * 1000;

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Shift a "YYYY-MM-DD" key by whole days (calendar arithmetic, no DST issues). */
export function shiftDateKey(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 (Sunday) - 6 (Saturday) of a "YYYY-MM-DD" key. */
export function weekdayOfKey(key: string): number {
  return new Date(`${key}T00:00:00Z`).getUTCDay();
}

export function formatMinutes(totalMinutes: number): string {
  const m = Math.max(0, Math.round(totalMinutes));
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** businesses.settings.attendance.workingDays (0=Sun..6=Sat), default Mon-Sat. */
export function getWorkingDays(settings: unknown): number[] {
  const root = settings && typeof settings === "object" ? (settings as Record<string, any>) : {};
  const days = root.attendance?.workingDays;
  return Array.isArray(days)
    ? days.filter((d: unknown): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
    : DEFAULT_WORKING_DAYS;
}

export async function computeWorkforceLive(opts: {
  businessId: string;
  now: Date;
  from: Date;
  to: Date;
}): Promise<WorkforceLive> {
  const { businessId, now, from, to } = opts;

  const [bizRows, activeUsers] = await Promise.all([
    db.select({ settings: businesses.settings }).from(businesses).where(eq(businesses.id, businessId)).limit(1),
    db
      .select({ id: users.id, name: users.name, mfaEnabled: users.mfaEnabled })
      .from(users)
      .where(and(eq(users.businessId, businessId), eq(users.active, true), isNull(users.deletedAt))),
  ]);

  const bizSettings = bizRows[0]?.settings;
  const tz = resolveTimezone(bizSettings);
  const workingDays = getWorkingDays(bizSettings);
  const presenceSettings = getPresenceSettings(bizSettings);
  const todayKey = localDateKey(now, tz);
  const trendStart = shiftDateKey(todayKey, -6);
  const rangeFromKey = localDateKey(from, tz);
  const rangeToKey = localDateKey(to, tz);
  const since24h = new Date(now.getTime() - DAY_MS).toISOString();

  const total = activeUsers.length;

  const lateExpr = sql<number>`count(*)::int`;
  const [presenceRows, profileRows, attendanceRows, firstLoginRows, failedRows, topLateRows] = await Promise.all([
    db
      .select({
        userId: userPresence.userId,
        lastHeartbeatAt: userPresence.lastHeartbeatAt,
        lastActivityAt: userPresence.lastActivityAt,
        manualStatus: userPresence.manualStatus,
        statusMessage: userPresence.statusMessage,
        manualStatusExpiresAt: userPresence.manualStatusExpiresAt,
      })
      .from(userPresence)
      .where(eq(userPresence.businessId, businessId)),

    db
      .select({
        userId: employeeProfiles.userId,
        phone: employeeProfiles.phone,
        dateOfBirth: employeeProfiles.dateOfBirth,
        gender: employeeProfiles.gender,
        addressLine: employeeProfiles.addressLine,
        city: employeeProfiles.city,
        state: employeeProfiles.state,
        pincode: employeeProfiles.pincode,
        emergencyContactName: employeeProfiles.emergencyContactName,
        emergencyContactPhone: employeeProfiles.emergencyContactPhone,
        emergencyContactRelation: employeeProfiles.emergencyContactRelation,
        designation: employeeProfiles.designation,
        joiningDate: employeeProfiles.joiningDate,
      })
      .from(employeeProfiles)
      .where(eq(employeeProfiles.businessId, businessId)),

    // present/late per local day for the last 7 days, active employees only
    db
      .select({ date: attendanceRecords.workDate, status: attendanceRecords.status, n: lateExpr })
      .from(attendanceRecords)
      .innerJoin(users, eq(users.id, attendanceRecords.userId))
      .where(
        and(
          eq(attendanceRecords.businessId, businessId),
          eq(users.businessId, businessId),
          eq(users.active, true), isNull(users.deletedAt),
          gte(attendanceRecords.workDate, trendStart),
          lte(attendanceRecords.workDate, todayKey),
          inArray(attendanceRecords.status, ["present", "late"]),
        ),
      )
      .groupBy(attendanceRecords.workDate, attendanceRecords.status),

    // each user's first successful login of the local day, as local minutes since midnight
    db
      .select({
        userId: loginEvents.userId,
        minutes: sql<number>`(extract(hour from ((min(${loginEvents.createdAt}) at time zone 'UTC') at time zone ${tz}::text)) * 60 + extract(minute from ((min(${loginEvents.createdAt}) at time zone 'UTC') at time zone ${tz}::text)))::int`,
      })
      .from(loginEvents)
      .where(
        and(
          eq(loginEvents.businessId, businessId),
          eq(loginEvents.success, true),
          sql`${loginEvents.userId} is not null`,
          sql`to_char((${loginEvents.createdAt} at time zone 'UTC') at time zone ${tz}::text, 'YYYY-MM-DD') = ${todayKey}`,
        ),
      )
      .groupBy(loginEvents.userId),

    db
      .select({ failed: sql<number>`count(*)::int` })
      .from(loginEvents)
      .where(
        and(
          eq(loginEvents.businessId, businessId),
          eq(loginEvents.success, false),
          sql`${loginEvents.createdAt} >= ${since24h}::timestamptz`,
        ),
      ),

    db
      .select({ userId: users.id, name: users.name, lateCount: lateExpr })
      .from(attendanceRecords)
      .innerJoin(users, eq(users.id, attendanceRecords.userId))
      .where(
        and(
          eq(attendanceRecords.businessId, businessId),
          eq(users.businessId, businessId),
          eq(attendanceRecords.status, "late"),
          gte(attendanceRecords.workDate, rangeFromKey),
          lte(attendanceRecords.workDate, rangeToKey),
        ),
      )
      .groupBy(users.id, users.name)
      .orderBy(desc(lateExpr), asc(users.name))
      .limit(3),
  ]);

  // Presence: derive effective status (respecting manual status + expiry), bucketed into online/idle/offline.
  const presenceByUser = new Map(presenceRows.map((r) => [r.userId, r]));
  const presence = { online: 0, idle: 0, offline: 0 };
  for (const u of activeUsers) {
    const resolved = deriveEffectiveStatus(now, presenceByUser.get(u.id), presenceSettings);
    presence[effectiveCountBucket(resolved.effectiveStatus)] += 1;
  }

  // Attendance
  const byDay = new Map<string, { present: number; late: number }>();
  for (const r of attendanceRows) {
    const key = String(r.date);
    const bucket = byDay.get(key) ?? { present: 0, late: 0 };
    if (r.status === "late") bucket.late += num(r.n);
    else if (r.status === "present") bucket.present += num(r.n);
    byDay.set(key, bucket);
  }
  const lateTrend = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDateKey(trendStart, i);
    const b = byDay.get(date);
    return { date, present: b?.present ?? 0, late: b?.late ?? 0 };
  });
  const todayBucket = byDay.get(todayKey) ?? { present: 0, late: 0 };
  const isWorkingDay = workingDays.includes(weekdayOfKey(todayKey));
  const attended = todayBucket.present + todayBucket.late;
  const attendanceToday = {
    present: todayBucket.present,
    late: todayBucket.late,
    absent: isWorkingDay ? Math.max(0, total - attended) : 0,
    total,
    attendanceRate: total > 0 ? Math.round((attended / total) * 100) : 0,
  };

  // First login today (mean of per-user first successful login), HH:mm local
  const minutes = firstLoginRows.map((r) => num(r.minutes));
  const avgFirstLoginTime = minutes.length
    ? formatMinutes(minutes.reduce((a, b) => a + b, 0) / minutes.length)
    : null;

  // Profile completion over active users (no profile row = 0%)
  const profileByUser = new Map(profileRows.map((p) => [p.userId, p]));
  const profileCompletionAvg = total
    ? Math.round(
        activeUsers.reduce((sum, u) => sum + computeCompletion(profileByUser.get(u.id)).completion, 0) / total,
      )
    : 0;

  const mfaEnabled = activeUsers.filter((u) => u.mfaEnabled).length;

  return {
    presence,
    attendanceToday,
    lateTrend,
    avgFirstLoginTime,
    profileCompletionAvg,
    mfaAdoption: { enabled: mfaEnabled, total, percent: total ? Math.round((mfaEnabled / total) * 100) : 0 },
    failedLogins24h: num(failedRows[0]?.failed),
    topLate: topLateRows
      .filter((r) => num(r.lateCount) > 0)
      .map((r) => ({ userId: r.userId, name: r.name, lateCount: num(r.lateCount) })),
  };
}
