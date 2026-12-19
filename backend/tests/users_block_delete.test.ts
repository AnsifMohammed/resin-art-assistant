import argon2 from "argon2";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render, type FakeQuery } from "./fakeDb.ts";

applyTestEnv();

const rt = vi.hoisted(() => ({
  emitMessageNew: vi.fn(),
  emitConversationUpdated: vi.fn(),
  emitEscalationNew: vi.fn(),
  emitEscalationAssigned: vi.fn(),
  emitConversationAccessChanged: vi.fn(),
  emitSettingsUpdated: vi.fn(),
  emitCustomerUpdated: vi.fn(),
  emitBroadcastUpdated: vi.fn(),
  disconnectUserEverywhere: vi.fn(),
}));
vi.mock("../src/realtime/events.ts", () => rt);

vi.mock("../src/services/email.ts", () => ({
  sendStaffWelcome: vi.fn(async () => ({ sent: false, reason: "resend_unconfigured" })),
  sendEscalationAlert: vi.fn(),
}));

const presence = vi.hoisted(() => ({ recordOffline: vi.fn(async () => ({ status: "offline", changed: true })) }));
vi.mock("../src/lib/presenceStore.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/presenceStore.ts")>()),
  recordOffline: presence.recordOffline,
}));

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

let app: any;
let hash: string;
let clearUserStatusCache: () => void;
let resetLimiters: () => void;
const tok: Record<string, string> = {};

const U = (id: string, role: string, email: string, extra: Record<string, unknown> = {}) => ({
  id,
  businessId: "biz-1",
  name: id.toUpperCase(),
  email,
  passwordHash: hash,
  role,
  active: true,
  mustChangePassword: false,
  mfaEnabled: false,
  mfaRequired: false,
  mfaRecoveryHashes: [],
  deletedAt: null,
  blockedReason: null,
  blockedAt: null,
  ...extra,
});

beforeAll(async () => {
  hash = await argon2.hash("Password123!", { type: argon2.argon2id });
  const { buildServer } = await import("../src/index.ts");
  const status = await import("../src/lib/userStatus.ts");
  const redis = await import("../src/lib/redis.ts");
  clearUserStatusCache = status.clearUserStatusCache;
  resetLimiters = () => {
    redis.inMemoryLoginLimiter.reset();
    redis.inMemoryLoginEmailLimiter.reset();
  };
  app = await buildServer();
  await app.ready();
  for (const [sub, role] of [
    ["sa-1", "super_admin"],
    ["sa-2", "super_admin"],
    ["hr-1", "hr_manager"],
    ["hr-2", "hr_manager"],
    ["tl-1", "team_lead"],
    ["emp-1", "employee"],
  ] as const) {
    tok[sub] = app.jwt.sign({ sub, businessId: "biz-1", role, name: sub });
  }
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  clearUserStatusCache();
  resetLimiters();
  fake.reset({
    users: [
      U("sa-1", "super_admin", "sa1@knowvya.com"),
      U("sa-2", "super_admin", "sa2@knowvya.com"),
      U("hr-1", "hr_manager", "hr1@knowvya.com"),
      U("hr-2", "hr_manager", "hr2@knowvya.com"),
      U("tl-1", "team_lead", "tl1@knowvya.com"),
      U("emp-1", "employee", "emp1@knowvya.com"),
    ],
    teams: [],
    team_members: [],
    employee_profiles: [],
    audit_log: [],
    login_events: [],
  });
  fake.onSelect = (q: FakeQuery) => {
    if (q.table === "users") {
      const rendered = render(q.where);
      if (rendered.sql.includes(`"users"."email" =`)) {
        const emailParam = String(rendered.params.find((p) => typeof p === "string" && p.includes("@")) ?? "").toLowerCase();
        return fake.rows("users").filter((u) => u.email.toLowerCase() === emailParam);
      }
    }
    return undefined;
  };
});

const user = (id: string) => fake.rows("users").find((u) => u.id === id);
const patch = (actor: string, id: string, payload: unknown) =>
  app.inject({ method: "PATCH", url: `/users/${id}`, headers: { authorization: `Bearer ${tok[actor]}` }, payload });
const del = (actor: string, id: string, payload: unknown) =>
  app.inject({ method: "DELETE", url: `/users/${id}`, headers: { authorization: `Bearer ${tok[actor]}` }, payload });

