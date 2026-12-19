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

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => {
  const mod = (await import("./fakeDb.ts")).fakeDbModule();
  const origSelect = mod.db.select;
  mod.db.select = (fields?: Record<string, any>) => {
    const c = origSelect(fields);
    c.as = (alias: string) => ({ ...(fields ?? {}), _: { alias } });
    return c;
  };
  return mod;
});

const now = new Date("2026-12-01T10:00:00Z");

const baseCustomer = (over: Record<string, any> = {}) => ({
  id: "cust-1",
  businessId: "biz-1",
  channelId: "chan-wa",
  name: "Priya Nair",
  handleOrPhone: "919876543210",
  language: "english",
  notes: "Strong Node.js",
  city: "Kochi",
  roleApplied: "Backend Engineer",
  source: "manual",
  leadStage: "new",
  experienceYears: 3,
  experienceLevel: "mid",
  skills: ["Node.js", "TypeScript"],
  jobPreferences: { roles: ["Backend Engineer"] },
  leadCategory: null,
  fitScore: 84,
  assignedToUserId: null,
  resumeUrl: null,
  resumeFileName: null,
  resumeMimeType: null,
  resumeSizeBytes: null,
  isFavourite: false,
  isPriority: false,
  optedOut: false,
  optedOutAt: null,
  optOutSource: null,
  contactTypeOverride: null,
  createdAt: now,
  updatedAt: now,
  ...over,
});

