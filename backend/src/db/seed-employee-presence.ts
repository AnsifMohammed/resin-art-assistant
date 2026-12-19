/**
 * Demo presence data for the Knowvya business (idempotent; ids prefixed `demo-kv-pres-`).
 *
 *  - user_presence: ~6 online, 4 idle, the rest offline, relative to "now".
 *    Status is derived from timestamps, so "online"/"idle" rows read as live for
 *    about two minutes after seeding; re-run the seed right before a demo.
 *  - presence_sessions: today (up to now) and the previous 5 working days, so
 *    GET /presence/summary has active vs idle minutes per person.
 *
 * Wired by the combined seed runner: `await run(db, businessId)`.
 */
import { and, asc, eq, like } from "drizzle-orm";
import type { Db } from "./index.ts";
import { businesses, presenceSessions, userPresence, users } from "./schema.ts";
import {
  DEFAULT_PRESENCE_SETTINGS,
  getPresenceSettings,
  localDateKey,
  localDayRange,
  resolveTimezone,
} from "../lib/presence.ts";

const PREFIX = "demo-kv-pres-";
const MIN = 60_000;

/** Demo logins first so they get the "interesting" live states. */
const PRIORITY_EMAILS = ["admin@knowvya.com", "hr@knowvya.com", "lead@knowvya.com", "emp@knowvya.com"];

type Status = "online" | "idle" | "offline";

const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
/** Deterministic value in [min, max] from a seed string. */
const pick = (seed: string, min: number, max: number): number => min + (hash(seed) % (max - min + 1));

const shiftKey = (key: string, days: number): string =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (key: string): number => new Date(`${key}T00:00:00Z`).getUTCDay();

interface Segment {
  status: "online" | "idle";
  start: number; // epoch ms
  end: number;
}

/** One person's day as alternating online/idle blocks, in minutes after local midnight. */
function daySegments(userId: string, dayStartMs: number, dateKey: string): Segment[] {
  const seed = `${userId}:${dateKey}`;
  const startMin = 9 * 60 + 5 + pick(`${seed}:s`, 0, 55); // 09:05 - 10:00
  const blocks: Array<["online" | "idle", number]> = [
    ["online", pick(`${seed}:a`, 110, 160)],
    ["idle", pick(`${seed}:b`, 8, 25)],
    ["online", pick(`${seed}:c`, 70, 110)],
    ["idle", pick(`${seed}:d`, 30, 55)], // lunch
    ["online", pick(`${seed}:e`, 120, 190)],
    ["idle", pick(`${seed}:f`, 6, 20)],
  ];
  const out: Segment[] = [];
  let cursor = startMin;
  for (const [status, len] of blocks) {
    out.push({ status, start: dayStartMs + cursor * MIN, end: dayStartMs + (cursor + len) * MIN });
    cursor += len;
  }
  return out;
}

