import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createTask, deleteTask, getEmployeeKPIs, listTasks, updateTask } from "../api/tasks.ts";

export function useTasks(params?: {
  assignedToUserId?: string;
  taskDate?: string;
  status?: string;
  priority?: string;
}) {
  return useQuery({
    queryKey: ["tasks", params],
    queryFn: () => listTasks(params),
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createTask,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: { status?: string; remarks?: string | null } }) =>
      updateTask(id, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteTask,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useEmployeeKPIs() {
  return useQuery({
    queryKey: ["employee-kpis"],
    queryFn: getEmployeeKPIs,
  });
}
