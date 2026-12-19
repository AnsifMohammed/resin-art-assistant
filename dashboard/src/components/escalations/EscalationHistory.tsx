import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, HandHelping, History, Siren, UserCheck, UserMinus } from "lucide-react";
import { Spinner } from "../ui/Spinner.tsx";
import { useEscalationHistory } from "../../hooks/useEscalations.ts";
import { formatDateTime } from "../../lib/format.ts";
import type { EscalationHistoryAction, EscalationHistoryItem } from "../../types/index.ts";

const ACTION_META: Record<EscalationHistoryAction, { label: string; Icon: typeof History; tone: string }> = {
  escalation_created: { label: "Escalated", Icon: Siren, tone: "text-rose-500" },
  escalation_claimed: { label: "Picked up", Icon: HandHelping, tone: "text-primary" },
  escalation_assigned: { label: "Assigned", Icon: UserCheck, tone: "text-violet-500" },
  escalation_unassigned: { label: "Unassigned", Icon: UserMinus, tone: "text-amber-500" },
  conversation_resolved: { label: "Resolved", Icon: CheckCircle2, tone: "text-emerald-500" },
};

function actorLabel(item: EscalationHistoryItem): string {
  if (item.actorName) return item.actorName;
  if (item.actorType === "ai") return "AI";
  if (item.actorType === "system") return "System";
  return "Someone";
}

function HistoryRow({ item }: { item: EscalationHistoryItem }) {
  const meta = ACTION_META[item.action] ?? { label: item.action, Icon: History, tone: "text-text-muted" };
  const Icon = meta.Icon;
  const showTo = item.action === "escalation_assigned" || item.action === "escalation_claimed";
  return (
    <li className="flex gap-2.5">
      <span className={`mt-0.5 shrink-0 ${meta.tone}`}>
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-12 text-text">
          <span className="font-semibold">{meta.label}</span>
          <span className="text-text-muted"> by {actorLabel(item)}</span>
          {showTo && item.toUserName && (
            <span className="inline-flex items-center gap-0.5 text-text-muted">
              <ArrowRight className="mx-0.5 h-3 w-3" aria-hidden />
              <span className="font-medium text-text">{item.toUserName}</span>
            </span>
          )}
          {item.action === "escalation_unassigned" && item.fromUserName && (
            <span className="text-text-muted"> (from {item.fromUserName})</span>
          )}
        </p>
        {item.note && (
          <p className="mt-0.5 break-words rounded-md bg-surface-muted px-2 py-1 text-11 text-text [overflow-wrap:anywhere]">
            {item.note}
          </p>
        )}
        <p className="mt-0.5 text-10 text-text-muted">{formatDateTime(item.at)}</p>
      </div>
    </li>
  );
}

/** Small History button + popover with the escalation's assign/claim timeline. */
export function EscalationHistoryButton({ escalationId, buttonClassName }: { escalationId: string; buttonClassName: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const history = useEscalationHistory(escalationId, open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={buttonClassName}
        title="Escalation history"
      >
        <History className="h-3.5 w-3.5 shrink-0 text-text-muted" aria-hidden />
        <span className="hidden lg:inline">History</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-3 shadow-xl">
          <h3 className="mb-2 text-11 font-semibold uppercase tracking-wider text-text-muted">Escalation history</h3>
          {history.isPending ? (
            <div className="flex justify-center py-4">
              <Spinner label="Loading history" />
            </div>
          ) : history.isError ? (
            <p className="text-12 text-text-muted">
              {history.error.message}{" "}
              <button type="button" className="font-medium text-primary hover:underline cursor-pointer" onClick={() => void history.refetch()}>
                Retry
              </button>
            </p>
          ) : history.data.length === 0 ? (
            <p className="text-12 text-text-muted">No history yet.</p>
          ) : (
            <ol className="max-h-72 space-y-3 overflow-y-auto custom-scrollbar">
              {history.data.map((item) => (
                <HistoryRow key={item.id} item={item} />
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
