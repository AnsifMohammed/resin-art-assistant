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

const EXTRAS = {
  alternatePhone: "98470 99999",
  personalEmail: "  Priya.Personal@Example.COM ",
  bloodGroup: "o+",
  maritalStatus: "Single",
  qualification: "MBA (HR)",
  yearsOfExperience: 5,
  employmentType: "full_time",
  workLocation: "Kochi Office",
  skills: "Sourcing, Screening",
  linkedinUrl: "https://www.linkedin.com/in/priya",
  previousEmployer: "Randstad",
  noticePeriodDays: 30,
};

const EXPECTED = {
  ...EXTRAS,
  alternatePhone: "+919847099999",
  personalEmail: "priya.personal@example.com",
  bloodGroup: "O+",
};

describe("profile extras round-trip", () => {
  it("saves and returns the new fields via /profile/me", async () => {
    const put = await call("PUT", "/profile/me", "u-emp", EXTRAS);
    expect(put.statusCode).toBe(200);
    expect(put.json().profile).toMatchObject(EXPECTED);
    const get = await call("GET", "/profile/me", "u-emp");
    expect(get.json().profile).toMatchObject(EXPECTED);
  });

  it("saves and returns the new fields via /users/:id/profile", async () => {
    const put = await call("PUT", "/users/u-emp/profile", "u-hr", EXTRAS);
    expect(put.statusCode).toBe(200);
    expect(put.json().profile).toMatchObject(EXPECTED);
    const get = await call("GET", "/users/u-emp/profile", "u-admin");
    expect(get.json().profile).toMatchObject(EXPECTED);
    const audit = fake.rows("audit_log").find((r) => r.action === "profile_updated");
    expect(audit?.details.changedFields).toContain("skills");
  });

  it("returns null for the new fields when unset", async () => {
    const put = await call("PUT", "/profile/me", "u-emp", { city: "Kochi" });
    expect(put.json().profile).toMatchObject(
      Object.fromEntries(Object.keys(EXTRAS).map((k) => [k, null])),
    );
  });

  it("clears fields with null or empty string and keeps untouched ones", async () => {
    await call("PUT", "/profile/me", "u-emp", EXTRAS);
    const res = await call("PUT", "/profile/me", "u-emp", {
      alternatePhone: "",
      personalEmail: null,
      yearsOfExperience: null,
      employmentType: "",
      noticePeriodDays: "",
      linkedinUrl: "  ",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({
      alternatePhone: null,
      personalEmail: null,
      yearsOfExperience: null,
      employmentType: null,
      noticePeriodDays: null,
      linkedinUrl: null,
      skills: "Sourcing, Screening",
      bloodGroup: "O+",
    });
  });

  it("accepts boundary values and linkedin subdomains", async () => {
    const res = await call("PUT", "/profile/me", "u-emp", {
      yearsOfExperience: 0,
      noticePeriodDays: 365,
      linkedinUrl: "https://in.linkedin.com/in/x",
      employmentType: "intern",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ yearsOfExperience: 0, noticePeriodDays: 365, employmentType: "intern" });
  });
});

describe("profile extras validation", () => {
  it.each([
    ["personalEmail", { personalEmail: "not-an-email" }, "Personal email"],
    ["alternatePhone", { alternatePhone: "12345" }, "Alternate phone"],
    ["employmentType", { employmentType: "freelance" }, ""],
    ["bloodGroup", { bloodGroup: "Z+" }, ""],
    ["yearsOfExperience high", { yearsOfExperience: 61 }, "Years of experience"],
    ["yearsOfExperience negative", { yearsOfExperience: -1 }, "Years of experience"],
    ["yearsOfExperience fractional", { yearsOfExperience: 2.5 }, "Years of experience"],
    ["noticePeriodDays", { noticePeriodDays: 400 }, "Notice period"],
    ["linkedinUrl http", { linkedinUrl: "http://www.linkedin.com/in/x" }, "LinkedIn"],
    ["linkedinUrl other host", { linkedinUrl: "https://example.com/in/x" }, "LinkedIn"],
    ["linkedinUrl lookalike", { linkedinUrl: "https://notlinkedin.com/in/x" }, "LinkedIn"],
    ["linkedinUrl garbage", { linkedinUrl: "linkedin" }, "LinkedIn"],
    ["skills too long", { skills: "x".repeat(501) }, ""],
    ["maritalStatus too long", { maritalStatus: "x".repeat(31) }, ""],
  ])("rejects invalid %s with 400 on both endpoints", async (_label, payload, msg) => {
    for (const [url, who] of [
      ["/profile/me", "u-emp"],
      ["/users/u-emp/profile", "u-hr"],
    ] as const) {
      const res = await call("PUT", url, who, payload);
      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.code).toBe("VALIDATION_ERROR");
      expect(body.details.length).toBeGreaterThan(0);
      if (msg) expect(body.error).toContain(msg);
    }
    expect(fake.rows("employee_profiles")).toHaveLength(0);
  });
});

describe("profile extras do not affect completion", () => {
  it("keeps completion at 0 when only extras are set", async () => {
    const res = await call("PUT", "/profile/me", "u-emp", EXTRAS);
    const body = res.json();
    expect(body.completion).toBe(0);
    expect(body.completed).toBe(false);
    expect(fake.rows("employee_profiles")[0].profileCompletedAt).toBeNull();
  });

  it("keeps completion identical with and without extras", async () => {
    const { REQUIRED_PROFILE_FIELDS, computeCompletion } = await import("../src/lib/profile.ts");
    expect(REQUIRED_PROFILE_FIELDS).toHaveLength(12);
    expect(computeCompletion({ ...EXTRAS } as Record<string, unknown>)).toMatchObject({ completion: 0, completed: false });

    const partial = await call("PUT", "/profile/me", "u-emp", { phone: "9847012345", city: "Kochi" });
    expect(partial.json().completion).toBe(17);
    const withExtras = await call("PUT", "/profile/me", "u-emp", EXTRAS);
    expect(withExtras.json().completion).toBe(17);

    const full = await call("PUT", "/profile/me", "u-emp", COMPLETE);
    expect(full.json()).toMatchObject({ completion: 100, completed: true });
    // clearing every extra keeps a completed profile completed
    const cleared = await call(
      "PUT",
      "/profile/me",
      "u-emp",
      Object.fromEntries(Object.keys(EXTRAS).map((k) => [k, null])),
    );
    expect(cleared.json()).toMatchObject({ completion: 100, completed: true });
  });
});
