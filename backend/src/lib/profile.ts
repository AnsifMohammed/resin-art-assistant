import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { employeeProfiles } from "../db/schema.ts";

type ProfileRow = typeof employeeProfiles.$inferSelect;

/** Fields an employee must fill in before onboarding counts as complete. */
export const REQUIRED_PROFILE_FIELDS = [
  "phone",
  "dateOfBirth",
  "gender",
  "addressLine",
  "city",
  "state",
  "pincode",
  "emergencyContactName",
  "emergencyContactPhone",
  "emergencyContactRelation",
  "designation",
  "joiningDate",
] as const;

export type RequiredProfileField = (typeof REQUIRED_PROFILE_FIELDS)[number];

export const GENDERS = ["male", "female", "other", "prefer_not"] as const;

/**
 * Normalise an Indian mobile number to "+91XXXXXXXXXX".
 * Accepts a 10-digit number starting 6-9, optionally prefixed with +91, 91 or 0
 * and containing spaces, dashes or brackets. Returns null when invalid.
 */
export function normalizeIndianPhone(input: string): string | null {
  const stripped = input.trim().replace(/[\s\-().]/g, "");
  const m = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(stripped);
  return m ? `+91${m[1]}` : null;
}

const isRealDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** Empty strings clear a field (stored as null). */
const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const text = (max: number) => z.preprocess(emptyToNull, z.string().trim().max(max).nullable().optional());

const phone = (label: string) =>
  z.preprocess(
    emptyToNull,
    z
      .string()
      .nullable()
      .optional()
      .transform((v, ctx) => {
        if (v === null || v === undefined) return v;
        const n = normalizeIndianPhone(v);
        if (!n) {
          ctx.addIssue({ code: "custom", message: `${label} must be a valid 10-digit Indian mobile number` });
          return z.NEVER;
        }
        return n;
      }),
  );

const dateField = (label: string, opts: { notFuture?: boolean; minYear: number }) =>
  z.preprocess(
    emptyToNull,
    z
      .string()
      .nullable()
      .optional()
      .superRefine((v, ctx) => {
        if (v === null || v === undefined) return;
        if (!isRealDate(v)) {
          ctx.addIssue({ code: "custom", message: `${label} must be a valid date in YYYY-MM-DD format` });
          return;
        }
        if (Number(v.slice(0, 4)) < opts.minYear) {
          ctx.addIssue({ code: "custom", message: `${label} is out of range` });
        } else if (opts.notFuture && v > new Date().toISOString().slice(0, 10)) {
          ctx.addIssue({ code: "custom", message: `${label} cannot be in the future` });
        }
      }),
  );

const photoUrl = z.preprocess(
  emptyToNull,
  z
    .string()
    .max(500)
    .refine((v) => /^https?:\/\//i.test(v) || v.startsWith("/"), "Photo URL must be an http(s) URL or a site path")
    .nullable()
    .optional(),
);

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "intern", "contract"] as const;
export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

const intField = (label: string, max: number) =>
  z.preprocess(
    emptyToNull,
    z
      .number({ error: `${label} must be a whole number` })
      .int(`${label} must be a whole number`)
      .min(0, `${label} must be between 0 and ${max}`)
      .max(max, `${label} must be between 0 and ${max}`)
      .nullable()
      .optional(),
  );

const personalEmail = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .pipe(z.email("Personal email must be a valid email address"))
    .nullable()
    .optional(),
);

const linkedinUrl = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .max(300)
    .refine((v) => {
      try {
        const u = new URL(v);
        const h = u.hostname.toLowerCase();
        return u.protocol === "https:" && (h === "linkedin.com" || h.endsWith(".linkedin.com"));
      } catch {
        return false;
      }
    }, "LinkedIn URL must be an https://linkedin.com link")
    .nullable()
    .optional(),
);

const baseShape = {
  phone: phone("Phone"),
  dateOfBirth: dateField("Date of birth", { notFuture: true, minYear: 1900 }),
  gender: z.preprocess(emptyToNull, z.enum(GENDERS).nullable().optional()),
  addressLine: text(300),
  city: text(100),
  state: text(100),
  pincode: z.preprocess(
    emptyToNull,
    z.string().trim().regex(/^\d{6}$/, "Pincode must be exactly 6 digits").nullable().optional(),
  ),
  emergencyContactName: text(100),
  emergencyContactPhone: phone("Emergency contact phone"),
  emergencyContactRelation: text(50),
  designation: text(100),
  department: text(100),
  joiningDate: dateField("Joining date", { minYear: 1990 }),
  photoUrl,
  // Optional extras: never part of REQUIRED_PROFILE_FIELDS / completion.
  alternatePhone: phone("Alternate phone"),
  personalEmail,
  bloodGroup: z.preprocess(
    (v) => emptyToNull(typeof v === "string" ? v.trim().toUpperCase() : v),
    z.enum(BLOOD_GROUPS).nullable().optional(),
  ),
  maritalStatus: text(30),
  qualification: text(120),
  yearsOfExperience: intField("Years of experience", 60),
  employmentType: z.preprocess(emptyToNull, z.enum(EMPLOYMENT_TYPES).nullable().optional()),
  workLocation: text(120),
  skills: text(500),
  linkedinUrl,
  previousEmployer: text(120),
  noticePeriodDays: intField("Notice period", 365),
};

