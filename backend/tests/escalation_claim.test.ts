import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake } from "./fakeDb.ts";

applyTestEnv();

// Realtime emits are asserted, not delivered.
const rt = vi.hoisted(() => ({
  emitMessageNew: vi.fn(),
  emitConversationUpdated: vi.fn(),
  emitEscalationNew: vi.fn(),
  emitEscalationAssigned: vi.fn(),
  emitEscalationClaimed: vi.fn(),
  emitConversationAccessChanged: vi.fn(),
  emitSettingsUpdated: vi.fn(),
  disconnectUserEverywhere: vi.fn(),
}));
vi.mock("../src/realtime/events.ts", () => rt);

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

const notify = vi.hoisted(() => ({
  notifyEscalation: vi.fn(),
  notifyIgCommentAttention: vi.fn(),
  notifyEscalationClaimed: vi.fn(),
  notifyEscalationAssigned: vi.fn(),
}));
vi.mock("../src/services/notify.ts", () => notify);

const sendMessage = vi.fn();
vi.mock("../src/services/send.ts", () => ({ sendMessage }));

const users = [
  { id: "admin-1", businessId: "biz-1", name: "Asha", role: "admin", active: true },
  { id: "staff-1", businessId: "biz-1", name: "Priya", role: "staff", active: true },
  { id: "staff-2", businessId: "biz-1", name: "Anu", role: "staff", active: true },
];

const conv = {
  id: "conv-1",
  businessId: "biz-1",
  customerId: "cust-1",
  channelId: "chan-1",
  state: "escalated",
  tag: null,
  windowClosesAt: new Date(Date.now() + 60 * 60 * 1000),
};

const openEscalation = (over: Record<string, any> = {}) => ({
  id: "esc-1",
  businessId: "biz-1",
  conversationId: "conv-1",
  reason: "intent_refund",
  assignedToUserId: null,
  assignedByUserId: null,
  assignedAt: null,
  assignNote: null,
  resolvedAt: null,
  resolvedByUserId: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  ...over,
});

let app: any;
let adminToken: string;
let staffToken: string;
let staff2Token: string;

beforeAll(async () => {
  const { buildServer } = await import("../src/index.ts");
  app = await buildServer();
  await app.ready();
  adminToken = app.jwt.sign({ sub: "admin-1", businessId: "biz-1", role: "admin", name: "Asha" });
  staffToken = app.jwt.sign({ sub: "staff-1", businessId: "biz-1", role: "staff", name: "Priya" });
  staff2Token = app.jwt.sign({ sub: "staff-2", businessId: "biz-1", role: "staff", name: "Anu" });
});

const seed = (esc: Record<string, any> = {}) => {
  fake.reset({ users, conversations: [conv], escalations: [openEscalation(esc)], audit_log: [] });
  // The reply route loads conversation + customer + channel in one joined select.
  fake.onSelect = (q) =>
    q.table === "conversations" && q.joins.length > 0
      ? [{ conversation: { ...conv }, customer: { id: "cust-1", name: "Meera", handleOrPhone: "meera_ig" }, channel: { id: "chan-1", type: "instagram" } }]
      : undefined;
};

beforeEach(() => {
  seed();
  sendMessage.mockReset();
  Object.values(rt).forEach((fn) => fn.mockClear());
  Object.values(notify).forEach((fn) => fn.mockClear());
});

const claim = (token: string, payload: Record<string, any> = {}) =>
  app.inject({ method: "POST", url: "/escalations/esc-1/claim", headers: { authorization: `Bearer ${token}` }, payload });
const assign = (token: string, payload: Record<string, any>) =>
  app.inject({ method: "POST", url: "/escalations/esc-1/assign", headers: { authorization: `Bearer ${token}` }, payload });
const replyAs = (token: string) =>
  app.inject({ method: "POST", url: "/conversations/conv-1/reply", headers: { authorization: `Bearer ${token}` }, payload: { text: "Hi" } });
const resolveAs = (token: string) =>
  app.inject({ method: "POST", url: "/conversations/conv-1/resolve", headers: { authorization: `Bearer ${token}` } });
const history = (token: string) =>
  app.inject({ method: "GET", url: "/escalations/esc-1/history", headers: { authorization: `Bearer ${token}` } });