export async function run(db: Db, businessId: string): Promise<void> {
  const [biz] = await db.select({ settings: businesses.settings }).from(businesses).where(eq(businesses.id, businessId));
  const settings = getPresenceSettings(biz?.settings ?? {});
  const idleMs = (settings.idleMinutes || DEFAULT_PRESENCE_SETTINGS.idleMinutes) * MIN;
  const tz = resolveTimezone(biz?.settings ?? {});

  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.businessId, businessId), eq(users.active, true)))
    .orderBy(asc(users.createdAt), asc(users.id));
  if (rows.length === 0) return;

  const rank = (email: string) => {
    const i = PRIORITY_EMAILS.indexOf(email.toLowerCase());
    return i === -1 ? PRIORITY_EMAILS.length : i;
  };
  const ordered = [...rows].sort((a, b) => rank(a.email) - rank(b.email)); // stable: createdAt order otherwise

  // admin, hr, lead online; emp idle; then 3 more online, 3 more idle; the rest offline.
  const planned: Status[] = ordered.map((_, i) => {
    if (i < 3) return "online";
    if (i === 3) return "idle";
    if (i < 7) return "online";
    if (i < 10) return "idle";
    return "offline";
  });

  const now = new Date();
  const nowMs = now.getTime();
  const today = localDateKey(now, tz);

  // Previous 5 working days (Mon-Sat by default, matching the attendance default).
  const previousDays: string[] = [];
  for (let back = 1; previousDays.length < 5 && back < 21; back++) {
    const key = shiftKey(today, -back);
    if (weekday(key) !== 0) previousDays.push(key);
  }

  const sessions: Array<typeof presenceSessions.$inferInsert> = [];
  let offlineCount = 0;

  for (const [i, u] of ordered.entries()) {
    const status = planned[i]!;
    const seed = u.id;

    // ── live row ────────────────────────────────────────────────────────────
    let lastHeartbeat: number;
    let lastActivity: number;
    let statusSince: number;
    if (status === "online") {
      lastHeartbeat = nowMs - pick(`${seed}:hb`, 5, 40) * 1000;
      lastActivity = nowMs - pick(`${seed}:act`, 3, 90) * 1000;
      statusSince = nowMs - pick(`${seed}:since`, 25, 120) * MIN;
    } else if (status === "idle") {
      lastHeartbeat = nowMs - pick(`${seed}:hb`, 5, 40) * 1000;
      lastActivity = nowMs - idleMs - pick(`${seed}:act`, 2, 20) * MIN;
      statusSince = lastActivity + idleMs;
    } else {
      const agoMin = [14, 38, 95, 190, 540, 1200][offlineCount % 6]! + pick(`${seed}:off`, 0, 9);
      offlineCount++;
      lastHeartbeat = nowMs - agoMin * MIN;
      lastActivity = lastHeartbeat - pick(`${seed}:act`, 1, 4) * MIN;
      statusSince = lastHeartbeat + 2 * MIN;
    }

    const values = {
      businessId,
      lastHeartbeatAt: new Date(lastHeartbeat),
      lastActivityAt: new Date(lastActivity),
      currentStatus: status,
      statusSince: new Date(statusSince),
    };
    await db
      .insert(userPresence)
      .values({ userId: u.id, ...values })
      .onConflictDoUpdate({ target: userPresence.userId, set: values });

    // ── sessions: previous working days ─────────────────────────────────────
    for (const key of previousDays) {
      if (rank(u.email) >= PRIORITY_EMAILS.length && pick(`${seed}:${key}:absent`, 0, 11) === 0) continue; // an absence
      const { start } = localDayRange(key, tz);
      daySegments(u.id, start.getTime(), key).forEach((s, n) => {
        sessions.push({
          id: `${PREFIX}${u.id}-${key}-${n}`,
          businessId,
          userId: u.id,
          status: s.status,
          startedAt: new Date(s.start),
          endedAt: new Date(s.end),
        });
      });
    }

    // ── sessions: today ─────────────────────────────────────────────────────
    const { start: todayStart } = localDayRange(today, tz);
    // Closed blocks must end before the current state began (live users) or at last seen (offline).
    const cutoff = status === "offline" ? lastHeartbeat : statusSince;
    let n = 0;
    for (const s of daySegments(u.id, todayStart.getTime(), today)) {
      if (s.start >= cutoff) break;
      sessions.push({
        id: `${PREFIX}${u.id}-${today}-${n++}`,
        businessId,
        userId: u.id,
        status: s.status,
        startedAt: new Date(s.start),
        endedAt: new Date(Math.min(s.end, cutoff)),
      });
    }
    if (status !== "offline" && statusSince >= todayStart.getTime()) {
      sessions.push({
        id: `${PREFIX}${u.id}-${today}-live`,
        businessId,
        userId: u.id,
        status,
        startedAt: new Date(statusSince),
        endedAt: null,
      });
    }
  }

  // Replace only our own demo sessions, then write the fresh set.
  await db
    .delete(presenceSessions)
    .where(and(eq(presenceSessions.businessId, businessId), like(presenceSessions.id, `${PREFIX}%`)));
  for (let i = 0; i < sessions.length; i += 200) {
    await db.insert(presenceSessions).values(sessions.slice(i, i + 200)).onConflictDoNothing();
  }
}
