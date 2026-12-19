import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Search,
  Bell,
  BellRing,
  Clock,
  LogIn,
  Sun,
  Moon,
  Palette,
  ChevronDown,
  LogOut as LogOutIcon,
  UserCircle,
  KeyRound,
  Sparkles,
  Maximize,
  Minimize,
  X,
  AlertTriangle,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "../../lib/cn.ts";
import { useAuth } from "../../context/AuthContext.tsx";
import { useTheme } from "../../context/ThemeContext.tsx";
import { useEscalations } from "../../hooks/useEscalations.ts";
import { useHRStatus, useCheckIn, useCheckOut } from "../../hooks/useHR.ts";
import { useOrderNotifications, useOrders } from "../../hooks/useOrders.ts";
import { usePushNotifications } from "../../hooks/usePushNotifications.ts";
import { useSocket } from "../../hooks/useSocket.ts";
import { escalationReasonLabel } from "../../lib/escalationReasons.ts";
import { customerLabel, formatRelative } from "../../lib/format.ts";
import { Avatar } from "../shared/Avatar.tsx";
import { ChannelIcon } from "../shared/ChannelIcon.tsx";
import { RoleBadge } from "../shared/StatusBadge.tsx";
import type { AutomationControl } from "./AppShell.tsx";
import { usePageTitleValue } from "./PageTitle.tsx";

interface TopBarProps {
  onOpenSearch: () => void;
  automation: AutomationControl;
}

const ECOMMERCE_ENABLED = import.meta.env.VITE_FEATURES_ECOMMERCE === "true";

const PAGE_TITLES: Record<string, { title: string; section?: string }> = {
  "/super-admin": { title: "Executive", section: "Overview" },
  "/analytics": { title: "Analytics", section: "Overview" },
  "/inbox": { title: "Inbox", section: "Overview" },
  "/escalations": { title: "Escalations", section: "Overview" },
  "/customers": { title: "Leads", section: "Recruitment" },
  "/tasks": { title: "Tasks & KPIs", section: "Recruitment" },
  "/hr": { title: "HR Portal", section: "HR & Manage" },
  "/broadcast": { title: "Broadcast", section: "Engage" },
  "/templates": { title: "Templates", section: "Engage" },
  "/ig-comments": { title: "IG Comments", section: "Engage" },
  "/knowledge-base": { title: "Knowledge Base", section: "HR & Manage" },
  "/audit-log": { title: "Audit Log", section: "HR & Manage" },
  "/users": { title: "Users", section: "HR & Manage" },
  "/teams": { title: "Teams", section: "HR & Manage" },
  "/settings": { title: "Settings", section: "HR & Manage" },
};

/** Realtime connection status from the shared RealtimeProvider (polls every 5s while not connected). */
function ConnectionDot() {
  const { status } = useSocket();
  const meta =
    status === "connected"
      ? {
        label: "Live",
        title: "Real-time updates connected",
        pill: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
        dot: "bg-emerald-500 animate-pulse",
      }
      : status === "connecting"
        ? {
          label: "Connecting",
          title: "Connecting to real-time updates",
          pill: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
          dot: "bg-amber-500 animate-pulse",
        }
        : {
          label: "Polling",
          title: "Real-time updates unavailable, refreshing every 5s",
          pill: "bg-stone-500/10 text-text-muted",
          dot: "bg-stone-400",
        };
  return (
    <div
      className={`hidden sm:flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-medium select-none ${meta.pill}`}
      title={meta.title}
      role="status"
    >
      <span className={`w-2 h-2 rounded-full ${meta.dot}`} aria-hidden />
      <span className="hidden xl:inline">{meta.label}</span>
      <span className="sr-only xl:hidden">{meta.label}</span>
    </div>
  );
}


