import dayjs from "dayjs";
import { cn } from "../../lib/cn.ts";
import { usePresenceMap } from "../../hooks/usePresenceMap.ts";
import type { PresenceStatus, PresenceUser } from "../../types/workforce.ts";

const DOT_CLASS: Record<PresenceStatus, string> = {
  online: "bg-emerald-500",
  idle: "bg-amber-500",
  offline: "bg-zinc-400 dark:bg-zinc-500",
};

const LABEL: Record<PresenceStatus, string> = { online: "Online", idle: "Idle", offline: "Offline" };

export function presenceLabel(status: PresenceStatus): string {
  return LABEL[status];
}

/** Tooltip text: "Online", "Idle since 14:05", "Last seen 13:40". */
export function presenceTitle(p: Pick<PresenceUser, "status" | "statusSince" | "lastSeenAt">): string {
  if (p.status === "online") return "Online";
  if (p.status === "idle") return p.statusSince ? `Idle since ${dayjs(p.statusSince).format("HH:mm")}` : "Idle";
  return p.lastSeenAt ? `Last seen ${dayjs(p.lastSeenAt).format("HH:mm")}` : "Offline";
}

export function PresenceDot({
  presence,
  className,
  showLabel = false,
}: {
  /** From usePresenceMap().map.get(userId). Renders nothing when the backend returned no status. */
  presence: PresenceUser | undefined;
  className?: string;
  showLabel?: boolean;
}) {
  if (!presence) return null;
  const title = presenceTitle(presence);
  return (
    <span
      title={title}
      className={cn("inline-flex shrink-0 items-center gap-1 align-middle", className)}
      role="img"
      aria-label={title}
    >
      <span className={cn("h-2 w-2 rounded-full", DOT_CLASS[presence.status])} />
      {showLabel && <span className="text-11 font-medium text-text-muted">{LABEL[presence.status]}</span>}
    </span>
  );
}

/** Dot for a user id using the shared presence query (HR+ and team leads; nothing for employees). */
export function UserPresenceDot({ userId, className }: { userId: string | null | undefined; className?: string }) {
  const { map } = usePresenceMap();
  if (!userId) return null;
  return <PresenceDot presence={map.get(userId)} {...(className ? { className } : {})} />;
}
