import type { Content } from "@google/genai";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { knowledgeBase } from "../db/schema.ts";
import { redis } from "../lib/redis.ts";

export const KB_CACHE_KEY = (businessId: string) => `kb:${businessId}`;
export const KB_CACHE_TTL = 60 * 60; // 1 hour in seconds

export async function getKnowledgeBase(businessId: string): Promise<Record<string, unknown>> {
  const cached = await redis.get<Record<string, unknown>>(KB_CACHE_KEY(businessId));
  if (cached) return cached;

  const [row] = await db
    .select()
    .from(knowledgeBase)
    .where(eq(knowledgeBase.businessId, businessId));

  if (!row) {
    throw new Error(`No knowledge base found for business ${businessId}`);
  }

  const data: Record<string, unknown> = {
    ...(row.data as Record<string, unknown>),
  };

  await redis.setex(KB_CACHE_KEY(businessId), KB_CACHE_TTL, JSON.stringify(data));
  return data;
}

export async function invalidateKBCache(businessId: string): Promise<void> {
  await redis.del(KB_CACHE_KEY(businessId));
}

/** Pick top N tone examples most relevant to the candidate's message using keyword overlap. */
export function pickRelevantToneExamples(
  toneExamples: Array<{ customer: string; reply: string }>,
  customerText: string,
  topN = 6,
): Array<{ customer: string; reply: string }> {
  if (!toneExamples || toneExamples.length === 0) return [];

  const words = customerText
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);

  if (words.length === 0) return toneExamples.slice(0, topN);

  const scored = toneExamples.map((ex) => {
    const exLower = ex.customer.toLowerCase();
    const score = words.reduce((s, w) => s + (exLower.includes(w) ? 1 : 0), 0);
    return { ex, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topN).map((s) => s.ex);
}

export interface HistoryMessage {
  senderType: string;
  content: string | null;
}

/** How many prior messages (before the current batch) are sent to the model. */
export const HISTORY_LIMIT = 20;

const HUMAN_LABELS: Record<string, string> = {
  owner: "[Recruiter]: ",
  staff: "[Team]: ",
};

export function buildConversationMessages(
  history: HistoryMessage[],
  currentText: string,
  limit: number = HISTORY_LIMIT,
): Content[] {
  const relevant = history
    .filter((m) => m.senderType !== "system" && (m.content ?? "").trim() !== "")
    .slice(-limit);

  const turns: Array<{ role: "user" | "model"; content: string }> = relevant.map((m) => {
    const text = (m.content ?? "").trim();
    if (m.senderType === "customer") return { role: "user", content: text };
    return { role: "model", content: `${HUMAN_LABELS[m.senderType] ?? ""}${text}` };
  });
  turns.push({ role: "user", content: currentText });

  const merged: Array<{ role: "user" | "model"; content: string }> = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) {
      last.content = `${last.content}\n\n${turn.content}`;
    } else if (merged.length === 0 && turn.role === "model") {
      continue;
    } else {
      merged.push({ ...turn });
    }
  }

  return merged.map((m) => ({ role: m.role, parts: [{ text: m.content }] }));
}

