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
};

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
    if (typeof v === "string") (out as Record<string, string>)[key] = key === "dateOfBirth" || key === "joiningDate" ? v.slice(0, 10) : v;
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
      return null;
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
  const body: Record<string, string> = {};
  for (const key of Object.keys(values) as ProfileFieldKey[]) {
    if (key === "employeeCode" && !opts.includeCode) continue;
    let v = values[key].trim();
    if (!v) continue;
    if (key === "phone" || key === "emergencyContactPhone") v = normalizePhone(v);
    body[key] = v;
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
