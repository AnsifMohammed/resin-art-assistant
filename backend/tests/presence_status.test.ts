import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render } from "./fakeDb.ts";

applyTestEnv({ VAPID_PUBLIC_KEY: "test-pub", VAPID_PRIVATE_KEY: "test-priv", VAPID_EMAIL: "alerts@knowvya.com" });

const h = vi.hoisted(() => ({
  emitted: [] as Array<{ businessId: string; payload: any; teamIds: string[] }>,
  webpushSend: vi.fn(async () => ({ statusCode: 201 })),
}));

vi.mock("../src/db/index.ts", async () => ({
  ...(await (await import("./fakeDb.ts")).fakeDbModule()),
  dbSsl: undefined,
}));

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: h.webpushSend,
  },
}));

vi.mock("../src/lib/userStatus.ts", () => ({
  checkUserStatus: async () => ({ ok: true }),
  assertUserActive: async () => {},
  invalidateUserStatus: () => {},
  clearUserStatusCache: () => {},
}));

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
  activeManualPresence,
  deriveEffectiveStatus,
  effectiveCountBucket,
  endOfLocalDay,
  endOfLocalWeek,
} from "../src/lib/presence.ts";
import { sweepExpiredManualStatuses, sweepStalePresence } from "../src/lib/presenceStore.ts";
import { presenceRoutes } from "../src/routes/presence.ts";
import { websocketRoutes } from "../src/realtime/websocket.ts";
import { sendPushNotification } from "../src/services/push.ts";

const NOW = new Date("2026-12-19T10:00:00.000Z"); // 15:30 IST Saturday
const SEC = 1000;
const MIN = 60 * SEC;

type Role = "super_admin" | "hr_manager" | "team_lead" | "employee";

const userRow = (id: string, name: string, role: Role, businessId = "biz-1", active = true) => ({
  id,
  name,
  role,
  businessId,
  email: `${id}@knowvya.test`,
  active,
  deletedAt: null,
});

function seedTables(extra: Record<string, any[]> = {}) {
  return {
    businesses: [{ id: "biz-1", name: "Knowvya", settings: { attendance: { timezone: "Asia/Kolkata" } } }],
    users: [
      userRow("sa", "Rajesh", "super_admin"),
      userRow("hr1", "Priya", "hr_manager"),
      userRow("lead1", "Suresh", "team_lead"),
      userRow("lead2", "Meera", "team_lead"),
      userRow("e1", "Anjali", "employee"),
      userRow("e2", "Nikhil", "employee"),
      userRow("e3", "Harini", "employee"),
    ],
    teams: [
      { id: "t1", businessId: "biz-1", name: "Tech Hiring", leadUserId: "lead1" },
      { id: "t2", businessId: "biz-1", name: "Sales Hiring", leadUserId: "lead2" },
    ],
    team_members: [
      { id: "tm1", businessId: "biz-1", teamId: "t1", userId: "e1", joinedAt: NOW },
      { id: "tm2", businessId: "biz-1", teamId: "t1", userId: "e2", joinedAt: NOW },
      { id: "tm3", businessId: "biz-1", teamId: "t2", userId: "e3", joinedAt: NOW },
    ],
    user_presence: [],
    presence_sessions: [],
    push_subscriptions: [],
    audit_log: [],
    ...extra,
  };
}

let app: any;
const token = (sub: string, role: Role, businessId = "biz-1") =>
  app.jwt.sign({ sub, businessId, role, name: sub });
const auth = (sub: string, role: Role, businessId = "biz-1") => ({
  authorization: `Bearer ${token(sub, role, businessId)}`,
});

beforeAll(async () => {
  app = Fastify();
  app.setErrorHandler(errorHandler);
  await app.register(fjwt, { secret: process.env.JWT_SECRET! });
  await app.register(fws);
  await app.register(presenceRoutes);
  await app.register(websocketRoutes);
  await app.ready();
}, 30_000);

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  h.emitted.length = 0;
  h.webpushSend.mockClear();
  fake.reset(seedTables());
  fake.onSelect = (q) => {
    // Support teamMembers innerJoin teams or team lead scope query if needed
    if (q.table === "teams" && q.fields) {
      const biz = render(q.where).params[0];
      return fake.rows("teams").filter((t) => t.businessId === biz);
    }
    return undefined;
  };
});

