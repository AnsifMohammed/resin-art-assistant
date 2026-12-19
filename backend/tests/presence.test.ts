import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render } from "./fakeDb.ts";

applyTestEnv();

// ─── Mocks ───────────────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({
  emitted: [] as Array<{ businessId: string; payload: { userId: string; status: string }; teamIds: string[] }>,
}));

vi.mock("../src/db/index.ts", async () => ({
  ...(await (await import("./fakeDb.ts")).fakeDbModule()),
  dbSsl: undefined,
}));

vi.mock("../src/lib/userStatus.ts", () => ({
  checkUserStatus: async () => ({ ok: true }),
  assertUserActive: async () => {},
  invalidateUserStatus: () => {},
  clearUserStatusCache: () => {},
}));

// Record every emission but still run the real delivery (role scoping) path.
vi.mock("../src/realtime/events.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/realtime/events.ts")>();
  return {
    ...actual,
    emitPresenceChanged: (businessId: string, payload: any, teamIds: string[] = []) => {
      h.emitted.push({ businessId, payload, teamIds });
      actual.emitPresenceChanged(businessId, payload, teamIds);
    },
  };
});

import Fastify from "fastify";
import fjwt from "@fastify/jwt";
import fws from "@fastify/websocket";
import { errorHandler } from "../src/lib/errors.ts";
import {
  clipSessionMinutes,
  deriveStatus,
  getPresenceSettings,
  HEARTBEAT_TTL_MS,
  localDayRange,
} from "../src/lib/presence.ts";
import { sweepStalePresence } from "../src/lib/presenceStore.ts";
import { inMemoryPresenceLimiter } from "../src/lib/redis.ts";
import { runPresenceSweep } from "../src/queue/jobs/presenceSweep.ts";
import { presenceRoutes } from "../src/routes/presence.ts";
import { settingsWorkforceRoutes } from "../src/routes/settings-workforce.ts";
import { websocketRoutes } from "../src/realtime/websocket.ts";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const NOW = new Date("2026-12-18T10:00:00.000Z"); // 15:30 IST, Friday
const SEC = 1000;
const MIN = 60 * SEC;
const ago = (ms: number, from: Date = NOW) => new Date(from.getTime() - ms);

type Role = "super_admin" | "hr_manager" | "team_lead" | "employee";

const user = (id: string, name: string, role: Role, businessId = "biz-1", active = true) => ({
  id,
  name,
  role,
  businessId,
  email: `${id}@x.test`,
  active,
});

function baseTables(extra: Record<string, any[]> = {}) {
  return {
    businesses: [
      { id: "biz-1", name: "Knowvya", settings: {} },
      { id: "biz-2", name: "Other", settings: {} },
    ],
    users: [
      user("hr1", "Hana", "hr_manager"),
      user("lead1", "Lena", "team_lead"),
      user("lead2", "Liam", "team_lead"),
      user("e1", "Eve", "employee"),
      user("e2", "Evan", "employee"),
      user("e3", "Eli", "employee"),
      user("e4", "Ed", "employee"),
      user("gone", "Gone", "employee", "biz-1", false),
      user("hr-b", "Bea", "hr_manager", "biz-2"),
      user("x-b", "Xavier", "employee", "biz-2"),
    ],
    teams: [
      { id: "t1", businessId: "biz-1", name: "Recruitment", leadUserId: "lead1", active: true },
      { id: "t2", businessId: "biz-1", name: "Sales", leadUserId: "lead2", active: true },
    ],
    team_members: [
      { id: "m1", teamId: "t1", userId: "e1", businessId: "biz-1", joinedAt: new Date("2026-01-01") },
      { id: "m2", teamId: "t1", userId: "e2", businessId: "biz-1", joinedAt: new Date("2026-01-01") },
      { id: "m3", teamId: "t2", userId: "e3", businessId: "biz-1", joinedAt: new Date("2026-01-01") },
    ],
    user_presence: [],
    presence_sessions: [],
    audit_log: [],
    ...extra,
  };
}

const presenceRow = (
  userId: string,
  currentStatus: string,
  hbAgo: number | null,
  actAgo: number | null,
  businessId = "biz-1",
) => ({
  userId,
  businessId,
  currentStatus,
  lastHeartbeatAt: hbAgo === null ? null : ago(hbAgo),
  lastActivityAt: actAgo === null ? null : ago(actAgo),
  statusSince: ago(30 * MIN),
});

// ─── App ─────────────────────────────────────────────────────────────────────

let app: ReturnType<typeof Fastify>;

