import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import dayjs from "dayjs";
import {
  Bot,
  MessageCircle,
  Clock,
  Bell,
  BellRing,
  BarChart3,
  Palette,
  CheckCircle2,
  AlertTriangle,
  Download,
  Moon,
  Sun,
  Monitor,
  ChevronDown,
  Info,
  RefreshCw,
  Users,
  User,
  Shield,
  ShieldCheck,
  ShieldOff,
  KeyRound,
  Eye,
  EyeOff,
} from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "../context/ThemeContext.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { InstagramIcon } from "../components/shared/InstagramIcon.tsx";
import { ConfirmDialog } from "../components/shared/ConfirmDialog.tsx";
import { StaffPerformanceCard } from "../components/analytics/StaffPerformanceCard.tsx";
import { EnableMfaModal } from "../components/auth/EnableMfaModal.tsx";
import { DisableMfaModal } from "../components/auth/DisableMfaModal.tsx";
import { usePause, useSettings, useUpdateSettings } from "../hooks/useSettings.ts";
import { updateSettings } from "../api/settings.ts";
import { useAnalytics } from "../hooks/useAnalytics.ts";
import { ApiError } from "../api/client.ts";
import { changePassword } from "../api/auth.ts";
import * as authApi from "../api/auth.ts";
import { updateMe } from "../api/users.ts";
import { formatDateTime, humanize } from "../lib/format.ts";
import type {
  AnalyticsResponse,
  AwayMessageSettings,
  BusinessHoursSettings,
  ChannelStatus,
  ChannelType,
  DigestSettings,
  SettingsPatchRequest,
  SettingsResponse,
  Weekday,
  WindowAlertSettings,
  WindowAlertThresholdMinutes,
} from "../types/index.ts";

type SettingsSection =
  | "automation"
  | "whatsapp"
  | "instagram"
  | "hours"
  | "window"
  | "digest"
  | "stats"
  | "team"
  | "appearance"
  | "account"
  | "security"
  | "business";

// ─── Form state (business hours, away message, window alerts) ─────────────────

interface SettingsForm {
  businessHours: BusinessHoursSettings;
  awayMessage: AwayMessageSettings;
  windowAlerts: WindowAlertSettings;
}

type FormKey = keyof SettingsForm;
const FORM_KEYS: FormKey[] = ["businessHours", "awayMessage", "windowAlerts"];

const WEEK: Array<{ key: Weekday; label: string }> = [
  { key: "mon", label: "Mon" },
  { key: "tue", label: "Tue" },
  { key: "wed", label: "Wed" },
  { key: "thu", label: "Thu" },
  { key: "fri", label: "Fri" },
  { key: "sat", label: "Sat" },
  { key: "sun", label: "Sun" },
];

/** Form values used only when the API response has no value for a section yet. */
const FORM_DEFAULTS: SettingsForm = {
  businessHours: { enabled: false, open: "09:00", close: "21:00", days: ["mon", "tue", "wed", "thu", "fri", "sat"] },
  awayMessage: { enabled: false, text: "" },
  windowAlerts: { enabled: false, thresholdMinutes: 120, target: "push" },
};

function formFrom(settings: SettingsResponse | undefined): SettingsForm {
  return {
    businessHours: settings?.businessHours ?? FORM_DEFAULTS.businessHours,
    awayMessage: settings?.awayMessage ?? FORM_DEFAULTS.awayMessage,
    windowAlerts: settings?.windowAlerts ?? FORM_DEFAULTS.windowAlerts,
  };
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const THRESHOLD_OPTIONS: Array<{ value: WindowAlertThresholdMinutes; label: string }> = [
  { value: 60, label: "1 hour remaining (Urgent)" },
  { value: 120, label: "2 hours remaining (Standard)" },
  { value: 240, label: "4 hours remaining (Early warning)" },
];

// ─── Channels ─────────────────────────────────────────────────────────────────

/** "Expires in 12 days" / "Expired" from tokenExpiresAt. */
function tokenExpiry(iso: string | null): { text: string; className: string; title?: string } {
  if (!iso) return { text: "No expiry set", className: "text-text-muted" };
  const ms = dayjs(iso).diff(dayjs());
  const title = formatDateTime(iso);
  if (ms <= 0) return { text: "Expired", className: "text-red-600 dark:text-red-400", title };
  const days = Math.ceil(ms / 86_400_000);
  const text = days === 1 ? "Expires in 1 day" : `Expires in ${days} days`;
  const className = days <= 7 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400";
  return { text, className, title };
}

interface ChannelPanelProps {
  type: ChannelType;
  channel: ChannelStatus | undefined;
  loading: boolean;
}

function ChannelPanel({ type, channel, loading }: ChannelPanelProps) {
  const isWa = type === "whatsapp";
  const Icon: ComponentType<{ className?: string }> = isWa ? MessageCircle : InstagramIcon;
  const title = isWa ? "WhatsApp Business Cloud" : "Instagram Messaging";
  const idLabel = isWa ? "Phone number ID" : "Account ID";
  const connected = Boolean(channel);
  const active = channel?.status === "active";
  const expiry = channel ? tokenExpiry(channel.tokenExpiresAt) : null;

  return (
    <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`p-2.5 rounded-xl ${
              !connected
                ? "bg-surface-muted text-text-muted"
                : isWa
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "bg-pink-500/10 text-pink-600 dark:text-pink-400"
            }`}
          >
            <Icon className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h2 className="text-18 font-bold font-outfit text-text">{title}</h2>
            <p className="text-12 text-text-muted truncate">
              {loading ? "Loading…" : channel ? channel.identifier : "Not connected"}
            </p>
          </div>
        </div>
        {!loading &&
          (!connected ? (
            <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-11 font-semibold bg-surface-muted text-text-muted border border-border">
              Not connected
            </span>
          ) : active ? (
            <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-11 font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> Connected
            </span>
          ) : (
            <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-11 font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400">
              {humanize(channel?.status ?? "")}
            </span>
          ))}
      </div>

      {channel ? (
        <div className="space-y-3 text-13">
          <div className="flex justify-between gap-3 py-2 border-b border-border/40">
            <span className="text-text-muted">{idLabel}:</span>
            <span className="font-semibold text-text tabular-nums truncate">{channel.identifier}</span>
          </div>
          <div className="flex justify-between gap-3 py-2 border-b border-border/40">
            <span className="text-text-muted">Status:</span>
            <span className="font-semibold text-text">{humanize(channel.status)}</span>
          </div>
          <div className="flex justify-between gap-3 py-2">
            <span className="text-text-muted">Access token:</span>
            <span className={`font-semibold ${expiry?.className ?? ""}`} title={expiry?.title}>
              {expiry?.text}
            </span>
          </div>
        </div>
      ) : (
        !loading && (
          <div className="p-4 rounded-xl border border-dashed border-border bg-surface-muted/50 text-13 text-text-muted">
            {isWa
              ? "No WhatsApp number is connected to this business yet. Incoming WhatsApp messages will appear here once it is."
              : "No Instagram account is connected to this business yet. Instagram DMs will appear here once it is."}
          </div>
        )
      )}
    </div>
  );
}

