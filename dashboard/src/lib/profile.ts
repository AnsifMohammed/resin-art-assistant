import dayjs from "dayjs";
import type { ApiErrorBody, EmployeeProfile, Gender, ProfileInput } from "../types/index.ts";

/** Form state: every field is a string ("" = empty). */
export interface ProfileFormValues {
  employeeCode: string;
  phone: string;
  dateOfBirth: string;
  gender: Gender | "";
  addressLine: string;
  city: string;
  state: string;
  pincode: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  designation: string;
  department: string;
  joiningDate: string;
  // Optional "More about you" fields (never counted toward completion).
  alternatePhone: string;
  personalEmail: string;
  bloodGroup: string;
  maritalStatus: string;
  qualification: string;
  yearsOfExperience: string;
  employmentType: string;
  workLocation: string;
  skills: string;
  linkedinUrl: string;
  previousEmployer: string;
  noticePeriodDays: string;
}

export type ProfileFieldKey = keyof ProfileFormValues;
export type ProfileErrors = Partial<Record<ProfileFieldKey, string>>;

export const EMPTY_PROFILE_FORM: ProfileFormValues = {
  employeeCode: "",
  phone: "",
  dateOfBirth: "",
  gender: "",
  addressLine: "",
  city: "",
  state: "",
  pincode: "",
  emergencyContactName: "",
  emergencyContactPhone: "",
  emergencyContactRelation: "",
  designation: "",
  department: "",
  joiningDate: "",
  alternatePhone: "",
  personalEmail: "",
  bloodGroup: "",
  maritalStatus: "",
  qualification: "",
  yearsOfExperience: "",
  employmentType: "",
  workLocation: "",
  skills: "",
  linkedinUrl: "",
  previousEmployer: "",
  noticePeriodDays: "",
};

export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

export const MARITAL_STATUSES: Array<{ value: string; label: string }> = [
  { value: "single", label: "Single" },
  { value: "married", label: "Married" },
  { value: "divorced", label: "Divorced" },
  { value: "widowed", label: "Widowed" },
  { value: "prefer_not", label: "Prefer not to say" },
];

export const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  full_time: "Full time",
  part_time: "Part time",
  intern: "Intern",
  contract: "Contract",
};

/** Optional fields that are numeric on the wire. */
const NUMERIC_KEYS: ProfileFieldKey[] = ["yearsOfExperience", "noticePeriodDays"];

/** Optional "More about you" keys. */
export const EXTRA_FIELDS: ProfileFieldKey[] = [
  "alternatePhone",
  "personalEmail",
  "bloodGroup",
  "maritalStatus",
  "qualification",
  "yearsOfExperience",
  "employmentType",
  "workLocation",
  "skills",
  "linkedinUrl",
  "previousEmployer",
  "noticePeriodDays",
];

export const GENDER_LABELS: Record<Gender, string> = {
  male: "Male",
  female: "Female",
  other: "Other",
  prefer_not: "Prefer not to say",
};

export function profileToForm(profile: EmployeeProfile | null | undefined): ProfileFormValues {
  if (!profile) return { ...EMPTY_PROFILE_FORM };
  const out = { ...EMPTY_PROFILE_FORM };
  for (const key of Object.keys(out) as ProfileFieldKey[]) {
    const v = profile[key as keyof EmployeeProfile];
    if (Array.isArray(v)) (out as Record<string, string>)[key] = v.join(", ");
    else if (typeof v === "number") (out as Record<string, string>)[key] = String(v);
    else if (typeof v === "string") (out as Record<string, string>)[key] = key === "dateOfBirth" || key === "joiningDate" ? v.slice(0, 10) : v;
  }
  return out;
}

/** Required for completion (employeeCode and department are optional). */
export const REQUIRED_FIELDS: ProfileFieldKey[] = [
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
];

/** Local estimate of the completion meter while editing (the server value is authoritative once saved). */
export function estimateCompletion(values: ProfileFormValues): number {
  const filled = REQUIRED_FIELDS.filter((k) => values[k].trim() !== "").length;
  return Math.round((filled / REQUIRED_FIELDS.length) * 100);
}

