import Fastify from "fastify";
import fjwt from "@fastify/jwt";
import argon2 from "argon2";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, matches } from "./fakeDb.ts";

applyTestEnv({ UPSTASH_REDIS_URL: "", UPSTASH_REDIS_TOKEN: "" });

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

let app: ReturnType<typeof Fastify>;
let hash: string;
let att: typeof import("../src/lib/attendanceFromLogin.ts");
let presence: typeof import("../src/lib/presence.ts");
let redisMod: typeof import("../src/lib/redis.ts");
let userStatus: typeof import("../src/lib/userStatus.ts");

const user = (id: string, role: string, businessId = "biz-1") => ({
  id,
  businessId,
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
});

const auth = (id: string, role: string, businessId = "biz-1") => ({
  authorization: `Bearer ${app.jwt.sign({ sub: id, businessId, role: role as never, name: id })}`,
});
const HR = auth.bind(null, "u-hr", "hr_manager");
const attendanceRows = () => fake.rows("attendance_records");
const setSettings = (attendance: Record<string, unknown>) => {
  fake.rows("businesses")[0]!.settings = { attendance };
};

beforeAll(async () => {
  hash = await argon2.hash("correct-password", { type: argon2.argon2id });
  att = await import("../src/lib/attendanceFromLogin.ts");
  presence = await import("../src/lib/presence.ts");
  redisMod = await import("../src/lib/redis.ts");
  userStatus = await import("../src/lib/userStatus.ts");
  const { errorHandler } = await import("../src/lib/errors.ts");
  const { authRoutes } = await import("../src/routes/auth.ts");
  const { settingsWorkforceRoutes } = await import("../src/routes/settings-workforce.ts");
  const { loginEventRoutes } = await import("../src/routes/login-events.ts");
  app = Fastify({ trustProxy: true });
  await app.register(fjwt, { secret: "x".repeat(64) });
  app.setErrorHandler(errorHandler);
  await app.register(authRoutes);
  await app.register(settingsWorkforceRoutes);
  await app.register(loginEventRoutes);
  await app.ready();
});

beforeEach(() => {
  fake.reset({
    users: [
      user("u-admin", "super_admin"),
      user("u-hr", "hr_manager"),
      user("u-lead", "team_lead"),
      user("u-emp", "employee"),
      user("u-x", "employee", "biz-2"),
    ],
    businesses: [{ id: "biz-1", settings: {} }, { id: "biz-2", settings: {} }],
    attendance_records: [],
    login_events: [],
    employee_profiles: [],
    employee_login_history: [],
    audit_log: [],
  });
  fake.unique = { attendance_records: ["userId", "workDate"] };
  // count(*) aggregates are not evaluated by the fake: answer them here.
  fake.onSelect = (q) =>
    q.fields && "count" in q.fields
      ? [{ count: fake.rows(q.table).filter((r) => matches(q.table, r, q.where)).length }]
      : undefined;
  redisMod.inMemoryLoginLimiter.reset();
  redisMod.inMemoryLoginEmailLimiter.reset();
  userStatus.clearUserStatusCache();
});

// 2026-12-14 is a Monday, 2026-12-19 a Saturday, 2026-12-20 a Sunday. IST = UTC+05:30.
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

