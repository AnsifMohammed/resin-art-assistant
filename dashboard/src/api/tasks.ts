import { api } from "./client.ts";

export type TaskPriority = "low" | "medium" | "high" | "urgent";
export type TaskStatus = "pending" | "in_progress" | "completed" | "overdue";

export interface DailyTask {
  id: string;
  businessId: string;
  boardId: string | null;
  columnId: string | null;
  position: string;
  teamId: string | null;
  title: string;
  description: string | null;
  assignedToUserId: string | null;
  assignedByUserId: string;
  reporterId: string | null;
  leadId: string | null;
  parentTaskId: string | null;
  priority: TaskPriority;
  labels: string[];
  taskDate: string;
  startDate: string | null;
  dueAt: string | null;
  estimateMinutes: number | null;
  status: TaskStatus;
  isOverdue: boolean;
  completedAt: string | null;
  archivedAt: string | null;
  remarks: string | null;
  assigneeName: string;
  assigneeEmail: string;
  leadName: string | null;
  leadPhone: string | null;
  commentCount?: number;
  checklistTotal?: number;
  checklistDone?: number;
  subtaskCount?: number;
  createdAt?: string;
}

export interface TaskBoard {
  id: string;
  businessId: string;
  teamId: string | null;
  name: string;
  isDefault: boolean;
}

export interface TaskColumn {
  id: string;
  boardId: string;
  businessId: string;
  name: string;
  key: string;
  position: number;
  wipLimit: number | null;
  isDone: boolean;
  color: string;
  cardCount: number;
}

export interface TaskComment {
  id: string;
  taskId: string;
  userId: string;
  body: string;
  createdAt: string;
  userName: string | null;
  userRole: string | null;
}

export interface TaskChecklistItem {
  id: string;
  taskId: string;
  text: string;
  done: boolean;
  position: number;
}

export interface TaskActivityItem {
  id: string;
  action: string;
  fromJson: Record<string, unknown> | null;
  toJson: Record<string, unknown> | null;
  createdAt: string;
  actorName: string | null;
}

export interface WorkloadMember {
  userId: string;
  name: string;
  role: string;
  open: number;
  overdue: number;
  dueThisWeek: number;
  completed7d: number;
}

export interface TeamRollup {
  teamId: string;
  name: string;
  color: string;
  memberCount: number;
  checkedIn: number;
  totalTasks: number;
  completedTasks: number;
  overdueTasks: number;
  totalLeads: number;
  placedLeads: number;
  conversionRate: number;
}

export interface EmployeeKPI {
  userId: string;
  name: string;
  role: string;
  checkedIn: boolean;
  checkedOut: boolean;
  attendanceStatus: string;
  totalTasks: number;
  completedTasks: number;
  overdueTasks: number;
  completionRate: number;
  totalLeads: number;
  placedLeads: number;
  conversionRate: number;
}

export interface EmployeeKPIsResponse {
  workDate: string;
  workforce: {
    totalActive: number;
    checkedIn: number;
    checkedOut: number;
    absent: number;
  };
  leadFunnel: Array<{ stage: string; count: number }>;
  employeeKpis: EmployeeKPI[];
  teamRollups?: TeamRollup[];
}

export const getBoard = (teamId?: string) =>
  api.get<{ board: TaskBoard; columns: TaskColumn[] }>("/boards", teamId ? { teamId } : undefined);

export const listColumnCards = (
  boardId: string,
  params: {
    columnId: string;
    cursor?: string | undefined;
    limit?: number | undefined;
    assignee?: string | undefined;
    priority?: string | undefined;
    label?: string | undefined;
    q?: string | undefined;
    due?: string | undefined;
  },
) =>
  api.get<{ cards: DailyTask[]; nextCursor: string | null; hasMore: boolean }>(
    `/boards/${encodeURIComponent(boardId)}/cards`,
    params,
  );

export const createColumn = (
  boardId: string,
  body: { name: string; wipLimit?: number | null; isDone?: boolean; color?: string },
) => api.post<{ column: TaskColumn }>(`/boards/${encodeURIComponent(boardId)}/columns`, body);

