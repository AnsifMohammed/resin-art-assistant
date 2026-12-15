import { useState, type FormEvent } from "react";
import dayjs from "dayjs";
import { CheckCircle2, Clock, Plus, Trash2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../hooks/useAuth.ts";
import { useUsers } from "../hooks/useUsers.ts";
import { useCreateTask, useDeleteTask, useEmployeeKPIs, useTasks, useUpdateTask } from "../hooks/useTasks.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { Modal } from "../components/ui/Modal.tsx";

const PRIORITY_STYLE: Record<string, string> = {
  low: "bg-surface-muted text-text-muted",
  medium: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  high: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  urgent: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
};

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-surface-muted text-text-muted",
  in_progress: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  completed: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  overdue: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
};

export default function Tasks() {
  usePageTitle("Daily Tasks");
  const { role } = useAuth();
  const isManager = role !== "employee";

  const [statusFilter, setStatusFilter] = useState<string>("");
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignedToUserId, setAssignedToUserId] = useState("");
  const [priority, setPriority] = useState<"low" | "medium" | "high" | "urgent">("medium");
  const [taskDate, setTaskDate] = useState(() => dayjs().format("YYYY-MM-DD"));

  const tasksQuery = useTasks(statusFilter ? { status: statusFilter } : undefined);
  const usersQuery = useUsers({ enabled: isManager });
  const kpisQuery = useEmployeeKPIs();
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();

  const tasks = tasksQuery.data?.tasks ?? [];
  const teamMembers = usersQuery.data ?? [];
  const kpis = kpisQuery.data?.employeeKpis ?? [];

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !assignedToUserId) {
      toast.error("Please enter a title and select an assignee");
      return;
    }
    createTask.mutate(
      {
        title: title.trim(),
        description: description.trim() || null,
        assignedToUserId,
        priority,
        taskDate,
      },
      {
        onSuccess: () => {
          toast.success("Task assigned");
          setCreateOpen(false);
          setTitle("");
          setDescription("");
        },
        onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to create task"),
      },
    );
  };

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-22 font-bold font-outfit text-text">Daily Tasks & Team KPIs</h1>
          <p className="text-12 text-text-muted">
            {isManager
              ? "Assign daily follow-ups, monitor overdue tasks, and track team KPIs"
              : "Your assigned daily tasks and follow-up checklist"}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-8 rounded-lg border border-border bg-surface px-2.5 text-12 text-text cursor-pointer"
          >
            <option value="">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
            <option value="overdue">Overdue</option>
          </select>

          {isManager && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-12 font-semibold text-primary-foreground hover:brightness-105 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Assign Task
            </button>
          )}
        </div>
      </div>

      {/* Team KPI Scorecard (Managers) */}
      {isManager && kpis.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {kpis.map((emp) => (
            <div key={emp.userId} className="rounded-xl border border-border bg-surface p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <p className="font-semibold text-13 text-text truncate">{emp.name}</p>
                <span className="text-11 font-bold text-primary">{emp.completionRate}%</span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center rounded-lg bg-surface-muted p-2 text-11">
                <div>
                  <p className="font-bold text-text">{emp.completedTasks}/{emp.totalTasks}</p>
                  <p className="text-[10px] text-text-muted">Tasks</p>
                </div>
                <div>
                  <p className="font-bold text-text">{emp.totalLeads}</p>
                  <p className="text-[10px] text-text-muted">Leads</p>
                </div>
                <div>
                  <p className="font-bold text-emerald-600 dark:text-emerald-400">{emp.conversionRate}%</p>
                  <p className="text-[10px] text-text-muted">Placed</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Task Board */}
      <div className="rounded-xl border border-border bg-surface divide-y divide-border/60">
        {tasks.length === 0 ? (
          <div className="p-10 text-center text-text-muted text-13">
            No tasks found. {isManager ? "Click Assign Task to create one." : ""}
          </div>
        ) : (
          tasks.map((t) => (
            <div key={t.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-surface-muted/40">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() =>
                    updateTask.mutate({
                      id: t.id,
                      data: { status: t.status === "completed" ? "pending" : "completed" },
                    })
                  }
                  className={`mt-0.5 rounded-full p-1 transition-colors cursor-pointer ${
                    t.status === "completed"
                      ? "text-emerald-600 bg-emerald-500/15"
                      : t.status === "overdue"
                        ? "text-rose-500 bg-rose-500/10"
                        : "text-text-muted hover:text-primary"
                  }`}
                  title={t.status === "completed" ? "Mark pending" : "Mark completed"}
                >
                  {t.status === "overdue" ? (
                    <AlertTriangle className="w-4 h-4" />
                  ) : t.status === "completed" ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <Clock className="w-4 h-4" />
                  )}
                </button>
                <div className="min-w-0">
                  <p className={`text-13 font-semibold ${t.status === "completed" ? "line-through text-text-muted" : "text-text"}`}>
                    {t.title}
                  </p>
                  {t.description && <p className="text-11 text-text-muted mt-0.5">{t.description}</p>}
                  <div className="flex flex-wrap items-center gap-2 mt-1 text-10 text-text-muted">
                    <span>Assignee: <strong className="text-text">{t.assigneeName}</strong></span>
                    <span>·</span>
                    <span>Date: {t.taskDate}</span>
                    {t.leadName && (
                      <>
                        <span>·</span>
                        <span>Lead: {t.leadName}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className={`px-2 py-0.5 rounded-full text-10 font-semibold capitalize ${PRIORITY_STYLE[t.priority] ?? ""}`}>
                  {t.priority}
                </span>
                <select
                  value={t.status}
                  onChange={(e) => updateTask.mutate({ id: t.id, data: { status: e.target.value } })}
                  className={`px-2 py-0.5 rounded-full text-10 font-semibold border border-border cursor-pointer ${STATUS_STYLE[t.status] ?? ""}`}
                >
                  <option value="pending">Pending</option>
                  <option value="in_progress">In Progress</option>
                  <option value="completed">Completed</option>
                </select>
                {isManager && (
                  <button
                    type="button"
                    onClick={() => deleteTask.mutate(t.id, { onSuccess: () => toast.success("Task deleted") })}
                    className="p-1.5 rounded-md text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                    title="Delete task"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Assign Task Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Assign Daily Task"
        description="Assign a follow-up or screening task to a team member"
        className="sm:max-w-md bg-surface text-text border border-border"
      >
        <form onSubmit={handleCreate} className="p-5 space-y-3.5">
          <div>
            <label className="text-11 font-medium text-text">Task Title</label>
            <input
              type="text"
              required
              placeholder="e.g. Follow up with shortlisted React candidates"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-border bg-surface-muted px-3 py-2 text-13 text-text"
            />
          </div>
          <div>
            <label className="text-11 font-medium text-text">Description</label>
            <textarea
              rows={2}
              placeholder="Optional instructions"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-lg border border-border bg-surface-muted px-3 py-2 text-13 text-text"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-11 font-medium text-text">Assign To</label>
              <select
                required
                value={assignedToUserId}
                onChange={(e) => setAssignedToUserId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-surface-muted px-2.5 py-2 text-12 text-text"
              >
                <option value="">Select member...</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.role.replace("_", " ")})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-11 font-medium text-text">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as typeof priority)}
                className="mt-1 w-full rounded-lg border border-border bg-surface-muted px-2.5 py-2 text-12 text-text"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-11 font-medium text-text">Task Date</label>
            <input
              type="date"
              required
              value={taskDate}
              onChange={(e) => setTaskDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-border bg-surface-muted px-3 py-2 text-12 text-text"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-3 py-1.5 rounded-lg border border-border bg-surface text-12 font-medium text-text cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createTask.isPending}
              className="px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
            >
              {createTask.isPending ? "Saving…" : "Assign Task"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
