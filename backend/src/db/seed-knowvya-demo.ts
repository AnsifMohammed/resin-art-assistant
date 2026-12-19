/**
 * Knowvya recruitment demo seed (business_id = "knowvya-business-01").
 *
 *   npm run db:seed:knowvya
 *
 * Re-runnable: every row this script owns has an id starting with "demo-kv-".
 * Each run first deletes those rows (plus anything hanging off demo
 * conversations/customers) and then re-inserts fresh data with timestamps
 * relative to "now" (IST context). It never deletes the business, the real
 * users, the knowledge base or the message templates. It only UPDATES:
 *   - businesses.settings (merged: business hours, away message, alerts, IG)
 *   - message_templates.meta_status for 3 templates (approved, for broadcasts)
 *   - today's attendance row of a real user, if one already exists
 */
import { readFileSync } from "node:fs";
import argon2 from "argon2";
import { config as loadEnv } from "dotenv";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray, isNull, like, or } from "drizzle-orm";
import * as schema from "./schema.ts";
import { DEFAULT_COLUMNS, generateKeyBetween } from "../lib/kanban.ts";
import {
  aiDecisions,
  attendanceRecords,
  auditLog,
  broadcastRecipients,
  broadcasts,
  businesses,
  channels,
  conversations,
  customers,
  dailyTasks,
  employeeLoginHistory,
  escalations,
  igCommentRules,
  igComments,
  messageTemplates,
  messages,
  taskActivity,
  taskBoards,
  taskChecklistItems,
  taskColumns,
  taskComments,
  teamMembers,
  teams,
  users,
} from "./schema.ts";

const STRESS_MODE = process.argv.includes("--stress");

loadEnv({ quiet: true });

const BUSINESS_ID = "knowvya-business-01";
const P = "demo-kv-";
const LIKE_P = `${P}%`;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set (backend/.env).");
  process.exit(1);
}
const caPath = process.env.DATABASE_CA_CERT;
const client = postgres(databaseUrl, {
  max: 2,
  prepare: false,
  connect_timeout: 15,
  idle_timeout: 20,
  ...(caPath ? { ssl: { ca: readFileSync(caPath, "utf8"), rejectUnauthorized: true } } : {}),
});
const db = drizzle(client, { schema });

// ─── Helpers ──────────────────────────────────────────────────────────────────

type CustomerInsert = typeof customers.$inferInsert;
type ConversationInsert = typeof conversations.$inferInsert;
type MessageInsert = typeof messages.$inferInsert;
type AiDecisionInsert = typeof aiDecisions.$inferInsert;
type EscalationInsert = typeof escalations.$inferInsert;
type AuditInsert = typeof auditLog.$inferInsert;
type AttendanceInsert = typeof attendanceRecords.$inferInsert;
type LoginInsert = typeof employeeLoginHistory.$inferInsert;
type TaskInsert = typeof dailyTasks.$inferInsert;
type IgCommentInsert = typeof igComments.$inferInsert;
type BroadcastInsert = typeof broadcasts.$inferInsert;
type RecipientInsert = typeof broadcastRecipients.$inferInsert;
type EscReason = NonNullable<EscalationInsert["reason"]>;
type ConvState = NonNullable<ConversationInsert["state"]>;
type ConvTag = NonNullable<ConversationInsert["tag"]>;
type LeadStage = NonNullable<CustomerInsert["leadStage"]>;

const NOW = new Date();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const IST_OFFSET = 330 * MIN;

// Deterministic PRNG so every run produces the same dataset (only times shift).
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261216);
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
const intBetween = (lo: number, hi: number) => Math.floor(between(lo, hi + 1));
function at<T>(arr: readonly T[], i: number): T {
  const v = arr[i];
  if (v === undefined) throw new Error(`index ${i} out of range`);
  return v;
}
const pick = <T>(arr: readonly T[]): T => at(arr, Math.floor(rand() * arr.length));

const ago = (ms: number) => new Date(NOW.getTime() - ms);
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
/** "YYYY-MM-DD" in Asia/Kolkata. */
const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET).toISOString().slice(0, 10);
/** Date for an IST calendar day at hh:mm IST. */
const istAt = (dateStr: string, minutesOfDay: number) =>
  new Date(Date.parse(`${dateStr}T00:00:00Z`) + minutesOfDay * MIN - IST_OFFSET);
