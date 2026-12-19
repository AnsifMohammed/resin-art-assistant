import { useState } from "react";
import dayjs from "dayjs";
import { ChevronDown, Clock, LogIn } from "lucide-react";
import { useMyLoginEvents } from "../../hooks/useLoginEvents.ts";
import { cn } from "../../lib/cn.ts";
import { failureReasonLabel } from "../../lib/workforce.ts";

/**
 * Compact strip for the employee landing page: today's first sign-in, an attendance chip,
 * and an expandable "My recent logins" list (time, device, IP). Renders nothing until data arrives
 * or if the backend does not support it yet.
 */
export function SignInTodayCard({ className }: { className?: string }) {
  const query = useMyLoginEvents();
  const [open, setOpen] = useState(false);
  const data = query.data;
  if (!data) return null;

  const att = data.attendanceToday;
  const first = data.firstLoginToday;
  const late = att?.status === "late";
  const lateBy = att?.lateByMinutes ?? 0;

  let chip: { label: string; className: string } | null = null;
  if (att) {
    if (late) {
      chip = {
        label: lateBy > 0 ? `Late by ${lateBy} min` : "Late",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      };
    } else if (att.status === "present") {
      chip = { label: "Present", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };
    } else {
      chip = { label: att.status.replace("_", " "), className: "bg-surface-muted text-text-muted capitalize" };
    }
  }

  return (
    <div className={cn("border-b border-border bg-surface", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:px-4">
        <span className="inline-flex items-center gap-1.5 text-12 font-semibold text-text">
          <LogIn className="h-3.5 w-3.5 text-primary" aria-hidden />
          {first ? `Signed in today at ${dayjs(first).format("h:mm A")}` : "No sign-in recorded today"}
        </span>
        {chip && (
          <span className={cn("rounded-full px-2 py-0.5 text-11 font-semibold", chip.className)}>{chip.label}</span>
        )}
        {att?.source && (
          <span className="text-11 text-text-muted">{att.source === "login" ? "Marked from login" : "Marked manually"}</span>
        )}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-11 font-medium text-text-muted hover:bg-surface-muted hover:text-text cursor-pointer"
        >
          <Clock className="h-3.5 w-3.5" aria-hidden />
          My recent logins
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>

      {open && (
        <ul className="max-h-56 divide-y divide-border/60 overflow-y-auto border-t border-border/60 bg-surface-muted/30 px-3 sm:px-4">
          {data.events.length === 0 ? (
            <li className="py-3 text-12 text-text-muted">No sign-ins recorded yet.</li>
          ) : (
            data.events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-12">
                <span className="w-36 shrink-0 tabular-nums text-text">{dayjs(e.createdAt).format("D MMM, h:mm A")}</span>
                <span className="min-w-0 flex-1 truncate text-text-muted">{e.deviceLabel ?? "Unknown device"}</span>
                <span className="font-mono text-11 text-text-muted">{e.ip ?? "–"}</span>
                {!e.success && (
                  <span className="rounded-full bg-rose-500/10 px-2 py-0.5 text-10 font-semibold text-rose-600 dark:text-rose-400">
                    Failed{e.failureReason ? `: ${failureReasonLabel(e.failureReason)}` : ""}
                  </span>
                )}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