/** Bell: real open escalations (GET /escalations, scoped to the user's role by the server) & production progress updates. */
function NotificationsMenu() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { user } = useAuth();
  const isAdmin = user?.role !== "employee";
  const escalations = useEscalations();
  const ordersQuery = useOrders({ status: "in_production" }, { enabled: ECOMMERCE_ENABLED && isAdmin });
  const orderNotificationsQuery = useOrderNotifications(10, { enabled: ECOMMERCE_ENABLED && isAdmin });
  const push = usePushNotifications();

  const orderNotifications = useMemo(
    () => (ECOMMERCE_ENABLED ? (orderNotificationsQuery.data?.notifications ?? []) : []),
    [orderNotificationsQuery.data]
  );

  const storageKey = `knowvya_read_order_notifications_${user?.id || "guest"}`;
  const [readIds, setReadIds] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });

  const markAsRead = (id: string) => {
    setReadIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      try {
        localStorage.setItem(storageKey, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  };

  const markAllAsRead = () => {
    const all = new Set(readIds);
    orderNotifications.forEach((n) => all.add(n.id));
    setReadIds(all);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...all]));
    } catch {}
  };

  const unreadOrderNotifications = useMemo(
    () => orderNotifications.filter((n) => !readIds.has(n.id)),
    [orderNotifications, readIds]
  );

  // Close when tapping outside or pressing Escape
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function handleClickOutside(e: MouseEvent | TouchEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, [open]);

  const overdueProductionOrders = useMemo(() => {
    if (!ECOMMERCE_ENABLED) return [];
    const list = ordersQuery.data?.orders ?? [];
    return list
      .map((o) => {
        const start = o.productionStartedAt || o.createdAt;
        const days = Math.max(0, Math.floor((Date.now() - new Date(start).getTime()) / (1000 * 60 * 60 * 24)));
        return { ...o, calculatedDays: days };
      })
      .filter((o) => o.status === "in_production" && o.calculatedDays >= 45)
      .sort((a, b) => b.calculatedDays - a.calculatedDays);
  }, [ordersQuery.data?.orders]);

  const recent = useMemo(
    () =>
      [...(escalations.data ?? [])]
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 6),
    [escalations.data],
  );
  const openCount =
    (escalations.data?.length ?? 0) +
    overdueProductionOrders.length +
    unreadOrderNotifications.length;

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`relative p-1.5 rounded-lg transition cursor-pointer ${open
            ? "bg-surface-muted text-text"
            : "text-text-muted hover:text-text hover:bg-surface-muted"
          }`}
        aria-label={openCount > 0 ? `Notifications: ${openCount} open escalations` : "Notifications"}
        aria-expanded={open}
      >
        <Bell size={18} />
        {openCount > 0 && (
          <span className="absolute top-1 right-1 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500" />
          </span>
        )}
      </button>

      {open && (
        <>
          {/* Mobile backdrop to dismiss by tapping outside */}
          <div
            className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px] sm:hidden"
            onClick={() => setOpen(false)}
            aria-hidden
          />

          <div
            className={cn(
              // Position on mobile (< 640px): fixed, centered with safe margins from edges
              "fixed inset-x-3 top-15 mx-auto max-w-sm w-[calc(100vw-1.5rem)]",
              // Position on tablet & desktop (>= 640px): anchored below the bell icon
              "sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 sm:max-w-[calc(100vw-2rem)] sm:mx-0",
              "rounded-2xl sm:rounded-xl saba-card p-3.5 sm:p-4 shadow-2xl sm:shadow-xl border border-border z-50",
              "animate-in fade-in zoom-in-95 sm:zoom-in-100 duration-150 flex flex-col",
            )}
          >
            {/* Header with Title, Count badge, and Mobile close button */}
            <div className="flex items-center justify-between pb-2.5 border-b border-border">
              <div className="flex items-center gap-2">
                <h4 className="font-display font-semibold text-sm text-text">Notifications</h4>
                {openCount > 0 && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-primary-soft text-primary-text">
                    {openCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {openCount > 0 && (
                  <span className="text-[11px] font-medium text-text-muted hidden xs:inline sm:inline">
                    {openCount === 1 ? "1 open" : `${openCount} open`}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-muted transition sm:hidden cursor-pointer"
                  aria-label="Close notifications"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Notifications scrollable list */}
            <div className="mt-2 space-y-1.5 max-h-[min(20rem,calc(100dvh-13rem))] sm:max-h-80 overflow-y-auto custom-scrollbar pr-0.5">
              {/* Production Progress Updates */}
              {orderNotifications.length > 0 && (
                <div className="space-y-1 pb-1">
                  <div className="flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wider text-primary">
                    <div className="flex items-center gap-1">
                      <Send size={11} />
                      <span>Production Updates</span>
                      {unreadOrderNotifications.length > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-primary-soft text-primary-text">
                          {unreadOrderNotifications.length} new
                        </span>
                      )}
                    </div>
                    {unreadOrderNotifications.length > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          markAllAsRead();
                        }}
                        className="text-[10px] font-normal text-text-muted hover:text-primary transition lowercase hover:underline cursor-pointer"
                      >
                        mark all read
                      </button>
                    )}
                  </div>
                  {orderNotifications.map((n) => {
                    const isUnread = !readIds.has(n.id);
                    const isFailed = n.deliveryStatus === "failed";
                    const isSkipped = n.deliveryStatus === "skipped";
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          markAsRead(n.id);
                          setOpen(false);
                          navigate(`/orders?focus=${encodeURIComponent(n.orderId)}`);
                        }}
                        className={cn(
                          "block w-full text-left p-2.5 rounded-lg border active:scale-[0.99] cursor-pointer transition text-xs relative",
                          isFailed
                            ? "bg-rose-500/10 hover:bg-rose-500/15 border-rose-500/30"
                            : isSkipped
                            ? "bg-amber-500/10 hover:bg-amber-500/15 border-amber-500/30"
                            : isUnread
                            ? "bg-primary-soft/30 hover:bg-primary-soft/50 border-primary/30"
                            : "bg-surface-muted/60 hover:bg-surface-muted border-transparent"
                        )}
                      >
                        {isUnread && (
                          <span className="absolute top-2.5 right-2 w-1.5 h-1.5 rounded-full bg-primary" />
                        )}
                        <div className="flex items-center justify-between gap-1.5 pr-3">
                          <span className="flex items-center gap-1.5 font-semibold text-text truncate min-w-0">
                            <ChannelIcon channel={n.channel} size={12} />
                            <span className="truncate">#{n.orderNo} · {n.customerName}</span>
                          </span>
                          <span className="text-[10px] text-text-muted shrink-0 whitespace-nowrap">
                            {formatRelative(n.createdAt)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                          <p className="text-text-muted truncate">
                            {isFailed ? (
                              <span className="text-rose-500 font-medium">Delivery failed: {n.error || "Failed to send"}</span>
                            ) : isSkipped ? (
                              <span className="text-amber-600 font-medium">Not sent: {n.error || "Message was skipped"}</span>
                            ) : (
                              <span>Update sent via {n.channel === "whatsapp" ? "WhatsApp" : "Instagram DM"}{n.templateName ? `: ${n.templateName}` : ""}</span>
                            )}
                          </p>
                          <span className={cn(
                            "px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0",
                            isFailed
                              ? "bg-rose-500/20 text-rose-600"
                              : isSkipped
                              ? "bg-amber-500/20 text-amber-600"
                              : "bg-emerald-500/15 text-emerald-600"
                          )}>
                            {isFailed ? "Failed" : isSkipped ? "Skipped" : "Sent"}
                          </span>
                        </div>
                        {n.preview && (
                          <p className="text-[10px] text-text-muted/80 line-clamp-1 italic mt-0.5">
                            "{n.preview}"
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Overdue Production Alerts */}
              {overdueProductionOrders.length > 0 && (
                <div className="space-y-1 pb-1">
                  <div className="flex items-center gap-1 px-1 text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                    <AlertTriangle size={11} />
                    <span>Production Overdue (≥45 days)</span>
                  </div>
                  {overdueProductionOrders.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        navigate(`/orders?focus=${encodeURIComponent(o.id)}`);
                      }}
                      className="block w-full text-left p-2.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 active:scale-[0.99] cursor-pointer transition text-xs group"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="font-bold text-rose-700 dark:text-rose-300 truncate">
                          #{o.orderNo} · {o.customerName}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500 text-white shrink-0">
                          {o.calculatedDays}d
                        </span>
                      </div>
                      <p className="text-[11px] text-text-muted mt-1 truncate">
                        {(() => {
                          const lastUpdate = orderNotifications.find((n) => n.orderId === o.id);
                          if (lastUpdate) {
                            return `Update sent ${formatRelative(lastUpdate.createdAt)} · In production for ${o.calculatedDays}d`;
                          }
                          return `In production for ${o.calculatedDays} days without moving to Ready · Send progress update`;
                        })()}
                      </p>
                    </button>
                  ))}
                </div>
              )}

              {/* Escalations List */}
              {escalations.isPending ? (
                <p className="py-4 text-center text-xs text-text-muted">Loading…</p>
              ) : escalations.isError ? (
                <p className="py-4 text-center text-xs text-danger">Couldn't load escalations.</p>
              ) : recent.length === 0 && overdueProductionOrders.length === 0 && orderNotifications.length === 0 ? (
                <div className="py-6 text-center">
                  <p className="text-xs text-text-muted">No open alerts.</p>
                  <p className="text-[11px] text-text-muted/70 mt-0.5">Everything is running smoothly.</p>
                </div>
              ) : (
                recent.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate(`/conversations/${e.conversationId}`);
                    }}
                    className="block w-full text-left p-2.5 sm:p-2 rounded-lg bg-surface-muted/60 hover:bg-primary-soft/40 active:scale-[0.99] cursor-pointer transition text-xs border border-transparent hover:border-primary/20"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <ChannelIcon channel={e.conversation.channelType} size={12} />
                        <span className="font-semibold text-text truncate">
                          {customerLabel(e.conversation.customer)}
                        </span>
                      </span>
                      <span className="text-[10px] text-amber-600 dark:text-amber-400 shrink-0 whitespace-nowrap">
                        {formatRelative(e.createdAt)}
                      </span>
                    </div>
                    <p className="text-text-muted mt-1 truncate text-[11px] sm:text-xs">
                      {escalationReasonLabel(e.reason)}
                    </p>
                  </button>
                ))
              )}
            </div>

            {/* Footer actions */}
            <div className="mt-2.5 pt-2.5 border-t border-border flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    navigate("/escalations");
                  }}
                  className="text-xs font-semibold text-primary-text hover:underline cursor-pointer"
                >
                  Escalations →
                </button>
                <span className="text-text-muted text-[10px]">·</span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    navigate("/orders");
                  }}
                  className="text-xs font-semibold text-primary-text hover:underline cursor-pointer"
                >
                  Orders →
                </button>
              </div>
              {(push.state === "prompt" || push.state === "error") && (
                <button
                  type="button"
                  onClick={() => void push.enable()}
                  title={push.error ?? "Get a browser notification for every new escalation"}
                  className="inline-flex items-center gap-1 text-xs font-medium text-text-muted hover:text-text cursor-pointer transition"
                >
                  <BellRing size={12} aria-hidden />
                  <span>Enable alerts</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function FullscreenToggle() {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    function handleChange() {
      setIsFullscreen(!!document.fullscreenElement);
    }
    document.addEventListener("fullscreenchange", handleChange);
    return () => document.removeEventListener("fullscreenchange", handleChange);
  }, []);

  function toggle() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => { });
    } else {
      document.exitFullscreen().catch(() => { });
    }
  }

  return (
    <button
      type="button"
      onClick={toggle}
      className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted transition cursor-pointer"
      title={isFullscreen ? "Exit Fullscreen (Esc)" : "Enter Fullscreen"}
      aria-label={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
    >
      {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
    </button>
  );
}

export function TopBar({ onOpenSearch, automation }: TopBarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, role, isAdmin, logout } = useAuth();
  const { theme, resolvedTheme, setTheme, toggleTheme } = useTheme();
  const pageTitle = usePageTitleValue();

  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const hrStatus = useHRStatus();
  const checkIn = useCheckIn();
  const checkOut = useCheckOut();

  const currentPath = location.pathname;
  const isHrPlus = role === "super_admin" || role === "hr_manager";
  const pageMeta = (currentPath === "/hr" && !isHrPlus ? { title: "My Attendance", section: "Workspace" } : PAGE_TITLES[currentPath]) ?? {
    title: pageTitle ?? (currentPath.startsWith("/conversations/") ? "Conversation" : "Dashboard"),
    section: currentPath.startsWith("/conversations/") ? "Escalations" : "Overview",
  };

  const aiPaused = automation.paused;

  return (
    <header className="sticky top-0 z-40 h-14 w-full border-b border-border glass-panel flex items-center justify-between px-3 sm:px-4 md:px-6">
      {/* Left: Page Title & Breadcrumb */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-shrink">
        <span className="hidden sm:inline text-xs font-medium text-text-muted">{pageMeta.section} /</span>
        <h1 className="font-display font-bold text-sm sm:text-base md:text-lg text-text truncate">{pageMeta.title}</h1>
      </div>

      {/* Right: Actions */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {/* ⌘K Search Button */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex items-center gap-1.5 px-2 py-1.5 sm:px-2.5 rounded-lg text-xs font-medium text-text-muted bg-surface-muted border border-border hover:text-text hover:bg-surface transition shadow-2xs cursor-pointer"
          title="Search or jump to page (⌘K)"
        >
          <Search size={14} className="shrink-0" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden md:inline text-[10px] font-mono text-text-muted bg-surface px-1 py-0.5 rounded border border-border">
            ⌘K
          </kbd>
        </button>

        {/* Check-In / Check-Out Persistent Toggle */}
        {hrStatus.data && (
          !hrStatus.data.checkedIn ? (
            <button
              type="button"
              disabled={checkIn.isPending}
              onClick={() =>
                checkIn.mutate(undefined, {
                  onSuccess: () => toast.success("Checked in for today"),
                  onError: (e) => toast.error(e instanceof Error ? e.message : "Check-in failed"),
                })
              }
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-11 font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition cursor-pointer disabled:opacity-50 shrink-0"
              title="Check in for today's shift"
            >
              <LogIn size={13} />
              <span className="hidden sm:inline">Check In</span>
            </button>
          ) : !hrStatus.data.checkedOut ? (
            <button
              type="button"
              disabled={checkOut.isPending}
              onClick={() =>
                checkOut.mutate(undefined, {
                  onSuccess: () => toast.success("Checked out for today"),
                  onError: (e) => toast.error(e instanceof Error ? e.message : "Check-out failed"),
                })
              }
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-11 font-semibold bg-amber-600 text-white hover:bg-amber-700 transition cursor-pointer disabled:opacity-50 shrink-0"
              title="Check out and end shift"
            >
              <LogOutIcon size={13} />
              <span className="hidden sm:inline">Check Out</span>
            </button>
          ) : (
            <span
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-11 font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0"
              title="Shift completed today"
            >
              <Clock size={12} />
              Checked Out
            </span>
          )
        )}

        {/* Connection Dot */}
        <ConnectionDot />

        {/* AI Toggle (Admin Only) */}
        {isAdmin && (
          <button
            type="button"
            role="switch"
            onClick={automation.requestToggle}
            disabled={aiPaused === undefined || automation.pending}
            aria-checked={aiPaused === false}
            title={aiPaused === undefined ? "Loading automation status" : aiPaused ? "Resume AI auto-replies" : "Pause AI auto-replies"}
            className="flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-semibold select-none transition active:scale-98 cursor-pointer disabled:cursor-default disabled:opacity-60 shrink-0 hover:bg-surface-muted"
          >
            <Sparkles
              size={12}
              className={`shrink-0 transition-colors ${aiPaused === undefined || aiPaused ? "text-text-muted" : "text-emerald-500"}`}
            />
            <span className={`hidden xs:inline transition-colors ${aiPaused ? "text-text-muted" : "text-text"}`}>AI</span>
            {/* Track */}
            <div className={`relative h-[18px] w-8 rounded-full border transition-all duration-200 ${
              aiPaused === undefined ? "bg-surface-muted border-border"
              : aiPaused ? "bg-surface-muted border-border"
              : "bg-emerald-500/20 border-emerald-500/40"
            }`}>
              {/* Thumb */}
              <div className={`absolute top-0.5 h-3 w-3 rounded-full shadow-sm transition-all duration-200 ${
                aiPaused === undefined ? "left-0.5 bg-border"
                : aiPaused ? "left-0.5 bg-text-muted/60"
                : "left-[calc(100%-14px)] bg-emerald-500"
              }`} />
            </div>
          </button>
        )}

        {/* Notification Bell */}
        <NotificationsMenu />

        {/* Theme Toggle Button */}
        <button
          type="button"
          onClick={toggleTheme}
          className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted transition shrink-0 cursor-pointer"
          title={`Current: ${theme}. Click to switch theme.`}
          aria-label="Toggle theme"
        >
          {resolvedTheme === "dark" ? (
            <Sun size={18} className="text-amber-400 transition-transform hover:rotate-45" />
          ) : (
            <Moon size={18} className="text-stone-700 transition-transform hover:-rotate-12" />
          )}
        </button>

        {/* Custom Theme Builder shortcut (Super Admin) */}
        {role === "super_admin" && (
          <button
            type="button"
            onClick={() => navigate("/settings?tab=appearance")}
            className="p-1.5 rounded-lg text-text-muted hover:text-primary hover:bg-surface-muted transition shrink-0 cursor-pointer"
            title="Theme & Button Color Builder"
            aria-label="Theme & Button Color Builder"
          >
            <Palette size={17} />
          </button>
        )}

        {/* Fullscreen Toggle Button - hidden on small mobile to preserve space, visible on sm+ */}
        <div className="hidden sm:inline-flex">
          <FullscreenToggle />
        </div>

        {/* Avatar Menu */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setAvatarMenuOpen(!avatarMenuOpen)}
            className="flex items-center gap-1 sm:gap-1.5 p-0.5 sm:p-1 rounded-full hover:bg-surface-muted transition cursor-pointer"
            aria-label="Open profile menu"
          >
            <Avatar name={user?.name ?? "?"} size="sm" showOnline />
            <ChevronDown size={14} className="text-text-muted hidden sm:inline" />
          </button>

          {avatarMenuOpen && (
            <div className="absolute right-0 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl saba-card p-3 shadow-xl border border-border z-50">
              {/* User info (from the backend) */}
              <div className="flex items-center gap-3 pb-3 border-b border-border">
                <Avatar name={user?.name ?? "?"} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-sm text-text truncate">{user?.name}</p>
                  {user?.email && <p className="text-xs text-text-muted truncate">{user.email}</p>}
                </div>
                {role && <RoleBadge role={role} />}
              </div>

              {/* Theme Selector */}
              <div className="py-2.5 border-b border-border">
                <p className="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-1.5">Theme</p>
                <div className="grid grid-cols-3 gap-1">
                  {(["light", "dark", "system"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTheme(t)}
                      className={`capitalize px-2 py-1 rounded text-xs transition ${theme === t
                        ? "bg-surface-muted font-bold text-text border border-border"
                        : "text-text-muted hover:text-text"
                        }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              {/* My Profile */}
              <button
                type="button"
                onClick={() => {
                  setAvatarMenuOpen(false);
                  navigate("/profile");
                }}
                className="w-full mt-2 flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-semibold text-text hover:bg-surface-muted transition"
              >
                <UserCircle size={14} />
                <span>My profile &amp; security</span>
              </button>

              {/* Change Password */}
              <button
                type="button"
                onClick={() => {
                  setAvatarMenuOpen(false);
                  navigate("/change-password");
                }}
                className="w-full mt-1 flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-semibold text-text hover:bg-surface-muted transition"
              >
                <KeyRound size={14} />
                <span>Change password</span>
              </button>

              {/* Log Out */}
              <button
                type="button"
                onClick={() => {
                  setAvatarMenuOpen(false);
                  void logout();
                }}
                className="w-full mt-2 flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-semibold text-danger hover:bg-rose-500/10 transition"
              >
                <LogOutIcon size={14} />
                <span>Log out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
