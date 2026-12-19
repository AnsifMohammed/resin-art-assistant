import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render, type FakeQuery } from "./fakeDb.ts";

applyTestEnv();
// Ensure local disk resume fallback is exercised cleanly in tests
delete process.env.CLOUDINARY_CLOUD_NAME;
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;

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

vi.mock("../src/db/index.ts", async () => (await import("./fakeDb.ts")).fakeDbModule());

function makeMultipart(opts: { fieldName?: string; filename: string; contentType: string; content: Buffer }) {
  const boundary = "----KnowvyaResumeTestBoundary789";
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${opts.fieldName ?? "file"}"; filename="${opts.filename}"\r\n` +
      `Content-Type: ${opts.contentType}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    payload: Buffer.concat([head, opts.content, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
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
  hrToken = app.jwt.sign({ sub: "hr-1", businessId: "biz-resume-test", role: "hr_manager", name: "Kavya HR" });
  leadToken = app.jwt.sign({ sub: "lead-1", businessId: "biz-resume-test", role: "team_lead", name: "Arjun Lead" });
  empToken = app.jwt.sign({ sub: "emp-1", businessId: "biz-resume-test", role: "employee", name: "Neha" });
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.CLOUDINARY_CLOUD_NAME;
  delete process.env.CLOUDINARY_API_KEY;
  delete process.env.CLOUDINARY_API_SECRET;
  fake.reset({
    users: [
      { id: "hr-1", businessId: "biz-resume-test", role: "hr_manager", active: true },
      { id: "lead-1", businessId: "biz-resume-test", role: "team_lead", active: true },
      { id: "emp-1", businessId: "biz-resume-test", role: "employee", active: true },
    ],
    customers: [
      {
        id: "cust-assigned",
        businessId: "biz-resume-test",
        name: "Maya Resume",
        assignedToUserId: "emp-1",
        resumeUrl: null,
        resumeFileName: null,
        resumeMimeType: null,
        resumeSizeBytes: null,
      },
      {
        id: "cust-hr-only",
        businessId: "biz-resume-test",
        name: "Private Lead",
        assignedToUserId: "hr-1",
        resumeUrl: null,
        resumeFileName: null,
        resumeMimeType: null,
        resumeSizeBytes: null,
      },
    ],
    conversations: [
      { id: "conv-1", businessId: "biz-resume-test", customerId: "cust-assigned" },
      { id: "conv-2", businessId: "biz-resume-test", customerId: "cust-hr-only" },
    ],
    escalations: [],
    audit_log: [],
  });
  fake.onSelect = (q: FakeQuery) => {
    if (q.table === "escalations") {
      // No open escalations by default
      const rendered = render(q.where);
      const convId = rendered.params[0];
      return fake.rows("escalations").filter((e) => e.conversationId === convId && !e.resolvedAt);
    }
    return undefined;
  };
});

afterEach(async () => {
  const { BACKEND_ROOT } = await import("../src/config.ts");
  await rm(resolve(BACKEND_ROOT, "uploads", "resumes", "biz-resume-test"), { recursive: true, force: true });
});

describe("Resume upload & download endpoints (P1 F)", () => {
  it("POST /customers/:id/resume accepts valid PDF, sanitizes path-traversal filename, and allows role-gated GET download", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "utf8");
    const mp = makeMultipart({
      filename: "../../evil/Maya_CV<script>.pdf",
      contentType: "application/pdf",
      content: pdfBytes,
    });

    const uploadRes = await app.inject({
      method: "POST",
      url: "/customers/cust-assigned/resume",
      headers: {
        authorization: `Bearer ${leadToken}`,
        "content-type": mp.contentType,
      },
      payload: mp.payload,
    });

    expect(uploadRes.statusCode).toBe(201);
    const body = uploadRes.json();
    expect(body.ok).toBe(true);
    expect(body.resume.mimeType).toBe("application/pdf");
    expect(body.resume.fileName).not.toContain("..");
    expect(body.resume.fileName).not.toContain("/");
    expect(body.resume.fileName).toMatch(/\.pdf$/);
    expect(fake.rows("audit_log").some((a) => a.action === "resume_uploaded")).toBe(true);

    // Assigned employee can view inline & download
    const getEmp = await app.inject({
      method: "GET",
      url: "/customers/cust-assigned/resume?download=1",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(getEmp.statusCode).toBe(200);
    expect(getEmp.headers["x-content-type-options"]).toBe("nosniff");
    expect(getEmp.headers["content-disposition"]).toContain("attachment;");
    expect(Buffer.from(getEmp.rawPayload).toString("utf8")).toContain("%PDF-1.4");
  });

  it("POST /customers/:id/resume rejects spoofed PDF magic bytes and forbidden extensions", async () => {
    const spoofed = makeMultipart({
      filename: "resume.pdf",
      contentType: "application/pdf",
      content: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
    });
    const res1 = await app.inject({
      method: "POST",
      url: "/customers/cust-assigned/resume",
      headers: { authorization: `Bearer ${hrToken}`, "content-type": spoofed.contentType },
      payload: spoofed.payload,
    });
    expect(res1.statusCode).toBe(400);

    const badExt = makeMultipart({
      filename: "payload.html",
      contentType: "text/html",
      content: Buffer.from("<html>hello</html>", "utf8"),
    });
    const res2 = await app.inject({
      method: "POST",
      url: "/customers/cust-assigned/resume",
      headers: { authorization: `Bearer ${hrToken}`, "content-type": badExt.contentType },
      payload: badExt.payload,
    });
    expect(res2.statusCode).toBe(400);
  });

  it("GET /customers/:id/resume blocks employee & team_lead from HR-assigned candidate resumes", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\n%%EOF\n", "utf8");
    const mp = makeMultipart({ filename: "hr-only.pdf", contentType: "application/pdf", content: pdfBytes });
    await app.inject({
      method: "POST",
      url: "/customers/cust-hr-only/resume",
      headers: { authorization: `Bearer ${hrToken}`, "content-type": mp.contentType },
      payload: mp.payload,
    });

    const empDenied = await app.inject({
      method: "GET",
      url: "/customers/cust-hr-only/resume",
      headers: { authorization: `Bearer ${empToken}` },
    });
    expect(empDenied.statusCode).toBe(403);

    const leadDenied = await app.inject({
      method: "GET",
      url: "/customers/cust-hr-only/resume",
      headers: { authorization: `Bearer ${leadToken}` },
    });
    expect(leadDenied.statusCode).toBe(403);

    const hrAllowed = await app.inject({
      method: "GET",
      url: "/customers/cust-hr-only/resume",
      headers: { authorization: `Bearer ${hrToken}` },
    });
    expect(hrAllowed.statusCode).toBe(200);
  });
});