describe("attendance from login (pure decision)", () => {
  const s = () => ({ ...att.ATTENDANCE_DEFAULTS });

  it("present up to the cut-off, late after it (minute precision)", () => {
    expect(att.decideLoginAttendance(ist("2026-12-14", "09:30"), s())).toEqual({
      workDate: "2026-12-14",
      isWorkingDay: true,
      status: "present",
      lateByMinutes: null,
    });
    expect(att.decideLoginAttendance(new Date("2026-12-14T04:00:59Z"), s()).status).toBe("present"); // 09:30:59
    expect(att.decideLoginAttendance(ist("2026-12-14", "09:31"), s())).toMatchObject({ status: "late", lateByMinutes: 1 });
    expect(att.decideLoginAttendance(ist("2026-12-14", "10:15"), s())).toMatchObject({ status: "late", lateByMinutes: 45 });
  });

  it("grace minutes extend the cut-off; lateBy is measured from shiftStart", () => {
    const g = { ...s(), lateGraceMinutes: 10 };
    expect(att.decideLoginAttendance(ist("2026-12-14", "09:40"), g).status).toBe("present");
    expect(att.decideLoginAttendance(ist("2026-12-14", "09:41"), g)).toMatchObject({ status: "late", lateByMinutes: 11 });
  });

  it("working days and timezone boundary", () => {
    expect(att.decideLoginAttendance(ist("2026-12-20", "09:00"), s()).isWorkingDay).toBe(false); // Sunday
    expect(att.decideLoginAttendance(ist("2026-12-19", "09:00"), s()).isWorkingDay).toBe(true); // Saturday
    // 18:45 UTC on Dec 18 is 00:15 IST on Dec 19.
    const at = new Date("2026-12-18T18:45:00Z");
    expect(att.decideLoginAttendance(at, s())).toMatchObject({ workDate: "2026-12-19", status: "present" });
    expect(att.decideLoginAttendance(at, { ...s(), timezone: "UTC" })).toMatchObject({
      workDate: "2026-12-18",
      status: "late",
      lateByMinutes: 18 * 60 + 45 - 570,
    });
  });

  it("reads stored settings over defaults, ignoring invalid fields", () => {
    expect(att.readAttendanceSettings({})).toEqual(att.ATTENDANCE_DEFAULTS);
    expect(
      att.readAttendanceSettings({ attendance: { shiftStart: "10:00", lateGraceMinutes: 999, workingDays: [5, 1], timezone: "Nope/Zone" } }),
    ).toEqual({ ...att.ATTENDANCE_DEFAULTS, shiftStart: "10:00", workingDays: [1, 5] });
  });
});

describe("recordAttendanceFromLogin", () => {
  it("creates a late row with source 'login'", async () => {
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "09:47"))).toBe("created");
    expect(attendanceRows()).toEqual([
      expect.objectContaining({
        userId: "u-emp",
        businessId: "biz-1",
        workDate: "2026-12-14",
        status: "late",
        lateByMinutes: 17,
        source: "login",
        checkInAt: ist("2026-12-14", "09:47"),
      }),
    ]);
  });

  it("creates a present row with null lateBy", async () => {
    await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "09:05"));
    expect(attendanceRows()[0]).toMatchObject({ status: "present", lateByMinutes: null, source: "login" });
  });

  it("skips non-working days and disabled auto-attendance", async () => {
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-20", "09:05"))).toBe("non_working_day");
    setSettings({ autoAttendanceFromLogin: false });
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "09:05"))).toBe("disabled");
    expect(attendanceRows()).toHaveLength(0);
  });

  it("uses custom cut-off and working days", async () => {
    setSettings({ shiftStart: "10:00", workingDays: [0] });
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-20", "09:50"))).toBe("created");
    expect(attendanceRows()[0]).toMatchObject({ workDate: "2026-12-20", status: "present" });
    expect(await att.recordAttendanceFromLogin("u-lead", "biz-1", ist("2026-12-14", "09:50"))).toBe("non_working_day");
  });

  it("never overwrites an existing row (manual or earlier login)", async () => {
    fake.rows("attendance_records").push({
      id: "manual-1",
      userId: "u-emp",
      businessId: "biz-1",
      workDate: "2026-12-14",
      status: "present",
      source: "manual",
      lateByMinutes: null,
      checkInAt: ist("2026-12-14", "08:55"),
    });
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "11:00"))).toBe("exists");
    expect(attendanceRows()).toHaveLength(1);
    expect(attendanceRows()[0]).toMatchObject({ id: "manual-1", status: "present", source: "manual" });
    expect(fake.queries.some((q) => q.table === "attendance_records" && q.op === "update")).toBe(false);
  });

  it("a concurrent insert that wins the race is left alone (ON CONFLICT DO NOTHING)", async () => {
    fake.rows("attendance_records").push({ id: "race", userId: "u-emp", businessId: "biz-1", workDate: "2026-12-14", status: "present" });
    const base = fake.onSelect;
    fake.onSelect = (q) => (q.table === "attendance_records" ? [] : base(q)); // pre-check misses it
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "11:00"))).toBe("exists");
    expect(attendanceRows()).toHaveLength(1);
  });

  it("timezone boundary: a login just after local midnight belongs to the new local day", async () => {
    await att.recordAttendanceFromLogin("u-emp", "biz-1", new Date("2026-12-18T18:45:00Z"));
    expect(attendanceRows()[0]).toMatchObject({ workDate: "2026-12-19", status: "present" });
  });

  it("swallows errors", async () => {
    fake.onSelect = () => {
      throw new Error("db down");
    };
    expect(await att.recordAttendanceFromLogin("u-emp", "biz-1", ist("2026-12-14", "09:05"))).toBe("error");
  });
});

