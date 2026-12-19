import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Briefcase, CheckCircle2, HeartPulse, LogOut, User } from "lucide-react";
import { isApiError } from "../api/client.ts";
import { useAuth } from "../context/AuthContext.tsx";
import { useMyProfile, useUpdateMyProfile } from "../hooks/useProfile.ts";
import { roleHome } from "../guards/roleHome.ts";
import { SabaLogo } from "../components/shared/SabaLogo.tsx";
import { ResinSpinner } from "../components/shared/Loaders.tsx";
import { Button } from "../components/ui/Button.tsx";
import { ContactFields, MoreAboutYouFields, PersonalFields, WorkFields } from "../components/profile/ProfileFields.tsx";
import { cn } from "../lib/cn.ts";
import {
  EMPTY_PROFILE_FORM,
  EXTRA_FIELDS,
  STEP_FIELDS,
  formToInput,
  profileToForm,
  serverFieldErrors,
  validateFields,
  type ProfileErrors,
  type ProfileFieldKey,
  type ProfileFormValues,
} from "../lib/profile.ts";

const STEPS = [
  { key: "personal", title: "Personal details", blurb: "How we can reach you.", icon: User },
  { key: "contact", title: "Emergency contact", blurb: "Someone we can call if needed.", icon: HeartPulse },
  { key: "work", title: "Work details", blurb: "Your role at Knowvya.", icon: Briefcase },
] as const;

