import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn.ts";
import {
  BLOOD_GROUPS,
  EMPLOYMENT_TYPE_LABELS,
  EXTRA_FIELDS,
  GENDER_LABELS,
  MARITAL_STATUSES,
  type ProfileErrors,
  type ProfileFieldKey,
  type ProfileFormValues,
} from "../../lib/profile.ts";
import { EMPLOYMENT_TYPES, GENDERS } from "../../types/index.ts";

export const inputClass =
  "w-full px-3 py-2.5 text-sm rounded-lg bg-surface-muted border border-border text-text placeholder:text-text-muted/60 " +
  "focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition disabled:cursor-not-allowed disabled:opacity-60";

export function Field({
  label,
  required,
  error,
  hint,
  children,
  className,
  htmlFor,
}: {
  label: string;
  required?: boolean | undefined;
  error?: string | undefined;
  hint?: string | undefined;
  children: ReactNode;
  className?: string | undefined;
  htmlFor: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="block text-xs font-semibold text-text">
        {label} {required && <span className="text-danger" aria-hidden>*</span>}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

interface FieldsProps {
  values: ProfileFormValues;
  errors: ProfileErrors;
  onChange: (key: ProfileFieldKey, value: string) => void;
  disabled?: boolean;
}

function TextField({
  name,
  label,
  required,
  hint,
  type = "text",
  inputMode,
  autoComplete,
  placeholder,
  values,
  errors,
  onChange,
  disabled,
  className,
}: FieldsProps & {
  name: ProfileFieldKey;
  label: string;
  required?: boolean;
  hint?: string;
  type?: string;
  inputMode?: "text" | "numeric" | "tel";
  autoComplete?: string;
  placeholder?: string;
  className?: string;
}) {
  const id = `pf-${useId()}-${name}`;
  const error = errors[name];
  return (
    <Field label={label} required={required} error={error} hint={hint ?? ""} htmlFor={id} className={className ?? ""}>
      <input
        id={id}
        name={name}
        type={type}
        inputMode={inputMode}
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={values[name]}
        disabled={disabled}
        onChange={(e) => onChange(name, e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cn(inputClass, error && "border-danger focus:border-danger focus:ring-danger/30")}
      />
    </Field>
  );
}

export function PersonalFields(props: FieldsProps) {
  const genderId = `pf-${useId()}-gender`;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <TextField {...props} name="phone" label="Mobile number" required type="tel" inputMode="tel" autoComplete="tel" placeholder="+91 98765 43210" />
      <TextField {...props} name="dateOfBirth" label="Date of birth" required type="date" autoComplete="bday" />
      <Field label="Gender" required error={props.errors.gender} htmlFor={genderId}>
        <select
          id={genderId}
          value={props.values.gender}
          disabled={props.disabled}
          onChange={(e) => props.onChange("gender", e.target.value)}
          aria-invalid={props.errors.gender ? true : undefined}
          className={cn(inputClass, props.errors.gender && "border-danger")}
        >
          <option value="">Select…</option>
          {GENDERS.map((g) => (
            <option key={g} value={g}>
              {GENDER_LABELS[g]}
            </option>
          ))}
        </select>
      </Field>
      <TextField {...props} name="pincode" label="Pincode" required inputMode="numeric" autoComplete="postal-code" placeholder="641001" />
      <TextField {...props} name="addressLine" label="Address" required autoComplete="street-address" placeholder="House / street / area" className="sm:col-span-2" />
      <TextField {...props} name="city" label="City" required autoComplete="address-level2" />
      <TextField {...props} name="state" label="State" required autoComplete="address-level1" />
    </div>
  );
}

export function ContactFields(props: FieldsProps) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <TextField {...props} name="emergencyContactName" label="Contact name" required className="sm:col-span-2" />
      <TextField {...props} name="emergencyContactPhone" label="Contact mobile number" required type="tel" inputMode="tel" placeholder="+91 98765 43210" />
      <TextField {...props} name="emergencyContactRelation" label="Relationship" required placeholder="e.g. Mother, Spouse" />
    </div>
  );
}

