import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render, type FakeQuery } from "./fakeDb.ts";

applyTestEnv();

vi.mock("../src/realtime/events.ts", () => ({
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

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

// Fri 2026-10-02 13:30 IST
const NOW = new Date("2026-10-02T08:00:00.000Z");
const FROM = "2026-09-30T18:30:00.000Z"; // Oct 1 IST
const TO = "2026-10-03T18:29:59.999Z"; // Oct 3 IST

interface Data {
  settings: Record<string, unknown> | undefined;
  activeUsers: Array<{ id: string; name: string; mfaEnabled: boolean }>;
  presence: Array<{ userId: string; lastHeartbeatAt: Date | null; lastActivityAt: Date | null }>;
  profiles: Array<Record<string, unknown>>;
  attendance: Array<{ date: string; status: string; n: number }>;
  firstLogins: Array<{ userId: string; minutes: number }>;
  failed: number;
  topLate: Array<{ userId: string; name: string; lateCount: number }>;
}

let data: Data;

const emptyData = (): Data => ({
  settings: undefined,
  activeUsers: [],
  presence: [],
  profiles: [],
  attendance: [],
  firstLogins: [],
  failed: 0,
  topLate: [],
});

const full = {
  phone: "9876543210",
  dateOfBirth: "1995-01-01",
  gender: "female",
  addressLine: "12 MG Road",
  city: "Coimbatore",
  state: "Tamil Nadu",
  pincode: "641001",
  emergencyContactName: "Mom",
  emergencyContactPhone: "9876500000",
  emergencyContactRelation: "mother",
  designation: "Recruiter",
  joiningDate: "2025-01-01",
};

function answer(q: FakeQuery): any[] | undefined {
  if (q.op !== "select" || !q.fields) return undefined;
  const f = q.fields;
  switch (q.table) {
    case "businesses":
      return "settings" in f ? (data.settings ? [{ settings: data.settings }] : []) : undefined;
    case "users":
      return "mfaEnabled" in f ? data.activeUsers : undefined;
    case "user_presence":
      return data.presence;
    case "employee_profiles":
      return data.profiles;
    case "attendance_records":
      if ("n" in f) return data.attendance;
      if ("lateCount" in f) return data.topLate;
      return undefined;
    case "login_events":
      if ("minutes" in f) return data.firstLogins;
      if ("failed" in f) return [{ failed: data.failed }];
      return undefined;
    default:
      return undefined;
  }
}

let app: any;
let adminToken: string;
let staffToken: string;

beforeAll(async () => {
  const { buildServer } = await import("../src/index.ts");
  app = await buildServer();
  await app.ready();
  adminToken = app.jwt.sign({ sub: "admin-1", businessId: "biz-1", role: "super_admin", name: "Asha" });
  staffToken = app.jwt.sign({ sub: "staff-1", businessId: "biz-1", role: "employee", name: "Priya" });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fake.reset();
  data = emptyData();
  fake.onSelect = answer;
});

afterEach(() => {
  vi.useRealTimers();
});

const get = (token = adminToken) =>
  app.inject({ method: "GET", url: `/analytics?from=${FROM}&to=${TO}`, headers: { authorization: `Bearer ${token}` } });

const live = async () => (await get()).json().workforceLive;

describe("GET /analytics workforceLive", () => {
  it("is zero/empty-safe when every table is empty", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.workforceLive).toEqual({
      presence: { online: 0, idle: 0, offline: 0 },
      attendanceToday: { present: 0, late: 0, absent: 0, total: 0, attendanceRate: 0 },
      lateTrend: [
        { date: "2026-09-26", present: 0, late: 0 },
        { date: "2026-09-27", present: 0, late: 0 },
        { date: "2026-09-28", present: 0, late: 0 },
        { date: "2026-09-29", present: 0, late: 0 },
        { date: "2026-09-30", present: 0, late: 0 },
        { date: "2026-10-01", present: 0, late: 0 },
        { date: "2026-10-02", present: 0, late: 0 },
      ],
      avgFirstLoginTime: null,
      profileCompletionAvg: 0,
      mfaAdoption: { enabled: 0, total: 0, percent: 0 },
      failedLogins24h: 0,
      topLate: [],
    });
    // existing fields are untouched
    for (const key of ["leadPipeline", "workforce", "taskSummary", "leads", "trends"]) {
      expect(body).toHaveProperty(key);
    }
  });

  it("keeps the existing HR+ role gate", async () => {
    const hrToken = app.jwt.sign({ sub: "hr-1", businessId: "biz-1", role: "hr_manager", name: "Hema" });
    expect((await get(hrToken)).statusCode).toBe(200);
    expect((await get(staffToken)).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/analytics" })).statusCode).toBe(401);
  });

  it("derives presence from timestamps and counts users without a row as offline", async () => {
    data.activeUsers = ["a", "b", "c", "d", "e"].map((id) => ({ id, name: id, mfaEnabled: false }));
    const ago = (ms: number) => new Date(NOW.getTime() - ms);
    data.presence = [
      { userId: "a", lastHeartbeatAt: ago(30_000), lastActivityAt: ago(60_000) }, // online
      { userId: "b", lastHeartbeatAt: ago(30_000), lastActivityAt: ago(10 * 60_000) }, // idle (default 5 min)
      { userId: "c", lastHeartbeatAt: ago(3 * 60_000), lastActivityAt: ago(60_000) }, // stale heartbeat
      { userId: "d", lastHeartbeatAt: null, lastActivityAt: null }, // never
      { userId: "ghost", lastHeartbeatAt: ago(1000), lastActivityAt: ago(1000) }, // not an active user
    ];
    // user "e" has no presence row at all
    expect((await live()).presence).toEqual({ online: 1, idle: 1, offline: 3 });
  });

  it("uses presence.idleMinutes from the business settings", async () => {
    data.settings = { presence: { enabled: true, idleMinutes: 15 } };
    data.activeUsers = [{ id: "b", name: "B", mfaEnabled: false }];
    data.presence = [
      { userId: "b", lastHeartbeatAt: new Date(NOW.getTime() - 30_000), lastActivityAt: new Date(NOW.getTime() - 10 * 60_000) },
    ];
    expect((await live()).presence).toEqual({ online: 1, idle: 0, offline: 0 });
  });

  it("computes attendanceToday and attendanceRate over active employees on a working day", async () => {
    data.activeUsers = ["a", "b", "c", "d"].map((id) => ({ id, name: id, mfaEnabled: false }));
    data.attendance = [
      { date: "2026-10-02", status: "present", n: 2 },
      { date: "2026-10-02", status: "late", n: 1 },
    ];
    expect((await live()).attendanceToday).toEqual({ present: 2, late: 1, absent: 1, total: 4, attendanceRate: 75 });
  });

  it("reports no absentees on a non-working day (custom workingDays excludes Friday)", async () => {
    data.activeUsers = ["a", "b"].map((id) => ({ id, name: id, mfaEnabled: false }));
    // Friday removed from the working days
    data.settings = { attendance: { workingDays: [1, 2, 3, 4, 6] } };
    const body = await live();
    expect(body.attendanceToday).toEqual({ present: 0, late: 0, absent: 0, total: 2, attendanceRate: 0 });
  });

  it("builds a 7-day late trend of local dates, zero-filled", async () => {
    data.activeUsers = [{ id: "a", name: "A", mfaEnabled: false }];
    data.attendance = [
      { date: "2026-09-28", status: "late", n: 2 },
      { date: "2026-09-28", status: "present", n: 3 },
      { date: "2026-10-01", status: "present", n: 5 },
      { date: "2026-10-02", status: "late", n: 1 },
    ];
    const trend = (await live()).lateTrend;
    expect(trend).toHaveLength(7);
    expect(trend[0].date).toBe("2026-09-26");
    expect(trend[6].date).toBe("2026-10-02");
    expect(trend.find((d: any) => d.date === "2026-09-28")).toEqual({ date: "2026-09-28", present: 3, late: 2 });
    expect(trend.find((d: any) => d.date === "2026-10-01")).toEqual({ date: "2026-10-01", present: 5, late: 0 });
    expect(trend[6]).toEqual({ date: "2026-10-02", present: 0, late: 1 });
  });

  it("averages each user's first login today as HH:mm (local) and is null with no logins", async () => {
    data.firstLogins = [
      { userId: "a", minutes: 9 * 60 + 10 }, // 09:10
      { userId: "b", minutes: 9 * 60 + 50 }, // 09:50
    ];
    expect((await live()).avgFirstLoginTime).toBe("09:30");
    data.firstLogins = [];
    expect((await live()).avgFirstLoginTime).toBeNull();
  });

  it("computes profile completion over active users (missing profile = 0%) and 2FA adoption", async () => {
    data.activeUsers = [
      { id: "a", name: "A", mfaEnabled: true },
      { id: "b", name: "B", mfaEnabled: false },
      { id: "c", name: "C", mfaEnabled: false },
    ];
    data.profiles = [
      { userId: "a", ...full }, // 100
      { userId: "b", ...full, city: null, state: "", pincode: null, designation: null, joiningDate: null, gender: null }, // 6/12 = 50
      { userId: "retired", ...full }, // inactive user, ignored
    ];
    const body = await live();
    expect(body.profileCompletionAvg).toBe(50); // (100 + 50 + 0) / 3
    expect(body.mfaAdoption).toEqual({ enabled: 1, total: 3, percent: 33 });
  });

  it("returns failedLogins24h and top-3 late arrivals in query order", async () => {
    data.failed = 7;
    data.topLate = [
      { userId: "u1", name: "Anita", lateCount: 4 },
      { userId: "u2", name: "Bala", lateCount: 4 },
      { userId: "u3", name: "Chitra", lateCount: 2 },
    ];
    const body = await live();
    expect(body.failedLogins24h).toBe(7);
    expect(body.topLate).toEqual(data.topLate);

    const q = fake.queries.find((x) => x.table === "attendance_records" && x.fields && "lateCount" in x.fields)!;
    expect(q.limit).toBe(3);
    const orderSql = q.orderBy.map((o) => render(o).sql).join(" | ");
    // count desc first, then name asc (tie-break)
    expect(orderSql).toMatch(/count\(\*\)::int.* desc.*"users"\."name" asc/i);
    const where = render(q.where);
    expect(where.sql).toContain('"attendance_records"."status" = $');
    // range maps to local dates 2026-10-01 .. 2026-10-03
    expect(where.params).toEqual(expect.arrayContaining(["2026-10-01", "2026-10-03", "late"]));
  });

  it("scopes every query to the caller's business", async () => {
    await get();
    const tables = ["businesses", "users", "user_presence", "employee_profiles", "attendance_records", "login_events"];
    for (const table of tables) {
      const qs = fake.queries.filter(
        (q) =>
          q.op === "select" &&
          q.table === table &&
          q.fields &&
          ["settings", "mfaEnabled", "lastHeartbeatAt", "phone", "n", "lateCount", "minutes", "failed"].some((k) => k in q.fields!),
      );
      expect(qs.length, table).toBeGreaterThan(0);
      for (const q of qs) {
        expect(render(q.where).params, `${table} where`).toContain("biz-1");
      }
    }
  });

  it("uses ISO strings with ::timestamptz casts for the 24h failed-login window", async () => {
    await get();
    const q = fake.queries.find((x) => x.table === "login_events" && x.fields && "failed" in x.fields)!;
    const { sql, params } = render(q.where);
    expect(sql).toContain("::timestamptz");
    expect(params).toContain(new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString());
    expect(params.some((p) => p instanceof Date)).toBe(false);
  });
});

describe("workforceLive helpers", () => {
  it("date helpers and presence rule agree with lib/presence + lib/profile", async () => {
    const { shiftDateKey, formatMinutes, weekdayOfKey, getWorkingDays } = await import("../src/lib/workforceLive.ts");
    const { deriveStatus, localDateKey } = await import("../src/lib/presence.ts");
    const now = new Date("2026-10-02T08:00:00Z");
    const t = (s: number) => new Date(now.getTime() - s * 1000);
    const st = { enabled: true, idleMinutes: 5 };
    expect(deriveStatus(now, { lastHeartbeatAt: t(119), lastActivityAt: t(299) }, st)).toBe("online");
    expect(deriveStatus(now, { lastHeartbeatAt: t(119), lastActivityAt: t(301) }, st)).toBe("idle");
    expect(deriveStatus(now, { lastHeartbeatAt: t(120), lastActivityAt: t(1) }, st)).toBe("offline");
    expect(localDateKey(new Date("2026-10-02T23:30:00Z"), "Asia/Kolkata")).toBe("2026-10-03");
    expect(shiftDateKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(weekdayOfKey("2026-10-02")).toBe(5);
    expect(formatMinutes(9 * 60 + 5)).toBe("09:05");
    expect(getWorkingDays({})).toEqual([1, 2, 3, 4, 5, 6]);
    expect(getWorkingDays({ attendance: { workingDays: [1, 9, 3] } })).toEqual([1, 3]);
  });
});
