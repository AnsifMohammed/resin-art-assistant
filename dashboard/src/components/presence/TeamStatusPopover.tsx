import { useEffect, useMemo, useRef, useState } from "react";
import { Users, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext.tsx";
import { usePresenceMap } from "../../hooks/usePresenceMap.ts";
import { humanize } from "../../lib/format.ts";
import type { EffectivePresenceStatus, PresenceUser } from "../../types/workforce.ts";
import { Avatar } from "../shared/Avatar.tsx";
import {
  EFFECTIVE_STATUS_LABEL,
  effectiveStatusOf,
  presenceTitle,
  StatusBadgeDot,
} from "./PresenceDot.tsx";

const GROUP_ORDER: EffectivePresenceStatus[] = [
  "available",
  "busy",
  "dnd",
  "brb",
  "away",
  "idle",
  "offline",
];

/**
 * Compact Teams-style "Team status" popover in the TopBar.
 * Backend GET /presence scopes teammates automatically:
 * HR+ sees all, Team Lead sees led teams, Employee sees own team only.
 */
export function TeamStatusPopover() {
  const { role } = useAuth();
  const { users, counts, isLoading } = usePresenceMap();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onOutside);
    };
  }, [open]);

  const grouped = useMemo(() => {
    const groups = new Map<EffectivePresenceStatus, PresenceUser[]>();
    for (const s of GROUP_ORDER) groups.set(s, []);
    for (const u of users) {
      const eff = effectiveStatusOf(u);
      groups.get(eff)?.push(u);
    }
    return GROUP_ORDER.map((s) => ({ status: s, members: groups.get(s) ?? [] })).filter(
      (g) => g.members.length > 0,
    );
  }, [users]);

  const activeCount = counts.online + counts.idle;
  const heading = role === "employee" ? "My Team Status" : "Team Status";

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`${heading} (${activeCount} active)`}
        title={`${heading} · ${counts.online} active, ${counts.idle} idle/away, ${counts.offline} offline`}
        className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-text-muted hover:text-text hover:bg-surface-muted transition cursor-pointer"
      >
        <Users size={15} />
        <span className="hidden lg:inline">Team</span>
        <span className="inline-flex items-center justify-center rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
          {activeCount}
        </span>
      </button>

      {open && (
        <div className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-14 sm:top-auto sm:mt-2 w-auto sm:w-80 rounded-xl saba-card border border-border shadow-xl z-50 overflow-hidden">
          <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border bg-surface-muted/40">
            <div>
              <p className="text-xs font-bold text-text">{heading}</p>
              <p className="text-[11px] text-text-muted">
                {users.length} member{users.length === 1 ? "" : "s"} · {activeCount} active
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1 rounded text-text-muted hover:text-text cursor-pointer"
              aria-label="Close team status"
            >
              <X size={14} />
            </button>
          </div>

          <div className="max-h-80 overflow-y-auto p-2 space-y-2.5">
            {isLoading ? (
              <p className="py-6 text-center text-xs text-text-muted">Loading team status…</p>
            ) : grouped.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-muted">No teammates in your scope yet.</p>
            ) : (
              grouped.map((g) => (
                <div key={g.status} className="space-y-1">
                  <div className="flex items-center gap-1.5 px-1.5">
                    <StatusBadgeDot status={g.status} size="xs" />
                    <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                      {EFFECTIVE_STATUS_LABEL[g.status]} ({g.members.length})
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {g.members.map((m) => {
                      const tip = presenceTitle(m);
                      return (
                        <div
                          key={m.userId}
                          title={tip}
                          className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-surface-muted/60"
                        >
                          <div className="relative inline-flex shrink-0">
                            <Avatar name={m.name} size="sm" />
                            <span className="absolute -bottom-0.5 -right-0.5">
                              <StatusBadgeDot status={effectiveStatusOf(m)} size="xs" ring />
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-text truncate">{m.name}</p>
                            {m.statusMessage && effectiveStatusOf(m) !== "offline" ? (
                              <p className="text-[11px] text-text-muted truncate">{m.statusMessage}</p>
                            ) : (
                              <p className="text-[10px] text-text-muted truncate">{humanize(m.role)}</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
