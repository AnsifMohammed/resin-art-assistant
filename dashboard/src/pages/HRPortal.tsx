import { useState } from "react";
import dayjs from "dayjs";
import { Clock, Download, LogIn, LogOut, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../hooks/useAuth.ts";
import { useAttendance, useCheckIn, useCheckOut, useHRStatus, useLoginHistory } from "../hooks/useHR.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { RoleBadge } from "../components/shared/StatusBadge.tsx";

const STATUS_STYLE: Record<string, string> = {
  present: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  late: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  half_day: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  absent: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
};

export default function HRPortal() {
  usePageTitle("HR Portal");
  const { role } = useAuth();
  const isHR = role === "super_admin" || role === "hr_manager";

  const [tab, setTab] = useState<"attendance" | "logins">("attendance");
  const [fromDate, setFromDate] = useState(() => dayjs().subtract(7, "day").format("YYYY-MM-DD"));
  const [toDate, setToDate] = useState(() => dayjs().format("YYYY-MM-DD"));

  const statusQuery = useHRStatus();
  const checkIn = useCheckIn();
  const checkOut = useCheckOut();
  const attendanceQuery = useAttendance({ from: fromDate, to: toDate });
  const loginHistoryQuery = useLoginHistory({ page: 1, limit: 30 }, isHR && tab === "logins");

  const records = attendanceQuery.data?.records ?? [];
  const sessions = loginHistoryQuery.data?.sessions ?? [];

  const attendanceAction = (
    !statusQuery.data?.checkedIn ? (
      <button
        type="button"
        disabled={checkIn.isPending}
        onClick={() =>
          checkIn.mutate(undefined, {
            onSuccess: () => toast.success("Checked in for today"),
            onError: (e) => toast.error(e instanceof Error ? e.message : "Check-in failed"),
          })
        }
        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-12 font-semibold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
      >
        <LogIn className="w-3.5 h-3.5" />
        Check In
      </button>
    ) : !statusQuery.data?.checkedOut ? (
      <button
        type="button"
        disabled={checkOut.isPending}
        onClick={() =>
          checkOut.mutate(undefined, {
            onSuccess: () => toast.success("Checked out for today"),
            onError: (e) => toast.error(e instanceof Error ? e.message : "Check-out failed"),
          })
        }
        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-12 font-semibold text-white hover:bg-amber-700 cursor-pointer disabled:opacity-50"
      >
        <LogOut className="w-3.5 h-3.5" />
        Check Out
      </button>
    ) : (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-12 font-semibold text-emerald-600 dark:text-emerald-400">
        <Clock className="w-3.5 h-3.5" />
        Shift Completed
      </span>
    )
  );

  const handleExportCSV = () => {
    const header = ["Date", "Employee", "Email", "Role", "Check In", "Check Out", "Hours", "Status"];
    const rows = records.map((r) => [
      r.workDate,
      r.userName ?? "",
      r.userEmail ?? "",
      r.userRole ?? "",
      r.checkInAt ? dayjs(r.checkInAt).format("HH:mm") : "",
      r.checkOutAt ? dayjs(r.checkOutAt).format("HH:mm") : "",
      r.totalHours ?? "",
      r.status,
    ]);
    const csv = [header, ...rows]
      .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance_${fromDate}_to_${toDate}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-22 font-bold font-outfit text-text">{isHR ? "HR Portal & Attendance" : "My Attendance"}</h1>
          <p className="text-12 text-text-muted">
            {isHR ? "Daily check-in roster, hours worked, and login audit trail" : "Your check-ins and hours worked"}
          </p>
        </div>

        {isHR && (
        <div className="flex items-center gap-2">
          {attendanceAction}

          <button
            type="button"
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-12 font-medium text-text hover:bg-surface-muted cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
        )}
      </div>

      {!isHR && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4">
          <div>
            <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Today</p>
            <p className="text-14 font-semibold text-text">{dayjs().format("dddd, DD MMM YYYY")}</p>
            <p className="mt-0.5 text-12 text-text-muted">
              {statusQuery.isPending
                ? "Loading today's status…"
                : !statusQuery.data?.checkedIn
                  ? "Not checked in yet"
                  : statusQuery.data.checkedOut
                    ? `Shift completed${
                        statusQuery.data.record?.totalHours != null ? ` · ${statusQuery.data.record.totalHours}h worked` : ""
                      }`
                    : `Checked in${
                        statusQuery.data.record?.checkInAt
                          ? ` at ${dayjs(statusQuery.data.record.checkInAt).format("hh:mm A")}`
                          : ""
                      } · currently working`}
            </p>
          </div>
          {attendanceAction}
        </div>
      )}

      {/* Tabs + Date Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {isHR ? (
        <div className="flex items-center rounded-lg border border-border bg-surface p-0.5 text-12 font-medium">
          <button
            type="button"
            onClick={() => setTab("attendance")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md cursor-pointer ${
              tab === "attendance" ? "bg-primary text-primary-foreground font-semibold" : "text-text-muted hover:text-text"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Attendance Roster
          </button>
          {isHR && (
            <button
              type="button"
              onClick={() => setTab("logins")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md cursor-pointer ${
                tab === "logins" ? "bg-primary text-primary-foreground font-semibold" : "text-text-muted hover:text-text"
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Login Audit
            </button>
          )}
        </div>
        ) : (
          <p className="text-13 font-semibold text-text">Attendance history</p>
        )}

        {tab === "attendance" && (
          <div className="flex items-center gap-2 text-12">
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-lg border border-border bg-surface px-2.5 py-1 text-text"
            />
            <span className="text-text-muted">to</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-lg border border-border bg-surface px-2.5 py-1 text-text"
            />
          </div>
        )}
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-surface overflow-hidden">
        {tab === "attendance" ? (
          <div className="overflow-x-auto">
            <table className={`w-full text-left text-12 ${isHR ? "" : "min-w-[480px] whitespace-nowrap"}`}>
              <thead className="bg-surface-muted/70 text-text-muted border-b border-border">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  {isHR && <th className="px-4 py-2.5 font-semibold">Employee</th>}
                  {isHR && <th className="px-4 py-2.5 font-semibold">Role</th>}
                  <th className="px-4 py-2.5 font-semibold">Check In</th>
                  <th className="px-4 py-2.5 font-semibold">Check Out</th>
                  <th className="px-4 py-2.5 font-semibold">Hours</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {records.length === 0 ? (
                  <tr>
                    <td colSpan={isHR ? 7 : 5} className="px-4 py-8 text-center text-text-muted">
                      No attendance records for this range.
                    </td>
                  </tr>
                ) : (
                  records.map((r) => (
                    <tr key={r.id} className="hover:bg-surface-muted/40">
                      <td className="px-4 py-2.5 font-medium text-text">{r.workDate}</td>
                      {isHR && (
                        <td className="px-4 py-2.5">
                          <p className="font-semibold text-text">{r.userName}</p>
                          <p className="text-10 text-text-muted">{r.userEmail}</p>
                        </td>
                      )}
                      {isHR && (
                        <td className="px-4 py-2.5">
                          <RoleBadge role={r.userRole ?? "employee"} />
                        </td>
                      )}
                      <td className="px-4 py-2.5 tabular-nums text-text">
                        {r.checkInAt ? dayjs(r.checkInAt).format("hh:mm A") : "—"}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-text">
                        {r.checkOutAt ? dayjs(r.checkOutAt).format("hh:mm A") : "—"}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums font-medium text-text">
                        {r.totalHours !== null ? `${r.totalHours}h` : "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        {r.checkOutAt && (r.totalHours ?? 0) < 0.02 ? (
                          <span className="inline-flex rounded-full px-2 py-0.5 text-10 font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-400">
                            Invalid / too short
                          </span>
                        ) : (
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-10 font-semibold capitalize ${
                              STATUS_STYLE[r.status] ?? "bg-surface-muted text-text-muted"
                            }`}
                          >
                            {r.status.replace("_", " ")}
                            {r.status === "late" && r.lateByMinutes ? ` by ${r.lateByMinutes} min` : ""}
                          </span>
                        )}
                        {r.source && (
                          <span className="ml-1.5 text-10 text-text-muted">{r.source === "login" ? "Login" : "Manual"}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-12">
              <thead className="bg-surface-muted/70 text-text-muted border-b border-border">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Employee</th>
                  <th className="px-4 py-2.5 font-semibold">Role</th>
                  <th className="px-4 py-2.5 font-semibold">Login Time</th>
                  <th className="px-4 py-2.5 font-semibold">Logout Time</th>
                  <th className="px-4 py-2.5 font-semibold">IP Address</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {sessions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-text-muted">
                      No login sessions recorded yet.
                    </td>
                  </tr>
                ) : (
                  sessions.map((s) => (
                    <tr key={s.id} className="hover:bg-surface-muted/40">
                      <td className="px-4 py-2.5">
                        <p className="font-semibold text-text">{s.userName}</p>
                        <p className="text-10 text-text-muted">{s.userEmail}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <RoleBadge role={s.userRole} />
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-text">
                        {dayjs(s.loginAt).format("DD MMM, hh:mm A")}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-text-muted">
                        {s.logoutAt ? dayjs(s.logoutAt).format("DD MMM, hh:mm A") : "Active"}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-11 text-text-muted">
                        {s.ipAddress || "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
