// Seeds the demo business, one admin, one staff user, the knowledge base and
// the starter message templates.
// Idempotent: safe to run more than once (existing rows are left untouched).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import argon2 from "argon2";
import { config } from "../config.ts";
import { extractVariables } from "../lib/templates.ts";
import { db, sql } from "./index.ts";
import { businesses, igCommentRules, knowledgeBase, messageTemplates, products, users } from "./schema.ts";

// backend/src/db/seed.ts -> <repo>/docs/knowledge-base.json
const KB_PATH = fileURLToPath(new URL("../../../docs/knowledge-base.json", import.meta.url));

const hash = (password: string) => argon2.hash(password, { type: argon2.argon2id });

type TemplateSeed = Pick<typeof messageTemplates.$inferInsert, "name" | "category" | "body" | "channel">;

// Starter templates (recruitment). Keep in sync with DEFAULT_PRODUCTION_TEMPLATES in routes/templates.ts.
const TEMPLATES: TemplateSeed[] = [
  {
    name: "Interview Invitation",
    category: "interview",
    channel: "both",
    body: "Hi {CandidateName}! We'd like to invite you for an interview for the {JobTitle} position at {CompanyName}. Date: {InterviewDate}, Time: {InterviewTime}. Please confirm your availability. Looking forward to meeting you!",
  },
  {
    name: "Screening Confirmation",
    category: "screening",
    channel: "both",
    body: "Hi {CandidateName}! Thank you for your interest in the {JobTitle} role. We've received your application and our team is reviewing your profile. We'll get back to you within 3-5 business days.",
  },
  {
    name: "Interview Reminder",
    category: "interview",
    channel: "both",
    body: "Hi {CandidateName}! Just a reminder that your interview for {JobTitle} is scheduled for {InterviewDate} at {InterviewTime}. Location: {InterviewLocation}. Please carry a copy of your resume. Best of luck!",
  },
  {
    name: "Offer Letter Notification",
    category: "offer",
    channel: "both",
    body: "Hi {CandidateName}! Congratulations! We're pleased to offer you the {JobTitle} position at {CompanyName}. Your joining date is {JoiningDate}. Please check your email for the detailed offer letter. Welcome aboard!",
  },
  {
    name: "Application Status Update",
    category: "follow_up",
    channel: "both",
    body: "Hi {CandidateName}! We wanted to update you on your application for {JobTitle}. Your profile is currently under review by the {Department} team. We appreciate your patience and will keep you posted.",
  },
  {
    name: "Rejection Notification",
    category: "rejection",
    channel: "both",
    body: "Hi {CandidateName}, thank you for your interest in the {JobTitle} position at {CompanyName}. After careful consideration, we've decided to move forward with other candidates. We encourage you to apply for future openings. Wishing you all the best!",
  },
];

async function seed() {
  const businessId = config.BUSINESS_ID;

  await db
    .insert(businesses)
    .values({ id: businessId, name: "Asha Resin Art" })
    .onConflictDoNothing();

  await db
    .insert(users)
    .values([
      {
        businessId,
        name: "Asha",
        email: "asha@asharesins.com",
        passwordHash: await hash("changeme123"),
        role: "super_admin",
      },
      {
        businessId,
        name: "Priya",
        email: "priya@asharesins.com",
        passwordHash: await hash("staffpass123"),
        role: "employee",
      },
    ])
    .onConflictDoNothing();

  const kbRaw = JSON.parse(readFileSync(KB_PATH, "utf-8"));
  const { products: rawProducts, ...kbDataWithoutProducts } = kbRaw;

  await db
    .insert(knowledgeBase)
    .values({ businessId, data: kbDataWithoutProducts })
    .onConflictDoUpdate({
      target: [knowledgeBase.businessId],
      set: {
        data: kbDataWithoutProducts,
        updatedAt: new Date(),
      },
    });

  // Unique on (business_id, name): existing templates are left untouched.
  await db
    .insert(messageTemplates)
    .values(
      TEMPLATES.map((t) => ({
        businessId,
        name: t.name,
        category: t.category,
        channel: t.channel ?? "both",
        body: t.body,
        variables: extractVariables(t.body),
      })),
    )
    .onConflictDoNothing();

  if (Array.isArray(rawProducts) && rawProducts.length > 0) {
    const productRows = rawProducts.map((old: any, idx: number) => {
      const sizes =
        Array.isArray(old.sizes) && old.sizes.length > 0
          ? old.sizes.map((sizeName: string) => ({
              name: String(sizeName),
              price: Math.round(Number(old.price) || 0),
            }))
          : [{ name: "Standard", price: Math.round(Number(old.price) || 0) }];

      return {
        businessId,
        slug: old.id,
        name: old.name,
        description: old.description ?? null,
        sizes,
        leadTimeDays: Number(old.lead_time_days ?? 3),
        customizable: Boolean(old.customizable),
        customOptions: Array.isArray(old.custom_options) ? old.custom_options : [],
        images: [],
        isActive: true,
        sortOrder: idx,
      };
    });

    await db.insert(products).values(productRows).onConflictDoNothing();
  }

  // Starter Instagram auto-reply rules for Saba Art
  // Rule 4 (Complaint) is handled automatically by the system escalation check (no rule needed).
  const STARTER_IG_RULES = [
    {
      id: "rule_knowvya_job_enquiry",
      businessId,
      name: "Job enquiry & openings",
      keywords: ["vacancy", "opening", "hiring", "any jobs", "jobs", "fresher"],
      categories: ["job_enquiry", "eligibility"],
      mediaIds: [],
      replyMode: "both" as const,
      publicReplyText: "Hi {customerHandle}! We've sent you a DM with the job details 💼",
      dmText: "Hi {customerHandle}! Thanks for your interest in {postTitle}. Please share your name, experience and preferred role and our team will get back to you.",
      isActive: true,
      priority: 10,
    },
    {
      id: "rule_knowvya_how_to_apply",
      businessId,
      name: "How to apply & salary",
      keywords: ["apply", "resume", "cv", "salary", "ctc", "package"],
      categories: ["how_to_apply", "salary"],
      mediaIds: [],
      replyMode: "dm" as const,
      publicReplyText: null,
      dmText: "Hi {customerHandle}! You can apply by sending your updated CV (PDF) along with your expected CTC and preferred location right here.",
      isActive: true,
      priority: 20,
    },
    {
      id: "rule_knowvya_compliment",
      businessId,
      name: "Compliment",
      keywords: ["great", "helpful", "wow", "😍", "❤️", "superb"],
      categories: ["compliment"],
      mediaIds: [],
      replyMode: "public" as const,
      publicReplyText: "Thank you, {customerHandle}! Reach out anytime for career opportunities 🙌",
      dmText: null,
      isActive: true,
      priority: 30,
    },
  ];

  await db.insert(igCommentRules).values(STARTER_IG_RULES).onConflictDoNothing();

  console.log(`Seed complete for business ${businessId}`);
}

try {
  await seed();
} catch (err) {
  console.error("Seed failed:", err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
