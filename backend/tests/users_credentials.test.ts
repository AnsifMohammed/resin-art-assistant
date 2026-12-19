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

const emailMock = vi.hoisted(() => ({
  sendStaffWelcome: vi.fn(async () => ({ sent: false, reason: "resend_unconfigured" as const })),
  sendEscalationAlert: vi.fn(),
}));
vi.mock("../src/services/email.ts", () => emailMock);

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

let app: any;
let superToken: string;
let hrToken: string;
let empToken: string;
let initialEmpHash: string;

beforeAll(async () => {
  initialEmpHash = await argon2.hash("TempPass123!", { type: argon2.argon2id });
  const { buildServer } = await import("../src/index.ts");
  app = await buildServer();
  await app.ready();
  superToken = app.jwt.sign({ sub: "sa-1", businessId: "biz-1", role: "super_admin", name: "Super Admin" });
  hrToken = app.jwt.sign({ sub: "hr-1", businessId: "biz-1", role: "hr_manager", name: "HR Manager" });
  empToken = app.jwt.sign({ sub: "emp-1", businessId: "biz-1", role: "employee", name: "Recruiter" });
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  emailMock.sendStaffWelcome.mockResolvedValue({ sent: false, reason: "resend_unconfigured" });
  fake.reset({
    users: [
      {
        id: "sa-1",
        businessId: "biz-1",
        name: "Super Admin",
        email: "admin@knowvya.com",
        passwordHash: initialEmpHash,
        role: "super_admin",
        active: true,
        mustChangePassword: false,
      },
      {
        id: "hr-1",
        businessId: "biz-1",
        name: "HR Manager",
        email: "hr@knowvya.com",
        passwordHash: initialEmpHash,
        role: "hr_manager",
        active: true,
        mustChangePassword: false,
      },
      {
        id: "emp-1",
        businessId: "biz-1",
        name: "Recruiter",
        email: "emp@knowvya.com",
        passwordHash: initialEmpHash,
        role: "employee",
        active: true,
        mustChangePassword: true,
      },
    ],
    teams: [{ id: "team-1", businessId: "biz-1", name: "Tech Hiring", leadUserId: null }],
    team_members: [],
    audit_log: [],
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

describe("User creation role picker, credentials resend, and self-service password change (P0 D & P2 H)", () => {
  it("POST /users lets hr_manager create team_lead and blocks hr_manager/super_admin creation", async () => {
    const blockedHr = await app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: { name: "Another HR", email: "hr2@knowvya.com", password: "Password123!", role: "hr_manager" },
    });
    expect(blockedHr.statusCode).toBe(403);

    const blockedSa = await app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: { name: "SA Two", email: "sa2@knowvya.com", password: "Password123!", role: "super_admin" },
    });
    expect(blockedSa.statusCode).toBe(403);

    const allowedLead = await app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {
        name: "New Team Lead",
        email: "newlead@knowvya.com",
        password: "Password123!",
        role: "team_lead",
        teamIds: ["team-1"],
      },
    });
    expect(allowedLead.statusCode).toBe(201);
    const body = allowedLead.json();
    expect(body.user.role).toBe("team_lead");
    expect(body.user.mustChangePassword).toBe(true);
    expect(body.emailStatus).toEqual({ sent: false, reason: "resend_unconfigured" });
    expect(body.user.passwordHash).toBeUndefined();
    expect(emailMock.sendStaffWelcome).toHaveBeenCalledOnce();
  });

  it("POST /users allows super_admin to create hr_manager but blocks super_admin", async () => {
    const blockedSa = await app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${superToken}` },
      payload: { name: "Root2", email: "root2@knowvya.com", password: "Password123!", role: "super_admin" },
    });
    expect(blockedSa.statusCode).toBe(403);

    const okHr = await app.inject({
      method: "POST",
      url: "/users",
      headers: { authorization: `Bearer ${superToken}` },
      payload: { name: "HR Lead", email: "hrlead@knowvya.com", password: "Password123!", role: "hr_manager" },
    });
    expect(okHr.statusCode).toBe(201);
    expect(okHr.json().user.role).toBe("hr_manager");
  });

  it("POST /users/:id/resend-credentials resets temp password, sets mustChangePassword, and degrades gracefully when Resend unset", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/users/emp-1/resend-credentials",
      headers: { authorization: `Bearer ${hrToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.emailStatus).toEqual({ sent: false, reason: "resend_unconfigured" });
    expect(typeof body.temporaryPassword).toBe("string");
    expect(body.temporaryPassword.length).toBeGreaterThanOrEqual(8);
    expect(fake.rows("audit_log").some((a) => a.action === "user_credentials_resent")).toBe(true);

    // HR manager cannot resend credentials for another HR manager
    const denied = await app.inject({
      method: "POST",
      url: "/users/hr-1/resend-credentials",
      headers: { authorization: `Bearer ${hrToken}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("GET /account/password-status and POST /account/change-password enforce current password and clear mustChangePassword", async () => {
    const statusBefore = await app.inject({
      method: "GET",
      url: "/account/password-status",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json()).toEqual({ mustChangePassword: true });

    const wrong = await app.inject({
      method: "POST",
      url: "/account/change-password",
      headers: { authorization: `Bearer ${empToken}` },
      payload: { currentPassword: "WrongPassword!", newPassword: "NewStrongPassword99" },
    });
    expect(wrong.statusCode).toBe(401);

    const same = await app.inject({
      method: "POST",
      url: "/account/change-password",
      headers: { authorization: `Bearer ${empToken}` },
      payload: { currentPassword: "TempPass123!", newPassword: "TempPass123!" },
    });
    expect(same.statusCode).toBe(400);

    const changed = await app.inject({
      method: "POST",
      url: "/account/change-password",
      headers: { authorization: `Bearer ${empToken}` },
      payload: { currentPassword: "TempPass123!", newPassword: "NewStrongPassword99" },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toEqual({ ok: true, mustChangePassword: false });
    expect(fake.rows("audit_log").some((a) => a.action === "password_changed")).toBe(true);

    const empRow = fake.rows("users").find((u) => u.id === "emp-1")!;
    expect(empRow.mustChangePassword).toBe(false);
    expect(await argon2.verify(empRow.passwordHash, "NewStrongPassword99")).toBe(true);
  });
});
