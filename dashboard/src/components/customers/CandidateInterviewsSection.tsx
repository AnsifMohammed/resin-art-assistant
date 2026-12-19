import { useState } from "react";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Plus,
  Send,
  User,
  Video,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  useCancelInterview,
  useCreateInterview,
  useCustomerInterviews,
  useSendInterviewConfirmation,
  useUpdateInterview,
} from "../../hooks/useInterviews.ts";
import { useUsers } from "../../hooks/useUsers.ts";
import { formatDateTime } from "../../lib/format.ts";
import { Modal } from "../ui/Modal.tsx";
import type { InterviewItem, InterviewMode } from "../../types/index.ts";

function toIstDateInput(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const ist = new Date(d.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 10);
}

function toIstTimeInput(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "11:00";
  const ist = new Date(d.getTime() + 330 * 60_000);
  return ist.toISOString().slice(11, 16);
}

const STATUS_BADGE: Record<string, string> = {
  scheduled: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25",
  rescheduled: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25",
  completed: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  cancelled: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25",
};

export function InterviewFormModal({
  open,
  onClose,
  customerId,
  candidateName,
  defaultRole,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  customerId: string;
  candidateName: string;
  defaultRole?: string | null | undefined;
  editing?: InterviewItem | null | undefined;
}) {
  const usersQuery = useUsers();
  const createMut = useCreateInterview();
  const updateMut = useUpdateInterview();

  const [date, setDate] = useState(() =>
    editing
      ? toIstDateInput(editing.scheduledAt)
      : new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
  );
  const [time, setTime] = useState(() => (editing ? toIstTimeInput(editing.scheduledAt) : "11:00"));
  const [mode, setMode] = useState<InterviewMode>(editing?.mode ?? "online");
  const [locationOrLink, setLocationOrLink] = useState(editing?.locationOrLink ?? "");
  const [interviewerUserId, setInterviewerUserId] = useState(editing?.interviewerUserId ?? "");
  const [roleApplied, setRoleApplied] = useState(editing?.roleApplied ?? defaultRole ?? "");
  const [notes, setNotes] = useState(editing?.notes ?? "");

  const busy = createMut.isPending || updateMut.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!date || !time) {
      toast.error("Select interview date and time");
      return;
    }

    try {
      if (editing) {
        await updateMut.mutateAsync({
          id: editing.id,
          body: {
            date,
            time,
            mode,
            locationOrLink: locationOrLink.trim() || null,
            interviewerUserId: interviewerUserId || null,
            roleApplied: roleApplied.trim() || null,
            notes: notes.trim() || null,
          },
        });
        toast.success("Interview rescheduled", { description: `${date} at ${time} IST` });
      } else {
        await createMut.mutateAsync({
          customerId,
          date,
          time,
          mode,
          locationOrLink: locationOrLink.trim() || null,
          interviewerUserId: interviewerUserId || null,
          roleApplied: roleApplied.trim() || null,
          notes: notes.trim() || null,
        });
        toast.success("Interview scheduled", { description: `${date} at ${time} IST` });
      }
      onClose();
    } catch (err) {
      toast.error("Couldn't save interview", {
        description: err instanceof Error ? err.message : "Something went wrong",
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Reschedule Interview — ${candidateName}` : `Schedule Interview — ${candidateName}`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Date *</label>
            <input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Time (IST) *</label>
            <input
              type="time"
              required
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Mode</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as InterviewMode)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
            >
              <option value="online">Online (Video / Call)</option>
              <option value="onsite">Onsite (In-Office)</option>
            </select>
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Interviewer</label>
            <select
              value={interviewerUserId}
              onChange={(e) => setInterviewerUserId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
            >
              <option value="">Unassigned</option>
              {(usersQuery.data ?? [])
                .filter((u) => u.active)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-11 font-semibold text-text-muted mb-1">
            {mode === "online" ? "Meeting Link" : "Office Location"}
          </label>
          <input
            type="text"
            value={locationOrLink}
            onChange={(e) => setLocationOrLink(e.target.value)}
            placeholder={mode === "online" ? "https://meet.google.com/..." : "Knowvya Office, Race Course Rd"}
            className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
          />
        </div>

        <div>
          <label className="block text-11 font-semibold text-text-muted mb-1">Role Applied</label>
          <input
            type="text"
            value={roleApplied}
            onChange={(e) => setRoleApplied(e.target.value)}
            placeholder="e.g. Full Stack Developer"
            className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
          />
        </div>

        <div>
          <label className="block text-11 font-semibold text-text-muted mb-1">Notes</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Round details, panel notes..."
            className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
          >
            {busy ? "Saving…" : editing ? "Save Changes" : "Schedule Interview"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function CandidateInterviewsSection({
  customerId,
  candidateName,
  roleApplied,
}: {
  customerId: string;
  candidateName: string;
  roleApplied?: string | null | undefined;
}) {
  const interviewsQuery = useCustomerInterviews(customerId);
  const cancelMut = useCancelInterview();
  const confirmMut = useSendInterviewConfirmation();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InterviewItem | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const interviews = interviewsQuery.data ?? [];

  const handleSendConfirmation = async (iv: InterviewItem) => {
    setConfirmingId(iv.id);
    try {
      await confirmMut.mutateAsync({ id: iv.id });
      toast.success("Confirmation sent", {
        description: `Template message sent to ${candidateName}`,
      });
    } catch (err) {
      toast.error("Couldn't send confirmation", {
        description: err instanceof Error ? err.message : "Failed to send template",
      });
    } finally {
      setConfirmingId(null);
    }
  };

  const handleCancel = async (iv: InterviewItem) => {
    try {
      await cancelMut.mutateAsync({ id: iv.id });
      toast.info("Interview cancelled");
    } catch (err) {
      toast.error("Couldn't cancel interview", {
        description: err instanceof Error ? err.message : "Error cancelling interview",
      });
    }
  };

  return (
    <div className="space-y-2 p-3 rounded-lg border border-border bg-surface-muted/50">
      <div className="flex items-center justify-between gap-2">
        <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Interviews</p>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
          className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-11 font-semibold text-primary-text hover:bg-primary/20 cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>Schedule</span>
        </button>
      </div>

      {interviewsQuery.isPending ? (
        <p className="text-11 text-text-muted">Loading interviews…</p>
      ) : interviews.length === 0 ? (
        <p className="text-11 text-text-muted">No interviews scheduled yet.</p>
      ) : (
        <div className="space-y-2">
          {interviews.map((iv) => {
            const active = iv.status === "scheduled" || iv.status === "rescheduled";
            return (
              <div
                key={iv.id}
                className="rounded-lg border border-border bg-surface p-2.5 space-y-1.5 text-11"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 font-semibold text-text">
                    <Calendar className="w-3 h-3 text-primary" />
                    {formatDateTime(iv.scheduledAt)}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full border text-[10px] font-semibold capitalize ${STATUS_BADGE[iv.status] ?? ""}`}
                  >
                    {iv.status}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-muted">
                  <span className="inline-flex items-center gap-1">
                    {iv.mode === "online" ? <Video className="w-3 h-3" /> : <MapPin className="w-3 h-3" />}
                    {iv.mode === "online" ? "Online" : "Onsite"}
                  </span>
                  {iv.interviewer && (
                    <span className="inline-flex items-center gap-1">
                      <User className="w-3 h-3" />
                      {iv.interviewer.name}
                    </span>
                  )}
                  {iv.confirmationSentAt && (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      Confirmation sent
                    </span>
                  )}
                </div>

                {iv.locationOrLink && (
                  <p className="text-text-muted truncate" title={iv.locationOrLink}>
                    {iv.locationOrLink}
                  </p>
                )}

                {active && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/50">
                    <button
                      type="button"
                      disabled={confirmingId === iv.id}
                      onClick={() => void handleSendConfirmation(iv)}
                      className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-primary-foreground hover:opacity-90 cursor-pointer disabled:opacity-50"
                    >
                      {confirmingId === iv.id ? (
                        <Loader2 className="w-2.5 h-2.5 animate-spin" />
                      ) : (
                        <Send className="w-2.5 h-2.5" />
                      )}
                      <span>{iv.confirmationSentAt ? "Resend Confirmation" : "Send Confirmation"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(iv);
                        setModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-muted px-2 py-1 text-[10px] font-semibold text-text hover:bg-surface cursor-pointer"
                    >
                      <Clock className="w-2.5 h-2.5" />
                      <span>Reschedule</span>
                    </button>
                    <button
                      type="button"
                      disabled={cancelMut.isPending}
                      onClick={() => void handleCancel(iv)}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-2.5 h-2.5" />
                      <span>Cancel</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <InterviewFormModal
          key={editing?.id ?? "new"}
          open={modalOpen}
          onClose={() => {
            setModalOpen(false);
            setEditing(null);
          }}
          customerId={customerId}
          candidateName={candidateName}
          defaultRole={roleApplied}
          editing={editing}
        />
      )}
    </div>
  );
}
