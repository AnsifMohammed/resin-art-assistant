import { useMemo } from "react";
import { Users } from "lucide-react";
import { cn } from "../../lib/cn.ts";
import { formatDuration } from "../../lib/format.ts";
import { Badge } from "../ui/Badge.tsx";
import type { StaffPerformanceItem } from "../../types/index.ts";


interface StaffPerformanceCardProps {
  data: StaffPerformanceItem[];
}

const roleBadgeColors: Record<StaffPerformanceItem["role"], string> = {
  admin: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  staff: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20",
};

const roleBarColors: Record<StaffPerformanceItem["role"], string> = {
  admin: "bg-emerald-500",
  staff: "bg-violet-500",
};

/** 150 → "2m 30s", 4500 → "1h 15m", 45 → "45s". null → "–". */
function formatResponseTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "–";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) {
    const remS = s % 60;
    return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  }
  // Hours and beyond: reuse the shared formatter ("1h 15m", "2d 3h").
  return formatDuration(s);
}

export function StaffPerformanceCard({ data }: StaffPerformanceCardProps) {
  const sorted = useMemo(
    () => [...data].sort((a, b) => b.repliesCount - a.repliesCount),
    [data]
  );
  const maxReplies = Math.max(sorted[0]?.repliesCount ?? 0, 1);

  return (
    <div className="p-4 rounded-xl border border-border bg-surface flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
      <div className="h-9 flex items-center gap-2 shrink-0">
        <Users className="w-3.5 h-3.5 text-text-muted" aria-hidden />
        <h3 className="text-13 font-semibold font-outfit text-text">Team Performance</h3>
      </div>

      {sorted.length === 0 ? (
        <div className="flex-1 min-h-0 rounded-lg border border-dashed border-border/70 bg-surface-muted/40 flex flex-col items-center justify-center gap-1.5 text-center p-4">
          <Users className="w-6 h-6 text-text-muted opacity-40" aria-hidden />
          <p className="text-12 font-medium text-text-muted">No team activity in this period</p>
        </div>
      ) : (
        <ul className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2.5">
          {sorted.map((person) => {
            const pct = Math.round((person.repliesCount / maxReplies) * 100);
            return (
              <li key={person.userId} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-3 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-12 font-semibold text-text truncate">{person.name}</span>
                    <Badge className={cn(roleBadgeColors[person.role])}>
                      {person.role === "admin" ? "Admin" : "Staff"}
                    </Badge>
                  </div>
                  <div className="flex items-baseline gap-3 shrink-0 text-11 text-text-muted">
                    <span>
                      <span className="text-13 font-bold font-outfit text-text">
                        {person.repliesCount}
                      </span>{" "}
                      {person.repliesCount === 1 ? "reply" : "replies"}
                    </span>
                    <span
                      className="font-outfit font-medium text-text tabular-nums"
                      title="Average response time"
                    >
                      {formatResponseTime(person.avgResponseSeconds)}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-surface-muted overflow-hidden">
                  <div
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${person.name}: ${person.repliesCount} replies`}
                    className={cn("h-full rounded-full", roleBarColors[person.role])}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
