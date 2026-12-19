import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { attendanceRecords, loginEvents, users } from "../db/schema.ts";
import { loadAttendanceSettings } from "../lib/attendanceFromLogin.ts";
import { AppError } from "../lib/errors.ts";
import { isRealDateKey, localDateKey, localDayRange } from "../lib/presence.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

// Login tracker API. HR+ see the whole business; everyone can see their own.
// Rows never contain passwords or codes; the raw user agent is not returned.

const DAY_MS = 24 * 60 * 60 * 1000;

/** YYYY-MM-DD (local day in the attendance timezone) or an ISO timestamp. */
const dateOrInstant = z
  .string()
  .trim()
  .refine((v) => isRealDateKey(v) || (/^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))), "Expected YYYY-MM-DD or an ISO timestamp");

const listQuerySchema = z.object({
  userId: z.string().min(1).max(128).optional(),
  from: dateOrInstant.optional(),
  to: dateOrInstant.optional(),
  success: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

type EventRow = typeof loginEvents.$inferSelect;

function toPublicEvent(e: EventRow, userName: string | null) {
  return {
    id: e.id,
    userId: e.userId ?? null,
    userName,
    emailAttempted: e.emailAttempted ?? "",
    success: e.success,
    failureReason: e.failureReason ?? null,
    mfaUsed: e.mfaUsed === true,
    ip: e.ip ?? null,
    deviceLabel: e.deviceLabel ?? null,
    createdAt: e.createdAt,
  };
}

const toMs = (v: Date | string | null | undefined): number => (v instanceof Date ? v.getTime() : v ? Date.parse(v) : NaN);

/** Failures that count as "failed logins" (an awaited 2FA step is not a failure). */
const isFailure = (e: Pick<EventRow, "success" | "failureReason">) => !e.success && e.failureReason !== "mfa_required";

async function todayWindow(businessId: string, now: Date) {
  const settings = await loadAttendanceSettings(businessId);
  const todayKey = localDateKey(now, settings.timezone);
  const { start } = localDayRange(todayKey, settings.timezone);
  return { tz: settings.timezone, todayKey, start };
}

export const loginEventRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /login-events (HR+) - paginated, filterable
  app.get("/login-events", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) throw new AppError(400, "Invalid login events query", "VALIDATION_ERROR", parsed.error.issues);
    const { userId, from, to, success, page, limit } = parsed.data;
    const businessId = request.user.businessId;

    const conditions: SQL[] = [eq(loginEvents.businessId, businessId)];
    if (userId) conditions.push(eq(loginEvents.userId, userId));
    if (success) conditions.push(eq(loginEvents.success, success === "true"));
    if (from || to) {
      const { tz } = await todayWindow(businessId, new Date());
      if (from) conditions.push(gte(loginEvents.createdAt, isRealDateKey(from) ? localDayRange(from, tz).start : new Date(from)));
      if (to) conditions.push(lt(loginEvents.createdAt, isRealDateKey(to) ? localDayRange(to, tz).end : new Date(to)));
    }
    const where = and(...conditions);

    const [rows, countRows, people] = await Promise.all([
      db
        .select()
        .from(loginEvents)
        .where(where)
        .orderBy(desc(loginEvents.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      db.select({ count: sql<number>`count(*)::int` }).from(loginEvents).where(where),
      db.select({ id: users.id, name: users.name }).from(users).where(eq(users.businessId, businessId)),
    ]);

    const names = new Map(people.map((p) => [p.id, p.name]));
    return {
      events: rows.map((e) => toPublicEvent(e, e.userId ? (names.get(e.userId) ?? null) : null)),
      total: Number(countRows[0]?.count ?? 0),
    };
  });

  // GET /login-events/summary (HR+) - one row per active user for today
  app.get("/login-events/summary", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const businessId = request.user.businessId;
    const now = new Date();
    const { todayKey, start } = await todayWindow(businessId, now);
    const since = new Date(Math.min(start.getTime(), now.getTime() - DAY_MS));

    const [people, recent, attendance] = await Promise.all([
      db
        .select({ id: users.id, name: users.name, role: users.role, lastLoginAt: users.lastLoginAt })
        .from(users)
        .where(and(eq(users.businessId, businessId), eq(users.active, true), isNull(users.deletedAt))),
      db
        .select({
          userId: loginEvents.userId,
          success: loginEvents.success,
          failureReason: loginEvents.failureReason,
          ip: loginEvents.ip,
          deviceLabel: loginEvents.deviceLabel,
          createdAt: loginEvents.createdAt,
        })
        .from(loginEvents)
        .where(and(eq(loginEvents.businessId, businessId), gte(loginEvents.createdAt, since))),
      db
        .select({ userId: attendanceRecords.userId, status: attendanceRecords.status, lateByMinutes: attendanceRecords.lateByMinutes })
        .from(attendanceRecords)
        .where(and(eq(attendanceRecords.businessId, businessId), eq(attendanceRecords.workDate, todayKey))),
    ]);

    const startMs = start.getTime();
    const dayAgoMs = now.getTime() - DAY_MS;
    const todaySuccess = recent.filter((e) => e.success && e.userId && toMs(e.createdAt) >= startMs);
    const combo = (userId: string | null, device: string | null, ip: string | null) => `${userId}|${device ?? ""}|${ip ?? ""}`;

    // Device+IP combinations each user had already used successfully before today.
    const todayUserIds = [...new Set(todaySuccess.map((e) => e.userId!))];
    const known = new Set<string>();
    if (todayUserIds.length > 0) {
      const prior = await db
        .select({ userId: loginEvents.userId, deviceLabel: loginEvents.deviceLabel, ip: loginEvents.ip })
        .from(loginEvents)
        .where(
          and(
            eq(loginEvents.businessId, businessId),
            eq(loginEvents.success, true),
            inArray(loginEvents.userId, todayUserIds),
            lt(loginEvents.createdAt, start),
          ),
        )
        .groupBy(loginEvents.userId, loginEvents.deviceLabel, loginEvents.ip);
      for (const p of prior) known.add(combo(p.userId, p.deviceLabel, p.ip));
    }

    const attendanceByUser = new Map(attendance.map((a) => [a.userId, a]));

    const rows = people.map((p) => {
      const mine = todaySuccess.filter((e) => e.userId === p.id);
      const firstMs = mine.reduce((min, e) => Math.min(min, toMs(e.createdAt)), Infinity);
      const att = attendanceByUser.get(p.id);
      const late = att?.status === "late";
      return {
        userId: p.id,
        name: p.name,
        role: p.role,
        lastLoginAt: p.lastLoginAt ?? null,
        firstLoginToday: Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : null,
        lateToday: late,
        lateByMinutes: late ? (att?.lateByMinutes ?? null) : null,
        failed24h: recent.filter((e) => e.userId === p.id && isFailure(e) && toMs(e.createdAt) >= dayAgoMs).length,
        newDeviceToday: mine.some((e) => !known.has(combo(e.userId, e.deviceLabel, e.ip))),
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { users: rows };
  });

  // GET /login-events/me - own last 20 events, first login today and today's attendance
  app.get("/login-events/me", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const { sub: userId, businessId } = request.user;
    const now = new Date();
    const { todayKey, start } = await todayWindow(businessId, now);
    const own = and(eq(loginEvents.businessId, businessId), eq(loginEvents.userId, userId));

    const [events, todayRows, [attendance], [me]] = await Promise.all([
      db.select().from(loginEvents).where(own).orderBy(desc(loginEvents.createdAt)).limit(20),
      db
        .select({ createdAt: loginEvents.createdAt })
        .from(loginEvents)
        .where(and(own, eq(loginEvents.success, true), gte(loginEvents.createdAt, start))),
      db
        .select({ status: attendanceRecords.status, lateByMinutes: attendanceRecords.lateByMinutes, source: attendanceRecords.source })
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.businessId, businessId),
            eq(attendanceRecords.userId, userId),
            eq(attendanceRecords.workDate, todayKey),
          ),
        ),
      db.select({ name: users.name }).from(users).where(eq(users.id, userId)),
    ]);

    const firstMs = todayRows.reduce((min, e) => Math.min(min, toMs(e.createdAt)), Infinity);
    return {
      events: events.map((e) => toPublicEvent(e, me?.name ?? null)),
      firstLoginToday: Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : null,
      attendanceToday: attendance
        ? { status: attendance.status, lateByMinutes: attendance.lateByMinutes ?? null, source: attendance.source ?? "manual" }
        : null,
    };
  });
};
