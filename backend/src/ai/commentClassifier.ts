import { z } from "zod";
import { config } from "../config.ts";
import { logger } from "../lib/logger.ts";
import { ai, useMockDecisions, thinkingConfigFor } from "./pipeline.ts";
import { ALWAYS_ESCALATE_PHRASES } from "./rules.ts";

export const commentCategories = [
  "job_enquiry",
  "how_to_apply",
  "salary",
  "eligibility",
  "compliment",
  "question",
  "complaint",
  "spam",
  "other",
] as const;

export type IgCommentCategory = (typeof commentCategories)[number];

export const commentClassificationSchema = z.object({
  category: z.enum(commentCategories),
  confidence: z.number().min(0).max(1),
});

export type CommentClassification = z.infer<typeof commentClassificationSchema>;

const { $schema: _s, ...commentClassificationJsonSchema } = z.toJSONSchema(commentClassificationSchema) as Record<string, unknown>;
export { commentClassificationJsonSchema };

const LOWER_ESCALATE_PHRASES = ALWAYS_ESCALATE_PHRASES.map((p) => p.toLowerCase());

type CategoryRule = [IgCommentCategory, string[], number];
const CATEGORY_KEYWORDS: CategoryRule[] = [
  ["complaint", ["waste", "bad quality", "cheat", "scam", "fraud", "fake", "terrible", "poor", "horrible", "harassment", "complaint"], 0.95],
  ["job_enquiry", ["vacancy", "opening", "hiring", "any jobs", "job available", "jobs", "vela", "joli", "வேலை", "ജോലി"], 0.95],
  ["how_to_apply", ["apply", "send resume", "cv", "resume", "register", "how to apply", "application"], 0.95],
  ["salary", ["salary", "package", "ctc", "stipend", "pay", "sambalam", "சம்பளம்", "ശമ്പളം"], 0.95],
  ["eligibility", ["eligible", "eligibility", "qualification", "fresher", "experience", "degree", "graduate"], 0.9],
  ["compliment", ["beautiful", "love", "wow", "😍", "❤️", "superb", "nice", "awesome", "polichu", "super", "🔥", "✨", "great", "helpful"], 0.95],
  ["spam", ["dm to promote", "promote it on", "follow for follow", "crypto", "forex", "collab on", "check bio"], 0.95],
  ["question", ["where", "when", "location", "shift", "timing", "work from home", "wfh", "remote", "?"], 0.85],
];

export function mockClassifyComment(text: string): CommentClassification {
  const lower = text.toLowerCase().trim();

  if (LOWER_ESCALATE_PHRASES.some((p) => lower.includes(p))) {
    return { category: "complaint", confidence: 0.99 };
  }

  for (const [category, keywords, confidence] of CATEGORY_KEYWORDS) {
    if (keywords.some((w) => lower.includes(w))) {
      return { category, confidence };
    }
  }

  return { category: "other", confidence: 0.5 };
}

/**
 * Classify an Instagram comment into one of the recruitment categories.
 * On any error or timeout, safely falls back to category "other".
 */
export async function classifyComment(text: string): Promise<CommentClassification> {
  if (useMockDecisions || !ai) {
    return mockClassifyComment(text);
  }

  try {
    const prompt = `Classify this Instagram comment on a recruitment agency's job-opening post: "${text}"`;
    const response = await ai.models.generateContent({
      model: config.GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "Classify an Instagram comment on a recruitment agency's job-opening post into one category: job_enquiry, how_to_apply, salary, eligibility, compliment, question, complaint, spam, other. Handle English, Tamil, Malayalam, Manglish, and emoji-only comments.",
        responseMimeType: "application/json",
        responseSchema: commentClassificationJsonSchema,
        maxOutputTokens: 200,
        temperature: 0.1,
        thinkingConfig: thinkingConfigFor(config.GEMINI_MODEL),
      },
    });

    const rawText = response.text?.trim() ?? "{}";
    const parsed = JSON.parse(rawText);
    return commentClassificationSchema.parse(parsed);
  } catch (err) {
    logger.warn({ err, text: text.slice(0, 50) }, "Failed to classify Instagram comment; falling back to other");
    return { category: "other", confidence: 0 };
  }
}
