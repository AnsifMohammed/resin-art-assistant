import { useMemo, useState } from "react";
import dayjs from "dayjs";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  Laptop,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { listLoginEvents } from "../api/loginEvents.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { PresenceDot } from "../components/presence/PresenceDot.tsx";
import { Avatar } from "../components/shared/Avatar.tsx";
import { RoleBadge, StatusBadge } from "../components/shared/StatusBadge.tsx";
import { useLoginEvents, useLoginSummary } from "../hooks/useLoginEvents.ts";
import { usePresenceMap, usePresenceSummary } from "../hooks/usePresenceMap.ts";
import {
  LOGIN_EVENT_CSV_HEADER,
  downloadCsv,
  failureReasonLabel,
  formatMinutes,
  loginEventCsvRow,
} from "../lib/workforce.ts";
import type { LoginEvent, PresenceStatus } from "../types/workforce.ts";

const PAGE_SIZE = 25;
/** CSV export cap (rows), fetched client-side page by page with the active filters. */
const EXPORT_CAP = 1000;
const EXPORT_PAGE = 100;

type ResultFilter = "all" | "success" | "failed";

const STATUS_ORDER: Record<PresenceStatus, number> = { online: 0, idle: 1, offline: 2 };

const inputClass =
  "rounded-lg border border-border bg-surface px-2.5 py-1.5 text-12 text-text focus:outline-none focus:ring-2 focus:ring-primary";

function time(iso: string | null | undefined): string {
  return iso ? dayjs(iso).format("h:mm A") : "–";
}