export default function Onboarding() {
  const { user, role } = useAuth();
  const navigate = useNavigate();
  const profileQuery = useMyProfile();
  const save = useUpdateMyProfile();

  const [step, setStep] = useState(0);
  const [values, setValues] = useState<ProfileFormValues>({ ...EMPTY_PROFILE_FORM });
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // Saving refreshes the auth user (profileCompleted flips) before `done` is set: don't redirect early.
  const [saving, setSaving] = useState(false);
  const seeded = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = "Complete your profile · Knowvya";
  }, []);

  // Prefill once from any partially saved profile.
  useEffect(() => {
    if (seeded.current || !profileQuery.data) return;
    seeded.current = true;
    setValues(profileToForm(profileQuery.data.profile));
  }, [profileQuery.data]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  // Redirect home after the success state.
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => navigate(roleHome(role), { replace: true }), 1800);
    return () => clearTimeout(t);
  }, [done, navigate, role]);

  // Already complete (or an exempt role that opened the URL by hand): nothing to do here.
  if (!done && !saving && user && (user.role === "super_admin" || user.role === "hr_manager" || user.profileCompleted === true)) {
    return <Navigate to={roleHome(user.role)} replace />;
  }

  const current = STEPS[step] ?? STEPS[0];
  const stepKeys = STEP_FIELDS[current.key];
  const isLast = step === STEPS.length - 1;

  function onChange(key: ProfileFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
    if (formError) setFormError(null);
  }

  function next() {
    const stepErrors = validateFields(values, stepKeys);
    if (Object.keys(stepErrors).length > 0) {
      setErrors((prev) => ({ ...prev, ...stepErrors }));
      return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function finish() {
    const allKeys = [...STEP_FIELDS.personal, ...STEP_FIELDS.contact, ...STEP_FIELDS.work];
    // Optional "More about you" fields: only format-checked when filled in.
    const allErrors = { ...validateFields(values, allKeys), ...validateFields(values, EXTRA_FIELDS) };
    if (Object.keys(allErrors).length > 0) {
      setErrors(allErrors);
      const first = (["personal", "contact", "work"] as const).findIndex((k) =>
        STEP_FIELDS[k].some((f) => allErrors[f]),
      );
      if (first >= 0) setStep(first);
      else setStep(STEPS.length - 1);
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      await save.mutateAsync(formToInput(values));
      setDone(true);
    } catch (err) {
      setSaving(false);
      if (isApiError(err)) {
        const fieldErrs = serverFieldErrors(err.details);
        if (Object.keys(fieldErrs).length > 0) {
          setErrors(fieldErrs);
          const idx = (["personal", "contact", "work"] as const).findIndex((k) =>
            STEP_FIELDS[k].some((f) => fieldErrs[f]),
          );
          if (idx >= 0) setStep(idx);
        }
        setFormError(err.isNetworkError ? "Can't reach the server. Check your connection and try again." : err.message);
      } else {
        setFormError("Something went wrong. Please try again.");
      }
    }
  }

  if (done) {
    return (
      <Shell>
        <div className="flex flex-col items-center gap-4 py-10 text-center" role="status">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={36} />
          </span>
          <h1 className="font-display text-xl font-bold text-text">You're all set{user?.name ? `, ${user.name.split(" ")[0]}` : ""}!</h1>
          <p className="max-w-sm text-sm text-text-muted">Your profile is complete. Taking you to your workspace…</p>
          <ResinSpinner size="md" />
        </div>
      </Shell>
    );
  }

  const progress = ((step + 1) / STEPS.length) * 100;

  return (
    <Shell>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary-text">Welcome to Knowvya</p>
        <h1 className="mt-1 font-display text-2xl font-bold text-text">Let's complete your profile</h1>
        <p className="mt-1 text-sm text-text-muted">
          It takes about two minutes. You'll need this once before using the workspace.
        </p>
      </div>

      {/* Progress */}
      <div className="mb-6">
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={step + 1}
          aria-label={`Step ${step + 1} of ${STEPS.length}`}
        >
          <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${progress}%` }} />
        </div>
        <ol className="mt-3 grid grid-cols-3 gap-2">
          {STEPS.map((s, i) => {
            const Icon = s.icon;
            const state = i < step ? "done" : i === step ? "current" : "todo";
            return (
              <li key={s.key} className="flex items-center gap-2 min-w-0" aria-current={state === "current" ? "step" : undefined}>
                <span
                  className={cn(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    state === "done" && "bg-emerald-500 text-white",
                    state === "current" && "bg-primary text-primary-foreground",
                    state === "todo" && "bg-surface-muted text-text-muted",
                  )}
                >
                  {state === "done" ? <CheckCircle2 size={14} /> : <Icon size={14} />}
                </span>
                <span
                  className={cn(
                    "hidden truncate text-xs font-medium sm:block",
                    state === "todo" ? "text-text-muted" : "text-text",
                  )}
                >
                  {s.title}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      <section aria-labelledby="onboarding-step-title">
        <h2
          id="onboarding-step-title"
          ref={headingRef}
          tabIndex={-1}
          className="font-display text-base font-semibold text-text outline-none"
        >
          Step {step + 1} of {STEPS.length}: {current.title}
        </h2>
        <p className="mb-4 text-sm text-text-muted">{current.blurb}</p>

        {profileQuery.isPending ? (
          <div className="flex justify-center py-10">
            <ResinSpinner size="md" />
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (isLast) void finish();
              else next();
            }}
            noValidate
          >
            {current.key === "personal" && <PersonalFields values={values} errors={errors} onChange={onChange} />}
            {current.key === "contact" && <ContactFields values={values} errors={errors} onChange={onChange} />}
            {current.key === "work" && <WorkFields values={values} errors={errors} onChange={onChange} />}
            {current.key === "work" && (
              <div className="mt-5">
                <MoreAboutYouFields values={values} errors={errors} onChange={onChange} />
              </div>
            )}

            {formError && (
              <p role="alert" className="mt-4 rounded-lg border border-danger/20 bg-danger/10 p-3 text-sm font-medium text-danger">
                {formError}
              </p>
            )}

            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Button
                variant="ghost"
                onClick={() => setStep((s) => Math.max(0, s - 1))}
                disabled={step === 0 || save.isPending}
                className={step === 0 ? "invisible" : ""}
              >
                <ArrowLeft size={16} /> Back
              </Button>
              <Button type="submit" loading={save.isPending}>
                {isLast ? (
                  "Finish"
                ) : (
                  <>
                    Next <ArrowRight size={16} />
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </section>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { logout } = useAuth();
  return (
    <div className="min-h-dvh bg-bg text-text">
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between px-4 pt-6 pt-safe sm:px-6">
        <div className="flex items-center gap-2.5">
          <SabaLogo className="h-8 w-8 rounded-sm" />
          <span className="font-display text-lg font-bold tracking-tight">Knowvya</span>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text-muted transition hover:bg-surface-muted hover:text-text"
        >
          <LogOut size={14} /> Sign out
        </button>
      </header>
      <main className="mx-auto w-full max-w-2xl px-4 py-6 pb-safe sm:px-6">
        <div className="rounded-2xl border border-border bg-surface p-5 shadow-xs sm:p-8">{children}</div>
      </main>
    </div>
  );
}
