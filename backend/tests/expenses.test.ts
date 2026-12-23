import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "./env.ts";
import { fake, render, type FakeQuery } from "./fakeDb.ts";

applyTestEnv();

vi.mock("../src/lib/userStatus.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/userStatus.ts")>()),
  assertUserActive: async () => {},
}));

vi.mock("../src/db/index.ts", async () => ({
  ...(await (await import("./fakeDb.ts")).fakeDbModule()),
}));

import Fastify from "fastify";
import fjwt from "@fastify/jwt";
import { errorHandler } from "../src/lib/errors.ts";
import { buildExpensesCsv, computeExpenseSummary, csvCell, slugifyFieldKey, validateCustomFields } from "../src/lib/expenses.ts";
import { expenseRoutes } from "../src/routes/expenses.ts";

let app: any;
let adminToken: string;
let staffToken: string;
let otherBizAdminToken: string;

beforeAll(async () => {
  app = Fastify();
  app.setErrorHandler(errorHandler);
  await app.register(fjwt, { secret: process.env.JWT_SECRET! });
  await app.register(expenseRoutes);
  await app.ready();
  adminToken = app.jwt.sign({ sub: "admin-1", businessId: "biz-1", role: "admin", name: "Asha" });
  staffToken = app.jwt.sign({ sub: "staff-1", businessId: "biz-1", role: "staff", name: "Priya" });
  otherBizAdminToken = app.jwt.sign({ sub: "admin-2", businessId: "biz-2", role: "admin", name: "Other" });
}, 30_000);

beforeEach(() => {
  fake.reset({
    expense_categories: [
      { id: "cat-sales", businessId: "biz-1", name: "Sales", type: "income", color: "#10B981", isDefault: true, active: true, sortOrder: 10 },
      { id: "cat-rent", businessId: "biz-1", name: "Rent", type: "expense", color: "#EF4444", isDefault: true, active: true, sortOrder: 50 },
      { id: "cat-purchase", businessId: "biz-1", name: "Purchases / Raw Materials", type: "expense", color: "#F97316", isDefault: true, active: true, sortOrder: 40 },
      { id: "cat-other-biz", businessId: "biz-2", name: "Rent", type: "expense", color: "#EF4444", isDefault: true, active: true, sortOrder: 50 },
    ],
    expense_field_definitions: [
      {
        id: "fld-gst",
        businessId: "biz-1",
        key: "gst_percent",
        label: "GST %",
        fieldType: "select",
        appliesTo: "expense",
        options: ["0%", "5%", "12%", "18%"],
        required: true,
        active: true,
        sortOrder: 10,
      },
      {
        id: "fld-branch",
        businessId: "biz-1",
        key: "branch",
        label: "Branch",
        fieldType: "text",
        appliesTo: "all",
        options: [],
        required: false,
        active: true,
        sortOrder: 20,
      },
    ],
    expense_entries: [
      {
        id: "exp-1",
        businessId: "biz-1",
        type: "income",
        categoryId: "cat-sales",
        title: "Custom Clock Sale",
        amount: "5000.00",
        entryDate: "2026-12-05",
        paymentMethod: "upi",
        status: "paid",
        partyName: "Meera",
        referenceNo: "INV-001",
        notes: "Paid advance + balance",
        receiptUrl: null,
        customFields: { branch: "Kochi" },
        createdAt: new Date("2026-12-05T10:00:00Z"),
        updatedAt: new Date("2026-12-05T10:00:00Z"),
      },
      {
        id: "exp-2",
        businessId: "biz-1",
        type: "expense",
        categoryId: "cat-rent",
        title: "Studio Rent",
        amount: "1200.00",
        entryDate: "2026-12-01",
        paymentMethod: "bank_transfer",
        status: "paid",
        partyName: "Landlord",
        referenceNo: "RENT-DEC",
        notes: "=SUM(A1:A2)",
        receiptUrl: null,
        customFields: { gst_percent: "18%", branch: "Kochi" },
        createdAt: new Date("2026-12-01T10:00:00Z"),
        updatedAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        id: "exp-other-biz",
        businessId: "biz-2",
        type: "expense",
        categoryId: "cat-other-biz",
        title: "Other Biz Rent",
        amount: "9999.00",
        entryDate: "2026-12-02",
        paymentMethod: "cash",
        status: "paid",
        partyName: null,
        referenceNo: null,
        notes: null,
        receiptUrl: null,
        customFields: {},
        createdAt: new Date("2026-12-02T10:00:00Z"),
        updatedAt: new Date("2026-12-02T10:00:00Z"),
      },
    ],
    payments: [
      { id: "pay-1", businessId: "biz-1", amount: 2400, status: "paid", paidAt: new Date("2026-12-10T10:00:00Z") },
      { id: "pay-2", businessId: "biz-1", amount: 500, status: "pending", paidAt: null },
    ],
    audit_log: [],
  });

  fake.onSelect = (q: FakeQuery) => {
    if (q.table === "expense_entries" && q.fields && "count" in q.fields) {
      const biz = render(q.where).params[0];
      return [{ count: fake.rows("expense_entries").filter((e) => e.businessId === biz).length }];
    }
    return undefined;
  };
});