beforeAll(async () => {
  app = Fastify();
  await app.register(fws);
  await app.register(fjwt, { secret: "x".repeat(64) });
  app.setErrorHandler(errorHandler);
  await app.register(presenceRoutes);
  await app.register(settingsWorkforceRoutes);
  await app.register(websocketRoutes);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fake.reset(baseTables());
  h.emitted.length = 0;
  inMemoryPresenceLimiter.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

const token = (sub: string, role: Role, businessId = "biz-1") =>
  app.jwt.sign({ sub, businessId, role, name: sub });
const auth = (sub: string, role: Role, businessId = "biz-1") => ({ authorization: `Bearer ${token(sub, role, businessId)}` });

const heartbeat = (sub: string, active: boolean | undefined, role: Role = "employee") =>
  app.inject({
    method: "POST",
    url: "/presence/heartbeat",
    headers: auth(sub, role),
    payload: active === undefined ? {} : { active },
  });
const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

const sessionsOf = (userId: string) => fake.rows("presence_sessions").filter((s) => s.userId === userId);
const presenceOf = (userId: string) => fake.rows("user_presence").find((r) => r.userId === userId);

// ─── Pure helpers ────────────────────────────────────────────────────────────

describe("deriveStatus", () => {
  const s5 = { enabled: true, idleMinutes: 5 };
  const row = (hbAgo: number, actAgo: number | null) => ({
    lastHeartbeatAt: ago(hbAgo),
    lastActivityAt: actAgo === null ? null : ago(actAgo),
  });

  it("is online with a fresh heartbeat and recent activity", () => {
    expect(deriveStatus(NOW, row(10 * SEC, 5 * SEC), s5)).toBe("online");
  });

  it("heartbeat boundary: < 2 min is alive, exactly 2 min is offline", () => {
    expect(deriveStatus(NOW, row(HEARTBEAT_TTL_MS - 1, 0), s5)).toBe("online");
    expect(deriveStatus(NOW, row(HEARTBEAT_TTL_MS, 0), s5)).toBe("offline");
    expect(deriveStatus(NOW, row(HEARTBEAT_TTL_MS + 1, 0), s5)).toBe("offline");
  });

  it("idle boundary: activity exactly idleMinutes ago is still online, 1 ms more is idle", () => {
    expect(deriveStatus(NOW, row(SEC, 5 * MIN), s5)).toBe("online");
    expect(deriveStatus(NOW, row(SEC, 5 * MIN + 1), s5)).toBe("idle");
  });

  it("honours a custom idleMinutes", () => {
    const r = row(SEC, 3 * MIN);
    expect(deriveStatus(NOW, r, { enabled: true, idleMinutes: 1 })).toBe("idle");
    expect(deriveStatus(NOW, r, { enabled: true, idleMinutes: 5 })).toBe("online");
    expect(deriveStatus(NOW, r, { enabled: true, idleMinutes: 60 })).toBe("online");
    expect(deriveStatus(NOW, row(SEC, 61 * MIN), { enabled: true, idleMinutes: 60 })).toBe("idle");
  });

  it("is idle with a live heartbeat but no recorded activity", () => {
    expect(deriveStatus(NOW, row(SEC, null), s5)).toBe("idle");
  });

  it("is offline with no row, no heartbeat, or presence disabled", () => {
    expect(deriveStatus(NOW, null, s5)).toBe("offline");
    expect(deriveStatus(NOW, { lastHeartbeatAt: null, lastActivityAt: ago(SEC) }, s5)).toBe("offline");
    expect(deriveStatus(NOW, row(SEC, 0), { enabled: false, idleMinutes: 5 })).toBe("offline");
  });

  it("never trusts a stored status column", () => {
    const stale = { ...row(10 * MIN, 10 * MIN), currentStatus: "online" };
    expect(deriveStatus(NOW, stale, s5)).toBe("offline");
  });
});

describe("getPresenceSettings", () => {
  it("defaults when absent or invalid", () => {
    expect(getPresenceSettings({})).toEqual({ enabled: true, idleMinutes: 5 });
    expect(getPresenceSettings(null)).toEqual({ enabled: true, idleMinutes: 5 });
    expect(getPresenceSettings({ presence: { enabled: "no", idleMinutes: 99 } })).toEqual({ enabled: true, idleMinutes: 5 });
    expect(getPresenceSettings({ presence: { enabled: false, idleMinutes: 12 } })).toEqual({ enabled: false, idleMinutes: 12 });
  });
});

describe("local day range and session clipping", () => {
  it("computes the IST day as UTC instants", () => {
    const { start, end } = localDayRange("2026-12-18", "Asia/Kolkata");
    expect(start.toISOString()).toBe("2026-12-17T18:30:00.000Z");
    expect(end.toISOString()).toBe("2026-12-18T18:30:00.000Z");
  });

  it("clips sessions crossing the day boundaries and caps open sessions", () => {
    const { start, end } = localDayRange("2026-12-18", "Asia/Kolkata");
    const t = (iso: string) => new Date(iso);
    const out = clipSessionMinutes(
      [
        { status: "online", startedAt: t("2026-12-17T17:30:00Z"), endedAt: t("2026-12-17T19:30:00Z") }, // 60 min inside
        { status: "idle", startedAt: t("2026-12-18T09:00:00Z"), endedAt: t("2026-12-18T09:30:00Z") },
        { status: "online", startedAt: t("2026-12-18T09:30:00Z"), endedAt: null },
        { status: "online", startedAt: t("2026-12-17T10:00:00Z"), endedAt: t("2026-12-17T12:00:00Z") }, // previous day
        { status: "idle", startedAt: t("2026-12-18T18:00:00Z"), endedAt: t("2026-12-18T20:00:00Z") }, // 30 min inside
      ],
      start,
      end,
      NOW,
    );
    expect(out).toEqual({ activeMinutes: 60 + 30, idleMinutes: 30 + 30 });
  });
});

// ─── POST /presence/heartbeat ────────────────────────────────────────────────

describe("POST /presence/heartbeat", () => {
  it("requires authentication and a boolean `active`", async () => {
    expect((await app.inject({ method: "POST", url: "/presence/heartbeat", payload: { active: true } })).statusCode).toBe(401);
    const missing = await heartbeat("e1", undefined);
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe("VALIDATION_ERROR");
    const bad = await app.inject({ method: "POST", url: "/presence/heartbeat", headers: auth("e1", "employee"), payload: { active: "yes" } });
    expect(bad.statusCode).toBe(400);
  });

  it("ignores any client-sent status and derives it from timestamps", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/presence/heartbeat",
      headers: auth("e1", "employee"),
      payload: { active: false, status: "online" },
    });
    // First beat after being offline counts as activity -> online, but only because of the server's rule.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "online" });
  });

  it("first heartbeat creates the row, opens an online session and emits presence:changed with the user's teams", async () => {
    const res = await heartbeat("e1", true);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "online" });

    const row = presenceOf("e1");
    expect(row).toMatchObject({ businessId: "biz-1", currentStatus: "online" });
    expect(row.lastHeartbeatAt).toEqual(NOW);
    expect(row.statusSince).toEqual(NOW);

    const sessions = sessionsOf("e1");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ businessId: "biz-1", status: "online", startedAt: NOW });
    expect(sessions[0].endedAt ?? null).toBeNull();

    expect(h.emitted).toEqual([{ businessId: "biz-1", payload: { userId: "e1", status: "online" }, teamIds: ["t1"] }]);
  });

  it("steady heartbeats keep one session and do not re-emit", async () => {
    await heartbeat("e1", true);
    advance(61 * SEC);
    await heartbeat("e1", false);
    advance(61 * SEC);
    await heartbeat("e1", true);
    expect(sessionsOf("e1")).toHaveLength(1);
    expect(h.emitted).toHaveLength(1);
  });

  it("goes idle after idleMinutes without activity: closes the online session at the idle boundary and opens an idle one", async () => {
    await heartbeat("e1", true); // t0 online
    for (let i = 0; i < 7; i++) {
      inMemoryPresenceLimiter.reset();
      advance(MIN);
      await heartbeat("e1", false); // t0+1m .. t0+7m, no activity
    }
    expect(presenceOf("e1").currentStatus).toBe("idle");

    const sessions = sessionsOf("e1");
    expect(sessions).toHaveLength(2);
    const online = sessions.find((s) => s.status === "online")!;
    const idle = sessions.find((s) => s.status === "idle")!;
    expect(online.endedAt).toEqual(new Date(NOW.getTime() + 5 * MIN)); // last activity + idleMinutes
    expect(idle.startedAt).toEqual(new Date(NOW.getTime() + 5 * MIN));
    expect(idle.endedAt ?? null).toBeNull();
    expect(h.emitted.map((e) => e.payload.status)).toEqual(["online", "idle"]);

    // Activity again: idle -> online.
    advance(MIN);
    inMemoryPresenceLimiter.reset();
    const back = await heartbeat("e1", true);
    expect(back.json()).toEqual({ status: "online" });
    expect(sessionsOf("e1").filter((s) => (s.endedAt ?? null) === null).map((s) => s.status)).toEqual(["online"]);
    expect(sessionsOf("e1").find((s) => s.id === idle.id)!.endedAt).toEqual(new Date(Date.now()));
    expect(h.emitted.map((e) => e.payload.status)).toEqual(["online", "idle", "online"]);
  });

  it("a heartbeat gap closes the old session at heartbeat+2min and starts a new one", async () => {
    await heartbeat("e1", true);
    const t0 = NOW.getTime();
    advance(10 * MIN);
    const res = await heartbeat("e1", false); // returning after 10 min: counts as activity
    expect(res.json()).toEqual({ status: "online" });

    const sessions = sessionsOf("e1");
    expect(sessions).toHaveLength(2);
    const [first, second] = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
    expect(first.endedAt).toEqual(new Date(t0 + HEARTBEAT_TTL_MS));
    expect(second.startedAt).toEqual(new Date(t0 + 10 * MIN));
    expect(second.endedAt ?? null).toBeNull();
  });

  it("accepts heartbeats but reports offline and records no sessions when presence is disabled", async () => {
    fake.reset(baseTables({ businesses: [{ id: "biz-1", name: "K", settings: { presence: { enabled: false, idleMinutes: 5 } } }] }));
    const res = await heartbeat("e1", true);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "offline" });
    expect(presenceOf("e1")).toMatchObject({ currentStatus: "offline" });
    expect(sessionsOf("e1")).toHaveLength(0);
    expect(h.emitted).toHaveLength(0);
  });

  it("uses the business idleMinutes setting", async () => {
    fake.reset(baseTables({ businesses: [{ id: "biz-1", name: "K", settings: { presence: { enabled: true, idleMinutes: 1 } } }] }));
    await heartbeat("e1", true);
    inMemoryPresenceLimiter.reset();
    advance(90 * SEC);
    const res = await heartbeat("e1", false);
    expect(res.json()).toEqual({ status: "idle" });
  });

  it("is rate limited to 2 per minute per user (429 + Retry-After), per user not global", async () => {
    expect((await heartbeat("e1", true)).statusCode).toBe(200);
    expect((await heartbeat("e1", true)).statusCode).toBe(200);
    const third = await heartbeat("e1", true);
    expect(third.statusCode).toBe(429);
    expect(third.json().code).toBe("RATE_LIMITED");
    expect(Number(third.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect((await heartbeat("e2", true)).statusCode).toBe(200);
    // Window passes.
    advance(61 * SEC);
    expect((await heartbeat("e1", true)).statusCode).toBe(200);
  });
});