export const updateColumn = (
  boardId: string,
  colId: string,
  body: { name?: string; position?: number; wipLimit?: number | null; isDone?: boolean; color?: string },
) => api.patch<{ column: TaskColumn }>(`/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(colId)}`, body);

export const deleteColumn = (boardId: string, colId: string) =>
  api.delete<{ ok: boolean }>(`/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(colId)}`);

export const listTasks = (params?: {
  assignedToUserId?: string | undefined;
  teamId?: string | undefined;
  boardId?: string | undefined;
  columnId?: string | undefined;
  taskDate?: string | undefined;
  status?: string | undefined;
  priority?: string | undefined;
  limit?: number | undefined;
}) => api.get<{ tasks: DailyTask[] }>("/tasks", params);

export const createTask = (body: {
  title: string;
  description?: string | null | undefined;
  boardId?: string | undefined;
  columnId?: string | undefined;
  teamId?: string | null | undefined;
  assignedToUserId?: string | null | undefined;
  leadId?: string | null | undefined;
  parentTaskId?: string | null | undefined;
  priority?: TaskPriority | undefined;
  labels?: string[] | undefined;
  taskDate?: string | undefined;
  dueAt?: string | null | undefined;
  estimateMinutes?: number | null | undefined;
}) => api.post<{ task: DailyTask }>("/tasks", body);

export const updateTask = (
  id: string,
  body: {
    title?: string;
    description?: string | null;
    assignedToUserId?: string | null;
    leadId?: string | null;
    priority?: TaskPriority;
    labels?: string[];
    taskDate?: string;
    dueAt?: string | null;
    estimateMinutes?: number | null;
    status?: string;
    remarks?: string | null;
  },
) => api.patch<{ task: DailyTask }>(`/tasks/${encodeURIComponent(id)}`, body);

export const moveTask = (
  id: string,
  body: { columnId: string; beforeId?: string | null | undefined; afterId?: string | null | undefined },
) => api.post<{ task: DailyTask }>(`/tasks/${encodeURIComponent(id)}/move`, body);

export const bulkTasks = (body: {
  taskIds: string[];
  action: "assign" | "move" | "archive" | "priority";
  assignedToUserId?: string | null;
  columnId?: string;
  priority?: TaskPriority;
}) => api.post<{ updatedCount: number }>("/tasks/bulk", body);

export const deleteTask = (id: string) => api.delete<{ ok: boolean }>(`/tasks/${encodeURIComponent(id)}`);

export const getWorkload = (teamId?: string) =>
  api.get<{ members: WorkloadMember[] }>("/tasks/workload", teamId ? { teamId } : undefined);

export const listTaskComments = (taskId: string) =>
  api.get<{ comments: TaskComment[] }>(`/tasks/${encodeURIComponent(taskId)}/comments`);

export const addTaskComment = (taskId: string, body: string) =>
  api.post<{ comment: TaskComment }>(`/tasks/${encodeURIComponent(taskId)}/comments`, { body });

export const listTaskChecklist = (taskId: string) =>
  api.get<{ items: TaskChecklistItem[] }>(`/tasks/${encodeURIComponent(taskId)}/checklist`);

export const addChecklistItem = (taskId: string, text: string) =>
  api.post<{ item: TaskChecklistItem }>(`/tasks/${encodeURIComponent(taskId)}/checklist`, { text });

export const toggleChecklistItem = (taskId: string, itemId: string, done: boolean) =>
  api.patch<{ item: TaskChecklistItem }>(`/tasks/${encodeURIComponent(taskId)}/checklist/${encodeURIComponent(itemId)}`, { done });

export const listTaskSubtasks = (taskId: string) =>
  api.get<{ subtasks: DailyTask[] }>(`/tasks/${encodeURIComponent(taskId)}/subtasks`);

export const listTaskActivity = (taskId: string) =>
  api.get<{ activity: TaskActivityItem[] }>(`/tasks/${encodeURIComponent(taskId)}/activity`);

export const getEmployeeKPIs = (teamId?: string) =>
  api.get<EmployeeKPIsResponse>("/analytics/employee-kpis", teamId ? { teamId } : undefined);
