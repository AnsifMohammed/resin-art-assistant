import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertCircle,
  BarChart2,
  Calendar as CalendarIcon,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Kanban,
  Layers,
  List as ListIcon,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  User as UserIcon,
  Users,
} from "lucide-react";
import dayjs from "dayjs";
import { toast } from "sonner";
import {
  useAddChecklistItem,
  useAddTaskComment,
  useBoard,
  useColumnCards,
  useCreateColumn,
  useCreateTask,
  useDeleteColumn,
  useDeleteTask,
  useMoveTask,
  useTaskActivity,
  useTaskChecklist,
  useTaskComments,
  useTasks,
  useTaskSubtasks,
  useToggleChecklistItem,
  useUpdateColumn,
  useUpdateTask,
  useWorkload,
} from "../hooks/useTasks.ts";
import { useTeams } from "../hooks/useTeams.ts";
import { useUsers } from "../hooks/useUsers.ts";
import { useAuth } from "../hooks/useAuth.ts";
import { useSocket, useSocketEvent } from "../hooks/useSocket.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { SlideOver } from "../components/shared/SlideOver.tsx";
import { Modal } from "../components/ui/Modal.tsx";
import { Avatar } from "../components/shared/Avatar.tsx";
import { UserPresenceDot } from "../components/presence/PresenceDot.tsx";
import { humanize } from "../lib/format.ts";
import type { DailyTask, TaskColumn, TaskPriority } from "../api/tasks.ts";

type ViewMode = "board" | "list" | "my_tasks" | "calendar";

const PRIORITY_STYLE: Record<TaskPriority, string> = {
  low: "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20",
  medium: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  high: "bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/20",
  urgent: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
};

function dueBadgeClass(dueAt: string | null, isOverdue: boolean, completedAt: string | null): string {
  if (!dueAt || completedAt) return "text-text-muted";
  const diffHours = (new Date(dueAt).getTime() - Date.now()) / 3600_000;
  if (isOverdue || diffHours < 0) return "text-rose-600 dark:text-rose-400 font-semibold";
  if (diffHours <= 24) return "text-amber-600 dark:text-amber-400 font-semibold";
  return "text-text-muted";
}

// ─── Sortable Kanban Card ─────────────────────────────────────────────────────