describe("Effective status resolution matrix & timezone helpers", () => {
  const hbActive = (over: Record<string, any> = {}) => ({
    lastHeartbeatAt: new Date(NOW.getTime() - 20 * SEC),
    lastActivityAt: new Date(NOW.getTime() - 20 * SEC),
    ...over,
  });
  const hbOffline = (over: Record<string, any> = {}) => ({
    lastHeartbeatAt: new Date(NOW.getTime() - 5 * MIN),
    lastActivityAt: new Date(NOW.getTime() - 5 * MIN),
    ...over,
  });

  it("maps automatic statuses without manual override (online -> available, idle -> idle, offline -> offline)", () => {
    expect(deriveEffectiveStatus(NOW, hbActive()).effectiveStatus).toBe("available");
    expect(
      deriveEffectiveStatus(NOW, {
        lastHeartbeatAt: new Date(NOW.getTime() - 20 * SEC),
        lastActivityAt: new Date(NOW.getTime() - 10 * MIN),
      }).effectiveStatus,
    ).toBe("idle");
    expect(deriveEffectiveStatus(NOW, hbOffline()).effectiveStatus).toBe("offline");
  });

  it("applies active manual statuses over active automatic status including Away and Appear offline", () => {
    expect(deriveEffectiveStatus(NOW, hbActive({ manualStatus: "busy" })).effectiveStatus).toBe("busy");
    expect(deriveEffectiveStatus(NOW, hbActive({ manualStatus: "dnd" })).effectiveStatus).toBe("dnd");
    expect(deriveEffectiveStatus(NOW, hbActive({ manualStatus: "brb" })).effectiveStatus).toBe("brb");
    expect(deriveEffectiveStatus(NOW, hbActive({ manualStatus: "away" })).effectiveStatus).toBe("away");
    expect(deriveEffectiveStatus(NOW, hbActive({ manualStatus: "offline" })).effectiveStatus).toBe("offline");
  });

  it("forces offline when automatic heartbeat is offline even if manual status is busy/dnd/away", () => {
    expect(deriveEffectiveStatus(NOW, hbOffline({ manualStatus: "busy" })).effectiveStatus).toBe("offline");
    expect(deriveEffectiveStatus(NOW, hbOffline({ manualStatus: "dnd" })).effectiveStatus).toBe("offline");
    expect(deriveEffectiveStatus(NOW, hbOffline({ manualStatus: "away" })).effectiveStatus).toBe("offline");
    expect(deriveEffectiveStatus(NOW, hbOffline({ manualStatus: "offline" })).effectiveStatus).toBe("offline");
  });

  it("handles expiry boundaries (expiresAt > now stays active; now >= expiresAt falls back)", () => {
    const activeRow = hbActive({
      manualStatus: "dnd",
      statusMessage: "Focus",
      manualStatusExpiresAt: new Date(NOW.getTime() + 1000),
    });
    expect(deriveEffectiveStatus(NOW, activeRow).effectiveStatus).toBe("dnd");
    expect(deriveEffectiveStatus(NOW, activeRow).expired).toBe(false);

    const exactBoundary = hbActive({
      manualStatus: "dnd",
      statusMessage: "Focus",
      manualStatusExpiresAt: NOW,
    });
    const exactRes = deriveEffectiveStatus(NOW, exactBoundary);
    expect(exactRes.effectiveStatus).toBe("available");
    expect(exactRes.manualStatus).toBeNull();
    expect(exactRes.statusMessage).toBeNull();
    expect(exactRes.expired).toBe(true);
    expect(activeManualPresence(NOW, exactBoundary).expired).toBe(true);
  });

  it("computes local midnight in Asia/Kolkata for Today and This week", () => {
    // NOW is 2026-12-19 15:30 IST -> midnight end of day is 2026-12-20 00:00:00 IST = 2026-12-19T18:30:00.000Z
    expect(endOfLocalDay(NOW, "Asia/Kolkata").toISOString()).toBe("2026-12-19T18:30:00.000Z");
    // NOW is Saturday Dec 19; end of Sunday Dec 20 IST is Monday Dec 21 00:00 IST = 2026-12-20T18:30:00.000Z
    expect(endOfLocalWeek(NOW, "Asia/Kolkata").toISOString()).toBe("2026-12-20T18:30:00.000Z");
  });

  it("collapses effective statuses cleanly into legacy online/idle/offline buckets", () => {
    expect(effectiveCountBucket("available")).toBe("online");
    expect(effectiveCountBucket("busy")).toBe("online");
    expect(effectiveCountBucket("dnd")).toBe("online");
    expect(effectiveCountBucket("brb")).toBe("idle");
    expect(effectiveCountBucket("away")).toBe("idle");
    expect(effectiveCountBucket("idle")).toBe("idle");
    expect(effectiveCountBucket("offline")).toBe("offline");
  });
});