describe("POST /escalations/:id/claim", () => {
  it("lets staff claim an unassigned open escalation, with a note", async () => {
    const res = await claim(staffToken, { note: "  I'll call her  " });

    expect(res.statusCode).toBe(200);
    expect(res.json().escalation).toMatchObject({
      id: "esc-1",
      assignedToUserId: "staff-1",
      assignedByUserId: null,
      assignNote: "I'll call her",
      assignedTo: { id: "staff-1", name: "Priya" },
    });
    expect(fake.rows("escalations")[0]).toMatchObject({ assignedToUserId: "staff-1", assignedByUserId: null, assignNote: "I'll call her" });
    expect(fake.rows("escalations")[0].assignedAt).toBeInstanceOf(Date);

    // Atomic: the claim UPDATE itself requires open + unassigned.
    const [where] = fake.wheres({ op: "update", table: "escalations" });
    expect(where!.sql).toContain(`"escalations"."resolved_at" is null`);
    expect(where!.sql).toContain(`"escalations"."assigned_to_user_id" is null`);

    expect(fake.rows("audit_log")).toEqual([
      expect.objectContaining({
        action: "escalation_claimed",
        actorId: "staff-1",
        actorType: "staff",
        conversationId: "conv-1",
        escalationId: "esc-1",
        targetUserId: "staff-1",
        details: { note: "I'll call her", fromUserId: null, fromUserName: null, toUserId: "staff-1", toUserName: "Priya", method: "claimed" },
      }),
    ]);
    expect(rt.emitEscalationClaimed).toHaveBeenCalledWith("biz-1", {
      escalationId: "esc-1",
      conversationId: "conv-1",
      assignedToUserId: "staff-1",
    });
    expect(notify.notifyEscalationClaimed).toHaveBeenCalledWith(
      expect.objectContaining({ claimedByUserId: "staff-1", claimedByName: "Priya", note: "I'll call her" }),
    );
  });

  it("stores a null note when none is given", async () => {
    const res = await claim(staffToken);
    expect(res.statusCode).toBe(200);
    expect(res.json().escalation.assignNote).toBeNull();
  });

  it("returns 409 ESCALATION_ALREADY_CLAIMED on a second claim", async () => {
    expect((await claim(staffToken)).statusCode).toBe(200);
    const res = await claim(staff2Token);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "ESCALATION_ALREADY_CLAIMED", error: "Already picked up by Priya" });
    expect(fake.rows("escalations")[0].assignedToUserId).toBe("staff-1");
    expect(fake.rows("audit_log")).toHaveLength(1);
    expect(rt.emitEscalationClaimed).toHaveBeenCalledTimes(1);
  });

  it("returns 409 when the escalation is assigned to another staff member", async () => {
    seed({ assignedToUserId: "staff-2", assignedByUserId: "admin-1" });
    const res = await claim(staffToken);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "ESCALATION_ALREADY_CLAIMED", error: "Already picked up by Anu" });
    expect(fake.rows("escalations")[0].assignedToUserId).toBe("staff-2");
  });

  it("returns 409 ESCALATION_RESOLVED for a resolved escalation", async () => {
    seed({ resolvedAt: new Date() });
    const res = await claim(staffToken);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("ESCALATION_RESOLVED");
  });

  it("returns 404 for an escalation in another business", async () => {
    seed({ businessId: "biz-2" });
    const res = await claim(staffToken);
    expect(res.statusCode).toBe(404);
  });

  it("rejects notes over 500 characters", async () => {
    const res = await claim(staffToken, { note: "x".repeat(501) });
    expect(res.statusCode).toBe(400);
    expect(fake.rows("escalations")[0].assignedToUserId).toBeNull();
  });

  it("admin can claim too (no admin push)", async () => {
    const res = await claim(adminToken);
    expect(res.statusCode).toBe(200);
    expect(fake.rows("audit_log")[0]).toMatchObject({ actorType: "admin", targetUserId: "admin-1" });
    expect(notify.notifyEscalationClaimed).not.toHaveBeenCalled();
  });
});

