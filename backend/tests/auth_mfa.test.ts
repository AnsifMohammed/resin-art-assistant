import Fastify from "fastify";
import fjwt from "@fastify/jwt";
import argon2 from "argon2";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake } from "./fakeDb.ts";

applyTestEnv({ UPSTASH_REDIS_URL: "", UPSTASH_REDIS_TOKEN: "" });

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

let app: ReturnType<typeof Fastify>;
let hash: string;
let mfa: typeof import("../src/lib/mfa.ts");
let crypto: typeof import("../src/lib/crypto.ts");
let redisMod: typeof import("../src/lib/redis.ts");
let userStatus: typeof import("../src/lib/userStatus.ts");
let loginEventsLib: typeof import("../src/lib/loginEvents.ts");

const UA_CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const user = (id: string, role: string, extra: Record<string, unknown> = {}) => ({
  id,
  businessId: "biz-1",
  name: `User ${id}`,
  email: `${id}@x.test`,
  passwordHash: hash,
  role,
  active: true,
  managerId: null,
  lastLoginAt: null,
  mfaEnabled: false,
  mfaSecretEncrypted: null,
  mfaRecoveryHashes: [],
  mfaEnabledAt: null,
  mfaRequired: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  ...extra,
});

const tokenFor = (id: string, role: string) => app.jwt.sign({ sub: id, businessId: "biz-1", role: role as never, name: id });
const auth = (id: string, role: string) => ({ authorization: `Bearer ${tokenFor(id, role)}` });

let ipSeq = 0;
const login = (email: string, password: string) =>
  app.inject({
    method: "POST",
    url: "/auth/login",
    headers: { "x-forwarded-for": `203.0.113.${++ipSeq % 250}`, "user-agent": UA_CHROME_MAC },
    payload: { email, password },
  });

const verify = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/auth/2fa/verify", headers: { "user-agent": UA_CHROME_MAC }, payload });

const events = () => fake.rows("login_events");
const row = (id: string) => fake.rows("users").find((u) => u.id === id);

beforeAll(async () => {
  hash = await argon2.hash("correct-password", { type: argon2.argon2id });
  mfa = await import("../src/lib/mfa.ts");
  crypto = await import("../src/lib/crypto.ts");
  redisMod = await import("../src/lib/redis.ts");
  userStatus = await import("../src/lib/userStatus.ts");
  loginEventsLib = await import("../src/lib/loginEvents.ts");
  const { errorHandler } = await import("../src/lib/errors.ts");
  const { authRoutes } = await import("../src/routes/auth.ts");
  const { mfaAdminRoutes } = await import("../src/routes/mfa-admin.ts");
  app = Fastify({ trustProxy: true });
  await app.register(fjwt, { secret: "x".repeat(64), sign: { expiresIn: "7d" } });
  app.setErrorHandler(errorHandler);
  await app.register(authRoutes);
  await app.register(mfaAdminRoutes);
  await app.ready();
});

beforeEach(() => {
  fake.reset({
    users: [
      user("u-admin", "super_admin"),
      user("u-admin2", "super_admin"),
      user("u-hr", "hr_manager"),
      user("u-lead", "team_lead"),
      user("u-emp", "employee"),
      user("u-emp2", "employee"),
      { ...user("u-other", "employee"), businessId: "biz-2" },
    ],
    employee_profiles: [],
    login_events: [],
    attendance_records: [],
    employee_login_history: [],
    audit_log: [],
    businesses: [{ id: "biz-1", settings: {} }],
  });
  fake.unique = { attendance_records: ["userId", "workDate"] };
  redisMod.inMemoryLoginLimiter.reset();
  redisMod.inMemoryLoginEmailLimiter.reset();
  userStatus.clearUserStatusCache();
  mfa.clearTotpReplayCache();
  mfa.clearMfaChallenges();
  loginEventsLib.clearLoginEventThrottle();
});