const PHONE_RE = /^(\+?91)?\d{10}$/;

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

export function validateField(key: ProfileFieldKey, raw: string): string | null {
  const v = raw.trim();
  const required = REQUIRED_FIELDS.includes(key);
  if (!v) return required ? "This field is required" : null;
  switch (key) {
    case "phone":
    case "emergencyContactPhone":
      return PHONE_RE.test(normalizePhone(v)) ? null : "Enter a 10-digit mobile number (optionally with +91)";
    case "pincode":
      return /^\d{6}$/.test(v) ? null : "Pincode must be 6 digits";
    case "dateOfBirth": {
      const d = dayjs(v, "YYYY-MM-DD", true);
      if (!d.isValid()) return "Enter a valid date";
      if (d.isAfter(dayjs())) return "Date of birth can't be in the future";
      if (d.isBefore("1920-01-01")) return "Enter a valid date of birth";
      return null;
    }
    case "joiningDate":
      return dayjs(v, "YYYY-MM-DD", true).isValid() ? null : "Enter a valid date";
    case "gender":
    case "bloodGroup":
    case "maritalStatus":
    case "employmentType":
      return null;
    case "alternatePhone":
      return PHONE_RE.test(normalizePhone(v)) ? null : "Enter a 10-digit mobile number (optionally with +91)";
    case "personalEmail":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : "Enter a valid email address";
    case "linkedinUrl": {
      if (v.length > 300) return "Too long (max 300 characters)";
      try {
        const u = new URL(v);
        return u.protocol === "https:" && u.hostname.includes(".") ? null : "Enter a valid https:// link";
      } catch {
        return "Enter a valid https:// link";
      }
    }
    case "yearsOfExperience": {
      if (!/^\d{1,2}$/.test(v)) return "Enter whole years (0 to 60)";
      return Number(v) <= 60 ? null : "Enter whole years (0 to 60)";
    }
    case "noticePeriodDays": {
      if (!/^\d{1,3}$/.test(v)) return "Enter days (0 to 365)";
      return Number(v) <= 365 ? null : "Enter days (0 to 365)";
    }
    case "skills":
      return v.length > 500 ? "Too long (max 500 characters)" : null;
    default:
      return v.length > 200 ? "Too long (max 200 characters)" : null;
  }
}

export function validateFields(values: ProfileFormValues, keys: ProfileFieldKey[]): ProfileErrors {
  const errors: ProfileErrors = {};
  for (const key of keys) {
    const msg = validateField(key, values[key]);
    if (msg) errors[key] = msg;
  }
  return errors;
}

export const STEP_FIELDS: Record<"personal" | "contact" | "work", ProfileFieldKey[]> = {
  personal: ["phone", "dateOfBirth", "gender", "addressLine", "city", "state", "pincode"],
  contact: ["emergencyContactName", "emergencyContactPhone", "emergencyContactRelation"],
  work: ["designation", "department", "joiningDate"],
};

/** Build the PUT body. Empty strings are omitted; phones are normalised. includeCode is HR-only. */
export function formToInput(values: ProfileFormValues, opts: { includeCode?: boolean } = {}): ProfileInput {
  const body: Record<string, string | number> = {};
  for (const key of Object.keys(values) as ProfileFieldKey[]) {
    if (key === "employeeCode" && !opts.includeCode) continue;
    let v = values[key].trim();
    if (!v) continue;
    if (key === "phone" || key === "emergencyContactPhone" || key === "alternatePhone") v = normalizePhone(v);
    if (key === "skills") v = v.split(",").map((x) => x.trim()).filter(Boolean).join(", ");
    body[key] = NUMERIC_KEYS.includes(key) ? Number(v) : v;
  }
  return body as ProfileInput;
}

/** Map backend zod `details` ({ path, message }) onto form fields. */
export function serverFieldErrors(details: ApiErrorBody["details"]): ProfileErrors {
  const out: ProfileErrors = {};
  for (const d of details ?? []) {
    const key = d.path.split(".").pop() as ProfileFieldKey | undefined;
    if (key && key in EMPTY_PROFILE_FORM) out[key] = d.message;
  }
  return out;
}