describe("Pure expense helpers", () => {
  it("slugifies field labels into safe snake_case keys", () => {
    expect(slugifyFieldKey("GST % Rate!")).toBe("gst_rate");
  });

  it("validates dynamic custom fields by type, scope, options, and required flag", () => {
    const defs = [
      { key: "gst", label: "GST %", fieldType: "select", appliesTo: "expense", options: ["5%", "18%"], required: true, active: true },
      { key: "qty", label: "Qty", fieldType: "number", appliesTo: "all", options: [], required: false, active: true },
    ];
    expect(validateCustomFields("expense", defs, {})).toEqual({
      ok: false,
      error: 'Custom field "GST %" is required',
    });
    expect(validateCustomFields("expense", defs, { gst: "99%" }).ok).toBe(false);
    expect(validateCustomFields("expense", defs, { gst: "18%", qty: "4" })).toEqual({
      ok: true,
      values: { gst: "18%", qty: 4 },
    });
    // Expense-only required field does not block income entries
    expect(validateCustomFields("income", defs, {})).toEqual({ ok: true, values: {} });
  });

  it("escapes CSV quotes and neutralizes spreadsheet formula injection", () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('Resin, "Glossy"')).toBe('"Resin, ""Glossy"""');

    const csv = buildExpensesCsv(
      fake.rows("expense_entries").filter((e) => e.businessId === "biz-1"),
      new Map(fake.rows("expense_categories").map((c) => [c.id, c])),
      fake.rows("expense_field_definitions"),
    );
    expect(csv).toContain("GST %,Branch");
    expect(csv).toContain("'=SUM(A1:A2)");
  });

  it("computes summary totals excluding cancelled and separating pending + orderSalesTotal", () => {
    const summary = computeExpenseSummary(
      [
        { id: "1", type: "income", categoryId: "cat-sales", title: "A", amount: "1000.50", entryDate: "2026-12-01", paymentMethod: "upi", status: "paid", partyName: null, referenceNo: null, notes: null, customFields: {} },
        { id: "2", type: "expense", categoryId: "cat-rent", title: "B", amount: "400.25", entryDate: "2026-12-02", paymentMethod: "cash", status: "paid", partyName: null, referenceNo: null, notes: null, customFields: {} },
        { id: "3", type: "expense", categoryId: "cat-rent", title: "C", amount: "200", entryDate: "2026-12-03", paymentMethod: "cash", status: "pending", partyName: null, referenceNo: null, notes: null, customFields: {} },
        { id: "4", type: "expense", categoryId: "cat-rent", title: "D", amount: "999", entryDate: "2026-12-04", paymentMethod: "cash", status: "cancelled", partyName: null, referenceNo: null, notes: null, customFields: {} },
      ],
      new Map(fake.rows("expense_categories").map((c) => [c.id, c])),
      2400,
    );
    expect(summary).toMatchObject({
      totalIncome: 1000.5,
      totalExpense: 400.25,
      netProfit: 600.25,
      pendingExpense: 200,
      orderSalesTotal: 2400,
      entryCount: 3,
    });
  });
});

