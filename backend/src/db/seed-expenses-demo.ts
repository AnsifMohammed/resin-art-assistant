import "dotenv/config";
import dayjs from "dayjs";
import { eq } from "drizzle-orm";
import { db, sql } from "./index.ts";
import {
  businesses,
  expenseCategories,
  expenseEntries,
  expenseFieldDefinitions,
  users,
} from "./schema.ts";
import { DEFAULT_EXPENSE_CATEGORIES } from "../lib/expenses.ts";

async function main() {
  const [biz] = await db.select({ id: businesses.id, name: businesses.name }).from(businesses).limit(1);
  if (!biz) {
    throw new Error("No business found in database. Run db:seed first.");
  }
  const businessId = biz.id;

  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.businessId, businessId))
    .limit(1);
  const adminId = admin?.id ?? null;

  // 1. Seed default categories (idempotent) + 1 custom category
  const existingCats = await db
    .select()
    .from(expenseCategories)
    .where(eq(expenseCategories.businessId, businessId));

  const catByName = new Map(existingCats.map((c) => [`${c.type}:${c.name.toLowerCase()}`, c]));

  const desiredCats = [
    ...DEFAULT_EXPENSE_CATEGORIES.map((c, idx) => ({
      id: `demo-exp-cat-${idx + 1}`,
      ...c,
      isDefault: true,
    })),
    {
      id: "demo-exp-cat-custom-maint",
      name: "Studio Maintenance",
      type: "expense" as const,
      color: "#0EA5E9",
      sortOrder: 120,
      isDefault: false,
    },
  ];

  for (const c of desiredCats) {
    const key = `${c.type}:${c.name.toLowerCase()}`;
    if (catByName.has(key)) continue;
    const [inserted] = await db
      .insert(expenseCategories)
      .values({
        id: c.id,
        businessId,
        name: c.name,
        type: c.type,
        color: c.color,
        isDefault: c.isDefault,
        active: true,
        sortOrder: c.sortOrder,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) catByName.set(key, inserted);
  }

  // Re-fetch to guarantee IDs exist
  const allCats = await db
    .select()
    .from(expenseCategories)
    .where(eq(expenseCategories.businessId, businessId));
  const getCatId = (type: "income" | "expense", name: string) =>
    allCats.find((c) => c.type === type && c.name.toLowerCase() === name.toLowerCase())?.id ??
    allCats.find((c) => c.type === type)?.id!;

  // 2. Seed custom fields (idempotent)
  const customFields = [
    {
      id: "demo-exp-fld-gst",
      key: "gst_percent",
      label: "GST %",
      fieldType: "select" as const,
      appliesTo: "all" as const,
      options: ["0%", "5%", "12%", "18%"],
      required: false,
      sortOrder: 10,
    },
    {
      id: "demo-exp-fld-location",
      key: "studio_location",
      label: "Studio / Branch",
      fieldType: "text" as const,
      appliesTo: "all" as const,
      options: [],
      required: false,
      sortOrder: 20,
    },
  ];

  for (const f of customFields) {
    await db
      .insert(expenseFieldDefinitions)
      .values({
        id: f.id,
        businessId,
        key: f.key,
        label: f.label,
        fieldType: f.fieldType,
        appliesTo: f.appliesTo,
        options: f.options,
        required: f.required,
        active: true,
        sortOrder: f.sortOrder,
      })
      .onConflictDoNothing();
  }

  // 3. Seed realistic entries across current and last 2 months
  const today = dayjs();
  const d = (monthsAgo: number, dayOfMonth: number) => {
    const m = today.subtract(monthsAgo, "month");
    const safeDay = Math.min(dayOfMonth, m.daysInMonth());
    return m.date(safeDay).format("YYYY-MM-DD");
  };

  const entries = [
    // Current month
    {
      id: "demo-exp-ent-01",
      type: "income" as const,
      categoryId: getCatId("income", "Sales"),
      title: "Weekend craft fair booth sales",
      amount: "18500.00",
      entryDate: d(0, 4),
      paymentMethod: "upi" as const,
      status: "paid" as const,
      partyName: "Walk-in Customers",
      referenceNo: "FAIR-DEC-01",
      notes: "Keychains, coasters, and bookmarks",
      customFields: { gst_percent: "12%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-02",
      type: "income" as const,
      categoryId: getCatId("income", "Custom Orders"),
      title: "Wedding varmala preservation frame (x2)",
      amount: "14000.00",
      entryDate: d(0, 10),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Ananya & Karthik",
      referenceNo: "INV-2026-104",
      notes: "Full payment received before dispatch",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-03",
      type: "expense" as const,
      categoryId: getCatId("expense", "Rent"),
      title: "Studio monthly rent",
      amount: "12000.00",
      entryDate: d(0, 1),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Menon Estates",
      referenceNo: "RENT-CUR",
      notes: "Workshop & display space",
      customFields: { gst_percent: "0%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-04",
      type: "expense" as const,
      categoryId: getCatId("expense", "Purchases / Raw Materials"),
      title: "Crystal epoxy resin 10kg + hardener",
      amount: "6800.00",
      entryDate: d(0, 3),
      paymentMethod: "upi" as const,
      status: "paid" as const,
      partyName: "ResinCraft Supplies",
      referenceNo: "RC-8821",
      notes: "UV-resistant clear casting resin",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-05",
      type: "expense" as const,
      categoryId: getCatId("expense", "Purchases / Raw Materials"),
      title: "Silicone molds, mica pigments & gold leaf",
      amount: "3450.00",
      entryDate: d(0, 8),
      paymentMethod: "card" as const,
      status: "paid" as const,
      partyName: "ArtVault India",
      referenceNo: "AV-4410",
      notes: "Clock & coaster mold set restock",
      customFields: { gst_percent: "12%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-06",
      type: "expense" as const,
      categoryId: getCatId("expense", "Utilities"),
      title: "Electricity & broadband bill",
      amount: "2150.00",
      entryDate: d(0, 12),
      paymentMethod: "upi" as const,
      status: "pending" as const,
      partyName: "KSEB / FiberNet",
      referenceNo: "UTIL-CUR",
      notes: "Due end of week",
      customFields: { gst_percent: "0%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-07",
      type: "expense" as const,
      categoryId: getCatId("expense", "Shipping & Packaging"),
      title: "Bubble wrap, corrugated boxes & courier",
      amount: "2600.00",
      entryDate: d(0, 14),
      paymentMethod: "upi" as const,
      status: "paid" as const,
      partyName: "DTDC Express",
      referenceNo: "DTDC-992",
      notes: "Protective packaging for fragile frames",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-08",
      type: "expense" as const,
      categoryId: getCatId("expense", "Marketing & Ads"),
      title: "Instagram Reels boost campaign",
      amount: "3500.00",
      entryDate: d(0, 16),
      paymentMethod: "card" as const,
      status: "paid" as const,
      partyName: "Meta Ads",
      referenceNo: "META-DEC",
      notes: "Holiday gifting promo",
      customFields: { gst_percent: "18%", studio_location: "Online" },
    },
    {
      id: "demo-exp-ent-09",
      type: "expense" as const,
      categoryId: getCatId("expense", "Studio Maintenance"),
      title: "Air purifier filter & workbench lighting",
      amount: "1900.00",
      entryDate: d(0, 18),
      paymentMethod: "cash" as const,
      status: "paid" as const,
      partyName: "Lakshmi Electricals",
      referenceNo: "LE-102",
      notes: "Resin curing safety ventilation",
      customFields: { gst_percent: "12%", studio_location: "Thrissur Studio" },
    },
    // Last month
    {
      id: "demo-exp-ent-10",
      type: "income" as const,
      categoryId: getCatId("income", "Sales"),
      title: "Diwali corporate gifting bulk order",
      amount: "42000.00",
      entryDate: d(1, 14),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Kochi Tech Hub",
      referenceNo: "INV-2026-089",
      notes: "60 personalized coaster sets",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-11",
      type: "expense" as const,
      categoryId: getCatId("expense", "Rent"),
      title: "Studio monthly rent",
      amount: "12000.00",
      entryDate: d(1, 1),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Menon Estates",
      referenceNo: "RENT-PREV",
      notes: null,
      customFields: { gst_percent: "0%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-12",
      type: "expense" as const,
      categoryId: getCatId("expense", "Purchases / Raw Materials"),
      title: "Resin pigments, clock movements & brass stands",
      amount: "9200.00",
      entryDate: d(1, 9),
      paymentMethod: "upi" as const,
      status: "paid" as const,
      partyName: "ResinCraft Supplies",
      referenceNo: "RC-8510",
      notes: "Bulk restock for gifting season",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-13",
      type: "expense" as const,
      categoryId: getCatId("expense", "Salaries"),
      title: "Studio assistant stipend",
      amount: "15000.00",
      entryDate: d(1, 28),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Priya",
      referenceNo: "SAL-PREV",
      notes: "Finishing, sanding & packing support",
      customFields: { gst_percent: "0%", studio_location: "Thrissur Studio" },
    },
    // 2 months ago
    {
      id: "demo-exp-ent-14",
      type: "income" as const,
      categoryId: getCatId("income", "Custom Orders"),
      title: "Ocean wave coffee table top",
      amount: "26000.00",
      entryDate: d(2, 18),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Rohan Nair",
      referenceNo: "INV-2026-061",
      notes: "3-coat epoxy ocean pour",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-15",
      type: "expense" as const,
      categoryId: getCatId("expense", "Rent"),
      title: "Studio monthly rent",
      amount: "12000.00",
      entryDate: d(2, 1),
      paymentMethod: "bank_transfer" as const,
      status: "paid" as const,
      partyName: "Menon Estates",
      referenceNo: "RENT-M2",
      notes: null,
      customFields: { gst_percent: "0%", studio_location: "Thrissur Studio" },
    },
    {
      id: "demo-exp-ent-16",
      type: "expense" as const,
      categoryId: getCatId("expense", "Equipment"),
      title: "Heat gun & digital weighing scale",
      amount: "4200.00",
      entryDate: d(2, 11),
      paymentMethod: "card" as const,
      status: "paid" as const,
      partyName: "Amazon Business",
      referenceNo: "AMZ-7721",
      notes: "Precision mixing tools",
      customFields: { gst_percent: "18%", studio_location: "Thrissur Studio" },
    },
  ];

  for (const e of entries) {
    await db
      .insert(expenseEntries)
      .values({
        id: e.id,
        businessId,
        type: e.type,
        categoryId: e.categoryId,
        title: e.title,
        amount: e.amount,
        entryDate: e.entryDate,
        paymentMethod: e.paymentMethod,
        status: e.status,
        partyName: e.partyName,
        referenceNo: e.referenceNo,
        notes: e.notes,
        customFields: e.customFields,
        createdByUserId: adminId,
        updatedByUserId: adminId,
      })
      .onConflictDoNothing();
  }

  console.log(
    `Seeded ${desiredCats.length} categories (idempotent), ${customFields.length} custom fields, and ${entries.length} ledger entries for ${biz.name} (${businessId}).`,
  );
}

main()
  .catch((err) => {
    console.error("Failed to seed expenses demo data:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sql.end();
  });