// ─── Message statistics ───────────────────────────────────────────────────────

interface StatRow {
  type: string;
  get: (d: AnalyticsResponse) => number | null;
}

const STAT_ROWS: StatRow[] = [
  { type: "Inbound Messages", get: (d) => d.messages.inbound },
  { type: "AI Auto-Replies", get: (d) => d.repliesBySender?.ai ?? null },
  { type: "Staff Replies", get: (d) => d.repliesBySender?.staff ?? null },
  { type: "Admin Replies", get: (d) => d.repliesBySender?.owner ?? null },
  { type: "Failed", get: (d) => d.delivery?.failed ?? null },
  { type: "Read Receipts", get: (d) => d.delivery?.read ?? null },
];

/** Today / this week (Mon start) / this month, computed once so query keys stay stable. */
function statRanges() {
  const now = dayjs();
  const to = now.toISOString();
  const weekStart = now.subtract((now.day() + 6) % 7, "day").startOf("day");
  return {
    today: { from: now.startOf("day").toISOString(), to },
    week: { from: weekStart.toISOString(), to },
    month: { from: now.startOf("month").toISOString(), to },
  };
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv(filename: string, rows: Array<Array<string | number>>): void {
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

// ─── Small UI pieces ──────────────────────────────────────────────────────────

function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <label className={`relative inline-flex items-center shrink-0 ${disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <div className="w-11 h-6 bg-border peer-focus-visible:ring-2 peer-focus-visible:ring-primary rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
    </label>
  );
}

/** Inline validation message for a PATCH /settings field (400 details path). */
function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <p className="mt-1 text-11 font-medium text-red-600 dark:text-red-400">{message}</p>;
}

/** Section that owns a validation path like "businessHours.close". */
const SECTION_FOR_KEY: Record<FormKey, SettingsSection> = {
  businessHours: "hours",
  awayMessage: "hours",
  windowAlerts: "window",
};

function SendingNote() {
  return (
    <p className="flex items-start gap-1.5 text-11 text-text-muted">
      <Info className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden />
      <span>Saved now — automatic sending starts when WhatsApp is connected.</span>
    </p>
  );
}

// ─── Nav definitions ──────────────────────────────────────────────────────────

interface NavItemDef {
  id: SettingsSection;
  label: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  description: string;
}

const ADMIN_NAV_ITEMS: NavItemDef[] = [
  { id: "automation", label: "AI Automation", icon: Bot, description: "Pause AI, manage channels" },
  { id: "business", label: "Business Info", icon: ShieldCheck, description: "GSTIN and business address" },
  { id: "whatsapp", label: "WhatsApp", icon: MessageCircle, description: "API connection & status" },
  { id: "instagram", label: "Instagram", icon: InstagramIcon as ComponentType<{ size?: number; className?: string }>, description: "Direct message connection" },
  { id: "hours", label: "Business Hours", icon: Clock, description: "Open hours & away message" },
  { id: "window", label: "Window Alerts", icon: Bell, description: "24h messaging window alerts" },
  { id: "digest", label: "Digest & Alerts", icon: BellRing, description: "Push notification schedule" },
  { id: "stats", label: "Statistics", icon: BarChart3, description: "Message & reply counts" },
  { id: "team", label: "Team", icon: Users, description: "Staff reply performance" },
];

const SHARED_NAV_ITEMS: NavItemDef[] = [
  { id: "appearance", label: "Appearance", icon: Palette, description: "Theme and display" },
  { id: "account", label: "Account", icon: User, description: "Name and password" },
  { id: "security", label: "Security", icon: Shield, description: "Two-factor authentication" },
];

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function Settings() {
  const { theme, setTheme } = useTheme();
  const { user, isAdmin } = useAuth();

  // Determine initial section: admin → automation, staff → account
  const [activeSection, setActiveSection] = useState<SettingsSection>(() =>
    isAdmin ? "automation" : "account"
  );

  // GET /settings + mutations
  const settings = useSettings();
  const pause = usePause();
  const save = useUpdateSettings();
  const paused = settings.data?.paused;
  const [confirmAiOpen, setConfirmAiOpen] = useState(false);

  // Editable sections: the draft starts from the server values; null = untouched.
  const baseline = useMemo(() => formFrom(settings.data), [settings.data]);
  const [draft, setDraft] = useState<SettingsForm | null>(null);
  const form = draft ?? baseline;
  const changedKeys = FORM_KEYS.filter((k) => !sameValue(form[k], baseline[k]));
  const dirty = changedKeys.length > 0;
  const formDisabled = !settings.data || save.isPending;

  // 400 validation errors from PATCH /settings, keyed by path ("businessHours.close").
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** Error for a path or any of its children ("businessHours" also matches "businessHours.days.0"). */
  const fieldError = (path: string): string | undefined =>
    fieldErrors[path] ??
    Object.entries(fieldErrors).find(([p]) => p.startsWith(`${path}.`))?.[1];

  const updateForm = <K extends FormKey>(key: K, value: SettingsForm[K]) => {
    setDraft((prev) => ({ ...(prev ?? baseline), [key]: value }));
    // Editing a section clears its validation errors.
    setFieldErrors((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([p]) => p !== key && !p.startsWith(`${key}.`)));
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  };

  // Message statistics (3 real analytics queries)
  const [ranges] = useState(statRanges);
  const statsToday = useAnalytics(ranges.today);
  const statsWeek = useAnalytics(ranges.week);
  const statsMonth = useAnalytics(ranges.month);
  const statColumns = [statsToday, statsWeek, statsMonth];

  // Appearance: display preference for this browser session only (not saved to the server)
  const [compactDensity, setCompactDensity] = useState(false);

  const waChannel = settings.data?.channels.find((c) => c.type === "whatsapp");
  const igChannel = settings.data?.channels.find((c) => c.type === "instagram");

  // ── Digest section state ────────────────────────────────────────────────────
  const DIGEST_DEFAULTS: DigestSettings = {
    enabled: true,
    intervalHours: 4,
    skipIfEmpty: true,
    quietHoursEnabled: false,
    quietStart: "22:00",
    quietEnd: "07:00",
  };

  const digestSettings: DigestSettings = settings.data?.digestSettings ?? DIGEST_DEFAULTS;
  const [digestDraft, setDigestDraft] = useState<DigestSettings | null>(null);
  const digestForm = digestDraft ?? digestSettings;
  const digestDirty = digestDraft !== null;
  const [digestSaving, setDigestSaving] = useState(false);

  function patchDigest(patch: Partial<DigestSettings>) {
    setDigestDraft((prev) => ({ ...(prev ?? digestSettings), ...patch }));
  }

  async function saveDigest() {
    if (!digestDraft) return;
    setDigestSaving(true);
    try {
      await updateSettings({ digestSettings: digestDraft });
      setDigestDraft(null);
      toast.success("Digest settings saved");
      await settings.refetch();
    } catch {
      toast.error("Failed to save digest settings");
    } finally {
      setDigestSaving(false);
    }
  }

  // ── Business Info section state ─────────────────────────────────────────────
  const [gstin, setGstin] = useState(settings.data?.gstin ?? "");
  const [businessAddress, setBusinessAddress] = useState(settings.data?.businessAddress ?? "");
  const [businessInfoSaving, setBusinessInfoSaving] = useState(false);
  // Sync from server when settings load
  useEffect(() => {
    if (settings.data) {
      setGstin(settings.data.gstin ?? "");
      setBusinessAddress(settings.data.businessAddress ?? "");
    }
  }, [settings.data?.gstin, settings.data?.businessAddress]);

  async function saveBusinessInfo() {
    setBusinessInfoSaving(true);
    try {
      await updateSettings({
        gstin: gstin.trim() || null,
        businessAddress: businessAddress.trim() || null,
      });
      toast.success("Business info saved");
      await settings.refetch();
    } catch {
      toast.error("Failed to save business info");
    } finally {
      setBusinessInfoSaving(false);
    }
  }

  // ── Account section state ───────────────────────────────────────────────────
  const [nameValue, setNameValue] = useState(user?.name ?? "");
  const [nameSaving, setNameSaving] = useState(false);
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);

  // Fetch full user (includes email) from /auth/me
  const [meData, setMeData] = useState<{ email?: string }>({});
  const meLoaded = useRef(false);
  useEffect(() => {
    if (meLoaded.current) return;
    meLoaded.current = true;
    authApi.me().then((r) => setMeData({ email: r.user.email })).catch(() => {});
  }, []);

  // ── Security section state ──────────────────────────────────────────────────
  const [enableMfaOpen, setEnableMfaOpen] = useState(false);
  const [disableMfaOpen, setDisableMfaOpen] = useState(false);

  async function handleSaveName() {
    if (!nameValue.trim() || nameValue === user?.name) return;
    setNameSaving(true);
    try {
      await updateMe(nameValue.trim());
      toast.success("Name updated");
      window.location.reload();
    } catch {
      toast.error("Failed to update name");
    } finally {
      setNameSaving(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError(null);
    if (newPw !== confirmPw) { setPwError("New passwords don't match"); return; }
    if (newPw.length < 8) { setPwError("New password must be at least 8 characters"); return; }
    setPwSaving(true);
    try {
      await changePassword(currentPw, newPw);
      toast.success("Password changed successfully");
      setCurrentPw(""); setNewPw(""); setConfirmPw("");
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setPwError(err.message);
      } else {
        setPwError("Failed to change password");
      }
    } finally {
      setPwSaving(false);
    }
  }

  const toggleDay = (day: Weekday) => {
    const days = form.businessHours.days;
    if (days.includes(day)) {
      if (days.length <= 1) return; // keep at least one working day
      updateForm("businessHours", { ...form.businessHours, days: days.filter((d) => d !== day) });
    } else {
      const next = WEEK.map((w) => w.key).filter((k) => k === day || days.includes(k));
      updateForm("businessHours", { ...form.businessHours, days: next });
    }
  };

  const handleSaveSettings = () => {
    if (!dirty || save.isPending) return;
    if (form.awayMessage.enabled && form.awayMessage.text.trim() === "") {
      toast.error("Add an away message or turn it off");
      setActiveSection("hours");
      return;
    }
    const patch: SettingsPatchRequest = {};
    if (changedKeys.includes("businessHours")) patch.businessHours = form.businessHours;
    if (changedKeys.includes("awayMessage")) patch.awayMessage = { ...form.awayMessage, text: form.awayMessage.text.trim() };
    if (changedKeys.includes("windowAlerts")) patch.windowAlerts = form.windowAlerts;
    save.mutate(patch, {
      onSuccess: () => {
        setDraft(null);
        setFieldErrors({});
        toast.success("Settings saved");
      },
      onError: (err) => {
        const details = err instanceof ApiError ? (err.details ?? []) : [];
        if (details.length > 0) {
          setFieldErrors(Object.fromEntries(details.map((d) => [d.path, d.message])));
          // Jump to the section that holds the first invalid field.
          const firstKey = FORM_KEYS.find((k) => details[0]?.path.startsWith(k));
          if (firstKey) setActiveSection(SECTION_FOR_KEY[firstKey]);
          toast.error("Some settings need fixing", { description: details[0]?.message });
        } else {
          toast.error("Couldn't save settings", { description: err.message });
        }
      },
    });
  };

  function confirmToggle() {
    if (paused === undefined) return;
    pause.mutate(!paused, {
      onSuccess: (res) => {
        if (res.paused) {
          toast.warning("AI automation paused", { description: "New messages are stored but the AI won't reply." });
        } else {
          toast.success("AI automation resumed", { description: "The AI is answering routine questions again." });
        }
      },
      onError: (err) => toast.error("Couldn't change automation", { description: err.message }),
    });
  }

  const statValue = (col: (typeof statColumns)[number], row: StatRow): number | null =>
    col.data ? row.get(col.data) : null;

  const exportStatsCsv = () => {
    const rows: Array<Array<string | number>> = [
      ["Metric", "Today", "This Week", "This Month"],
      ...STAT_ROWS.map((row) => [row.type, ...statColumns.map((col) => statValue(col, row) ?? "")]),
    ];
    const filename = `message_stats_${dayjs().format("YYYY-MM-DD")}.csv`;
    downloadCsv(filename, rows);
    toast.success("Message statistics exported", { description: filename });
  };

  const statsReady = statColumns.some((c) => c.data);

  // Build nav groups based on role
  const navGroups = isAdmin
    ? [
        { name: "Business", items: ADMIN_NAV_ITEMS },
        { name: "Personal", items: SHARED_NAV_ITEMS },
      ]
    : [{ name: "Personal", items: SHARED_NAV_ITEMS }];

  const allNavItems = navGroups.flatMap((g) => g.items);

  return (
    <>
      <style>{`.no-scrollbar::-webkit-scrollbar{display:none}.no-scrollbar{-ms-overflow-style:none;scrollbar-width:none}`}</style>
      <div className="space-y-6 pb-12 w-full">
        {/* ─── Page Header ──────────────────────────────────────────────────────── */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-24 md:text-28 font-bold font-outfit text-text tracking-tight flex items-center gap-2">
              <span>Settings</span>
            </h1>
            <p className="text-13 text-text-muted mt-0.5">
              {isAdmin
                ? "Automation, messaging channels, business hours, alerts, and account"
                : "Account settings and security preferences"}
            </p>
          </div>

          {isAdmin && (
            <div className="flex items-center gap-3">
              {dirty && !save.isPending && <span className="text-12 text-text-muted">Unsaved changes</span>}
              <button
                type="button"
                onClick={handleSaveSettings}
                disabled={!dirty || formDisabled}
                title={dirty ? "Save business hours, away message and alerts" : "No changes to save"}
                className="px-4 py-2 rounded-xl bg-primary hover:bg-amber-600 text-primary-foreground font-semibold text-13 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-primary"
              >
                {save.isPending ? "Saving…" : "Save Changes"}
              </button>
            </div>
          )}
        </div>

        {/* ─── Settings failed to load (admin only) ─────────────────────────────── */}
        {isAdmin && settings.isError && (
          <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 flex items-center justify-between gap-3 text-red-600 dark:text-red-400">
            <div className="flex items-center gap-2 text-13 font-medium">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <span>Couldn't load settings. {settings.error.message}</span>
            </div>
            <button
              type="button"
              onClick={() => void settings.refetch()}
              className="px-3 py-1.5 rounded-lg border border-red-500/40 hover:bg-red-500/10 text-12 font-bold cursor-pointer shrink-0 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}

        {/* ─── Global AI Paused Banner if Paused ─────────────────────────────────── */}
        {isAdmin && paused === true && (
          <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 flex items-center justify-between gap-3 text-red-600 dark:text-red-400 animate-in fade-in">
            <div className="flex items-center gap-2 text-13 font-medium">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <span>
                <strong>AI is paused:</strong> New messages from customers are stored in the inbox but will not be answered automatically.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setConfirmAiOpen(true)}
              disabled={pause.isPending}
              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-12 font-bold cursor-pointer shrink-0 disabled:opacity-60"
            >
              Resume AI
            </button>
          </div>
        )}

        {/* ─── Mobile Nav Pills ──────────────────────────────────────────────────── */}
        <div className="md:hidden -mx-4 px-4 overflow-x-auto flex gap-2 pb-2 mb-2 no-scrollbar">
          {allNavItems.map((item) => {
            const Icon = item.icon;
            const isSelected = activeSection === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveSection(item.id)}
                className={`flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-semibold transition-colors cursor-pointer border ${
                  isSelected
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-surface border-border text-text-muted hover:bg-surface-muted"
                }`}
              >
                <Icon size={12} />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* ─── Sub-Navigation & Content Layout ──────────────────────────────────── */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
          {/* Sticky Left Navigation */}
          <div className="hidden md:block md:col-span-4 lg:col-span-3 sticky top-20">
            <div className="rounded-2xl border border-border bg-surface overflow-hidden">
              {navGroups.map((group) => (
                <div key={group.name}>
                  <div className="px-4 pt-4 pb-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-widest text-text-muted">{group.name}</span>
                  </div>
                  <div className="px-2 pb-2 space-y-0.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const isSelected = activeSection === item.id;
                      return (
                        <button
                          key={item.id}
                          onClick={() => setActiveSection(item.id)}
                          className={`w-full text-left px-3 py-2.5 rounded-xl flex items-start gap-3 transition-colors cursor-pointer group ${
                            isSelected ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"
                          }`}
                        >
                          <Icon size={16} className={`mt-0.5 shrink-0 ${isSelected ? "opacity-100" : "text-text-muted group-hover:text-text"}`} />
                          <div className="min-w-0">
                            <div className={`text-[13px] font-semibold leading-tight ${isSelected ? "" : "text-text"}`}>{item.label}</div>
                            <div className={`text-[11px] leading-tight mt-0.5 truncate ${isSelected ? "opacity-70" : "text-text-muted"}`}>{item.description}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Content Panels */}
          <div className="md:col-span-8 lg:col-span-9 space-y-6">
            {/* Section 1: AI Automation */}
            {activeSection === "automation" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-18 font-bold font-outfit text-text">AI Automation Engine</h2>
                    <p className="text-13 text-text-muted mt-1">
                      Master toggle for autonomous replies to price, delivery, and care inquiries.
                    </p>
                  </div>
                  {paused === undefined ? (
                    <div
                      className="h-6 w-11 shrink-0 rounded-full bg-surface-muted animate-pulse"
                      role="status"
                      aria-label="Loading AI automation status"
                    />
                  ) : (
                    <Toggle
                      label="AI automation"
                      checked={!paused}
                      disabled={pause.isPending}
                      onChange={() => setConfirmAiOpen(true)}
                    />
                  )}
                </div>

                <div className="p-4 rounded-xl border border-border bg-surface-muted space-y-2 text-13 text-text">
                  <p className="font-semibold text-text">How Saba Art AI behaves when active:</p>
                  <ul className="list-disc list-inside space-y-1 text-12 text-text-muted">
                    <li>Answers routine questions regarding coaster sets, trays, pricing, and care.</li>
                    <li>Escalates custom orders, urgent shipping, and refunds to the owner or staff.</li>
                    <li>Detects customer language (Tamil / English) and formats currency in INR (₹).</li>
                  </ul>
                </div>
              </div>
            )}

            {/* Section: Business Info */}
            {activeSection === "business" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="pb-3 border-b border-border">
                  <h2 className="text-18 font-bold font-outfit text-text">Business Info</h2>
                  <p className="text-13 text-text-muted mt-1">
                    GSTIN and address printed on GST tax invoices.
                  </p>
                </div>
                <div className="space-y-4">
                  <div>
                    <label className="block text-13 font-semibold text-text mb-1.5">GSTIN</label>
                    <input
                      type="text"
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value)}
                      placeholder="e.g. 29ABCDE1234F1Z5"
                      className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    <p className="mt-1 text-11 text-text-muted">Your GST Identification Number. Appears on GST Tax Invoices.</p>
                  </div>
                  <div>
                    <label className="block text-13 font-semibold text-text mb-1.5">Business Address</label>
                    <textarea
                      value={businessAddress}
                      onChange={(e) => setBusinessAddress(e.target.value)}
                      placeholder="Full business address for invoices"
                      rows={3}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-surface text-13 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                    />
                    <p className="mt-1 text-11 text-text-muted">Printed on GST invoices as the seller address.</p>
                  </div>
                </div>
                <div className="flex justify-end pt-2 border-t border-border">
                  <button
                    type="button"
                    onClick={() => void saveBusinessInfo()}
                    disabled={businessInfoSaving}
                    className="px-4 py-2 rounded-xl bg-primary hover:bg-amber-600 text-primary-foreground font-semibold text-13 shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    {businessInfoSaving ? "Saving…" : "Save Business Info"}
                  </button>
                </div>
              </div>
            )}

            {/* Section 2: WhatsApp */}
            {activeSection === "whatsapp" && (
              <ChannelPanel type="whatsapp" channel={waChannel} loading={settings.isLoading} />
            )}

            {/* Section 3: Instagram */}
            {activeSection === "instagram" && (
              <ChannelPanel type="instagram" channel={igChannel} loading={settings.isLoading} />
            )}

            {/* Section 4: Business Hours */}
            {activeSection === "hours" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-border">
                  <div>
                    <h2 className="text-18 font-bold font-outfit text-text">Studio Business Hours</h2>
                    <p className="text-13 text-text-muted mt-0.5">
                      Configure operational hours for human staff and after-hours auto-responses.
                    </p>
                  </div>
                  <Toggle
                    label="Business hours"
                    checked={form.businessHours.enabled}
                    disabled={formDisabled}
                    onChange={(enabled) => updateForm("businessHours", { ...form.businessHours, enabled })}
                  />
                </div>

                {/* Open / Close Pickers */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-12 font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Studio Opens
                    </label>
                    <input
                      type="time"
                      value={form.businessHours.open}
                      disabled={formDisabled}
                      onChange={(e) => updateForm("businessHours", { ...form.businessHours, open: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-border bg-surface-muted text-13 text-text font-semibold disabled:opacity-60"
                    />
                    <FieldError message={fieldError("businessHours.open")} />
                  </div>
                  <div>
                    <label className="block text-12 font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Studio Closes
                    </label>
                    <input
                      type="time"
                      value={form.businessHours.close}
                      disabled={formDisabled}
                      onChange={(e) => updateForm("businessHours", { ...form.businessHours, close: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-border bg-surface-muted text-13 text-text font-semibold disabled:opacity-60"
                    />
                    <FieldError message={fieldError("businessHours.close")} />
                  </div>
                </div>

                {/* Day Chips */}
                <div className="space-y-1.5">
                  <label className="block text-12 font-semibold uppercase tracking-wider text-text-muted">
                    Active Working Days
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {WEEK.map((day) => {
                      const isSelected = form.businessHours.days.includes(day.key);
                      return (
                        <button
                          key={day.key}
                          type="button"
                          disabled={formDisabled}
                          aria-pressed={isSelected}
                          onClick={() => toggleDay(day.key)}
                          className={`px-3 py-1.5 rounded-lg text-12 font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                            isSelected
                              ? "bg-primary text-primary-foreground shadow-xs"
                              : "bg-surface-muted text-text-muted hover:text-text"
                          }`}
                        >
                          {day.label}
                        </button>
                      );
                    })}
                  </div>
                  <FieldError message={fieldError("businessHours.days") ?? fieldErrors["businessHours"]} />
                  <FieldError message={fieldError("businessHours.enabled")} />
                </div>

                {/* Away Message */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <label
                      htmlFor="away-message"
                      className="block text-12 font-semibold uppercase tracking-wider text-text-muted"
                    >
                      After-Hours Away Auto-Reply
                    </label>
                    <Toggle
                      label="After-hours away auto-reply"
                      checked={form.awayMessage.enabled}
                      disabled={formDisabled}
                      onChange={(enabled) => updateForm("awayMessage", { ...form.awayMessage, enabled })}
                    />
                  </div>
                  <textarea
                    id="away-message"
                    rows={3}
                    value={form.awayMessage.text}
                    disabled={formDisabled}
                    placeholder="Hi! We're closed right now 🌙 We'll reply when we open tomorrow."
                    onChange={(e) => updateForm("awayMessage", { ...form.awayMessage, text: e.target.value })}
                    className={`w-full p-3 rounded-xl border border-border bg-surface-muted text-13 text-text leading-relaxed placeholder:text-text-muted/70 disabled:opacity-60 ${
                      form.awayMessage.enabled ? "" : "opacity-70"
                    }`}
                  />
                  <FieldError message={fieldError("awayMessage")} />
                </div>

                <SendingNote />
              </div>
            )}

            {/* Section 5: 24h Window Alerts */}
            {activeSection === "window" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-border">
                  <div>
                    <h2 className="text-18 font-bold font-outfit text-text">24-Hour WhatsApp Window Alerts</h2>
                    <p className="text-13 text-text-muted mt-0.5">
                      Prevent customer chat expiration under Meta's 24-hour customer service window rule.
                    </p>
                  </div>
                  <Toggle
                    label="Window alerts"
                    checked={form.windowAlerts.enabled}
                    disabled={formDisabled}
                    onChange={(enabled) => updateForm("windowAlerts", { ...form.windowAlerts, enabled })}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-12 font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Expiry Alert Threshold
                    </label>
                    <div className="relative">
                      <select
                        value={form.windowAlerts.thresholdMinutes}
                        disabled={formDisabled}
                        onChange={(e) =>
                          updateForm("windowAlerts", {
                            ...form.windowAlerts,
                            thresholdMinutes: Number(e.target.value) as WindowAlertThresholdMinutes,
                          })
                        }
                        className="w-full pl-3 pr-8 py-2.5 appearance-none rounded-xl border border-border bg-surface-muted text-13 text-text font-medium cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {THRESHOLD_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" aria-hidden />
                    </div>
                    <FieldError message={fieldError("windowAlerts.thresholdMinutes")} />
                  </div>

                  <div>
                    <label className="block text-12 font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Alert Destination
                    </label>
                    <div className="relative">
                      <select
                        value={form.windowAlerts.target}
                        disabled={formDisabled}
                        onChange={(e) =>
                          updateForm("windowAlerts", {
                            ...form.windowAlerts,
                            target: e.target.value === "whatsapp" ? "whatsapp" : "push",
                          })
                        }
                        className="w-full pl-3 pr-8 py-2.5 appearance-none rounded-xl border border-border bg-surface-muted text-13 text-text font-medium cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <option value="push">Browser & Device Push Notification</option>
                        <option value="whatsapp">Admin WhatsApp</option>
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" aria-hidden />
                    </div>
                    <FieldError message={fieldError("windowAlerts.target") ?? fieldError("windowAlerts.enabled")} />
                  </div>
                </div>

                <SendingNote />
              </div>
            )}

            {/* Section 6: Digest & Alerts */}
            {activeSection === "digest" && (
              <div className="space-y-5">
                <div className="rounded-2xl border border-border bg-surface p-5">
                  <div className="flex items-start justify-between gap-3 mb-5">
                    <div>
                      <h2 className="text-15 font-semibold text-text">Digest & Push Alerts</h2>
                      <p className="text-13 text-text-muted mt-0.5">Control how often activity summaries are pushed to your devices.</p>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <span className="text-13 font-medium text-text">{digestForm.enabled ? "On" : "Off"}</span>
                      <div
                        onClick={() => patchDigest({ enabled: !digestForm.enabled })}
                        className={`relative w-10 h-6 rounded-full transition-colors cursor-pointer ${digestForm.enabled ? "bg-emerald-500" : "bg-surface-muted border border-border"}`}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-transform ${digestForm.enabled ? "translate-x-5" : "translate-x-1"}`} />
                      </div>
                    </label>
                  </div>

                  <div className={`space-y-5 ${!digestForm.enabled ? "opacity-40 pointer-events-none" : ""}`}>
                    {/* Interval */}
                    <div>
                      <label className="block text-13 font-medium text-text mb-2">Send every</label>
                      <div className="flex flex-wrap gap-2">
                        {([2, 4, 8, 12, 24] as const).map((h) => (
                          <button
                            key={h}
                            type="button"
                            onClick={() => patchDigest({ intervalHours: h })}
                            className={`px-4 py-2 rounded-lg text-13 font-semibold border transition cursor-pointer ${
                              digestForm.intervalHours === h
                                ? "bg-primary text-primary-foreground border-primary"
                                : "border-border bg-surface-muted text-text hover:bg-surface"
                            }`}
                          >
                            {h === 24 ? "Daily" : `${h}h`}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Skip if empty */}
                    <div className="flex items-center justify-between p-4 rounded-xl bg-surface-muted border border-border">
                      <div>
                        <p className="text-13 font-medium text-text">Skip if no activity</p>
                        <p className="text-12 text-text-muted mt-0.5">Don't send a push if there are no new messages or escalations.</p>
                      </div>
                      <div
                        onClick={() => patchDigest({ skipIfEmpty: !digestForm.skipIfEmpty })}
                        className={`relative w-10 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${digestForm.skipIfEmpty ? "bg-emerald-500" : "bg-surface-muted border border-border"}`}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-transform ${digestForm.skipIfEmpty ? "translate-x-5" : "translate-x-1"}`} />
                      </div>
                    </div>

                    {/* Quiet hours */}
                    <div className="p-4 rounded-xl bg-surface-muted border border-border space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-13 font-medium text-text">Quiet hours</p>
                          <p className="text-12 text-text-muted mt-0.5">Pause digest alerts during these hours (IST).</p>
                        </div>
                        <div
                          onClick={() => patchDigest({ quietHoursEnabled: !digestForm.quietHoursEnabled })}
                          className={`relative w-10 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${digestForm.quietHoursEnabled ? "bg-emerald-500" : "bg-surface-muted border border-border"}`}
                        >
                          <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-transform ${digestForm.quietHoursEnabled ? "translate-x-5" : "translate-x-1"}`} />
                        </div>
                      </div>
                      {digestForm.quietHoursEnabled && (
                        <div className="flex items-center gap-3 pt-1">
                          <div className="flex-1">
                            <label className="block text-12 text-text-muted mb-1">From</label>
                            <input type="time" value={digestForm.quietStart} onChange={(e) => patchDigest({ quietStart: e.target.value })}
                              className="w-full h-9 px-3 rounded-lg border border-border bg-surface text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/30" />
                          </div>
                          <span className="text-text-muted text-13 mt-4">to</span>
                          <div className="flex-1">
                            <label className="block text-12 text-text-muted mb-1">Until</label>
                            <input type="time" value={digestForm.quietEnd} onChange={(e) => patchDigest({ quietEnd: e.target.value })}
                              className="w-full h-9 px-3 rounded-lg border border-border bg-surface text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/30" />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {digestDirty && (
                    <div className="flex items-center justify-end gap-3 mt-5 pt-4 border-t border-border">
                      <button onClick={() => setDigestDraft(null)} className="h-9 px-4 rounded-lg border border-border text-13 font-medium text-text hover:bg-surface-muted transition cursor-pointer">
                        Discard
                      </button>
                      <button onClick={() => void saveDigest()} disabled={digestSaving} className="h-9 px-4 rounded-lg bg-primary text-primary-foreground text-13 font-semibold disabled:opacity-50 transition cursor-pointer">
                        {digestSaving ? "Saving…" : "Save changes"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Section 7: Message Statistics */}
            {activeSection === "stats" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-border">
                  <div>
                    <h2 className="text-18 font-bold font-outfit text-text">Message Traffic Breakdown</h2>
                    <p className="text-13 text-text-muted mt-0.5">
                      Summary of automated vs human conversations across reporting periods.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={exportStatsCsv}
                    disabled={!statsReady}
                    className="px-3 py-1.5 rounded-lg border border-border bg-surface hover:bg-surface-muted text-12 font-semibold text-text inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Download className="w-3.5 h-3.5 text-primary" />
                    <span>Export CSV</span>
                  </button>
                </div>

                <div className="rounded-xl border border-border overflow-hidden">
                  <table className="w-full text-left text-13">
                    <thead className="bg-surface-muted border-b border-border text-11 uppercase font-semibold text-text-muted">
                      <tr>
                        <th className="p-3.5">Metric Type</th>
                        <th className="p-3.5">Today</th>
                        <th className="p-3.5">This Week</th>
                        <th className="p-3.5">This Month</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/40">
                      {STAT_ROWS.map((row) => (
                        <tr key={row.type} className="hover:bg-surface-muted/50">
                          <td className="p-3.5 font-semibold text-text">{row.type}</td>
                          {statColumns.map((col, i) => {
                            const isMonth = i === statColumns.length - 1;
                            if (col.isLoading) {
                              return (
                                <td key={i} className="p-3.5">
                                  <span className="block h-3.5 w-10 rounded bg-surface-muted animate-pulse" />
                                </td>
                              );
                            }
                            const v = statValue(col, row);
                            return (
                              <td
                                key={i}
                                className={`p-3.5 tabular-nums font-outfit ${
                                  v === null
                                    ? "text-text-muted"
                                    : isMonth
                                      ? "text-primary font-bold"
                                      : "text-text font-medium"
                                }`}
                              >
                                {v === null ? "—" : v.toLocaleString("en-IN")}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {statColumns.some((c) => c.isError) && (
                  <p className="text-12 text-red-600 dark:text-red-400">Some periods couldn't be loaded.</p>
                )}
              </div>
            )}

            {/* Section 7: Team Performance */}
            {activeSection === "team" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div className="pb-3 border-b border-border">
                  <h2 className="text-18 font-bold font-outfit text-text">Team Performance</h2>
                  <p className="text-13 text-text-muted mt-0.5">
                    Individual reply volume and average response time for each team member.
                  </p>
                </div>

                <div className="space-y-6">
                  {[
                    { label: "Today", query: statsToday },
                    { label: "This Week", query: statsWeek },
                    { label: "This Month", query: statsMonth },
                  ].map(({ label, query }) => (
                    <div key={label} className="space-y-2">
                      <h3 className="text-13 font-semibold text-text-muted uppercase tracking-wider">{label}</h3>
                      {query.isLoading ? (
                        <div className="h-24 rounded-xl bg-surface-muted animate-pulse" />
                      ) : (
                        <StaffPerformanceCard data={query.data?.staffPerformance ?? []} />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Section 8: Appearance */}
            {activeSection === "appearance" && (
              <div className="p-6 rounded-2xl border border-border bg-surface space-y-6">
                <div>
                  <h2 className="text-18 font-bold font-outfit text-text">Dashboard Theme & Appearance</h2>
                  <p className="text-13 text-text-muted mt-0.5">
                    Choose visual contrast preference for Saba Art dashboard.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Light */}
                  <div
                    onClick={() => {
                      setTheme("light");
                      toast.success("Switched to Light theme");
                    }}
                    className={`p-4 rounded-xl border-2 transition-all cursor-pointer space-y-2 ${
                      theme === "light"
                        ? "border-primary bg-primary/5 shadow-md"
                        : "border-border bg-surface hover:border-border/80"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Sun className="w-5 h-5 text-amber-500" />
                      {theme === "light" && <CheckCircle2 className="w-4 h-4 text-primary" />}
                    </div>
                    <h4 className="font-bold text-14 text-text">Light Theme</h4>
                    <p className="text-11 text-text-muted">Clean stone #FAFAF9 with warm amber accents</p>
                  </div>

                  {/* Dark */}
                  <div
                    onClick={() => {
                      setTheme("dark");
                      toast.success("Switched to Dark theme");
                    }}
                    className={`p-4 rounded-xl border-2 transition-all cursor-pointer space-y-2 ${
                      theme === "dark"
                        ? "border-primary bg-primary/5 shadow-md"
                        : "border-border bg-surface hover:border-border/80"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Moon className="w-5 h-5 text-indigo-400" />
                      {theme === "dark" && <CheckCircle2 className="w-4 h-4 text-primary" />}
                    </div>
                    <h4 className="font-bold text-14 text-text">Dark Theme</h4>
                    <p className="text-11 text-text-muted">Deep navy #0B1120 with high contrast readability</p>
                  </div>

                  {/* Compact Density */}
                  <div
                    onClick={() => {
                      setCompactDensity(!compactDensity);
                      toast.info(compactDensity ? "Comfortable density enabled" : "Compact density enabled");
                    }}
                    className={`p-4 rounded-xl border-2 transition-all cursor-pointer space-y-2 ${
                      compactDensity
                        ? "border-primary bg-primary/5 shadow-md"
                        : "border-border bg-surface hover:border-border/80"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Monitor className="w-5 h-5 text-teal" />
                      {compactDensity && <CheckCircle2 className="w-4 h-4 text-primary" />}
                    </div>
                    <h4 className="font-bold text-14 text-text">Compact Density</h4>
                    <p className="text-11 text-text-muted">Tighter padding for small laptop screens</p>
                    <p className="text-10 uppercase tracking-wide font-semibold text-text-muted/80">
                      Display preference · this browser only
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Section 9: Account */}
            {activeSection === "account" && (
              <div className="space-y-6">
                {/* Profile card */}
                <div className="rounded-2xl border border-border bg-surface p-5">
                  <h2 className="text-15 font-semibold text-text mb-1">Profile</h2>
                  <p className="text-13 text-text-muted mb-5">Your name as it appears to the team.</p>
                  <div className="flex flex-col sm:flex-row gap-3 items-end">
                    <div className="flex-1">
                      <label className="block text-13 font-medium text-text mb-1.5">Display name</label>
                      <input
                        type="text"
                        value={nameValue}
                        onChange={(e) => setNameValue(e.target.value)}
                        className="w-full h-[40px] px-3 rounded-lg border border-border bg-surface-muted text-13 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition"
                      />
                    </div>
                    <div>
                      <label className="block text-13 font-medium text-text mb-1.5">Email</label>
                      <input
                        type="email"
                        value={meData.email ?? ""}
                        readOnly
                        className="w-full h-[40px] px-3 rounded-lg border border-border bg-surface-muted text-13 text-text-muted cursor-not-allowed"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={nameSaving || !nameValue.trim() || nameValue === user?.name}
                      onClick={() => void handleSaveName()}
                      className="h-[40px] px-4 rounded-lg bg-primary text-primary-foreground text-13 font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition shrink-0"
                    >
                      {nameSaving ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>

                {/* Change password card */}
                <div className="rounded-2xl border border-border bg-surface p-5">
                  <h2 className="text-15 font-semibold text-text mb-1">Change Password</h2>
                  <p className="text-13 text-text-muted mb-5">Use a strong password of at least 8 characters.</p>
                  <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4 max-w-sm">
                    <div>
                      <label className="block text-13 font-medium text-text mb-1.5">Current password</label>
                      <div className="relative">
                        <input
                          type={showCurrentPw ? "text" : "password"}
                          value={currentPw}
                          onChange={(e) => setCurrentPw(e.target.value)}
                          autoComplete="current-password"
                          className="w-full h-[40px] px-3 pr-10 rounded-lg border border-border bg-surface-muted text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition"
                        />
                        <button type="button" onClick={() => setShowCurrentPw(!showCurrentPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted cursor-pointer">
                          {showCurrentPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-13 font-medium text-text mb-1.5">New password</label>
                      <div className="relative">
                        <input
                          type={showNewPw ? "text" : "password"}
                          value={newPw}
                          onChange={(e) => setNewPw(e.target.value)}
                          autoComplete="new-password"
                          className="w-full h-[40px] px-3 pr-10 rounded-lg border border-border bg-surface-muted text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition"
                        />
                        <button type="button" onClick={() => setShowNewPw(!showNewPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted cursor-pointer">
                          {showNewPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-13 font-medium text-text mb-1.5">Confirm new password</label>
                      <input
                        type="password"
                        value={confirmPw}
                        onChange={(e) => setConfirmPw(e.target.value)}
                        autoComplete="new-password"
                        className="w-full h-[40px] px-3 rounded-lg border border-border bg-surface-muted text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition"
                      />
                    </div>
                    {pwError && (
                      <p className="text-13 text-rose-500 font-medium">{pwError}</p>
                    )}
                    <button
                      type="submit"
                      disabled={pwSaving || !currentPw || !newPw || !confirmPw}
                      className="h-[40px] px-5 rounded-lg bg-primary text-primary-foreground text-13 font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition"
                    >
                      {pwSaving ? "Changing…" : "Change password"}
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* Section 10: Security */}
            {activeSection === "security" && (
              <div className="space-y-5">
                <div className="rounded-2xl border border-border bg-surface p-5">
                  <div className="flex items-start justify-between gap-4 mb-5">
                    <div>
                      <h2 className="text-15 font-semibold text-text mb-1">Two-Factor Authentication</h2>
                      <p className="text-13 text-text-muted">Add an extra layer of security to your account with an authenticator app.</p>
                    </div>
                    <span className={`shrink-0 mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      user?.mfaEnabled
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : "bg-surface-muted text-text-muted border border-border"
                    }`}>
                      {user?.mfaEnabled ? <ShieldCheck size={11} /> : <ShieldOff size={11} />}
                      {user?.mfaEnabled ? "Enabled" : "Not enabled"}
                    </span>
                  </div>

                  {!user?.mfaEnabled ? (
                    <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center p-4 rounded-xl bg-amber-500/5 border border-amber-500/20">
                      <div className="flex-1">
                        <p className="text-13 font-medium text-amber-700 dark:text-amber-400">Your account is not protected with 2FA</p>
                        <p className="text-12 text-text-muted mt-0.5">Enable it to require an authenticator app code each time you sign in.</p>
                      </div>
                      <button
                        onClick={() => setEnableMfaOpen(true)}
                        className="shrink-0 h-[36px] px-4 rounded-lg bg-amber-500 hover:bg-amber-600 text-[#111827] text-13 font-semibold transition cursor-pointer"
                      >
                        Enable 2FA
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-col sm:flex-row gap-3">
                        <button
                          onClick={() => toast.info("View your backup codes from the account menu in the top bar.")}
                          className="flex-1 h-[40px] px-4 rounded-lg border border-border bg-surface-muted text-13 font-medium text-text hover:bg-surface transition cursor-pointer flex items-center justify-center gap-2"
                        >
                          <KeyRound size={14} />
                          View backup codes
                        </button>
                        <button
                          onClick={() => setDisableMfaOpen(true)}
                          className="flex-1 h-[40px] px-4 rounded-lg border border-rose-200 dark:border-rose-500/30 text-13 font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition cursor-pointer flex items-center justify-center gap-2"
                        >
                          <ShieldOff size={14} />
                          Disable 2FA
                        </button>
                      </div>
                      <p className="text-12 text-text-muted">
                        Lost your device? You can use a backup recovery code to sign in, or{" "}
                        <a href="/login" className="text-primary underline">request an emergency reset</a> from the sign-in page.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Confirm Pause / Resume AI (POST /settings/pause) */}
        <ConfirmDialog
          isOpen={confirmAiOpen}
          onClose={() => setConfirmAiOpen(false)}
          onConfirm={() => {
            confirmToggle();
            setConfirmAiOpen(false);
          }}
          title={paused ? "Resume AI Automation?" : "Pause AI Automation?"}
          description={
            paused
              ? "Resuming AI will re-enable automatic responses for routine questions like pricing, delivery, care and custom order flows."
              : "Pausing AI means incoming WhatsApp & Instagram messages will be saved in Inbox, but no auto-replies will be sent until resumed."
          }
          confirmLabel={paused ? "Resume AI" : "Pause AI"}
          tone={paused ? "primary" : "warning"}
        />

        {/* MFA Modals */}
        <EnableMfaModal
          isOpen={enableMfaOpen}
          onClose={() => setEnableMfaOpen(false)}
          onEnabled={() => window.location.reload()}
        />
        <DisableMfaModal
          open={disableMfaOpen}
          onClose={() => setDisableMfaOpen(false)}
          onDisabled={() => window.location.reload()}
        />
      </div>
    </>
  );
}
