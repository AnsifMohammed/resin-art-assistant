import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  MessageSquare,
  Send,
  User,
  Video,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useCancelInterview, useInterviews, useSendInterviewConfirmation } from "../../hooks/useInterviews.ts";
import { formatDateTime } from "../../lib/format.ts";
import { ChannelIcon } from "../shared/ChannelIcon.tsx";
import { InterviewFormModal } from "./CandidateInterviewsSection.tsx";
import type { InterviewItem } from "../../types/index.ts";

export function UpcomingInterviewsPanel({
  mineOnly = false,
  onSelectCandidateId,
}: {
  mineOnly?: boolean;
  onSelectCandidateId?: (customerId: string) => void;
}) {
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState<"upcoming" | "all">("upcoming");
  const query = useInterviews({
    status: statusFilter,
    ...(mineOnly ? { mine: "true" as const } : {}),
    limit: 50,
  });
  const cancelMut = useCancelInterview();
  const confirmMut = useSendInterviewConfirmation();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<InterviewItem | null>(null);

  const items = query.data?.interviews ?? [];

  const handleSendConfirmation = async (iv: InterviewItem) => {
    setConfirmingId(iv.id);
    try {
      await confirmMut.mutateAsync({ id: iv.id });
      toast.success("Confirmation sent", {
        description: `Template message sent to ${iv.candidate?.name || iv.candidate?.handleOrPhone || "candidate"}`,
      });
    } catch (err) {
      toast.error("Couldn't send confirmation", {
        description: err instanceof Error ? err.message : "Failed to send template",
      });
    } finally {
      setConfirmingId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto custom-scrollbar space-y-3 pr-1 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-15 font-bold font-outfit text-text flex items-center gap-2">
            <Calendar className="w-4 h-4 text-primary" />
            <span>{statusFilter === "upcoming" ? "Upcoming Interviews" : "All Interviews"}</span>
            <span className="px-2 py-0.5 rounded-full text-11 font-bold bg-primary/10 text-primary-text">
              {items.length}
            </span>
          </h2>
        </div>

        <div className="flex items-center rounded-lg border border-border bg-surface p-0.5 text-11 font-medium">
          <button
            type="button"
            onClick={() => setStatusFilter("upcoming")}
            className={`px-2.5 py-1 rounded-md cursor-pointer ${
              statusFilter === "upcoming"
                ? "bg-primary text-primary-foreground font-semibold"
                : "text-text-muted hover:text-text"
            }`}
          >
            Upcoming
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className={`px-2.5 py-1 rounded-md cursor-pointer ${
              statusFilter === "all"
                ? "bg-primary text-primary-foreground font-semibold"
                : "text-text-muted hover:text-text"
            }`}
          >
            All History
          </button>
        </div>
      </div>

      {query.isPending ? (
        <div className="p-8 text-center text-13 text-text-muted">Loading interviews…</div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center">
          <Calendar className="w-8 h-8 text-text-muted opacity-50 mx-auto mb-2" />
          <p className="text-14 font-semibold text-text">No interviews scheduled</p>
          <p className="text-12 text-text-muted mt-1">
            Open any candidate profile to schedule an online or onsite interview.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {items.map((iv) => {
            const active = iv.status === "scheduled" || iv.status === "rescheduled";
            const candidateName = iv.candidate?.name || iv.candidate?.handleOrPhone || "Candidate";
            return (
              <div
                key={iv.id}
                className="rounded-xl border border-border bg-surface p-4 space-y-3 flex flex-col justify-between shadow-2xs"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectCandidateId?.(iv.customerId)}
                        className="text-14 font-bold font-outfit text-text hover:text-primary truncate block text-left cursor-pointer"
                      >
                        {candidateName}
                      </button>
                      <div className="flex items-center gap-1.5 text-11 text-text-muted mt-0.5">
                        {iv.candidate && <ChannelIcon channel={iv.candidate.channel} size={11} />}
                        <span className="truncate">{iv.roleApplied || iv.candidate?.roleApplied || "Open Role"}</span>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold capitalize shrink-0 ${
                        iv.status === "scheduled"
                          ? "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25"
                          : iv.status === "rescheduled"
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25"
                            : iv.status === "completed"
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                              : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25"
                      }`}
                    >
                      {iv.status}
                    </span>
                  </div>

                  <div className="rounded-lg border border-border/60 bg-surface-muted/60 p-2.5 space-y-1 text-11">
                    <div className="flex items-center gap-1.5 font-semibold text-text">
                      <Calendar className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span>{formatDateTime(iv.scheduledAt)}</span>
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
                    </div>
                    {iv.locationOrLink && (
                      <p className="text-text-muted truncate" title={iv.locationOrLink}>
                        {iv.locationOrLink}
                      </p>
                    )}
                    {iv.confirmationSentAt && (
                      <p className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3 h-3" />
                        Confirmation sent
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-border/50">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {active && (
                      <>
                        <button
                          type="button"
                          disabled={confirmingId === iv.id}
                          onClick={() => void handleSendConfirmation(iv)}
                          className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90 cursor-pointer disabled:opacity-50"
                        >
                          {confirmingId === iv.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Send className="w-3 h-3" />
                          )}
                          <span>{iv.confirmationSentAt ? "Resend" : "Send Confirmation"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditing(iv)}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-muted px-2 py-1 text-[11px] font-semibold text-text hover:bg-surface cursor-pointer"
                        >
                          <Clock className="w-3 h-3" />
                          <span>Reschedule</span>
                        </button>
                        <button
                          type="button"
                          disabled={cancelMut.isPending}
                          onClick={() =>
                            cancelMut.mutate(
                              { id: iv.id },
                              {
                                onSuccess: () => toast.info("Interview cancelled"),
                                onError: (e) => toast.error("Failed to cancel", { description: e.message }),
                              },
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>Cancel</span>
                        </button>
                      </>
                    )}
                  </div>

                  {iv.candidate?.conversationId && (
                    <button
                      type="button"
                      onClick={() => navigate(`/inbox?c=${encodeURIComponent(iv.candidate!.conversationId!)}`)}
                      className="p-1.5 rounded-md bg-primary/10 text-primary-text hover:bg-primary/20 cursor-pointer"
                      title="Open conversation"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <InterviewFormModal
          key={editing.id}
          open={Boolean(editing)}
          onClose={() => setEditing(null)}
          customerId={editing.customerId}
          candidateName={editing.candidate?.name || editing.candidate?.handleOrPhone || "Candidate"}
          defaultRole={editing.roleApplied}
          editing={editing}
        />
      )}
    </div>
  );
}
