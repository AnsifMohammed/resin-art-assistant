import { useEffect, useState } from "react";
import { toast } from "sonner";
import { KeyRound, RotateCcw, UserPen } from "lucide-react";
import { isApiError } from "../../api/client.ts";
import { useAuth } from "../../context/AuthContext.tsx";
import { useResetUserMfa, useSetUserMfaRequired } from "../../hooks/useMfa.ts";
import { useUpdateUserProfile, useUserProfile } from "../../hooks/useProfile.ts";
import { cn } from "../../lib/cn.ts";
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
} from "../../lib/profile.ts";
import { ContactFields, CompletionMeter, MoreAboutYouFields, PersonalFields, WorkFields } from "../profile/ProfileFields.tsx";
import { ConfirmDialog } from "../shared/ConfirmDialog.tsx";
import { ResinSpinner } from "../shared/Loaders.tsx";
import { Badge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { Modal } from "../ui/Modal.tsx";
import type { StaffUser } from "../../types/index.ts";

/** "80%" chip; green at 100, amber otherwise, muted when unknown. */
export function ProfileCompletionBadge({ value }: { value: number | undefined }) {
  if (value === undefined) return null;
  const tone =
    value >= 100
      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20"
      : value >= 50
        ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20"
        : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20";
  return (
    <Badge className={cn("text-11", tone)} title="Profile completion">
      Profile {value}%
    </Badge>
  );
}

/** 2FA: On (enabled), Required (HR requires but not yet enabled), Off. */
export function MfaBadge({ user }: { user: Pick<StaffUser, "mfaEnabled" | "mfaRequired"> }) {
  if (user.mfaEnabled === undefined && user.mfaRequired === undefined) return null;
  if (user.mfaEnabled) {
    return (
      <Badge className="text-11 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20">
        2FA On{user.mfaRequired ? " · required" : ""}
      </Badge>
    );
  }
  if (user.mfaRequired) {
    return (
      <Badge className="text-11 bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20">
        2FA Required
      </Badge>
    );
  }
  return <Badge className="text-11">2FA Off</Badge>;
}

function friendlyError(err: unknown, fallback: string): string {
  if (isApiError(err)) {
    if (err.isNetworkError) return "Can't reach the server. Try again.";
    if (err.status === 403) return err.message || "You don't have permission to do that.";
    if (err.status === 404) return "That user no longer exists.";
    return err.message || fallback;
  }
  return fallback;
}

const iconBtn =
  "inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-muted hover:text-text " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-40";

/** Row actions for HR+: edit profile, require 2FA, reset 2FA. */
export function UserSecurityActions({ user }: { user: StaffUser }) {
  const { role: actorRole } = useAuth();
  const [editing, setEditing] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const setRequired = useSetUserMfaRequired();
  const reset = useResetUserMfa();

  // An HR manager can't touch a super admin's 2FA (the server enforces it too).
  const mfaLocked = actorRole === "hr_manager" && user.role === "super_admin";
  const required = user.mfaRequired === true;

  function toggleRequired() {
    setRequired.mutate(
      { id: user.id, required: !required },
      {
        onSuccess: () =>
          toast.success(!required ? `2FA now required for ${user.name}` : `2FA no longer required for ${user.name}`),
        onError: (err) => toast.error("Couldn't change the 2FA requirement", { description: friendlyError(err, "Please try again.") }),
      },
    );
  }

  function doReset() {
    reset.mutate(user.id, {
      onSuccess: () => toast.success(`2FA reset for ${user.name}`, { description: "They can set it up again at next sign-in." }),
      onError: (err) => toast.error("Couldn't reset 2FA", { description: friendlyError(err, "Please try again.") }),
    });
  }

  return (
    <>
      <div className="inline-flex items-center gap-0.5">
        <button
          type="button"
          className={iconBtn}
          onClick={() => setEditing(true)}
          title="View / edit profile"
          aria-label={`View or edit profile of ${user.name}`}
        >
          <UserPen size={16} />
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={required}
          className={cn(iconBtn, required && "bg-primary-soft text-primary-text hover:bg-primary-soft hover:text-primary-text")}
          onClick={toggleRequired}
          disabled={mfaLocked || setRequired.isPending}
          title={required ? "2FA is required: click to stop requiring" : "Require 2FA for this user"}
          aria-label={`Require two-step verification for ${user.name}`}
        >
          <KeyRound size={16} />
        </button>
        <button
          type="button"
          className={iconBtn}
          onClick={() => setConfirmReset(true)}
          disabled={mfaLocked || reset.isPending || user.mfaEnabled === false}
          title={user.mfaEnabled === false ? "2FA isn't enabled" : "Reset 2FA"}
          aria-label={`Reset two-step verification for ${user.name}`}
        >
          <RotateCcw size={16} />
        </button>
      </div>

      {editing && <UserProfileModal user={user} onClose={() => setEditing(false)} />}

      <ConfirmDialog
        isOpen={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          doReset();
        }}
        title={`Reset 2FA for ${user.name}?`}
        description="This removes their authenticator and recovery codes. If 2FA is required they must set it up again at their next sign-in. Use this when they've lost their device."
        confirmLabel="Reset 2FA"
        tone="danger"
      />
    </>
  );
}

