import dayjs from "dayjs";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ListChecks,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { usePresenceMap } from "../../hooks/usePresenceMap.ts";
import { cn } from "../../lib/cn.ts";
import { StatusBadgeDot } from "../presence/PresenceDot.tsx";
import { formatClock } from "../../lib/workforce.ts";
import type { AnalyticsResponse } from "../../types/index.ts";
import type { WorkforceLive } from "../../types/workforce.ts";

/** Attention thresholds for the chip. */
export const LATE_ATTENTION_COUNT = 3;
export const LATE_ATTENTION_RATE = 0.3;
export const FAILED_LOGIN_ATTENTION = 5;

export function workforceAttention(live: WorkforceLive): string[] {
  const reasons: string[] = [];
  const { late, total } = live.attendanceToday;
  if (late > 0 && (late >= LATE_ATTENTION_COUNT || (total > 0 && late / total >= LATE_ATTENTION_RATE))) {
    reasons.push(`${late} late today`);
  }
  if (live.failedLogins24h >= FAILED_LOGIN_ATTENTION) reasons.push(`${live.failedLogins24h} failed logins`);
  return reasons;
}

function Dot({ className }: { className: string }) {
  return <span className={cn("h-2 w-2 shrink-0 rounded-full", className)} aria-hidden />;
}

function MiniStat({
  icon,
  label,
  value,
  warn = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  warn?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border px-2.5 py-2 transition-colors",
        warn
          ? "border-rose-500/30 bg-rose-500/10"
          : "border-border/70 bg-surface",
      )}
    >
      <div className="flex items-center justify-between gap-1.5">
        <p
          className={cn(
            "truncate font-outfit text-15 font-bold leading-tight tabular-nums",
            warn ? "text-rose-600 dark:text-rose-400" : "text-text",
          )}
        >
          {value}
        </p>
        <span className={cn("shrink-0", warn ? "text-rose-500" : "text-text-muted")}>{icon}</span>
      </div>
      <p className="mt-0.5 truncate text-10 font-medium text-text-muted">{label}</p>
    </div>
  );
}

/** 7-day stacked mini bars: present (green) and late (amber). */
function LateSparkline({ trend }: { trend: WorkforceLive["lateTrend"] }) {
  if (trend.length === 0) return null;
  const max = Math.max(1, ...trend.map((d) => d.present + d.late));
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex h-9 items-end gap-1" role="img" aria-label="Present and late arrivals, last 7 days">
        {trend.map((d) => {
          const total = d.present + d.late;
          return (
            <div
              key={d.date}
              className="flex w-2.5 flex-col justify-end overflow-hidden rounded-sm bg-surface-muted"
              style={{ height: `${Math.max(14, (total / max) * 100)}%` }}
              title={`${dayjs(d.date).format("ddd D MMM")}: ${d.present} on time, ${d.late} late`}
            >
              {d.late > 0 && <div className="bg-amber-500" style={{ height: `${(d.late / Math.max(1, total)) * 100}%` }} />}
              {d.present > 0 && <div className="bg-emerald-500" style={{ height: `${(d.present / Math.max(1, total)) * 100}%` }} />}
            </div>
          );
        })}
      </div>
      <span className="text-[10px] font-medium text-text-muted">7d arrivals</span>
    </div>
  );
}

interface Props {
  live: WorkforceLive | undefined;
  workforce: AnalyticsResponse["workforce"] | null;
  taskSummary: AnalyticsResponse["taskSummary"] | null;
}

