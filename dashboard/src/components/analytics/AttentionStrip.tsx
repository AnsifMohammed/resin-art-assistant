import { useNavigate } from "react-router-dom";
import { AlertTriangle, Clock, CheckCircle2 } from "lucide-react";

/** null = not available from the API (that chip is skipped, never faked). */
export interface AttentionData {
  openEscalations: number | null;
  windowsClosingSoon: number | null;
}

interface AttentionStripProps {
  data: AttentionData;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function AttentionStrip({ data }: AttentionStripProps) {
  const navigate = useNavigate();

  const openEscalations = data.openEscalations ?? 0;
  const windowsClosingSoon = data.windowsClosingSoon ?? 0;
  // "All clear" only when every value is known and zero.
  const allKnown = Object.values(data).every((v) => v !== null);

  const chips = [
    {
      id: "escalations",
      count: openEscalations,
      label: plural(openEscalations, "escalation"),
      title: `${plural(openEscalations, "escalation")} waiting for a person`,
      icon: <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" aria-hidden />,
      color: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20",
      href: "/escalations",
    },
    {
      id: "windows",
      count: windowsClosingSoon,
      label: `${windowsClosingSoon} closing < 2h`,
      title: `${plural(windowsClosingSoon, "chat")} where the 24-hour reply window closes in under 2 hours`,
      icon: <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden />,
      color: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20",
      href: "/inbox?state=escalated",
    },
  ];

  const activeChips = chips.filter((c) => c.count > 0);
  if (activeChips.length === 0 && !allKnown) return null;

  return (
    <div
      role="region"
      aria-label="Attention required strip"
      className="inline-flex items-center gap-1.5 sm:gap-2 flex-wrap"
    >
      {activeChips.length === 0 ? (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-11 sm:text-12 font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" aria-hidden />
          <span>All clear ✓</span>
        </span>
      ) : (
        activeChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => navigate(chip.href)}
            title={chip.title}
            aria-label={chip.title}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-11 sm:text-12 font-semibold transition-all shadow-2xs hover:shadow-xs active:scale-[0.98] cursor-pointer whitespace-nowrap ${chip.color}`}
          >
            {chip.icon}
            <span>{chip.label}</span>
          </button>
        ))
      )}
    </div>
  );
}