describe("PATCH /users/:id block/unblock", () => {
  it.each([
    ["sa-1", "hr-1", 200],
    ["sa-1", "sa-2", 200],
    ["sa-1", "tl-1", 200],
    ["sa-1", "emp-1", 200],
    ["sa-1", "sa-1", 403],
    ["hr-1", "tl-1", 200],
    ["hr-1", "emp-1", 200],
    ["hr-1", "hr-2", 403],
    ["hr-1", "sa-1", 403],
    ["hr-1", "hr-1", 403],
    ["tl-1", "emp-1", 403],
    ["emp-1", "tl-1", 403],
  ])("%s blocking %s -> %i", async (actor, target, code) => {
    const res = await patch(actor, target, { active: false, reason: "policy" });
    expect(res.statusCode).toBe(code);
    expect(user(target).active).toBe(code === 200 ? false : true);
  });

  it("stores reason/blockedAt/blockedBy, audits, and unblock clears them", async () => {
    const res = await patch("hr-1", "emp-1", { active: false, reason: "Absconding" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user.active).toBe(false);
    expect(body.user.blockedReason).toBe("Absconding");
    expect(typeof body.user.blockedAt).toBe("string");
    expect(user("emp-1").blockedByUserId).toBe("hr-1");
    expect(rt.disconnectUserEverywhere).toHaveBeenCalledWith("biz-1", "emp-1");
    const blockedAudit = fake.rows("audit_log").find((a) => a.action === "user_blocked");
    expect(blockedAudit).toMatchObject({ targetUserId: "emp-1", actorId: "hr-1", details: { reason: "Absconding" } });

    const list = await app.inject({ method: "GET", url: "/users", headers: { authorization: `Bearer ${tok["hr-1"]}` } });
    const listed = list.json().users.find((u: any) => u.id === "emp-1");
    expect(listed.blockedReason).toBe("Absconding");
    expect(typeof listed.blockedAt).toBe("string");

    const un = await patch("hr-1", "emp-1", { active: true });
    expect(un.statusCode).toBe(200);
    expect(un.json().user).toMatchObject({ active: true, blockedReason: null, blockedAt: null });
    expect(user("emp-1").blockedByUserId).toBeNull();
    expect(fake.rows("audit_log").find((a) => a.action === "user_unblocked")).toMatchObject({ details: { reason: null } });
  });

  it("rejects a reason over 300 chars", async () => {
    const res = await patch("sa-1", "emp-1", { active: false, reason: "x".repeat(301) });
    expect(res.statusCode).toBe(400);
    expect(user("emp-1").active).toBe(true);
  });

  it("blocked user cannot log in and their existing token is rejected", async () => {
    const before = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${tok["emp-1"]}` } });
    expect(before.statusCode).toBe(200);

    await patch("sa-1", "emp-1", { active: false });
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${tok["emp-1"]}` } });
    expect(me.statusCode).toBe(403);
    expect(me.json().code).toBe("ACCOUNT_DEACTIVATED");

    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "emp1@knowvya.com", password: "Password123!" },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json().code).toBe("ACCOUNT_DEACTIVATED");
  });
});

describe("DELETE /users/:id soft delete", () => {
  it("400 CONFIRM_MISMATCH when confirmEmail differs", async () => {
    const res = await del("sa-1", "emp-1", { confirmEmail: "wrong@knowvya.com" });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("CONFIRM_MISMATCH");
    expect(user("emp-1").deletedAt).toBeNull();
  });

  it("enforces hierarchy and self rules", async () => {
    expect((await del("hr-1", "hr-2", { confirmEmail: "hr2@knowvya.com" })).statusCode).toBe(403);
    expect((await del("hr-1", "sa-1", { confirmEmail: "sa1@knowvya.com" })).statusCode).toBe(403);
    expect((await del("hr-1", "hr-1", { confirmEmail: "hr1@knowvya.com" })).statusCode).toBe(403);
    expect((await del("sa-1", "sa-1", { confirmEmail: "sa1@knowvya.com" })).statusCode).toBe(403);
    expect((await del("tl-1", "emp-1", { confirmEmail: "emp1@knowvya.com" })).statusCode).toBe(403);
    expect((await del("hr-1", "tl-1", { confirmEmail: "tl1@knowvya.com" })).statusCode).toBe(200);
  });

  it("cannot delete the last active super_admin", async () => {
    // A super_admin can delete another while one remains active.
    expect((await del("sa-2", "sa-1", { confirmEmail: "sa1@knowvya.com" })).statusCode).toBe(200);
    // The acting super_admin is always active, so the guard only bites on races:
    // simulate the count query seeing the target as the sole active super_admin.
    fake.onSelect = (q: FakeQuery) => {
      const r = render(q.where);
      if (q.table === "users" && r.sql.includes(`"users"."role" =`) && r.params.includes("super_admin")) {
        return fake.rows("users").filter((u) => u.id === "sa-2");
      }
      return undefined;
    };
    fake.rows("users").push(U("sa-3", "super_admin", "sa3@knowvya.com"));
    const tok3 = app.jwt.sign({ sub: "sa-3", businessId: "biz-1", role: "super_admin", name: "sa-3" });
    const res = await app.inject({
      method: "DELETE",
      url: "/users/sa-2",
      headers: { authorization: `Bearer ${tok3}` },
      payload: { confirmEmail: "sa2@knowvya.com" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("LAST_SUPER_ADMIN");
    expect(user("sa-2").deletedAt).toBeNull();
  });

  it("soft-deletes: anonymises email, clears MFA, sets offline, audits, hides from GET /users, kills session", async () => {
    Object.assign(user("emp-1"), { mfaEnabled: true, mfaSecretEncrypted: "enc", mfaRecoveryHashes: ["h1"] });
    const res = await del("hr-1", "emp-1", { confirmEmail: "EMP1@knowvya.com" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const row = user("emp-1");
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect(row.deletedByUserId).toBe("hr-1");
    expect(row.active).toBe(false);
    expect(row.email).toBe("deleted+emp-1@deleted.invalid");
    expect(row.name).toBe("EMP-1");
    expect(row.mfaEnabled).toBe(false);
    expect(row.mfaSecretEncrypted).toBeNull();
    expect(row.mfaRecoveryHashes).toEqual([]);
    expect(presence.recordOffline).toHaveBeenCalledWith("biz-1", "emp-1", expect.any(Date));

    const audit = fake.rows("audit_log").find((a) => a.action === "user_deleted");
    expect(audit).toMatchObject({
      targetUserId: "emp-1",
      details: { name: "EMP-1", role: "employee", emailBefore: "em***" },
    });

    const list = await app.inject({ method: "GET", url: "/users", headers: { authorization: `Bearer ${tok["hr-1"]}` } });
    expect(list.json().users.map((u: any) => u.id)).not.toContain("emp-1");

    const me = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${tok["emp-1"]}` } });
    expect(me.statusCode).toBe(401);

    const again = await del("hr-1", "emp-1", { confirmEmail: "deleted+emp-1@deleted.invalid" });
    expect(again.statusCode).toBe(404);
    expect((await patch("hr-1", "emp-1", { active: true })).statusCode).toBe(404);
  });
});
