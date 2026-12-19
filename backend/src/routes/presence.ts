import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, eq, isNull, or, gt, lt, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { presenceSessions, teamMembers, userPresence, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { getVisibleTeamScope } from "../lib/kanban.ts";
import {
  clipSessionMinutes,
  deriveEffectiveStatus,
  deriveStatus,
  effectiveCountBucket,
  EMPLOYEE_SEES_OWN_TEAM_PRESENCE,
  getPresenceSettings,
  idleStartMs,
  isRealDateKey,
  localDateKey,
  localDayRange,
  MANUAL_STATUSES,
  MAX_MANUAL_STATUS_EXPIRY_MS,
  MAX_STATUS_MESSAGE_LENGTH,
  offlineStartMs,
  resolveTimezone,
  ZERO_EFFECTIVE_BREAKDOWN,
  type EffectivePresenceStatus,
} from "../lib/presence.ts";
import {
  loadBusinessSettings,
  recordHeartbeat,
  recordOffline,
  setManualPresenceStatus,
} from "../lib/presenceStore.ts";
import { presenceHeartbeatRatelimit } from "../lib/redis.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

const heartbeatSchema = z.object({ active: z.boolean() });
const summaryQuerySchema = z.object({ date: z.string().optional() });
const listPresenceQuerySchema = z.object({
  includeTeam: z.enum(["true", "false"]).optional(),
});
const updateMyStatusSchema = z.object({
  manualStatus: z.enum(MANUAL_STATUSES).nullable(),
  statusMessage: z.string().max(MAX_STATUS_MESSAGE_LENGTH, "Status message max 100 characters").optional().nullable(),
  expiresAt: z.string().trim().min(1).optional().nullable(),
});

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

export const presenceRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // POST /presence/heartbeat - any authenticated user. The client only says whether
  // the user was active; the status is derived on the server.
  app.post("/presence/heartbeat", { preHandler: [authenticate, requireAuthenticated] }, async (request, reply) => {
    const parsed = heartbeatSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Invalid heartbeat payload", "VALIDATION_ERROR", parsed.error.issues);
    }

    const { businessId, sub: userId } = request.user;
    const limit = await presenceHeartbeatRatelimit.limit(userId);
    if (!limit.success) {
      const retryAfter = Math.max(1, Math.ceil((limit.reset - Date.now()) / 1000));
      reply.header("Retry-After", String(retryAfter));
      throw new AppError(429, "Too many heartbeats. Try again shortly.", "RATE_LIMITED");
    }

    const { status } = await recordHeartbeat(businessId, userId, parsed.data.active);
    return { status };
  });

  // POST /presence/offline - logout / page unload (fetch keepalive with the bearer token).
  app.post("/presence/offline", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const { status } = await recordOffline(request.user.businessId, request.user.sub);
    return { status };
  });

  // GET /presence/me - own manual & automatic presence + effective status
  app.get("/presence/me", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const { businessId, sub: userId } = request.user;
    const now = new Date();

    const [settingsRaw, rows] = await Promise.all([
      loadBusinessSettings(businessId),
      db
        .select()
        .from(userPresence)
        .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId))),
    ]);
    const row = rows[0];
    const settings = getPresenceSettings(settingsRaw);
    const timezone = resolveTimezone(settingsRaw);
    const resolved = deriveEffectiveStatus(now, row, settings);

    if (row && resolved.expired) {
      await db
        .update(userPresence)
        .set({
          manualStatus: null,
          statusMessage: null,
          manualStatusExpiresAt: null,
          manualStatusSetAt: null,
        })
        .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));
    }

    return {
      manualStatus: resolved.manualStatus,
      statusMessage: resolved.statusMessage,
      expiresAt: iso(resolved.expiresAt),
      automaticStatus: resolved.automaticStatus,
      effectiveStatus: resolved.effectiveStatus,
      timezone,
    };
  });

  // PUT /presence/me/status - set or reset own Teams-style manual status & message
  app.put("/presence/me/status", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const parsed = updateMyStatusSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(
        400,
        parsed.error.issues[0]?.message ?? "Invalid status payload",
        "VALIDATION_ERROR",
        parsed.error.issues,
      );
    }

    const now = new Date();
    let expiresAt: Date | null = null;
    if (parsed.data.manualStatus !== null && parsed.data.expiresAt) {
      const parsedDate = new Date(parsed.data.expiresAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new AppError(400, "Invalid expiresAt timestamp", "VALIDATION_ERROR");
      }
      const delta = parsedDate.getTime() - now.getTime();
      if (delta <= 0) {
        throw new AppError(400, "expiresAt must be in the future", "VALIDATION_ERROR");
      }
      if (delta > MAX_MANUAL_STATUS_EXPIRY_MS) {
        throw new AppError(400, "expiresAt must be within 30 days", "VALIDATION_ERROR");
      }
      expiresAt = parsedDate;
    }

    return setManualPresenceStatus({
      businessId: request.user.businessId,
      userId: request.user.sub,
      actorRole: request.user.role,
      manualStatus: parsed.data.manualStatus,
      statusMessage: parsed.data.statusMessage ?? null,
      expiresAt,
      now,
    });
  });

  // GET /presence - scoped: HR+ everyone, team lead their teams' members (+ self),
  // employee self (or own team members when includeTeam=true & EMPLOYEE_SEES_OWN_TEAM_PRESENCE).
  app.get("/presence", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const parsedQuery = listPresenceQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      throw new AppError(400, "Invalid query", "VALIDATION_ERROR", parsedQuery.error.issues);
    }

    const user = request.user;
    const businessId = user.businessId;
    const now = new Date();
    const includeTeam = parsedQuery.data.includeTeam === "true";

    const [settingsRaw, userRows, memberRows, presenceRows] = await Promise.all([
      loadBusinessSettings(businessId),
      db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .where(and(eq(users.businessId, businessId), eq(users.active, true), isNull(users.deletedAt))),
      db
        .select({ teamId: teamMembers.teamId, userId: teamMembers.userId, joinedAt: teamMembers.joinedAt })
        .from(teamMembers)
        .where(eq(teamMembers.businessId, businessId)),
      db.select().from(userPresence).where(eq(userPresence.businessId, businessId)),
    ]);
    const settings = getPresenceSettings(settingsRaw);

    // teamId: first team by join date
    const teamByUser = new Map<string, string>();
    const sortedMembers = [...memberRows].sort(
      (a, b) =>
        new Date(a.joinedAt ?? 0).getTime() - new Date(b.joinedAt ?? 0).getTime() || a.teamId.localeCompare(b.teamId),
    );
    for (const m of sortedMembers) if (!teamByUser.has(m.userId)) teamByUser.set(m.userId, m.teamId);

    let visibleIds: Set<string>;
    let ledTeamIds: string[] = [];
    if (user.role === "super_admin" || user.role === "hr_manager") {
      visibleIds = new Set(userRows.map((u) => u.id));
    } else if (user.role === "team_lead") {
      const scope = await getVisibleTeamScope(user);
      ledTeamIds = scope.teamIds ?? [];
      visibleIds = new Set([user.sub]);
      for (const m of memberRows) if (ledTeamIds.includes(m.teamId)) visibleIds.add(m.userId);
    } else if (EMPLOYEE_SEES_OWN_TEAM_PRESENCE && includeTeam) {
      const myTeamIds = memberRows.filter((m) => m.userId === user.sub).map((m) => m.teamId);
      visibleIds = new Set([user.sub]);
      for (const m of memberRows) if (myTeamIds.includes(m.teamId)) visibleIds.add(m.userId);
    } else {
      visibleIds = new Set([user.sub]);
    }

    const presenceByUser = new Map(presenceRows.map((p) => [p.userId, p]));
    const expiredUserIds: string[] = [];

    const out = userRows
      .filter((u) => visibleIds.has(u.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((u) => {
        const row = presenceByUser.get(u.id);
        const resolved = deriveEffectiveStatus(now, row, settings);
        if (row && resolved.expired) expiredUserIds.push(u.id);
        const status = resolved.automaticStatus;
        let since: Date | null = row?.statusSince ? new Date(row.statusSince) : null;
        if (row && status !== row.currentStatus) {
          // Recorded status lags the timestamps (sweeper not run yet): compute the real boundary.
          const boundary =
            status === "offline" ? offlineStartMs(row) : status === "idle" ? idleStartMs(row, settings) : null;
          since = new Date(Math.min(now.getTime(), boundary ?? new Date(row.lastHeartbeatAt ?? now).getTime()));
        }
        return {
          userId: u.id,
          name: u.name,
          role: u.role,
          teamId: teamByUser.get(u.id) ?? (user.role === "team_lead" && u.id === user.sub ? (ledTeamIds[0] ?? null) : null),
          status,
          manualStatus: resolved.manualStatus,
          statusMessage: resolved.statusMessage,
          expiresAt: iso(resolved.expiresAt),
          effectiveStatus: resolved.effectiveStatus,
          statusSince: iso(since),
          lastSeenAt: iso(row?.lastHeartbeatAt),
        };
      });

    if (expiredUserIds.length > 0) {
      await db
        .update(userPresence)
        .set({
          manualStatus: null,
          statusMessage: null,
          manualStatusExpiresAt: null,
          manualStatusSetAt: null,
        })
        .where(and(eq(userPresence.businessId, businessId), inArray(userPresence.userId, expiredUserIds)));
    }

    const counts = { online: 0, idle: 0, offline: 0 };
    const breakdown: Record<EffectivePresenceStatus, number> = { ...ZERO_EFFECTIVE_BREAKDOWN };
    for (const u of out) {
      counts[effectiveCountBucket(u.effectiveStatus)]++;
      breakdown[u.effectiveStatus]++;
    }
    return { users: out, counts, breakdown };
  });

  // GET /presence/summary?date=YYYY-MM-DD - HR+: active vs idle minutes per user for one local day.
  app.get("/presence/summary", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const parsedQuery = summaryQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      throw new AppError(400, "Invalid query", "VALIDATION_ERROR", parsedQuery.error.issues);
    }

    const businessId = request.user.businessId;
    const now = new Date();
    const settingsRaw = await loadBusinessSettings(businessId);
    const settings = getPresenceSettings(settingsRaw);
    const tz = resolveTimezone(settingsRaw);

    const date = parsedQuery.data.date ?? localDateKey(now, tz);
    if (!isRealDateKey(date)) {
      throw new AppError(400, "date must be a valid YYYY-MM-DD", "VALIDATION_ERROR");
    }
    const { start, end } = localDayRange(date, tz);

    const [userRows, sessionRows, presenceRows] = await Promise.all([
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.businessId, businessId), eq(users.active, true), isNull(users.deletedAt))),
      db
        .select()
        .from(presenceSessions)
        .where(
          and(
            eq(presenceSessions.businessId, businessId),
            lt(presenceSessions.startedAt, end),
            or(isNull(presenceSessions.endedAt), gt(presenceSessions.endedAt, start)),
          ),
        ),
      db.select().from(userPresence).where(eq(userPresence.businessId, businessId)),
    ]);

    const sessionsByUser = new Map<string, typeof sessionRows>();
    for (const s of sessionRows) {
      const list = sessionsByUser.get(s.userId) ?? [];
      list.push(s);
      sessionsByUser.set(s.userId, list);
    }
    const presenceByUser = new Map(presenceRows.map((p) => [p.userId, p]));

    const result = userRows
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((u) => {
        // An unswept open session stops counting where the heartbeat went stale.
        const row = presenceByUser.get(u.id);
        let openCap = now;
        if (deriveStatus(now, row, settings) === "offline") {
          const staleEnd = row ? offlineStartMs(row) : null;
          openCap = new Date(staleEnd === null ? start.getTime() : Math.min(now.getTime(), staleEnd));
        }
        const { activeMinutes, idleMinutes } = clipSessionMinutes(sessionsByUser.get(u.id) ?? [], start, end, openCap);
        return { userId: u.id, name: u.name, activeMinutes, idleMinutes };
      });

    return { users: result };
  });
};
