import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Info, Save } from "lucide-react";
import { isApiError } from "../api/client.ts";
import { Avatar } from "../components/shared/Avatar.tsx";
import { ResinSpinner } from "../components/shared/Loaders.tsx";
import { Button } from "../components/ui/Button.tsx";
import { RoleBadge } from "../components/ui/Badge.tsx";
import { CompletionMeter, ContactFields, MoreAboutYouFields, PersonalFields, WorkFields } from "../components/profile/ProfileFields.tsx";
import { SecuritySection } from "../components/profile/SecuritySection.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useMyProfile, useUpdateMyProfile } from "../hooks/useProfile.ts";
import {
  EMPTY_PROFILE_FORM,
  EXTRA_FIELDS,
  STEP_FIELDS,
  estimateCompletion,
  formToInput,
  profileToForm,
  serverFieldErrors,
  validateFields,
  type ProfileErrors,
  type ProfileFieldKey,
  type ProfileFormValues,
} from "../lib/profile.ts";

export const PRIVACY_NOTICE =
  "Your availability status, custom status message, and login times are visible to HR, your team lead, and your team members.";

function Card({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-5 shadow-xs sm:p-6">
      <h2 className="font-display text-base font-semibold text-text">{title}</h2>
      <p className="mb-4 mt-0.5 text-sm text-text-muted">{description}</p>
      {children}
    </section>
  );
}

export function PrivacyNotice() {
  return (
    <p className="flex items-start gap-2 text-xs text-text-muted">
      <Info size={14} className="mt-0.5 shrink-0" />
      <span>{PRIVACY_NOTICE}</span>
    </p>
  );
}

export default function Profile() {
  const { user, role } = useAuth();
  const query = useMyProfile();
  const save = useUpdateMyProfile();

  const [values, setValues] = useState<ProfileFormValues>({ ...EMPTY_PROFILE_FORM });
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const baseline = useRef<string>("");

  // Required fields only matter for roles that must complete onboarding.
  const mustComplete = role === "employee" || role === "team_lead";

  useEffect(() => {
    document.title = "My profile · Knowvya";
  }, []);

  useEffect(() => {
    if (!query.data) return;
    const next = profileToForm(query.data.profile);
    baseline.current = JSON.stringify(next);
    setValues(next);
  }, [query.data]);

  const dirty = useMemo(() => JSON.stringify(values) !== baseline.current, [values]);
  const completion = dirty ? estimateCompletion(values) : (query.data?.completion ?? estimateCompletion(values));

  function onChange(key: ProfileFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
    if (formError) setFormError(null);
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const keys = [...STEP_FIELDS.personal, ...STEP_FIELDS.contact, ...STEP_FIELDS.work];
    const found = validateFields(values, keys);
    if (!mustComplete) {
      for (const k of keys) if (values[k].trim() === "") delete found[k];
    }
    Object.assign(found, validateFields(values, EXTRA_FIELDS));
    if (Object.keys(found).length > 0) {
      setErrors(found);
      setFormError("Please fix the highlighted fields.");
      return;
    }
    setFormError(null);
    save.mutate(formToInput(values), {
      onSuccess: () => toast.success("Profile saved"),
      onError: (err) => {
        if (isApiError(err)) {
          setErrors(serverFieldErrors(err.details));
          setFormError(err.isNetworkError ? "Can't reach the server. Try again." : err.message);
        } else {
          setFormError("Something went wrong. Please try again.");
        }
      },
    });
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <header className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5 shadow-xs sm:flex-row sm:items-center sm:p-6">
        <Avatar name={user?.name ?? "?"} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-xl font-bold text-text">{user?.name}</h1>
            {role && <RoleBadge role={role} />}
          </div>
          {user?.email && <p className="truncate text-sm text-text-muted">{user.email}</p>}
          <div className="mt-3 max-w-sm">
            <p className="mb-1 text-xs font-medium text-text-muted">Profile completion</p>
            <CompletionMeter value={completion} />
          </div>
        </div>
      </header>

      {query.isPending ? (
        <div className="flex justify-center py-16">
          <ResinSpinner size="lg" />
        </div>
      ) : query.isError ? (
        <div role="alert" className="rounded-2xl border border-danger/20 bg-danger/10 p-4 text-sm text-danger">
          Couldn't load your profile.{" "}
          <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-6">
          <Card title="Personal details" description="Your contact and address information.">
            <PersonalFields values={values} errors={errors} onChange={onChange} />
          </Card>
          <Card title="Emergency contact" description="Someone we can call if needed.">
            <ContactFields values={values} errors={errors} onChange={onChange} />
          </Card>
          <Card title="Work details" description="Your role at Knowvya.">
            <WorkFields values={values} errors={errors} onChange={onChange} />
          </Card>
          <Card title="More about you" description="Optional details. They don't affect your profile completion.">
            <MoreAboutYouFields values={values} errors={errors} onChange={onChange} />
          </Card>

          {formError && (
            <p role="alert" className="rounded-lg border border-danger/20 bg-danger/10 p-3 text-sm font-medium text-danger">
              {formError}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" loading={save.isPending} disabled={!dirty}>
              <Save size={16} /> Save changes
            </Button>
          </div>
        </form>
      )}

      <SecuritySection />
      <PrivacyNotice />
    </div>
  );
}
