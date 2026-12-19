import dayjs from "dayjs";
import { Clock } from "lucide-react";
import { cn } from "../../lib/cn.ts";
import { usePresenceMap } from "../../hooks/usePresenceMap.ts";
import type { EffectivePresenceStatus, PresenceStatus, PresenceUser } from "../../types/workforce.ts";

export const EFFECTIVE_STATUS_LABEL: Record<EffectivePresenceStatus, string> = {
  available: "Available",
  busy: "Busy",
  dnd: "Do not disturb",
  brb: "Be right back",
  away: "Appear away",
  idle: "Idle",
  offline: "Offline",
};

export const LEGACY_LABEL: Record<PresenceStatus, string> = {
  online: "Available",
  idle: "Idle",
  offline: "Offline",
};

export function effectiveStatusOf(
  p: Pick<PresenceUser, "status" | "effectiveStatus">,
): EffectivePresenceStatus {
  if (p.effectiveStatus) return p.effectiveStatus;
  if (p.status === "online") return "available";
  return p.status;
}

export function presenceLabel(status: PresenceStatus | EffectivePresenceStatus): string {
  if (status in EFFECTIVE_STATUS_LABEL) {
    return EFFECTIVE_STATUS_LABEL[status as EffectivePresenceStatus];
  }
  return LEGACY_LABEL[status as PresenceStatus] ?? "Offline";
}

/** Tooltip text: "Busy — In an interview until 3:30 PM", "Idle since 14:05", "Last seen 13:40". */
export function presenceTitle(
  p: Pick<PresenceUser, "status" | "effectiveStatus" | "statusMessage" | "expiresAt" | "statusSince" | "lastSeenAt">,
): string {
  const eff = effectiveStatusOf(p);
  const label = EFFECTIVE_STATUS_LABEL[eff];
  const parts: string[] = [label];

  if (eff !== "offline") {
    if (p.statusMessage) parts.push(`"${p.statusMessage}"`);
    if (p.expiresAt) {
      parts.push(`until ${dayjs(p.expiresAt).format("h:mm A")}`);
    } else if (eff === "idle" && p.statusSince) {
      return `Idle since ${dayjs(p.statusSince).format("HH:mm")}`;
    }
    return parts.join(" · ");
  }

  return p.lastSeenAt ? `Offline · Last seen ${dayjs(p.lastSeenAt).format("HH:mm")}` : "Offline";
}

/** Visual indicator dot/icon for any effective Teams-style status or legacy presence status. */
export function StatusBadgeDot({
  status,
  size = "sm",
  ring = false,
  className,
}: {
  status: EffectivePresenceStatus | PresenceStatus;
  size?: "xs" | "sm" | "md";
  ring?: boolean;
  className?: string;
}) {
  const eff: EffectivePresenceStatus = status === "online" ? "available" : status;
  const label = EFFECTIVE_STATUS_LABEL[eff];

  const dims =
    size === "xs"
      ? "h-2 w-2"
      : size === "md"
        ? "h-3 w-3"
        : "h-2.5 w-2.5";

  const ringClass = ring ? "ring-2 ring-surface" : "";

  if (eff === "available") {
    return (
      <span
        className={cn("inline-block shrink-0 rounded-full bg-emerald-500", dims, ringClass, className)}
        aria-label={label}
      />
    );
  }

  if (eff === "busy") {
    return (
      <span
        className={cn("inline-block shrink-0 rounded-full bg-rose-500", dims, ringClass, className)}
        aria-label={label}
      />
    );
  }

  if (eff === "dnd") {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full bg-rose-600",
          dims,
          ringClass,
          className,
        )}
        aria-label={label}
      >
        <span className={cn("rounded-full bg-white", size === "xs" ? "h-[1.5px] w-[5px]" : "h-[2px] w-[6px]")} />
      </span>
    );
  }

  if (eff === "brb" || eff === "away") {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full bg-surface text-amber-500",
          size === "xs" ? "h-2.5 w-2.5" : size === "md" ? "h-3.5 w-3.5" : "h-3 w-3",
          ringClass,
          className,
        )}
        aria-label={label}
      >
        <Clock className="h-full w-full stroke-[2.5]" aria-hidden />
      </span>
    );
  }

  if (eff === "idle") {
    return (
      <span
        className={cn("inline-block shrink-0 rounded-full bg-amber-500", dims, ringClass, className)}
        aria-label={label}
      />
    );
  }

  // offline: grey ring
  return (
    <span
      className={cn(
        "inline-block shrink-0 rounded-full border-2 border-zinc-400 bg-surface dark:border-zinc-500",
        dims,
        ringClass,
        className,
      )}
      aria-label={label}
    />
  );
}

export function PresenceDot({
  presence,
  className,
  showLabel = false,
  showMessage = false,
}: {
  /** From usePresenceMap().map.get(userId). Renders nothing when the backend returned no status. */
  presence: PresenceUser | undefined;
  className?: string;
  showLabel?: boolean;
  showMessage?: boolean;
}) {
  if (!presence) return null;
  const eff = effectiveStatusOf(presence);
  const title = presenceTitle(presence);
  return (
    <span
      title={title}
      className={cn("inline-flex min-w-0 shrink-0 items-center gap-1.5 align-middle", className)}
      role="img"
      aria-label={title}
    >
      <StatusBadgeDot status={eff} />
      {showLabel && (
        <span className="text-11 font-medium text-text-muted">{EFFECTIVE_STATUS_LABEL[eff]}</span>
      )}
      {showMessage && presence.statusMessage && eff !== "offline" && (
        <span className="max-w-[14rem] truncate text-11 text-text-muted">· {presence.statusMessage}</span>
      )}
    </span>
  );
}

/** Dot for a user id using the shared presence query (HR+, team leads, and employees for own team). */
export function UserPresenceDot({
  userId,
  className,
  showLabel = false,
}: {
  userId: string | null | undefined;
  className?: string;
  showLabel?: boolean;
}) {
  const { map } = usePresenceMap();
  if (!userId) return null;
  return (
    <PresenceDot
      presence={map.get(userId)}
      showLabel={showLabel}
      {...(className ? { className } : {})}
    />
  );
}

/** Displays a colleague's active status message subtly under their name on user/team cards. */
export function UserStatusMessage({
  userId,
  className,
}: {
  userId: string | null | undefined;
  className?: string;
}) {
  const { map } = usePresenceMap();
  if (!userId) return null;
  const p = map.get(userId);
  if (!p?.statusMessage) return null;
  const eff = effectiveStatusOf(p);
  if (eff === "offline") return null;
  return (
    <p
      className={cn("truncate text-[11px] text-text-muted", className)}
      title={presenceTitle(p)}
    >
      {p.statusMessage}
    </p>
  );
}