function setupSelectRouter() {
  fake.onSelect = (q: FakeQuery) => {
    const rendered = render(q.where);

    if (q.table === "customers" && q.fields) {
      if ("customer" in q.fields) {
        const byId = rendered.params.find(
          (p, i) => typeof p === "string" && rendered.sql.includes(`"customers"."id" = $${i + 1}`),
        ) as string | undefined;

        const mineParam = rendered.params.find(
          (p, i) => typeof p === "string" && rendered.sql.includes(`"customers"."assigned_to_user_id" = $${i + 1}`),
        ) as string | undefined;

        return fake
          .rows("customers")
          .filter((c) => {
            if (c.businessId !== "biz-1") return false;
            if (byId && c.id !== byId) return false;
            if (mineParam && c.assignedToUserId !== mineParam) return false;
            return true;
          })
          .map((c) => {
            const chan = fake.rows("channels").find((ch) => ch.id === c.channelId);
            const conv = fake.rows("conversations").find((cv) => cv.customerId === c.id);
            return {
              customer: c,
              channelType: chan?.type ?? "whatsapp",
              conversationId: conv?.id ?? null,
              conversationState: conv?.state ?? null,
              lastMessageAt: conv?.lastMessageAt ?? null,
              ordersCount: 0,
              totalSpend: "0",
              lastOrderAt: null,
            };
          });
      }
      if ("count" in q.fields) {
        return [{ count: fake.rows("customers").filter((c) => c.businessId === "biz-1").length }];
      }
      if ("all" in q.fields) {
        return [{ all: 2, favourites: 0, priority: 0, new: 1, screened: 1, shortlisted: 0, interview: 0, placed: 0, rejected: 0 }];
      }
    }

    // Handle lower(btrim("customers"."handle_or_phone")) lookups cleanly in-memory
    if (q.table === "customers" && rendered.sql.includes("lower(btrim(")) {
      const bizParam = rendered.params[0];
      const handleParams = rendered.params.slice(1).map((p) => String(p).toLowerCase());
      return fake
        .rows("customers")
        .filter((c) => c.businessId === bizParam && handleParams.includes(String(c.handleOrPhone).trim().toLowerCase()));
    }

    if (q.table === "conversations" && q.fields) {
      if ("count" in q.fields) {
        return [{ count: fake.rows("conversations").filter((cv) => cv.businessId === "biz-1").length }];
      }
      if ("conversation" in q.fields) {
        const mineAssign = rendered.sql.includes(`"customers"."assigned_to_user_id" =`);
        const mineUserId = mineAssign
          ? (rendered.params.find(
              (p, i) => typeof p === "string" && rendered.sql.includes(`"customers"."assigned_to_user_id" = $${i + 1}`),
            ) as string | undefined)
          : undefined;
        const rows = fake
          .rows("conversations")
          .filter((cv) => cv.businessId === "biz-1")
          .map((cv) => {
            const c = fake.rows("customers").find((cust) => cust.id === cv.customerId)!;
            const chan = fake.rows("channels").find((ch) => ch.id === cv.channelId)!;
            return {
              conversation: cv,
              customer: c,
              channel: chan,
              ordersCount: 0,
              lastMessage: null,
              openEscalation: null,
            };
          })
          .filter((r) => (!mineUserId ? true : r.customer?.assignedToUserId === mineUserId));
        return rows;
      }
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
  empToken = app.jwt.sign({ sub: "emp-1", businessId: "biz-1", role: "employee", name: "Neha Recruiter" });
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset({
    businesses: [{ id: "biz-1", name: "Knowvya" }],
    channels: [
      { id: "chan-wa", businessId: "biz-1", type: "whatsapp", isActive: true },
      { id: "chan-ig", businessId: "biz-1", type: "instagram", isActive: true },
    ],
    users: [
      { id: "hr-1", businessId: "biz-1", name: "Kavya HR", email: "hr@knowvya.com", role: "hr_manager", active: true },
      { id: "hr-2", businessId: "biz-1", name: "Vikram HR", email: "hr2@knowvya.com", role: "hr_manager", active: true },
      { id: "lead-1", businessId: "biz-1", name: "Arjun Lead", email: "lead@knowvya.com", role: "team_lead", active: true },
      { id: "emp-1", businessId: "biz-1", name: "Neha Recruiter", email: "emp@knowvya.com", role: "employee", active: true },
    ],
    customers: [
      baseCustomer({ id: "cust-1", assignedToUserId: "emp-1", leadStage: "new" }),
      baseCustomer({ id: "cust-2", name: "Rahul Das", handleOrPhone: "@rahul_das", channelId: "chan-ig", assignedToUserId: "hr-2", leadStage: "screened" }),
    ],
    conversations: [
      {
        id: "conv-1",
        businessId: "biz-1",
        customerId: "cust-1",
        channelId: "chan-wa",
        state: "escalated",
        tag: "new_enquiry",
        lastMessageAt: now,
        lastCustomerMessageAt: null,
        adminLastReadAt: null,
        aiSummary: null,
        createdAt: now,
      },
      {
        id: "conv-2",
        businessId: "biz-1",
        customerId: "cust-2",
        channelId: "chan-ig",
        state: "ai_active",
        tag: "new_enquiry",
        lastMessageAt: now,
        lastCustomerMessageAt: null,
        adminLastReadAt: null,
        aiSummary: null,
        createdAt: now,
      },
    ],
    interviews: [],
    audit_log: [],
    orders: [],
  });
  setupSelectRouter();
});

describe("CRM candidates endpoints (P0 A/B/C & P2 G)", () => {
  it("POST /customers creates a candidate and conversation with roleApplied and source", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/customers",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {
        name: "Sana Sheikh",
        handleOrPhone: "919900112233",
        channel: "whatsapp",
        roleApplied: "Full Stack Developer",
        source: "referral",
        notes: "Referred by Arjun",
        assignedToUserId: "emp-1",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.customer.name).toBe("Sana Sheikh");
    expect(body.customer.roleApplied).toBe("Full Stack Developer");
    expect(body.customer.source).toBe("referral");
    expect(body.customer.assignedToUserId).toBe("emp-1");
    expect(fake.rows("conversations").some((c) => c.customerId === body.customer.id)).toBe(true);
    expect(fake.rows("audit_log").some((a) => a.action === "lead_created")).toBe(true);
  });

  it("POST /customers rejects team_lead trying to assign a recruiter", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/customers",
      headers: { authorization: `Bearer ${leadToken}` },
      payload: {
        name: "Dev Rao",
        handleOrPhone: "919900112244",
        channel: "whatsapp",
        assignedToUserId: "emp-1",
      },
    });

    expect(res.statusCode).toBe(403);
  });

  it("PATCH /customers/:id updates leadStage and writes lead_stage_changed audit log", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/customers/cust-1",
      headers: { authorization: `Bearer ${leadToken}` },
      payload: { leadStage: "shortlisted" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().customer.leadStage).toBe("shortlisted");
    const log = fake.rows("audit_log").find((a) => a.action === "lead_stage_changed");
    expect(log).toBeTruthy();
    expect(log.details).toMatchObject({
      customerId: "cust-1",
      fromStage: "new",
      toStage: "shortlisted",
    });
  });

  it("PATCH /customers/:id lets hr_manager assign recruiter and blocks team_lead", async () => {
    const denied = await app.inject({
      method: "PATCH",
      url: "/customers/cust-1",
      headers: { authorization: `Bearer ${leadToken}` },
      payload: { assignedToUserId: "lead-1" },
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await app.inject({
      method: "PATCH",
      url: "/customers/cust-1",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: { assignedToUserId: "lead-1" },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().customer.assignedToUserId).toBe("lead-1");
    expect(fake.rows("audit_log").some((a) => a.action === "recruiter_assigned")).toBe(true);
  });

  it("GET /customers/:id enforces team_lead access boundary against HR-assigned candidates", async () => {
    const denied = await app.inject({
      method: "GET",
      url: "/customers/cust-2",
      headers: { authorization: `Bearer ${leadToken}` },
    });
    expect(denied.statusCode).toBe(403);

    const ok = await app.inject({
      method: "GET",
      url: "/customers/cust-1",
      headers: { authorization: `Bearer ${leadToken}` },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("GET /customers?mine=true scopes for team_lead (blocks employee per role rules) and GET /conversations?mine=true scopes for employee", async () => {
    const empCustRes = await app.inject({
      method: "GET",
      url: "/customers?mine=true",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(empCustRes.statusCode).toBe(403);

    const leadCustRes = await app.inject({
      method: "GET",
      url: "/customers?mine=true",
      headers: { authorization: `Bearer ${leadToken}` },
    });
    expect(leadCustRes.statusCode).toBe(200);
    expect(leadCustRes.json().customers).toEqual([]);

    const convRes = await app.inject({
      method: "GET",
      url: "/conversations?mine=true",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(convRes.statusCode).toBe(200);
    expect(convRes.json().conversations.map((c: any) => c.id)).toEqual(["conv-1"]);
  });

  it("CSV import endpoints: template download, validation preview, and deduped import", async () => {
    const tplRes = await app.inject({
      method: "GET",
      url: "/customers/import/template",
      headers: { authorization: `Bearer ${hrToken}` },
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.headers["content-type"]).toContain("text/csv");
    expect(tplRes.body).toContain("name,handleOrPhone,channel,roleApplied");

    const previewRes = await app.inject({
      method: "POST",
      url: "/customers/import/preview",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {
        rows: [
          { name: "New Candidate", handleOrPhone: "919111222333", channel: "whatsapp", roleApplied: "QA" },
          { name: "Duplicate DB", handleOrPhone: "919876543210", channel: "whatsapp" },
          { name: "Duplicate CSV", handleOrPhone: "919111222333", channel: "whatsapp" },
          { name: "", handleOrPhone: "919111222444", channel: "whatsapp" },
        ],
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json()).toMatchObject({
      totalRows: 4,
      validCount: 1,
      duplicateCount: 2,
      errorCount: 1,
    });

    const importRes = await app.inject({
      method: "POST",
      url: "/customers/import",
      headers: { authorization: `Bearer ${hrToken}` },
      payload: {
        leads: [
          { name: "New Candidate", handleOrPhone: "919111222333", channel: "whatsapp", roleApplied: "QA" },
          { name: "Duplicate DB", handleOrPhone: "919876543210", channel: "whatsapp" },
          { name: "Duplicate CSV", handleOrPhone: "919111222333", channel: "whatsapp" },
        ],
      },
    });
    expect(importRes.statusCode).toBe(201);
    expect(importRes.json()).toMatchObject({
      created: 1,
      createdCount: 1,
      skippedDuplicates: 2,
      errors: [],
    });
  });
});
