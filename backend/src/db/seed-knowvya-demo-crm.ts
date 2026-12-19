/**
 * Idempotent CRM & Interview demo seed for Knowvya (business_id = "knowvya-business-01").
 *
 *   npm run db:seed:knowvya-crm
 *
 * Every row owned by this script uses an id starting with "demo-kv-crm-".
 * Never touches seed-knowvya-demo.ts data, real users, or business settings.
 */
import { readFileSync } from "node:fs";
import { config as loadEnv } from "dotenv";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, like } from "drizzle-orm";
import * as schema from "./schema.ts";
import {
  auditLog,
  businesses,
  channels,
  conversations,
  customers,
  interviews,
  messages,
  users,
} from "./schema.ts";

loadEnv({ quiet: true });

const BUSINESS_ID = "knowvya-business-01";
const PREFIX = "demo-kv-crm-";
const LIKE_PREFIX = `${PREFIX}%`;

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

const now = Date.now();
const hour = 60 * 60 * 1000;
const day = 24 * hour;
const atHoursFromNow = (h: number) => new Date(now + h * hour);
const agoHours = (h: number) => new Date(now - h * hour);

async function run() {
  const [biz] = await db
    .select({ id: businesses.id })
    .from(businesses)
    .where(eq(businesses.id, BUSINESS_ID));

  if (!biz) {
    console.error(`Business "${BUSINESS_ID}" not found. Aborting.`);
    process.exit(1);
  }

  const bizChannels = await db
    .select({ id: channels.id, type: channels.type })
    .from(channels)
    .where(eq(channels.businessId, BUSINESS_ID));

  const waChannelId = bizChannels.find((c) => c.type === "whatsapp")?.id;
  const igChannelId = bizChannels.find((c) => c.type === "instagram")?.id ?? waChannelId;

  if (!waChannelId) {
    console.error("No WhatsApp channel found for knowvya-business-01. Aborting.");
    process.exit(1);
  }

  const demoUsers = await db
    .select({ id: users.id, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.businessId, BUSINESS_ID));

  const byEmail = new Map(demoUsers.map((u) => [u.email, u.id]));
  const adminId = byEmail.get("admin@knowvya.com") ?? demoUsers.find((u) => u.role === "super_admin")?.id ?? null;
  const hrId = byEmail.get("hr@knowvya.com") ?? demoUsers.find((u) => u.role === "hr_manager")?.id ?? adminId;
  const leadId = byEmail.get("lead@knowvya.com") ?? demoUsers.find((u) => u.role === "team_lead")?.id ?? hrId;
  const empId = byEmail.get("emp@knowvya.com") ?? demoUsers.find((u) => u.role === "employee")?.id ?? leadId;

  // Clean previous CRM demo rows in dependency order
  await db.delete(auditLog).where(and(eq(auditLog.businessId, BUSINESS_ID), like(auditLog.id, LIKE_PREFIX)));
  await db.delete(interviews).where(and(eq(interviews.businessId, BUSINESS_ID), like(interviews.id, LIKE_PREFIX)));
  await db.delete(messages).where(and(eq(messages.businessId, BUSINESS_ID), like(messages.id, LIKE_PREFIX)));
  await db.delete(conversations).where(and(eq(conversations.businessId, BUSINESS_ID), like(conversations.id, LIKE_PREFIX)));
  await db.delete(customers).where(and(eq(customers.businessId, BUSINESS_ID), like(customers.id, LIKE_PREFIX)));

  const candidateSpecs = [
    {
      id: `${PREFIX}cust-01`,
      convId: `${PREFIX}conv-01`,
      channelId: waChannelId,
      name: "Kavya Narayanan",
      handleOrPhone: "919840112201",
      city: "Coimbatore",
      leadStage: "interview" as const,
      roleApplied: "Full Stack Developer",
      source: "LinkedIn",
      experienceYears: 4,
      experienceLevel: "Mid",
      skills: ["React", "TypeScript", "Node.js", "PostgreSQL"],
      leadCategory: "IT / Tech",
      fitScore: 91,
      assignedToUserId: leadId,
      notes: "Strong React + Node portfolio. Available within 15 days.",
      lastMsgAgoH: 2,
      lastMessage: "Yes, tomorrow 11:00 AM IST works great for the technical round!",
    },
    {
      id: `${PREFIX}cust-02`,
      convId: `${PREFIX}conv-02`,
      channelId: igChannelId!,
      name: "Rohan Krishnan",
      handleOrPhone: "@rohan.krish.dev",
      city: "Bengaluru",
      leadStage: "shortlisted" as const,
      roleApplied: "Backend Engineer",
      source: "Instagram DM",
      experienceYears: 3,
      experienceLevel: "Mid",
      skills: ["Python", "FastAPI", "PostgreSQL", "Docker"],
      leadCategory: "IT / Tech",
      fitScore: 86,
      assignedToUserId: hrId,
      notes: "Interested in hybrid Bengaluru role. Expected CTC 14 LPA.",
      lastMsgAgoH: 5,
      lastMessage: "Shared my GitHub and updated CV. Looking forward to next steps!",
    },
    {
      id: `${PREFIX}cust-03`,
      convId: `${PREFIX}conv-03`,
      channelId: waChannelId,
      name: "Divya Bharathi",
      handleOrPhone: "919840112203",
      city: "Chennai",
      leadStage: "interview" as const,
      roleApplied: "Talent Acquisition Specialist",
      source: "Referral",
      experienceYears: 2,
      experienceLevel: "Junior",
      skills: ["Sourcing", "LinkedIn Recruiter", "ATS", "Screening"],
      leadCategory: "Operations",
      fitScore: 88,
      assignedToUserId: empId,
      notes: "Referred by Priya. Great communication skills.",
      lastMsgAgoH: 8,
      lastMessage: "I will join the Google Meet 5 minutes early. Thank you!",
    },
    {
      id: `${PREFIX}cust-04`,
      convId: `${PREFIX}conv-04`,
      channelId: waChannelId,
      name: "Aravind Swamy",
      handleOrPhone: "919840112204",
      city: "Kochi",
      leadStage: "screened" as const,
      roleApplied: "Inside Sales Executive",
      source: "Naukri",
      experienceYears: 1,
      experienceLevel: "Junior",
      skills: ["B2B Sales", "CRM", "Cold Calling", "HubSpot"],
      leadCategory: "Sales & BPO",
      fitScore: 78,
      assignedToUserId: leadId,
      notes: "Immediate joiner. Open to day shift.",
      lastMsgAgoH: 14,
      lastMessage: "I have 1.5 years of SaaS inside sales experience in Kochi.",
    },
    {
      id: `${PREFIX}cust-05`,
      convId: `${PREFIX}conv-05`,
      channelId: waChannelId,
      name: "Neha Kulkarni",
      handleOrPhone: "919840112205",
      city: "Pune",
      leadStage: "new" as const,
      roleApplied: "Data Analyst",
      source: "LinkedIn",
      experienceYears: 2,
      experienceLevel: "Junior",
      skills: ["SQL", "Power BI", "Python", "Excel"],
      leadCategory: "IT / Tech",
      fitScore: 82,
      assignedToUserId: null,
      notes: "Applied via LinkedIn campaign. Needs initial screening call.",
      lastMsgAgoH: 1,
      lastMessage: "Hi! Is the Data Analyst position still open for Pune/Remote?",
    },
    {
      id: `${PREFIX}cust-06`,
      convId: `${PREFIX}conv-06`,
      channelId: waChannelId,
      name: "Vikramaditya Rao",
      handleOrPhone: "919840112206",
      city: "Hyderabad",
      leadStage: "placed" as const,
      roleApplied: "DevOps Engineer",
      source: "Referral",
      experienceYears: 5,
      experienceLevel: "Senior",
      skills: ["AWS", "Kubernetes", "Terraform", "CI/CD"],
      leadCategory: "IT / Tech",
      fitScore: 95,
      assignedToUserId: hrId,
      notes: "Offer accepted! Joining next Monday.",
      lastMsgAgoH: 36,
      lastMessage: "Signed and returned the offer letter. Excited to join Knowvya!",
    },
    {
      id: `${PREFIX}cust-07`,
      convId: `${PREFIX}conv-07`,
      channelId: igChannelId!,
      name: "Shruti Deshpande",
      handleOrPhone: "@shruti.designs",
      city: "Mumbai",
      leadStage: "rejected" as const,
      roleApplied: "Product Designer",
      source: "Instagram DM",
      experienceYears: 0,
      experienceLevel: "Fresher",
      skills: ["Figma", "Canva"],
      leadCategory: "General",
      fitScore: 45,
      assignedToUserId: empId,
      notes: "Role requires 3+ years SaaS UX experience.",
      lastMsgAgoH: 72,
      lastMessage: "Thanks for considering my application, keep me posted for junior openings.",
    },
    {
      id: `${PREFIX}cust-08`,
      convId: `${PREFIX}conv-08`,
      channelId: waChannelId,
      name: "Karthikeyan M",
      handleOrPhone: "919840112208",
      city: "Coimbatore",
      leadStage: "interview" as const,
      roleApplied: "Customer Success Associate",
      source: "Walk-in",
      experienceYears: 2,
      experienceLevel: "Junior",
      skills: ["Customer Support", "Zendesk", "Onboarding", "English"],
      leadCategory: "Operations",
      fitScore: 84,
      assignedToUserId: leadId,
      notes: "Onsite interview scheduled at Coimbatore office.",
      lastMsgAgoH: 3,
      lastMessage: "Sure, I will reach the Coimbatore office at 3 PM.",
    },
  ];

  await db.insert(customers).values(
    candidateSpecs.map((c) => ({
      id: c.id,
      businessId: BUSINESS_ID,
      channelId: c.channelId,
      name: c.name,
      handleOrPhone: c.handleOrPhone,
      language: "english",
      city: c.city,
      notes: c.notes,
      leadStage: c.leadStage,
      roleApplied: c.roleApplied,
      source: c.source,
      experienceYears: c.experienceYears,
      experienceLevel: c.experienceLevel,
      jobPreferences: {
        roles: [c.roleApplied],
        locations: [c.city],
        shift: "Day",
      },
      skills: c.skills,
      leadCategory: c.leadCategory,
      fitScore: c.fitScore,
      assignedToUserId: c.assignedToUserId,
      isPriority: c.fitScore >= 88,
      isFavourite: c.leadStage === "shortlisted" || c.leadStage === "interview",
    })),
  );

  await db.insert(conversations).values(
    candidateSpecs.map((c) => ({
      id: c.convId,
      businessId: BUSINESS_ID,
      customerId: c.id,
      channelId: c.channelId,
      state: c.leadStage === "interview" ? ("owner_handling" as const) : ("ai_active" as const),
      tag:
        c.leadStage === "interview"
          ? ("interview_scheduled" as const)
          : c.leadStage === "placed"
            ? ("offer_sent" as const)
            : ("screening" as const),
      lastCustomerMessageAt: agoHours(c.lastMsgAgoH),
      windowClosesAt: new Date(agoHours(c.lastMsgAgoH).getTime() + day),
      lastMessageAt: agoHours(c.lastMsgAgoH),
    })),
  );

  await db.insert(messages).values(
    candidateSpecs.map((c, idx) => ({
      id: `${PREFIX}msg-${String(idx + 1).padStart(2, "0")}`,
      conversationId: c.convId,
      businessId: BUSINESS_ID,
      direction: "inbound" as const,
      senderType: "customer" as const,
      content: c.lastMessage,
      mediaUrls: [],
      deliveryStatus: "read" as const,
      createdAt: agoHours(c.lastMsgAgoH),
    })),
  );

  await db.insert(interviews).values([
    {
      id: `${PREFIX}iv-01`,
      businessId: BUSINESS_ID,
      customerId: `${PREFIX}cust-01`,
      conversationId: `${PREFIX}conv-01`,
      scheduledAt: atHoursFromNow(4),
      durationMinutes: 45,
      mode: "online",
      locationOrLink: "https://meet.google.com/kv-tech-round-01",
      interviewerUserId: leadId,
      roleApplied: "Full Stack Developer",
      status: "scheduled",
      notes: "Technical live coding & architecture round",
      confirmationSentAt: agoHours(1),
      createdByUserId: hrId,
    },
    {
      id: `${PREFIX}iv-02`,
      businessId: BUSINESS_ID,
      customerId: `${PREFIX}cust-03`,
      conversationId: `${PREFIX}conv-03`,
      scheduledAt: atHoursFromNow(22),
      durationMinutes: 30,
      mode: "online",
      locationOrLink: "https://meet.google.com/kv-hr-panel-03",
      interviewerUserId: hrId,
      roleApplied: "Talent Acquisition Specialist",
      status: "scheduled",
      notes: "HR sourcing assessment",
      createdByUserId: hrId,
    },
    {
      id: `${PREFIX}iv-03`,
      businessId: BUSINESS_ID,
      customerId: `${PREFIX}cust-08`,
      conversationId: `${PREFIX}conv-08`,
      scheduledAt: atHoursFromNow(27),
      durationMinutes: 45,
      mode: "onsite",
      locationOrLink: "Knowvya Office, 3rd Floor, Race Course Rd, Coimbatore",
      interviewerUserId: leadId,
      roleApplied: "Customer Success Associate",
      status: "rescheduled",
      notes: "Moved to afternoon slot per candidate request",
      createdByUserId: leadId,
    },
    {
      id: `${PREFIX}iv-04`,
      businessId: BUSINESS_ID,
      customerId: `${PREFIX}cust-02`,
      conversationId: `${PREFIX}conv-02`,
      scheduledAt: atHoursFromNow(50),
      durationMinutes: 45,
      mode: "online",
      locationOrLink: "https://meet.google.com/kv-backend-02",
      interviewerUserId: adminId,
      roleApplied: "Backend Engineer",
      status: "scheduled",
      notes: "System design & Python API review",
      createdByUserId: hrId,
    },
    {
      id: `${PREFIX}iv-05`,
      businessId: BUSINESS_ID,
      customerId: `${PREFIX}cust-06`,
      conversationId: `${PREFIX}conv-06`,
      scheduledAt: agoHours(72),
      durationMinutes: 60,
      mode: "online",
      locationOrLink: "https://meet.google.com/kv-devops-final",
      interviewerUserId: adminId,
      roleApplied: "DevOps Engineer",
      status: "completed",
      notes: "Cleared final round with 95/100 score",
      confirmationSentAt: agoHours(96),
      createdByUserId: hrId,
    },
  ]);

  await db.insert(auditLog).values([
    {
      id: `${PREFIX}audit-01`,
      businessId: BUSINESS_ID,
      actorId: hrId,
      actorType: "hr_manager",
      action: "recruiter_assigned",
      details: { customerId: `${PREFIX}cust-01`, assignedToUserId: leadId },
      createdAt: agoHours(6),
    },
    {
      id: `${PREFIX}audit-02`,
      businessId: BUSINESS_ID,
      actorId: hrId,
      actorType: "hr_manager",
      action: "interview_scheduled",
      conversationId: `${PREFIX}conv-01`,
      details: { customerId: `${PREFIX}cust-01`, interviewId: `${PREFIX}iv-01`, mode: "online" },
      createdAt: agoHours(5),
    },
    {
      id: `${PREFIX}audit-03`,
      businessId: BUSINESS_ID,
      actorId: hrId,
      actorType: "hr_manager",
      action: "lead_stage_changed",
      details: { customerId: `${PREFIX}cust-06`, fromStage: "interview", toStage: "placed" },
      createdAt: agoHours(30),
    },
  ]);

  console.log(`Seeded ${candidateSpecs.length} CRM candidates and 5 interviews for ${BUSINESS_ID}.`);
}

run()
  .catch((err) => {
    console.error("CRM seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await client.end();
  });