describe("GET /presence/me and PUT /presence/me/status", () => {
  it("validates bad enums, overlong messages, past expiry, and >30d expiry", async () => {
    const badEnum = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "sleeping" },
    });
    expect(badEnum.statusCode).toBe(400);

    const tooLong = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "busy", statusMessage: "a".repeat(101) },
    });
    expect(tooLong.statusCode).toBe(400);

    const pastExpiry = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "busy", expiresAt: new Date(Date.now() - 60_000).toISOString() },
    });
    expect(pastExpiry.statusCode).toBe(400);

    const tooFar = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "busy", expiresAt: new Date(Date.now() + 31 * 24 * 3600_000).toISOString() },
    });
    expect(tooFar.statusCode).toBe(400);
  });

  it("writes audit_log presence_status_set ONLY for DND and lets manualStatus=null reset everything", async () => {
    // Busy -> NO audit row
    const busyRes = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "busy", statusMessage: "In an interview until 3 PM" },
    });
    expect(busyRes.statusCode).toBe(200);
    expect(fake.rows("audit_log")).toHaveLength(0);

    // DND -> writes audit_log
    const future = new Date(Date.now() + 60 * MIN).toISOString();
    const dndRes = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: "dnd", statusMessage: "Deep focus", expiresAt: future },
    });
    expect(dndRes.statusCode).toBe(200);
    expect(fake.rows("audit_log")).toHaveLength(1);
    expect(fake.rows("audit_log")[0]).toMatchObject({
      action: "presence_status_set",
      targetUserId: "e1",
    });

    // Reset with null
    const resetRes = await app.inject({
      method: "PUT",
      url: "/presence/me/status",
      headers: auth("e1", "employee"),
      payload: { manualStatus: null },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().manualStatus).toBeNull();
    expect(resetRes.json().statusMessage).toBeNull();
    expect(resetRes.json().expiresAt).toBeNull();
  });

  it("clears expired manual status on GET /presence/me read automatically", async () => {
    fake.rows("user_presence").push({
      userId: "e1",
      businessId: "biz-1",
      lastHeartbeatAt: new Date(),
      lastActivityAt: new Date(),
      currentStatus: "online",
      statusSince: new Date(),
      manualStatus: "away",
      statusMessage: "Lunch",
      manualStatusExpiresAt: new Date(Date.now() - 5000),
      manualStatusSetAt: new Date(Date.now() - 3600_000),
    });

    const res = await app.inject({
      method: "GET",
      url: "/presence/me",
      headers: auth("e1", "employee"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      manualStatus: null,
      statusMessage: null,
      expiresAt: null,
      automaticStatus: "online",
      effectiveStatus: "available",
    });
    expect(fake.rows("user_presence")[0].manualStatus).toBeNull();
  });
});