// ─── POST /presence/offline ──────────────────────────────────────────────────

describe("POST /presence/offline", () => {
  const offline = (sub: string, role: Role = "employee") =>
    app.inject({ method: "POST", url: "/presence/offline", headers: auth(sub, role), payload: {} });

  it("requires authentication", async () => {
    expect((await app.inject({ method: "POST", url: "/presence/offline", payload: {} })).statusCode).toBe(401);
  });

  it("sets offline immediately, closes the open session and emits", async () => {
    await heartbeat("e1", true);
    advance(30 * SEC);
    const res = await offline("e1");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "offline" });

    const row = presenceOf("e1");
    expect(row.currentStatus).toBe("offline");
    expect(row.statusSince).toEqual(new Date(Date.now()));
    expect(sessionsOf("e1")[0].endedAt).toEqual(new Date(Date.now()));
    expect(h.emitted.map((e) => e.payload.status)).toEqual(["online", "offline"]);

    // Even though the last heartbeat was 30s ago, every derivation now reads offline.
    const view = await app.inject({ method: "GET", url: "/presence", headers: auth("e1", "employee") });
    expect(view.json().users[0].status).toBe("offline");
  });

  it("is a harmless no-op for a user without presence", async () => {
    const res = await offline("e4");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "offline" });
    expect(h.emitted).toHaveLength(0);
  });

  it("does not emit twice when already offline", async () => {
    await heartbeat("e1", true);
    await offline("e1");
    await offline("e1");
    expect(h.emitted.map((e) => e.payload.status)).toEqual(["online", "offline"]);
  });
});