describe("POST /escalations/:id/assign (notes + audit)", () => {
  it("stores the note and records from/to users in the audit row", async () => {
    seed({ assignedToUserId: "staff-2" });
    const res = await assign(adminToken, { userId: "staff-1", note: "She speaks Malayalam" });

    expect(res.statusCode).toBe(200);
    expect(res.json().escalation).toMatchObject({
      assignedToUserId: "staff-1",
      assignedByUserId: "admin-1",
      assignNote: "She speaks Malayalam",
      assignedTo: { id: "staff-1", name: "Priya" },
    });
    expect(fake.rows("audit_log")[0]).toMatchObject({
      action: "escalation_assigned",
      actorType: "admin",
      targetUserId: "staff-1",
      details: {
        assignedToUserId: "staff-1",
        note: "She speaks Malayalam",
        fromUserId: "staff-2",
        fromUserName: "Anu",
        toUserId: "staff-1",
        toUserName: "Priya",
        method: "assigned",
      },
    });
    // Compare-and-set on the previous assignee.
    const [where] = fake.wheres({ op: "update", table: "escalations" });
    expect(where!.sql).toContain(`"escalations"."assigned_to_user_id" = $`);
    expect(where!.params).toContain("staff-2");
    expect(notify.notifyEscalationAssigned).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeUserId: "staff-1", assignedByName: "Asha", note: "She speaks Malayalam" }),
    );
  });

  it("admin can override a claim; unassigning clears the note", async () => {
    await claim(staffToken, { note: "mine" });
    const res = await assign(adminToken, { userId: null, note: "ignored" });

    expect(res.statusCode).toBe(200);
    expect(fake.rows("escalations")[0]).toMatchObject({ assignedToUserId: null, assignNote: null });
    expect(fake.rows("audit_log")[1]).toMatchObject({
      action: "escalation_unassigned",
      details: { note: null, fromUserId: "staff-1", fromUserName: "Priya", toUserId: null, toUserName: null, method: "unassigned" },
    });
    expect(rt.emitEscalationAssigned).toHaveBeenLastCalledWith(
      "biz-1",
      { escalationId: "esc-1", conversationId: "conv-1", assignedToUserId: null },
      "staff-1",
    );
  });

  it("returns 409 ESCALATION_CHANGED when the assignee changed after it was read", async () => {
    // Simulate a claim landing between the route's read and its update.
    const original = fake.onSelect;
    fake.onSelect = (q) => {
      if (q.table === "escalations" && q.op === "select" && fake.rows("escalations")[0].assignedToUserId === null) {
        const snapshot = [{ ...fake.rows("escalations")[0] }];
        fake.rows("escalations")[0].assignedToUserId = "staff-2";
        return snapshot;
      }
      return original(q);
    };
    const res = await assign(adminToken, { userId: "staff-1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("ESCALATION_CHANGED");
    expect(fake.rows("escalations")[0].assignedToUserId).toBe("staff-2");
    expect(fake.rows("audit_log")).toHaveLength(0);
  });

  it("forbids staff from assigning (403)", async () => {
    const res = await assign(staffToken, { userId: "staff-1", note: "me" });
    expect(res.statusCode).toBe(403);
    expect(fake.rows("escalations")[0].assignedToUserId).toBeNull();
  });
});

describe("Staff must claim before replying or resolving", () => {
  it("staff reply on an unassigned escalation → 403 CLAIM_REQUIRED", async () => {
    const res = await replyAs(staffToken);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "CLAIM_REQUIRED", error: "Pick up this escalation first" });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("staff resolve on an unassigned escalation → 403 CLAIM_REQUIRED", async () => {
    const res = await resolveAs(staffToken);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("CLAIM_REQUIRED");
    expect(fake.rows("escalations")[0].resolvedAt).toBeNull();
  });

  it("staff catalogue share on an unassigned escalation → 403 CLAIM_REQUIRED", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/conversations/conv-1/catalogue",
      headers: { authorization: `Bearer ${staffToken}` },
      payload: { productIds: ["p-1"] },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("CLAIM_REQUIRED");
  });

  it("staff whose escalation belongs to someone else → 403 FORBIDDEN", async () => {
    seed({ assignedToUserId: "staff-2" });
    const res = await replyAs(staffToken);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("FORBIDDEN");
  });

  it("staff can reply and resolve after claiming", async () => {
    expect((await claim(staffToken)).statusCode).toBe(200);
    const reply = await replyAs(staffToken);
    expect(reply.statusCode).toBe(201);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    const resolved = await resolveAs(staffToken);
    expect(resolved.statusCode).toBe(200);
    expect(fake.rows("escalations")[0].resolvedAt).toBeInstanceOf(Date);
    // The resolve audit row is linked to the escalation so it shows in its history.
    expect(fake.rows("audit_log").at(-1)).toMatchObject({ action: "conversation_resolved", escalationId: "esc-1" });
  });

  it("admin reply and resolve are unaffected by claiming", async () => {
    expect((await replyAs(adminToken)).statusCode).toBe(201);
    expect((await resolveAs(adminToken)).statusCode).toBe(200);
  });
});

