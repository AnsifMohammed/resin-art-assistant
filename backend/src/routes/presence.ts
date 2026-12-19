import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, eq, isNull, or, gt, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { presenceSessions, teamMembers, userPresence, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { getVisibleTeamScope } from "../lib/kanban.ts";
import {
  clipSessionMinutes,
  deriveStatus,
  getPresenceSettings,
  idleStartMs,
  isRealDateKey,
  localDateKey,
  localDayRange,
  offlineStartMs,
  resolveTimezone,
} from "../lib/presence.ts";
import { loadBusinessSettings, recordHeartbeat, recordOffline } from "../lib/presenceStore.ts";
import { presenceHeartbeatRatelimit } from "../lib/redis.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

const heartbeatSchema = z.object({ active: z.boolean() });
const summaryQuerySchema = z.object({ date: z.string().optional() });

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

  // GET /presence - scoped: HR+ everyone, team lead their teams' members (plus self), employee self.
  app.get("/presence", { preHandler: [authenticate, requireAuthenticated] }, async (request) => {
    const user = request.user;
    const businessId = user.businessId;
    const now = new Date();

    const [settingsRaw, userRows, memberRows, presenceRows] = await Promise.all([
      loadBusinessSettings(businessId),
      db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .where(and(eq(users.businessId, businessId), eq(users.active, true))),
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
    } else {
      visibleIds = new Set([user.sub]);
    }

    const presenceByUser = new Map(presenceRows.map((p) => [p.userId, p]));
    const out = userRows
      .filter((u) => visibleIds.has(u.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((u) => {
        const row = presenceByUser.get(u.id);
        const status = deriveStatus(now, row, settings);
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
          statusSince: iso(since),
          lastSeenAt: iso(row?.lastHeartbeatAt),
        };
      });

    const counts = { online: 0, idle: 0, offline: 0 };
    for (const u of out) counts[u.status]++;
    return { users: out, counts };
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
        .where(and(eq(users.businessId, businessId), eq(users.active, true))),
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