function TaskPanel({ taskSummary, onOpenTasks }: { taskSummary: NonNullable<Props["taskSummary"]>; onOpenTasks: () => void }) {
  const total = Math.max(0, taskSummary.total);
  const completed = Math.max(0, taskSummary.completed);
  const overdue = Math.max(0, taskSummary.overdue);
  const pending = Math.max(0, total - completed - overdue);
  const rate = Math.min(100, Math.max(0, Math.round(taskSummary.completionRate)));

  const donePct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const overduePct = total > 0 ? Math.round((overdue / total) * 100) : 0;
  const pendingPct = total > 0 ? Math.max(0, 100 - donePct - overduePct) : 0;

  return (
    <div className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border/70 bg-surface-muted/30 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ListChecks className="h-3.5 w-3.5 text-primary-text" aria-hidden />
          <span className="text-12 font-semibold text-text">Tasks Overview</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-10 font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {rate}% done
          </span>
          <button
            type="button"
            onClick={onOpenTasks}
            className="inline-flex items-center gap-0.5 text-11 font-semibold text-primary-text hover:underline cursor-pointer"
          >
            Tasks
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border border-border/70 bg-surface px-2.5 py-2">
          <p className="font-outfit text-18 font-bold leading-tight text-text tabular-nums">{total}</p>
          <p className="mt-0.5 text-10 font-medium text-text-muted">Total</p>
        </div>
        <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-2">
          <p className="font-outfit text-18 font-bold leading-tight text-emerald-600 dark:text-emerald-400 tabular-nums">{completed}</p>
          <p className="mt-0.5 text-10 font-medium text-emerald-700/80 dark:text-emerald-300/80">Done</p>
        </div>
        <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-2.5 py-2">
          <p className="font-outfit text-18 font-bold leading-tight text-rose-600 dark:text-rose-400 tabular-nums">{overdue}</p>
          <p className="mt-0.5 text-10 font-medium text-rose-700/80 dark:text-rose-300/80">Overdue</p>
        </div>
      </div>

      <div className="space-y-2.5 rounded-xl border border-border/60 bg-surface p-3">
        <div className="flex items-center justify-between text-11">
          <span className="font-medium text-text-muted">Completion breakdown</span>
          <span className="font-semibold text-text tabular-nums">{rate}% completion rate</span>
        </div>

        <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-muted">
          {donePct > 0 && <div className="h-full bg-emerald-500 transition-all" style={{ width: `${donePct}%` }} />}
          {pendingPct > 0 && <div className="h-full bg-sky-400/70 transition-all" style={{ width: `${pendingPct}%` }} />}
          {overduePct > 0 && <div className="h-full bg-rose-500 transition-all" style={{ width: `${overduePct}%` }} />}
        </div>

        <div className="grid grid-cols-3 gap-2 pt-0.5 text-11">
          <div className="flex items-center justify-between gap-1 rounded-lg bg-surface-muted/50 px-2 py-1">
            <span className="inline-flex items-center gap-1 text-text-muted">
              <Dot className="bg-emerald-500" />
              Done
            </span>
            <span className="font-semibold text-text tabular-nums">{donePct}%</span>
          </div>
          <div className="flex items-center justify-between gap-1 rounded-lg bg-surface-muted/50 px-2 py-1">
            <span className="inline-flex items-center gap-1 text-text-muted">
              <Dot className="bg-sky-400" />
              Open
            </span>
            <span className="font-semibold text-text tabular-nums">{pending}</span>
          </div>
          <div className="flex items-center justify-between gap-1 rounded-lg bg-surface-muted/50 px-2 py-1">
            <span className="inline-flex items-center gap-1 text-text-muted">
              <Dot className="bg-rose-500" />
              Late
            </span>
            <span className="font-semibold text-rose-600 dark:text-rose-400 tabular-nums">{overduePct}%</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Executive "Workforce & Tasks" card in a balanced 2-column grid layout:
 * Left panel = Live Workforce presence, attendance & security telemetry (drills to /login-activity).
 * Right panel = Tasks overview & completion breakdown (drills to /tasks).
 */
export function WorkforceLiveCard({ live, workforce, taskSummary }: Props) {
  const navigate = useNavigate();
  const { breakdown } = usePresenceMap();
  const goActivity = () => navigate("/login-activity");
  const goTasks = () => navigate("/tasks");

  if (!live) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl border border-border bg-surface p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary-text" aria-hidden />
            <h3 className="font-outfit text-14 font-bold text-text">Workforce &amp; Tasks</h3>
          </div>
          <button
            type="button"
            onClick={goActivity}
            className="inline-flex items-center gap-0.5 text-11 font-semibold text-primary-text hover:underline cursor-pointer"
          >
            Login activity
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 md:grid-cols-2">
          <div className="flex flex-col justify-between rounded-xl border border-border/70 bg-surface-muted/30 p-3.5">
            <span className="text-12 font-semibold text-text">Attendance Snapshot</span>
            {workforce ? (
              <div className="mt-2 grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3 text-center">
                  <p className="font-outfit text-20 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{workforce.checkedIn}</p>
                  <p className="text-11 font-medium text-text-muted">Checked In</p>
                </div>
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-center">
                  <p className="font-outfit text-20 font-bold text-amber-600 dark:text-amber-400 tabular-nums">{workforce.checkedOut}</p>
                  <p className="text-11 font-medium text-text-muted">Checked Out</p>
                </div>
                <div className="rounded-xl border border-zinc-500/20 bg-zinc-500/10 p-3 text-center">
                  <p className="font-outfit text-20 font-bold text-zinc-600 dark:text-zinc-400 tabular-nums">{workforce.absent}</p>
                  <p className="text-11 font-medium text-text-muted">Absent</p>
                </div>
              </div>
            ) : (
              <p className="py-6 text-center text-12 text-text-muted">No workforce data available</p>
            )}
          </div>
          {taskSummary ? (
            <TaskPanel taskSummary={taskSummary} onOpenTasks={goTasks} />
          ) : (
            <div className="flex items-center justify-center rounded-xl border border-border/70 bg-surface-muted/30 p-4">
              <p className="text-12 text-text-muted">No task data available</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  const att = live.attendanceToday;
  const attention = workforceAttention(live);
  const ratePct = Math.round(att.attendanceRate <= 1 ? att.attendanceRate * 100 : att.attendanceRate);
  const totalStaff = Math.max(1, att.total);
  const presentBarPct = Math.round((att.present / totalStaff) * 100);
  const lateBarPct = Math.round((att.late / totalStaff) * 100);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl border border-border bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-primary-text" aria-hidden />
          <h3 className="font-outfit text-14 font-bold text-text">Workforce &amp; Tasks</h3>
        </div>
        <div className="flex items-center gap-2">
          {attention.length > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-11 font-semibold text-amber-700 dark:text-amber-300"
              title="Needs attention"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden />
              {attention.join(" · ")}
            </span>
          )}
          <button
            type="button"
            onClick={goActivity}
            className="inline-flex items-center gap-0.5 text-11 font-semibold text-primary-text hover:underline cursor-pointer"
          >
            Login activity
            <ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 md:grid-cols-2">
        {/* Left Grid: Live Workforce & Attendance */}
        <div
          role="link"
          tabIndex={0}
          onClick={goActivity}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              goActivity();
            }
          }}
          aria-label="Workforce live. Open login activity"
          className="flex min-w-0 cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-border/70 bg-surface-muted/30 p-3.5 transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {/* Presence badges */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-12 font-semibold text-text">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden />
              Live Team Pulse
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-11">
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-surface px-2 py-0.5 font-semibold text-text">
                <Dot className="bg-emerald-500" />
                <span className="tabular-nums">{live.presence.online}</span>
                <span className="font-normal text-text-muted">Online</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/25 bg-surface px-2 py-0.5 font-semibold text-text">
                <Dot className="bg-amber-500" />
                <span className="tabular-nums">{live.presence.idle}</span>
                <span className="font-normal text-text-muted">Idle</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 font-semibold text-text">
                <Dot className="bg-zinc-400" />
                <span className="tabular-nums">{live.presence.offline}</span>
                <span className="font-normal text-text-muted">Offline</span>
              </span>
            </div>
          </div>

          {(breakdown.busy > 0 || breakdown.dnd > 0 || breakdown.brb > 0 || breakdown.away > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              {breakdown.busy > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 border border-rose-500/25 text-text-muted">
                  <StatusBadgeDot status="busy" size="xs" /> Busy: <strong className="text-text tabular-nums">{breakdown.busy}</strong>
                </span>
              )}
              {breakdown.dnd > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 border border-rose-500/25 text-text-muted">
                  <StatusBadgeDot status="dnd" size="xs" /> DND: <strong className="text-text tabular-nums">{breakdown.dnd}</strong>
                </span>
              )}
              {breakdown.brb > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 border border-amber-500/25 text-text-muted">
                  <StatusBadgeDot status="brb" size="xs" /> BRB: <strong className="text-text tabular-nums">{breakdown.brb}</strong>
                </span>
              )}
              {breakdown.away > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 border border-amber-500/25 text-text-muted">
                  <StatusBadgeDot status="away" size="xs" /> Away: <strong className="text-text tabular-nums">{breakdown.away}</strong>
                </span>
              )}
            </div>
          )}

          {/* Attendance card + 7d sparkline */}
          <div className="rounded-xl border border-border/60 bg-surface p-2.5">
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-baseline gap-2">
                  <span className="font-outfit text-20 font-bold leading-none text-text tabular-nums">{ratePct}%</span>
                  <span className="text-11 font-medium text-text-muted">
                    attendance ({att.present + att.late}/{att.total})
                  </span>
                </div>
                <p className="mt-1.5 text-11 text-text">
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{att.present}</span>{" "}
                  <span className="text-text-muted">present</span>
                  <span className="mx-1.5 text-text-muted">·</span>
                  <span className="font-bold text-amber-600 dark:text-amber-400 tabular-nums">{att.late}</span>{" "}
                  <span className="text-text-muted">late</span>
                  <span className="mx-1.5 text-text-muted">·</span>
                  <span className="font-bold text-text tabular-nums">{att.absent}</span>{" "}
                  <span className="text-text-muted">absent</span>
                </p>
              </div>
              <LateSparkline trend={live.lateTrend} />
            </div>
            <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
              {presentBarPct > 0 && <div className="h-full bg-emerald-500" style={{ width: `${presentBarPct}%` }} />}
              {lateBarPct > 0 && <div className="h-full bg-amber-500" style={{ width: `${lateBarPct}%` }} />}
            </div>
          </div>

          {/* 2x2 KPI Grid */}
          <div className="grid grid-cols-2 gap-2">
            <MiniStat
              icon={<Clock className="h-3.5 w-3.5" aria-hidden />}
              label="Avg first login"
              value={live.avgFirstLoginTime ? formatClock(live.avgFirstLoginTime) : "–"}
            />
            <MiniStat
              icon={<UserCheck className="h-3.5 w-3.5" aria-hidden />}
              label="Profiles complete"
              value={`${Math.round(live.profileCompletionAvg)}%`}
            />
            <MiniStat
              icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden />}
              label="2FA enabled"
              value={`${Math.round(live.mfaAdoption.percent)}%`}
            />
            <MiniStat
              icon={<ShieldAlert className="h-3.5 w-3.5" aria-hidden />}
              label="Failed logins 24h"
              value={String(live.failedLogins24h)}
              warn={live.failedLogins24h >= FAILED_LOGIN_ATTENTION}
            />
          </div>

          {live.topLate.length > 0 && (
            <p
              className="truncate rounded-lg bg-amber-500/8 px-2.5 py-1 text-11 text-text-muted"
              title={live.topLate.map((t) => `${t.name} (${t.lateCount})`).join(", ")}
            >
              <span className="font-semibold text-amber-700 dark:text-amber-300">Most late:</span>{" "}
              {live.topLate.map((t) => `${t.name} (${t.lateCount})`).join(", ")}
            </p>
          )}
        </div>

        {/* Right Grid: Tasks Overview */}
        {taskSummary ? (
          <TaskPanel taskSummary={taskSummary} onOpenTasks={goTasks} />
        ) : (
          <div className="flex items-center justify-center rounded-xl border border-border/70 bg-surface-muted/30 p-4">
            <p className="text-12 text-text-muted">No task data</p>
          </div>
        )}
      </div>
    </div>
  );
}