// ─── GET /presence (RBAC scoping) ────────────────────────────────────────────

describe("GET /presence", () => {
  beforeEach(() => {
    fake.reset(
      baseTables({
        user_presence: [
          presenceRow("lead1", "online", 20 * SEC, 5 * SEC),
          presenceRow("e1", "online", 30 * SEC, 10 * SEC),
          presenceRow("e2", "idle", 30 * SEC, 10 * MIN),
          presenceRow("e3", "online", 10 * MIN, 10 * MIN), // recorded online, heartbeat long dead
          presenceRow("x-b", "online", 10 * SEC, 5 * SEC, "biz-2"),
        ],
      }),
    );
  });

  const get = (sub: string, role: Role, businessId = "biz-1") =>
    app.inject({ method: "GET", url: "/presence", headers: auth(sub, role, businessId) });

  it("requires authentication", async () => {
    expect((await app.inject({ method: "GET", url: "/presence" })).statusCode).toBe(401);
  });

  it("HR sees every active user of the business (not inactive, not other businesses) with derived statuses", async () => {
    const res = await get("hr1", "hr_manager");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.users.map((u: any) => u.userId).sort()).toEqual(["e1", "e2", "e3", "e4", "hr1", "lead1", "lead2"]);
    const by = Object.fromEntries(body.users.map((u: any) => [u.userId, u]));
    expect(by.e1.status).toBe("online");
    expect(by.e2.status).toBe("idle");
    expect(by.e3.status).toBe("offline"); // computed on read even though the row says online
    expect(by.e4.status).toBe("offline");
    expect(by.e4.lastSeenAt).toBeNull();
    expect(by.e1.teamId).toBe("t1");
    expect(by.e3.teamId).toBe("t2");
    expect(by.e4.teamId).toBeNull();
    expect(by.e1.role).toBe("employee");
    expect(body.counts).toEqual({ online: 2, idle: 1, offline: 4 });
    expect(JSON.stringify(body)).not.toContain("passwordHash");
  });

  it("derived idle/offline boundaries use the recorded timestamps", async () => {
    const by = Object.fromEntries((await get("hr1", "hr_manager")).json().users.map((u: any) => [u.userId, u]));
    expect(by.e2.statusSince).toBe(ago(30 * MIN).toISOString()); // recorded and derived agree: row.statusSince
    // e3 lags: offline boundary = last heartbeat + 2 min
    expect(by.e3.statusSince).toBe(new Date(ago(10 * MIN).getTime() + HEARTBEAT_TTL_MS).toISOString());
    expect(by.e3.lastSeenAt).toBe(ago(10 * MIN).toISOString());
  });

  it("super_admin sees everyone like HR", async () => {
    const res = await get("sa", "super_admin");
    expect(res.json().users).toHaveLength(7);
  });

  it("team lead sees only their team's members plus themself", async () => {
    const res = await get("lead1", "team_lead");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.users.map((u: any) => u.userId).sort()).toEqual(["e1", "e2", "lead1"]);
    expect(body.users.find((u: any) => u.userId === "lead1").teamId).toBe("t1");
    expect(body.counts).toEqual({ online: 2, idle: 1, offline: 0 });
  });

  it("a team lead of another team cannot see t1 members", async () => {
    const ids = (await get("lead2", "team_lead")).json().users.map((u: any) => u.userId).sort();
    expect(ids).toEqual(["e3", "lead2"]);
  });

  it("employee sees only themself", async () => {
    const body = (await get("e1", "employee")).json();
    expect(body.users.map((u: any) => u.userId)).toEqual(["e1"]);
    expect(body.counts).toEqual({ online: 1, idle: 0, offline: 0 });
  });

  it("never leaks another business (HR of biz-2 sees only biz-2 users)", async () => {
    const body = (await get("hr-b", "hr_manager", "biz-2")).json();
    expect(body.users.map((u: any) => u.userId).sort()).toEqual(["hr-b", "x-b"]);
  });

  it("reports everyone offline when presence is disabled", async () => {
    fake.rows("businesses")[0].settings = { presence: { enabled: false, idleMinutes: 5 } };
    const body = (await get("hr1", "hr_manager")).json();
    expect(body.counts).toEqual({ online: 0, idle: 0, offline: 7 });
  });
});

