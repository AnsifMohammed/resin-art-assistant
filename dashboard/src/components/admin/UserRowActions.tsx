import { useState } from "react";
import { Ban, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { isApiError } from "../../api/client.ts";
import { useAuth } from "../../hooks/useAuth.ts";
import { useBlockUser, useDeleteUser } from "../../hooks/useUsers.ts";
import { cn } from "../../lib/cn.ts";
import { formatRelative } from "../../lib/format.ts";
import type { StaffUser } from "../../types/index.ts";
import { Modal } from "../ui/Modal.tsx";

const REASON_MAX = 300;

/** Why the current user may not block/delete `target` (null = allowed). Server still enforces. */
function restriction(actor: { id?: string; role?: string } | null | undefined, target: StaffUser): string | null {
  if (!actor) return "Not signed in";
  if (actor.id === target.id) return "You can't do this to your own account";
  if (actor.role === "super_admin") return null;
  if (actor.role === "hr_manager") {
    return target.role === "super_admin" || target.role === "hr_manager"
      ? "HR managers can't manage Super Admins or other HR managers"
      : null;
  }
  return "You don't have permission to do this";
}

function errorMessage(err: unknown, fallback: string): string {
  if (isApiError(err)) {
    if (err.code === "CONFIRM_MISMATCH") return "The email you typed doesn't match this user's email.";
    return err.message || fallback;
  }
  return err instanceof Error ? err.message : fallback;
}

const btnBase =
  "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-semibold " +
  "transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50";

/** Red "Blocked" badge; the reason shows in a tooltip (and optionally as a subline). */
export function BlockedBadge({ user, showReason = true }: { user: StaffUser; showReason?: boolean }) {
  const reason = user.blockedReason?.trim();
  const when = user.blockedAt ? `Blocked ${formatRelative(user.blockedAt)}` : "Blocked";
  return (
    <div className="inline-flex flex-col items-end gap-0.5 text-right">
      <span
        title={reason ? `${when}. Reason: ${reason}` : when}
        className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-xs font-semibold text-red-700 dark:text-red-400"
      >
        <Ban className="h-3 w-3" aria-hidden />
        Blocked
      </span>
      {showReason && reason && (
        <span className="max-w-[16rem] truncate text-[11px] text-text-muted" title={reason}>
          {reason}
        </span>
      )}
    </div>
  );
}

/** Always-visible, text-labelled Block / Unblock and Delete buttons with their confirm modals. */
export function UserRowActions({ staff, className }: { staff: StaffUser; className?: string }) {
  const { user: me } = useAuth();
  const block = useBlockUser();
  const del = useDeleteUser();

  const [blockOpen, setBlockOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const blocked = !staff.active;
  const blockedBy = restriction(me, staff);
  const rowBusy = block.isPending && block.variables?.id === staff.id;

  const unblock = () => {
    block.mutate(
      { id: staff.id, active: true },
      {
        onSuccess: () =>
          toast.success(`${staff.name} unblocked`, { description: "They can sign in again." }),
        onError: (err) => toast.error("Couldn't unblock this user", { description: errorMessage(err, "Please try again.") }),
      },
    );
  };

  const confirmBlock = () => {
    const trimmed = reason.trim();
    block.mutate(
      { id: staff.id, active: false, reason: trimmed || undefined },
      {
        onSuccess: () => {
          toast.success(`${staff.name} blocked`, { description: "They have been signed out and can't log in until unblocked." });
          setBlockOpen(false);
          setReason("");
        },
        onError: (err) => {
          toast.error("Couldn't block this user", { description: errorMessage(err, "Please try again.") });
          setBlockOpen(false);
        },
      },
    );
  };

  const emailMatches = confirmEmail.trim().toLowerCase() === staff.email.toLowerCase();

  const confirmDelete = () => {
    setDeleteError(null);
    del.mutate(
      { id: staff.id, confirmEmail: confirmEmail.trim() },
      {
        onSuccess: () => {
          toast.success(`${staff.name} deleted`, { description: "Their access was removed. Task, attendance and audit history is kept." });
          setDeleteOpen(false);
          setConfirmEmail("");
        },
        onError: (err) => {
          const msg = errorMessage(err, "Couldn't delete this user.");
          setDeleteError(msg);
          toast.error("Couldn't delete this user", { description: msg });
        },
      },
    );
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {blocked ? (
        <button
          type="button"
          onClick={unblock}
          disabled={Boolean(blockedBy) || rowBusy}
          title={blockedBy ?? "Let this user sign in again"}
          className={cn(
            btnBase,
            "border-emerald-600/50 text-emerald-700 hover:bg-emerald-500/10 focus-visible:ring-emerald-500/40 dark:text-emerald-400",
          )}
        >
          <ShieldCheck className="h-4 w-4" aria-hidden />
          <span>{rowBusy ? "Unblocking..." : "Unblock"}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            setReason("");
            setBlockOpen(true);
          }}
          disabled={Boolean(blockedBy) || rowBusy}
          title={blockedBy ?? "Block this user from signing in"}
          className={cn(
            btnBase,
            "border-amber-500/70 text-amber-700 hover:bg-amber-500/10 focus-visible:ring-amber-500/40 dark:text-amber-400",
          )}
        >
          <Ban className="h-4 w-4" aria-hidden />
          <span>Block</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          setConfirmEmail("");
          setDeleteError(null);
          setDeleteOpen(true);
        }}
        disabled={Boolean(blockedBy)}
        title={blockedBy ?? "Delete this user"}
        className={cn(btnBase, "border-red-500/60 text-red-700 hover:bg-red-500/10 focus-visible:ring-red-500/40 dark:text-red-400")}
      >
        <Trash2 className="h-4 w-4" aria-hidden />
        <span>Delete</span>
      </button>

      {/* Block confirmation */}
      <Modal
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        title={`Block ${staff.name}?`}
        description="They will be signed out and cannot log in until unblocked."
        footer={
          <>
            <button
              type="button"
              onClick={() => setBlockOpen(false)}
              className="min-h-10 cursor-pointer rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-text hover:bg-surface-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmBlock}
              disabled={block.isPending}
              className="min-h-10 cursor-pointer rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-50"
            >
              {block.isPending ? "Blocking..." : "Block user"}
            </button>
          </>
        }
      >
        <label htmlFor={`block-reason-${staff.id}`} className="mb-1.5 block text-xs font-semibold text-text">
          Reason <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <textarea
          id={`block-reason-${staff.id}`}
          value={reason}
          maxLength={REASON_MAX}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          placeholder="e.g. Left the company, account compromised"
          className="w-full rounded-lg border border-border bg-surface-muted px-3 py-2 text-sm text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
        <p className="mt-1 text-right text-[11px] text-text-muted">
          {reason.length}/{REASON_MAX}
        </p>
      </Modal>

      {/* Delete confirmation */}
      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete ${staff.name}?`}
        description="This removes their access and hides them from all lists."
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleteOpen(false)}
              className="min-h-10 cursor-pointer rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-text hover:bg-surface-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDelete}
              disabled={!emailMatches || del.isPending}
              className="min-h-10 cursor-pointer rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {del.isPending ? "Deleting..." : "Delete user"}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-text-muted">
          <p>
            Their task, attendance and audit history is <strong className="text-text">kept</strong> for your records, but
            they can no longer sign in and won't appear in user lists.
          </p>
          <div>
            <label htmlFor={`delete-confirm-${staff.id}`} className="mb-1.5 block text-xs font-semibold text-text">
              Type <span className="font-mono">{staff.email}</span> to confirm
            </label>
            <input
              id={`delete-confirm-${staff.id}`}
              type="email"
              autoComplete="off"
              value={confirmEmail}
              onChange={(e) => {
                setConfirmEmail(e.target.value);
                if (deleteError) setDeleteError(null);
              }}
              placeholder={staff.email}
              className="w-full rounded-lg border border-border bg-surface-muted px-3 py-2 text-sm text-text focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-500/30"
            />
          </div>
          {deleteError && (
            <p role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 p-2.5 text-xs font-medium text-red-700 dark:text-red-400">
              {deleteError}
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
