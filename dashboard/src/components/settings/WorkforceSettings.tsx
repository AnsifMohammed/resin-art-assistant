import { useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { isApiError } from "../../api/client.ts";
import {
  useAttendanceSettings,
  usePresenceSettings,
  useUpdateAttendanceSettings,
  useUpdatePresenceSettings,
} from "../../hooks/useWorkforceSettings.ts";
import { cn } from "../../lib/cn.ts";
import { formatClock } from "../../lib/workforce.ts";
import type { AttendanceSettings, PresenceSettings } from "../../types/workforce.ts";
import { Switch } from "../ui/Switch.tsx";

const DEFAULT_ATTENDANCE: AttendanceSettings = {
  autoAttendanceFromLogin: true,
  shiftStart: "09:30",
  lateGraceMinutes: 0,
  workingDays: [1, 2, 3, 4, 5, 6],
  timezone: "Asia/Kolkata",
};
const DEFAULT_PRESENCE: PresenceSettings = { enabled: true, idleMinutes: 5 };

/** 0 = Sunday, matching dayjs().day(). Displayed Monday first. */
const DAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
];

const cardClass = "rounded-2xl border border-border bg-surface p-6 space-y-5";
const inputClass =
  "rounded-lg border border-border bg-surface px-3 py-2 text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary";

function errMessage(err: unknown): string {
  return isApiError(err) ? err.message : "Something went wrong. Try again.";
}

/** "09:30" + 10 → "9:40 AM". */
function cutoffLabel(shiftStart: string, grace: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(shiftStart);
  if (!m) return formatClock(shiftStart);
  return dayjs().hour(Number(m[1])).minute(Number(m[2])).add(grace, "minute").format("h:mm A");
}