describe("login creates attendance", () => {
  const login = (email: string) =>
    app.inject({ method: "POST", url: "/auth/login", headers: { "x-forwarded-for": `192.0.2.${Math.floor(Math.random() * 250)}` }, payload: { email, password: "correct-password" } });

  it("first successful login of the day creates one row; later logins do not change it", async () => {
    // Every day is a working day and any time after 00:00 UTC is late.
    setSettings({ workingDays: [0, 1, 2, 3, 4, 5, 6], timezone: "UTC", shiftStart: "00:00" });
    expect((await login("u-emp@x.test")).statusCode).toBe(200);
    expect(attendanceRows()).toHaveLength(1);
    expect(attendanceRows()[0]).toMatchObject({ userId: "u-emp", source: "login", workDate: new Date().toISOString().slice(0, 10) });
    const first = { ...attendanceRows()[0] };
    expect((await login("u-emp@x.test")).statusCode).toBe(200);
    expect(attendanceRows()).toHaveLength(1);
    expect(attendanceRows()[0]).toEqual(first);
  });

  it("failed logins never create attendance; attendance failure never fails login", async () => {
    setSettings({ workingDays: [0, 1, 2, 3, 4, 5, 6] });
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "u-emp@x.test", password: "bad" } });
    expect(attendanceRows()).toHaveLength(0);

    const base = fake.onSelect;
    fake.onSelect = (q) => {
      if (q.table === "businesses") throw new Error("settings unavailable");
      return base(q);
    };
    expect((await login("u-lead@x.test")).statusCode).toBe(200);
  });
});