describe("device label parser", () => {
  it("labels common browsers", () => {
    const p = loginEventsLib.parseDeviceLabel;
    expect(p(UA_CHROME_MAC)).toBe("Chrome on macOS");
    expect(p("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(p("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("Edge on Windows");
    expect(p("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Linux");
    expect(p(undefined)).toBeNull();
  });
});

describe("POST /auth/login without 2FA", () => {
  it("returns the session as before plus mfa/profile flags, and records a success event", async () => {
    const res = await login("u-emp@x.test", "correct-password");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(typeof body.token).toBe("string");
    expect(body.mfaRequired).toBeUndefined();
    expect(body.user).toEqual({
      id: "u-emp",
      name: "User u-emp",
      email: "u-emp@x.test",
      role: "employee",
      businessId: "biz-1",
      mfaEnabled: false,
      mustSetupMfa: false,
      profileCompleted: false,
    });
    expect(JSON.stringify(body)).not.toContain("passwordHash");
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      businessId: "biz-1",
      userId: "u-emp",
      emailAttempted: "u-emp@x.test",
      success: true,
      failureReason: null,
      mfaUsed: false,
      deviceLabel: "Chrome on macOS",
    });
    expect(events()[0].ip).toMatch(/^203\.0\.113\./);
    expect(JSON.stringify(events()[0])).not.toContain("correct-password");
    expect(row("u-emp").lastLoginAt).toBeInstanceOf(Date);
  });

  it("profileCompleted is always true for super_admin and hr_manager", async () => {
    for (const id of ["u-admin", "u-hr"]) {
      const res = await login(`${id}@x.test`, "correct-password");
      expect(res.json().user.profileCompleted).toBe(true);
    }
  });

  it("mustSetupMfa is true when HR requires 2FA and it is not enabled yet", async () => {
    row("u-emp").mfaRequired = true;
    const res = await login("u-emp@x.test", "correct-password");
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ mfaEnabled: false, mustSetupMfa: true });
    expect(res.json().token).toBeDefined();
  });

  it("records invalid_credentials for a wrong password and for an unknown email", async () => {
    expect((await login("u-emp@x.test", "nope")).statusCode).toBe(401);
    expect((await login("ghost@x.test", "nope")).statusCode).toBe(401);
    expect(events()).toHaveLength(2);
    expect(events()[0]).toMatchObject({ userId: "u-emp", success: false, failureReason: "invalid_credentials" });
    expect(events()[1]).toMatchObject({ userId: null, emailAttempted: "ghost@x.test", success: false, failureReason: "invalid_credentials" });
    expect(JSON.stringify(events())).not.toContain("nope");
  });

  it("records deactivated", async () => {
    row("u-emp").active = false;
    const res = await login("u-emp@x.test", "correct-password");
    expect(res.statusCode).toBe(403);
    expect(events()[0]).toMatchObject({ success: false, failureReason: "deactivated" });
  });

  it("records rate_limited (throttled to one row per ip+email per minute)", async () => {
    const headers = { "x-forwarded-for": "198.51.100.7" };
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: "POST", url: "/auth/login", headers, payload: { email: "u-emp@x.test", password: "bad" } });
    }
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({ method: "POST", url: "/auth/login", headers, payload: { email: "u-emp@x.test", password: "bad" } });
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe("RATE_LIMITED");
    }
    expect(events().filter((e) => e.failureReason === "rate_limited")).toHaveLength(1);
  });

  it("a failing event insert never breaks login", async () => {
    const original = fake.onSelect;
    const insertSpy = vi.spyOn(fake, "rows");
    insertSpy.mockImplementation(function (this: typeof fake, table: string) {
      if (table === "login_events") throw new Error("boom");
      return (this.tables[table] ??= []);
    });
    try {
      const res = await login("u-emp@x.test", "correct-password");
      expect(res.statusCode).toBe(200);
    } finally {
      insertSpy.mockRestore();
      fake.onSelect = original;
    }
  });
});