function CountChip({ tone, label, count }: { tone: PresenceStatus; label: string; count: number }) {
  const dot = tone === "online" ? "bg-emerald-500" : tone === "idle" ? "bg-amber-500" : "bg-zinc-400";
  return (
    <div className="flex items-center gap-2 rounded-xl border border-border bg-surface-muted/60 px-3 py-2">
      <span className={`h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden />
      <span className="font-outfit text-20 font-bold leading-none text-text tabular-nums">{count}</span>
      <span className="text-12 text-text-muted">{label}</span>
    </div>
  );
}

export default function LoginActivity() {
  usePageTitle("Login Activity");

  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState(() => dayjs().subtract(6, "day").format("YYYY-MM-DD"));
  const [to, setTo] = useState(() => dayjs().format("YYYY-MM-DD"));
  const [result, setResult] = useState<ResultFilter>("all");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);

  const today = dayjs().format("YYYY-MM-DD");
  const presence = usePresenceMap();
  const summary = useLoginSummary();
  const activity = usePresenceSummary(today);

  const filters = useMemo(
    () => ({
      userId: userId || undefined,
      from: from ? dayjs(from).startOf("day").toISOString() : undefined,
      to: to ? dayjs(to).endOf("day").toISOString() : undefined,
      success: result === "all" ? undefined : result === "success",
    }),
    [userId, from, to, result],
  );
  const events = useLoginEvents({ ...filters, page, limit: PAGE_SIZE });
  const total = events.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const activityById = useMemo(() => {
    const m = new Map<string, { activeMinutes: number; idleMinutes: number }>();
    for (const u of activity.data?.users ?? []) m.set(u.userId, u);
    return m;
  }, [activity.data]);

  const sortedPeople = useMemo(
    () =>
      [...presence.users].sort(
        (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name),
      ),
    [presence.users],
  );

  const summaryUsers = useMemo(
    () =>
      [...(summary.data?.users ?? [])].sort(
        (a, b) =>
          Number(b.lateToday) - Number(a.lateToday) ||
          (STATUS_ORDER[presence.map.get(a.userId)?.status ?? "offline"] -
            STATUS_ORDER[presence.map.get(b.userId)?.status ?? "offline"]) ||
          a.name.localeCompare(b.name),
      ),
    [summary.data, presence.map],
  );

  function updateFilter<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      setPage(1);
    };
  }

  async function exportCsv() {
    setExporting(true);
    try {
      const rows: LoginEvent[] = [];
      let p = 1;
      let available = Infinity;
      while (rows.length < EXPORT_CAP && rows.length < available) {
        const res = await listLoginEvents({ ...filters, page: p, limit: EXPORT_PAGE });
        available = res.total;
        rows.push(...res.events);
        if (res.events.length === 0) break;
        p += 1;
      }
      const capped = rows.slice(0, EXPORT_CAP);
      downloadCsv(`login_activity_${from || "start"}_to_${to || "now"}.csv`, [
        LOGIN_EVENT_CSV_HEADER,
        ...capped.map(loginEventCsvRow),
      ]);
      toast.success(`Exported ${capped.length} event${capped.length === 1 ? "" : "s"}`, {
        description: available > EXPORT_CAP ? `Capped at the ${EXPORT_CAP} most recent rows.` : undefined,
      });
    } catch (e) {
      toast.error("Export failed", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setExporting(false);
    }
  }

  const counts = presence.counts;

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-outfit text-22 font-bold text-text">Login Activity</h1>
          <p className="text-12 text-text-muted">Who is online, who signed in late, and every sign-in attempt.</p>
        </div>
        <button
          type="button"
          onClick={() => {
            void presence.refetch();
            void summary.refetch();
            void events.refetch();
            void activity.refetch();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-12 font-medium text-text hover:bg-surface-muted cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Who's online */}
      <section className="rounded-2xl border border-border bg-surface p-4" aria-label="Who's online">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-outfit text-14 font-bold text-text">Who&apos;s online</h2>
          <div className="flex flex-wrap gap-2">
            <CountChip tone="online" label="Online" count={counts.online} />
            <CountChip tone="idle" label="Idle" count={counts.idle} />
            <CountChip tone="offline" label="Offline" count={counts.offline} />
          </div>
        </div>
        {(presence.breakdown.busy > 0 ||
          presence.breakdown.dnd > 0 ||
          presence.breakdown.brb > 0 ||
          presence.breakdown.away > 0) && (
          <div className="mt-2.5 flex flex-wrap gap-2 text-11 text-text-muted">
            {presence.breakdown.available > 0 && <span>Available: {presence.breakdown.available}</span>}
            {presence.breakdown.busy > 0 && <span className="text-rose-600 dark:text-rose-400">Busy: {presence.breakdown.busy}</span>}
            {presence.breakdown.dnd > 0 && <span className="text-rose-700 dark:text-rose-300 font-medium">DND: {presence.breakdown.dnd}</span>}
            {presence.breakdown.brb > 0 && <span className="text-amber-600 dark:text-amber-400">BRB: {presence.breakdown.brb}</span>}
            {presence.breakdown.away > 0 && <span className="text-amber-600 dark:text-amber-400">Away: {presence.breakdown.away}</span>}
          </div>
        )}
        {presence.isLoading ? (
          <p className="mt-3 text-12 text-text-muted">Loading…</p>
        ) : sortedPeople.length === 0 ? (
          <p className="mt-3 text-12 text-text-muted">No presence data yet.</p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {sortedPeople.map((p) => (
              <li
                key={p.userId}
                className="flex items-center gap-2 rounded-full border border-border bg-surface-muted/50 py-1 pl-1 pr-3"
              >
                <Avatar name={p.name} size="sm" />
                <div className="min-w-0">
                  <span className="block max-w-[10rem] truncate text-12 font-medium text-text">{p.name}</span>
                  {p.statusMessage && (p.effectiveStatus ?? p.status) !== "offline" && (
                    <span className="block max-w-[12rem] truncate text-[10px] text-text-muted">{p.statusMessage}</span>
                  )}
                </div>
                <PresenceDot presence={p} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Summary */}
      <section className="rounded-2xl border border-border bg-surface" aria-label="Today's summary">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="font-outfit text-14 font-bold text-text">Today</h2>
          <span className="text-11 text-text-muted">{dayjs().format("ddd, D MMM")}</span>
        </div>

        {summary.isLoading ? (
          <p className="p-4 text-12 text-text-muted">Loading…</p>
        ) : summary.isError ? (
          <p className="p-4 text-12 text-danger">Couldn&apos;t load the summary.</p>
        ) : summaryUsers.length === 0 ? (
          <p className="p-6 text-center text-12 text-text-muted">No users to show.</p>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-12">
                <thead className="border-b border-border bg-surface-muted/70 text-text-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Name</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Last login</th>
                    <th className="px-3 py-2.5 font-semibold">First login today</th>
                    <th className="px-3 py-2.5 font-semibold">Arrival</th>
                    <th className="px-3 py-2.5 font-semibold">Active today</th>
                    <th className="px-3 py-2.5 font-semibold">Idle today</th>
                    <th className="px-3 py-2.5 font-semibold">Failed 24h</th>
                    <th className="px-3 py-2.5 font-semibold">Device</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {summaryUsers.map((u) => {
                    const p = presence.map.get(u.userId);
                    const act = activityById.get(u.userId);
                    return (
                      <tr key={u.userId} className="hover:bg-surface-muted/40">
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <Avatar name={u.name} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-text">{u.name}</p>
                              <RoleBadge role={u.role} />
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {p ? <PresenceDot presence={p} showLabel /> : <span className="text-text-muted">–</span>}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-text-muted">
                          {u.lastLoginAt ? dayjs(u.lastLoginAt).format("D MMM, h:mm A") : "Never"}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-text">{time(u.firstLoginToday)}</td>
                        <td className="px-3 py-2.5">
                          <ArrivalBadge u={u} />
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-text">{formatMinutes(act?.activeMinutes)}</td>
                        <td className="px-3 py-2.5 tabular-nums text-text-muted">{formatMinutes(act?.idleMinutes)}</td>
                        <td className="px-3 py-2.5 tabular-nums">
                          {u.failed24h > 0 ? (
                            <span className="font-semibold text-rose-600 dark:text-rose-400">{u.failed24h}</span>
                          ) : (
                            <span className="text-text-muted">0</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {u.newDeviceToday ? <StatusBadge label="New device" tone="warning" size="sm" /> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="divide-y divide-border/60 md:hidden">
              {summaryUsers.map((u) => {
                const p = presence.map.get(u.userId);
                const act = activityById.get(u.userId);
                return (
                  <li key={u.userId} className="space-y-2 p-3.5">
                    <div className="flex items-center gap-2">
                      <Avatar name={u.name} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-13 font-semibold text-text">{u.name}</p>
                        <RoleBadge role={u.role} />
                      </div>
                      <PresenceDot presence={p} showLabel />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ArrivalBadge u={u} />
                      {u.newDeviceToday && <StatusBadge label="New device" tone="warning" size="sm" />}
                      {u.failed24h > 0 && <StatusBadge label={`${u.failed24h} failed (24h)`} tone="danger" size="sm" />}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-11">
                      <dt className="text-text-muted">First login today</dt>
                      <dd className="text-right tabular-nums text-text">{time(u.firstLoginToday)}</dd>
                      <dt className="text-text-muted">Last login</dt>
                      <dd className="text-right tabular-nums text-text">
                        {u.lastLoginAt ? dayjs(u.lastLoginAt).format("D MMM, h:mm A") : "Never"}
                      </dd>
                      <dt className="text-text-muted">Active today</dt>
                      <dd className="text-right tabular-nums text-text">{formatMinutes(act?.activeMinutes)}</dd>
                      <dt className="text-text-muted">Idle today</dt>
                      <dd className="text-right tabular-nums text-text">{formatMinutes(act?.idleMinutes)}</dd>
                    </dl>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {/* Events */}
      <section className="rounded-2xl border border-border bg-surface" aria-label="Login events">
        <div className="space-y-3 border-b border-border px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-outfit text-14 font-bold text-text">Sign-in events</h2>
            <button
              type="button"
              onClick={() => void exportCsv()}
              disabled={exporting || total === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-12 font-medium text-text hover:bg-surface-muted cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Export CSV
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by user"
              value={userId}
              onChange={(e) => updateFilter(setUserId)(e.target.value)}
              className={inputClass}
            >
              <option value="">All users</option>
              {[...(summary.data?.users ?? [])]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((u) => (
                  <option key={u.userId} value={u.userId}>
                    {u.name}
                  </option>
                ))}
            </select>
            <input
              type="date"
              aria-label="From date"
              value={from}
              max={to || undefined}
              onChange={(e) => updateFilter(setFrom)(e.target.value)}
              className={inputClass}
            />
            <span className="text-12 text-text-muted">to</span>
            <input
              type="date"
              aria-label="To date"
              value={to}
              min={from || undefined}
              onChange={(e) => updateFilter(setTo)(e.target.value)}
              className={inputClass}
            />
            <select
              aria-label="Filter by result"
              value={result}
              onChange={(e) => updateFilter(setResult)(e.target.value as ResultFilter)}
              className={inputClass}
            >
              <option value="all">All results</option>
              <option value="success">Successful</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <p className="flex items-start gap-1.5 text-11 text-text-muted">
            <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>
              CSV export includes the current filters and is limited to the {EXPORT_CAP.toLocaleString()} most recent
              matching events.
            </span>
          </p>
        </div>

        {events.isLoading ? (
          <p className="p-4 text-12 text-text-muted">Loading…</p>
        ) : events.isError ? (
          <p className="p-4 text-12 text-danger">Couldn&apos;t load login events.</p>
        ) : (events.data?.events.length ?? 0) === 0 ? (
          <p className="p-8 text-center text-12 text-text-muted">No sign-in events match these filters.</p>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-12">
                <thead className="border-b border-border bg-surface-muted/70 text-text-muted">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Time</th>
                    <th className="px-3 py-2.5 font-semibold">User</th>
                    <th className="px-3 py-2.5 font-semibold">Result</th>
                    <th className="px-3 py-2.5 font-semibold">Device</th>
                    <th className="px-3 py-2.5 font-semibold">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {events.data?.events.map((e) => (
                    <tr key={e.id} className="hover:bg-surface-muted/40">
                      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-text">
                        {dayjs(e.createdAt).format("D MMM, h:mm A")}
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-text">{e.userName ?? "Unknown user"}</p>
                        <p className="text-10 text-text-muted">{e.emailAttempted}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <ResultBadge e={e} />
                      </td>
                      <td className="px-3 py-2.5 text-text">{e.deviceLabel ?? "–"}</td>
                      <td className="px-3 py-2.5 font-mono text-11 text-text-muted">{e.ip ?? "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-border/60 md:hidden">
              {events.data?.events.map((e) => (
                <li key={e.id} className="space-y-1.5 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-13 font-semibold text-text">{e.userName ?? "Unknown user"}</p>
                      <p className="truncate text-10 text-text-muted">{e.emailAttempted}</p>
                    </div>
                    <ResultBadge e={e} />
                  </div>
                  <p className="text-11 tabular-nums text-text-muted">{dayjs(e.createdAt).format("D MMM, h:mm A")}</p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-11 text-text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Laptop className="h-3 w-3" aria-hidden />
                      {e.deviceLabel ?? "–"}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono">
                      <MonitorSmartphone className="h-3 w-3" aria-hidden />
                      {e.ip ?? "–"}
                    </span>
                  </p>
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-12 text-text-muted">
              <span>
                {total.toLocaleString()} event{total === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-md border border-border bg-surface p-1 hover:bg-surface-muted cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded-md border border-border bg-surface p-1 hover:bg-surface-muted cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function ArrivalBadge({ u }: { u: { firstLoginToday: string | null; lateToday: boolean; lateByMinutes: number | null } }) {
  if (!u.firstLoginToday) return <span className="text-text-muted">Not in yet</span>;
  if (u.lateToday) {
    return (
      <StatusBadge
        label={u.lateByMinutes ? `Late ${formatMinutes(u.lateByMinutes)}` : "Late"}
        tone="warning"
        size="sm"
      />
    );
  }
  return <StatusBadge label="On time" tone="success" size="sm" />;
}

function ResultBadge({ e }: { e: LoginEvent }) {
  if (e.success) {
    return <StatusBadge label={e.mfaUsed ? "Success · 2FA" : "Success"} tone="success" size="sm" />;
  }
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <StatusBadge label="Failed" tone="danger" size="sm" />
      {e.failureReason && (
        <span className="inline-flex items-center gap-1 text-10 text-rose-600 dark:text-rose-400">
          <AlertTriangle className="h-3 w-3" aria-hidden />
          {failureReasonLabel(e.failureReason)}
        </span>
      )}
    </span>
  );
}