export function WorkFields({
  employeeCodeEditable = false,
  ...props
}: FieldsProps & { employeeCodeEditable?: boolean }) {
  const showCode = employeeCodeEditable || props.values.employeeCode !== "";
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {showCode && (
        <TextField
          {...props}
          name="employeeCode"
          label="Employee code"
          disabled={props.disabled || !employeeCodeEditable}
          hint={employeeCodeEditable ? "Assigned by HR." : "Assigned by HR, read-only."}
        />
      )}
      <TextField {...props} name="designation" label="Designation" required placeholder="e.g. Recruiter" />
      <TextField {...props} name="department" label="Department" placeholder="e.g. Talent Acquisition" />
      <TextField {...props} name="joiningDate" label="Joining date" required type="date" />
    </div>
  );
}

function SelectField({
  name,
  label,
  options,
  values,
  errors,
  onChange,
  disabled,
}: FieldsProps & { name: ProfileFieldKey; label: string; options: Array<{ value: string; label: string }> }) {
  const id = `pf-${useId()}-${name}`;
  return (
    <Field label={label} error={errors[name]} htmlFor={id}>
      <select
        id={id}
        value={values[name]}
        disabled={disabled}
        onChange={(e) => onChange(name, e.target.value)}
        className={inputClass}
      >
        <option value="">Select…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** Optional, collapsible "More about you" block. Never required; does not affect the completion meter. */
export function MoreAboutYouFields(props: FieldsProps & { defaultOpen?: boolean }) {
  const { defaultOpen = false, ...fieldProps } = props;
  const hasValue = EXTRA_FIELDS.some((k) => fieldProps.values[k] !== "");
  const hasError = EXTRA_FIELDS.some((k) => fieldProps.errors[k]);
  const [open, setOpen] = useState(defaultOpen || hasValue);
  const panelId = `pf-${useId()}-more`;
  const expanded = open || hasError;
  return (
    <div className="rounded-xl border border-border bg-surface-muted/30">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span>
          <span className="block text-sm font-semibold text-text">More about you</span>
          <span className="block text-xs text-text-muted">Optional. Skip this if you like; you can add it later.</span>
        </span>
        <ChevronDown size={16} className={cn("shrink-0 text-text-muted transition-transform", expanded && "rotate-180")} />
      </button>
      {expanded && (
        <div id={panelId} className="grid grid-cols-1 gap-4 border-t border-border p-4 sm:grid-cols-2">
          <TextField {...fieldProps} name="alternatePhone" label="Alternate phone" type="tel" inputMode="tel" placeholder="+91 98765 43210" />
          <TextField {...fieldProps} name="personalEmail" label="Personal email" type="email" autoComplete="email" placeholder="you@example.com" />
          <SelectField {...fieldProps} name="bloodGroup" label="Blood group" options={BLOOD_GROUPS.map((b) => ({ value: b, label: b }))} />
          <SelectField {...fieldProps} name="maritalStatus" label="Marital status" options={MARITAL_STATUSES} />
          <TextField {...fieldProps} name="qualification" label="Qualification" placeholder="e.g. MBA (HR)" />
          <TextField {...fieldProps} name="yearsOfExperience" label="Years of experience" inputMode="numeric" placeholder="0 to 60" />
          <SelectField
            {...fieldProps}
            name="employmentType"
            label="Employment type"
            options={EMPLOYMENT_TYPES.map((t) => ({ value: t, label: EMPLOYMENT_TYPE_LABELS[t] ?? t }))}
          />
          <TextField {...fieldProps} name="workLocation" label="Work location" placeholder="e.g. Coimbatore office" />
          <TextField {...fieldProps} name="skills" label="Skills" hint="Separate with commas." placeholder="Sourcing, Screening, Excel" className="sm:col-span-2" />
          <TextField {...fieldProps} name="linkedinUrl" label="LinkedIn URL" type="url" placeholder="https://www.linkedin.com/in/your-name" className="sm:col-span-2" />
          <TextField {...fieldProps} name="previousEmployer" label="Previous employer" />
          <TextField {...fieldProps} name="noticePeriodDays" label="Notice period (days)" inputMode="numeric" placeholder="0 to 365" />
        </div>
      )}
    </div>
  );
}

export function CompletionMeter({ value, className }: { value: number; className?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <div
        className="h-2 flex-1 overflow-hidden rounded-full bg-surface-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label="Profile completion"
      >
        <div
          className={cn("h-full rounded-full transition-all duration-300", pct === 100 ? "bg-emerald-500" : "bg-primary")}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-10 text-right text-xs font-semibold tabular-nums text-text">{pct}%</span>
    </div>
  );
}
