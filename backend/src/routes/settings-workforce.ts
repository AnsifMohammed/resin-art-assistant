import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, businesses } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { getPresenceSettings, type PresenceSettings } from "../lib/presence.ts";
import {
  attendanceSettingsSchema,
  readAttendanceSettings,
  type AttendanceSettings,
} from "../lib/attendanceFromLogin.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

// Workforce settings (HR+): GET/PUT /settings/attendance and GET/PUT /settings/presence.
// Stored in businesses.settings jsonb under `attendance` and `presence`.

const presenceSettingsSchema = z
  .object({
    enabled: z.boolean(),
    idleMinutes: z.number().int().min(1).max(60),
  })
  .partial()
  .strict()
  .refine((b) => b.enabled !== undefined || b.idleMinutes !== undefined, "Nothing to update");

async function loadSettings(businessId: string): Promise<Record<string, unknown>> {
  const [biz] = await db.select({ settings: businesses.settings }).from(businesses).where(eq(businesses.id, businessId));
  return (biz?.settings as Record<string, unknown> | null) ?? {};
}

// PUT body: any subset of the attendance fields, merged onto the current settings.
const attendancePatchSchema = attendanceSettingsSchema
  .partial()
  .refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to update");

export const settingsWorkforceRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // ── attendance ──────────────────────────────────────────────────────────────
  app.get("/settings/attendance", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    return readAttendanceSettings(await loadSettings(request.user.businessId));
  });

  app.put("/settings/attendance", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const parsed = attendancePatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid attendance settings", "VALIDATION_ERROR", parsed.error.issues);
    }

    const businessId = request.user.businessId;
    const stored = await loadSettings(businessId);
    const previous: AttendanceSettings = readAttendanceSettings(stored);
    const patch = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
    const merged = { ...previous, ...patch } as AttendanceSettings;
    const next: AttendanceSettings = { ...merged, workingDays: [...merged.workingDays].sort((a, b) => a - b) };

    // Merge only the attendance key into the jsonb so other settings are never dropped.
    await db
      .update(businesses)
      .set({ settings: sql`coalesce(${businesses.settings}, '{}'::jsonb) || ${JSON.stringify({ attendance: next })}::jsonb` })
      .where(eq(businesses.id, businessId));

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: request.user.role,
      action: "settings_attendance_updated",
      details: { old: previous, new: next },
    });

    return next;
  });

  // ── presence ────────────────────────────────────────────────────────────────
  app.get("/settings/presence", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    return getPresenceSettings(await loadSettings(request.user.businessId));
  });

  app.put("/settings/presence", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const parsed = presenceSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid presence settings", "VALIDATION_ERROR", parsed.error.issues);
    }

    const businessId = request.user.businessId;
    const stored = await loadSettings(businessId);
    const previous: PresenceSettings = getPresenceSettings(stored);
    const next: PresenceSettings = {
      enabled: parsed.data.enabled ?? previous.enabled,
      idleMinutes: parsed.data.idleMinutes ?? previous.idleMinutes,
    };

    // Merge only the presence key into the jsonb so other settings are never dropped.
    await db
      .update(businesses)
      .set({ settings: sql`coalesce(${businesses.settings}, '{}'::jsonb) || ${JSON.stringify({ presence: next })}::jsonb` })
      .where(eq(businesses.id, businessId));

    await db.insert(auditLog).values({
      businessId,
      actorId: request.user.sub,
      actorType: request.user.role,
      action: "settings_presence_updated",
      details: { old: previous, new: next },
    });

    return next;
  });
};