// ─── GET /presence/summary ───────────────────────────────────────────────────

describe("GET /presence/summary", () => {
  const t = (iso: string) => new Date(iso);
  const summary = (query: string, sub = "hr1", role: Role = "hr_manager") =>
    app.inject({ method: "GET", url: `/presence/summary${query}`, headers: auth(sub, role) });

  beforeEach(() => {
    fake.reset(
      baseTables({
        user_presence: [
          presenceRow("e1", "online", 10 * SEC, 5 * SEC), // live
          presenceRow("e2", "idle", 90 * MIN + 30 * SEC, 90 * MIN), // heartbeat died at 08:30Z
        ],
        presence_sessions: [
          { id: "s1", businessId: "biz-1", userId: "e1", status: "online", startedAt: t("2026-12-17T17:30:00Z"), endedAt: t("2026-12-17T19:30:00Z") },
          { id: "s2", businessId: "biz-1", userId: "e1", status: "idle", startedAt: t("2026-12-18T09:00:00Z"), endedAt: t("2026-12-18T09:30:00Z") },
          { id: "s3", businessId: "biz-1", userId: "e1", status: "online", startedAt: t("2026-12-18T09:30:00Z"), endedAt: null },
          { id: "s4", businessId: "biz-1", userId: "e2", status: "idle", startedAt: t("2026-12-18T08:00:00Z"), endedAt: null },
          { id: "s5", businessId: "biz-1", userId: "e3", status: "online", startedAt: t("2026-12-16T05:00:00Z"), endedAt: t("2026-12-16T07:00:00Z") },
          { id: "s6", businessId: "biz-2", userId: "x-b", status: "online", startedAt: t("2026-12-18T05:00:00Z"), endedAt: t("2026-12-18T06:00:00Z") },
        ],
      }),
    );
    // The fake cannot evaluate the OR clause: answer the sessions query with all rows; the route clips in JS.
    fake.onSelect = (q) => (q.table === "presence_sessions" ? fake.rows("presence_sessions") : undefined);
  });

  it("is HR+ only", async () => {
    expect((await summary("", "e1", "employee")).statusCode).toBe(403);
    expect((await summary("", "lead1", "team_lead")).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/presence/summary" })).statusCode).toBe(401);
  });

  it("validates the date", async () => {
    expect((await summary("?date=18-12-2026")).statusCode).toBe(400);
    expect((await summary("?date=2026-02-30")).statusCode).toBe(400);
    expect((await summary("?date=2026-12-18")).statusCode).toBe(200);
  });

  it("clips sessions to the local day, caps open and stale sessions, lists zero rows, and stays in the business", async () => {
    const res = await summary("?date=2026-12-18");
    expect(res.statusCode).toBe(200);
    const by = Object.fromEntries(res.json().users.map((u: any) => [u.userId, u]));
    // e1: 60 (clipped carry-over) + 30 (open until now) active, 30 idle
    expect(by.e1).toEqual({ userId: "e1", name: "Eve", activeMinutes: 90, idleMinutes: 30 });
    // e2: heartbeat died at 08:30Z -> the unswept open idle session stops at 08:32Z (32 min)
    expect(by.e2).toMatchObject({ activeMinutes: 0, idleMinutes: 32 });
    expect(by.e3).toMatchObject({ activeMinutes: 0, idleMinutes: 0 }); // other day
    expect(by.e4).toMatchObject({ activeMinutes: 0, idleMinutes: 0 });
    expect(by["x-b"]).toBeUndefined();
    expect(by.gone).toBeUndefined();
  });

  it("defaults to today in the business timezone", async () => {
    const def = (await summary("")).json().users.find((u: any) => u.userId === "e1");
    expect(def).toMatchObject({ activeMinutes: 90, idleMinutes: 30 });
    const prev = (await summary("?date=2026-12-17")).json().users.find((u: any) => u.userId === "e1");
    // 17:30Z-19:30Z minus the part inside the 18-12 IST day => 60 min inside 12-17 IST (17:30-18:30Z)
    expect(prev).toMatchObject({ activeMinutes: 60, idleMinutes: 0 });
  });
});

// ─── GET/PUT /settings/presence ──────────────────────────────────────────────

describe("/settings/presence", () => {
  const get = (sub = "hr1", role: Role = "hr_manager") =>
    app.inject({ method: "GET", url: "/settings/presence", headers: auth(sub, role) });
  const put = (payload: unknown, sub = "hr1", role: Role = "hr_manager") =>
    app.inject({ method: "PUT", url: "/settings/presence", headers: auth(sub, role), payload: payload as any });

  it("returns effective defaults", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ enabled: true, idleMinutes: 5 });
  });

  it("returns stored values", async () => {
    fake.rows("businesses")[0].settings = { presence: { enabled: false, idleMinutes: 15 }, other: 1 };
    expect((await get("sa", "super_admin")).json()).toEqual({ enabled: false, idleMinutes: 15 });
  });

  it("is HR+ only (403 for team lead and employee, 401 anonymous)", async () => {
    expect((await get("lead1", "team_lead")).statusCode).toBe(403);
    expect((await get("e1", "employee")).statusCode).toBe(403);
    expect((await put({ idleMinutes: 10 }, "e1", "employee")).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/settings/presence" })).statusCode).toBe(401);
  });

  it("validates: idleMinutes 1-60 integer, enabled boolean, no unknown keys, not empty", async () => {
    for (const bad of [{ idleMinutes: 0 }, { idleMinutes: 61 }, { idleMinutes: 5.5 }, { idleMinutes: "5" }, { enabled: "yes" }, { foo: 1 }, {}]) {
      const res = await put(bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().code).toBe("VALIDATION_ERROR");
    }
    expect(fake.rows("audit_log")).toHaveLength(0);
    expect(fake.queries.filter((q) => q.op === "update")).toHaveLength(0);
    for (const ok of [{ idleMinutes: 1 }, { idleMinutes: 60 }, { enabled: false }]) {
      expect((await put(ok)).statusCode).toBe(200);
    }
  });

  it("writes only the presence key (jsonb merge), returns the effective settings and audits old and new", async () => {
    fake.rows("businesses")[0].settings = { presence: { enabled: true, idleMinutes: 5 } };
    const res = await put({ idleMinutes: 10 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ enabled: true, idleMinutes: 10 });

    const update = fake.queries.find((q) => q.op === "update" && q.table === "businesses")!;
    const { sql, params } = render(update.set!.settings);
    expect(sql).toContain("||");
    expect(params.map(String)).toContain(JSON.stringify({ presence: { enabled: true, idleMinutes: 10 } }));
    expect(fake.wheres({ op: "update", table: "businesses" })[0]!.params).toEqual(["biz-1"]);

    const audit = fake.rows("audit_log");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      businessId: "biz-1",
      actorId: "hr1",
      actorType: "hr_manager",
      action: "settings_presence_updated",
      details: { old: { enabled: true, idleMinutes: 5 }, new: { enabled: true, idleMinutes: 10 } },
    });
  });

  it("a partial update keeps the other field", async () => {
    fake.rows("businesses")[0].settings = { presence: { enabled: true, idleMinutes: 20 } };
    const res = await put({ enabled: false });
    expect(res.json()).toEqual({ enabled: false, idleMinutes: 20 });
  });
});