function sameDays(a: number[], b: number[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

export function AttendanceRulesCard() {
  const query = useAttendanceSettings();
  const save = useUpdateAttendanceSettings();
  const server = query.data ?? null;
  const [form, setForm] = useState<AttendanceSettings>(DEFAULT_ATTENDANCE);

  // Load server values into the form whenever they change (after load and after save).
  useEffect(() => {
    if (server) setForm({ ...DEFAULT_ATTENDANCE, ...server });
  }, [server]);

  const base = server ? { ...DEFAULT_ATTENDANCE, ...server } : DEFAULT_ATTENDANCE;
  const dirty =
    form.autoAttendanceFromLogin !== base.autoAttendanceFromLogin ||
    form.shiftStart !== base.shiftStart ||
    form.lateGraceMinutes !== base.lateGraceMinutes ||
    !sameDays(form.workingDays, base.workingDays);

  const validTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(form.shiftStart);
  const validGrace = Number.isInteger(form.lateGraceMinutes) && form.lateGraceMinutes >= 0 && form.lateGraceMinutes <= 120;
  const valid = validTime && validGrace && form.workingDays.length > 0;

  const preview = useMemo(() => {
    if (!form.autoAttendanceFromLogin) {
      return "Auto-attendance is off: signing in will not create attendance records.";
    }
    if (!validTime) return "Pick a valid cut-off time.";
    const cutoff = cutoffLabel(form.shiftStart, validGrace ? form.lateGraceMinutes : 0);
    return form.lateGraceMinutes > 0 && validGrace
      ? `Logging in after ${cutoff} (${formatClock(form.shiftStart)} + ${form.lateGraceMinutes} min grace) is marked Late.`
      : `Logging in after ${cutoff} is marked Late.`;
  }, [form.autoAttendanceFromLogin, form.shiftStart, form.lateGraceMinutes, validTime, validGrace]);

  function toggleDay(day: number) {
    setForm((f) => ({
      ...f,
      workingDays: f.workingDays.includes(day) ? f.workingDays.filter((d) => d !== day) : [...f.workingDays, day],
    }));
  }

  function onSave() {
    if (!valid) return;
    save.mutate(
      { ...form, workingDays: [...form.workingDays].sort((a, b) => a - b) },
      {
        onSuccess: () => toast.success("Attendance rules saved"),
        onError: (err) => toast.error("Couldn't save attendance rules", { description: errMessage(err) }),
      },
    );
  }

  return (
    <section className={cardClass} aria-labelledby="attendance-rules-title">
      <div className="border-b border-border pb-3">
        <h2 id="attendance-rules-title" className="font-outfit text-18 font-bold text-text">
          Attendance rules
        </h2>
        <p className="mt-0.5 text-13 text-text-muted">
          The first sign-in of the day marks an employee Present or Late automatically.
        </p>
      </div>

      {query.isLoading ? (
        <div className="h-32 animate-pulse rounded-xl bg-surface-muted" />
      ) : query.isError ? (
        <p className="text-13 text-danger">Couldn&apos;t load attendance rules. {errMessage(query.error)}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-13 font-semibold text-text">Auto-attendance from login</p>
              <p className="text-12 text-text-muted">Create today&apos;s attendance record on first sign-in.</p>
            </div>
            <Switch
              label="Auto-attendance from login"
              checked={form.autoAttendanceFromLogin}
              onChange={(v) => setForm((f) => ({ ...f, autoAttendanceFromLogin: v }))}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-12 font-semibold text-text-muted">Late cut-off time</span>
              <input
                type="time"
                value={form.shiftStart}
                onChange={(e) => setForm((f) => ({ ...f, shiftStart: e.target.value }))}
                className={cn(inputClass, "w-full", !validTime && "border-red-500")}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-12 font-semibold text-text-muted">Grace period (minutes, 0 to 120)</span>
              <input
                type="number"
                min={0}
                max={120}
                step={1}
                value={Number.isFinite(form.lateGraceMinutes) ? form.lateGraceMinutes : ""}
                onChange={(e) =>
                  setForm((f) => ({ ...f, lateGraceMinutes: e.target.value === "" ? NaN : Number(e.target.value) }))
                }
                className={cn(inputClass, "w-full", !validGrace && "border-red-500")}
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="text-12 font-semibold text-text-muted">Working days</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Working days">
              {DAYS.map((d) => {
                const on = form.workingDays.includes(d.value);
                return (
                  <button
                    key={d.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleDay(d.value)}
                    className={cn(
                      "min-w-12 rounded-full border px-3 py-1.5 text-12 font-semibold transition-colors cursor-pointer",
                      on
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-surface-muted text-text-muted hover:text-text",
                    )}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
            {form.workingDays.length === 0 && (
              <p className="text-11 font-medium text-red-600 dark:text-red-400">Select at least one working day.</p>
            )}
          </div>

          <p className="rounded-xl border border-border bg-surface-muted/60 px-3.5 py-2.5 text-13 text-text" aria-live="polite">
            {preview}
          </p>
          <p className="text-11 text-text-muted">Times use the business timezone ({form.timezone}).</p>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onSave}
              disabled={!dirty || !valid || save.isPending}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-13 font-semibold text-primary-foreground hover:brightness-105 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Save attendance rules
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function PresenceSettingsCard() {
  const query = usePresenceSettings();
  const save = useUpdatePresenceSettings();
  const server = query.data ?? null;
  const [form, setForm] = useState<PresenceSettings>(DEFAULT_PRESENCE);

  useEffect(() => {
    if (server) setForm({ ...DEFAULT_PRESENCE, ...server });
  }, [server]);

  const base = server ? { ...DEFAULT_PRESENCE, ...server } : DEFAULT_PRESENCE;
  const dirty = form.enabled !== base.enabled || form.idleMinutes !== base.idleMinutes;
  const valid = Number.isInteger(form.idleMinutes) && form.idleMinutes >= 1 && form.idleMinutes <= 60;

  function setMinutes(raw: string) {
    setForm((f) => ({ ...f, idleMinutes: raw === "" ? NaN : Number(raw) }));
  }

  function onSave() {
    if (!valid) return;
    save.mutate(form, {
      onSuccess: () => toast.success("Presence settings saved"),
      onError: (err) => toast.error("Couldn't save presence settings", { description: errMessage(err) }),
    });
  }

  return (
    <section className={cardClass} aria-labelledby="presence-title">
      <div className="border-b border-border pb-3">
        <h2 id="presence-title" className="font-outfit text-18 font-bold text-text">
          Presence
        </h2>
        <p className="mt-0.5 text-13 text-text-muted">
          Online, Idle and Offline status, based on a simple activity signal from the dashboard.
        </p>
      </div>

      {query.isLoading ? (
        <div className="h-24 animate-pulse rounded-xl bg-surface-muted" />
      ) : query.isError ? (
        <p className="text-13 text-danger">Couldn&apos;t load presence settings. {errMessage(query.error)}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-13 font-semibold text-text">Track presence</p>
              <p className="text-12 text-text-muted">Show who is online or idle to HR and team leads.</p>
            </div>
            <Switch
              label="Track presence"
              checked={form.enabled}
              onChange={(v) => setForm((f) => ({ ...f, enabled: v }))}
            />
          </div>

          <div className={cn("space-y-2", !form.enabled && "opacity-60")}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-12 font-semibold text-text-muted">Mark idle after (minutes)</span>
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                disabled={!form.enabled}
                value={Number.isFinite(form.idleMinutes) ? form.idleMinutes : ""}
                onChange={(e) => setMinutes(e.target.value)}
                aria-label="Idle after minutes"
                className={cn(inputClass, "w-20 text-center", !valid && "border-red-500")}
              />
            </div>
            <input
              type="range"
              min={1}
              max={60}
              step={1}
              disabled={!form.enabled}
              value={Number.isFinite(form.idleMinutes) ? Math.min(60, Math.max(1, form.idleMinutes)) : 1}
              onChange={(e) => setMinutes(e.target.value)}
              aria-label="Idle after minutes slider"
              className="w-full accent-[var(--color-primary,#10b981)]"
            />
            <p className="text-12 text-text-muted">
              {valid
                ? `A user shows as Idle after ${form.idleMinutes} minute${form.idleMinutes === 1 ? "" : "s"} without mouse, keyboard, touch or scroll activity.`
                : "Enter a value from 1 to 60."}
            </p>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onSave}
              disabled={!dirty || !valid || save.isPending}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-13 font-semibold text-primary-foreground hover:brightness-105 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Save presence settings
            </button>
          </div>
        </>
      )}
    </section>
  );
}
