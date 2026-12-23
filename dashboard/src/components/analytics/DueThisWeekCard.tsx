import { Link, useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { CalendarCheck } from "lucide-react";
import { OrderStatusBadge } from "../shared/StatusBadge.tsx";
import type { AnalyticsDueThisWeek, AnalyticsDueThisWeekItem } from "../../types/index.ts";

/** Calendar days from today (local) to the due date; negative = overdue. */
function daysUntil(date: string): number {
  return dayjs(date).startOf("day").diff(dayjs().startOf("day"), "day");
}

function dueLabel(diff: number, date: string): string {
  if (diff < 0) return `Overdue ${-diff}d`;
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return dayjs(date).format("ddd D");
}

function DueRow({ item, onOpen }: { item: AnalyticsDueThisWeekItem; onOpen: () => void }) {
  const diff = daysUntil(item.expectedDeliveryDate);
  const urgent = item.overdue || diff <= 1;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      title={`${item.orderNumber} · ${item.customerName} · due ${dayjs(item.expectedDeliveryDate).format("D MMM YYYY")}`}
      className="h-9 shrink-0 flex items-center justify-between gap-2 px-2 rounded-md border border-transparent hover:bg-surface hover:border-border/50 hover:shadow-2xs transition-all cursor-pointer group select-none focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          aria-hidden
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${urgent ? "bg-rose-500" : "bg-border"}`}
        />
        <span className="font-semibold text-text text-11 tabular-nums shrink-0 group-hover:text-primary transition-colors">
          {item.orderNumber}
        </span>
        <span className="text-11 text-text-muted truncate">{item.customerName}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span
          className={`text-[10px] font-semibold tabular-nums ${
            urgent ? "text-rose-600 dark:text-rose-400" : "text-text-muted"
          }`}
        >
          {dueLabel(diff, item.expectedDeliveryDate)}
        </span>
        <span className="hidden @min-[22rem]:inline-flex">
          <OrderStatusBadge status={item.status} size="sm" />
        </span>
      </div>
    </div>
  );
}

export function DueThisWeekCard({ data }: { data: AnalyticsDueThisWeek | undefined }) {
  const navigate = useNavigate();
  const items = data?.items ?? [];
  const total = data?.total ?? items.length;
  const more = Math.max(0, total - items.length);

  return (
    <div className="@container p-3 rounded-xl border border-border bg-surface flex flex-col min-h-0 gap-2 flex-1 overflow-hidden">
      <div className="h-6 flex items-center justify-between gap-2 shrink-0">
        <h3 className="text-12 font-semibold uppercase tracking-wider text-text-muted">Due this week</h3>
        {total > 0 && (
          <span className="px-1.5 rounded-md bg-surface-muted border border-border text-[11px] font-semibold text-text tabular-nums">
            {total}
          </span>
        )}
      </div>

      <div className="flex-1 min-h-0 rounded-lg border border-border/60 bg-surface-muted/50 overflow-hidden flex flex-col">
        {items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-2">
            <CalendarCheck className="w-5 h-5 text-text-muted opacity-40 mb-1" />
            <p className="text-11 text-text-muted">Nothing due this week</p>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Orders due this week"
            className="flex-1 min-h-0 w-full overflow-y-auto custom-scrollbar px-2 py-1 flex flex-col focus:outline-none"
          >
            {items.map((item) => (
              <DueRow
                key={item.id}
                item={item}
                onOpen={() => navigate(`/orders?focus=${encodeURIComponent(item.id)}`)}
              />
            ))}
            {more > 0 && (
              <Link
                to="/orders"
                className="h-8 shrink-0 flex items-center justify-center text-11 text-primary hover:underline font-semibold"
              >
                +{more} more →
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
