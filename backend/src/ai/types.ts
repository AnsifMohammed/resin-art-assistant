import { z } from "zod";

export const intentEnum = z.enum([
  "job_enquiry",
  "experience_share",
  "resume_submit",
  "salary_query",
  "availability",
  "location_query",
  "greeting",
  "business_info",
  "complaint",
  "unknown",
  "off_topic",
]);

export const tagEnum = z.enum([
  "new_enquiry",
  "screening",
  "interview_scheduled",
  "offer_sent",
  "follow_up",
]);

export const leadStageSchema = z.enum([
  "new",
  "screened",
  "shortlisted",
  "interview",
  "placed",
  "rejected",
]);

export const experienceLevelSchema = z.enum(["Fresher", "Junior", "Mid", "Senior"]);

export const candidateProfileSchema = z.object({
  experience_years: z.number().int().min(0).max(50).nullable().optional(),
  experience_level: experienceLevelSchema.nullable().optional(),
  preferred_roles: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  preferred_shift: z.string().nullable().optional(),
  preferred_locations: z.array(z.string()).optional(),
  expected_ctc: z.string().nullable().optional(),
  lead_category: z.string().nullable().optional(),
  fit_score: z.number().int().min(0).max(100).nullable().optional(),
  suggested_lead_stage: leadStageSchema.nullable().optional(),
});

export const languageEnum = z.enum(["english", "malayalam", "manglish", "hindi"]);

export const aiDecisionSchema = z.object({
  intent: intentEnum,
  reply: z.string().min(1).max(2000),
  facts_used: z.array(z.string()),
  missing_facts: z.array(z.string()),
  escalate: z.boolean(),
  escalate_reason: z.string().nullable(),
  suggested_tag: tagEnum.nullable(),
  language_detected: languageEnum,
  candidate_profile: candidateProfileSchema,
});

export type AiDecision = z.infer<typeof aiDecisionSchema>;
export type Intent = z.infer<typeof intentEnum>;
export type SuggestedTag = z.infer<typeof tagEnum>;
export type DetectedLanguage = z.infer<typeof languageEnum>;
export type CandidateProfile = z.infer<typeof candidateProfileSchema>;