/**
 * Self-service profile update. employeeCode (and any unknown key such as
 * role/team/active) is not part of the schema, so zod strips it silently:
 * an employee can round-trip the profile they were given without error but
 * cannot change those fields.
 */
export const selfProfileSchema = z.object(baseShape);

/** HR+ profile update: additionally allows setting the employee code. */
export const hrProfileSchema = z.object({
  ...baseShape,
  employeeCode: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .max(30)
      .regex(/^[A-Za-z0-9][A-Za-z0-9\-_/]*$/, "Employee code may only contain letters, digits, - _ /")
      .nullable()
      .optional(),
  ),
});

export type ProfileInput = z.infer<typeof hrProfileSchema>;

type Filled = Partial<Record<RequiredProfileField, unknown>>;

const isFilled = (v: unknown) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");

/** Completion 0-100 over REQUIRED_PROFILE_FIELDS. A missing profile is 0. */
export function computeCompletion(profile: Filled | null | undefined): {
  completion: number;
  completed: boolean;
  missing: RequiredProfileField[];
} {
  const missing = REQUIRED_PROFILE_FIELDS.filter((f) => !isFilled(profile?.[f]));
  const done = REQUIRED_PROFILE_FIELDS.length - missing.length;
  return {
    completion: Math.round((done / REQUIRED_PROFILE_FIELDS.length) * 100),
    completed: missing.length === 0,
    missing,
  };
}

/** Public API shape of a profile row (no business id). */
export function toPublicProfile(row: ProfileRow) {
  return {
    id: row.id,
    userId: row.userId,
    employeeCode: row.employeeCode ?? null,
    phone: row.phone ?? null,
    dateOfBirth: row.dateOfBirth ?? null,
    gender: row.gender ?? null,
    addressLine: row.addressLine ?? null,
    city: row.city ?? null,
    state: row.state ?? null,
    pincode: row.pincode ?? null,
    emergencyContactName: row.emergencyContactName ?? null,
    emergencyContactPhone: row.emergencyContactPhone ?? null,
    emergencyContactRelation: row.emergencyContactRelation ?? null,
    designation: row.designation ?? null,
    department: row.department ?? null,
    joiningDate: row.joiningDate ?? null,
    photoUrl: row.photoUrl ?? null,
    alternatePhone: row.alternatePhone ?? null,
    personalEmail: row.personalEmail ?? null,
    bloodGroup: row.bloodGroup ?? null,
    maritalStatus: row.maritalStatus ?? null,
    qualification: row.qualification ?? null,
    yearsOfExperience: row.yearsOfExperience ?? null,
    employmentType: row.employmentType ?? null,
    workLocation: row.workLocation ?? null,
    skills: row.skills ?? null,
    linkedinUrl: row.linkedinUrl ?? null,
    previousEmployer: row.previousEmployer ?? null,
    noticePeriodDays: row.noticePeriodDays ?? null,
    profileCompletedAt: row.profileCompletedAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

export interface ProfileResponse {
  profile: ReturnType<typeof toPublicProfile> | null;
  completion: number;
  completed: boolean;
}

export function profileResponse(row: ProfileRow | null | undefined): ProfileResponse {
  const { completion, completed } = computeCompletion(row);
  return { profile: row ? toPublicProfile(row) : null, completion, completed };
}

export async function getProfileRow(userId: string, businessId: string): Promise<ProfileRow | null> {
  const [row] = await db
    .select()
    .from(employeeProfiles)
    .where(and(eq(employeeProfiles.userId, userId), eq(employeeProfiles.businessId, businessId)));
  return row ?? null;
}

/**
 * Whether the user has completed onboarding. Used by auth (login response and
 * GET /auth/me) to populate `profileCompleted`. Derived from the stored
 * required fields so it stays correct even if profile_completed_at is stale.
 */
export async function getProfileCompleted(userId: string, businessId: string): Promise<boolean> {
  const row = await getProfileRow(userId, businessId);
  return computeCompletion(row).completed;
}

/** userId -> completion % for every profile in a business (single query). */
export async function getProfileCompletions(businessId: string): Promise<Map<string, number>> {
  const rows = await db.select().from(employeeProfiles).where(eq(employeeProfiles.businessId, businessId));
  return new Map(rows.map((r) => [r.userId, computeCompletion(r).completion]));
}
