import { useState } from "react";
import { Users, CheckCircle2, Bot, Trophy, Filter, AlertCircle, RefreshCw } from "lucide-react";
import { useEmployeeKPIs } from "../hooks/useTasks.ts";
import { useTeams } from "../hooks/useTeams.ts";
import { useAnalytics } from "../hooks/useAnalytics.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { RoleBadge } from "../components/shared/StatusBadge.tsx";
import dayjs from "dayjs";

export default function SuperAdminDashboard() {
  usePageTitle("Executive Overview");

  const [teamFilter, setTeamFilter] = useState<string>("");
  const teamsQuery = useTeams();
  const kpisQuery = useEmployeeKPIs(teamFilter || undefined);
  const analyticsQuery = useAnalytics({
    from: dayjs().subtract(6, "day").startOf("day").toISOString(),
    to: dayjs().endOf("day").toISOString(),
  });

  const workforce = kpisQuery.data?.workforce;
  const funnel = kpisQuery.data?.leadFunnel ?? [];
  const kpis = [...(kpisQuery.data?.employeeKpis ?? [])].sort(
    (a, b) => b.completionRate - a.completionRate || b.conversionRate - a.conversionRate,
  );
  const totalWorkforce = workforce?.totalActive ?? kpis.length;
  const funnelEmpty = funnel.length === 0 || funnel.every((f) => f.count === 0);

  if (kpisQuery.isPending && analyticsQuery.isPending) {
    return (
      <div className="w-full flex flex-col gap-4" aria-busy="true" aria-label="Loading executive dashboard">
        <div className="space-y-1.5">
          <div className="h-6 w-60 rounded-lg bg-surface-muted animate-pulse" />
          <div className="h-3.5 w-96 max-w-full rounded bg-surface-muted animate-pulse" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="rounded-xl border border-border bg-surface p-4 space-y-2.5 animate-pulse">
              <div className="h-3 w-28 rounded bg-surface-muted" />
              <div className="h-7 w-20 rounded bg-surface-muted" />
              <div className="h-3 w-36 rounded bg-surface-muted" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-border bg-surface p-4 space-y-3 animate-pulse">
            <div className="h-4 w-36 rounded bg-surface-muted" />
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="space-y-1.5">
                <div className="h-3 w-24 rounded bg-surface-muted" />
                <div className="h-2 w-full rounded-full bg-surface-muted" />
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-border bg-surface p-4 space-y-3 animate-pulse">
            <div className="h-4 w-48 rounded bg-surface-muted" />
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="h-10 w-full rounded-lg bg-surface-muted" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const analytics = analyticsQuery.data;
  const aiRate = analytics ? Math.round(analytics.autoReplyRate * 100) : 0;
  const maxFunnel = Math.max(...funnel.map((f) => f.count), 1);

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-22 font-bold font-outfit text-text">Knowvya Executive Dashboard</h1>
          <p className="text-12 text-text-muted">
            Live workforce status, recruitment lead funnel, AI efficiency, and team performance leaderboard
          </p>
        </div>
        {(teamsQuery.data?.teams ?? []).length > 0 && (
          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            aria-label="Filter by team"
            className="h-9 px-3 rounded-xl border border-border bg-surface text-12 font-semibold text-text cursor-pointer self-start sm:self-auto"
          >
            <option value="">All Teams</option>
            {(teamsQuery.data?.teams ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {(kpisQuery.isError || analyticsQuery.isError) && (
        <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 flex items-center justify-between gap-3 text-red-600 dark:text-red-400">
          <div className="flex items-center gap-2 text-13 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>Failed to load some executive metrics.</span>
          </div>
          <button
            type="button"
            onClick={() => {
              void kpisQuery.refetch();
              void analyticsQuery.refetch();
            }}
            className="px-3 py-1 rounded-lg border border-red-500/40 hover:bg-red-500/10 text-12 font-bold cursor-pointer inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Top Row: Workforce & AI Efficiency */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-border bg-surface p-4 space-y-1">
          <div className="flex items-center justify-between text-text-muted text-11 font-semibold uppercase">
            <span>Active Workforce</span>
            <Users className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="text-24 font-bold font-outfit text-text">
            {workforce?.checkedIn ?? 0} <span className="text-13 font-normal text-text-muted">/ {totalWorkforce} in</span>
          </p>
          <p className="text-11 text-text-muted">
            {workforce?.checkedOut ?? 0} checked out · {workforce?.absent ?? 0} absent
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 space-y-1">
          <div className="flex items-center justify-between text-text-muted text-11 font-semibold uppercase">
            <span>AI Screening Rate</span>
            <Bot className="w-4 h-4 text-violet-500" />
          </div>
          <p className="text-24 font-bold font-outfit text-text">{aiRate}%</p>
          <p className="text-11 text-text-muted">
            {analytics?.autoReplies ?? 0} auto-screened · {analytics?.escalations ?? 0} transferred
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 space-y-1">
          <div className="flex items-center justify-between text-text-muted text-11 font-semibold uppercase">
            <span>People Messaged (7d)</span>
            <Filter className="w-4 h-4 text-sky-500" />
          </div>
          <p className="text-24 font-bold font-outfit text-text">
            {analytics?.peopleSummary?.messaged ?? analytics?.uniquePeople ?? 0}
          </p>
          <p className="text-11 text-text-muted">
            {analytics?.peopleSummary?.replied ?? 0} replied
          </p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 space-y-1">
          <div className="flex items-center justify-between text-text-muted text-11 font-semibold uppercase">
            <span>Placed Candidates</span>
            <CheckCircle2 className="w-4 h-4 text-teal" />
          </div>
          <p className="text-24 font-bold font-outfit text-emerald-600 dark:text-emerald-400">
            {funnel.find((f) => f.stage === "placed")?.count ?? 0}
          </p>
          <p className="text-11 text-text-muted">
            {funnel.find((f) => f.stage === "interview")?.count ?? 0} in interview stage
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Lead Pipeline Funnel */}
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <h2 className="text-14 font-bold font-outfit text-text">Lead Pipeline Funnel</h2>
          {funnelEmpty ? (
            <div className="p-6 rounded-xl border border-dashed border-border text-center text-12 text-text-muted">
              No candidates in the pipeline yet. Leads will populate here as they are screened.
            </div>
          ) : (
            <div className="space-y-2.5">
              {funnel.map((item) => {
                const pct = Math.round((item.count / maxFunnel) * 100);
                return (
                  <div key={item.stage} className="space-y-1">
                    <div className="flex items-center justify-between text-12">
                      <span className="font-medium capitalize text-text">{item.stage}</span>
                      <span className="font-bold font-outfit text-text tabular-nums">{item.count}</span>
                    </div>
                    <div className="h-2 rounded-full bg-surface-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${Math.max(item.count > 0 ? 6 : 0, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Task Completion & Conversion Leaderboard */}
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-14 font-bold font-outfit text-text flex items-center gap-1.5">
              <Trophy className="w-4 h-4 text-amber-500" />
              Team Performance Leaderboard
            </h2>
          </div>
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {kpis.slice(0, 12).map((emp) => (
              <div key={emp.userId} className="flex items-center justify-between gap-2 py-1.5 border-b border-border/50 last:border-0 text-12">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${emp.checkedIn && !emp.checkedOut ? "bg-emerald-500" : "bg-stone-400"}`} />
                  <span className="font-semibold text-text truncate">{emp.name}</span>
                  <RoleBadge role={emp.role} />
                </div>
                <div className="flex items-center gap-3 shrink-0 tabular-nums text-11 text-text-muted">
                  <span>Tasks: <strong className="text-text">{emp.completionRate}%</strong></span>
                  <span>Leads: <strong className="text-text">{emp.totalLeads}</strong></span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Placed: {emp.placedLeads}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Per-Team Rollups */}
      {(kpisQuery.data?.teamRollups ?? []).length > 0 && (
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <h2 className="text-14 font-bold font-outfit text-text">Per-Team Rollups</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-12">
              <thead className="border-b border-border text-11 uppercase text-text-muted">
                <tr>
                  <th className="py-2 pr-4">Team</th>
                  <th className="py-2 pr-4">Members</th>
                  <th className="py-2 pr-4">Checked In</th>
                  <th className="py-2 pr-4">Tasks Done</th>
                  <th className="py-2 pr-4">Overdue</th>
                  <th className="py-2">Lead Conversion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {(kpisQuery.data?.teamRollups ?? []).map((tr) => (
                  <tr key={tr.teamId} className="hover:bg-surface-muted/40">
                    <td className="py-2.5 pr-4 font-semibold text-text">
                      <span className="inline-flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: tr.color }} />
                        {tr.name}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 tabular-nums">{tr.memberCount}</td>
                    <td className="py-2.5 pr-4 tabular-nums">{tr.checkedIn}</td>
                    <td className="py-2.5 pr-4 tabular-nums">
                      {tr.completedTasks} / {tr.totalTasks}
                    </td>
                    <td className="py-2.5 pr-4 tabular-nums">
                      <span className={tr.overdueTasks > 0 ? "text-rose-500 font-semibold" : "text-text-muted"}>
                        {tr.overdueTasks}
                      </span>
                    </td>
                    <td className="py-2.5 tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                      {tr.conversionRate}% ({tr.placedLeads}/{tr.totalLeads})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
