import dayjs from "dayjs";
import type { LoginEvent, LoginFailureReason } from "../types/workforce.ts";

export const FAILURE_REASON_LABEL: Record<LoginFailureReason, string> = {
  invalid_credentials: "Wrong email or password",
  deactivated: "Account deactivated",
  mfa_failed: "2FA code rejected",
  mfa_required: "2FA code not provided",
  rate_limited: "Too many attempts",
};

export function failureReasonLabel(reason: LoginFailureReason | string | null | undefined): string {
  if (!reason) return "";
  return FAILURE_REASON_LABEL[reason as LoginFailureReason] ?? reason.replace(/_/g, " ");
}

/** 125 → "2h 5m", 45 → "45m", 0 → "0m". Null/NaN → "–". */
export function formatMinutes(total: number | null | undefined): string {
  if (total === null || total === undefined || !Number.isFinite(total)) return "–";
  const m = Math.max(0, Math.round(total));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/** "09:30" → "9:30 AM". Returns the input when it is not HH:mm. */
export function formatClock(hhmm: string | null | undefined): string {
  if (!hhmm) return "";
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  return dayjs().hour(Number(m[1])).minute(Number(m[2])).format("h:mm A");
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function downloadCsv(filename: string, rows: Array<Array<string | number | boolean | null | undefined>>): void {
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const LOGIN_EVENT_CSV_HEADER = [
  "Time",
  "User",
  "Email attempted",
  "Result",
  "Failure reason",
  "2FA used",
  "Device",
  "IP",
];

export function loginEventCsvRow(e: LoginEvent): Array<string | number | boolean> {
  return [
    dayjs(e.createdAt).format("YYYY-MM-DD HH:mm:ss"),
    e.userName ?? "",
    e.emailAttempted,
    e.success ? "Success" : "Failed",
    failureReasonLabel(e.failureReason),
    e.mfaUsed ? "Yes" : "No",
    e.deviceLabel ?? "",
    e.ip ?? "",
  ];
}
