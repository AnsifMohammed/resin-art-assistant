import { LEAD_STAGES, type LeadStage } from "../../types/index.ts";

export const LEAD_STAGE_META: Record<
  LeadStage,
  { label: string; badgeClass: string; dotClass: string }
> = {
  new: {
    label: "New",
    badgeClass: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25",
    dotClass: "bg-sky-500",
  },
  screened: {
    label: "Screened",
    badgeClass: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25",
    dotClass: "bg-indigo-500",
  },
  shortlisted: {
    label: "Shortlisted",
    badgeClass: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25",
    dotClass: "bg-amber-500",
  },
  interview: {
    label: "Interview",
    badgeClass: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/25",
    dotClass: "bg-violet-500",
  },
  placed: {
    label: "Placed",
    badgeClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
    dotClass: "bg-emerald-500",
  },
  rejected: {
    label: "Rejected",
    badgeClass: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25",
    dotClass: "bg-rose-500",
  },
};

export function LeadStageBadge({
  stage,
  className = "",
}: {
  stage?: LeadStage | string | null | undefined;
  className?: string;
}) {
  const key = (stage && stage in LEAD_STAGE_META ? stage : "new") as LeadStage;
  const meta = LEAD_STAGE_META[key];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${meta.badgeClass} ${className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} aria-hidden />
      <span>{meta.label}</span>
    </span>
  );
}

export function LeadStageSelect({
  value,
  disabled = false,
  onChange,
  compact = false,
  ariaLabel = "Candidate stage",
}: {
  value?: LeadStage | string | null | undefined;
  disabled?: boolean;
  onChange: (next: LeadStage) => void;
  compact?: boolean;
  ariaLabel?: string;
}) {
  const current = (value && value in LEAD_STAGE_META ? value : "new") as LeadStage;
  const meta = LEAD_STAGE_META[current];
  return (
    <select
      aria-label={ariaLabel}
      value={current}
      disabled={disabled}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.stopPropagation();
        onChange(e.target.value as LeadStage);
      }}
      className={`rounded-lg border font-semibold cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50 ${meta.badgeClass} ${
        compact ? "px-2 py-0.5 text-[11px]" : "w-full px-2.5 py-1.5 text-12"
      }`}
    >
      {LEAD_STAGES.map((st) => (
        <option key={st} value={st} className="bg-surface text-text">
          {LEAD_STAGE_META[st].label}
        </option>
      ))}
    </select>
  );
}