function KanbanCard({
  card,
  canDrag,
  onOpen,
  onOpenCandidate,
}: {
  card: DailyTask;
  canDrag: boolean;
  onOpen: (c: DailyTask) => void;
  onOpenCandidate: (leadId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
    data: { type: "card", card },
    disabled: !canDrag,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...(canDrag ? attributes : {})}
      {...(canDrag ? listeners : {})}
      onClick={() => onOpen(card)}
      className={`group rounded-xl border bg-surface p-3 space-y-2 transition-shadow select-none ${
        canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer opacity-90"
      } ${
        isDragging
          ? "opacity-40 border-primary shadow-lg"
          : "border-border hover:border-primary/50 shadow-2xs"
      }`}
    >
      {/* Top Row: Priority + Labels */}
      <div className="flex items-center justify-between gap-1.5 flex-wrap">
        <span
          className={`px-1.5 py-0.5 rounded-md border text-[10px] font-semibold uppercase tracking-wide ${PRIORITY_STYLE[card.priority]}`}
        >
          {card.priority}
        </span>
        {card.labels?.slice(0, 2).map((lbl) => (
          <span
            key={lbl}
            className="px-1.5 py-0.5 rounded-md bg-primary/10 text-primary-text text-[10px] font-medium"
          >
            {lbl}
          </span>
        ))}
      </div>

      {/* Title */}
      <p className="text-13 font-semibold text-text leading-snug line-clamp-2">{card.title}</p>

      {/* Linked Candidate chip */}
      {card.leadId && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenCandidate(card.leadId!);
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal/10 text-teal text-[11px] font-medium hover:bg-teal/20 cursor-pointer"
        >
          <UserIcon className="w-3 h-3" />
          <span className="truncate max-w-[160px]">{card.leadName || card.leadPhone || "Candidate"}</span>
        </button>
      )}

      {/* Footer: Due date, checklist/comments, assignee */}
      <div className="pt-1.5 border-t border-border/50 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2.5 min-w-0">
          {card.dueAt && (
            <span
              className={`inline-flex items-center gap-1 whitespace-nowrap ${dueBadgeClass(card.dueAt, card.isOverdue, card.completedAt)}`}
            >
              <Clock className="w-3 h-3 shrink-0" />
              {dayjs(card.dueAt).format("MMM D")}
            </span>
          )}
          {(card.checklistTotal ?? 0) > 0 && (
            <span className="inline-flex items-center gap-0.5 text-text-muted">
              <CheckSquare className="w-3 h-3" />
              {card.checklistDone ?? 0}/{card.checklistTotal}
            </span>
          )}
          {(card.commentCount ?? 0) > 0 && (
            <span className="inline-flex items-center gap-0.5 text-text-muted">
              <MessageSquare className="w-3 h-3" />
              {card.commentCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0" title={card.assigneeName}>
          {card.assignedToUserId ? (
            <>
              <Avatar name={card.assigneeName} size="sm" />
              <UserPresenceDot userId={card.assignedToUserId} />
            </>
          ) : (
            <span className="text-[10px] text-text-muted">Unassigned</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Kanban Column ────────────────────────────────────────────────────────────

function KanbanColumn({
  column,
  boardId,
  filters,
  canManageColumns,
  canCreateCard,
  canDragCard,
  onOpenCard,
  onQuickAdd,
  onOpenCandidate,
  onRenameColumn,
  onDeleteColumn,
}: {
  column: TaskColumn;
  boardId: string;
  filters: {
    assignee?: string | undefined;
    priority?: string | undefined;
    label?: string | undefined;
    q?: string | undefined;
    due?: string | undefined;
  };
  canManageColumns: boolean;
  canCreateCard: boolean;
  canDragCard: (card: DailyTask) => boolean;
  onOpenCard: (card: DailyTask) => void;
  onQuickAdd: (columnId: string, title: string) => Promise<void>;
  onOpenCandidate: (leadId: string) => void;
  onRenameColumn: (col: TaskColumn) => void;
  onDeleteColumn: (col: TaskColumn) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [addingInline, setAddingInline] = useState(false);
  const [inlineTitle, setInlineTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const cardsQuery = useColumnCards(boardId, column.id, filters);
  const { user: me, role: myRole } = useAuth();
  const cards = useMemo(() => {
    const all = (cardsQuery.data?.pages ?? []).flatMap((p) => p.cards);
    // Employees only see cards assigned to them or created by them (the API returns the whole team's board).
    return myRole === "employee"
      ? all.filter((c) => c.assignedToUserId === me?.id || c.assignedByUserId === me?.id)
      : all;
  }, [cardsQuery.data, myRole, me?.id]);

  const overWip = column.wipLimit != null && column.cardCount > column.wipLimit;

  const submitInline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineTitle.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onQuickAdd(column.id, inlineTitle.trim());
      setInlineTitle("");
      setAddingInline(false);
    } finally {
      setSubmitting(false);
    }
  };

  if (collapsed) {
    return (
      <div className="w-12 shrink-0 rounded-2xl border border-border bg-surface p-2 flex flex-col items-center gap-3 snap-start">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="p-1 rounded-lg hover:bg-surface-muted text-text-muted cursor-pointer"
          title={`Expand ${column.name}`}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: column.color }} />
        <span
          className="text-12 font-bold text-text [writing-mode:vertical-rl] rotate-180 tracking-wide"
        >
          {column.name} ({column.cardCount})
        </span>
      </div>
    );
  }

  return (
    <div
      className={`w-[300px] sm:w-[310px] shrink-0 rounded-2xl border bg-surface-muted/40 flex flex-col max-h-[calc(100vh-250px)] snap-start ${
        overWip ? "border-rose-500/60" : "border-border"
      }`}
    >
      {/* Column Header */}
      <div className="p-3 border-b border-border/70 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="p-0.5 rounded text-text-muted hover:text-text cursor-pointer"
            title="Collapse column"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: column.color }} />
          <h3 className="text-13 font-bold font-outfit text-text truncate">{column.name}</h3>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
              overWip
                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                : "bg-surface text-text-muted border border-border"
            }`}
          >
            {column.cardCount}
            {column.wipLimit ? `/${column.wipLimit}` : ""}
          </span>
        </div>

        {canManageColumns && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onRenameColumn(column)}
              className="px-1.5 py-0.5 rounded text-[11px] text-text-muted hover:text-text hover:bg-surface cursor-pointer"
              title="Edit column"
            >
              Edit
            </button>
            {column.cardCount === 0 && (
              <button
                type="button"
                onClick={() => onDeleteColumn(column)}
                className="p-1 rounded text-text-muted hover:text-rose-500 cursor-pointer"
                title="Delete empty column"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Cards Scroll Area */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 custom-scrollbar min-h-[120px]">
        {cardsQuery.isPending ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="h-24 rounded-xl bg-surface animate-pulse border border-border/50" />
            ))}
          </div>
        ) : cardsQuery.isError ? (
          <div className="p-3 rounded-xl border border-rose-500/40 bg-rose-500/10 text-center space-y-1.5">
            <p className="text-11 text-rose-600 dark:text-rose-400">Failed to load cards</p>
            <button
              type="button"
              onClick={() => void cardsQuery.refetch()}
              className="text-11 font-bold underline cursor-pointer text-rose-600 dark:text-rose-400"
            >
              Retry
            </button>
          </div>
        ) : (
          <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
            {cards.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-border/70 text-center text-11 text-text-muted">
                No cards in {column.name}
              </div>
            ) : (
              cards.map((card) => (
                <KanbanCard
                  key={card.id}
                  card={card}
                  canDrag={canDragCard(card)}
                  onOpen={onOpenCard}
                  onOpenCandidate={onOpenCandidate}
                />
              ))
            )}
          </SortableContext>
        )}

        {cardsQuery.hasNextPage && (
          <button
            type="button"
            disabled={cardsQuery.isFetchingNextPage}
            onClick={() => void cardsQuery.fetchNextPage()}
            className="w-full py-1.5 rounded-lg border border-border bg-surface text-11 font-semibold text-text-muted hover:text-text cursor-pointer disabled:opacity-50"
          >
            {cardsQuery.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        )}
      </div>

      {/* Inline Add Card */}
      {canCreateCard && (
        <div className="p-2 border-t border-border/60 shrink-0">
          {addingInline ? (
            <form onSubmit={(e) => void submitInline(e)} className="space-y-1.5">
              <input
                type="text"
                autoFocus
                value={inlineTitle}
                onChange={(e) => setInlineTitle(e.target.value)}
                placeholder="Task title..."
                className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAddingInline(false);
                    setInlineTitle("");
                  }}
                  className="px-2 py-1 rounded text-11 text-text-muted hover:text-text cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !inlineTitle.trim()}
                  className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-11 font-semibold cursor-pointer disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingInline(true)}
              className="w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-12 font-medium text-text-muted hover:text-text hover:bg-surface cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add card</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Card Detail SlideOver ────────────────────────────────────────────────────

function CardDetailDrawer({
  card,
  teamMembers,
  canEdit,
  canReassign,
  onClose,
}: {
  card: DailyTask;
  teamMembers: Array<{ userId: string; name: string; role: string }>;
  canEdit: boolean;
  canReassign: boolean;
  onClose: () => void;
}) {
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const commentsQuery = useTaskComments(card.id);
  const addComment = useAddTaskComment();
  const checklistQuery = useTaskChecklist(card.id);
  const addChecklist = useAddChecklistItem();
  const toggleChecklist = useToggleChecklistItem();
  const subtasksQuery = useTaskSubtasks(card.id);
  const createTask = useCreateTask();
  const activityQuery = useTaskActivity(card.id);

  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description ?? "");
  const [commentText, setCommentText] = useState("");
  const [checklistText, setChecklistText] = useState("");
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [newLabel, setNewLabel] = useState("");

  useEffect(() => {
    setTitle(card.title);
    setDescription(card.description ?? "");
  }, [card]);

  const saveField = (data: Parameters<typeof updateTask.mutate>[0]["data"], msg = "Task updated") => {
    updateTask.mutate(
      { id: card.id, data },
      {
        onSuccess: () => toast.success(msg),
        onError: (err) => toast.error("Failed to update", { description: err.message }),
      },
    );
  };

  return (
    <SlideOver
      open
      onClose={onClose}
      title="Task Details"
      subtitle={`Created ${card.createdAt ? dayjs(card.createdAt).format("MMM D, YYYY") : card.taskDate}`}
      widthClass="max-w-lg"
    >
      <div className="space-y-5">
        {/* Title & Description */}
        <div className="space-y-2.5">
          <input
            type="text"
            value={title}
            disabled={!canEdit}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              if (canEdit && title.trim() && title.trim() !== card.title) {
                saveField({ title: title.trim() });
              }
            }}
            className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-15 font-bold text-text disabled:opacity-75"
          />
          <textarea
            rows={3}
            value={description}
            disabled={!canEdit}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => {
              if (canEdit && description !== (card.description ?? "")) {
                saveField({ description: description.trim() || null });
              }
            }}
            placeholder="Add description, screening notes, or instructions..."
            className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/30 text-13 text-text disabled:opacity-75"
          />
        </div>

        {/* Metadata Grid */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Assignee</label>
            <select
              value={card.assignedToUserId ?? ""}
              disabled={!canReassign}
              onChange={(e) =>
                saveField({ assignedToUserId: e.target.value || null }, "Assignee updated")
              }
              className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text disabled:opacity-60"
            >
              <option value="">Unassigned</option>
              {teamMembers.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name} ({humanize(m.role)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Priority</label>
            <select
              value={card.priority}
              disabled={!canEdit}
              onChange={(e) => saveField({ priority: e.target.value as TaskPriority }, "Priority updated")}
              className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text disabled:opacity-60"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </select>
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Due Date</label>
            <input
              type="date"
              disabled={!canEdit}
              value={card.dueAt ? dayjs(card.dueAt).format("YYYY-MM-DD") : card.taskDate}
              onChange={(e) =>
                saveField(
                  {
                    taskDate: e.target.value,
                    dueAt: e.target.value ? new Date(`${e.target.value}T18:00:00`).toISOString() : null,
                  },
                  "Due date updated",
                )
              }
              className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Estimate (min)</label>
            <input
              type="number"
              min={0}
              disabled={!canEdit}
              defaultValue={card.estimateMinutes ?? ""}
              onBlur={(e) => {
                if (!canEdit) return;
                const val = e.target.value ? parseInt(e.target.value, 10) : null;
                if (val !== (card.estimateMinutes ?? null)) saveField({ estimateMinutes: val });
              }}
              placeholder="30"
              className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text disabled:opacity-60"
            />
          </div>
        </div>

        {/* Labels */}
        <div className="space-y-1.5">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Labels</p>
          <div className="flex flex-wrap gap-1.5">
            {(card.labels ?? []).map((lbl) => (
              <span
                key={lbl}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary/10 text-primary-text text-11 font-medium"
              >
                {lbl}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => saveField({ labels: card.labels.filter((l) => l !== lbl) })}
                    className="hover:text-rose-500 cursor-pointer"
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
            {canEdit && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newLabel.trim()) return;
                  const next = Array.from(new Set([...(card.labels ?? []), newLabel.trim()]));
                  saveField({ labels: next });
                  setNewLabel("");
                }}
                className="inline-flex gap-1"
              >
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="+ label"
                  className="w-24 px-2 py-0.5 rounded-md border border-border bg-surface text-11 text-text"
                />
              </form>
            )}
          </div>
        </div>

        {/* Checklist */}
        <div className="space-y-2">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Checklist</p>
          <div className="space-y-1.5">
            {(checklistQuery.data?.items ?? []).map((item) => (
              <label key={item.id} className="flex items-center gap-2 text-12 cursor-pointer">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!canEdit}
                  onChange={() =>
                    toggleChecklist.mutate({ taskId: card.id, itemId: item.id, done: !item.done })
                  }
                />
                <span className={item.done ? "line-through text-text-muted" : "text-text"}>
                  {item.text}
                </span>
              </label>
            ))}
          </div>
          {canEdit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!checklistText.trim()) return;
                addChecklist.mutate(
                  { taskId: card.id, text: checklistText.trim() },
                  { onSuccess: () => setChecklistText("") },
                );
              }}
              className="flex gap-1.5"
            >
              <input
                type="text"
                value={checklistText}
                onChange={(e) => setChecklistText(e.target.value)}
                placeholder="Add checklist item..."
                className="flex-1 px-2.5 py-1 rounded-lg border border-border bg-surface text-12 text-text"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-lg bg-surface-muted border border-border text-11 font-semibold text-text cursor-pointer"
              >
                Add
              </button>
            </form>
          )}
        </div>

        {/* Subtasks */}
        <div className="space-y-2">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Subtasks</p>
          <div className="space-y-1">
            {(subtasksQuery.data?.subtasks ?? []).map((st) => (
              <div key={st.id} className="px-2.5 py-1.5 rounded-lg border border-border bg-surface-muted/40 text-12 flex items-center justify-between">
                <span className="truncate">{st.title}</span>
                <span className="text-[10px] text-text-muted capitalize">{st.status.replace("_", " ")}</span>
              </div>
            ))}
          </div>
          {canEdit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!subtaskTitle.trim()) return;
                createTask.mutate(
                  {
                    title: subtaskTitle.trim(),
                    parentTaskId: card.id,
                    boardId: card.boardId ?? undefined,
                    columnId: card.columnId ?? undefined,
                    teamId: card.teamId,
                    assignedToUserId: card.assignedToUserId,
                  },
                  { onSuccess: () => setSubtaskTitle("") },
                );
              }}
              className="flex gap-1.5"
            >
              <input
                type="text"
                value={subtaskTitle}
                onChange={(e) => setSubtaskTitle(e.target.value)}
                placeholder="Add subtask..."
                className="flex-1 px-2.5 py-1 rounded-lg border border-border bg-surface text-12 text-text"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-lg bg-surface-muted border border-border text-11 font-semibold text-text cursor-pointer"
              >
                Add
              </button>
            </form>
          )}
        </div>

        {/* Comments */}
        <div className="space-y-2">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Comments</p>
          <div className="space-y-2 max-h-40 overflow-y-auto">
            {(commentsQuery.data?.comments ?? []).map((c) => (
              <div key={c.id} className="p-2.5 rounded-xl border border-border bg-surface-muted/40 text-12 space-y-0.5">
                <div className="flex items-center justify-between text-[11px] text-text-muted">
                  <strong className="text-text">{c.userName ?? "Member"}</strong>
                  <span>{dayjs(c.createdAt).format("MMM D, h:mm A")}</span>
                </div>
                <p className="text-text">{c.body}</p>
              </div>
            ))}
          </div>
          {canEdit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!commentText.trim()) return;
                addComment.mutate(
                  { taskId: card.id, body: commentText.trim() },
                  { onSuccess: () => setCommentText("") },
                );
              }}
              className="flex gap-1.5"
            >
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Write a comment..."
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-border bg-surface text-12 text-text"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer"
              >
                Post
              </button>
            </form>
          )}
        </div>

        {/* Activity Timeline */}
        {(activityQuery.data?.activity ?? []).length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-border/60">
            <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Activity</p>
            <div className="space-y-1 text-[11px] text-text-muted max-h-28 overflow-y-auto">
              {(activityQuery.data?.activity ?? []).map((act) => (
                <div key={act.id} className="flex items-center justify-between gap-2">
                  <span>
                    <strong className="text-text">{act.actorName ?? "System"}</strong> {act.action}
                  </span>
                  <span>{dayjs(act.createdAt).format("MMM D, h:mm A")}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Archive */}
        {canEdit && (
          <div className="pt-3 border-t border-border flex justify-end">
            <button
              type="button"
              onClick={() =>
                deleteTask.mutate(card.id, {
                  onSuccess: () => {
                    toast.success("Task archived");
                    onClose();
                  },
                  onError: (err) => toast.error("Failed to archive", { description: err.message }),
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-12 font-semibold cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Archive Task</span>
            </button>
          </div>
        )}
      </div>
    </SlideOver>
  );
}

// ─── Main Tasks Page ──────────────────────────────────────────────────────────

export default function Tasks() {
  usePageTitle("Tasks & KPIs");
  const navigate = useNavigate();
  const { user, role } = useAuth();
  const { subscribe } = useSocket();
  const isEmployee = role === "employee";
  const canManageColumns = !isEmployee;

  const teamsQuery = useTeams();
  const teams = teamsQuery.data?.teams ?? [];
  const [selectedTeamId, setSelectedTeamId] = useState<string>("");

  const activeTeamId = useMemo(() => {
    if (selectedTeamId && teams.some((t) => t.id === selectedTeamId)) return selectedTeamId;
    return teams[0]?.id ?? "";
  }, [selectedTeamId, teams]);

  const activeTeam = teams.find((t) => t.id === activeTeamId);

  const [viewMode, setViewMode] = useState<ViewMode>(isEmployee ? "my_tasks" : "board");
  const [swimlaneByAssignee, setSwimlaneByAssignee] = useState(false);
  const [showWorkload, setShowWorkload] = useState(false);

  const [search, setSearch] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [dueFilter, setDueFilter] = useState("");

  const boardQuery = useBoard(activeTeamId || undefined);
  const board = boardQuery.data?.board;
  const columns = boardQuery.data?.columns ?? [];

  // GET /users is team_lead+; employees only need the team member list from /teams.
  const usersQuery = useUsers({ enabled: !isEmployee });
  const teamMembersList = useMemo(() => {
    if (activeTeam?.members?.length) {
      return activeTeam.members.map((m) => ({ userId: m.userId, name: m.name, role: m.role }));
    }
    return (usersQuery.data ?? []).map((u) => ({ userId: u.id, name: u.name, role: u.role }));
  }, [activeTeam, usersQuery.data]);

  const workloadQuery = useWorkload(activeTeamId || undefined, !isEmployee && showWorkload);

  const flatTasksQuery = useTasks({
    teamId: activeTeamId || undefined,
    assignedToUserId: viewMode === "my_tasks" ? user?.id : assigneeFilter || undefined,
    priority: priorityFilter || undefined,
  });

  const createTask = useCreateTask();
  const moveTask = useMoveTask();
  const createColumn = useCreateColumn();
  const updateColumn = useUpdateColumn();
  const deleteColumn = useDeleteColumn();

  const [selectedCard, setSelectedCard] = useState<DailyTask | null>(null);
  const [draggingCard, setDraggingCard] = useState<DailyTask | null>(null);

  // New task modal
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newAssignee, setNewAssignee] = useState(isEmployee ? (user?.id ?? "") : "");
  const [newPriority, setNewPriority] = useState<TaskPriority>("medium");
  const [newDue, setNewDue] = useState(() => dayjs().format("YYYY-MM-DD"));

  // Column modal
  const [colModal, setColModal] = useState<{ mode: "create" | "edit"; col?: TaskColumn } | null>(null);
  const [colName, setColName] = useState("");
  const [colWip, setColWip] = useState("");
  const [colColor, setColColor] = useState("#0EA5E9");

  // Subscribe to team socket room
  useEffect(() => {
    if (!activeTeamId) return;
    const topic = `team:${activeTeamId}` as unknown as Parameters<typeof subscribe>[0];
    return subscribe(topic, () => {});
  }, [activeTeamId, subscribe]);

  useSocketEvent("task:created", () => {
    void boardQuery.refetch();
  });
  useSocketEvent("task:moved", () => {
    void boardQuery.refetch();
  });
  useSocketEvent("task:updated", () => {
    void boardQuery.refetch();
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const canDragCard = (card: DailyTask) => {
    if (!isEmployee) return true;
    return card.assignedToUserId === user?.id;
  };

  const handleDragStart = (e: DragStartEvent) => {
    const card = e.active.data.current?.card as DailyTask | undefined;
    if (card) setDraggingCard(card);
  };

  const handleDragEnd = (e: DragEndEvent) => {
    setDraggingCard(null);
    const { active, over } = e;
    if (!over) return;
    const activeCard = active.data.current?.card as DailyTask | undefined;
    if (!activeCard) return;

    const overCard = over.data.current?.card as DailyTask | undefined;
    const targetColId = overCard?.columnId ?? (columns.some((c) => c.id === over.id) ? String(over.id) : null);
    if (!targetColId) return;

    if (targetColId === activeCard.columnId && over.id === activeCard.id) return;

    moveTask.mutate(
      {
        id: activeCard.id,
        columnId: targetColId,
        afterId: overCard && overCard.id !== activeCard.id ? overCard.id : null,
      },
      {
        onError: (err) => toast.error("Couldn't move card", { description: err.message }),
      },
    );
  };

  const filters = useMemo(
    () => ({
      assignee: viewMode === "my_tasks" ? "me" : assigneeFilter || undefined,
      priority: priorityFilter || undefined,
      q: search.trim() || undefined,
      due: dueFilter || undefined,
    }),
    [viewMode, assigneeFilter, priorityFilter, search, dueFilter],
  );

  const handleCreateNewTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    createTask.mutate(
      {
        title: newTitle.trim(),
        description: newDesc.trim() || null,
        boardId: board?.id,
        teamId: activeTeamId || null,
        assignedToUserId: isEmployee ? user?.id : newAssignee || null,
        priority: newPriority,
        taskDate: newDue || dayjs().format("YYYY-MM-DD"),
        dueAt: newDue ? new Date(`${newDue}T18:00:00`).toISOString() : null,
      },
      {
        onSuccess: () => {
          toast.success("Task created");
          setNewTaskOpen(false);
          setNewTitle("");
          setNewDesc("");
        },
        onError: (err) => toast.error("Failed to create task", { description: err.message }),
      },
    );
  };

  const handleSaveColumn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!board || !colName.trim() || !colModal) return;
    const wip = colWip ? Math.max(1, parseInt(colWip, 10) || 1) : null;
    if (colModal.mode === "create") {
      createColumn.mutate(
        { boardId: board.id, data: { name: colName.trim(), wipLimit: wip, color: colColor } },
        {
          onSuccess: () => {
            toast.success("Column added");
            setColModal(null);
          },
        },
      );
    } else if (colModal.col) {
      updateColumn.mutate(
        { boardId: board.id, colId: colModal.col.id, data: { name: colName.trim(), wipLimit: wip, color: colColor } },
        {
          onSuccess: () => {
            toast.success("Column updated");
            setColModal(null);
          },
        },
      );
    }
  };

  const flatTasks = useMemo(() => {
    let list = flatTasksQuery.data?.tasks ?? [];
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((t) => t.title.toLowerCase().includes(q));
    }
    if (dueFilter === "overdue") list = list.filter((t) => t.isOverdue);
    return list;
  }, [flatTasksQuery.data, search, dueFilter]);

  return (
    <div className="w-full flex flex-col gap-4 pb-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-22 font-bold font-outfit text-text tracking-tight">
              {board?.name ?? "Tasks Board"}
            </h1>
            <p className="text-12 text-text-muted">
              {isEmployee
                ? "Your assigned tasks & team Kanban board"
                : "Team-scoped Kanban board, WIP limits & workload"}
            </p>
          </div>

          {/* Team Switcher */}
          {teams.length > 0 && (
            <select
              value={activeTeamId}
              onChange={(e) => {
                setSelectedTeamId(e.target.value);
                setAssigneeFilter("");
              }}
              aria-label="Select team board"
              className="h-9 px-3 rounded-xl border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
            >
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* View Toggle */}
          <div className="inline-flex items-center p-0.5 rounded-xl bg-surface border border-border text-11 font-semibold">
            {(
              [
                { id: "board", label: "Board", icon: Kanban },
                { id: "list", label: "List", icon: ListIcon },
                { id: "my_tasks", label: "My Tasks", icon: CheckSquare },
                { id: "calendar", label: "Calendar", icon: CalendarIcon },
              ] as const
            ).map((v) => {
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setViewMode(v.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                    viewMode === v.id
                      ? "bg-primary text-primary-foreground"
                      : "text-text-muted hover:text-text"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{v.label}</span>
                </button>
              );
            })}
          </div>

          {!isEmployee && (
            <button
              type="button"
              onClick={() => setShowWorkload((s) => !s)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-12 font-semibold cursor-pointer ${
                showWorkload
                  ? "border-primary bg-primary/10 text-primary-text"
                  : "border-border bg-surface text-text hover:bg-surface-muted"
              }`}
            >
              <BarChart2 className="w-3.5 h-3.5" />
              <span>Workload</span>
            </button>
          )}

          {viewMode === "board" && (
            <button
              type="button"
              onClick={() => setSwimlaneByAssignee((s) => !s)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-12 font-semibold cursor-pointer ${
                swimlaneByAssignee
                  ? "border-primary bg-primary/10 text-primary-text"
                  : "border-border bg-surface text-text hover:bg-surface-muted"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Swimlanes</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setNewTaskOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary text-primary-foreground text-12 font-semibold cursor-pointer hover:opacity-90"
          >
            <Plus className="w-4 h-4" />
            <span>New Task</span>
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="p-2.5 rounded-xl border border-border bg-surface flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-surface-muted/40 text-12 text-text"
          />
        </div>

        <select
          value={assigneeFilter}
          onChange={(e) => setAssigneeFilter(e.target.value)}
          aria-label="Filter by assignee"
          className="h-8 px-2.5 rounded-lg border border-border bg-surface text-12 text-text"
        >
          <option value="">All Assignees</option>
          <option value="me">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
          {teamMembersList.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </select>

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          aria-label="Filter by priority"
          className="h-8 px-2.5 rounded-lg border border-border bg-surface text-12 text-text"
        >
          <option value="">All Priorities</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>

        <select
          value={dueFilter}
          onChange={(e) => setDueFilter(e.target.value)}
          aria-label="Filter by due date"
          className="h-8 px-2.5 rounded-lg border border-border bg-surface text-12 text-text"
        >
          <option value="">Any Due Date</option>
          <option value="overdue">Overdue</option>
          <option value="today">Due Today</option>
          <option value="week">Due This Week</option>
          <option value="none">No Due Date</option>
        </select>

        {canManageColumns && board && viewMode === "board" && (
          <button
            type="button"
            onClick={() => {
              setColName("");
              setColWip("");
              setColColor("#0EA5E9");
              setColModal({ mode: "create" });
            }}
            className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border text-11 font-semibold text-text hover:bg-surface-muted cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Column</span>
          </button>
        )}
      </div>

      {/* Workload Panel (Team Lead / HR / Super Admin) */}
      {showWorkload && !isEmployee && (
        <div className="p-4 rounded-2xl border border-border bg-surface space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-14 font-bold font-outfit text-text flex items-center gap-1.5">
              <Users className="w-4 h-4 text-primary" />
              Team Workload (click a member to filter)
            </h2>
            {assigneeFilter && (
              <button
                type="button"
                onClick={() => setAssigneeFilter("")}
                className="text-11 font-semibold text-primary-text hover:underline cursor-pointer"
              >
                Clear member filter
              </button>
            )}
          </div>
          {workloadQuery.isError ? (
            <p className="text-12 text-rose-500">Failed to load workload.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {(workloadQuery.data?.members ?? []).map((m) => (
                <button
                  key={m.userId}
                  type="button"
                  onClick={() => setAssigneeFilter(assigneeFilter === m.userId ? "" : m.userId)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer space-y-1.5 ${
                    assigneeFilter === m.userId
                      ? "border-primary bg-primary/10"
                      : "border-border bg-surface-muted/40 hover:border-primary/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-12 font-bold text-text truncate">{m.name}</span>
                    {m.overdue > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[10px] font-bold">
                        {m.overdue} overdue
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-text-muted tabular-nums">
                    <span>Open: <strong className="text-text">{m.open}</strong></span>
                    <span>Due 7d: <strong className="text-text">{m.dueThisWeek}</strong></span>
                    <span className="text-emerald-600 dark:text-emerald-400">Done 7d: {m.completed7d}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Error State */}
      {boardQuery.isError && (
        <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-500/10 flex items-center justify-between gap-3 text-rose-600 dark:text-rose-400">
          <div className="flex items-center gap-2 text-13 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>Failed to load Kanban board.</span>
          </div>
          <button
            type="button"
            onClick={() => void boardQuery.refetch()}
            className="px-3 py-1 rounded-lg border border-rose-500/40 text-12 font-bold cursor-pointer inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Main Content */}
      {boardQuery.isPending ? (
        <div className="flex gap-3.5 overflow-x-auto pb-3">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="w-[300px] shrink-0 h-96 rounded-2xl border border-border bg-surface animate-pulse" />
          ))}
        </div>
      ) : viewMode === "board" && board ? (
        swimlaneByAssignee ? (
          <div className="space-y-4">
            {teamMembersList.map((member) => (
              <div key={member.userId} className="rounded-2xl border border-border bg-surface p-3 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Avatar name={member.name} size="sm" />
                  <span className="text-13 font-bold text-text">{member.name}</span>
                  <UserPresenceDot userId={member.userId} />
                  <span className="text-11 text-text-muted">({humanize(member.role)})</span>
                </div>
                <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory">
                  {columns.map((col) => (
                    <KanbanColumn
                      key={`${member.userId}-${col.id}`}
                      column={col}
                      boardId={board.id}
                      filters={{ ...filters, assignee: member.userId }}
                      canManageColumns={false}
                      canCreateCard={false}
                      canDragCard={canDragCard}
                      onOpenCard={setSelectedCard}
                      onQuickAdd={async () => {}}
                      onOpenCandidate={() => navigate("/customers")}
                      onRenameColumn={() => {}}
                      onDeleteColumn={() => {}}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <div className="flex gap-3.5 overflow-x-auto pb-3 snap-x snap-mandatory">
              {columns.map((col) => (
                <KanbanColumn
                  key={col.id}
                  column={col}
                  boardId={board.id}
                  filters={filters}
                  canManageColumns={canManageColumns}
                  canCreateCard={!isEmployee || viewMode === "board"}
                  canDragCard={canDragCard}
                  onOpenCard={setSelectedCard}
                  onQuickAdd={async (colId, title) => {
                    await createTask.mutateAsync({
                      title,
                      boardId: board.id,
                      columnId: colId,
                      teamId: activeTeamId || null,
                      assignedToUserId: isEmployee ? user?.id : assigneeFilter && assigneeFilter !== "unassigned" && assigneeFilter !== "me" ? assigneeFilter : null,
                    });
                    toast.success("Card added");
                  }}
                  onOpenCandidate={() => navigate("/customers")}
                  onRenameColumn={(c) => {
                    setColName(c.name);
                    setColWip(c.wipLimit ? String(c.wipLimit) : "");
                    setColColor(c.color);
                    setColModal({ mode: "edit", col: c });
                  }}
                  onDeleteColumn={(c) =>
                    deleteColumn.mutate(
                      { boardId: board.id, colId: c.id },
                      { onSuccess: () => toast.success("Column removed") },
                    )
                  }
                />
              ))}
            </div>

            <DragOverlay>
              {draggingCard ? (
                <div className="w-[290px] rounded-xl border border-primary bg-surface p-3 shadow-xl opacity-95">
                  <p className="text-13 font-semibold text-text">{draggingCard.title}</p>
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )
      ) : viewMode === "calendar" ? (
        <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
          <h2 className="text-14 font-bold font-outfit text-text">Upcoming Due Dates</h2>
          {flatTasks.length === 0 ? (
            <p className="text-12 text-text-muted py-6 text-center">No scheduled tasks.</p>
          ) : (
            <div className="divide-y divide-border/60">
              {flatTasks.map((t) => (
                <div
                  key={t.id}
                  onClick={() => setSelectedCard(t)}
                  className="py-2.5 flex items-center justify-between gap-3 hover:bg-surface-muted/40 px-2 rounded-lg cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-13 font-semibold text-text truncate">{t.title}</p>
                    <p className="text-11 text-text-muted">
                      {t.assigneeName} · {t.priority}
                    </p>
                  </div>
                  <span className={`text-12 tabular-nums ${dueBadgeClass(t.dueAt, t.isOverdue, t.completedAt)}`}>
                    {t.dueAt ? dayjs(t.dueAt).format("ddd, MMM D") : t.taskDate}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* List / My Tasks View */
        <div className="rounded-2xl border border-border bg-surface overflow-hidden">
          {flatTasksQuery.isPending ? (
            <div className="p-6 space-y-2">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="h-12 rounded-lg bg-surface-muted animate-pulse" />
              ))}
            </div>
          ) : flatTasksQuery.isError ? (
            <div className="p-6 text-center space-y-2">
              <p className="text-13 text-rose-500">Failed to load tasks.</p>
              <button
                type="button"
                onClick={() => void flatTasksQuery.refetch()}
                className="px-3 py-1 rounded-lg border border-border text-12 font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : flatTasks.length === 0 ? (
            <div className="p-8 text-center text-13 text-text-muted">No tasks found.</div>
          ) : (
            <div className="divide-y divide-border/60">
              {flatTasks.map((t) => (
                <div
                  key={t.id}
                  onClick={() => setSelectedCard(t)}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface-muted/40 cursor-pointer"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase ${PRIORITY_STYLE[t.priority]}`}>
                        {t.priority}
                      </span>
                      <p className="text-13 font-semibold text-text truncate">{t.title}</p>
                    </div>
                    <p className="text-11 text-text-muted">
                      Assignee: {t.assigneeName}
                      {t.dueAt ? ` · Due ${dayjs(t.dueAt).format("MMM D")}` : ""}
                    </p>
                  </div>
                  <span className="text-11 font-semibold capitalize px-2.5 py-1 rounded-full bg-surface-muted border border-border text-text shrink-0">
                    {t.status.replace("_", " ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Card Detail Drawer */}
      {selectedCard && (
        <CardDetailDrawer
          card={selectedCard}
          teamMembers={teamMembersList}
          canEdit={!isEmployee || selectedCard.assignedToUserId === user?.id}
          canReassign={!isEmployee}
          onClose={() => setSelectedCard(null)}
        />
      )}

      {/* New Task Modal */}
      <Modal open={newTaskOpen} onClose={() => setNewTaskOpen(false)} title="Create Task">
        <form onSubmit={handleCreateNewTask} className="space-y-3">
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Title *</label>
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. Follow up with shortlisted React candidates"
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Description</label>
            <textarea
              rows={2}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {!isEmployee && (
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Assign To</label>
                <select
                  value={newAssignee}
                  onChange={(e) => setNewAssignee(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-border bg-surface text-12 text-text"
                >
                  <option value="">Unassigned</option>
                  {teamMembersList.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-11 font-semibold text-text-muted mb-1">Priority</label>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as TaskPriority)}
                className="w-full px-2.5 py-2 rounded-xl border border-border bg-surface text-12 text-text"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            <div>
              <label className="block text-11 font-semibold text-text-muted mb-1">Due Date</label>
              <input
                type="date"
                value={newDue}
                onChange={(e) => setNewDue(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-border bg-surface text-12 text-text"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewTaskOpen(false)}
              className="px-3.5 py-2 rounded-xl border border-border text-12 font-semibold text-text cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createTask.isPending}
              className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
            >
              {createTask.isPending ? "Creating…" : "Create Task"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Column Add / Edit Modal */}
      {colModal && (
        <Modal
          open
          onClose={() => setColModal(null)}
          title={colModal.mode === "create" ? "Add Board Column" : `Edit Column — ${colModal.col?.name}`}
        >
          <form onSubmit={handleSaveColumn} className="space-y-3">
            <div>
              <label className="block text-11 font-semibold text-text-muted mb-1">Column Name *</label>
              <input
                type="text"
                required
                value={colName}
                onChange={(e) => setColName(e.target.value)}
                placeholder="e.g. Client Review"
                className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">WIP Limit (optional)</label>
                <input
                  type="number"
                  min={1}
                  value={colWip}
                  onChange={(e) => setColWip(e.target.value)}
                  placeholder="No limit"
                  className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Color</label>
                <input
                  type="color"
                  value={colColor}
                  onChange={(e) => setColColor(e.target.value)}
                  className="h-9 w-16 rounded-lg border border-border bg-surface cursor-pointer p-0.5"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setColModal(null)}
                className="px-3.5 py-2 rounded-xl border border-border text-12 font-semibold text-text cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-12 font-semibold cursor-pointer"
              >
                Save Column
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