// ─── Sweeper ─────────────────────────────────────────────────────────────────

describe("presence sweeper", () => {
  const sess = (id: string, userId: string, status: string, startedAgo: number) => ({
    id,
    businessId: "biz-1",
    userId,
    status,
    startedAt: ago(startedAgo),
    endedAt: null,
  });

  beforeEach(() => {
    fake.reset(
      baseTables({
        user_presence: [
          presenceRow("e1", "online", 5 * MIN, 5 * MIN), // heartbeat stale -> offline
          presenceRow("e2", "online", 20 * SEC, 6 * MIN), // alive, no activity -> idle
          presenceRow("lead1", "online", 20 * SEC, 10 * SEC), // fine
          presenceRow("e3", "offline", 30 * MIN, 30 * MIN), // already offline
        ],
        presence_sessions: [
          sess("s-e1", "e1", "online", 40 * MIN),
          sess("s-e2", "e2", "online", 40 * MIN),
          sess("s-l1", "lead1", "online", 40 * MIN),
          sess("s-orphan", "e3", "online", 20 * MIN), // offline user with a session left open
          sess("s-fresh", "e4", "online", 10 * SEC), // brand new: a heartbeat may be mid-flight
        ],
      }),
    );
  });

  it("flips stale heartbeats to offline and online->idle, closes/opens sessions at the real boundary, emits", async () => {
    const changed = await sweepStalePresence(NOW);
    expect(changed).toBe(2);

    expect(presenceOf("e1")).toMatchObject({ currentStatus: "offline" });
    expect(presenceOf("e1").statusSince).toEqual(new Date(ago(5 * MIN).getTime() + HEARTBEAT_TTL_MS));
    expect(fake.rows("presence_sessions").find((s) => s.id === "s-e1")!.endedAt).toEqual(
      new Date(ago(5 * MIN).getTime() + HEARTBEAT_TTL_MS),
    );

    expect(presenceOf("e2")).toMatchObject({ currentStatus: "idle" });
    const idleAt = new Date(ago(6 * MIN).getTime() + 5 * MIN);
    expect(presenceOf("e2").statusSince).toEqual(idleAt);
    expect(fake.rows("presence_sessions").find((s) => s.id === "s-e2")!.endedAt).toEqual(idleAt);
    const e2idle = sessionsOf("e2").find((s) => s.status === "idle")!;
    expect(e2idle.startedAt).toEqual(idleAt);
    expect(e2idle.endedAt ?? null).toBeNull();

    // Untouched.
    expect(presenceOf("lead1").currentStatus).toBe("online");
    expect(fake.rows("presence_sessions").find((s) => s.id === "s-l1")!.endedAt ?? null).toBeNull();

    expect(h.emitted.map((e) => `${e.payload.userId}:${e.payload.status}`).sort()).toEqual(["e1:offline", "e2:idle"]);
    expect(h.emitted.find((e) => e.payload.userId === "e1")!.teamIds).toEqual(["t1"]);
  });

  it("closes orphaned open sessions of offline users but leaves very new ones alone", async () => {
    await sweepStalePresence(NOW);
    expect(fake.rows("presence_sessions").find((s) => s.id === "s-orphan")!.endedAt).toEqual(NOW);
    expect(fake.rows("presence_sessions").find((s) => s.id === "s-fresh")!.endedAt ?? null).toBeNull();
  });

  it("is idempotent", async () => {
    await sweepStalePresence(NOW);
    h.emitted.length = 0;
    expect(await sweepStalePresence(NOW)).toBe(0);
    expect(h.emitted).toHaveLength(0);
    expect(sessionsOf("e2")).toHaveLength(2);
  });

  it("respects a business's idleMinutes and enabled flag", async () => {
    fake.rows("businesses")[0].settings = { presence: { enabled: true, idleMinutes: 10 } };
    await sweepStalePresence(NOW);
    expect(presenceOf("e2").currentStatus).toBe("online"); // 6 min idle < 10

    fake.rows("businesses")[0].settings = { presence: { enabled: false, idleMinutes: 10 } };
    await sweepStalePresence(NOW);
    expect(presenceOf("e2").currentStatus).toBe("offline");
    expect(presenceOf("lead1").currentStatus).toBe("offline");
  });

  it("the pg-boss job wrapper runs the sweep", async () => {
    expect(await runPresenceSweep(NOW)).toBe(2);
  });

  it("does nothing on an empty table", async () => {
    fake.reset(baseTables());
    expect(await sweepStalePresence(NOW)).toBe(0);
  });
});

