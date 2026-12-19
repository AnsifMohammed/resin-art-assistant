import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { db } from "../db/index.ts";
import { businesses, presenceSessions, teamMembers, userPresence } from "../db/schema.ts";
import { logger } from "./logger.ts";
import {
  deriveStatus,
  getPresenceSettings,
  HEARTBEAT_TTL_MS,
  idleStartMs,
  offlineStartMs,
  type PresenceSettings,
  type PresenceStatus,
} from "./presence.ts";
import { emitPresenceChanged } from "../realtime/events.ts";

/**
 * DB side of presence: heartbeats, explicit offline, session bookkeeping and the
 * stale-heartbeat sweeper. A presence_session is one contiguous online or idle
 * period; going offline closes the open session. Status is always derived from
 * timestamps (lib/presence.ts), never taken from the client.
 */

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

export async function loadBusinessSettings(businessId: string): Promise<unknown> {
  const [biz] = await db.select({ settings: businesses.settings }).from(businesses).where(eq(businesses.id, businessId));
  return biz?.settings ?? {};
}

/** Teams a user belongs to (used to scope the realtime event to team leads). */
export async function userTeamIds(businessId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.businessId, businessId), eq(teamMembers.userId, userId)));
  return rows.map((r) => r.teamId);
}

/** Emit presence:changed. Never throws: realtime is best effort. */
export async function publishPresenceChange(
  businessId: string,
  userId: string,
  status: PresenceStatus,
  teamIds?: string[],
): Promise<void> {
  try {
    const teams = teamIds ?? (await userTeamIds(businessId, userId));
    emitPresenceChanged(businessId, { userId, status }, teams);
  } catch (err) {
    logger.error({ err, userId }, "Failed to emit presence:changed");
  }
}

/**
 * Bring the open sessions of a user in line with `target`.
 * - Sessions already of the target status are kept (unless `forceNew`, used when
 *   the old session belongs to a heartbeat gap), the others end at `closeAt`.
 * - If the target is online/idle and nothing was kept, a session starts at `openAt`.
 */
async function reconcileSessions(
  businessId: string,
  userId: string,
  target: PresenceStatus,
  opts: { closeAt: Date; openAt: Date; now: Date; forceNew?: boolean },
): Promise<void> {
  const open = await db
    .select()
    .from(presenceSessions)
    .where(and(eq(presenceSessions.businessId, businessId), eq(presenceSessions.userId, userId), isNull(presenceSessions.endedAt)));

  let kept = false;
  for (const s of open) {
    if (!opts.forceNew && !kept && s.status === target) {
      kept = true;
      continue;
    }
    const endMs = clamp(opts.closeAt.getTime(), new Date(s.startedAt).getTime(), opts.now.getTime());
    await db.update(presenceSessions).set({ endedAt: new Date(endMs) }).where(eq(presenceSessions.id, s.id));
  }

  if (target !== "offline" && !kept) {
    await db.insert(presenceSessions).values({ businessId, userId, status: target, startedAt: opts.openAt });
  }
}

async function upsertPresenceRow(
  businessId: string,
  userId: string,
  exists: boolean,
  values: { lastHeartbeatAt: Date | null; lastActivityAt: Date | null; currentStatus: PresenceStatus; statusSince: Date },
): Promise<void> {
  if (exists) {
    await db.update(userPresence).set(values).where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));
    return;
  }
  await db.insert(userPresence).values({ userId, businessId, ...values }).onConflictDoNothing();
}

/** Process one heartbeat. `active` = the user did something (mouse/keys/touch/scroll) recently. */
export async function recordHeartbeat(
  businessId: string,
  userId: string,
  active: boolean,
  now: Date = new Date(),
): Promise<{ status: PresenceStatus; changed: boolean }> {
  const settings: PresenceSettings = getPresenceSettings(await loadBusinessSettings(businessId));
  const [row] = await db
    .select()
    .from(userPresence)
    .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));

  const prev = deriveStatus(now, row, settings);
  const recorded = (row?.currentStatus as PresenceStatus | undefined) ?? "offline";
  // Coming back from offline: opening the app is itself activity.
  const gap = prev === "offline";
  const lastActivityAt = active || gap ? now : (row?.lastActivityAt ?? null);

  const status = deriveStatus(now, { lastHeartbeatAt: now, lastActivityAt }, settings);

  // When did the new status really begin?
  let since = now;
  if (!gap && status === "idle") {
    const idleAt = idleStartMs({ lastHeartbeatAt: now, lastActivityAt }, settings);
    if (idleAt !== null) since = new Date(clamp(idleAt, 0, now.getTime()));
  }

  const staleEnd = row?.lastHeartbeatAt
    ? new Date(Math.min(now.getTime(), offlineStartMs({ lastHeartbeatAt: row.lastHeartbeatAt, lastActivityAt: null }) ?? now.getTime()))
    : now;
  await reconcileSessions(businessId, userId, status, {
    closeAt: gap ? staleEnd : since,
    openAt: since,
    now,
    forceNew: gap,
  });

  const changed = status !== recorded;
  await upsertPresenceRow(businessId, userId, Boolean(row), {
    lastHeartbeatAt: now,
    lastActivityAt,
    currentStatus: status,
    statusSince: changed || gap || !row?.statusSince ? since : new Date(row.statusSince),
  });

  if (changed) await publishPresenceChange(businessId, userId, status);
  return { status, changed };
}

