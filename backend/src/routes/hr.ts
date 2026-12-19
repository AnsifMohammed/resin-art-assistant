import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { attendanceRecords, businesses, employeeLoginHistory, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

/** Current date in Asia/Kolkata ("YYYY-MM-DD"). */
function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Minutes since midnight in Asia/Kolkata for a Date. */
function istMinutesOfDay(d: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hh * 60 + mm;
}

const attendanceQuerySchema = z.object({
  userId: z.string().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(["present", "late", "half_day", "absent"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const loginHistoryQuerySchema = z.object({
  userId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const hrRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /hr/status - Today's check-in/out status for the signed-in user
  app.get(
    "/hr/status",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const workDate = istToday();
      const [record] = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.userId, request.user.sub),
            eq(attendanceRecords.businessId, request.user.businessId),
            eq(attendanceRecords.workDate, workDate),
          ),
        );

      return {
        workDate,
        checkedIn: Boolean(record?.checkInAt),
        checkedOut: Boolean(record?.checkOutAt),
        record: record
          ? { ...record, source: record.source ?? "manual", lateByMinutes: record.lateByMinutes ?? null }
          : null,
      };
    },
  );

  // POST /hr/check-in - Record check-in for today
  app.post(
    "/hr/check-in",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const workDate = istToday();
      const businessId = request.user.businessId;
      const userId = request.user.sub;

      const [existing] = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.userId, userId),
            eq(attendanceRecords.businessId, businessId),
            eq(attendanceRecords.workDate, workDate),
          ),
        );

      if (existing?.checkInAt) {
        throw new AppError(409, "Already checked in today", "ALREADY_CHECKED_IN");
      }

      const [biz] = await db.select().from(businesses).where(eq(businesses.id, businessId));
      const settings = (biz?.settings ?? {}) as Record<string, unknown>;
      const shiftStart = typeof settings.shiftStartTime === "string" ? settings.shiftStartTime : "09:30";
      const lateThreshold = Number(settings.lateThresholdMinutes ?? 15) || 15;
      const [sh, sm] = shiftStart.split(":").map(Number);
      const cutoffMinutes = (sh || 9) * 60 + (sm || 30) + lateThreshold;

      const now = new Date();
      const status = istMinutesOfDay(now) > cutoffMinutes ? "late" : "present";

      const body = (request.body ?? {}) as { notes?: string };

      const [record] = existing
        ? await db
            .update(attendanceRecords)
            .set({ checkInAt: now, status, notes: body.notes ?? existing.notes })
            .where(eq(attendanceRecords.id, existing.id))
            .returning()
        : await db
            .insert(attendanceRecords)
            .values({
              userId,
              businessId,
              workDate,
              checkInAt: now,
              status,
              notes: body.notes ?? null,
            })
            .returning();

      return { record };
    },
  );

  // POST /hr/check-out - Close today's attendance record & compute totalHours
  app.post(
    "/hr/check-out",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const workDate = istToday();
      const businessId = request.user.businessId;
      const userId = request.user.sub;

      const [existing] = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.userId, userId),
            eq(attendanceRecords.businessId, businessId),
            eq(attendanceRecords.workDate, workDate),
          ),
        );

      if (!existing || !existing.checkInAt) {
        throw new AppError(400, "No active check-in found for today", "NOT_CHECKED_IN");
      }
      if (existing.checkOutAt) {
        throw new AppError(409, "Already checked out today", "ALREADY_CHECKED_OUT");
      }

      const now = new Date();
      const diffMs = Math.max(0, now.getTime() - new Date(existing.checkInAt).getTime());
      const breakMs = (existing.breakMinutes ?? 0) * 60 * 1000;
      const totalHours = Number((Math.max(0, diffMs - breakMs) / (1000 * 60 * 60)).toFixed(2));
      const tooShort = diffMs < 60 * 1000;

      const [biz] = await db.select().from(businesses).where(eq(businesses.id, businessId));
      const settings = (biz?.settings ?? {}) as Record<string, unknown>;
      const halfDayHours = Number(settings.halfDayThresholdHours ?? 4) || 4;
      const nextStatus = tooShort ? "absent" : totalHours < halfDayHours ? "half_day" : existing.status;

      const [record] = await db
        .update(attendanceRecords)
        .set({
          checkOutAt: now,
          totalHours: totalHours.toFixed(2),
          status: nextStatus,
          ...(tooShort
            ? { notes: existing.notes ? `${existing.notes} | Invalid / too short (<1 min)` : "Invalid / too short (<1 min)" }
            : {}),
        })
        .where(eq(attendanceRecords.id, existing.id))
        .returning();

      return { record };
    },
  );

  // GET /hr/attendance - HR/Super Admin sees all; others see own only
  app.get(
    "/hr/attendance",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = attendanceQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid attendance query", "VALIDATION_ERROR");
      }

      const { userId, from, to, status, page, limit } = parsed.data;
      const offset = (page - 1) * limit;
      const isHR = request.user.role === "super_admin" || request.user.role === "hr_manager";
      const conditions = [eq(attendanceRecords.businessId, request.user.businessId)];

      if (!isHR) {
        conditions.push(eq(attendanceRecords.userId, request.user.sub));
      } else if (userId) {
        conditions.push(eq(attendanceRecords.userId, userId));
      }

      if (from) conditions.push(gte(attendanceRecords.workDate, from));
      if (to) conditions.push(lte(attendanceRecords.workDate, to));
      if (status) conditions.push(eq(attendanceRecords.status, status));

      const [rows, countRows] = await Promise.all([
        db
          .select({
            record: attendanceRecords,
            userName: users.name,
            userEmail: users.email,
            userRole: users.role,
          })
          .from(attendanceRecords)
          .leftJoin(users, eq(attendanceRecords.userId, users.id))
          .where(and(...conditions))
          .orderBy(desc(attendanceRecords.workDate), desc(attendanceRecords.checkInAt))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(attendanceRecords)
          .where(and(...conditions)),
      ]);

      return {
        records: rows.map((r) => ({
          ...r.record,
          totalHours: r.record.totalHours ? Number(r.record.totalHours) : null,
          source: r.record.source ?? "manual",
          lateByMinutes: r.record.lateByMinutes ?? null,
          userName: r.userName ?? "Team Member",
          userEmail: r.userEmail ?? "",
          userRole: r.userRole ?? "employee",
        })),
        pagination: {
          page,
          limit,
          total: Number(countRows[0]?.count ?? 0),
        },
      };
    },
  );

  // GET /hr/login-history - Paginated login/logout sessions (HR/Super Admin only)
  app.get(
    "/hr/login-history",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const parsed = loginHistoryQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid query", "VALIDATION_ERROR");
      }

      const { userId, page, limit } = parsed.data;
      const offset = (page - 1) * limit;
      const conditions = [eq(employeeLoginHistory.businessId, request.user.businessId)];
      if (userId) conditions.push(eq(employeeLoginHistory.userId, userId));

      const [rows, countRows] = await Promise.all([
        db
          .select({
            session: employeeLoginHistory,
            userName: users.name,
            userEmail: users.email,
            userRole: users.role,
          })
          .from(employeeLoginHistory)
          .leftJoin(users, eq(employeeLoginHistory.userId, users.id))
          .where(and(...conditions))
          .orderBy(desc(employeeLoginHistory.loginAt))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(employeeLoginHistory)
          .where(and(...conditions)),
      ]);

      return {
        sessions: rows.map((r) => ({
          ...r.session,
          userName: r.userName ?? "Team Member",
          userEmail: r.userEmail ?? "",
          userRole: r.userRole ?? "employee",
        })),
        pagination: {
          page,
          limit,
          total: Number(countRows[0]?.count ?? 0),
        },
      };
    },
  );
};
