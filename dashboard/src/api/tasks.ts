import { api } from "./client.ts";

export interface DailyTask {
  id: string;
  businessId: string;
  title: string;
  description: string | null;
  assignedToUserId: string;
  assignedByUserId: string;
  leadId: string | null;
  priority: "low" | "medium" | "high" | "urgent";
  taskDate: string;
  dueAt: string | null;
  status: "pending" | "in_progress" | "completed" | "overdue";
  completedAt: string | null;
  remarks: string | null;
  assigneeName: string;
  assigneeEmail: string;
  leadName: string | null;
  leadPhone: string | null;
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
}

export const listTasks = (params?: {
  assignedToUserId?: string;
  taskDate?: string;
  status?: string;
  priority?: string;
}) => api.get<{ tasks: DailyTask[] }>("/tasks", params);

export const createTask = (body: {
  title: string;
  description?: string | null;
  assignedToUserId: string;
  leadId?: string | null;
  priority?: "low" | "medium" | "high" | "urgent";
  taskDate: string;
  dueAt?: string | null;
}) => api.post<{ task: DailyTask }>("/tasks", body);

export const updateTask = (
  id: string,
  body: { status?: string; remarks?: string | null; priority?: string },
) => api.patch<{ task: DailyTask }>(`/tasks/${id}`, body);

export const deleteTask = (id: string) => api.delete<void>(`/tasks/${id}`);

export const getEmployeeKPIs = () => api.get<EmployeeKPIsResponse>("/analytics/employee-kpis");