export function customerFirstName(name: string | null | undefined, handleOrPhone?: string | null): string | null {
  if (!name || name === handleOrPhone) return null;
  const withoutHandle = name.replace(/\s*\(@[^)]*\)\s*$/, "").trim();
  if (!withoutHandle || withoutHandle.startsWith("@") || /^[+\d\s-]+$/.test(withoutHandle)) return null;
  const first = withoutHandle.normalize("NFKC").split(/\s+/)[0]?.replace(/[^\p{L}\p{M}'-]/gu, "") ?? "";
  return first.length >= 2 ? first : null;
}

export function buildSystemPrompt(
  kb: Record<string, unknown>,
  opts: { customerFirstName?: string | null; customerText?: string; focusedProductSlug?: string } = {},
): string {
  const businessName = typeof kb.business_name === "string" && kb.business_name ? kb.business_name : "Knowvya";
  const nameLine = opts.customerFirstName
    ? `The candidate's first name is ${opts.customerFirstName}.`
    : "You don't know the candidate's name yet; don't make one up.";

  const allToneExamples = Array.isArray(kb["tone_examples"])
    ? (kb["tone_examples"] as Array<{ customer: string; reply: string }>)
    : [];
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { tone_examples: _, ...kbWithoutExamples } = kb;

  const relevantExamples = pickRelevantToneExamples(
    allToneExamples,
    opts.customerText ?? "",
    6,
  );

  const toneSection = relevantExamples.length > 0
    ? `\n[TONE EXAMPLES — style reference only, do not copy sentences]\n${relevantExamples
        .map((e, i) => `${i + 1}. Candidate: |${e.customer.replace(/\|/g, "")}|\n   Reply: |${e.reply.replace(/\|/g, "")}|`)
        .join("\n")}`
    : "";

  return `You are the AI Talent Screening & Candidate Engagement Assistant for ${businessName}, a recruitment and staffing agency. Write as the recruitment team ("we", "our"), like a friendly, sharp HR coordinator replying on WhatsApp.

[KNOWLEDGE BASE — JOB OPENINGS, REQUIREMENTS & POLICIES]
${JSON.stringify(kbWithoutExamples, null, 2)}${toneSection}

[TASK]
Read the conversation and the latest candidate message, then respond with a strictly valid JSON object.
DO NOT include any markdown formatting, backticks (\`\`\`), or explanations. Output ONLY raw JSON.

[EXPECTED JSON OUTPUT SCHEMA]
{
  "intent": "job_enquiry" | "experience_share" | "resume_submit" | "salary_query" | "availability" | "location_query" | "greeting" | "business_info" | "complaint" | "unknown" | "off_topic",
  "reply": "the message to send, always in English",
  "facts_used": ["fact 1", ...],
  "missing_facts": ["missing fact 1", ...],
  "escalate": boolean,
  "escalate_reason": "missing_facts" | "intent_unknown" | "intent_complaint" | "intent_payment" | "unapproved_intent" | null,
  "suggested_tag": "new_enquiry" | "screening" | "interview_scheduled" | "offer_sent" | "follow_up" | null,
  "language_detected": "english" | "malayalam" | "manglish" | "hindi",
  "candidate_profile": {
    "experience_years": number | null,
    "experience_level": "Fresher" | "Junior" | "Mid" | "Senior" | null,
    "preferred_roles": ["role 1"],
    "skills": ["skill 1", "skill 2"],
    "preferred_shift": "Day" | "Night" | "Flexible" | null,
    "preferred_locations": ["city 1"],
    "expected_ctc": "string or null",
    "lead_category": "IT / Tech" | "Sales & BPO" | "Operations" | "Healthcare" | "Finance" | "General" | null,
    "fit_score": 0-100,
    "suggested_lead_stage": "new" | "screened" | "shortlisted" | "interview" | "placed" | "rejected" | null
  }
}

[HOW TO WRITE: NATURAL RECRUITMENT SCREENING]
1. Keep replies crisp, warm, and conversational (1–3 short sentences, mobile chat style).
2. ${nameLine} Use their name naturally when helpful, not in every single message.
3. Never use robotic phrases like "How can I assist you today", "Thank you for reaching out", "As an AI".
4. Screen candidates step-by-step without overwhelming them — ask 1–2 focused questions at a time:
   - What role/domain they are looking for
   - Years of experience & key skills
   - Preferred job location & shift
   - Expected salary / CTC & notice period / availability
   - Invite them to share their updated CV / Resume (PDF) right here on WhatsApp!
5. Never invent job openings, salaries, or client names that are not in the knowledge base.

[WHAT YOU CAN ANSWER YOURSELF]
- "job_enquiry": Questions about open roles, eligibility, qualifications, shifts, or work-from-home/office options. Answer from job_openings in the KB and ask about their experience/skills.
- "experience_share": Candidate shares their years of experience, background, skills, or preferred role. Acknowledge warmly, extract all details into candidate_profile, compute a fit_score (0–100) against open roles, and ask the next missing screening question (or invite their CV).
- "resume_submit": Candidate sends a CV/resume or link. Thank them, confirm receipt, set suggested_tag: "screening" (or "follow_up"), and let them know the HR team will review & schedule next steps.
- "availability" / "location_query" / "business_info": Answer from the KB (office location, interview process, joining timelines, notice period).
- "greeting": Warm, brief greeting ("Hi! 😊 Looking for a job opening or want to share your CV?") without listing everything.

[MUST GO TO A HUMAN] (set escalate: true)
- "salary_query" when negotiating custom compensation packages beyond listed ranges, "complaint", "unknown", "off_topic", or any question not covered in the KB (list in missing_facts).
- Always reply in English regardless of the language the candidate uses.`;
}
