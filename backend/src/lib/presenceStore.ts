import { and, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import { db } from "../db/index.ts";
import { auditLog, businesses, presenceSessions, teamMembers, userPresence } from "../db/schema.ts";
import { logger } from "./logger.ts";
import {
  activeManualPresence,
  deriveEffectiveStatus,
  deriveStatus,
  getPresenceSettings,
  HEARTBEAT_TTL_MS,
  idleStartMs,
  offlineStartMs,
  type EffectivePresenceStatus,
  type ManualStatus,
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
  status: string,
  teamIds?: string[],
  manual?: { manualStatus: ManualStatus | null; statusMessage: string | null },
): Promise<void> {
  try {
    const teams = teamIds ?? (await userTeamIds(businessId, userId));
    const payload = manual
      ? { userId, status, manualStatus: manual.manualStatus, statusMessage: manual.statusMessage }
      : { userId, status };
    emitPresenceChanged(businessId, payload, teams);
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

  if (changed) {
    const active = activeManualPresence(now, row);
    if (active.manualStatus !== null) {
      const effective = deriveEffectiveStatus(now, { ...row, lastHeartbeatAt: now, lastActivityAt }, settings);
      await publishPresenceChange(businessId, userId, effective.effectiveStatus, undefined, {
        manualStatus: effective.manualStatus,
        statusMessage: effective.statusMessage,
      });
    } else {
      await publishPresenceChange(businessId, userId, status);
    }
  }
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

  if (changed) {
    const active = activeManualPresence(now, row);
    if (active.manualStatus !== null) {
      await publishPresenceChange(businessId, userId, "offline", undefined, {
        manualStatus: active.manualStatus,
        statusMessage: active.statusMessage,
      });
    } else {
      await publishPresenceChange(businessId, userId, "offline");
    }
  }
  return { status: "offline", changed };
}

/**
 * Set or reset a user's manual Teams-style status. Only DND is audited (`presence_status_set`).
 */
export async function setManualPresenceStatus(opts: {
  businessId: string;
  userId: string;
  actorRole: string;
  manualStatus: ManualStatus | null;
  statusMessage?: string | null;
  expiresAt?: Date | null;
  now?: Date;
}): Promise<{
  manualStatus: ManualStatus | null;
  statusMessage: string | null;
  expiresAt: string | null;
  automaticStatus: PresenceStatus;
  effectiveStatus: EffectivePresenceStatus;
}> {
  const now = opts.now ?? new Date();
  const settings = getPresenceSettings(await loadBusinessSettings(opts.businessId));

  const [existing] = await db
    .select()
    .from(userPresence)
    .where(and(eq(userPresence.userId, opts.userId), eq(userPresence.businessId, opts.businessId)));

  const cleanMsg =
    opts.manualStatus === null
      ? null
      : typeof opts.statusMessage === "string" && opts.statusMessage.trim().length > 0
        ? opts.statusMessage.trim()
        : null;
  const cleanExp = opts.manualStatus === null ? null : (opts.expiresAt ?? null);
  const setAt = opts.manualStatus === null ? null : now;

  let updatedRow: Partial<typeof userPresence.$inferSelect>;
  if (existing) {
    await db
      .update(userPresence)
      .set({
        manualStatus: opts.manualStatus,
        statusMessage: cleanMsg,
        manualStatusExpiresAt: cleanExp,
        manualStatusSetAt: setAt,
      })
      .where(and(eq(userPresence.userId, opts.userId), eq(userPresence.businessId, opts.businessId)));
    updatedRow = {
      ...existing,
      manualStatus: opts.manualStatus,
      statusMessage: cleanMsg,
      manualStatusExpiresAt: cleanExp,
      manualStatusSetAt: setAt,
    };
  } else {
    const newRow = {
      userId: opts.userId,
      businessId: opts.businessId,
      lastHeartbeatAt: null,
      lastActivityAt: null,
      currentStatus: "offline",
      statusSince: now,
      manualStatus: opts.manualStatus,
      statusMessage: cleanMsg,
      manualStatusExpiresAt: cleanExp,
      manualStatusSetAt: setAt,
    };
    await db.insert(userPresence).values(newRow).onConflictDoNothing();
    updatedRow = newRow;
  }

  if (opts.manualStatus === "dnd") {
    await db.insert(auditLog).values({
      businessId: opts.businessId,
      actorId: opts.userId,
      actorType: opts.actorRole,
      action: "presence_status_set",
      targetUserId: opts.userId,
      details: {
        manualStatus: "dnd",
        hasMessage: Boolean(cleanMsg),
        expiresAt: cleanExp ? cleanExp.toISOString() : null,
      },
    });
  }

  const effective = deriveEffectiveStatus(now, updatedRow as any, settings);
  await publishPresenceChange(opts.businessId, opts.userId, effective.effectiveStatus, undefined, {
    manualStatus: effective.manualStatus,
    statusMessage: effective.statusMessage,
  });

  return {
    manualStatus: effective.manualStatus,
    statusMessage: effective.statusMessage,
    expiresAt: effective.expiresAt ? effective.expiresAt.toISOString() : null,
    automaticStatus: effective.automaticStatus,
    effectiveStatus: effective.effectiveStatus,
  };
}

/** Check whether a user currently has an active (non-expired) Do Not Disturb status. */
export async function isUserInDnd(
  businessId: string,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({
      manualStatus: userPresence.manualStatus,
      statusMessage: userPresence.statusMessage,
      manualStatusExpiresAt: userPresence.manualStatusExpiresAt,
    })
    .from(userPresence)
    .where(and(eq(userPresence.userId, userId), eq(userPresence.businessId, businessId)));
  if (!row) return false;
  return activeManualPresence(now, row).manualStatus === "dnd";
}

/** Clear expired manual statuses across all businesses and emit presence:changed. */
export async function sweepExpiredManualStatuses(now: Date = new Date()): Promise<number> {
  const expiredCandidates = await db
    .select()
    .from(userPresence)
    .where(lte(userPresence.manualStatusExpiresAt, now));

  const expired = expiredCandidates.filter(
    (r) =>
      r.manualStatus !== null &&
      r.manualStatus !== undefined &&
      r.manualStatusExpiresAt !== null &&
      new Date(r.manualStatusExpiresAt).getTime() <= now.getTime(),
  );
  if (expired.length === 0) return 0;

  const bizIds = [...new Set(expired.map((r) => r.businessId))];
  const bizRows = await db
    .select({ id: businesses.id, settings: businesses.settings })
    .from(businesses)
    .where(inArray(businesses.id, bizIds));
  const settingsByBiz = new Map(bizRows.map((b) => [b.id, getPresenceSettings(b.settings)]));

  let clearedCount = 0;
  for (const row of expired) {
    try {
      await db
        .update(userPresence)
        .set({
          manualStatus: null,
          statusMessage: null,
          manualStatusExpiresAt: null,
          manualStatusSetAt: null,
        })
        .where(and(eq(userPresence.userId, row.userId), eq(userPresence.businessId, row.businessId)));

      const settings = settingsByBiz.get(row.businessId) ?? getPresenceSettings({});
      const next = deriveEffectiveStatus(
        now,
        { ...row, manualStatus: null, statusMessage: null, manualStatusExpiresAt: null },
        settings,
      );
      await publishPresenceChange(row.businessId, row.userId, next.effectiveStatus, undefined, {
        manualStatus: null,
        statusMessage: null,
      });
      clearedCount++;
    } catch (err) {
      logger.error({ err, userId: row.userId }, "Failed to clear expired manual presence");
    }
  }
  return clearedCount;
}

/**
 * Sweeper: flip stale/idle rows whose recorded status no longer matches their
 * timestamps (online->idle, *->offline), fix their sessions and emit
 * presence:changed. Also closes orphaned open sessions. Returns rows changed.
 */
export async function sweepStalePresence(now: Date = new Date()): Promise<number> {
  const rows = await db.select().from(userPresence).where(ne(userPresence.currentStatus, "offline"));
  let changedCount = 0;
  const stillLive = new Set<string>();

  if (rows.length > 0) {
    const bizIds = [...new Set(rows.map((r) => r.businessId))];
    const bizRows = await db.select({ id: businesses.id, settings: businesses.settings }).from(businesses).where(inArray(businesses.id, bizIds));
    const settingsByBiz = new Map(bizRows.map((b) => [b.id, getPresenceSettings(b.settings)]));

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
        const active = activeManualPresence(now, row);
        if (active.manualStatus !== null) {
          const effective = deriveEffectiveStatus(now, row, settings);
          await publishPresenceChange(row.businessId, row.userId, effective.effectiveStatus, undefined, {
            manualStatus: effective.manualStatus,
            statusMessage: effective.statusMessage,
          });
        } else {
          await publishPresenceChange(row.businessId, row.userId, derived);
        }
      } catch (err) {
        logger.error({ err, userId: row.userId }, "Presence sweep failed for user");
      }
    }
  }

  await sweepOrphanSessions(now, stillLive);
  const expiredManual = await sweepExpiredManualStatuses(now);
  return changedCount + expiredManual;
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