/** Enable 2FA for a user through the API; returns the secret and recovery codes. */
async function enableMfaFor(id: string, role: string) {
  const setup = await app.inject({ method: "POST", url: "/auth/2fa/setup", headers: auth(id, role) });
  expect(setup.statusCode).toBe(200);
  const { secret, otpauthUri } = setup.json();
  expect(otpauthUri).toMatch(/^otpauth:\/\/totp\//);
  expect(otpauthUri).toContain("issuer=Knowvya");
  const stored = row(id).mfaSecretEncrypted as string;
  expect(stored).toBeTruthy();
  expect(stored).not.toContain(secret);
  expect(crypto.decrypt(stored)).toBe(secret);
  expect(row(id).mfaEnabled).toBe(false);

  const enable = await app.inject({
    method: "POST",
    url: "/auth/2fa/enable",
    headers: auth(id, role),
    payload: { code: mfa.generateTotp(secret) },
  });
  expect(enable.statusCode).toBe(200);
  const { recoveryCodes } = enable.json() as { recoveryCodes: string[] };
  mfa.clearTotpReplayCache(); // allow the same time step again for the next step of the test
  return { secret: secret as string, recoveryCodes };
}

async function challengeFor(email: string): Promise<string> {
  const res = await login(email, "correct-password");
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ mfaRequired: true, challengeToken: expect.any(String) });
  return res.json().challengeToken;
}

