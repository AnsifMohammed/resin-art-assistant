import Fastify from "fastify";
import fjwt from "@fastify/jwt";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake } from "./fakeDb.ts";

applyTestEnv();

vi.mock("../src/realtime/events.ts", () => ({ disconnectUserEverywhere: vi.fn() }));
vi.mock("../src/services/email.ts", () => ({ sendStaffWelcome: vi.fn() }));
vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
  invalidateUserStatus: () => {},
}));
vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

let app: ReturnType<typeof Fastify>;
const tokens: Record<string, string> = {};

const COMPLETE = {
  phone: "9847012345",
  dateOfBirth: "1995-04-12",
  gender: "female",
  addressLine: "12 MG Road",
  city: "Kochi",
  state: "Kerala",
  pincode: "682016",
  emergencyContactName: "Suresh Menon",
  emergencyContactPhone: "+91 98470 54321",
  emergencyContactRelation: "Father",
  designation: "Recruiter",
  joiningDate: "2025-01-06",
};

const user = (id: string, role: string, businessId = "biz-1") => ({
  id,
  businessId,
  name: `User ${id}`,
  email: `${id}@x.test`,
  role,
  active: true,
  managerId: null,
  lastLoginAt: null,
  mfaEnabled: false,
  mfaRequired: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

beforeAll(async () => {
  const { errorHandler } = await import("../src/lib/errors.ts");
  const { profileRoutes } = await import("../src/routes/profile.ts");
  const { userRoutes } = await import("../src/routes/users.ts");
  app = Fastify();
  await app.register(fjwt, { secret: "x".repeat(64) });
  app.setErrorHandler(errorHandler);
  await app.register(profileRoutes);
  await app.register(userRoutes);
  await app.ready();
  for (const [id, role] of [
    ["u-admin", "super_admin"],
    ["u-hr", "hr_manager"],
    ["u-lead", "team_lead"],
    ["u-emp", "employee"],
  ] as const) {
    tokens[id] = app.jwt.sign({ sub: id, businessId: "biz-1", role, name: id });
  }
});

beforeEach(() => {
  fake.reset({
    users: [
      user("u-admin", "super_admin"),
      user("u-hr", "hr_manager"),
      user("u-lead", "team_lead"),
      user("u-emp", "employee"),
      user("u-other-biz", "employee", "biz-2"),
    ],
    employee_profiles: [],
    audit_log: [],
    team_members: [],
  });
});

const call = (method: "GET" | "PUT", url: string, who: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${tokens[who]}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });

describe("computeCompletion / normalizeIndianPhone", () => {
  it("calculates completion over the required fields", async () => {
    const { computeCompletion, REQUIRED_PROFILE_FIELDS } = await import("../src/lib/profile.ts");
    expect(computeCompletion(null)).toMatchObject({ completion: 0, completed: false });
    expect(REQUIRED_PROFILE_FIELDS).toHaveLength(12);
    const half = Object.fromEntries(REQUIRED_PROFILE_FIELDS.slice(0, 6).map((f) => [f, "x"]));
    expect(computeCompletion(half)).toMatchObject({ completion: 50, completed: false });
    const full = Object.fromEntries(REQUIRED_PROFILE_FIELDS.map((f) => [f, "x"]));
    expect(computeCompletion(full)).toMatchObject({ completion: 100, completed: true, missing: [] });
    expect(computeCompletion({ ...full, city: "  " }).completed).toBe(false);
    expect(computeCompletion({ ...full, city: null }).missing).toEqual(["city"]);
  });

  it("normalises Indian phone numbers", async () => {
    const { normalizeIndianPhone } = await import("../src/lib/profile.ts");
    expect(normalizeIndianPhone("9847012345")).toBe("+919847012345");
    expect(normalizeIndianPhone("+91 98470 12345")).toBe("+919847012345");
    expect(normalizeIndianPhone("91-9847012345")).toBe("+919847012345");
    expect(normalizeIndianPhone("09847012345")).toBe("+919847012345");
    expect(normalizeIndianPhone("1234567890")).toBeNull();
    expect(normalizeIndianPhone("98470123")).toBeNull();
    expect(normalizeIndianPhone("abc")).toBeNull();
  });
});

describe("GET/PUT /profile/me", () => {
  it("returns an empty profile before onboarding", async () => {
    const res = await call("GET", "/profile/me", "u-emp");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ profile: null, completion: 0, completed: false });
  });

  it("requires authentication", async () => {
    const res = await app.inject({ method: "GET", url: "/profile/me" });
    expect(res.statusCode).toBe(401);
  });

  it("saves partial data, normalises phones, then completes and sets profile_completed_at", async () => {
    let res = await call("PUT", "/profile/me", "u-emp", { phone: "98470 12345", city: "Kochi" });
    expect(res.statusCode).toBe(200);
    let body = res.json();
    expect(body.profile.phone).toBe("+919847012345");
    expect(body.completed).toBe(false);
    expect(body.completion).toBe(17); // 2 of 12
    expect(fake.rows("employee_profiles")[0].profileCompletedAt).toBeNull();

    res = await call("PUT", "/profile/me", "u-emp", COMPLETE);
    body = res.json();
    expect(body.completed).toBe(true);
    expect(body.completion).toBe(100);
    expect(body.profile.emergencyContactPhone).toBe("+919847054321");
    expect(body.profile.profileCompletedAt).toBeTruthy();
    expect(fake.rows("employee_profiles")).toHaveLength(1);

    const me = await call("GET", "/profile/me", "u-emp");
    expect(me.json().completed).toBe(true);
  });

  it("clears profile_completed_at when a required field is emptied", async () => {
    await call("PUT", "/profile/me", "u-emp", COMPLETE);
    expect(fake.rows("employee_profiles")[0].profileCompletedAt).toBeTruthy();
    const res = await call("PUT", "/profile/me", "u-emp", { city: "" });
    const body = res.json();
    expect(body.completed).toBe(false);
    expect(body.profile.city).toBeNull();
    expect(body.completion).toBe(92); // 11 of 12
    expect(fake.rows("employee_profiles")[0].profileCompletedAt).toBeNull();
  });

  it("keeps stored values for fields that are not in the payload", async () => {
    await call("PUT", "/profile/me", "u-emp", COMPLETE);
    await call("PUT", "/profile/me", "u-emp", { department: "Recruitment" });
    const row = fake.rows("employee_profiles")[0];
    expect(row.city).toBe("Kochi");
    expect(row.department).toBe("Recruitment");
  });

  it("ignores employeeCode, role, team and active from an employee", async () => {
    const res = await call("PUT", "/profile/me", "u-emp", {
      ...COMPLETE,
      employeeCode: "KV-9999",
      role: "super_admin",
      teamId: "t-1",
      active: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile.employeeCode).toBeNull();
    expect(fake.rows("employee_profiles")[0].employeeCode).toBeUndefined();
    expect(fake.rows("users").find((u) => u.id === "u-emp")).toMatchObject({ role: "employee", active: true });
  });

  it.each([
    ["phone", { phone: "12345" }, "Phone"],
    ["emergencyContactPhone", { emergencyContactPhone: "5555555555" }, "Emergency contact phone"],
    ["pincode", { pincode: "12345" }, "Pincode"],
    ["pincode letters", { pincode: "68201A" }, "Pincode"],
    ["dateOfBirth format", { dateOfBirth: "12/04/1995" }, "Date of birth"],
    ["dateOfBirth invalid", { dateOfBirth: "1995-02-31" }, "Date of birth"],
    ["dateOfBirth future", { dateOfBirth: "2999-01-01" }, "Date of birth"],
    ["joiningDate", { joiningDate: "soon" }, "Joining date"],
    ["gender", { gender: "robot" }, ""],
  ])("rejects invalid %s with 400", async (_label, payload, msg) => {
    const res = await call("PUT", "/profile/me", "u-emp", payload);
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.details.length).toBeGreaterThan(0);
    if (msg) expect(body.error).toContain(msg);
    expect(fake.rows("employee_profiles")).toHaveLength(0);
  });
});

