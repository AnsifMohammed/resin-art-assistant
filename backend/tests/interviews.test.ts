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

const sendMock = vi.hoisted(() => ({
  sendMessage: vi.fn(async () => ({ externalId: "wamid.interview.1" })),
}));
vi.mock("../src/services/send.ts", () => sendMock);

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

const futureDate = new Date(Date.now() + 48 * 60 * 60 * 1000);
const laterDate = new Date(Date.now() + 72 * 60 * 60 * 1000);

function setupSelectRouter() {
  fake.onSelect = (q: FakeQuery) => {
    if (q.table === "interviews") {
      const rendered = render(q.where);
      const all = fake.rows("interviews").filter((iv) => iv.businessId === "biz-1");
      if (rendered.sql.includes(`"interviews"."customer_id" =`)) {
        const custId = rendered.params.find(
          (p, i) => typeof p === "string" && rendered.sql.includes(`"interviews"."customer_id" = $${i + 1}`),
        );
        return all.filter((iv) => iv.customerId === custId);
      }
      if (rendered.sql.includes(`"interviews"."id" =`)) {
        const ivId = rendered.params.find(
          (p, i) => typeof p === "string" && rendered.sql.includes(`"interviews"."id" = $${i + 1}`),
        );
        return all.filter((iv) => iv.id === ivId);
      }
      const interviewerMatch = rendered.sql.match(/"interviews"\."interviewer_user_id" = \$(\d+)/);
      if (interviewerMatch) {
        const userId = rendered.params[Number(interviewerMatch[1]) - 1] as string | undefined;
        const user = fake.rows("users").find((u) => u.id === userId);
        if (user?.role === "employee") {
          return all.filter((iv) => {
            const c = fake.rows("customers").find((cust) => cust.id === iv.customerId);
            return iv.interviewerUserId === userId || c?.assignedToUserId === userId;
          });
        }
        if (user?.role === "team_lead") {
          const empIds = new Set(fake.rows("users").filter((u) => u.role === "employee").map((u) => u.id));
          return all.filter((iv) => {
            const c = fake.rows("customers").find((cust) => cust.id === iv.customerId);
            return (
              iv.interviewerUserId === userId ||
              !c?.assignedToUserId ||
              c.assignedToUserId === userId ||
              empIds.has(c.assignedToUserId)
            );
          });
        }
      }
      if (rendered.sql.includes(`"interviews"."status" in`)) {
        return all.filter((iv) => iv.status === "scheduled" || iv.status === "rescheduled");
      }
      return all;
    }
    return undefined;
  };
}

let app: any;
let hrToken: string;
let leadToken: string;
let empToken: string;