const istDow = (dateStr: string) => new Date(`${dateStr}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const TODAY = istDate(NOW);
const ELAPSED_TODAY_MIN = Math.floor((NOW.getTime() - istAt(TODAY, 0).getTime()) / MIN);

const counters = new Map<string, number>();
const did = (kind: string) => {
  const n = (counters.get(kind) ?? 0) + 1;
  counters.set(kind, n);
  return `${P}${kind}-${String(n).padStart(3, "0")}`;
};

async function insertChunked<T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>, size = 200) {
  for (let i = 0; i < rows.length; i += size) await insert(rows.slice(i, i + size));
}

// ─── Candidate data ───────────────────────────────────────────────────────────

type UserKey = "admin" | "hr" | "lead" | "emp";
type Lang = "english" | "malayalam" | "manglish" | "tamil";

interface CandidateSeed {
  name: string;
  ch: "whatsapp" | "instagram";
  handle?: string; // IG handle; WA gets a fake +91 90000 000NN number
  lang: Lang;
  stage: LeadStage;
  exp: number;
  skills: string[];
  roles: string[];
  category: string;
  city: string;
  shift?: string;
  ctc: string;
  resume?: boolean;
  notes?: string;
  fav?: boolean;
  prio?: boolean;
  optedOut?: boolean;
  assigned: UserKey | null;
  createdDaysAgo?: number; // only for candidates without a conversation
}

const CANDIDATES: CandidateSeed[] = [
  // 1-14: conversations (ai_active)
  { name: "Arjun Menon", ch: "whatsapp", lang: "english", stage: "interview", exp: 3, skills: ["React", "Node.js", "TypeScript"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Kochi", ctc: "₹9 LPA", resume: true, notes: "Product startup background. 30 days notice. Screening call booked.", fav: true, assigned: "lead" },
  { name: "Kavya Srinivasan", ch: "whatsapp", lang: "english", stage: "screened", exp: 0, skills: ["Communication", "MS Excel", "Tamil"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.6 LPA", resume: true, assigned: "emp" },
  { name: "Anjali Nair", ch: "whatsapp", lang: "malayalam", stage: "screened", exp: 1, skills: ["Customer Support", "Typing", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Thrissur", shift: "Rotational", ctc: "₹2.8 LPA", resume: true, assigned: null },
  { name: "Rahul Krishnan", ch: "instagram", handle: "rahul_k.demo", lang: "manglish", stage: "new", exp: 0, skills: ["Sales", "Communication"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Kochi", ctc: "₹2.4 LPA", resume: true, assigned: null },
  { name: "Karthik Raman", ch: "whatsapp", lang: "tamil", stage: "shortlisted", exp: 2, skills: ["Telecalling", "Tamil", "Hindi", "CRM"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Chennai", ctc: "₹3.6 LPA", resume: true, notes: "Trilingual. Strong telecalling numbers at previous job.", prio: true, assigned: "lead" },
  { name: "Sneha Pillai", ch: "instagram", handle: "sneha.recruits.demo", lang: "english", stage: "screened", exp: 2, skills: ["Sourcing", "Naukri", "LinkedIn Recruiter"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Coimbatore", shift: "Day", ctc: "₹4.2 LPA", resume: true, assigned: "hr" },
  { name: "Mohammed Faizal", ch: "whatsapp", lang: "english", stage: "new", exp: 0, skills: ["Chat Support", "Typing"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Malappuram", shift: "Rotational", ctc: "₹2.4 LPA", assigned: "emp" },
  { name: "Divya Lakshmi", ch: "whatsapp", lang: "english", stage: "new", exp: 1, skills: ["Manual Testing", "Selenium", "JIRA"], roles: ["QA Tester"], category: "IT / Tech", city: "Coimbatore", ctc: "₹3.5 LPA", resume: true, notes: "Talent pool: QA role not open yet.", assigned: null },
  { name: "Vignesh Kumar", ch: "instagram", handle: "vignesh.digital.demo", lang: "english", stage: "screened", exp: 1, skills: ["SEO", "Social Media", "Canva"], roles: ["Inside Sales Executive", "Digital Marketing"], category: "General", city: "Tiruppur", ctc: "₹3 LPA", resume: true, notes: "Immediate joiner.", assigned: "hr" },
  { name: "Nikhil Joseph", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 4, skills: ["React", "Next.js", "Node.js", "PostgreSQL"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Bengaluru", ctc: "₹10 LPA", resume: true, fav: true, assigned: "lead" },
  { name: "Priyanka Das", ch: "instagram", handle: "priyanka.das.demo", lang: "english", stage: "new", exp: 0, skills: ["Communication", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", resume: true, assigned: null },
  { name: "Aswathy Mohan", ch: "whatsapp", lang: "malayalam", stage: "new", exp: 0, skills: ["Customer Support"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Kottayam", ctc: "₹2.2 LPA", resume: true, assigned: null },
  { name: "Sabari Nathan", ch: "whatsapp", lang: "tamil", stage: "screened", exp: 1, skills: ["Telecalling", "Tamil"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Madurai", ctc: "₹2.8 LPA", resume: true, assigned: "emp" },
  { name: "Fathima Rinsha", ch: "instagram", handle: "fathima.rinsha.demo", lang: "manglish", stage: "new", exp: 0, skills: ["Communication", "MS Office"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Kozhikode", ctc: "₹2.4 LPA", resume: true, assigned: null },
  // 15-20: escalated
  { name: "Suresh Babu", ch: "whatsapp", lang: "english", stage: "new", exp: 6, skills: ["Java", "Spring Boot", "Microservices"], roles: ["Full Stack Developer", "Backend Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹16 LPA", resume: true, notes: "Expects 16 LPA. Wants recruiter to negotiate with client.", assigned: "lead" },
  { name: "Meera Raghavan", ch: "whatsapp", lang: "english", stage: "rejected", exp: 1, skills: ["Inside Sales", "CRM"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹3 LPA", notes: "Client rejected after final round; outcome not communicated yet.", prio: true, assigned: null },
  { name: "Akhil Varghese", ch: "instagram", handle: "akhil.varghese.demo", lang: "manglish", stage: "interview", exp: 1, skills: ["Customer Support", "Voice Process"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Ernakulam", shift: "Rotational", ctc: "₹3 LPA", resume: true, assigned: "emp" },
  { name: "Lakshmi Priya", ch: "whatsapp", lang: "english", stage: "screened", exp: 0, skills: ["Communication"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Salem", ctc: "₹2.4 LPA", notes: "Reported fake 'offer letter fee' call. Possible fraud, handle with priority.", prio: true, assigned: null },
  { name: "Joseph Mathew", ch: "whatsapp", lang: "english", stage: "new", exp: 4, skills: ["Tally", "GST", "Accounts"], roles: ["Accounts Executive"], category: "Finance", city: "Kochi", ctc: "₹4.5 LPA", assigned: "emp" },
  { name: "Tamilselvi R", ch: "whatsapp", lang: "tamil", stage: "interview", exp: 0, skills: ["Customer Support", "Tamil", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", assigned: null },
  // 21-24: escalation resolved, back to AI
  { name: "Gokul Das", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 3, skills: ["Inside Sales", "B2B Sales", "CRM"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹4.2 LPA", assigned: "hr" },
  { name: "Reshma K", ch: "instagram", handle: "reshma.k.demo", lang: "english", stage: "interview", exp: 1, skills: ["Customer Support", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.8 LPA", assigned: "emp" },
  { name: "Vishnu Prasad", ch: "whatsapp", lang: "english", stage: "placed", exp: 2, skills: ["React", "Node.js", "MongoDB"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹7 LPA", notes: "Placed. Joining 5 Jan.", fav: true, assigned: "hr" },
  { name: "Nandana S", ch: "whatsapp", lang: "malayalam", stage: "interview", exp: 1, skills: ["Customer Support", "Malayalam", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Palakkad", ctc: "₹2.6 LPA", assigned: "hr" },
  // 25-27: owner_handling
  { name: "Deepa Suresh", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 3, skills: ["Bulk Hiring", "Sourcing", "Excel"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Coimbatore", ctc: "₹4.8 LPA", resume: true, notes: "Strong non-IT bulk hiring. HR call scheduled.", prio: true, assigned: "hr" },
  { name: "Aravind Unni", ch: "instagram", handle: "aravind.unni.demo", lang: "manglish", stage: "interview", exp: 2, skills: ["React", "Node.js", "SQL"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Kochi", ctc: "₹7.5 LPA", assigned: "lead" },
  { name: "Harini Venkat", ch: "whatsapp", lang: "english", stage: "placed", exp: 2, skills: ["Inside Sales", "Communication"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹3.8 LPA", notes: "Offer accepted. Joining moved to 12 Jan.", fav: true, assigned: "hr" },
  // 28: paused
  { name: "Manoj Kumar", ch: "whatsapp", lang: "english", stage: "screened", exp: 1, skills: ["Customer Support", "Voice Process"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Erode", ctc: "₹2.6 LPA", notes: "Prefers phone calls over chat.", assigned: null },
  // 29-40: no conversation yet (imported / walk-in leads)
  { name: "Ramya Krishnan", ch: "whatsapp", lang: "english", stage: "new", exp: 0, skills: ["Communication", "MS Excel"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", assigned: "emp", createdDaysAgo: 1.5 },
  { name: "Ajay Sharma", ch: "instagram", handle: "ajay.ads.demo", lang: "english", stage: "new", exp: 2, skills: ["Digital Marketing", "Google Ads", "Meta Ads"], roles: ["Digital Marketing"], category: "General", city: "Coimbatore", ctc: "₹4 LPA", assigned: null, createdDaysAgo: 4 },
  { name: "Pooja Menon", ch: "whatsapp", lang: "malayalam", stage: "screened", exp: 1, skills: ["HR Operations", "Payroll"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Thrissur", ctc: "₹3.2 LPA", assigned: "hr", createdDaysAgo: 11 },
  { name: "Sanjay Ravi", ch: "whatsapp", lang: "tamil", stage: "screened", exp: 3, skills: ["Field Sales", "Telecalling"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Trichy", ctc: "₹3.8 LPA", assigned: null, createdDaysAgo: 8 },
  { name: "Neha Thomas", ch: "instagram", handle: "neha_t.codes", lang: "english", stage: "shortlisted", exp: 2, skills: ["React", "JavaScript", "CSS"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Kochi", ctc: "₹6.5 LPA", resume: true, assigned: "lead", createdDaysAgo: 13 },
  { name: "Bala Murugan", ch: "whatsapp", lang: "tamil", stage: "shortlisted", exp: 5, skills: ["Node.js", "AWS", "PostgreSQL"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹12 LPA", resume: true, notes: "Client round pending availability.", assigned: "lead", createdDaysAgo: 17 },
  { name: "Shruthi Nair", ch: "whatsapp", lang: "manglish", stage: "shortlisted", exp: 1, skills: ["Recruitment", "Naukri"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Kochi", ctc: "₹3.4 LPA", assigned: "hr", createdDaysAgo: 6 },
  { name: "Irfan Ali", ch: "whatsapp", lang: "english", stage: "placed", exp: 4, skills: ["React", "TypeScript", "Node.js"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Bengaluru", ctc: "₹11 LPA", resume: true, notes: "Placed. Joined client on 1 Dec.", fav: true, assigned: "hr", createdDaysAgo: 27 },
  { name: "Keerthana M", ch: "whatsapp", lang: "tamil", stage: "placed", exp: 0, skills: ["Customer Support", "Tamil", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.6 LPA", notes: "Fresher placed in voice process.", assigned: "emp", createdDaysAgo: 22 },
  { name: "Jithin Raj", ch: "instagram", handle: "jithin.raj.demo", lang: "manglish", stage: "rejected", exp: 0, skills: ["Sales"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Kannur", ctc: "₹2.4 LPA", optedOut: true, assigned: null, createdDaysAgo: 19 },
  { name: "Sowmya Ganesh", ch: "whatsapp", lang: "english", stage: "rejected", exp: 8, skills: ["Java", "Spring", "Team Leadership"], roles: ["Engineering Manager"], category: "IT / Tech", city: "Chennai", ctc: "₹24 LPA", resume: true, notes: "Over-qualified for current openings.", assigned: "lead", createdDaysAgo: 24 },
  { name: "Abdul Rasheed", ch: "whatsapp", lang: "english", stage: "rejected", exp: 2, skills: ["Accounts", "Tally"], roles: ["Accounts Executive"], category: "Finance", city: "Kochi", ctc: "₹3.2 LPA", assigned: null, createdDaysAgo: 15 },
  // 41-72: second batch with conversations (see PLANS)
  { name: "Rohit Chandran", ch: "whatsapp", lang: "english", stage: "screened", exp: 3, skills: ["Python", "Django", "FastAPI", "PostgreSQL"], roles: ["Python Backend Developer"], category: "IT / Tech", city: "Kochi", ctc: "₹9 LPA", resume: true, assigned: "lead" },
  { name: "Swetha Ramesh", ch: "whatsapp", lang: "english", stage: "interview", exp: 4, skills: ["AWS", "Kubernetes", "Terraform", "Jenkins"], roles: ["DevOps Engineer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹13 LPA", resume: true, notes: "CKA certified. Technical round Friday 11 AM.", fav: true, assigned: "lead" },
  { name: "Jishnu Prakash", ch: "instagram", handle: "jishnu.qa.demo", lang: "manglish", stage: "screened", exp: 2, skills: ["Selenium", "Java", "TestNG", "Postman"], roles: ["QA Automation Engineer"], category: "IT / Tech", city: "Kochi", ctc: "₹5 LPA", resume: true, assigned: "emp" },
  { name: "Murali Krishnan", ch: "whatsapp", lang: "tamil", stage: "shortlisted", exp: 4, skills: ["Java", "Spring Boot", "Docker", "MySQL"], roles: ["Java Backend Developer"], category: "IT / Tech", city: "Chennai", ctc: "₹11 LPA", resume: true, assigned: "lead" },
  { name: "Ann Mariya Jose", ch: "instagram", handle: "ann.designs.demo", lang: "english", stage: "screened", exp: 2, skills: ["Figma", "UX Research", "Prototyping"], roles: ["UI/UX Designer"], category: "IT / Tech", city: "Kochi", ctc: "₹6 LPA", resume: true, assigned: "hr" },
  { name: "Athira Babu", ch: "whatsapp", lang: "malayalam", stage: "new", exp: 0, skills: ["Telecalling", "Malayalam"], roles: ["Telecaller"], category: "Sales & BPO", city: "Thrissur", ctc: "₹2 LPA", notes: "No CV yet. Plus two Commerce, 20 yrs.", assigned: null },
  { name: "Gayathri Sankar", ch: "whatsapp", lang: "english", stage: "screened", exp: 0, skills: ["Recruitment", "MS Excel", "Communication"], roles: ["HR Executive"], category: "Operations", city: "Coimbatore", ctc: "₹2.8 LPA", resume: true, assigned: "hr" },
  { name: "Sreerag Nair", ch: "instagram", handle: "sreerag.growth.demo", lang: "manglish", stage: "shortlisted", exp: 2, skills: ["Meta Ads", "Google Ads", "SEO"], roles: ["Digital Marketing Executive"], category: "General", city: "Coimbatore", ctc: "₹5 LPA", resume: true, assigned: "emp" },
  { name: "Hemanth Kumar", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 5, skills: ["Node.js", "React", "MongoDB"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Bengaluru", ctc: "₹14 LPA", resume: true, notes: "90 days notice. Asking for buyout + joining bonus. Competing offer, deadline Friday.", prio: true, assigned: "lead" },
  { name: "Shameer Ali", ch: "instagram", handle: "shameer.sales.demo", lang: "manglish", stage: "new", exp: 3, skills: ["Field Sales", "Customer Handling"], roles: ["Sales Executive"], category: "Sales & BPO", city: "Malappuram", ctc: "₹3.2 LPA", notes: "Wants Gulf placement; we only place in India.", assigned: null },
  { name: "Nimisha Thomas", ch: "whatsapp", lang: "manglish", stage: "interview", exp: 1, skills: ["Customer Support", "Voice Process"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Kottayam", shift: "Rotational", ctc: "₹2.8 LPA", resume: true, assigned: "hr" },
  { name: "Kalaiselvi Murugan", ch: "whatsapp", lang: "tamil", stage: "interview", exp: 0, skills: ["Customer Support", "Tamil", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", assigned: "emp" },
  { name: "Vinod Kumar", ch: "whatsapp", lang: "english", stage: "placed", exp: 3, skills: ["React", "Node.js", "AWS"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹9 LPA", resume: true, notes: "Offer revised to 9 LPA fixed and accepted.", fav: true, assigned: "hr" },
  { name: "Senthil Kumar", ch: "whatsapp", lang: "tamil", stage: "screened", exp: 1, skills: ["Voice Process", "Tamil"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Erode", ctc: "₹2.6 LPA", notes: "Prefers phone calls after 6 PM.", assigned: "hr" },
  { name: "Anagha Raj", ch: "whatsapp", lang: "malayalam", stage: "placed", exp: 1, skills: ["Customer Support", "Malayalam", "English"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Kochi", ctc: "₹2.8 LPA", notes: "Placed. Joining Monday 9:30 AM.", assigned: "emp" },
  { name: "Pavithra S", ch: "whatsapp", lang: "english", stage: "new", exp: 0, skills: ["Communication", "English"], roles: ["Inside Sales Executive", "Customer Support Associate"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", notes: "Pre-registered for Saturday walk-in.", assigned: null },
  { name: "Ajmal Hussain", ch: "whatsapp", lang: "english", stage: "screened", exp: 2, skills: ["Python", "Django", "REST APIs"], roles: ["Python Backend Developer"], category: "IT / Tech", city: "Kozhikode", ctc: "₹6 LPA", resume: true, assigned: "emp" },
  { name: "Deepika Raman", ch: "instagram", handle: "deepika.devops.demo", lang: "english", stage: "interview", exp: 3, skills: ["AWS", "Docker", "Kubernetes", "GitHub Actions"], roles: ["DevOps Engineer"], category: "IT / Tech", city: "Chennai", ctc: "₹11 LPA", resume: true, assigned: "lead" },
  { name: "Arun Kumar S", ch: "whatsapp", lang: "tamil", stage: "screened", exp: 2, skills: ["Telecalling", "Tamil", "Hindi"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹3.2 LPA", resume: true, assigned: "emp" },
  { name: "Krishnapriya V", ch: "whatsapp", lang: "malayalam", stage: "new", exp: 1, skills: ["Customer Support", "Typing"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Kollam", shift: "Rotational", ctc: "₹2.6 LPA", resume: true, assigned: null },
  { name: "Tharun Raj", ch: "instagram", handle: "tharun.codes.demo", lang: "english", stage: "interview", exp: 2, skills: ["React", "Node.js", "TypeScript"], roles: ["Full Stack Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹7 LPA", resume: true, assigned: "lead" },
  { name: "Riyas Rahman", ch: "whatsapp", lang: "manglish", stage: "new", exp: 0, skills: ["Sales", "Communication"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Kochi", ctc: "₹2.4 LPA", resume: true, assigned: null },
  { name: "Monisha Prabhu", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 0, skills: ["Recruitment", "HR Operations"], roles: ["HR Executive"], category: "Operations", city: "Coimbatore", ctc: "₹3 LPA", resume: true, assigned: "hr" },
  { name: "Vasanth Kumar", ch: "whatsapp", lang: "tamil", stage: "interview", exp: 3, skills: ["Java", "Spring Boot", "Kafka"], roles: ["Java Backend Developer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹10 LPA", resume: true, assigned: "lead" },
  { name: "Sandra Philip", ch: "instagram", handle: "sandra.ux.demo", lang: "english", stage: "shortlisted", exp: 3, skills: ["Figma", "Design Systems", "Prototyping"], roles: ["UI/UX Designer"], category: "IT / Tech", city: "Bengaluru", ctc: "₹8 LPA", resume: true, fav: true, assigned: "hr" },
  { name: "Albin Thomas", ch: "whatsapp", lang: "manglish", stage: "new", exp: 1, skills: ["Manual Testing", "Selenium", "Postman"], roles: ["QA Automation Engineer"], category: "IT / Tech", city: "Ernakulam", ctc: "₹4 LPA", resume: true, assigned: null },
  { name: "Ramesh Babu", ch: "whatsapp", lang: "english", stage: "interview", exp: 2, skills: ["Inside Sales", "CRM"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Salem", ctc: "₹3.4 LPA", assigned: "lead" },
  { name: "Fousiya Basheer", ch: "instagram", handle: "fousiya.mktg.demo", lang: "manglish", stage: "screened", exp: 1, skills: ["SEO", "Content Writing", "Canva"], roles: ["Digital Marketing Executive"], category: "General", city: "Kozhikode", ctc: "₹3.5 LPA", resume: true, assigned: "emp" },
  { name: "Prakash Raj", ch: "whatsapp", lang: "english", stage: "shortlisted", exp: 3, skills: ["Bulk Hiring", "Sourcing", "Excel"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Coimbatore", ctc: "₹4.6 LPA", resume: true, prio: true, assigned: "hr" },
  { name: "Lavanya Suresh", ch: "whatsapp", lang: "english", stage: "screened", exp: 2, skills: ["Sourcing", "LinkedIn Recruiter", "Naukri"], roles: ["Talent Acquisition Specialist"], category: "Operations", city: "Coimbatore", shift: "Day", ctc: "₹4.4 LPA", resume: true, assigned: "hr" },
  { name: "Sharath Menon", ch: "whatsapp", lang: "english", stage: "screened", exp: 1, skills: ["SEO", "Social Media"], roles: ["Inside Sales Executive", "Digital Marketing Executive"], category: "General", city: "Palakkad", ctc: "₹3 LPA", resume: true, notes: "Immediate joiner.", assigned: "emp" },
  { name: "Nazrin Fathima", ch: "instagram", handle: "nazrin.f.demo", lang: "english", stage: "rejected", exp: 0, skills: ["Chat Support"], roles: ["Customer Support Associate"], category: "Sales & BPO", city: "Kannur", shift: "Rotational", ctc: "₹2.2 LPA", notes: "Did not clear typing test (22 WPM).", assigned: null },
  // 73-80: no conversation yet (portal imports / walk-ins)
  { name: "Sruthi Lakshmanan", ch: "whatsapp", lang: "english", stage: "new", exp: 0, skills: ["Accounts", "Tally", "MS Excel"], roles: ["Accounts Executive"], category: "Finance", city: "Coimbatore", ctc: "₹2.4 LPA", assigned: "emp", createdDaysAgo: 0.05 },
  { name: "Dhanush Kumar", ch: "whatsapp", lang: "tamil", stage: "new", exp: 1, skills: ["Telecalling", "Tamil"], roles: ["Telecaller"], category: "Sales & BPO", city: "Madurai", ctc: "₹2.2 LPA", assigned: null, createdDaysAgo: 0.1 },
  { name: "Ashwin George", ch: "instagram", handle: "ashwin.dev.demo", lang: "english", stage: "new", exp: 2, skills: ["Python", "Django", "React"], roles: ["Python Backend Developer"], category: "IT / Tech", city: "Kochi", ctc: "₹6 LPA", resume: true, assigned: "lead", createdDaysAgo: 0.08 },
  { name: "Mahesh Iyer", ch: "whatsapp", lang: "english", stage: "new", exp: 5, skills: ["Accounts", "GST", "TDS", "Tally"], roles: ["Accounts Executive"], category: "Finance", city: "Chennai", ctc: "₹5.5 LPA", resume: true, assigned: null, createdDaysAgo: 0.12 },
  { name: "Revathy Nair", ch: "whatsapp", lang: "malayalam", stage: "shortlisted", exp: 2, skills: ["HR Operations", "Payroll", "Excel"], roles: ["HR Executive"], category: "Operations", city: "Kochi", ctc: "₹3.6 LPA", resume: true, assigned: "hr", createdDaysAgo: 5 },
  { name: "Naveen Raj", ch: "whatsapp", lang: "english", stage: "placed", exp: 3, skills: ["Selenium", "Java", "API Testing"], roles: ["QA Automation Engineer"], category: "IT / Tech", city: "Coimbatore", ctc: "₹7 LPA", resume: true, notes: "Placed. Joined client on 15 Dec.", fav: true, assigned: "lead", createdDaysAgo: 21 },
  { name: "Jasmine Fernandez", ch: "instagram", handle: "jasmine.f.demo", lang: "english", stage: "rejected", exp: 1, skills: ["Graphic Design", "Canva"], roles: ["UI/UX Designer"], category: "IT / Tech", city: "Kochi", ctc: "₹3 LPA", notes: "Portfolio not UX-focused; suggested reapplying after a UX course.", assigned: null, createdDaysAgo: 18 },
  { name: "Karthikeyan M", ch: "whatsapp", lang: "tamil", stage: "rejected", exp: 0, skills: ["Sales"], roles: ["Inside Sales Executive"], category: "Sales & BPO", city: "Coimbatore", ctc: "₹2.4 LPA", notes: "Did not turn up for 2 scheduled interviews.", assigned: "emp", createdDaysAgo: 26 },
];

const FIT_RANGE: Record<LeadStage, [number, number]> = {
  new: [20, 55],
  screened: [40, 70],
  shortlisted: [60, 85],
  interview: [70, 90],
  placed: [82, 95],
  rejected: [20, 45],
};
const expLevel = (y: number) => (y === 0 ? "Fresher" : y <= 2 ? "Junior" : y <= 6 ? "Mid" : "Senior");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

// ─── Conversation scripts ─────────────────────────────────────────────────────

type Who = "c" | "ai" | "ow" | "st" | "sys";
type Intent =
  | "job_enquiry" | "experience_share" | "resume_submit" | "salary_query" | "availability"
  | "location_query" | "greeting" | "business_info" | "complaint" | "unknown" | "off_topic";
interface Turn {
  w: Who;
  t: string;
  s?: boolean; // starts a new session (hours/days later)
  i?: Intent; // intent of a customer turn
  m?: "resume" | string; // attach media (customer resume or a doc url)
  esc?: EscReason; // escalation raised at this turn
  miss?: string[];
  g?: number; // explicit gap in minutes before this turn
  resolved?: boolean; // system turn that resolves the escalation
}
interface Script {
  tag: ConvTag;
  turns: Turn[];
}

const SCRIPTS: Record<string, Script> = {
  A1: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Hi, I saw your post about React developer openings. Is it still open?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Yes, we're hiring Full Stack Developers (React / Node.js) in Coimbatore, Bengaluru and Remote. How many years of experience do you have, and what's your current tech stack?" },
      { w: "c", t: "I have {exp} years in React and Node. Currently working in a product startup", i: "experience_share" },
      { w: "ai", t: "Great profile! The role needs 1–4 years with React, TypeScript, Node.js and PostgreSQL, so you fit well. What's your current & expected CTC and notice period?" },
      { w: "c", t: "Expecting around {ctc}. Notice period is 30 days", i: "experience_share" },
      { w: "ai", t: "Noted 👍 The CTC band for this role is ₹4.5 – 10 LPA, so that's within range. Please share your updated CV (PDF) here and we'll move you to screening." },
      { w: "c", t: "Here is my resume", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Thanks {first}! Resume received ✅ Shall I book a screening call? Available slots: Tue 3 PM or Wed 11 AM." },
      { w: "c", t: "Wed 11 AM please", i: "availability" },
      { w: "ai", t: "Done! Your screening call is booked for Wednesday 11:00 AM. You'll get a reminder 1 hour before 📅" },
      { w: "sys", t: "Screening call booked · Wed 11:00 AM IST · Full Stack Developer" },
      { w: "c", t: "Thank you 🙏" },
    ],
  },
  A2: {
    tag: "screening",
    turns: [
      { w: "c", t: "Any openings for freshers?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Yes 🙌 We have fresher openings for Inside Sales Executive (Coimbatore / Chennai) and Customer Support Associate (Coimbatore / Remote). What's your qualification and which city do you prefer?" },
      { w: "c", t: "BCom 2025 passout. {city} preferred. Good in English and Tamil", i: "experience_share" },
      { w: "ai", t: "Perfect, Inside Sales would suit you well. It's a day shift role, ₹2.4 – 4.2 LPA + incentives. Could you share your CV (PDF)?" },
      { w: "c", t: "Is there any registration fee?", i: "business_info" },
      { w: "ai", t: "Not at all. Knowvya never charges candidates any registration or placement fee 😊" },
      { w: "c", t: "Ok sending CV", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Got it, thanks {first}! ✅ Next step is a short HR phone screen. Which time suits you, morning or evening?" },
      { w: "c", t: "Morning after 10", i: "availability" },
      { w: "ai", t: "Noted! Our HR team will call you tomorrow between 10 AM and 12 PM 📞" },
    ],
  },
  A3: {
    tag: "screening",
    turns: [
      { w: "c", t: "നമസ്കാരം, customer support ജോലി ഒഴിവുണ്ടോ?", i: "job_enquiry" },
      { w: "ai", t: "നമസ്കാരം {first}! 😊 ഉണ്ട്, Customer Support Associate (Voice / Chat) ഒഴിവുകൾ Coimbatore-ലും Remote-ആയും ഉണ്ട്. എത്ര വർഷത്തെ experience ഉണ്ട്?" },
      { w: "c", t: "1 വർഷം call center experience ഉണ്ട്. Remote ആണ് നല്ലത്", i: "experience_share" },
      { w: "ai", t: "നല്ലത്! Remote option ലഭ്യമാണ്. Shift rotational ആണ്, salary ₹2.2 – 3.6 LPA. നിങ്ങളുടെ CV (PDF) ഇവിടെ അയക്കാമോ?" },
      { w: "c", t: "CV അയക്കുന്നു", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "CV കിട്ടി, നന്ദി! ✅ 24 മണിക്കൂറിനുള്ളിൽ ഞങ്ങളുടെ recruiter ബന്ധപ്പെടും." },
      { w: "c", t: "Typing test ഉണ്ടാകുമോ?", i: "business_info" },
      { w: "ai", t: "ഉണ്ട്, 30 WPM-ന്റെ ഒരു ചെറിയ typing test ഉണ്ടാകും. Practice ചെയ്തു വെച്ചോളൂ 👍" },
    ],
  },
  A4: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "Hi chetta, night shift illatha job undo? Kochi or Coimbatore", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Undu, Inside Sales Executive day shift aanu, Coimbatore-il. Ethra years experience undu?" },
      { w: "c", t: "Fresher aanu, BBA kazhinju. Sales ishtamanu", i: "experience_share" },
      { w: "ai", t: "Super! Freshers-nu welcome aanu. Salary ₹2.4 – 4.2 LPA + incentives. CV PDF ayakkamo?" },
      { w: "c", t: "Ayachittund", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Kitti, thanks! ✅ HR team naale vilikkum. Ethu time aanu convenient?" },
      { w: "c", t: "Ucha kazhinju 2 manikku shesham", i: "availability" },
      { w: "ai", t: "Ok noted 👍 Naale 2–4 PM-inu idayil call varum 📞" },
    ],
  },
  A5: {
    tag: "screening",
    turns: [
      { w: "c", t: "Vanakkam, Chennai la inside sales job irukka?", i: "job_enquiry" },
      { w: "ai", t: "Vanakkam {first}! 😊 Aamaa, Inside Sales Executive openings Chennai & Coimbatore la irukku. Ungalukku evlo years experience?" },
      { w: "c", t: "{exp} years telecalling experience irukku. Tamil, English, konjam Hindi pesuven", i: "experience_share" },
      { w: "ai", t: "Romba nalla profile! Salary ₹2.4 – 4.2 LPA + incentives, day shift. Unga CV (PDF) anuppunga please." },
      { w: "c", t: "Resume anupitten", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Resume kidaichiduchu, nandri! ✅ Namma recruiter 24 hours la contact pannuvanga." },
      { w: "c", t: "Interview online ah offline ah?", i: "business_info" },
      { w: "ai", t: "First round Google Meet / phone la irukkum. Final round client office la irukkalam 👍" },
      { w: "c", t: "Ok thanks" },
    ],
  },
  A6: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hello, I'm looking for HR recruiter roles. 2 yrs experience in IT sourcing", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 👋 We're hiring Talent Acquisition Specialists (1–3 yrs) in Coimbatore / Hybrid. Which portals have you worked on, and what's your notice period?" },
      { w: "c", t: "Naukri, LinkedIn Recruiter and some Indeed. Notice is 15 days", i: "experience_share" },
      { w: "ai", t: "That matches well! CTC band is ₹3.0 – 5.5 LPA. Please share your CV (PDF) and preferred location." },
      { w: "c", t: "Hybrid Coimbatore is best", i: "location_query" },
      { w: "ai", t: "Noted 👍 Hybrid in Coimbatore is available for this role." },
      { w: "c", t: "Sharing my CV now", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Received, thank you {first}! ✅ We'll schedule an HR screen shortly." },
    ],
  },
  A7: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "Hi", i: "greeting" },
      { w: "ai", t: "Hi {first}! 😊 Welcome to Knowvya. Which role are you looking for, and how many years of experience do you have?" },
      { w: "c", t: "Looking for remote customer support work. 6 months experience in chat support", i: "experience_share" },
      { w: "ai", t: "Nice! Customer Support Associate (Chat) has a Remote option. Rotational shift, ₹2.2 – 3.6 LPA. Is rotational shift okay for you?" },
      { w: "c", t: "Yes rotational is fine", i: "availability" },
      { w: "ai", t: "Great 👍 Please share your CV (PDF) here and we'll take it forward." },
    ],
  },
  A8: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Do you have openings for manual QA testers? 1.5 years experience", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Right now our active openings are Full Stack Developer, Inside Sales, Talent Acquisition and Customer Support. New QA roles open often. Shall I keep your profile in our talent pool?" },
      { w: "c", t: "Yes please. I know Selenium basics and JIRA", i: "experience_share" },
      { w: "ai", t: "Noted: Manual QA, 1.5 yrs, Selenium basics, JIRA ✅ Please share your CV (PDF) so we can match you when a QA role opens." },
      { w: "c", t: "Done", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Thanks {first}! Added to our talent pool. We'll ping you as soon as a matching QA opening comes up 🔔" },
    ],
  },
  A9: {
    tag: "screening",
    turns: [
      { w: "c", t: "Is the job location Coimbatore only? I'm in {city}", i: "location_query" },
      { w: "ai", t: "Hi {first}! Most roles are Coimbatore-based, and a few are Remote or Hybrid. Which role are you interested in?" },
      { w: "c", t: "Digital marketing or inside sales. 1 year SEO and social media experience", i: "experience_share" },
      { w: "ai", t: "Thanks! Inside Sales (Coimbatore, day shift) is open now, ₹2.4 – 4.2 LPA + incentives. Many of our candidates commute from {city} 🙂 Want to apply?" },
      { w: "c", t: "Ok, will apply", i: "job_enquiry" },
      { w: "ai", t: "Great! Please share your CV (PDF) and your notice period." },
      { w: "c", t: "Notice is immediate. CV attached", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Perfect, immediate joiners are prioritised ✅ HR will call you today." },
    ],
  },
  // ── Open escalations ──
  B1: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, I have {exp} years experience in Java Spring Boot", i: "experience_share" },
      { w: "ai", t: "Hi {first}! Thanks for reaching out 😊 Our current tech opening is Full Stack Developer (React / Node.js). Are you open to Node.js, and what's your notice period?" },
      { w: "c", t: "Open to Node. Notice 60 days, can negotiate to 30", i: "availability" },
      { w: "ai", t: "Got it 👍 Please share your CV (PDF) so we can check the fit." },
      { w: "c", t: "Attached. But I need minimum 16 LPA, can you negotiate with the client?", s: true, m: "resume", i: "salary_query", esc: "intent_salary_query" },
      { w: "ai", t: "Thanks {first}! For salary discussions, let me connect you with our recruiter. They'll get back to you shortly 🙏" },
      { w: "sys", t: "Escalated to HR team · salary query" },
      { w: "c", t: "Ok waiting" },
    ],
  },
  B2: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Hi, any update on my application for Inside Sales?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Your profile was shared with the client. Results usually take 3–5 working days. We'll update you as soon as we hear back." },
      { w: "c", t: "Thanks", i: "greeting" },
      { w: "c", t: "I attended the client interview 2 weeks back and no one has updated me till now. Very bad experience", s: true, i: "complaint", esc: "intent_complaint" },
      { w: "ai", t: "I'm really sorry about the delay, {first} 🙏 I've flagged this to our HR team and someone will update you personally today." },
      { w: "sys", t: "Escalated to HR team · complaint" },
      { w: "c", t: "Please. I rejected another offer for this" },
    ],
  },
  B3: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Hi, customer support job details tharamo?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Customer Support Associate (Voice / Chat), Coimbatore or Remote, rotational shift, ₹2.2 – 3.6 LPA. Ethra years experience undu?" },
      { w: "c", t: "1 year voice process experience und", i: "experience_share" },
      { w: "ai", t: "Nannayi! CV PDF ivide ayakkamo?" },
      { w: "c", t: "Ayachu", m: "resume", i: "resume_submit" },
      { w: "ai", t: "Kitti, thanks! ✅ Client interview schedule cheythu tharam." },
      { w: "c", t: "Chetta, kazhinja Monday interview attend cheythu. Select aayo?", s: true, i: "job_enquiry", esc: "missing_facts", miss: ["client interview result for this candidate"] },
      { w: "ai", t: "Result client-il ninnu confirm cheyyanam. HR team udane update tharum 🙏" },
      { w: "sys", t: "Escalated to HR team · missing facts" },
    ],
  },
  B4: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Hi I got a call from someone saying they're from Knowvya", i: "business_info" },
      { w: "ai", t: "Hi {first}! Knowvya never charges candidates any fee. What did they ask you?" },
      { w: "c", t: "They said pay ₹2,000 for offer letter processing. I already paid through GPay 😟", i: "complaint", esc: "always_escalate_phrase" },
      { w: "ai", t: "Please don't make any more payments 🙏 This is not from Knowvya. I'm escalating this to our HR manager right away so they can help you." },
      { w: "sys", t: "Escalated to HR team · flagged phrase (payment / fraud)" },
      { w: "c", t: "Please help, I'm worried" },
    ],
  },
  B5: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "Hello", i: "greeting" },
      { w: "ai", t: "Hi {first}! 😊 Welcome to Knowvya. Which role are you looking for, and how many years of experience do you have?" },
      { w: "c", t: "Do you have Accounts Executive jobs in Kochi? {exp} years Tally & GST experience", i: "job_enquiry", esc: "missing_facts", miss: ["Accounts Executive openings in Kochi"] },
      { w: "ai", t: "Thanks {first}! I don't have details on Accounts openings in Kochi right now. Let me check with our recruitment team and get back to you 🙏" },
      { w: "sys", t: "Escalated to HR team · missing facts" },
      { w: "c", t: "Any update?", s: true },
      { w: "c", t: "I can join immediately", g: 3 },
    ],
  },
  B6: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Vanakkam, customer support job ku apply pannanum", i: "job_enquiry" },
      { w: "ai", t: "Vanakkam {first}! 😊 Customer Support Associate openings Coimbatore la irukku, freshers ok. Unga qualification enna?" },
      { w: "c", t: "BSc 2025 passout. English, Tamil nalla pesuven", i: "experience_share" },
      { w: "ai", t: "Super! Unga first round interview Tuesday 11 AM Google Meet la fix pannirukkom 📅" },
      { w: "sys", t: "Interview scheduled · Tue 11:00 AM IST · Google Meet" },
      { w: "c", t: "Vanakkam, naan interview ku late aagiten, reschedule panna mudiyuma?", s: true, i: "availability" },
      { w: "ai", t: "Kavalai vendam {first} 🙂 Reschedule request ah recruiter kitta anuppuren." },
      { w: "sys", t: "Conversation escalated manually by HR Manager · reschedule request", esc: "manual" },
      { w: "c", t: "Thank you, Friday or Saturday ok for me" },
    ],
  },
  // ── Escalation resolved, back to AI ──
  C1: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, what is the salary for Inside Sales for 3 years experience?", i: "salary_query", esc: "intent_salary_query" },
      { w: "ai", t: "Hi {first}! Let me connect you with our recruiter for the exact salary details 🙏" },
      { w: "sys", t: "Escalated to HR team · salary query" },
      { w: "ow", t: "Hi {first}, I'm from Knowvya HR. For 3 years in sales, the client offers up to ₹4.2 LPA fixed plus monthly incentives (avg ₹8–12k). Shall I take your profile forward?", g: 48 },
      { w: "c", t: "Yes please go ahead", i: "job_enquiry" },
      { w: "ow", t: "Done 👍 I've marked you for the client round.", g: 9 },
      { w: "sys", t: "Escalation resolved by HR Manager · returned to AI", resolved: true },
      { w: "c", t: "When will the interview be?", s: true, i: "availability" },
      { w: "ai", t: "Hi {first}! Your client interview is being scheduled. You'll receive the slot here within 24 hours 📅" },
    ],
  },
  C2: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Your recruiter didn't call me at the promised time. I waited for 1 hour", i: "complaint", esc: "intent_complaint" },
      { w: "ai", t: "So sorry about that, {first} 🙏 I've escalated this to our team right away." },
      { w: "sys", t: "Escalated to HR team · complaint" },
      { w: "st", t: "Hi {first}, apologies for the missed call, that's on us. I'm calling you in 5 minutes.", g: 22 },
      { w: "c", t: "Ok" },
      { w: "st", t: "Spoke with you just now. Interview confirmed for tomorrow 3 PM. Thanks for your patience 🙏", g: 14 },
      { w: "sys", t: "Escalation resolved by Employee · returned to AI", resolved: true },
      { w: "c", t: "Thanks for the quick help", i: "greeting" },
      { w: "ai", t: "Happy to help! All the best for tomorrow, {first} 💪" },
    ],
  },
  C3: {
    tag: "offer_sent",
    turns: [
      { w: "c", t: "Hi, did I get selected? Final round was on Friday", i: "job_enquiry", esc: "missing_facts", miss: ["final round result from client"] },
      { w: "ai", t: "Hi {first}! Let me check the final round result with our recruitment team 🙏" },
      { w: "sys", t: "Escalated to HR team · missing facts" },
      { w: "ow", t: "Congratulations {first}! 🎉 The client has confirmed your selection for Full Stack Developer. Offer letter will be emailed today.", g: 135 },
      { w: "c", t: "Wow thank you so much!! 🙏🙏" },
      { w: "ow", t: "Joining date is 5th January. Please confirm your acceptance by replying here.", g: 6 },
      { w: "c", t: "Accepted. Will join on 5th" },
      { w: "sys", t: "Lead stage changed: Interview → Placed" },
      { w: "sys", t: "Escalation resolved by Admin · returned to AI", resolved: true },
    ],
  },
  C4: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Hello, interview എപ്പോഴാണ്? ഒരു update-ഉം കിട്ടിയില്ല", i: "availability" },
      { w: "ai", t: "ഹായ് {first}! ഞാൻ recruiter-നോട് ചോദിച്ച് അറിയിക്കാം 🙏" },
      { w: "sys", t: "Conversation escalated manually by Team Lead", esc: "manual" },
      { w: "st", t: "Hi {first}, interview നാളെ രാവിലെ 11 മണിക്ക് Google Meet-ൽ ആണ്. Link ഇവിടെ അയക്കാം.", g: 70 },
      { w: "c", t: "ശരി, നന്ദി 🙏" },
      { w: "sys", t: "Interview scheduled · Tomorrow 11:00 AM IST · Google Meet" },
      { w: "sys", t: "Escalation resolved by Team Lead · returned to AI", resolved: true },
    ],
  },
  // ── Owner / staff handling ──
  O1: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, I'm interested in the Talent Acquisition role", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Great choice. How many years of recruitment experience do you have?" },
      { w: "c", t: "3 years, mostly non-IT bulk hiring", i: "experience_share" },
      { w: "ai", t: "Thanks! Please share your CV (PDF) and current CTC." },
      { w: "c", t: "CV attached, current 3.8 LPA", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Received ✅ Our HR team will review it shortly." },
      { w: "ow", t: "Hi {first}, HR Manager here. I went through your CV, strong bulk-hiring background. Can we do a quick call at 4 PM today?", g: 25 },
      { w: "c", t: "Sure, 4 PM is fine" },
      { w: "ow", t: "Great, calling you at 4 👍", g: 4 },
    ],
  },
  O2: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Hi, interview confirm aayi. Enthokke prepare cheyyanam?", i: "business_info" },
      { w: "ai", t: "Hi {first}! React hooks, Node basics, SQL joins okke nokkiko. Oru small coding round undakum 👍" },
      { w: "st", t: "Hi {first}, Team Lead aanu. Njan oru prep doc ayakkam, check cheyyu.", g: 18, m: "https://example.com/docs/interview-prep-fullstack.pdf" },
      { w: "c", t: "Thanks! Ithu mathiyo?" },
      { w: "st", t: "Mathi. All the best! 💪", g: 7 },
      { w: "c", t: "Thank you 🙏" },
    ],
  },
  O3: {
    tag: "offer_sent",
    turns: [
      { w: "c", t: "Hi, I cleared the final round I think. Any news?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Our recruiter will confirm the result with you shortly 😊" },
      { w: "ow", t: "Hi {first}, congratulations! 🎉 You're selected for Inside Sales Executive. Offer letter sent to your email.", g: 40 },
      { w: "c", t: "I received the offer letter. Can joining be moved by one week?", s: true, i: "availability" },
      { w: "ow", t: "Congratulations again! I'll check with the client on the joining date and confirm by evening.", g: 12 },
      { w: "c", t: "Thank you" },
      { w: "ow", t: "Client agreed. New joining date is 12th January ✅", s: true },
      { w: "c", t: "Perfect 🙌" },
    ],
  },
  P1: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Hi, I applied for customer support last week", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Your profile is in screening. Expect a call from our HR team within 2 days 😊" },
      { w: "c", t: "Can someone call me instead? I prefer talking on phone", s: true, i: "availability" },
      { w: "ow", t: "Sure {first}, I'll call you today at 5 PM. Pausing the bot for this chat.", g: 30 },
      { w: "sys", t: "Automation paused for this conversation by Admin" },
      { w: "c", t: "Thanks" },
    ],
  },
  // ── Second batch ──
  N1: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, do you have Python developer openings? I work with Django and FastAPI", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 We have a Python Backend Developer requirement (Django / FastAPI, 2–5 yrs) with a client in Kochi and Remote. How many years of experience do you have, and what's your notice period?" },
      { w: "c", t: "{exp} years. Notice is 45 days, current CTC 6 LPA", i: "experience_share" },
      { w: "ai", t: "Thanks! The band is ₹6 – 12 LPA depending on the client round. Have you worked with PostgreSQL, Celery or AWS?" },
      { w: "c", t: "Yes Postgres and Celery, AWS basics (EC2, S3)", i: "experience_share" },
      { w: "ai", t: "That's a solid match 👍 Please share your updated CV (PDF), and add your GitHub link in it if you have one." },
      { w: "c", t: "Sharing my CV, GitHub link is inside", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Received ✅ Our tech recruiter will review it today. Are weekday evenings okay for a 30-min technical screen?" },
      { w: "c", t: "Yes, after 6 PM works", i: "availability" },
      { w: "ai", t: "Noted! We'll confirm the slot here by tomorrow 📅" },
    ],
  },
  N2: {
    tag: "interview_scheduled",
    turns: [
      { w: "c", t: "Hello, looking for DevOps roles. Kubernetes, Terraform, Jenkins. {exp} yrs", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 👋 We have a DevOps Engineer opening (3–6 yrs, AWS + Kubernetes) with a Coimbatore product client, hybrid. What's your current & expected CTC?" },
      { w: "c", t: "Current 9, expecting {ctc}", i: "experience_share" },
      { w: "ai", t: "That's within the client's range (₹8 – 16 LPA). Please share your CV (PDF) and mention any certifications (CKA / AWS)." },
      { w: "c", t: "CKA certified. CV attached", m: "resume", i: "resume_submit" },
      { w: "ai", t: "Excellent, CKA is a big plus ✅ Shall I book the first technical round? Slots: Thu 4 PM or Fri 11 AM." },
      { w: "c", t: "Fri 11 AM please", s: true, i: "availability" },
      { w: "ai", t: "Booked! Technical round on Friday 11:00 AM over Google Meet. The link will be shared 1 hour before 📅" },
      { w: "sys", t: "Interview scheduled · Fri 11:00 AM IST · DevOps Engineer · Google Meet" },
      { w: "c", t: "Thanks, will be there" },
    ],
  },
  N3: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, automation testing job undo? Selenium + Java ariyam", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Undu, QA Automation Engineer opening undu (Selenium, TestNG, API testing), Kochi / Remote. Ethra years experience undu?" },
      { w: "c", t: "{exp} years. Postman um RestAssured um use cheythittund", i: "experience_share" },
      { w: "ai", t: "Super! Salary band ₹4 – 8 LPA aanu. Notice period ethra?" },
      { w: "c", t: "15 days, venamenkil immediate aakkam", i: "availability" },
      { w: "ai", t: "Nallathu 👍 CV PDF ivide ayakkamo?" },
      { w: "c", t: "Ayachittund", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Kitti, thanks {first}! ✅ Oru cheriya online test (45 min) undakum. Link email-il varum." },
      { w: "c", t: "Test-il enthokke chodikkum?", i: "business_info" },
      { w: "ai", t: "Selenium locators, TestNG annotations, pinne oru API testing scenario. Practice cheythu vecho 💪" },
    ],
  },
  N4: {
    tag: "screening",
    turns: [
      { w: "c", t: "Vanakkam, Java developer opening irukka? Spring Boot la {exp} years experience", i: "job_enquiry" },
      { w: "ai", t: "Vanakkam {first}! 😊 Aamaa, Java Backend Developer (Spring Boot, Microservices) opening Chennai & Coimbatore la irukku. Unga current CTC and notice period enna?" },
      { w: "c", t: "Current 7 LPA, notice 30 days", i: "experience_share" },
      { w: "ai", t: "Nalla match! Band ₹7 – 14 LPA. Kafka or Docker experience irukka?" },
      { w: "c", t: "Docker irukku, Kafka konjam theriyum", i: "experience_share" },
      { w: "ai", t: "Super 👍 Unga CV (PDF) anuppunga please." },
      { w: "c", t: "Anupitten", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Kidaichiduchu, nandri! ✅ Unga profile client kitta share pannirukkom. 2 days la update kodukkurom." },
      { w: "c", t: "Update edhavadhu irukka?", s: true, i: "job_enquiry" },
      { w: "ai", t: "{first}, client unga profile shortlist pannirukkanga 🎉 Technical round slot konjam neram la share pannuvom." },
    ],
  },
  N5: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi! Are you hiring UI/UX designers? I have {exp} yrs in Figma", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 🎨 Yes, we have a UI/UX Designer opening (1–4 yrs, Figma, design systems) for a SaaS client in Coimbatore / Hybrid. Could you share your portfolio link?" },
      { w: "c", t: "Here's my portfolio", m: "https://example.com/portfolio/uiux-case-studies.pdf", i: "resume_submit" },
      { w: "ai", t: "Thanks, received ✅ Do you also have experience with user research or usability testing?" },
      { w: "c", t: "Yes, I ran usability tests for a fintech app last year", i: "experience_share" },
      { w: "ai", t: "Lovely 👍 The band is ₹4 – 9 LPA. What's your expected CTC and notice period?" },
      { w: "c", t: "Expecting {ctc}, notice 30 days", i: "experience_share" },
      { w: "ai", t: "Noted! Please also share your CV (PDF) so we can send the full profile to the client." },
      { w: "c", t: "CV attached", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Got it {first}! ✅ The client's design lead will review your portfolio and we'll update you within 2 working days." },
    ],
  },
  N6: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "ഹലോ, telecalling ജോലി ഉണ്ടോ? Plus two കഴിഞ്ഞു", i: "job_enquiry" },
      { w: "ai", t: "ഹലോ {first}! 😊 ഉണ്ട്, Telecaller / Inside Sales ഒഴിവുകൾ ഉണ്ട്, freshers-ന് apply ചെയ്യാം. ഏത് city ആണ് നല്ലത്?" },
      { w: "c", t: "{city} അല്ലെങ്കിൽ Kochi", i: "location_query" },
      { w: "ai", t: "Kochi-ൽ day shift ഒഴിവുണ്ട്. Salary ₹1.8 – 2.6 LPA + incentives. Malayalam കൂടാതെ English സംസാരിക്കാമോ?" },
      { w: "c", t: "English കുറച്ച് അറിയാം, Malayalam നന്നായി", i: "experience_share" },
      { w: "ai", t: "മതി 👍 CV ഉണ്ടെങ്കിൽ അയക്കൂ, ഇല്ലെങ്കിൽ പേര്, വയസ്സ്, qualification ഇവിടെ type ചെയ്താൽ മതി." },
      { w: "c", t: "CV ഇല്ല. {first}, 20 വയസ്സ്, Plus two Commerce", s: true, i: "experience_share" },
      { w: "ai", t: "നന്ദി {first}! ✅ Details save ചെയ്തു. നാളെ HR team വിളിക്കും 📞" },
      { w: "c", t: "ok thank you", i: "greeting" },
    ],
  },
  N7: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Good morning. I'm an MBA HR fresher, any HR executive openings?", i: "job_enquiry" },
      { w: "ai", t: "Good morning {first}! 😊 We have HR Executive (Operations) and Talent Acquisition Trainee openings in Coimbatore. Have you done any internship in recruitment or payroll?" },
      { w: "c", t: "Yes, 3 month internship in recruitment at a staffing firm", i: "experience_share" },
      { w: "ai", t: "That helps a lot 👍 The trainee role is ₹2.4 – 3.2 LPA with a 6-month path to Talent Acquisition Specialist. Interested?" },
      { w: "c", t: "Yes interested. Is it work from office?", i: "location_query" },
      { w: "ai", t: "Yes, work from office in Peelamedu, Coimbatore, Mon–Sat, 9:30 AM – 6:30 PM. Please share your CV (PDF)." },
      { w: "c", t: "Attached my CV", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Received ✅ Thanks {first}! HR will call you for a quick screen." },
      { w: "c", t: "Hi, haven't got the call yet", s: true, i: "job_enquiry" },
      { w: "ai", t: "Sorry for the wait, {first} 🙏 I've nudged the HR team, you'll get a call before 1 PM today." },
    ],
  },
  N8: {
    tag: "screening",
    turns: [
      { w: "c", t: "Hi, digital marketing opening reel-il kandu. Details parayamo?", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 😊 Digital Marketing Executive (SEO, Meta Ads, content), Coimbatore / Hybrid, 1–3 yrs, ₹3 – 5.5 LPA. Ethra years experience undu?" },
      { w: "c", t: "{exp} years, Meta ads um Google ads um handle cheyyunnund", i: "experience_share" },
      { w: "ai", t: "Kollam! Monthly ad spend ethra vare handle cheythittund?" },
      { w: "c", t: "Around 2 lakh per month, 4 clients", i: "experience_share" },
      { w: "ai", t: "Nalla experience 👍 CV-um 1–2 campaign results-um share cheyyamo?" },
      { w: "c", t: "Ithaa CV, campaign report um ithil und", s: true, m: "resume", i: "resume_submit" },
      { w: "ai", t: "Kitti ✅ Thanks {first}! Marketing head review cheythittu interview schedule cheyyam." },
    ],
  },
  N9: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Hi, I'm shortlisted for the Node.js role", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! 🎉 Yes, you're shortlisted for the Full Stack Developer client round. Anything I can help with?" },
      { w: "c", t: "My notice is 90 days. Will the client do a notice buyout? And any joining bonus?", i: "salary_query", esc: "intent_salary_query" },
      { w: "ai", t: "Good question, {first}. Buyout and joining bonus are decided by the client, so I'm connecting you with our recruiter 🙏" },
      { w: "sys", t: "Escalated to HR team · salary query" },
      { w: "c", t: "Ok. I have another offer, need an answer by Friday" },
      { w: "c", t: "Please let me know soon", g: 4 },
      { w: "c", t: "Any update on the buyout?", s: true },
    ],
  },
  N10: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "Hi, gulf job undo? Dubai il sales", i: "job_enquiry" },
      { w: "ai", t: "Hi {first}! Currently our openings are in India (Coimbatore, Chennai, Kochi, Bengaluru, Remote). Are you open to Indian locations?" },
      { w: "c", t: "India venda. Visa processing ningal cheyyumo? Ethra fees?", i: "unknown", esc: "intent_unknown" },
      { w: "ai", t: "Visa / overseas placement details ente kayyil illa, {first}. Recruiter-ne connect cheyyam, avar reply tharum 🙏" },
      { w: "sys", t: "Escalated to HR team · unknown intent" },
      { w: "c", t: "Ok wait cheyyam" },
    ],
  },
  N11: {
    tag: "offer_sent",
    turns: [
      { w: "c", t: "Hi, the client HR called me with an offer of 8.5 LPA", i: "job_enquiry" },
      { w: "ai", t: "Congratulations {first}! 🎉 Our recruiter will reach out to walk you through the offer details." },
      { w: "ow", t: "Hi {first}, recruiter here. Congratulations! The 8.5 LPA is fixed + 10% variable. Any questions before you accept?", g: 15 },
      { w: "c", t: "Can they make it 9 fixed? My current is 7.2", i: "salary_query" },
      { w: "ow", t: "Let me speak to the client HR. Give me till evening 👍", g: 20 },
      { w: "c", t: "Sure" },
      { w: "ow", t: "Good news! The client agreed to 9 LPA fixed ✅ Revised offer letter will come by email today.", s: true },
      { w: "c", t: "Thank you so much! Accepting it 🙏" },
      { w: "ow", t: "Wonderful. Please share your resignation acceptance once your current company confirms.", g: 5 },
      { w: "c", t: "Will do" },
    ],
  },
  N12: {
    tag: "follow_up",
    turns: [
      { w: "c", t: "Vanakkam, customer support job pathi kekkanum", i: "job_enquiry" },
      { w: "ai", t: "Vanakkam {first}! 😊 Customer Support Associate openings Coimbatore la irukku, rotational shift, ₹2.2 – 3.6 LPA. Evlo years experience?" },
      { w: "c", t: "{exp} year voice process. Aana type panna kashtam, phone la pesalama?", i: "availability" },
      { w: "ai", t: "Kandippa! Namma recruiter ungalai call pannuvanga 📞 Endha time convenient?" },
      { w: "c", t: "Saayangalam 6 manikku mela", i: "availability" },
      { w: "ow", t: "Vanakkam {first}, HR Manager here. Naan 6:30 ku call panren. Indha chat la bot ah pause pannirukken.", g: 26 },
      { w: "sys", t: "Automation paused for this conversation by HR Manager" },
      { w: "c", t: "Sari, nandri" },
    ],
  },
  N13: {
    tag: "offer_sent",
    turns: [
      { w: "c", t: "Hi, joining letter ഇതുവരെ കിട്ടിയില്ല. Monday join ചെയ്യണം", i: "job_enquiry", esc: "missing_facts", miss: ["joining letter dispatch status"] },
      { w: "ai", t: "ഹായ് {first}! Joining letter status ഞാൻ HR team-നോട് ചോദിച്ച് അറിയിക്കാം 🙏" },
      { w: "sys", t: "Escalated to HR team · missing facts" },
      { w: "st", t: "Hi {first}, Knowvya-യിൽ നിന്നാണ്. Client HR ഇന്ന് വൈകുന്നേരം joining letter email ചെയ്യും. Spam folder-ഉം നോക്കണേ.", g: 35 },
      { w: "c", t: "ശരി, നന്ദി 🙏" },
      { w: "st", t: "Joining letter അയച്ചു എന്ന് client confirm ചെയ്തു ✅", s: true },
      { w: "c", t: "കിട്ടി! Thank you" },
      { w: "sys", t: "Escalation resolved by Employee · returned to AI", resolved: true },
      { w: "c", t: "Monday എത്ര മണിക്കാണ് report ചെയ്യേണ്ടത്?", s: true, i: "availability" },
      { w: "ai", t: "Monday രാവിലെ 9:30-ന് client office reception-ൽ report ചെയ്യണം. ID proof-ഉം 2 photos-ഉം കൊണ്ടുവരണേ 😊 All the best {first}!" },
    ],
  },
  N14: {
    tag: "new_enquiry",
    turns: [
      { w: "c", t: "Hi, saw your walk-in drive post. Is it happening this Saturday?", i: "business_info" },
      { w: "ai", t: "Hi {first}! 😊 Yes, the walk-in drive is this Saturday, 10 AM – 4 PM at our Peelamedu office, Coimbatore. Roles: Inside Sales and Customer Support." },
      { w: "c", t: "I'm a fresher, BA English. Can I come?", i: "experience_share" },
      { w: "ai", t: "Absolutely, freshers are welcome 🙌 Bring 2 copies of your CV and an ID proof. Want me to pre-register you so you skip the queue?" },
      { w: "c", t: "Yes please", i: "job_enquiry" },
      { w: "ai", t: "Done ✅ You're pre-registered for Saturday. Your token number will be shared here on Friday evening." },
      { w: "c", t: "Thanks a lot", i: "greeting" },
      { w: "ai", t: "See you on Saturday, {first}! 👋" },
    ],
  },
};

interface ConvPlan {
  cust: number; // 1-based candidate index
  script: keyof typeof SCRIPTS;
  state: ConvState;
  lastH: number; // hours ago of the last message
  spanD: number; // days between first and last session
  human?: UserKey; // who sends ow/st turns
  escAssign?: UserKey | null; // open escalation assignee
  unread?: boolean;
  summary?: string;
}

const PLANS: ConvPlan[] = [
  { cust: 1, script: "A1", state: "ai_active", lastH: 1.5, spanD: 6, summary: "3 yrs React/Node dev from Kochi, expects ~9 LPA, 30 days notice. Screening call booked for Wed 11 AM." },
  { cust: 2, script: "A2", state: "ai_active", lastH: 3, spanD: 2, unread: true, summary: "BCom 2025 fresher, wants Inside Sales in Coimbatore. CV received, HR phone screen tomorrow morning." },
  { cust: 3, script: "A3", state: "ai_active", lastH: 0.6, spanD: 1, unread: true, summary: "1 yr call-center experience, prefers remote Customer Support. CV received; asked about typing test." },
  { cust: 4, script: "A4", state: "ai_active", lastH: 5, spanD: 0.3 },
  { cust: 5, script: "A5", state: "ai_active", lastH: 9, spanD: 11, summary: "2 yrs telecalling, trilingual (Tamil/English/Hindi). Shortlisted for Inside Sales Chennai." },
  { cust: 6, script: "A6", state: "ai_active", lastH: 14, spanD: 3 },
  { cust: 7, script: "A7", state: "ai_active", lastH: 0.2, spanD: 0, unread: true },
  { cust: 8, script: "A8", state: "ai_active", lastH: 20, spanD: 2 },
  { cust: 9, script: "A9", state: "ai_active", lastH: 30, spanD: 7 },
  { cust: 10, script: "A1", state: "ai_active", lastH: 52, spanD: 11, summary: "4 yrs React/Next/Node, Bengaluru. Shortlisted for Full Stack; screening call booked." },
  { cust: 11, script: "A2", state: "ai_active", lastH: 96, spanD: 15 },
  { cust: 12, script: "A3", state: "ai_active", lastH: 168, spanD: 16 },
  { cust: 13, script: "A5", state: "ai_active", lastH: 288, spanD: 15 },
  { cust: 14, script: "A4", state: "ai_active", lastH: 480, spanD: 9 },
  { cust: 15, script: "B1", state: "escalated", lastH: 22.6, spanD: 3, escAssign: "lead", unread: true, summary: "6 yrs Java/Spring, open to Node. Wants recruiter to negotiate 16 LPA. Waiting on HR." },
  { cust: 16, script: "B2", state: "escalated", lastH: 2.5, spanD: 26, escAssign: null, unread: true, summary: "Complaint: no update 2 weeks after client interview. Rejected by client, not yet informed." },
  { cust: 17, script: "B3", state: "escalated", lastH: 6, spanD: 15, escAssign: "emp", unread: true, summary: "Asking for client interview result (attended Monday). Needs recruiter confirmation." },
  { cust: 18, script: "B4", state: "escalated", lastH: 1, spanD: 0.05, escAssign: null, unread: true, summary: "Reports a fake 'Knowvya' caller who took ₹2,000 for an offer letter. Possible fraud, urgent." },
  { cust: 19, script: "B5", state: "escalated", lastH: 4.5, spanD: 1.05, escAssign: "emp", unread: true, summary: "4 yrs Tally/GST, wants Accounts Executive in Kochi (not in current openings). Immediate joiner." },
  { cust: 20, script: "B6", state: "escalated", lastH: 23.2, spanD: 7, escAssign: null, unread: true, summary: "Fresher missed interview slot, requests reschedule to Friday/Saturday." },
  { cust: 21, script: "C1", state: "ai_active", lastH: 84, spanD: 1.5, human: "hr" },
  { cust: 22, script: "C2", state: "ai_active", lastH: 29, spanD: 1.3, human: "emp" },
  { cust: 23, script: "C3", state: "ai_active", lastH: 216, spanD: 0, human: "admin", summary: "Placed as Full Stack Developer, joining 5 Jan. Offer accepted." },
  { cust: 24, script: "C4", state: "ai_active", lastH: 504, spanD: 0, human: "lead" },
  { cust: 25, script: "O1", state: "owner_handling", lastH: 22.9, spanD: 4, human: "hr", summary: "3 yrs non-IT bulk hiring, current 3.8 LPA. HR Manager calling at 4 PM." },
  { cust: 26, script: "O2", state: "owner_handling", lastH: 4, spanD: 0, human: "lead" },
  { cust: 27, script: "O3", state: "owner_handling", lastH: 8, spanD: 24, human: "admin", summary: "Selected for Inside Sales; joining moved to 12 Jan at candidate's request." },
  { cust: 28, script: "P1", state: "paused", lastH: 48, spanD: 4, human: "admin" },
  // Second batch (conversations 29-60)
  { cust: 41, script: "N1", state: "ai_active", lastH: 0.4, spanD: 1, unread: true, summary: "3 yrs Python (Django/FastAPI, Postgres, Celery), Kochi. Notice 45 days, current 6 LPA. Tech screen after 6 PM." },
  { cust: 42, script: "N2", state: "ai_active", lastH: 26, spanD: 2, summary: "4 yrs DevOps, CKA certified, expects 13 LPA. Technical round booked Fri 11 AM." },
  { cust: 43, script: "N3", state: "ai_active", lastH: 15, spanD: 1 },
  { cust: 44, script: "N4", state: "ai_active", lastH: 17, spanD: 4, summary: "4 yrs Java/Spring Boot, Chennai, current 7 LPA. Shortlisted by client; tech round slot pending." },
  { cust: 45, script: "N5", state: "ai_active", lastH: 12, spanD: 2 },
  { cust: 46, script: "N6", state: "ai_active", lastH: 13, spanD: 0.2 },
  { cust: 47, script: "N7", state: "ai_active", lastH: 27, spanD: 3, unread: true },
  { cust: 48, script: "N8", state: "ai_active", lastH: 20, spanD: 1 },
  { cust: 49, script: "N9", state: "escalated", lastH: 1.8, spanD: 1, escAssign: "lead", unread: true, summary: "Shortlisted Node.js dev with 90 days notice. Wants buyout + joining bonus; competing offer deadline Friday." },
  { cust: 50, script: "N10", state: "escalated", lastH: 3.4, spanD: 0, escAssign: null, unread: true, summary: "3 yrs field sales, wants Gulf/Dubai placement and asked about visa fees. Not a current offering." },
  { cust: 51, script: "B3", state: "escalated", lastH: 22.4, spanD: 5, escAssign: "hr", unread: true, summary: "Attended client interview Monday, asking for the result. Window closes soon." },
  { cust: 52, script: "B6", state: "escalated", lastH: 8, spanD: 3, escAssign: "emp", unread: true, summary: "Fresher missed interview slot, wants Friday/Saturday reschedule." },
  { cust: 53, script: "N11", state: "owner_handling", lastH: 19, spanD: 1, human: "hr", summary: "Offer negotiated from 8.5 to 9 LPA fixed; candidate accepted. Awaiting resignation acceptance." },
  { cust: 54, script: "N12", state: "paused", lastH: 30, spanD: 0.2, human: "hr" },
  { cust: 55, script: "N13", state: "ai_active", lastH: 40, spanD: 2, human: "emp", summary: "Placed in Customer Support. Joining letter resent by client; reporting Monday 9:30 AM." },
  { cust: 56, script: "N14", state: "ai_active", lastH: 0.15, spanD: 0, unread: true },
  { cust: 57, script: "N1", state: "ai_active", lastH: 50, spanD: 3 },
  { cust: 58, script: "N2", state: "ai_active", lastH: 34, spanD: 2 },
  { cust: 59, script: "A5", state: "ai_active", lastH: 45, spanD: 3 },
  { cust: 60, script: "A3", state: "ai_active", lastH: 16, spanD: 1 },
  { cust: 61, script: "A1", state: "ai_active", lastH: 60, spanD: 5 },
  { cust: 62, script: "A4", state: "ai_active", lastH: 66, spanD: 0.4 },
  { cust: 63, script: "N7", state: "ai_active", lastH: 70, spanD: 4 },
  { cust: 64, script: "N4", state: "ai_active", lastH: 21, spanD: 6 },
  { cust: 65, script: "N5", state: "ai_active", lastH: 18, spanD: 3 },
  { cust: 66, script: "N3", state: "ai_active", lastH: 28, spanD: 2 },
  { cust: 67, script: "C2", state: "ai_active", lastH: 55, spanD: 1, human: "lead" },
  { cust: 68, script: "N8", state: "ai_active", lastH: 75, spanD: 2 },
  { cust: 69, script: "O1", state: "owner_handling", lastH: 22.2, spanD: 2, human: "hr", summary: "3 yrs non-IT bulk hiring. HR Manager call scheduled; window closing soon." },
  { cust: 70, script: "A6", state: "ai_active", lastH: 100, spanD: 4 },
  { cust: 71, script: "A9", state: "ai_active", lastH: 120, spanD: 3 },
  { cust: 72, script: "A7", state: "ai_active", lastH: 240, spanD: 3 },
];

// Outbound messages that should show as failed: "conv#:turn#"
const FAILED_TURNS = new Set(["11:5", "14:7", "49:3", "58:7"]);

const FACTS: Record<Intent, string[]> = {
  job_enquiry: ["job_openings", "locations"],
  experience_share: ["job_openings.experience_required", "ctc_range"],
  resume_submit: ["policies.resume_format", "policies.screening"],
  salary_query: ["ctc_range"],
  availability: ["policies.interview_mode", "working_hours"],
  location_query: ["job_openings.locations"],
  greeting: ["tone_examples"],
  business_info: ["faqs", "policies.candidate_fee"],
  complaint: [],
  unknown: [],
  off_topic: [],
};

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // Users
  const userRows = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.businessId, BUSINESS_ID));
  // Resolve the four demo logins by EMAIL (the seed also creates many extra employees/leads, so role lookups are ambiguous).
  const byEmail = (email: string) => userRows.find((u) => u.email.toLowerCase() === email);
  const admin = byEmail("admin@knowvya.com");
  const hr = byEmail("hr@knowvya.com");
  const lead = byEmail("lead@knowvya.com");
  const emp = byEmail("emp@knowvya.com");
  if (!admin || !hr || !lead || !emp) {
    throw new Error("Expected admin@, hr@, lead@ and emp@knowvya.com users for knowvya-business-01");
  }
  // Give the four logins realistic display names (only replaces the generic placeholders; email/password/role untouched).
  const LOGIN_NAMES: [{ id: string; name: string }, string[], string][] = [
    [admin, ["Admin"], "Rajesh Menon"],
    [hr, ["HR Manager"], "Priya Nair"],
    [lead, ["Team Lead"], "Suresh Kumar"],
    [emp, ["Employee"], "Anjali Das"],
  ];
  for (const [u, generic, realName] of LOGIN_NAMES) {
    if (generic.includes(u.name)) {
      await db.update(users).set({ name: realName }).where(eq(users.id, u.id));
      u.name = realName;
    }
  }
  const U: Record<UserKey, { id: string; name: string; role: string }> = { admin, hr, lead, emp };
  const actorType = (k: UserKey) => (k === "admin" || k === "hr" ? "admin" : "staff");

  // ── 0. Clean previous demo rows (FK-safe order) ────────────────────────────
  const B = BUSINESS_ID;
  await db.delete(broadcastRecipients).where(and(eq(broadcastRecipients.businessId, B), or(like(broadcastRecipients.id, LIKE_P), like(broadcastRecipients.broadcastId, LIKE_P), like(broadcastRecipients.customerId, LIKE_P))));
  await db.delete(broadcasts).where(and(eq(broadcasts.businessId, B), like(broadcasts.id, LIKE_P)));
  await db.delete(igComments).where(and(eq(igComments.businessId, B), like(igComments.id, LIKE_P)));
  await db.delete(igCommentRules).where(and(eq(igCommentRules.businessId, B), like(igCommentRules.id, LIKE_P)));
  await db.delete(taskActivity).where(and(eq(taskActivity.businessId, B), like(taskActivity.id, LIKE_P)));
  await db.delete(taskComments).where(and(eq(taskComments.businessId, B), like(taskComments.id, LIKE_P)));
  await db.delete(taskChecklistItems).where(and(eq(taskChecklistItems.businessId, B), like(taskChecklistItems.id, LIKE_P)));
  await db.delete(dailyTasks).where(and(eq(dailyTasks.businessId, B), like(dailyTasks.id, LIKE_P)));
  await db.delete(taskColumns).where(and(eq(taskColumns.businessId, B), like(taskColumns.id, LIKE_P)));
  await db.delete(taskBoards).where(and(eq(taskBoards.businessId, B), like(taskBoards.id, LIKE_P)));
  await db.delete(teamMembers).where(and(eq(teamMembers.businessId, B), like(teamMembers.id, LIKE_P)));
  await db.delete(teams).where(and(eq(teams.businessId, B), like(teams.id, LIKE_P)));
  await db.delete(users).where(and(eq(users.businessId, B), like(users.id, LIKE_P)));
  await db.delete(employeeLoginHistory).where(and(eq(employeeLoginHistory.businessId, B), like(employeeLoginHistory.id, LIKE_P)));
  await db.delete(attendanceRecords).where(and(eq(attendanceRecords.businessId, B), like(attendanceRecords.id, LIKE_P)));
  await db.delete(auditLog).where(and(eq(auditLog.businessId, B), or(like(auditLog.id, LIKE_P), like(auditLog.conversationId, LIKE_P))));
  await db.delete(aiDecisions).where(and(eq(aiDecisions.businessId, B), or(like(aiDecisions.id, LIKE_P), like(aiDecisions.conversationId, LIKE_P))));
  await db.delete(escalations).where(and(eq(escalations.businessId, B), or(like(escalations.id, LIKE_P), like(escalations.conversationId, LIKE_P))));
  await db.delete(messages).where(and(eq(messages.businessId, B), or(like(messages.id, LIKE_P), like(messages.conversationId, LIKE_P))));
  await db.delete(conversations).where(and(eq(conversations.businessId, B), like(conversations.id, LIKE_P)));
  await db.delete(customers).where(and(eq(customers.businessId, B), like(customers.id, LIKE_P)));
  console.log("Cleared previous demo rows.");

  // ── 1. Channels ─────────────────────────────────────────────────────────────
  const existingChannels = await db
    .select({ id: channels.id, type: channels.type })
    .from(channels)
    .where(eq(channels.businessId, B));
  let wa = existingChannels.find((c) => c.type === "whatsapp");
  let ig = existingChannels.find((c) => c.type === "instagram");
  if (!wa) {
    await db.insert(channels).values({ id: `${P}ch-whatsapp`, businessId: B, type: "whatsapp", identifier: `demo-whatsapp-${B}`, status: "active" }).onConflictDoNothing();
    wa = { id: `${P}ch-whatsapp`, type: "whatsapp" };
  }
  if (!ig) {
    await db.insert(channels).values({ id: `${P}ch-instagram`, businessId: B, type: "instagram", identifier: `demo-instagram-${B}`, status: "active" }).onConflictDoNothing();
    ig = { id: `${P}ch-instagram`, type: "instagram" };
  }
  const channelId = (ch: "whatsapp" | "instagram") => (ch === "whatsapp" ? wa!.id : ig!.id);

  // ── 2. Build conversations + messages (timeline first, customers derive createdAt) ──
  const custIds = CANDIDATES.map((_, i) => `${P}cust-${String(i + 1).padStart(3, "0")}`);
  const convRows: ConversationInsert[] = [];
  const msgRows: MessageInsert[] = [];
  const decisionRows: AiDecisionInsert[] = [];
  const escRows: EscalationInsert[] = [];
  const audits: AuditInsert[] = [];
  const custFirstAt = new Map<number, Date>();
  const custLastAt = new Map<number, Date>();
  const convIdByCust = new Map<number, string>();
  let waMsgCounter = 0;

  for (const [planIdx, plan] of PLANS.entries()) {
    const cand = at(CANDIDATES, plan.cust - 1);
    const script = SCRIPTS[plan.script]!;
    const convId = `${P}conv-${String(planIdx + 1).padStart(3, "0")}`;
    convIdByCust.set(plan.cust, convId);
    const first = cand.name.split(" ")[0] ?? cand.name;
    const resumeUrl = `https://example.com/resumes/${slug(cand.name)}.pdf`;
    const fill = (t: string) =>
      t.replaceAll("{first}", first).replaceAll("{exp}", String(cand.exp)).replaceAll("{city}", cand.city).replaceAll("{ctc}", cand.ctc);

    // Split into sessions and compute in-session offsets (minutes)
    const sessions: { turn: Turn; idx: number; off: number }[][] = [];
    for (const [idx, turn] of script.turns.entries()) {
      if (idx === 0 || turn.s) sessions.push([]);
      const cur = sessions[sessions.length - 1]!;
      const prev = cur[cur.length - 1];
      let gap = 0;
      if (prev) {
        if (turn.g !== undefined) gap = turn.g;
        else if (turn.w === "c") gap = between(1.5, 5);
        else if (turn.w === "ai") gap = between(0.3, 0.9);
        else if (turn.w === "sys") gap = 0.15;
        else gap = between(6, 35);
      }
      cur.push({ turn, idx, off: (prev?.off ?? 0) + gap });
    }
    const durations = sessions.map((s) => s[s.length - 1]!.off * MIN);
    const lastEnd = ago(plan.lastH * HOUR);
    const lastStart = plus(lastEnd, -durations[durations.length - 1]!);
    const K = sessions.length;
    let firstStart = ago(plan.lastH * HOUR + plan.spanD * DAY);
    if (K > 1 && lastStart.getTime() - firstStart.getTime() < (K - 1) * 2 * HOUR) {
      firstStart = plus(lastStart, -(K - 1) * 2 * HOUR);
    }
    const starts: Date[] = sessions.map((_, k) =>
      K === 1 ? lastStart : new Date(firstStart.getTime() + ((lastStart.getTime() - firstStart.getTime()) * k) / (K - 1)),
    );

    let lastInboundId: string | null = null;
    let lastInboundIntent: Intent = "job_enquiry";
    let lastCustomerAt: Date | null = null;
    let lastMsgAt: Date | null = null;
    let pendingEsc: { reason: EscReason; at: Date; miss: string[] } | null = null;
    let escRecord: EscalationInsert | null = null;
    const humanKey: UserKey = plan.human ?? "admin";
    const lang = cand.lang === "tamil" ? "english" : cand.lang;

    for (const [k, sess] of sessions.entries()) {
      for (const { turn, idx, off } of sess) {
        const createdAt = plus(starts[k]!, off * MIN);
        lastMsgAt = createdAt;
        const msgId = `${convId}-m${String(idx + 1).padStart(2, "0")}`;
        const inbound = turn.w === "c";
        const ageH = (NOW.getTime() - createdAt.getTime()) / HOUR;
        let delivery: "sent" | "delivered" | "read" | "failed" = inbound
          ? "delivered"
          : ageH < 0.15 ? "sent" : ageH < 4 ? (rand() < 0.5 ? "delivered" : "read") : rand() < 0.88 ? "read" : "delivered";
        if (!inbound && FAILED_TURNS.has(`${planIdx + 1}:${idx}`)) delivery = "failed";
        const media: string[] = turn.m === "resume" ? [resumeUrl] : turn.m ? [turn.m] : [];
        const senderType = turn.w === "c" ? "customer" : turn.w === "ai" ? "ai" : turn.w === "ow" ? "owner" : turn.w === "st" ? "staff" : "system";
        const senderId = turn.w === "ow" || turn.w === "st" ? U[humanKey].id : null;
        // System turns are internal notes: keep them outbound so they render on the business side.
        msgRows.push({
          id: msgId,
          conversationId: convId,
          businessId: B,
          direction: inbound ? "inbound" : "outbound",
          senderType,
          senderId,
          content: fill(turn.t),
          mediaUrls: media,
          metaMessageId: turn.w === "sys" ? null : `${P}wamid-${String(++waMsgCounter).padStart(4, "0")}`,
          deliveryStatus: turn.w === "sys" ? "delivered" : delivery,
          metadata: { demo: true, ...(delivery === "failed" ? { error: "Message failed to send (131047: re-engagement required)" } : {}) },
          createdAt,
        });

        if (inbound) {
          lastInboundId = msgId;
          lastInboundIntent = turn.i ?? lastInboundIntent;
          lastCustomerAt = createdAt;
        }

        // Escalation markers
        if (turn.esc) {
          pendingEsc = { reason: turn.esc, at: createdAt, miss: turn.miss ?? [] };
          const escId = `${P}esc-${String(escRows.length + 1).padStart(3, "0")}`;
          const escCreated = plus(createdAt, turn.esc === "manual" ? 0 : 40_000);
          const assignee = plan.state === "escalated" ? plan.escAssign ?? null : plan.human ?? null;
          escRecord = {
            id: escId,
            businessId: B,
            conversationId: convId,
            reason: turn.esc,
            assignedToUserId: assignee ? U[assignee].id : null,
            assignedByUserId: assignee ? (assignee === "hr" || assignee === "admin" ? U[assignee].id : U.hr.id) : null,
            assignedAt: assignee ? plus(escCreated, between(4, 25) * MIN) : null,
            alertedAt: plus(escCreated, 5_000),
            remindedAt: null,
            resolvedAt: null,
            resolvedByUserId: null,
            createdAt: escCreated,
          };
          escRows.push(escRecord);
          audits.push({
            id: did("audit"),
            businessId: B,
            actorId: turn.esc === "manual" ? U[plan.cust === 20 ? "hr" : "lead"].id : null,
            actorType: turn.esc === "manual" ? (plan.cust === 20 ? "admin" : "staff") : "ai",
            action: "escalation_created",
            conversationId: convId,
            escalationId: escId,
            details: { reason: turn.esc, demo: true },
            createdAt: escCreated,
          });
          if (escRecord.assignedToUserId && escRecord.assignedAt) {
            audits.push({
              id: did("audit"),
              businessId: B,
              actorId: escRecord.assignedByUserId ?? null,
              actorType: "admin",
              action: "escalation_assigned",
              conversationId: convId,
              escalationId: escId,
              targetUserId: escRecord.assignedToUserId,
              details: { demo: true },
              createdAt: escRecord.assignedAt,
            });
          }
        }
        if (turn.resolved && escRecord) {
          escRecord.resolvedAt = createdAt;
          escRecord.resolvedByUserId = U[humanKey].id;
          audits.push({
            id: did("audit"),
            businessId: B,
            actorId: U[humanKey].id,
            actorType: actorType(humanKey),
            action: "conversation_resolved",
            conversationId: convId,
            escalationId: escRecord.id ?? null,
            details: { demo: true },
            createdAt,
          });
        }

        // AI decisions
        if (turn.w === "ai" && lastInboundId) {
          const escalating = pendingEsc && pendingEsc.reason !== "manual" && createdAt.getTime() - pendingEsc.at.getTime() < 5 * MIN;
          decisionRows.push({
            id: `${P}aid-${msgId.slice(P.length)}`,
            messageId: lastInboundId,
            conversationId: convId,
            businessId: B,
            intent: lastInboundIntent,
            replyDraft: fill(turn.t),
            factsUsed: FACTS[lastInboundIntent],
            missingFacts: escalating ? pendingEsc!.miss : [],
            escalate: Boolean(escalating),
            escalateReason: escalating ? pendingEsc!.reason : null,
            suggestedTag: script.tag,
            languageDetected: lang,
            sent: true,
            createdAt,
          });
          if (!escalating && rand() < 0.08) {
            audits.push({
              id: did("audit"),
              businessId: B,
              actorId: null,
              actorType: "ai",
              action: "auto_reply_sent",
              conversationId: convId,
              details: { messageId: msgId, intent: lastInboundIntent, demo: true },
              createdAt,
            });
          }
        }
        if ((turn.w === "ow" || turn.w === "st") && rand() < 0.3) {
          audits.push({
            id: did("audit"),
            businessId: B,
            actorId: U[humanKey].id,
            actorType: actorType(humanKey),
            action: "reply_sent",
            conversationId: convId,
            details: { messageId: msgId, preview: fill(turn.t).slice(0, 100), demo: true },
            createdAt,
          });
        }
      }
    }

    // Oldest open escalation gets a reminder
    if (escRecord && plan.state === "escalated" && plan.cust === 19 && escRecord.createdAt) {
      escRecord.remindedAt = plus(escRecord.createdAt as Date, 2 * HOUR);
    }
    if (plan.state === "paused") {
      audits.push({
        id: did("audit"),
        businessId: B,
        actorId: U.admin.id,
        actorType: "admin",
        action: "conversation_paused",
        conversationId: convId,
        details: { from: "owner_handling", to: "paused", demo: true },
        createdAt: plus(lastMsgAt!, -2 * MIN),
      });
    }

    const firstAt = starts[0]!;
    custFirstAt.set(plan.cust, firstAt);
    custLastAt.set(plan.cust, lastMsgAt!);
    convRows.push({
      id: convId,
      businessId: B,
      customerId: custIds[plan.cust - 1]!,
      channelId: channelId(cand.ch),
      state: plan.state,
      tag: script.tag,
      lastCustomerMessageAt: lastCustomerAt,
      windowClosesAt: lastCustomerAt ? plus(lastCustomerAt, DAY) : null,
      lastMessageAt: lastMsgAt,
      adminLastReadAt: plan.unread && lastCustomerAt ? plus(lastCustomerAt, -MIN) : lastMsgAt,
      aiSummary: plan.summary ?? null,
      aiSummaryUpdatedAt: plan.summary ? lastMsgAt : null,
      createdAt: plus(firstAt, -MIN),
      updatedAt: lastMsgAt!,
    });
  }

  // ── 3. Customers ────────────────────────────────────────────────────────────
  const custRows: CustomerInsert[] = CANDIDATES.map((c, i) => {
    const n = i + 1;
    const [lo, hi] = FIT_RANGE[c.stage];
    const createdAt = custFirstAt.get(n)
      ? plus(custFirstAt.get(n)!, -2 * MIN)
      : ago((c.createdDaysAgo ?? 10) * DAY + between(0, 6) * HOUR);
    return {
      id: custIds[i]!,
      businessId: B,
      channelId: channelId(c.ch),
      name: c.name,
      handleOrPhone: c.ch === "whatsapp" ? `9190000000${String(n).padStart(2, "0")}` : (c.handle ?? `${slug(c.name)}.demo`),
      language: c.lang,
      notes: c.notes ?? null,
      city: c.city,
      isFavourite: Boolean(c.fav),
      isPriority: Boolean(c.prio),
      optedOut: Boolean(c.optedOut),
      optedOutAt: c.optedOut ? plus(createdAt, 3 * DAY) : null,
      optOutSource: c.optedOut ? "keyword" : null,
      leadStage: c.stage,
      experienceYears: c.exp,
      experienceLevel: expLevel(c.exp),
      jobPreferences: { roles: c.roles, shift: c.shift ?? "Day", locations: [c.city], expectedCtc: c.ctc },
      skills: c.skills,
      leadCategory: c.category,
      fitScore: intBetween(lo, hi),
      resumeUrl: c.resume ? `https://example.com/resumes/${slug(c.name)}.pdf` : null,
      assignedToUserId: c.assigned ? U[c.assigned].id : null,
      createdAt,
      updatedAt: custLastAt.get(n) ?? plus(createdAt, between(1, 48) * HOUR),
    };
  });

  await insertChunked(custRows, (chunk) => db.insert(customers).values(chunk));
  await insertChunked(convRows, (chunk) => db.insert(conversations).values(chunk));
  await insertChunked(msgRows, (chunk) => db.insert(messages).values(chunk));
  await insertChunked(decisionRows, (chunk) => db.insert(aiDecisions).values(chunk));
  await insertChunked(escRows, (chunk) => db.insert(escalations).values(chunk));
  console.log(`Inserted ${custRows.length} candidates, ${convRows.length} conversations, ${msgRows.length} messages, ${decisionRows.length} AI decisions, ${escRows.length} escalations.`);

  // Lead stage change audit entries
  const stageChanges: [number, LeadStage, LeadStage, UserKey][] = [
    [1, "screened", "interview", "lead"], [5, "screened", "shortlisted", "lead"], [10, "screened", "shortlisted", "lead"],
    [16, "interview", "rejected", "hr"], [21, "screened", "shortlisted", "hr"], [23, "interview", "placed", "admin"],
    [25, "screened", "shortlisted", "hr"], [27, "interview", "placed", "admin"], [36, "interview", "placed", "hr"],
    [39, "screened", "rejected", "lead"],
  ];
  for (const [n, from, to, who] of stageChanges) {
    const last = custLastAt.get(n) ?? at(custRows, n - 1).updatedAt as Date;
    audits.push({
      id: did("audit"),
      businessId: B,
      actorId: U[who].id,
      actorType: actorType(who),
      action: "lead_stage_changed",
      conversationId: convIdByCust.get(n) ?? null,
      details: { customerId: custIds[n - 1], name: at(CANDIDATES, n - 1).name, from, to, demo: true },
      createdAt: plus(last, -between(10, 120) * MIN),
    });
  }

  // ── 4. Business settings (merge; fixes a double-encoded JSON string if present) ──
  const [biz] = await db.select({ settings: businesses.settings }).from(businesses).where(eq(businesses.id, B));
  let current: Record<string, unknown> = {};
  const raw = biz?.settings as unknown;
  if (typeof raw === "string") {
    try { current = JSON.parse(raw) as Record<string, unknown>; } catch { current = {}; }
  } else if (raw && typeof raw === "object") {
    current = raw as Record<string, unknown>;
  }
  const nextSettings = {
    shiftStartTime: "09:30",
    shiftEndTime: "18:30",
    lateThresholdMinutes: 15,
    halfDayThresholdHours: 4,
    ...current,
    automation_paused: false,
    business_hours: { enabled: true, open: "09:30", close: "18:30", days: ["mon", "tue", "wed", "thu", "fri", "sat"] },
    away_message: { enabled: true, text: "Hi! 👋 Our recruiters are offline right now (Mon–Sat, 9:30 AM – 6:30 PM). Share your role, experience and CV and we'll get back to you first thing!" },
    window_alerts: { enabled: true, thresholdMinutes: 120, target: "push" },
    igComments: { enabled: true, aiClassification: true },
  };
  await db.update(businesses).set({ settings: nextSettings }).where(eq(businesses.id, B));

  // ── 5. Attendance + login history ───────────────────────────────────────────
  const attRows: AttendanceInsert[] = [];
  const loginRows: LoginInsert[] = [];
  const UAS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  ];
  const userKeys: UserKey[] = ["admin", "hr", "lead", "emp"];
  const hoursBetween = (a: Date, b: Date, breakMin: number) => Math.max(0, (b.getTime() - a.getTime()) / HOUR - breakMin / 60);
  /** A time today at `desired` minutes of day, squeezed before "now" if the day is still young. */
  const todayClamp = (desired: number, fraction: number) =>
    desired < ELAPSED_TODAY_MIN - 10 ? istAt(TODAY, desired) : istAt(TODAY, Math.max(1, Math.floor(ELAPSED_TODAY_MIN * fraction)));

  // Past working days (Mon-Sat), newest first: emp gets a fixed demo-friendly mix (2 late, 1 leave, rest present).
  const pastWorkDays = Array.from({ length: 29 }, (_, i) => i + 1).filter((dd) => istDow(istDate(ago(dd * DAY))) !== 0);
  for (let d = 29; d >= 0; d--) {
    const dateStr = istDate(ago(d * DAY));
    if (d > 0 && istDow(dateStr) === 0) continue; // Sunday off
    for (const [ui, key] of userKeys.entries()) {
      let status: "present" | "late" | "half_day" | "absent";
      let inAt: Date | null = null;
      let outAt: Date | null = null;
      let notes: string | null = null;
      const breakMin = pick([30, 35, 40, 45]);
      if (d === 0) {
        if (key === "emp") {
          continue; // leave today open so the live check-in demo works
        } else if (key === "lead") {
          inAt = todayClamp(8 * 60 + 55, 0.2);
          outAt = todayClamp(Math.min(18 * 60 + 10, ELAPSED_TODAY_MIN - 25), 0.85);
          status = hoursBetween(inAt, outAt, 0) < 4 ? "half_day" : "present";
          notes = status === "half_day" ? "Left early for client visit" : null;
        } else {
          inAt = todayClamp(key === "admin" ? 9 * 60 + 18 : 9 * 60 + 26, key === "admin" ? 0.3 : 0.4);
          status = "present";
        }
      } else {
        const r = rand();
        status = r < 0.8 ? "present" : r < 0.9 ? "late" : r < 0.95 ? "half_day" : "absent";
        // emp: deterministic, demo-friendly history (mostly present, two late, one leave day)
        if (key === "emp") {
          const wi = pastWorkDays.indexOf(d);
          status = wi === 2 || wi === 8 ? "late" : wi === 5 ? "absent" : "present";
        }
        if (status === "absent") notes = pick(["Personal leave", "Sick leave", "Family function"]);
        else {
          const inMin = status === "late" ? intBetween(9 * 60 + 50, 10 * 60 + 35) : intBetween(9 * 60 + 5, 9 * 60 + 40);
          const outMin = status === "half_day" ? inMin + intBetween(195, 225) : intBetween(18 * 60 + 15, 19 * 60 + 5);
          inAt = istAt(dateStr, inMin);
          outAt = istAt(dateStr, outMin);
          if (status === "late") notes = pick(["Traffic on Avinashi Road", "Bus delay", null]);
          if (status === "half_day") notes = pick(["Doctor appointment", "Half-day leave approved"]);
        }
      }
      const effectiveBreak = outAt && status !== "half_day" ? breakMin : 0;
      attRows.push({
        id: `${P}att-${dateStr}-${key}`,
        userId: U[key].id,
        businessId: B,
        workDate: dateStr,
        checkInAt: inAt,
        checkOutAt: outAt,
        totalHours: inAt && outAt ? hoursBetween(inAt, outAt, effectiveBreak).toFixed(2) : null,
        status,
        breakMinutes: effectiveBreak,
        notes,
        createdAt: inAt ?? (istAt(dateStr, 9 * 60) < NOW ? istAt(dateStr, 9 * 60) : ago(MIN)),
        updatedAt: outAt ?? inAt ?? (istAt(dateStr, 9 * 60) < NOW ? istAt(dateStr, 9 * 60) : ago(MIN)),
      });
      if (inAt) {
        loginRows.push({
          id: `${P}login-${dateStr}-${key}`,
          userId: U[key].id,
          businessId: B,
          loginAt: plus(inAt, -intBetween(2, 9) * MIN),
          logoutAt: outAt ? plus(outAt, intBetween(1, 6) * MIN) : null,
          ipAddress: `10.20.0.${11 + ui}`,
          userAgent: at(UAS, (ui + d) % UAS.length),
          createdAt: plus(inAt, -intBetween(2, 9) * MIN),
        });
      }
    }
  }
  for (const row of attRows) {
    await db
      .insert(attendanceRecords)
      .values(row)
      .onConflictDoUpdate({
        target: [attendanceRecords.userId, attendanceRecords.workDate],
        set: {
          checkInAt: row.checkInAt ?? null,
          checkOutAt: row.checkOutAt ?? null,
          totalHours: row.totalHours ?? null,
          status: row.status!,
          breakMinutes: row.breakMinutes ?? 0,
          notes: row.notes ?? null,
          updatedAt: NOW,
        },
      });
  }
  await insertChunked(loginRows, (chunk) => db.insert(employeeLoginHistory).values(chunk));
  console.log(`Upserted ${attRows.length} attendance rows, ${loginRows.length} login sessions.`);

  // ── 6. Daily tasks ──────────────────────────────────────────────────────────
  const TASKS: { title: string; desc: string; lead?: number[] }[] = [
    { title: "Call 10 shortlisted candidates", desc: "Confirm availability for client rounds this week." },
    { title: "Schedule interviews for React openings", desc: "Book Google Meet slots with the client panel for Full Stack shortlist." },
    { title: "Update candidate sheet", desc: "Sync stages, CTC and notice period for all active candidates." },
    { title: "Follow up on pending resumes", desc: "Nudge candidates who enquired but haven't shared a CV yet." },
    { title: "Screen new Inside Sales applicants", desc: "15-minute phone screen: communication, languages, shift fit." },
    { title: "Share 5 profiles with client for Full Stack role", desc: "Send top profiles with fit notes." },
    { title: "Confirm interview slot", desc: "Call candidate and confirm the client interview time.", lead: [1, 17, 20, 26] },
    { title: "Collect joining documents", desc: "Offer letter acceptance, ID proof, relieving letter.", lead: [23, 27, 36] },
    { title: "Follow up on offer acceptance", desc: "Check if the candidate has signed the offer.", lead: [27, 23] },
    { title: "Reference check", desc: "Call previous manager for reference.", lead: [5, 10, 25] },
    { title: "Post walk-in drive on Instagram", desc: "Coimbatore walk-in creative + caption with apply CTA." },
    { title: "Reply to pending IG comments", desc: "Clear the needs-attention queue on hiring posts." },
    { title: "Prepare weekly hiring report", desc: "Pipeline counts, placements and client feedback summary." },
    { title: "Coordinate client feedback for Customer Support round", desc: "Collect results for last week's batch." },
    { title: "Re-engage candidates inactive for 7 days", desc: "Send follow-up message to stalled leads." },
    { title: "Call about salary expectations", desc: "Align expected CTC with client band before next round.", lead: [15, 21] },
    { title: "Send interview reminders for tomorrow", desc: "WhatsApp reminder to all candidates with interviews tomorrow." },
    { title: "Verify experience letters for placed candidates", desc: "Background verification checklist.", lead: [36, 37] },
  ];
  // Seed 25 demo users + 4 teams (Recruitment, Sales, Operations, Support) + boards + 300 (or 10k) Kanban tasks
  const DEMO_NAMES = [
    "Aarav Sharma", "Diya Menon", "Karthik Nair", "Sneha Iyer", "Vikram Patel",
    "Ananya Krishnan", "Rohan Verma", "Meera Sundaram", "Aditya Pillai", "Nithya Raj",
    "Siddharth Rao", "Pooja Deshmukh", "Arjun Varma", "Kavya Reddy", "Nikhil Joshi",
    "Harini Balaji", "Pranav Kulkarni", "Swathi Mohan", "Deepak Nambiar", "Lakshmi Venkat",
    "Varun Chopra", "Ishita Sen", "Gaurav Tiwari", "Revathi Subramanian", "Manish Gupta",
  ];
  const demoPassHash = await argon2.hash("demo1234", { type: argon2.argon2id });
  const demoUsers = DEMO_NAMES.map((fullName, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const role: "team_lead" | "employee" = idx < 3 ? "team_lead" : "employee";
    return {
      id: `${P}user-${num}`,
      businessId: B,
      name: fullName,
      email: `user${num}@knowvya.com`,
      passwordHash: demoPassHash,
      role,
      active: true,
      createdAt: ago(30 * DAY),
    };
  });
  await db.insert(users).values(demoUsers).onConflictDoNothing();

  const TEAM_SPECS = [
    { key: "recruitment", name: "Recruitment", desc: "IT & Non-IT candidate sourcing and screening", color: "#0EA5E9", leadId: lead.id },
    { key: "sales", name: "Sales", desc: "Client acquisition and account management", color: "#10B981", leadId: demoUsers[0]!.id },
    { key: "operations", name: "Operations", desc: "Interview coordination and onboarding", color: "#6366F1", leadId: demoUsers[1]!.id },
    { key: "support", name: "Support", desc: "Candidate helpdesk and post-offer follow-up", color: "#8B5CF6", leadId: demoUsers[2]!.id },
  ];

  const seededTeams: Array<{ id: string; key: string; name: string; leadId: string; boardId: string; colByKey: Record<string, string>; memberIds: string[] }> = [];
  for (let tIdx = 0; tIdx < TEAM_SPECS.length; tIdx++) {
    const spec = TEAM_SPECS[tIdx]!;
    const teamId = `${P}team-${spec.key}`;
    const boardId = `${P}board-${spec.key}`;
    await db.insert(teams).values({
      id: teamId,
      businessId: B,
      name: spec.name,
      description: spec.desc,
      leadUserId: spec.leadId,
      color: spec.color,
      active: true,
    }).onConflictDoNothing();

    await db.insert(taskBoards).values({
      id: boardId,
      businessId: B,
      teamId,
      name: `${spec.name} Board`,
      isDefault: tIdx === 0,
    }).onConflictDoNothing();

    const colByKey: Record<string, string> = {};
    const colRows = DEFAULT_COLUMNS.map((c) => {
      const colId = `${P}col-${spec.key}-${c.key}`;
      colByKey[c.key] = colId;
      return {
        id: colId,
        boardId,
        businessId: B,
        name: c.name,
        key: c.key,
        position: c.position,
        isDone: c.isDone,
        color: c.color,
      };
    });
    await db.insert(taskColumns).values(colRows).onConflictDoNothing();

    const teamEmployees = demoUsers.slice(3).filter((_, idx) => idx % 4 === tIdx).map((u) => u.id);
    const memberIds = Array.from(new Set([
      spec.leadId,
      ...(tIdx === 0 ? [emp.id, hr.id] : []),
      ...teamEmployees,
    ]));

    await db.insert(teamMembers).values(
      memberIds.map((uid) => ({
        id: `${P}tm-${spec.key}-${uid}`,
        teamId,
        userId: uid,
        businessId: B,
      })),
    ).onConflictDoNothing();

    const nonLeads = memberIds.filter((uid) => uid !== spec.leadId);
    if (nonLeads.length > 0) {
      await db.update(users).set({ managerId: spec.leadId }).where(and(eq(users.businessId, B), inArray(users.id, nonLeads), isNull(users.managerId)));
    }

    seededTeams.push({ id: teamId, key: spec.key, name: spec.name, leadId: spec.leadId, boardId, colByKey, memberIds });
  }

  // Migrate any legacy tasks without columnId into Recruitment board
  const recTeam = seededTeams[0]!;
  await db.update(dailyTasks).set({ boardId: recTeam.boardId, columnId: recTeam.colByKey.todo, teamId: recTeam.id })
    .where(and(eq(dailyTasks.businessId, B), isNull(dailyTasks.columnId), eq(dailyTasks.status, "pending")));
  await db.update(dailyTasks).set({ boardId: recTeam.boardId, columnId: recTeam.colByKey.in_progress, teamId: recTeam.id })
    .where(and(eq(dailyTasks.businessId, B), isNull(dailyTasks.columnId), eq(dailyTasks.status, "in_progress")));
  await db.update(dailyTasks).set({ boardId: recTeam.boardId, columnId: recTeam.colByKey.done, teamId: recTeam.id })
    .where(and(eq(dailyTasks.businessId, B), isNull(dailyTasks.columnId), eq(dailyTasks.status, "completed")));
  await db.update(dailyTasks).set({ boardId: recTeam.boardId, columnId: recTeam.colByKey.todo, teamId: recTeam.id, isOverdue: true })
    .where(and(eq(dailyTasks.businessId, B), isNull(dailyTasks.columnId), eq(dailyTasks.status, "overdue")));

  const TOTAL_TASKS = STRESS_MODE ? 10_000 : 300;
  const LABELS_POOL = ["screening", "urgent-client", "fresher-drive", "tech-hiring", "follow-up", "interview", "offer"];
  const COL_KEYS = ["backlog", "todo", "in_progress", "in_review", "done"] as const;
  const lastPosByCol = new Map<string, string | null>();
  const dayOffsets = [-13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2];
  const taskRows: TaskInsert[] = [];
  const checklistRows: Array<typeof taskChecklistItems.$inferInsert> = [];
  const commentRows: Array<typeof taskComments.$inferInsert> = [];

  for (let i = 0; i < TOTAL_TASKS; i++) {
    const tt = at(TASKS, i % TASKS.length);
    const team = seededTeams[i % seededTeams.length]!;
    const colKey = COL_KEYS[i % COL_KEYS.length]!;
    const colId = team.colByKey[colKey]!;
    const prevPos = lastPosByCol.get(colId) ?? null;
    const pos = generateKeyBetween(prevPos, null);
    lastPosByCol.set(colId, pos);

    const offset = at(dayOffsets, i % dayOffsets.length);
    const dateStr = istDate(plus(NOW, offset * DAY));
    // emp@knowvya.com gets a dedicated, hand-picked task set below, so keep emp out of the generic rotation.
    const assignPool = team.memberIds.filter((uid) => uid !== emp.id);
    const assigneeId = i % 12 === 0 ? null : at(assignPool, i % assignPool.length);
    const leadNum = tt.lead ? at(tt.lead, i % tt.lead.length) : null;
    const leadName = leadNum ? at(CANDIDATES, leadNum - 1).name : null;

    const isDone = colKey === "done";
    const isOverdue = !isDone && offset < 0 && i % 4 === 0;
    const status: "pending" | "in_progress" | "completed" | "overdue" = isDone
      ? "completed"
      : isOverdue
        ? "overdue"
        : colKey === "in_progress" || colKey === "in_review"
          ? "in_progress"
          : "pending";

    const dueAt = istAt(dateStr, pick([13 * 60, 16 * 60, 18 * 60]));
    const createdAt = istAt(dateStr, 9 * 60 + intBetween(35, 70)) < NOW ? istAt(dateStr, 9 * 60 + intBetween(35, 70)) : ago(30 * MIN);
    const taskId = did("task");

    taskRows.push({
      id: taskId,
      businessId: B,
      boardId: team.boardId,
      columnId: colId,
      position: pos,
      teamId: team.id,
      title: leadName ? `${tt.title}: ${leadName}` : `${tt.title} #${i + 1}`,
      description: tt.desc,
      assignedToUserId: assigneeId,
      assignedByUserId: team.leadId,
      reporterId: team.leadId,
      leadId: leadNum ? custIds[leadNum - 1]! : null,
      priority: (["medium", "high", "low", "medium", "urgent", "high"] as const)[i % 6]!,
      labels: [at(LABELS_POOL, i % LABELS_POOL.length)],
      taskDate: dateStr,
      dueAt,
      estimateMinutes: [15, 30, 45, 60][i % 4]!,
      status,
      isOverdue,
      completedAt: isDone ? (offset === 0 ? ago(between(5, 40) * MIN) : plus(dueAt, -between(20, 180) * MIN)) : null,
      remarks: isDone ? "Completed and verified" : isOverdue ? "Carried over: candidate not reachable" : null,
      createdAt,
      updatedAt: createdAt,
    });

    if (i < 120) {
      checklistRows.push(
        { id: did("chk"), taskId, businessId: B, text: "Verify candidate availability", done: true, position: 0 },
        { id: did("chk"), taskId, businessId: B, text: "Review CV & expected CTC", done: isDone || i % 2 === 0, position: 1 },
        { id: did("chk"), taskId, businessId: B, text: "Update pipeline stage", done: isDone, position: 2 },
      );
      if (i % 2 === 0) {
        commentRows.push({
          id: did("cmt"),
          taskId,
          businessId: B,
          userId: assigneeId ?? team.leadId,
          body: "Reached out on WhatsApp; awaiting updated resume.",
          createdAt: ago(between(1, 20) * HOUR),
        });
      }
    }
  }
  // Dedicated demo-ready board for emp@knowvya.com (Recruitment team, created by the team lead).
  const EMP_TASKS: { title: string; desc: string; col: (typeof COL_KEYS)[number]; due: number; time: number; priority: "low" | "medium" | "high" | "urgent"; label: string }[] = [
    { title: "Call 10 shortlisted candidates", desc: "Confirm availability for client rounds this week.", col: "in_progress", due: 0, time: 18 * 60, priority: "high", label: "screening" },
    { title: "Screen new Inside Sales applicants", desc: "15-minute phone screen: communication, languages, shift fit.", col: "todo", due: 0, time: 23 * 60, priority: "urgent", label: "fresher-drive" },
    { title: "Send interview reminders for tomorrow", desc: "WhatsApp reminder to all candidates with interviews tomorrow.", col: "todo", due: -1, time: 17 * 60, priority: "high", label: "interview" },
    { title: "Update candidate sheet", desc: "Sync stages, CTC and notice period for all active candidates.", col: "in_review", due: 1, time: 16 * 60, priority: "medium", label: "follow-up" },
    { title: "Follow up on pending resumes", desc: "Nudge candidates who enquired but haven't shared a CV yet.", col: "in_progress", due: 1, time: 13 * 60, priority: "medium", label: "follow-up" },
    { title: "Collect joining documents", desc: "Offer letter acceptance, ID proof, relieving letter.", col: "todo", due: 2, time: 18 * 60, priority: "medium", label: "offer" },
    { title: "Confirm interview slot", desc: "Call candidate and confirm the client interview time.", col: "done", due: -1, time: 16 * 60, priority: "high", label: "interview" },
    { title: "Reference check", desc: "Call previous manager for reference.", col: "done", due: -3, time: 13 * 60, priority: "low", label: "tech-hiring" },
  ];
  for (const [n, et] of EMP_TASKS.entries()) {
    const colId = recTeam.colByKey[et.col]!;
    const pos = generateKeyBetween(lastPosByCol.get(colId) ?? null, null);
    lastPosByCol.set(colId, pos);
    const dateStr = istDate(plus(NOW, et.due * DAY));
    const dueAt = istAt(dateStr, et.time);
    const isDone = et.col === "done";
    const isOverdue = !isDone && dueAt < NOW;
    const status: "pending" | "in_progress" | "completed" | "overdue" = isDone
      ? "completed"
      : isOverdue ? "overdue" : et.col === "in_progress" || et.col === "in_review" ? "in_progress" : "pending";
    const createdAt = ago((2 + n) * DAY);
    taskRows.push({
      id: `${P}task-emp-${String(n + 1).padStart(2, "0")}`,
      businessId: B,
      boardId: recTeam.boardId,
      columnId: colId,
      position: pos,
      teamId: recTeam.id,
      title: et.title,
      description: et.desc,
      assignedToUserId: emp.id,
      assignedByUserId: lead.id,
      reporterId: lead.id,
      leadId: null,
      priority: et.priority,
      labels: [et.label],
      taskDate: dateStr,
      dueAt,
      estimateMinutes: [30, 45, 60, 20][n % 4]!,
      status,
      isOverdue,
      completedAt: isDone ? plus(dueAt, -between(30, 120) * MIN) : null,
      remarks: isDone ? "Completed and verified" : isOverdue ? "Carried over: candidate not reachable" : null,
      createdAt,
      updatedAt: createdAt,
    });
  }
  await insertChunked(taskRows, (chunk) => db.insert(dailyTasks).values(chunk));
  if (checklistRows.length > 0) await insertChunked(checklistRows, (chunk) => db.insert(taskChecklistItems).values(chunk));
  if (commentRows.length > 0) await insertChunked(commentRows, (chunk) => db.insert(taskComments).values(chunk));
  for (const t of taskRows.filter((_, i) => i % 25 === 0)) {
    audits.push({ id: did("audit"), businessId: B, actorId: t.assignedByUserId, actorType: "admin", action: "task_created", targetUserId: t.assignedToUserId, details: { taskId: t.id, title: t.title, demo: true }, createdAt: t.createdAt as Date });
  }
  console.log(`Inserted ${seededTeams.length} teams, ${demoUsers.length} demo users, ${taskRows.length} Kanban tasks.`);

  // ── 7. Instagram comment rules + comments ───────────────────────────────────
  const RULES = [
    { name: "Salary enquiries", keywords: ["salary", "ctc", "package", "lpa", "pay"], categories: ["salary"], pub: "Hi @{customerHandle}! 💼 We've sent the salary details to your DM, please check 📩", dm: "Hi {customerHandle}! Thanks for your interest in \"{postTitle}\". CTC depends on your experience. Share your years of experience, current CTC and city here and our recruiter will share the exact range 😊" },
    { name: "How to apply", keywords: ["apply", "how to apply", "interested", "cv", "resume", "react"], categories: ["how_to_apply"], pub: "Hi @{customerHandle}! 🙌 Check your DM for the next steps to apply.", dm: "Hi {customerHandle}! To apply for \"{postTitle}\", just reply here with your preferred role, years of experience, city and your CV (PDF). Knowvya never charges candidates any fee 😊" },
    { name: "Job enquiry", keywords: ["job", "opening", "vacancy", "hiring", "position"], categories: ["job_enquiry"], pub: "Hi @{customerHandle}! Yes, we're actively hiring 🚀 Sent you the open roles in DM.", dm: "Hi {customerHandle}! Our current openings: Full Stack Developer, Inside Sales Executive, Talent Acquisition Specialist and Customer Support Associate. Which role interests you, and how many years of experience do you have?" },
    { name: "Eligibility", keywords: ["fresher", "eligible", "experience", "qualification", "passout", "mandatory"], categories: ["eligibility"], pub: "Hi @{customerHandle}! Freshers are welcome for many roles 🎓 DM sent with details.", dm: "Hi {customerHandle}! For \"{postTitle}\": freshers are eligible for Inside Sales and Customer Support; tech roles need 1–4 years. Share your qualification, passout year and city and we'll guide you 👍" },
  ];
  const ruleIds = RULES.map((_, i) => `${P}igrule-${i + 1}`);
  await db.insert(igCommentRules).values(
    RULES.map((r, i) => ({
      id: ruleIds[i]!,
      businessId: B,
      name: r.name,
      keywords: r.keywords,
      categories: r.categories,
      mediaIds: [],
      replyMode: "both" as const,
      publicReplyText: r.pub,
      dmText: r.dm,
      isActive: true,
      priority: (i + 1) * 10,
      createdByUserId: U.admin.id,
      updatedByUserId: U.admin.id,
      createdAt: ago((26 - i) * DAY),
      updatedAt: ago((20 - i * 3) * DAY),
    })),
  );
  for (const [i, r] of RULES.entries()) {
    audits.push({ id: did("audit"), businessId: B, actorId: U.admin.id, actorType: "admin", action: "ig_rule_created", details: { ruleId: ruleIds[i], name: r.name, demo: true }, createdAt: ago((26 - i) * DAY) });
  }

  const MEDIA = [
    { id: "demo_media_fullstack", type: "reel", caption: "Now Hiring: Full Stack Developers (React / Node.js) 💼 Coimbatore & Remote! Comment 'APPLY' for details #hiring #knowvya #techjobs", permalink: "https://instagram.com/p/demo_reel_fullstack", thumb: "https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=400" },
    { id: "demo_media_freshers_drive", type: "post", caption: "Mega Fresher Hiring Drive — Inside Sales & Customer Support 🚀 Day shift, Coimbatore & Chennai #freshers #jobs #knowvya", permalink: "https://instagram.com/p/demo_post_freshers_drive", thumb: "https://images.unsplash.com/photo-1517245386807-bb43f82c33c4?w=400" },
    { id: "demo_media_hr_recruiter", type: "reel", caption: "Hiring Talent Acquisition Specialists (1–3 yrs exp) ✨ Hybrid work & great incentives! DM your CV #hrjobs #recruitment", permalink: "https://instagram.com/p/demo_reel_hr_recruiter", thumb: "https://images.unsplash.com/photo-1552664730-d307ca884978?w=400" },
    { id: "demo_media_walkin_cbe", type: "post", caption: "Walk-in drive Coimbatore 📍 Saturday, 10 AM – 4 PM · Inside Sales & Customer Support · Bring your CV! #walkin #coimbatorejobs", permalink: "https://instagram.com/p/demo_post_walkin_cbe", thumb: null },
    { id: "demo_media_react_hiring", type: "carousel", caption: "We're hiring: React Developers ⚛️ 1–4 yrs · ₹4.5–10 LPA · Coimbatore / Bengaluru / Remote. Comment 'REACT' to get the JD in DM", permalink: "https://instagram.com/p/demo_post_react_hiring", thumb: null },
  ];
  type Cat = NonNullable<IgCommentInsert["category"]>;
  type Act = NonNullable<IgCommentInsert["action"]>;
  // [media, username, text, category, action, ruleIdx | null, hoursAgo, handledBy, manualReply?, error/skip]
  const COMMENTS: [number, string, string, Cat, Act, number | null, number, UserKey | null, (string | undefined)?, (string | undefined)?][] = [
    [0, "arun_codes.dev", "Interested! How to apply?", "how_to_apply", "replied_both", 1, 1.2, null],
    [0, "sruthi.builds", "What's the salary for 2 yrs exp?", "salary", "replied_both", 0, 2.5, null],
    [0, "devika_r.demo", "APPLY", "how_to_apply", "dm_sent", 1, 3, null],
    [0, "nithin_js_demo", "Is remote option available for freshers?", "eligibility", "needs_attention", null, 0.8, null],
    [0, "techie.anand", "Great opportunity 🔥", "compliment", "skipped", null, 5, null, undefined, "No rule for compliments"],
    [0, "followers_boost_99", "Get 10k followers cheap DM now!!", "spam", "dismissed", null, 6, "admin"],
    [1, "kavya.s_demo", "I'm a 2025 BCom passout, am I eligible?", "eligibility", "replied_both", 3, 9, null],
    [1, "rahul_k.demo", "Fresher aanu, apply cheyyan entha cheyyendathu?", "how_to_apply", "replied_both", 1, 20, null],
    [1, "priya_dharshini.demo", "Chennai la interview irukka?", "question", "needs_attention", null, 1.5, null],
    [1, "meenakshi_v.demo", "Salary for freshers?", "salary", "replied_both", 0, 26, null],
    [1, "sanjay_ravi.demo", "Any openings in Madurai?", "job_enquiry", "dm_sent", 2, 30, null],
    [1, "jobs_alert_tn", "Follow us for daily job updates 👉", "spam", "skipped", null, 34, null, undefined, "Promotional / spam comment"],
    [2, "deepa_hr.demo", "I have 3 yrs exp in bulk hiring. Is this position still open?", "job_enquiry", "replied_both", 2, 40, null],
    [2, "shruthi_recruits", "Is this role hybrid?", "question", "replied_public", null, 44, "hr", "Hi @shruthi_recruits! Yes, it's Hybrid in Coimbatore (3 days office) 😊"],
    [2, "vivek.talent", "What's the CTC range?", "salary", "replied_both", 0, 50, null],
    [2, "naveen_m.demo", "Applied 3 weeks back, nobody responded. Disappointed.", "complaint", "needs_attention", null, 4, null],
    [3, "gokul_sales.demo", "Can I come without prior registration?", "question", "replied_public", null, 60, "lead", "Yes! Walk-ins are welcome, just bring your CV 📄"],
    [3, "fathima.rinsha.demo", "Freshers allowed ah?", "eligibility", "replied_both", 3, 70, null],
    [3, "harish_cbe.demo", "Location pin please", "question", "replied_public", null, 72, "lead", "Hi @harish_cbe.demo! Venue: Knowvya office, Peelamedu, Coimbatore. Pin shared in DM 📍"],
    [3, "anu_mol.demo", "Interested 🙋‍♀️", "how_to_apply", "dm_sent", 1, 75, null],
    [3, "selva_kumar.demo", "salary details plz", "salary", "failed", 0, 80, null, undefined, "DM failed: user restricts messages from accounts they don't follow"],
    [4, "irfan.react.demo", "REACT", "how_to_apply", "replied_both", 1, 110, null],
    [4, "neha_t.codes", "Is TypeScript mandatory?", "eligibility", "replied_both", 3, 130, null],
    [4, "bala_node.demo", "Hiring for senior positions too?", "job_enquiry", "replied_both", 2, 150, null],
    [4, "random_user_8812", "👍", "other", "dismissed", null, 160, "admin"],
    [4, "abc.testing.demo", "Do you have QA openings?", "job_enquiry", "pending", null, 0.3, null],
  ];
  const igRows: IgCommentInsert[] = COMMENTS.map(([mi, user, text, cat, action, ri, hAgo, handler, manual, note], i) => {
    const media = at(MEDIA, mi);
    const rule = ri === null ? null : at(RULES, ri);
    const postTitle = media.caption.replace(/[\r\n]+/g, " ").trim().slice(0, 40);
    const sub = (s: string) => s.replaceAll("{customerHandle}", user).replaceAll("{postTitle}", postTitle);
    const commentedAt = ago(hAgo * HOUR);
    const publicDone = action === "replied_public" || action === "replied_both";
    const dmDone = action === "dm_sent" || action === "replied_both";
    const n = String(i + 1).padStart(3, "0");
    return {
      id: `${P}igc-${n}`,
      businessId: B,
      metaCommentId: `${P}igc-meta-${n}`,
      parentCommentId: null,
      mediaId: media.id,
      mediaType: media.type,
      mediaPermalink: media.permalink,
      mediaThumbnailUrl: media.thumb,
      mediaCaption: media.caption,
      commenterIgId: `demo-ig-178414${String(100000 + i * 7919).slice(0, 6)}`,
      commenterUsername: user,
      commenterProfilePicUrl: null,
      text,
      commentedAt,
      category: action === "pending" ? null : cat,
      matchedRuleId: rule ? ruleIds[ri!]! : null,
      matchedBy: rule ? "keyword" : action === "pending" ? null : "ai",
      action,
      skipReason: action === "skipped" ? (note ?? "Skipped") : null,
      publicReplyId: publicDone ? `${P}igreply-${n}` : null,
      publicReplyText: publicDone ? (manual ?? (rule ? sub(rule.pub) : null)) : null,
      dmMessageId: dmDone ? `${P}igdm-${n}` : null,
      dmText: dmDone && rule ? sub(rule.dm) : null,
      customerId: null,
      conversationId: null,
      error: action === "failed" ? (note ?? "Failed") : null,
      handledByUserId: handler ? U[handler].id : null,
      processedAt: action === "pending" ? null : plus(commentedAt, handler ? between(40, 180) * MIN : between(10, 40) * 1000),
      createdAt: commentedAt,
      updatedAt: commentedAt,
    };
  });
  await db.insert(igComments).values(igRows);
  console.log(`Inserted ${RULES.length} IG rules, ${igRows.length} IG comments.`);

  // ── 8. Templates (approve 3) + broadcasts ───────────────────────────────────
  const APPROVE: Record<string, string> = {
    "Interview Invitation": "interview_invitation_v1",
    "Interview Reminder": "interview_reminder_v1",
    "Screening Confirmation": "screening_confirmation_v1",
  };
  const templates = await db
    .select({ id: messageTemplates.id, name: messageTemplates.name, variables: messageTemplates.variables })
    .from(messageTemplates)
    .where(and(eq(messageTemplates.businessId, B), inArray(messageTemplates.name, Object.keys(APPROVE))));
  for (const t of templates) {
    await db
      .update(messageTemplates)
      .set({ metaStatus: "approved", metaTemplateName: APPROVE[t.name]! })
      .where(eq(messageTemplates.id, t.id));
  }
  const tpl = (name: string) => templates.find((t) => t.name === name);
  const VAR_VALUES: Record<string, string> = {
    JobTitle: "Full Stack Developer",
    CompanyName: "Knowvya",
    InterviewDate: "Thursday, 18 Dec",
    InterviewTime: "11:00 AM IST",
    InterviewMode: "Google Meet",
    InterviewLocation: "Google Meet",
  };
  const varsFor = (t: { variables: string[] | null } | undefined, job: string) =>
    Object.fromEntries(
      (t?.variables ?? []).filter((v) => v !== "customerName").map((v) => [v, v === "JobTitle" ? job : (VAR_VALUES[v] ?? "Knowvya")]),
    );

  const broadcastRows: BroadcastInsert[] = [];
  const recipientRows: RecipientInsert[] = [];
  // Audiences use the first 40 candidates only, so broadcast/recipient counts stay stable as the candidate list grows.
  const waBySegment = (stage: LeadStage) =>
    custRows.slice(0, 40).filter((c) => c.channelId === wa!.id && c.leadStage === stage && !c.optedOut);
  const BROADCASTS: { name: string; tplName: string; job: string; segment: LeadStage; status: "sent" | "scheduled" | "draft"; daysAgo: number; by: UserKey }[] = [
    { name: "Screening call confirmation – new applicants", tplName: "Screening Confirmation", job: "Inside Sales Executive", segment: "new", status: "sent", daysAgo: 12, by: "hr" },
    { name: "React openings – interview invite", tplName: "Interview Invitation", job: "Full Stack Developer", segment: "shortlisted", status: "sent", daysAgo: 6, by: "hr" },
    { name: "Interview reminder – this week", tplName: "Interview Reminder", job: "Customer Support Associate", segment: "interview", status: "sent", daysAgo: 1, by: "lead" },
    { name: "Fresher batch – screening invite", tplName: "Screening Confirmation", job: "Customer Support Associate", segment: "new", status: "scheduled", daysAgo: -1, by: "hr" },
    { name: "Shortlisted – client round invite (draft)", tplName: "Interview Invitation", job: "Talent Acquisition Specialist", segment: "shortlisted", status: "draft", daysAgo: 0.2, by: "admin" },
  ];
  let failedOnce = 0;
  for (const [bi, b] of BROADCASTS.entries()) {
    const t = tpl(b.tplName);
    if (!t) {
      console.warn(`Template "${b.tplName}" not found, skipping broadcast "${b.name}"`);
      continue;
    }
    const id = `${P}bc-${bi + 1}`;
    const audience = b.status === "sent" ? waBySegment(b.segment) : [];
    const startedAt = b.status === "sent" ? ago(b.daysAgo * DAY - 2 * HOUR) : null;
    const scheduledAt = b.status === "scheduled" ? istAt(istDate(plus(NOW, DAY)), 10 * 60 + 30) : b.status === "sent" ? startedAt : null;
    const createdAt = b.status === "scheduled" ? ago(3 * HOUR) : b.status === "draft" ? ago(b.daysAgo * DAY) : ago(b.daysAgo * DAY);
    broadcastRows.push({
      id,
      businessId: B,
      name: b.name,
      templateId: t.id,
      segment: b.segment,
      filters: {},
      variables: varsFor(t, b.job),
      status: b.status,
      scheduledAt,
      startedAt,
      completedAt: startedAt ? plus(startedAt, (audience.length * 2 + 30) * 1000) : null,
      recipientCount: b.status === "scheduled" ? waBySegment(b.segment).length : audience.length,
      error: null,
      createdByUserId: U[b.by].id,
      createdAt,
      updatedAt: startedAt ?? createdAt,
    });
    for (const [ri, c] of audience.entries()) {
      const sentAt = plus(startedAt!, ri * 2000);
      const roll = (ri + bi) % 7;
      const status = roll === 3 && failedOnce < 2 ? "failed" : roll < 4 ? "read" : roll < 6 ? "delivered" : "sent";
      if (status === "failed") failedOnce++;
      recipientRows.push({
        id: `${id}-r${String(ri + 1).padStart(2, "0")}`,
        businessId: B,
        broadcastId: id,
        customerId: c.id!,
        conversationId: [...convIdByCust.entries()].find(([n]) => custIds[n - 1] === c.id)?.[1] ?? null,
        messageId: null,
        phone: c.handleOrPhone,
        status,
        metaMessageId: status === "failed" ? null : `${P}bwamid-${bi + 1}-${ri + 1}`,
        error: status === "failed" ? "131026: Message undeliverable (number not on WhatsApp)" : null,
        sentAt: status === "failed" ? null : sentAt,
        deliveredAt: status === "read" || status === "delivered" ? plus(sentAt, 6000) : null,
        readAt: status === "read" ? plus(sentAt, between(10, 300) * MIN) : null,
        createdAt: plus(startedAt!, -60_000),
      });
    }
    audits.push({
      id: did("audit"),
      businessId: B,
      actorId: U[b.by].id,
      actorType: actorType(b.by),
      action: b.status === "sent" ? "broadcast_sent" : b.status === "scheduled" ? "broadcast_scheduled" : "broadcast_created",
      details: { broadcastId: id, name: b.name, recipients: audience.length, demo: true },
      createdAt: startedAt ?? createdAt,
    });
  }
  await db.insert(broadcasts).values(broadcastRows);
  if (recipientRows.length) await insertChunked(recipientRows, (chunk) => db.insert(broadcastRecipients).values(chunk));
  console.log(`Approved ${templates.length} templates; inserted ${broadcastRows.length} broadcasts, ${recipientRows.length} recipients.`);

  // ── 9. Misc audit entries (logins, KB, templates, automation, users) ────────
  const misc: [string, UserKey | null, number, Record<string, unknown>, string?][] = [
    ["user_login", "admin", 0.15, { ip: "10.20.0.11" }],
    ["user_login", "hr", 0.12, { ip: "10.20.0.12" }],
    ["user_login", "lead", 0.4, { ip: "10.20.0.13" }],
    ["user_login", "emp", 1.1, { ip: "10.20.0.14" }],
    ["user_login", "hr", 2.05, { ip: "10.20.0.12" }],
    ["user_login", "admin", 6.1, { ip: "10.20.0.11" }],
    ["knowledge_base_updated", "admin", 27, { section: "job_openings", change: "Added Customer Support Associate (10 openings)" }],
    ["knowledge_base_updated", "hr", 9, { section: "faqs", change: "Updated fresher eligibility answer" }],
    ["template_created", "hr", 25, { name: "Interview Invitation" }],
    ["template_created", "hr", 25, { name: "Screening Confirmation" }],
    ["template_created", "lead", 18, { name: "Interview Reminder" }],
    ["user_created", "admin", 28, { role: "employee", email: "emp@knowvya.com" }, "emp"],
    ["user_created", "admin", 28, { role: "team_lead", email: "lead@knowvya.com" }, "lead"],
    ["automation_paused", "admin", 14.3, { reason: "KB update for new openings" }],
    ["automation_resumed", "admin", 14.25, {}],
    ["settings_updated", "admin", 20, { changed: ["businessHours", "awayMessage"] }],
    ["periodic_digest_sent", null, 0.5, { hours: 4 }],
    ["channel_token_refreshed", null, 3, { channel: "instagram" }],
  ];
  for (const [action, who, dAgo, details, target] of misc) {
    audits.push({
      id: did("audit"),
      businessId: B,
      actorId: who ? U[who].id : null,
      actorType: who ? actorType(who) : "system",
      action,
      targetUserId: target ? U[target as UserKey].id : null,
      details: { ...details, demo: true },
      createdAt: ago(dAgo * DAY),
    });
  }
  await insertChunked(audits, (chunk) => db.insert(auditLog).values(chunk));
  console.log(`Inserted ${audits.length} audit log entries.`);

  // ── Summary counts ──────────────────────────────────────────────────────────
  const tables = [
    "channels", "customers", "conversations", "messages", "ai_decisions", "escalations", "audit_log",
    "attendance_records", "employee_login_history", "daily_tasks", "ig_comment_rules", "ig_comments",
    "broadcasts", "broadcast_recipients", "message_templates", "knowledge_base", "users",
    "orders", "products", "payments",
  ];
  console.log("\nRow counts for", B);
  for (const t of tables) {
    const [r] = await client.unsafe<{ c: number }[]>(`select count(*)::int as c from ${t} where business_id = $1`, [B]);
    console.log(`  ${t.padEnd(24)} ${r?.c ?? 0}`);
  }
}

try {
  await main();
  console.log("\nKnowvya demo seed complete.");
} catch (err) {
  console.error("Seed failed:", err);
  process.exitCode = 1;
} finally {
  await client.end();
}
