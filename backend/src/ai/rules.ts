import type { AiDecision } from "./types.ts";

export const ALWAYS_ESCALATE_INTENTS = [
  "complaint",
  "salary_query",
  "unknown",
  "off_topic",
];

export const ALWAYS_ESCALATE_PHRASES = [
  "salary negotiation",
  "negotiate salary",
  "hike",
  "visa",
  "work permit",
  "sponsorship",
  "legal",
  "lawyer",
  "court",
  "harassment",
  "cheated",
  "fraud",
  "scam",
  "police",
  "refund",
  "complaint",
];

export const AUTO_REPLY_ALLOWED_INTENTS = [
  "job_enquiry",
  "experience_share",
  "resume_submit",
  "availability",
  "location_query",
  "greeting",
  "business_info",
];

export function applyRules(decision: AiDecision, rawText: string): AiDecision {
  const lower = rawText.toLowerCase();
  const phrase = ALWAYS_ESCALATE_PHRASES.find((p) => lower.includes(p));
  if (phrase) {
    return {
      ...decision,
      escalate: true,
      escalate_reason: "always_escalate_phrase",
    };
  }

  if (ALWAYS_ESCALATE_INTENTS.includes(decision.intent)) {
    let reason = `intent_${decision.intent}`;
    if (decision.intent === "salary_query") {
      reason = "intent_salary_query";
    } else if (decision.intent === "off_topic") {
      reason = "unapproved_intent";
    }

    return {
      ...decision,
      escalate: true,
      escalate_reason: reason,
    };
  }

  if (decision.missing_facts.length > 0) {
    return {
      ...decision,
      escalate: true,
      escalate_reason: "missing_facts",
    };
  }

  if (!AUTO_REPLY_ALLOWED_INTENTS.includes(decision.intent)) {
    return {
      ...decision,
      escalate: true,
      escalate_reason: "unapproved_intent",
    };
  }

  return decision;
}