describe("2FA", () => {
  it("setup -> enable -> login -> verify issues a session and records events", async () => {
    const { secret, recoveryCodes } = await enableMfaFor("u-emp", "employee");
    expect(recoveryCodes).toHaveLength(8);
    expect(new Set(recoveryCodes).size).toBe(8);
    expect(row("u-emp").mfaEnabled).toBe(true);
    expect(row("u-emp").mfaRecoveryHashes).toHaveLength(8);
    expect(JSON.stringify(row("u-emp").mfaRecoveryHashes)).not.toContain(recoveryCodes[0]);
    expect(fake.rows("audit_log").some((a) => a.action === "mfa_enabled" && a.targetUserId === "u-emp")).toBe(true);

    const challengeToken = await challengeFor("u-emp@x.test");
    expect(events().at(-1)).toMatchObject({ success: false, failureReason: "mfa_required", userId: "u-emp" });
    expect(fake.rows("employee_login_history")).toHaveLength(0); // no session yet

    const res = await verify({ challengeToken, code: mfa.generateTotp(secret) });
    expect(res.statusCode).toBe(200);
    expect(res.json().token).toBeDefined();
    expect(res.json().user).toMatchObject({ id: "u-emp", mfaEnabled: true, mustSetupMfa: false });
    expect(events().at(-1)).toMatchObject({ success: true, mfaUsed: true, userId: "u-emp" });

    // The session works; the challenge token is single use.
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${res.json().token}` } });
    expect(me.statusCode).toBe(200);
    mfa.clearTotpReplayCache();
    const again = await verify({ challengeToken, code: mfa.generateTotp(secret) });
    expect(again.statusCode).toBe(401);
    expect(again.json().code).toBe("MFA_CHALLENGE_INVALID");
  });

  it("the setup response and /auth/me never expose secrets or hashes after enable", async () => {
    await enableMfaFor("u-emp", "employee");
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: auth("u-emp", "employee") });
    const text = me.body;
    expect(text).not.toContain("mfaSecret");
    expect(text).not.toContain("Recovery");
    expect(text).not.toContain("passwordHash");
    expect(me.json().user.mfaEnabled).toBe(true);
  });

  it("rejects a wrong code with 401 MFA_INVALID_CODE and logs mfa_failed", async () => {
    await enableMfaFor("u-emp", "employee");
    const challengeToken = await challengeFor("u-emp@x.test");
    const res = await verify({ challengeToken, code: "000000" });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("MFA_INVALID_CODE");
    expect(events().at(-1)).toMatchObject({ success: false, failureReason: "mfa_failed", mfaUsed: true });
    expect(JSON.stringify(events())).not.toContain("000000");
  });

  it("rejects a replayed code", async () => {
    const { secret } = await enableMfaFor("u-emp", "employee");
    const code = mfa.generateTotp(secret);
    const first = await verify({ challengeToken: await challengeFor("u-emp@x.test"), code });
    expect(first.statusCode).toBe(200);
    const replay = await verify({ challengeToken: await challengeFor("u-emp@x.test"), code });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe("MFA_INVALID_CODE");
  });

  it("locks the challenge after 5 attempts with 429 MFA_LOCKED", async () => {
    const { secret } = await enableMfaFor("u-emp", "employee");
    const challengeToken = await challengeFor("u-emp@x.test");
    for (let i = 0; i < 5; i++) {
      expect((await verify({ challengeToken, code: "000001" })).statusCode).toBe(401);
    }
    const locked = await verify({ challengeToken, code: mfa.generateTotp(secret) });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe("MFA_LOCKED");
    expect(locked.headers["retry-after"]).toBeDefined();
  });

  it("caps attempts per account across challenges", async () => {
    await enableMfaFor("u-emp", "employee");
    for (let i = 0; i < 5; i++) {
      const challengeToken = await challengeFor("u-emp@x.test");
      expect((await verify({ challengeToken, code: "000001" })).statusCode).toBe(401);
    }
    const res = await verify({ challengeToken: await challengeFor("u-emp@x.test"), code: "000001" });
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe("MFA_LOCKED");
  });

  it("accepts a recovery code exactly once", async () => {
    const { recoveryCodes } = await enableMfaFor("u-emp", "employee");
    const rc = recoveryCodes[3]!;
    const ok = await verify({ challengeToken: await challengeFor("u-emp@x.test"), recoveryCode: rc.toUpperCase() });
    expect(ok.statusCode).toBe(200);
    expect(row("u-emp").mfaRecoveryHashes).toHaveLength(7);
    const reuse = await verify({ challengeToken: await challengeFor("u-emp@x.test"), recoveryCode: rc });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().code).toBe("MFA_INVALID_CODE");
  });

  it("rejects a malformed or expired challenge token", async () => {
    const bad = await verify({ challengeToken: "not-a-jwt", code: "123456" });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().code).toBe("MFA_CHALLENGE_INVALID");
    // A normal session token is not a challenge token.
    const session = await verify({ challengeToken: tokenFor("u-emp", "employee"), code: "123456" });
    expect(session.statusCode).toBe(401);
    expect((await verify({ code: "123456" })).statusCode).toBe(400);
  });

  it("authenticate rejects a challenge token on a normal route", async () => {
    await enableMfaFor("u-emp", "employee");
    const challengeToken = await challengeFor("u-emp@x.test");
    const res = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${challengeToken}` } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("UNAUTHORIZED");

    // Even a token signed with the session key but carrying a purpose claim is rejected.
    const forged = app.jwt.sign({ sub: "u-emp", businessId: "biz-1", role: "employee", name: "x", purpose: "mfa" } as never);
    const res2 = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${forged}` } });
    expect(res2.statusCode).toBe(401);
  });

  it("enable rejects a wrong code and requires setup first", async () => {
    const noSetup = await app.inject({ method: "POST", url: "/auth/2fa/enable", headers: auth("u-emp", "employee"), payload: { code: "123456" } });
    expect(noSetup.statusCode).toBe(400);
    expect(noSetup.json().code).toBe("MFA_SETUP_REQUIRED");
    await app.inject({ method: "POST", url: "/auth/2fa/setup", headers: auth("u-emp", "employee") });
    const wrong = await app.inject({ method: "POST", url: "/auth/2fa/enable", headers: auth("u-emp", "employee"), payload: { code: "000002" } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe("MFA_INVALID_CODE");
    expect(row("u-emp").mfaEnabled).toBe(false);
  });

  it("disable needs password + code; blocked with 403 MFA_REQUIRED when HR requires 2FA", async () => {
    const { secret } = await enableMfaFor("u-emp", "employee");

    row("u-emp").mfaRequired = true;
    const blocked = await app.inject({
      method: "POST",
      url: "/auth/2fa/disable",
      headers: auth("u-emp", "employee"),
      payload: { password: "correct-password", code: mfa.generateTotp(secret) },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("MFA_REQUIRED");
    expect(row("u-emp").mfaEnabled).toBe(true);

    row("u-emp").mfaRequired = false;
    const wrongPw = await app.inject({
      method: "POST",
      url: "/auth/2fa/disable",
      headers: auth("u-emp", "employee"),
      payload: { password: "nope", code: mfa.generateTotp(secret) },
    });
    expect(wrongPw.statusCode).toBe(400);
    expect(wrongPw.json().code).toBe("INVALID_PASSWORD");

    mfa.clearTotpReplayCache();
    const ok = await app.inject({
      method: "POST",
      url: "/auth/2fa/disable",
      headers: auth("u-emp", "employee"),
      payload: { password: "correct-password", code: mfa.generateTotp(secret) },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
    expect(row("u-emp")).toMatchObject({ mfaEnabled: false, mfaSecretEncrypted: null, mfaRecoveryHashes: [] });

    // Back to a plain login.
    const res = await login("u-emp@x.test", "correct-password");
    expect(res.json().token).toBeDefined();
  });
});

describe("HR 2FA controls (/users/:id/mfa)", () => {
  const patch = (actor: [string, string], target: string, required: boolean) =>
    app.inject({ method: "PATCH", url: `/users/${target}/mfa`, headers: auth(...actor), payload: { required } });
  const reset = (actor: [string, string], target: string) =>
    app.inject({ method: "POST", url: `/users/${target}/mfa/reset`, headers: auth(...actor) });

  it("RBAC matrix", async () => {
    const cases: Array<[[string, string], string, number]> = [
      [["u-admin", "super_admin"], "u-emp", 200],
      [["u-admin", "super_admin"], "u-hr", 200],
      [["u-admin", "super_admin"], "u-admin2", 200],
      [["u-hr", "hr_manager"], "u-emp", 200],
      [["u-hr", "hr_manager"], "u-lead", 200],
      [["u-hr", "hr_manager"], "u-admin", 403],
      [["u-lead", "team_lead"], "u-emp", 403],
      [["u-emp", "employee"], "u-emp2", 403],
      [["u-emp", "employee"], "u-emp", 403],
      [["u-hr", "hr_manager"], "u-other", 404],
      [["u-hr", "hr_manager"], "missing", 404],
    ];
    for (const [actor, target, status] of cases) {
      expect((await patch(actor, target, true)).statusCode, `PATCH ${actor[1]} -> ${target}`).toBe(status);
      expect((await reset(actor, target)).statusCode, `reset ${actor[1]} -> ${target}`).toBe(status);
    }
  });

  it("PATCH sets mfa_required and audits old/new", async () => {
    const res = await patch(["u-hr", "hr_manager"], "u-emp", true);
    expect(res.json()).toEqual({ user: { id: "u-emp", mfaEnabled: false, mfaRequired: true, mustSetupMfa: true } });
    expect(row("u-emp").mfaRequired).toBe(true);
    expect(fake.rows("audit_log")).toContainEqual(
      expect.objectContaining({ action: "mfa_required_changed", targetUserId: "u-emp", actorId: "u-hr", details: { old: false, new: true } }),
    );
    expect((await patch(["u-hr", "hr_manager"], "u-emp", "yes" as never)).statusCode).toBe(400);
  });

  it("reset clears the user's 2FA and audits", async () => {
    await enableMfaFor("u-emp", "employee");
    const res = await reset(["u-hr", "hr_manager"], "u-emp");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, user: { id: "u-emp", mfaEnabled: false } });
    expect(row("u-emp")).toMatchObject({ mfaEnabled: false, mfaSecretEncrypted: null, mfaRecoveryHashes: [] });
    expect(fake.rows("audit_log").some((a) => a.action === "mfa_reset" && a.targetUserId === "u-emp")).toBe(true);
    expect(JSON.stringify(res.json())).not.toMatch(/secret|hash/i);
  });
});