describe("RBAC & Admin-only /expenses endpoints", () => {
  it("blocks anonymous (401) and staff (403) from every expenses route", async () => {
    const routes = [
      ["GET", "/expenses"],
      ["GET", "/expenses/summary"],
      ["GET", "/expenses/export"],
      ["GET", "/expenses/categories"],
      ["GET", "/expenses/fields"],
      ["POST", "/expenses"],
      ["POST", "/expenses/categories"],
      ["POST", "/expenses/fields"],
    ] as const;

    for (const [method, url] of routes) {
      const anon = await app.inject({ method, url });
      expect(anon.statusCode).toBe(401);

      const staff = await app.inject({ method, url, headers: { authorization: `Bearer ${staffToken}` } });
      expect(staff.statusCode).toBe(403);
    }
  });

  it("scopes GET /expenses and GET /expenses/summary to caller business and separates orderSalesTotal", async () => {
    const listRes = await app.inject({
      method: "GET",
      url: "/expenses",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().entries.map((e: any) => e.id).sort()).toEqual(["exp-1", "exp-2"]);

    const sumRes = await app.inject({
      method: "GET",
      url: "/expenses/summary",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(sumRes.statusCode).toBe(200);
    expect(sumRes.json()).toMatchObject({
      totalIncome: 5000,
      totalExpense: 1200,
      netProfit: 3800,
      orderSalesTotal: 2400,
    });
  });

  it("creates, updates, deletes an entry with custom field validation and audit logs", async () => {
    // Missing required expense custom field (gst_percent)
    const missingCf = await app.inject({
      method: "POST",
      url: "/expenses",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        type: "expense",
        categoryId: "cat-purchase",
        title: "Epoxy resin 5kg",
        amount: 3200,
        entryDate: "2026-12-15",
        paymentMethod: "upi",
        status: "paid",
      },
    });
    expect(missingCf.statusCode).toBe(400);

    // Valid creation
    const createRes = await app.inject({
      method: "POST",
      url: "/expenses",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        type: "expense",
        categoryId: "cat-purchase",
        title: "Epoxy resin 5kg",
        amount: 3200,
        entryDate: "2026-12-15",
        paymentMethod: "upi",
        status: "pending",
        customFields: { gst_percent: "18%", branch: "Thrissur" },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const id = createRes.json().entry.id;
    expect(createRes.json().entry.customFields).toEqual({ gst_percent: "18%", branch: "Thrissur" });

    // Other business admin cannot update/delete it
    const crossUpdate = await app.inject({
      method: "PATCH",
      url: `/expenses/${id}`,
      headers: { authorization: `Bearer ${otherBizAdminToken}` },
      payload: { status: "paid" },
    });
    expect(crossUpdate.statusCode).toBe(404);

    // Mark paid
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/expenses/${id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { status: "paid" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().entry.status).toBe("paid");

    // Delete
    const delRes = await app.inject({
      method: "DELETE",
      url: `/expenses/${id}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(fake.rows("audit_log").map((a) => a.action)).toEqual([
      "expense_created",
      "expense_updated",
      "expense_deleted",
    ]);
  });

  it("streams CSV export with formula neutralization and logs expenses_exported", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/expenses/export",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body).toContain("Custom Clock Sale");
    expect(res.body).toContain("'=SUM(A1:A2)");
    expect(res.body).not.toContain("Other Biz Rent");
    expect(fake.rows("audit_log").some((a) => a.action === "expenses_exported")).toBe(true);
  });

  it("manages custom categories and custom field definitions", async () => {
    const catRes = await app.inject({
      method: "POST",
      url: "/expenses/categories",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: "Studio Maintenance", type: "expense", color: "#3B82F6" },
    });
    expect(catRes.statusCode).toBe(201);
    expect(catRes.json().category.name).toBe("Studio Maintenance");

    const badField = await app.inject({
      method: "POST",
      url: "/expenses/fields",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { label: "Tax Type", fieldType: "select", appliesTo: "expense", options: [] },
    });
    expect(badField.statusCode).toBe(400);

    const fieldRes = await app.inject({
      method: "POST",
      url: "/expenses/fields",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { label: "Asset Tag", fieldType: "text", appliesTo: "expense", required: false },
    });
    expect(fieldRes.statusCode).toBe(201);
    expect(fieldRes.json().field.key).toBe("asset_tag");
  });
});