describe("GET/PUT /settings/attendance", () => {
  it("HR+ only", async () => {
    for (const [id, role, status] of [
      ["u-admin", "super_admin", 200],
      ["u-hr", "hr_manager", 200],
      ["u-lead", "team_lead", 403],
      ["u-emp", "employee", 403],
    ] as const) {
      expect((await app.inject({ method: "GET", url: "/settings/attendance", headers: auth(id, role) })).statusCode).toBe(status);
      expect(
        (await app.inject({ method: "PUT", url: "/settings/attendance", headers: auth(id, role), payload: { lateGraceMinutes: 5 } })).statusCode,
      ).toBe(status);
    }
    expect((await app.inject({ method: "GET", url: "/settings/attendance" })).statusCode).toBe(401);
  });

  it("GET returns effective settings with defaults", async () => {
    const res = await app.inject({ method: "GET", url: "/settings/attendance", headers: HR() });
    expect(res.json()).toEqual({
      autoAttendanceFromLogin: true,
      shiftStart: "09:30",
      lateGraceMinutes: 0,
      workingDays: [1, 2, 3, 4, 5, 6],
      timezone: "Asia/Kolkata",
    });
  });

  it("PUT merges, persists only the attendance key and audits old/new", async () => {
    setSettings({ shiftStart: "09:15" });
    const res = await app.inject({
      method: "PUT",
      url: "/settings/attendance",
      headers: HR(),
      payload: { shiftStart: "10:00", workingDays: [5, 1, 2], lateGraceMinutes: 15 },
    });
    expect(res.statusCode).toBe(200);
    const expected = { ...att.ATTENDANCE_DEFAULTS, shiftStart: "10:00", workingDays: [1, 2, 5], lateGraceMinutes: 15 };
    expect(res.json()).toEqual(expected);
    const update = fake.queries.find((q) => q.op === "update" && q.table === "businesses");
    expect(update).toBeDefined();
    const audit = fake.rows("audit_log")[0];
    expect(audit).toMatchObject({
      businessId: "biz-1",
      actorId: "u-hr",
      actorType: "hr_manager",
      action: "settings_attendance_updated",
      details: { old: { ...att.ATTENDANCE_DEFAULTS, shiftStart: "09:15" }, new: expected },
    });
  });

  it("PUT validates input", async () => {
    for (const payload of [
      {},
      { shiftStart: "9:30" },
      { shiftStart: "24:00" },
      { lateGraceMinutes: 121 },
      { lateGraceMinutes: -1 },
      { lateGraceMinutes: 1.5 },
      { workingDays: [7] },
      { workingDays: [1, 1] },
      { timezone: "Mars/Olympus" },
      { autoAttendanceFromLogin: "yes" },
      { somethingElse: true },
    ]) {
      const res = await app.inject({ method: "PUT", url: "/settings/attendance", headers: HR(), payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().code).toBe("VALIDATION_ERROR");
    }
    expect(fake.rows("audit_log")).toHaveLength(0);
  });
});

describe("login events API", () => {
  const now = () => new Date();
  const todayKey = () => presence.localDateKey(now(), "Asia/Kolkata");
  const todayStart = () => presence.localDayRange(todayKey(), "Asia/Kolkata").start.getTime();
  let seq = 0;
  const ev = (o: Record<string, unknown>) => ({
    id: `ev-${++seq}`,
    businessId: "biz-1",
    userId: null,
    emailAttempted: "someone@x.test",
    success: true,
    failureReason: null,
    mfaUsed: false,
    ip: "10.0.0.1",
    userAgent: "UA-RAW-SHOULD-NOT-LEAK",
    deviceLabel: "Chrome on macOS",
    createdAt: new Date(),
    ...o,
  });

  beforeEach(() => {
    const start = todayStart();
    const t = (ms: number) => new Date(ms);
    fake.rows("login_events").push(
      // u-emp: known combo from yesterday, logs in again today from it
      ev({ userId: "u-emp", emailAttempted: "u-emp@x.test", createdAt: t(start - 2 * 3600_000) }),
      ev({ userId: "u-emp", emailAttempted: "u-emp@x.test", createdAt: t(start + 1000) }),
      ev({ userId: "u-emp", emailAttempted: "u-emp@x.test", createdAt: t(start + 5000) }),
      // u-emp failures: 2 count, mfa_required does not, 30h-old does not
      ev({ userId: "u-emp", success: false, failureReason: "invalid_credentials", createdAt: t(now().getTime() - 3600_000) }),
      ev({ userId: "u-emp", success: false, failureReason: "mfa_failed", createdAt: t(now().getTime() - 2 * 3600_000) }),
      ev({ userId: "u-emp", success: false, failureReason: "mfa_required", createdAt: t(now().getTime() - 2 * 3600_000) }),
      ev({ userId: "u-emp", success: false, failureReason: "invalid_credentials", createdAt: t(now().getTime() - 30 * 3600_000) }),
      // u-lead: new device today
      ev({ userId: "u-lead", deviceLabel: "Chrome on Windows", ip: "10.0.0.9", createdAt: t(start - 26 * 3600_000) }),
      ev({ userId: "u-lead", deviceLabel: "Safari on iOS", ip: "49.37.1.2", createdAt: t(start + 2000) }),
      // unknown email, and another business
      ev({ userId: null, emailAttempted: "ghost@x.test", success: false, failureReason: "invalid_credentials", createdAt: t(start + 3000) }),
      ev({ userId: "u-x", businessId: "biz-2", createdAt: t(start + 1000) }),
    );
    fake.rows("attendance_records").push(
      { id: "a1", userId: "u-emp", businessId: "biz-1", workDate: todayKey(), status: "late", lateByMinutes: 15, source: "login" },
      { id: "a2", userId: "u-lead", businessId: "biz-1", workDate: todayKey(), status: "present", lateByMinutes: null, source: "manual" },
    );
  });

  it("RBAC: list and summary are HR+ only; /me is any signed-in user", async () => {
    for (const url of ["/login-events", "/login-events/summary"]) {
      expect((await app.inject({ method: "GET", url, headers: auth("u-admin", "super_admin") })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url, headers: HR() })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url, headers: auth("u-lead", "team_lead") })).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url, headers: auth("u-emp", "employee") })).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
    expect((await app.inject({ method: "GET", url: "/login-events/me", headers: auth("u-emp", "employee") })).statusCode).toBe(200);
  });

  it("GET /login-events lists business events with names and filters", async () => {
    const res = await app.inject({ method: "GET", url: "/login-events", headers: HR() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(10);
    expect(body.events).toHaveLength(10);
    expect(body.events.every((e: { id: string }) => e.id !== "ev-11")).toBe(true); // other business excluded
    expect(Object.keys(body.events[0]).sort()).toEqual(
      ["id", "userId", "userName", "emailAttempted", "success", "failureReason", "mfaUsed", "ip", "deviceLabel", "createdAt"].sort(),
    );
    expect(res.body).not.toContain("UA-RAW-SHOULD-NOT-LEAK");
    const ghost = body.events.find((e: { emailAttempted: string }) => e.emailAttempted === "ghost@x.test");
    expect(ghost).toMatchObject({ userId: null, userName: null, success: false, failureReason: "invalid_credentials" });
    expect(body.events.find((e: { userId: string }) => e.userId === "u-lead").userName).toBe("User u-lead");

    const failed = await app.inject({ method: "GET", url: "/login-events?success=false&userId=u-emp", headers: HR() });
    expect(failed.json().total).toBe(4);
    expect(failed.json().events.every((e: { success: boolean }) => !e.success)).toBe(true);

    const fromToday = await app.inject({ method: "GET", url: `/login-events?from=${todayKey()}`, headers: HR() });
    expect(fromToday.json().events.every((e: { createdAt: string }) => Date.parse(e.createdAt) >= todayStart())).toBe(true);

    const paged = await app.inject({ method: "GET", url: "/login-events?limit=3&page=2", headers: HR() });
    expect(paged.json().events).toHaveLength(3);
    expect(paged.json().total).toBe(10);

    for (const q of ["limit=101", "page=0", "from=yesterday", "success=maybe"]) {
      expect((await app.inject({ method: "GET", url: `/login-events?${q}`, headers: HR() })).statusCode, q).toBe(400);
    }
  });

  it("GET /login-events/summary computes today's figures per active user", async () => {
    const res = await app.inject({ method: "GET", url: "/login-events/summary", headers: HR() });
    expect(res.statusCode).toBe(200);
    const users = res.json().users as Array<Record<string, unknown>>;
    expect(users.map((u) => u.userId).sort()).toEqual(["u-admin", "u-emp", "u-hr", "u-lead"]);
    const emp = users.find((u) => u.userId === "u-emp")!;
    expect(Object.keys(emp).sort()).toEqual(
      ["userId", "name", "role", "lastLoginAt", "firstLoginToday", "lateToday", "lateByMinutes", "failed24h", "newDeviceToday"].sort(),
    );
    expect(emp).toMatchObject({
      name: "User u-emp",
      role: "employee",
      firstLoginToday: new Date(todayStart() + 1000).toISOString(),
      lateToday: true,
      lateByMinutes: 15,
      failed24h: 2,
      newDeviceToday: false,
    });
    expect(users.find((u) => u.userId === "u-lead")).toMatchObject({
      firstLoginToday: new Date(todayStart() + 2000).toISOString(),
      lateToday: false,
      lateByMinutes: null,
      failed24h: 0,
      newDeviceToday: true,
    });
    expect(users.find((u) => u.userId === "u-hr")).toMatchObject({ firstLoginToday: null, newDeviceToday: false, lateToday: false });
  });

  it("GET /login-events/me returns only own events, first login today and today's attendance", async () => {
    const res = await app.inject({ method: "GET", url: "/login-events/me", headers: auth("u-emp", "employee") });
    const body = res.json();
    expect(body.events.length).toBeGreaterThan(0);
    expect(body.events.every((e: { userId: string }) => e.userId === "u-emp")).toBe(true);
    expect(body.firstLoginToday).toBe(new Date(todayStart() + 1000).toISOString());
    expect(body.attendanceToday).toEqual({ status: "late", lateByMinutes: 15, source: "login" });

    const hr = await app.inject({ method: "GET", url: "/login-events/me", headers: HR() });
    expect(hr.json()).toEqual({ events: [], firstLoginToday: null, attendanceToday: null });
  });
});
