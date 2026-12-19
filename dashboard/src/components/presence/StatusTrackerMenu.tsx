import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import {
  BellOff,
  Check,
  ChevronDown,
  Clock,
  KeyRound,
  LogOut as LogOutIcon,
  RotateCcw,
  Smile,
  UserCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../../context/AuthContext.tsx";
import { useTheme } from "../../context/ThemeContext.tsx";
import { useMyStatus } from "../../hooks/useMyStatus.ts";
import { cn } from "../../lib/cn.ts";
import type { EffectivePresenceStatus, ManualStatus } from "../../types/workforce.ts";
import { Avatar } from "../shared/Avatar.tsx";
import { RoleBadge } from "../shared/StatusBadge.tsx";
import { EFFECTIVE_STATUS_LABEL, StatusBadgeDot } from "./PresenceDot.tsx";

export interface StatusOptionMeta {
  value: ManualStatus;
  label: string;
  hint?: string;
}

export const MANUAL_STATUS_OPTIONS: StatusOptionMeta[] = [
  { value: "available", label: "Available" },
  { value: "busy", label: "Busy" },
  {
    value: "dnd",
    label: "Do not disturb",
    hint: "Suppresses popup toasts & push alerts (saved to notifications)",
  },
  { value: "brb", label: "Be right back" },
  { value: "away", label: "Appear away" },
  { value: "offline", label: "Appear offline" },
];

export type ClearAfterOption = "30m" | "1h" | "4h" | "today" | "week" | "never" | "custom";

const QUICK_EMOJIS = ["📅", "📞", "☕", "🔕", "🏠", "✨"];

/** Compute offset in ms (local - UTC) for an IANA timezone so "Today" ends at business midnight. */
function tzOffsetMs(instantMs: number, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(instantMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return asUtc - Math.floor(instantMs / 1000) * 1000;
  } catch {
    return 0;
  }
}

function localMidnightEndIso(now: Date, timeZone: string, addDays = 1): string {
  const localKey = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const nextUtc = Date.parse(`${localKey}T00:00:00Z`) + addDays * 24 * 3_600_000;
  let instant = nextUtc - tzOffsetMs(nextUtc, timeZone);
  instant = nextUtc - tzOffsetMs(instant, timeZone);
  return new Date(instant).toISOString();
}

export function resolveClearAfterIso(
  choice: ClearAfterOption,
  customValue: string,
  timeZone = "Asia/Kolkata",
): string | null {
  const now = new Date();
  switch (choice) {
    case "30m":
      return new Date(now.getTime() + 30 * 60_000).toISOString();
    case "1h":
      return new Date(now.getTime() + 60 * 60_000).toISOString();
    case "4h":
      return new Date(now.getTime() + 4 * 60 * 60_000).toISOString();
    case "today":
      return localMidnightEndIso(now, timeZone, 1);
    case "week": {
      const key = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);
      const dow = new Date(`${key}T00:00:00Z`).getUTCDay();
      const daysUntilNextMonday = dow === 0 ? 1 : 8 - dow;
      return localMidnightEndIso(now, timeZone, daysUntilNextMonday);
    }
    case "never":
      return null;
    case "custom": {
      if (!customValue) return null;
      const d = new Date(customValue);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
  }
}

interface StatusControlsProps {
  compact?: boolean;
  onActionDone?: () => void;
}

/** Shared interactive Teams-style status picker & message editor (used in TopBar & Mobile sheet). */
export function StatusControls({ compact = false, onActionDone }: StatusControlsProps) {
  const myStatus = useMyStatus();
  const data = myStatus.status;
  const tz = data?.timezone ?? "Asia/Kolkata";

  const [message, setMessage] = useState(data?.statusMessage ?? "");
  const [clearAfter, setClearAfter] = useState<ClearAfterOption>("today");
  const [customDate, setCustomDate] = useState(() => dayjs().add(2, "hour").format("YYYY-MM-DDTHH:mm"));
  const [emojiOpen, setEmojiOpen] = useState(false);

  useEffect(() => {
    setMessage(data?.statusMessage ?? "");
  }, [data?.statusMessage]);

  const effective: EffectivePresenceStatus = data?.effectiveStatus ?? "available";
  const manual = data?.manualStatus ?? null;

  const computeExpiryOrError = (): { ok: true; expiresAt: string | null } | { ok: false } => {
    if (clearAfter === "custom") {
      if (!customDate) {
        toast.error("Pick a date and time for custom expiry");
        return { ok: false };
      }
      const d = new Date(customDate);
      if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) {
        toast.error("Custom expiry must be in the future");
        return { ok: false };
      }
      if (d.getTime() - Date.now() > 30 * 24 * 60 * 60_000) {
        toast.error("Custom expiry must be within 30 days");
        return { ok: false };
      }
    }
    return { ok: true, expiresAt: resolveClearAfterIso(clearAfter, customDate, tz) };
  };

  const applyStatus = (nextStatus: ManualStatus | null, overrideMsg?: string) => {
    if (nextStatus === null) {
      myStatus.setStatus.mutate(
        { manualStatus: null, statusMessage: null, expiresAt: null },
        {
          onSuccess: () => {
            setMessage("");
            toast.success("Status reset to automatic");
            onActionDone?.();
          },
          onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to reset status"),
        },
      );
      return;
    }

    const exp = computeExpiryOrError();
    if (!exp.ok) return;

    const msgValue = (overrideMsg !== undefined ? overrideMsg : message).trim();
    myStatus.setStatus.mutate(
      {
        manualStatus: nextStatus,
        statusMessage: msgValue || null,
        expiresAt: exp.expiresAt,
      },
      {
        onSuccess: () => {
          toast.success(`Status set to ${EFFECTIVE_STATUS_LABEL[nextStatus]}`);
          onActionDone?.();
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : "Couldn't update status"),
      },
    );
  };

  const saveMessageOnly = () => {
    const targetStatus: ManualStatus = manual ?? "available";
    applyStatus(targetStatus, message);
  };

  return (
    <div className="space-y-2.5">
      {/* Current status pill */}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-muted/60 px-2.5 py-1.5 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <StatusBadgeDot status={effective} size="sm" />
          <span className="font-semibold text-text truncate">{EFFECTIVE_STATUS_LABEL[effective]}</span>
        </div>
        {data?.expiresAt && (
          <span className="shrink-0 text-[10px] text-text-muted">
            until {dayjs(data.expiresAt).format("h:mm A")}
          </span>
        )}
      </div>

      {/* Status list */}
      <div className="space-y-0.5" role="group" aria-label="Availability status">
        {MANUAL_STATUS_OPTIONS.map((opt) => {
          const selected = manual === opt.value || (manual === null && effective === opt.value);
          return (
            <button
              key={opt.value}
              type="button"
              disabled={myStatus.setStatus.isPending}
              onClick={() => applyStatus(opt.value)}
              className={cn(
                "w-full flex items-start gap-2.5 px-2 py-1.5 rounded-lg text-left transition cursor-pointer",
                selected ? "bg-primary-soft/60 text-text" : "hover:bg-surface-muted text-text",
              )}
            >
              <StatusBadgeDot status={opt.value} size="sm" className="mt-1" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium leading-tight">{opt.label}</p>
                {opt.hint && !compact && (
                  <p className="mt-0.5 text-[10px] text-text-muted leading-snug">{opt.hint}</p>
                )}
              </div>
              {selected && <Check size={13} className="mt-0.5 shrink-0 text-primary-text" />}
            </button>
          );
        })}
      </div>

      {effective === "dnd" && (
        <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
          <BellOff size={13} className="mt-0.5 shrink-0" />
          <span>Do not disturb is active: popups &amp; push notifications are paused; alerts remain in your bell list.</span>
        </div>
      )}

      {/* Set status message */}
      <div className="rounded-lg border border-border bg-surface-muted/40 p-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="status-message-input" className="text-[11px] font-semibold text-text-muted">
            Set status message
          </label>
          <span className="text-[10px] text-text-muted tabular-nums">{message.length}/100</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={() => setEmojiOpen((v) => !v)}
              className="p-1.5 rounded-md border border-border bg-surface text-text-muted hover:text-text cursor-pointer"
              title="Insert emoji"
              aria-label="Insert emoji"
            >
              <Smile size={13} />
            </button>
            {emojiOpen && (
              <div className="absolute left-0 bottom-full mb-1 flex items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-lg z-50">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => {
                      setMessage((prev) => `${em} ${prev}`.slice(0, 100));
                      setEmojiOpen(false);
                    }}
                    className="p-1 rounded hover:bg-surface-muted text-xs cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>
            )}
          </div>
          <input
            id="status-message-input"
            type="text"
            maxLength={100}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                saveMessageOnly();
              }
            }}
            placeholder="e.g. In an interview until 3 PM"
            className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <Clock size={12} className="shrink-0 text-text-muted" aria-hidden />
          <label htmlFor="status-clear-after" className="text-[11px] text-text-muted shrink-0">
            Clear after
          </label>
          <select
            id="status-clear-after"
            value={clearAfter}
            onChange={(e) => setClearAfter(e.target.value as ClearAfterOption)}
            className="min-w-0 flex-1 rounded-md border border-border bg-surface px-1.5 py-1 text-[11px] text-text"
          >
            <option value="30m">30 minutes</option>
            <option value="1h">1 hour</option>
            <option value="4h">4 hours</option>
            <option value="today">Today (midnight)</option>
            <option value="week">This week</option>
            <option value="never">Don&apos;t clear</option>
            <option value="custom">Custom date &amp; time</option>
          </select>
        </div>

        {clearAfter === "custom" && (
          <input
            type="datetime-local"
            value={customDate}
            onChange={(e) => setCustomDate(e.target.value)}
            aria-label="Custom expiry date and time"
            className="w-full rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-text"
          />
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            disabled={myStatus.setStatus.isPending}
            onClick={() => applyStatus(null)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-text-muted hover:text-text hover:bg-surface cursor-pointer"
          >
            <RotateCcw size={11} />
            <span>Reset status</span>
          </button>
          <button
            type="button"
            disabled={myStatus.setStatus.isPending}
            onClick={saveMessageOnly}
            className="px-2.5 py-1 rounded-md bg-primary text-primary-foreground text-[11px] font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** TopBar Avatar + live status pill + Teams-style dropdown (with theme & account actions). */
export function StatusTrackerMenu() {
  const navigate = useNavigate();
  const { user, role, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const myStatus = useMyStatus();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [open]);

  const effective: EffectivePresenceStatus = myStatus.status?.effectiveStatus ?? "available";
  const label = EFFECTIVE_STATUS_LABEL[effective];
  const statusMsg = myStatus.status?.statusMessage;
  const expiresAt = myStatus.status?.expiresAt;

  const triggerSummary = useMemo(() => {
    if (statusMsg) return `${label} · ${statusMsg}`;
    return label;
  }, [label, statusMsg]);

  const tooltipSummary = useMemo(() => {
    const parts = [label];
    if (statusMsg) parts.push(`"${statusMsg}"`);
    if (expiresAt) parts.push(`until ${dayjs(expiresAt).format("h:mm A")}`);
    return parts.join(" · ");
  }, [label, statusMsg, expiresAt]);

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Open status and profile menu (${tooltipSummary})`}
        title={tooltipSummary}
        className="flex items-center gap-1.5 sm:gap-2 p-0.5 sm:px-1.5 sm:py-1 rounded-full hover:bg-surface-muted transition cursor-pointer"
      >
        <div className="relative inline-flex shrink-0">
          <Avatar name={user?.name ?? "?"} size="sm" />
          <span className="absolute -bottom-0.5 -right-0.5">
            <StatusBadgeDot status={effective} size="sm" ring />
          </span>
        </div>
        <span className="hidden xl:inline-block max-w-[175px] truncate text-11 font-medium text-text-muted">
          {triggerSummary}
        </span>
        <ChevronDown size={14} className="text-text-muted hidden sm:inline shrink-0" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-4.5rem)] overflow-y-auto rounded-xl saba-card p-3 shadow-xl border border-border z-50 space-y-2.5"
        >
          {/* User info */}
          <div className="flex items-center gap-2.5 pb-2.5 border-b border-border">
            <div className="relative inline-flex shrink-0">
              <Avatar name={user?.name ?? "?"} size="md" />
              <span className="absolute -bottom-0.5 -right-0.5">
                <StatusBadgeDot status={effective} size="sm" ring />
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-sm text-text truncate">{user?.name}</p>
              {user?.email && <p className="text-xs text-text-muted truncate">{user.email}</p>}
            </div>
            {role && <RoleBadge role={role} />}
          </div>

          {/* Teams-style status picker & message */}
          <div className="pb-2.5 border-b border-border">
            <StatusControls />
          </div>

          {/* Theme Selector */}
          <div className="pb-2.5 border-b border-border">
            <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-1.5">Theme</p>
            <div className="grid grid-cols-3 gap-1">
              {(["light", "dark", "system"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  className={`capitalize px-2 py-1 rounded text-xs transition cursor-pointer ${
                    theme === t
                      ? "bg-surface-muted font-bold text-text border border-border"
                      : "text-text-muted hover:text-text"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {/* Account actions */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate("/profile");
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-text hover:bg-surface-muted transition cursor-pointer"
            >
              <UserCircle size={14} />
              <span>My profile &amp; security</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate("/change-password");
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-text hover:bg-surface-muted transition cursor-pointer"
            >
              <KeyRound size={14} />
              <span>Change password</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void logout();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-danger hover:bg-rose-500/10 transition cursor-pointer"
            >
              <LogOutIcon size={14} />
              <span>Log out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