describe("GET/PUT /users/:id/profile RBAC", () => {
  it.each(["u-lead", "u-emp"])("forbids %s (403)", async (who) => {
    expect((await call("GET", "/users/u-emp/profile", who)).statusCode).toBe(403);
    expect((await call("PUT", "/users/u-emp/profile", who, { city: "Kochi" })).statusCode).toBe(403);
    expect(fake.rows("employee_profiles")).toHaveLength(0);
  });

  it.each(["u-hr", "u-admin"])("lets %s read and edit, including employeeCode, with an audit row", async (who) => {
    const get = await call("GET", "/users/u-emp/profile", who);
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ profile: null, completion: 0, user: { id: "u-emp", role: "employee" } });
    expect(JSON.stringify(get.json())).not.toContain("passwordHash");

    const put = await call("PUT", "/users/u-emp/profile", who, { ...COMPLETE, employeeCode: "KV-0042" });
    expect(put.statusCode).toBe(200);
    const body = put.json();
    expect(body.profile.employeeCode).toBe("KV-0042");
    expect(body.completed).toBe(true);

    const audits = fake.rows("audit_log").filter((r) => r.action === "profile_updated");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      businessId: "biz-1",
      actorId: who,
      targetUserId: "u-emp",
      details: { actorRole: who === "u-hr" ? "hr_manager" : "super_admin" },
    });
    expect(audits[0].details.changedFields).toContain("employeeCode");
  });

  it("rejects a duplicate employee code with 409", async () => {
    await call("PUT", "/users/u-emp/profile", "u-hr", { employeeCode: "KV-0001" });
    const res = await call("PUT", "/users/u-lead/profile", "u-hr", { employeeCode: "KV-0001" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("EMPLOYEE_CODE_TAKEN");
  });

  it("returns 404 for a user from another business", async () => {
    expect((await call("GET", "/users/u-other-biz/profile", "u-hr")).statusCode).toBe(404);
    expect((await call("PUT", "/users/u-other-biz/profile", "u-hr", { city: "Kochi" })).statusCode).toBe(404);
    expect((await call("GET", "/users/nope/profile", "u-admin")).statusCode).toBe(404);
    expect(fake.rows("employee_profiles")).toHaveLength(0);
  });

  it("validates HR payloads too", async () => {
    const res = await call("PUT", "/users/u-emp/profile", "u-hr", { pincode: "1" });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /users profile fields", () => {
  it("adds profileCompletion, mfaEnabled and mfaRequired without leaking secrets", async () => {
    fake.rows("employee_profiles").push(
      { id: "p1", businessId: "biz-1", userId: "u-emp", ...COMPLETE },
      { id: "p2", businessId: "biz-1", userId: "u-lead", phone: "+919847012345", city: "Kochi" },
      { id: "p3", businessId: "biz-2", userId: "u-other-biz", ...COMPLETE },
    );
    fake.rows("users").find((u) => u.id === "u-lead")!.mfaEnabled = true;
    fake.rows("users").find((u) => u.id === "u-lead")!.mfaRequired = true;

    const res = await call("GET", "/users", "u-hr");
    expect(res.statusCode).toBe(200);
    const list = res.json().users as Array<Record<string, any>>;
    const byId = Object.fromEntries(list.map((u) => [u.id, u]));
    expect(byId["u-emp"]).toMatchObject({ profileCompletion: 100, mfaEnabled: false, mfaRequired: false });
    expect(byId["u-lead"]).toMatchObject({ profileCompletion: 17, mfaEnabled: true, mfaRequired: true });
    expect(byId["u-hr"]).toMatchObject({ profileCompletion: 0 });
    expect(byId["u-other-biz"]).toBeUndefined();
    expect(JSON.stringify(list)).not.toMatch(/passwordHash|mfaSecret|mfaRecovery/);

    // one extra query for all profiles, not one per user
    const profileSelects = fake.queries.filter((q) => q.op === "select" && q.table === "employee_profiles");
    expect(profileSelects).toHaveLength(1);
  });
});

describe("getProfileCompleted", () => {
  it("is true only for a complete profile in the same business", async () => {
    const { getProfileCompleted } = await import("../src/lib/profile.ts");
    expect(await getProfileCompleted("u-emp", "biz-1")).toBe(false);
    fake.rows("employee_profiles").push({ id: "p1", businessId: "biz-1", userId: "u-emp", ...COMPLETE, phone: "+919847012345" });
    expect(await getProfileCompleted("u-emp", "biz-1")).toBe(true);
    expect(await getProfileCompleted("u-emp", "biz-2")).toBe(false);
  });
});