describe("GET /presence scoping including employee-sees-own-team & breakdown", () => {
  it("allows employees with includeTeam=true to see own team effective status + message, never other teams or HR", async () => {
    const recent = new Date(Date.now() - 20_000);
    fake.rows("user_presence").push(
      {
        userId: "e1",
        businessId: "biz-1",
        lastHeartbeatAt: recent,
        lastActivityAt: recent,
        currentStatus: "online",
        statusSince: recent,
        manualStatus: "busy",
        statusMessage: "Screening devs",
        manualStatusExpiresAt: null,
      },
      {
        userId: "e2",
        businessId: "biz-1",
        lastHeartbeatAt: recent,
        lastActivityAt: recent,
        currentStatus: "online",
        statusSince: recent,
        manualStatus: "dnd",
        statusMessage: "On a call",
        manualStatusExpiresAt: null,
      },
      {
        userId: "e3",
        businessId: "biz-1",
        lastHeartbeatAt: recent,
        lastActivityAt: recent,
        currentStatus: "online",
        statusSince: recent,
        manualStatus: "away",
        statusMessage: "Other team secret",
        manualStatusExpiresAt: null,
      },
    );

    const res = await app.inject({
      method: "GET",
      url: "/presence?includeTeam=true",
      headers: auth("e1", "employee"),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // t1 members are e1 & e2 (lead1 is team_lead via teams.leadUserId, not in team_members); never e3 (t2) or hr1
    expect(body.users.map((u: any) => u.userId).sort()).toEqual(["e1", "e2"]);
    expect(body.users.find((u: any) => u.userId === "e2")).toMatchObject({
      status: "online",
      manualStatus: "dnd",
      statusMessage: "On a call",
      effectiveStatus: "dnd",
    });
    expect(body.counts).toEqual({ online: 2, idle: 0, offline: 0 });
    expect(body.breakdown).toMatchObject({ busy: 1, dnd: 1, available: 0 });
  });
});

describe("DND suppresses web push notifications", () => {
  const sub = { endpoint: "https://push.example/1", keys: { p256dh: "k", auth: "a" } };
  const payload = { title: "Escalation", body: "Need help", url: "/escalations" };

  it("suppresses push when user has active DND, allows when expired or not DND", async () => {
    fake.rows("user_presence").push({
      userId: "e1",
      businessId: "biz-1",
      lastHeartbeatAt: NOW,
      lastActivityAt: NOW,
      currentStatus: "online",
      manualStatus: "dnd",
      statusMessage: "Focus",
      manualStatusExpiresAt: new Date(NOW.getTime() + 30 * MIN),
    });

    const suppressed = await sendPushNotification(sub, payload, {
      userId: "e1",
      businessId: "biz-1",
      now: NOW,
    });
    expect(suppressed).toBe(false);
    expect(h.webpushSend).not.toHaveBeenCalled();

    // After DND expiry, push succeeds
    const afterExpiry = new Date(NOW.getTime() + 31 * MIN);
    const allowed = await sendPushNotification(sub, payload, {
      userId: "e1",
      businessId: "biz-1",
      now: afterExpiry,
    });
    expect(allowed).toBe(true);
    expect(h.webpushSend).toHaveBeenCalledOnce();
  });
});

describe("Expiry sweeper & realtime presence:changed delivery to team members", () => {
  const sockets: any[] = [];
  const tick = (ms = 40) => new Promise<void>((r) => setTimeout(r, ms));
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.terminate();
  });

  async function connect(sub: string, role: Role) {
    const ws = await app.injectWS(`/ws?token=${token(sub, role)}`);
    const events: any[] = [];
    ws.on("message", (raw: Buffer) => events.push(JSON.parse(raw.toString())));
    sockets.push(ws);
    await tick();
    return events;
  }

  it("sweeper clears expired manual statuses and emits presence:changed to team members and HR", async () => {
    const recent = new Date(NOW.getTime() - 20 * SEC);
    fake.rows("user_presence").push({
      userId: "e1",
      businessId: "biz-1",
      lastHeartbeatAt: recent,
      lastActivityAt: recent,
      currentStatus: "online",
      statusSince: recent,
      manualStatus: "busy",
      statusMessage: "Meeting",
      manualStatusExpiresAt: new Date(NOW.getTime() - 1000),
      manualStatusSetAt: new Date(NOW.getTime() - 1800_000),
    });

    const hrEv = await connect("hr1", "hr_manager");
    const teammateEv = await connect("e2", "employee"); // t1 teammate of e1
    const otherEmpEv = await connect("e3", "employee"); // t2, should NOT receive t1

    const cleared = await sweepExpiredManualStatuses(NOW);
    expect(cleared).toBe(1);
    expect(fake.rows("user_presence")[0].manualStatus).toBeNull();
    expect(fake.rows("user_presence")[0].statusMessage).toBeNull();

    await tick(60);
    const hrMsgs = hrEv.filter((f) => f.event === "presence:changed").map((f) => f.data);
    const e2Msgs = teammateEv.filter((f) => f.event === "presence:changed").map((f) => f.data);
    const e3Msgs = otherEmpEv.filter((f) => f.event === "presence:changed").map((f) => f.data);

    expect(hrMsgs).toEqual([{ userId: "e1", status: "available", manualStatus: null, statusMessage: null }]);
    expect(e2Msgs).toEqual([{ userId: "e1", status: "available", manualStatus: null, statusMessage: null }]);
    expect(e3Msgs).toEqual([]);
  });

  it("sweepStalePresence sweeps both stale heartbeats and expired manual statuses", async () => {
    fake.rows("user_presence").push({
      userId: "e1",
      businessId: "biz-1",
      lastHeartbeatAt: new Date(NOW.getTime() - 20 * SEC),
      lastActivityAt: new Date(NOW.getTime() - 20 * SEC),
      currentStatus: "online",
      statusSince: new Date(NOW.getTime() - 20 * SEC),
      manualStatus: "dnd",
      statusMessage: "Focus",
      manualStatusExpiresAt: new Date(NOW.getTime() - 500),
      manualStatusSetAt: new Date(NOW.getTime() - 1800_000),
    });

    const totalChanged = await sweepStalePresence(NOW);
    expect(totalChanged).toBe(1);
    expect(fake.rows("user_presence")[0].manualStatus).toBeNull();
  });
});