beforeAll(async () => {
  const { buildServer } = await import("../src/index.ts");
  app = await buildServer();
  await app.ready();
  hrToken = app.jwt.sign({ sub: "hr-1", businessId: "biz-1", role: "hr_manager", name: "Kavya HR" });
  leadToken = app.jwt.sign({ sub: "lead-1", businessId: "biz-1", role: "team_lead", name: "Arjun Lead" });
  empToken = app.jwt.sign({ sub: "emp-1", businessId: "biz-1", role: "employee", name: "Neha" });
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset({
    businesses: [{ id: "biz-1", name: "Knowvya" }],
    channels: [
      {
        id: "chan-wa",
        businessId: "biz-1",
        type: "whatsapp",
        isActive: true,
        credentialsEncrypted: "mock-encrypted",
      },
    ],
    users: [
      { id: "hr-1", businessId: "biz-1", name: "Kavya HR", email: "hr@knowvya.com", role: "hr_manager", active: true },
      { id: "lead-1", businessId: "biz-1", name: "Arjun Lead", email: "lead@knowvya.com", role: "team_lead", active: true },
      { id: "emp-1", businessId: "biz-1", name: "Neha", email: "emp@knowvya.com", role: "employee", active: true },
    ],
    customers: [
      {
        id: "cust-1",
        businessId: "biz-1",
        channelId: "chan-wa",
        name: "Ananya Verma",
        handleOrPhone: "919800112233",
        roleApplied: "Frontend Engineer",
        leadStage: "shortlisted",
        assignedToUserId: "emp-1",
        jobPreferences: { roles: ["Frontend Engineer"] },
        createdAt: new Date(),
      },
      {
        id: "cust-2",
        businessId: "biz-1",
        channelId: "chan-wa",
        name: "Rohan Iyer",
        handleOrPhone: "919800112244",
        roleApplied: "Operations Manager",
        leadStage: "interview",
        assignedToUserId: "hr-1",
        jobPreferences: { roles: ["Operations Manager"] },
        createdAt: new Date(),
      },
    ],
    conversations: [
      { id: "conv-1", businessId: "biz-1", customerId: "cust-1", channelId: "chan-wa", state: "ai_active", tag: "new_enquiry" },
      { id: "conv-2", businessId: "biz-1", customerId: "cust-2", channelId: "chan-wa", state: "ai_active", tag: "new_enquiry" },
    ],
    interviews: [
      {
        id: "iv-existing",
        businessId: "biz-1",
        customerId: "cust-2",
        conversationId: "conv-2",
        scheduledAt: futureDate,
        durationMinutes: 45,
        mode: "onsite",
        locationOrLink: "Kochi Office Room B",
        interviewerUserId: "hr-1",
        roleApplied: "Operations Manager",
        status: "scheduled",
        notes: "Panel round",
        confirmationSentAt: null,
        cancelReason: null,
        createdByUserId: "hr-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    message_templates: [
      {
        id: "tpl-interview-1",
        businessId: "biz-1",
        name: "Interview Invitation",
        category: "interview",
        channel: "both",
        body: "Hi {CandidateName}, your interview for {JobTitle} with {CompanyName} is on {InterviewDate} at {InterviewTime} ({InterviewLocation}).",
        variables: ["CandidateName", "JobTitle", "CompanyName", "InterviewDate", "InterviewTime", "InterviewLocation"],
        isActive: true,
        metaTemplateName: null,
        metaStatus: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    messages: [],
    audit_log: [],
  });
  setupSelectRouter();
});

describe("Interviews endpoints (P1 E)", () => {
  it("POST /interviews schedules interview, moves candidate stage to interview, and audits", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/interviews",
      headers: { authorization: `Bearer ${leadToken}` },
      payload: {
        customerId: "cust-1",
        scheduledAt: futureDate.toISOString(),
        durationMinutes: 30,
        mode: "online",
        locationOrLink: "https://meet.google.com/abc-defg-hij",
        interviewerUserId: "lead-1",
        notes: "Technical round",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.interview.status).toBe("scheduled");
    expect(body.interview.candidate.id).toBe("cust-1");
    expect(body.interview.interviewer.name).toBe("Arjun Lead");
    expect(fake.rows("customers").find((c) => c.id === "cust-1")?.leadStage).toBe("interview");
    expect(fake.rows("audit_log").some((a) => a.action === "interview_scheduled")).toBe(true);
    expect(fake.rows("audit_log").some((a) => a.action === "lead_stage_changed")).toBe(true);
  });

  it("GET /interviews scopes visibility by role", async () => {
    const hrRes = await app.inject({
      method: "GET",
      url: "/interviews?status=upcoming",
      headers: { authorization: `Bearer ${hrToken}` },
    });
    expect(hrRes.statusCode).toBe(200);
    expect(hrRes.json().interviews.map((i: any) => i.id)).toEqual(["iv-existing"]);

    const empRes = await app.inject({
      method: "GET",
      url: "/interviews?status=upcoming",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(empRes.statusCode).toBe(200);
    expect(empRes.json().interviews).toEqual([]);
  });

  it("PATCH /interviews/:id reschedules interview and marks status rescheduled", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/interviews/iv-existing",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {
        scheduledAt: laterDate.toISOString(),
        mode: "online",
        locationOrLink: "https://meet.google.com/new-room",
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().interview.status).toBe("rescheduled");
    expect(fake.rows("audit_log").some((a) => a.action === "interview_rescheduled")).toBe(true);
  });

  it("POST /interviews/:id/send-confirmation renders template variables and sends message", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/interviews/iv-existing/send-confirmation",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.renderedText).toContain("Rohan Iyer");
    expect(body.renderedText).toContain("Operations Manager");
    expect(body.renderedText).toContain("Knowvya");
    expect(body.renderedText).toContain("Kochi Office Room B");
    expect(sendMock.sendMessage).toHaveBeenCalledOnce();
    expect(fake.rows("audit_log").some((a) => a.action === "interview_confirmation_sent")).toBe(true);
  });

  it("POST /interviews/:id/cancel cancels interview and blocks send-confirmation afterwards", async () => {
    const cancelRes = await app.inject({
      method: "POST",
      url: "/interviews/iv-existing/cancel",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: { reason: "Candidate unavailable" },
    });

    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().interview.status).toBe("cancelled");
    expect(fake.rows("audit_log").some((a) => a.action === "interview_cancelled")).toBe(true);

    const confRes = await app.inject({
      method: "POST",
      url: "/interviews/iv-existing/send-confirmation",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {},
    });
    expect(confRes.statusCode).toBe(409);
  });
});
