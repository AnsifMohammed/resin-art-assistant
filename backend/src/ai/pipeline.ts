import { GoogleGenAI, ThinkingLevel, type ThinkingConfig } from "@google/genai";
import { config } from "../config.ts";
import { logger } from "../lib/logger.ts";
import {
  buildConversationMessages,
  buildSystemPrompt,
  customerFirstName,
  getKnowledgeBase,
  type HistoryMessage,
} from "./prompt.ts";
import { applyRules } from "./rules.ts";
import { aiDecisionSchema, type AiDecision } from "./types.ts";
import { z } from "zod";

const isDev = () => config.NODE_ENV === "development";

export const GEMINI_TIMEOUT_MS = 20_000;
export const GEMINI_MAX_RETRIES = 2;
export const GEMINI_MAX_OUTPUT_TOKENS = 1200;
export const GEMINI_TEMPERATURE = 0.5;

export const isPlaceholderKey = (key: string | undefined) =>
  !key ||
  !((key.startsWith("AIza") && key.length >= 39) || (key.startsWith("AQ.") && key.length >= 40));

export const aiDecisionJsonSchema: Record<string, unknown> = (() => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(aiDecisionSchema) as Record<string, unknown>;
  return schema;
})();

export function thinkingConfigFor(model: string): ThinkingConfig {
  return /^gemini-[12](\.|-)/.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: ThinkingLevel.MINIMAL };
}

export const useMockDecisions = config.DEMO_MODE && isPlaceholderKey(config.GEMINI_API_KEY);

export const ai = useMockDecisions
  ? null
  : new GoogleGenAI({
      apiKey: config.GEMINI_API_KEY,
      httpOptions: {
        timeout: GEMINI_TIMEOUT_MS,
        retryOptions: { attempts: GEMINI_MAX_RETRIES + 1, initialDelay: 1, maxDelay: 8 },
      },
    });

export function parseErrorDecision(): AiDecision {
  return {
    intent: "unknown",
    reply: "(no reply: AI response unavailable)",
    facts_used: [],
    missing_facts: [],
    escalate: true,
    escalate_reason: "parse_error",
    suggested_tag: null,
    language_detected: "english",
    candidate_profile: {},
  };
}

function mockDemoDecision(text: string): AiDecision {
  const lower = text.toLowerCase();

  if (lower.includes("resume") || lower.includes("cv") || lower.includes(".pdf")) {
    return {
      intent: "resume_submit",
      reply: "Thanks for sharing your CV! Our recruitment team is reviewing your profile and will get back to you shortly regarding interview slots.",
      facts_used: ["policies.screening"],
      missing_facts: [],
      escalate: false,
      escalate_reason: null,
      suggested_tag: "screening",
      language_detected: "english",
      candidate_profile: {
        suggested_lead_stage: "screened",
        fit_score: 75,
      },
    };
  }

  if (lower.includes("experience") || lower.includes("years") || lower.includes("fresher") || lower.includes("worked")) {
    const yrsMatch = lower.match(/(\d+)\s*(?:\+?\s*)?(?:year|yr)/);
    const yrs = yrsMatch ? Number(yrsMatch[1]) : 0;
    const level = yrs === 0 ? "Fresher" : yrs <= 2 ? "Junior" : yrs <= 5 ? "Mid" : "Senior";
    return {
      intent: "experience_share",
      reply: `Got it, thanks for sharing your background! Which role and preferred location are you looking for, and could you share your updated CV (PDF)?`,
      facts_used: ["job_openings"],
      missing_facts: [],
      escalate: false,
      escalate_reason: null,
      suggested_tag: "screening",
      language_detected: "english",
      candidate_profile: {
        experience_years: yrs,
        experience_level: level,
        fit_score: Math.min(95, 55 + yrs * 8),
        suggested_lead_stage: "screened",
      },
    };
  }

  if (lower.includes("job") || lower.includes("opening") || lower.includes("vacancy") || lower.includes("hiring") || lower.includes("role")) {
    return {
      intent: "job_enquiry",
      reply: "We're actively hiring across multiple roles! Could you share your years of experience, key skills, and preferred city so I can match you with the best openings?",
      facts_used: ["job_openings"],
      missing_facts: [],
      escalate: false,
      escalate_reason: null,
      suggested_tag: "new_enquiry",
      language_detected: "english",
      candidate_profile: {
        suggested_lead_stage: "new",
      },
    };
  }

  if (lower.includes("hi") || lower.includes("hello") || lower.includes("hey") || lower.includes("ok") || lower.includes("thanks")) {
    return {
      intent: "greeting",
      reply: "Hi! 😊 Welcome to Knowvya. Which job role are you looking for, or would you like to share your CV?",
      facts_used: [],
      missing_facts: [],
      escalate: false,
      escalate_reason: null,
      suggested_tag: "new_enquiry",
      language_detected: "english",
      candidate_profile: {},
    };
  }

  if (lower.includes("salary") || lower.includes("ctc") || lower.includes("package")) {
    return {
      intent: "salary_query",
      reply: "Let me connect you with our HR coordinator to discuss compensation details for this role.",
      facts_used: [],
      missing_facts: ["Exact salary negotiation range"],
      escalate: true,
      escalate_reason: "intent_salary_query",
      suggested_tag: "follow_up",
      language_detected: "english",
      candidate_profile: {},
    };
  }

  return {
    intent: "unknown",
    reply: "Thanks for reaching out! Let me connect you with a recruiter from our team to help you with this.",
    facts_used: [],
    missing_facts: ["Intent not recognized in knowledge base"],
    escalate: true,
    escalate_reason: "intent_unknown",
    suggested_tag: "follow_up",
    language_detected: "english",
    candidate_profile: {},
  };
}

function extractJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

export async function processAiDecision(params: {
  businessId: string;
  incomingText: string;
  history?: HistoryMessage[];
  customerName?: string | null;
  customerHandle?: string | null;
  focusedProductSlug?: string;
}): Promise<AiDecision> {
  if (!ai) {
    logger.info(
      { businessId: params.businessId, incomingTextLength: params.incomingText.length },
      "Using demo mock decision (DEMO_MODE with placeholder Gemini API key)",
    );
    return applyRules(mockDemoDecision(params.incomingText), params.incomingText);
  }

  let rawDecision: AiDecision;
  try {
    const kb = await getKnowledgeBase(params.businessId);
    const response = await ai.models.generateContent({
      model: config.GEMINI_MODEL,
      contents: buildConversationMessages(params.history ?? [], params.incomingText),
      config: {
        systemInstruction: buildSystemPrompt(kb, {
          customerFirstName: customerFirstName(params.customerName, params.customerHandle),
          customerText: params.incomingText,
          ...(params.focusedProductSlug ? { focusedProductSlug: params.focusedProductSlug } : {}),
        }),
        responseMimeType: "application/json",
        responseJsonSchema: aiDecisionJsonSchema,
        temperature: GEMINI_TEMPERATURE,
        maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
        thinkingConfig: thinkingConfigFor(config.GEMINI_MODEL),
      },
    });

    const text = response.text;
    if (!text) {
      logger.warn({ stopReason: "empty_text" }, "LLM response had no text block, escalating (parse_error)");
      return parseErrorDecision();
    }

    if (isDev()) {
      logger.debug({ incomingText: params.incomingText, llmText: text }, "LLM raw response");
    }

    let json: unknown;
    try {
      json = extractJson(text);
    } catch {
      logger.warn({ llmTextLength: text.length }, "LLM response was not valid JSON, escalating (parse_error)");
      return parseErrorDecision();
    }

    const validated = aiDecisionSchema.safeParse(json);
    if (!validated.success) {
      logger.warn(
        { issues: validated.error.issues.map((i) => ({ path: i.path.join("."), code: i.code })) },
        "LLM response failed schema validation, escalating (parse_error)",
      );
      return parseErrorDecision();
    }
    rawDecision = {
      ...validated.data,
      reply: validated.data.reply.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim(),
    };
  } catch (err) {
    logger.error({ err }, "Gemini API call or JSON parse failed, escalating (parse_error)");
    return parseErrorDecision();
  }

  return applyRules(rawDecision, params.incomingText);
}