// ─── Realtime scoping ────────────────────────────────────────────────────────

describe("presence:changed realtime scoping", () => {
  type Frame = { event: string; data: any };
  const sockets: any[] = [];
  const tick = (ms = 30) => new Promise<void>((r) => setTimeout(r, ms));

  async function connect(sub: string, role: Role, businessId = "biz-1") {
    const ws = await app.injectWS(`/ws?token=${token(sub, role, businessId)}`);
    const frames: Frame[] = [];
    ws.on("message", (raw: Buffer) => frames.push(JSON.parse(raw.toString())));
    sockets.push(ws);
    await tick();
    return { frames, presence: () => frames.filter((f) => f.event === "presence:changed").map((f) => f.data) };
  }

  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.terminate();
  });

  it("HR+ get every change, team leads only their team's members and themself, employees nothing, other businesses nothing", async () => {
    const hr = await connect("hr1", "hr_manager");
    const sa = await connect("sa", "super_admin");
    const lead1 = await connect("lead1", "team_lead");
    const lead2 = await connect("lead2", "team_lead");
    const eve = await connect("e1", "employee");
    const otherHr = await connect("hr-b", "hr_manager", "biz-2");

    await heartbeat("e1", true); // t1 member
    await heartbeat("e3", true); // t2 member
    await heartbeat("lead1", true, "team_lead");
    await heartbeat("e4", true); // no team
    await tick(60);

    const ids = (s: { presence: () => any[] }) => s.presence().map((d) => d.userId);
    expect(ids(hr)).toEqual(["e1", "e3", "lead1", "e4"]);
    expect(ids(sa)).toEqual(["e1", "e3", "lead1", "e4"]);
    expect(hr.presence()[0]).toEqual({ userId: "e1", status: "online" }); // payload exposes only userId + status
    expect(ids(lead1)).toEqual(["e1", "lead1"]);
    expect(ids(lead2)).toEqual(["e3"]);
    expect(ids(eve)).toEqual([]);
    expect(ids(otherHr)).toEqual([]);
  });
});