function UserProfileModal({ user, onClose }: { user: StaffUser; onClose: () => void }) {
  const query = useUserProfile(user.id);
  const save = useUpdateUserProfile(user.id);
  const [values, setValues] = useState<ProfileFormValues>({ ...EMPTY_PROFILE_FORM });
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (query.data) setValues(profileToForm(query.data.profile));
  }, [query.data]);

  function onChange(key: ProfileFieldKey, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
    if (formError) setFormError(null);
  }

  function submit() {
    // HR can save partial profiles: validate the format of whatever is filled in.
    const keys = [...STEP_FIELDS.personal, ...STEP_FIELDS.contact, ...STEP_FIELDS.work];
    const found = validateFields(values, keys);
    for (const k of keys) if (values[k].trim() === "") delete found[k];
    Object.assign(found, validateFields(values, EXTRA_FIELDS));
    if (Object.keys(found).length > 0) {
      setErrors(found);
      setFormError("Please fix the highlighted fields.");
      return;
    }
    save.mutate(formToInput(values, { includeCode: true }), {
      onSuccess: () => {
        toast.success(`Profile saved for ${user.name}`);
        onClose();
      },
      onError: (err) => {
        if (isApiError(err)) setErrors(serverFieldErrors(err.details));
        setFormError(friendlyError(err, "Couldn't save the profile."));
      },
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`${user.name}'s profile`}
      description={user.email}
      className="sm:max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending} disabled={query.isPending || query.isError}>
            Save profile
          </Button>
        </>
      }
    >
      {query.isPending ? (
        <div className="flex justify-center py-10">
          <ResinSpinner size="md" />
        </div>
      ) : query.isError ? (
        <p role="alert" className="text-sm text-danger">
          {friendlyError(query.error, "Couldn't load this profile.")}
        </p>
      ) : (
        <div className="space-y-6">
          <CompletionMeter value={query.data.completion} />
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold text-text">Personal</legend>
            <PersonalFields values={values} errors={errors} onChange={onChange} />
          </fieldset>
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold text-text">Emergency contact</legend>
            <ContactFields values={values} errors={errors} onChange={onChange} />
          </fieldset>
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold text-text">Work</legend>
            <WorkFields values={values} errors={errors} onChange={onChange} employeeCodeEditable />
          </fieldset>
          <MoreAboutYouFields values={values} errors={errors} onChange={onChange} />
          {formError && (
            <p role="alert" className="rounded-lg border border-danger/20 bg-danger/10 p-3 text-sm font-medium text-danger">
              {formError}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