describe("GET /escalations/:id/history", () => {
  const seedHistory = (esc: Record<string, any> = {}) => {
    seed(esc);
    fake.tables.audit_log = [
      { id: "a1", businessId: "biz-1", escalationId: "esc-1", actorId: null, actorType: "ai", action: "escalation_created", details: { reason: "intent_refund" }, createdAt: new Date("2026-12-01T10:00:00Z") },
      { id: "a2", businessId: "biz-1", escalationId: "esc-1", actorId: "staff-1", actorType: "staff", action: "escalation_claimed", details: { note: "on it", fromUserId: null, toUserId: "staff-1", method: "claimed" }, createdAt: new Date("2026-12-01T10:05:00Z") },
      { id: "a3", businessId: "biz-1", escalationId: "esc-1", actorId: "admin-1", actorType: "admin", action: "escalation_assigned", details: { assignedToUserId: "staff-2", fromUserId: "staff-1", toUserId: "staff-2", note: null, method: "assigned" }, createdAt: new Date("2026-12-01T10:10:00Z") },
      { id: "a4", businessId: "biz-1", escalationId: "esc-1", actorId: "staff-2", actorType: "staff", action: "reply_sent", details: {}, createdAt: new Date("2026-12-01T10:11:00Z") },
      { id: "a5", businessId: "biz-2", escalationId: "esc-1", actorId: "x", actorType: "admin", action: "escalation_assigned", details: {}, createdAt: new Date("2026-12-01T10:12:00Z") },
    ];
  };

  it("admin reads the full trail with names, ascending", async () => {
    seedHistory({ assignedToUserId: "staff-2" });
    const res = await history(adminToken);
    expect(res.statusCode).toBe(200);
    const items = res.json().history;
    expect(items.map((i: any) => i.id)).toEqual(["a1", "a2", "a3"]);
    expect(items[0]).toEqual({
      id: "a1", action: "escalation_created", at: "2026-12-01T10:00:00.000Z",
      actorId: null, actorName: null, actorType: "ai",
      fromUserId: null, fromUserName: null, toUserId: null, toUserName: null, note: null, method: null,
    });
    expect(items[1]).toMatchObject({ action: "escalation_claimed", actorName: "Priya", toUserId: "staff-1", toUserName: "Priya", note: "on it", method: "claimed" });
    expect(items[2]).toMatchObject({ actorName: "Asha", fromUserName: "Priya", toUserName: "Anu", method: "assigned", note: null });
  });

  it("the assignee can read it", async () => {
    seedHistory({ assignedToUserId: "staff-2" });
    const res = await history(staff2Token);
    expect(res.statusCode).toBe(200);
    expect(res.json().history).toHaveLength(3);
  });

  it("other staff get 403, including on an unassigned escalation", async () => {
    seedHistory({ assignedToUserId: "staff-2" });
    expect((await history(staffToken)).statusCode).toBe(403);
    seedHistory();
    expect((await history(staffToken)).statusCode).toBe(403);
  });

  it("returns 404 for an escalation in another business", async () => {
    seedHistory({ businessId: "biz-2" });
    expect((await history(adminToken)).statusCode).toBe(404);
  });
});

describe("Escalation read views", () => {
  it("GET /escalations returns assignNote and assignedBy (null when self-claimed)", async () => {
    const row = (esc: Record<string, any>, assignedBy: any) => ({
      escalation: openEscalation(esc),
      conversation: { ...conv },
      customer: { id: "cust-1", name: "Meera", handleOrPhone: "meera_ig" },
      channel: { id: "chan-1", type: "instagram" },
      assignedTo: esc.assignedToUserId ? { id: esc.assignedToUserId, name: "Priya" } : { id: null, name: null },
      assignedBy,
      lastMessage: { content: null, senderType: null, createdAt: null },
    });
    fake.onSelect = (q) =>
      q.table === "escalations" && q.joins.length > 0
        ? [
            row({ id: "esc-1", assignedToUserId: "staff-1", assignNote: "mine" }, { id: null, name: null }),
            row({ id: "esc-2", assignedToUserId: "staff-1", assignedByUserId: "admin-1", assignNote: "pls" }, { id: "admin-1", name: "Asha" }),
          ]
        : undefined;

    const res = await app.inject({ method: "GET", url: "/escalations", headers: { authorization: `Bearer ${adminToken}` } });
    expect(res.statusCode).toBe(200);
    const [a, b] = res.json().escalations;
    expect(a).toMatchObject({ assignNote: "mine", assignedBy: null, assignedTo: { id: "staff-1", name: "Priya" } });
    expect(b).toMatchObject({ assignNote: "pls", assignedBy: { id: "admin-1", name: "Asha" } });
  });

  it("staff can still read an unassigned escalated conversation; openEscalation carries assignNote/assignedTo/assignedBy", async () => {
    fake.onSelect = (q) => {
      if (q.table === "conversations" && q.joins.length > 0) {
        return [{ conversation: { ...conv }, customer: { id: "cust-1", name: "Meera", handleOrPhone: "meera_ig" }, channel: { id: "chan-1", type: "instagram" } }];
      }
      if (q.table === "escalations" && q.joins.length > 0) {
        return [{ escalation: openEscalation(), assignedTo: { id: null, name: null }, assignedBy: { id: null, name: null } }];
      }
      return undefined;
    };
    const res = await app.inject({ method: "GET", url: "/conversations/conv-1", headers: { authorization: `Bearer ${staffToken}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation.openEscalation).toMatchObject({
      id: "esc-1",
      assignedToUserId: null,
      assignNote: null,
      assignedTo: null,
      assignedBy: null,
    });
  });
});