/**
 * Explicit offline (logout / page unload): closes sessions now and backdates the
 * heartbeat past its TTL so every timestamp-based derivation reads offline too.
 */
export async function recordOffline(
  businessId: string,
  userId: string,
  now: Date = new Date(),
): Promise<{ status: "offline"; changed: boolean }> {
  const [row] = await db
    .select()
    .from(userPresence)
    .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));

  await reconcileSessions(businessId, userId, "offline", { closeAt: now, openAt: now, now });
  if (!row) return { status: "offline", changed: false };

  const changed = row.currentStatus !== "offline";
  await db
    .update(userPresence)
    .set({
      currentStatus: "offline",
      statusSince: now,
      lastHeartbeatAt: new Date(now.getTime() - HEARTBEAT_TTL_MS),
    })
    .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));

  if (changed) await publishPresenceChange(businessId, userId, "offline");
  return { status: "offline", changed };
}

/**
 * Sweeper: flip stale/idle rows whose recorded status no longer matches their
 * timestamps (online->idle, *->offline), fix their sessions and emit
 * presence:changed. Also closes orphaned open sessions. Returns rows changed.
 */
export async function sweepStalePresence(now: Date = new Date()): Promise<number> {
  const rows = await db.select().from(userPresence).where(ne(userPresence.currentStatus, "offline"));
  if (rows.length === 0) {
    await sweepOrphanSessions(now, new Set());
    return 0;
  }

  const bizIds = [...new Set(rows.map((r) => r.businessId))];
  const bizRows = await db.select({ id: businesses.id, settings: businesses.settings }).from(businesses).where(inArray(businesses.id, bizIds));
  const settingsByBiz = new Map(bizRows.map((b) => [b.id, getPresenceSettings(b.settings)]));

  let changedCount = 0;
  const stillLive = new Set<string>();
  for (const row of rows) {
    try {
      const settings = settingsByBiz.get(row.businessId) ?? getPresenceSettings({});
      const derived = deriveStatus(now, row, settings);
      const recorded = row.currentStatus as PresenceStatus;

      if (derived === recorded) {
        if (derived !== "offline") stillLive.add(row.userId);
        continue;
      }

      let at = now;
      if (derived === "offline") {
        const end = offlineStartMs(row);
        at = new Date(Math.min(now.getTime(), end ?? now.getTime()));
      } else if (derived === "idle") {
        const idleAt = idleStartMs(row, settings);
        at = new Date(clamp(idleAt ?? now.getTime(), 0, now.getTime()));
      }

      await reconcileSessions(row.businessId, row.userId, derived, { closeAt: at, openAt: at, now });
      await db
        .update(userPresence)
        .set({ currentStatus: derived, statusSince: at })
        .where(and(eq(userPresence.userId, row.userId), eq(userPresence.businessId, row.businessId)));
      if (derived !== "offline") stillLive.add(row.userId);
      changedCount++;
      await publishPresenceChange(row.businessId, row.userId, derived);
    } catch (err) {
      logger.error({ err, userId: row.userId }, "Presence sweep failed for user");
    }
  }

  await sweepOrphanSessions(now, stillLive);
  return changedCount;
}

/** Sessions younger than this are left alone: a heartbeat may be mid-flight. */
const ORPHAN_GRACE_MS = 60_000;

/** Close open sessions of users that are no longer live (e.g. a missed transition). */
async function sweepOrphanSessions(now: Date, liveUserIds: Set<string>): Promise<number> {
  const open = await db.select().from(presenceSessions).where(isNull(presenceSessions.endedAt));
  let closed = 0;
  for (const s of open) {
    if (liveUserIds.has(s.userId)) continue;
    if (now.getTime() - new Date(s.startedAt).getTime() < ORPHAN_GRACE_MS) continue;
    const endMs = clamp(now.getTime(), new Date(s.startedAt).getTime(), now.getTime());
    await db.update(presenceSessions).set({ endedAt: new Date(endMs) }).where(eq(presenceSessions.id, s.id));
    closed++;
  }
  return closed;
}
