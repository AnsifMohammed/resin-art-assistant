import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addChecklistItem,
  addTaskComment,
  bulkTasks,
  createColumn,
  createTask,
  deleteColumn,
  deleteTask,
  getBoard,
  getEmployeeKPIs,
  getWorkload,
  listColumnCards,
  listTaskActivity,
  listTaskChecklist,
  listTaskComments,
  listTasks,
  listTaskSubtasks,
  moveTask,
  toggleChecklistItem,
  updateColumn,
  updateTask,
} from "../api/tasks.ts";

export function useBoard(teamId?: string) {
  return useQuery({
    queryKey: ["boards", teamId ?? "default"],
    queryFn: () => getBoard(teamId),
  });
}

export function useColumnCards(
  boardId: string | undefined,
  columnId: string,
  filters: {
    assignee?: string | undefined;
    priority?: string | undefined;
    label?: string | undefined;
    q?: string | undefined;
    due?: string | undefined;
  },
) {
  return useInfiniteQuery({
    queryKey: ["board-cards", boardId, columnId, filters],
    queryFn: ({ pageParam }) =>
      listColumnCards(boardId!, {
        columnId,
        cursor: pageParam as string | undefined,
        limit: 25,
        ...filters,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
    enabled: Boolean(boardId && columnId),
  });
}

export function useTasks(params?: {
  assignedToUserId?: string | undefined;
  teamId?: string | undefined;
  boardId?: string | undefined;
  columnId?: string | undefined;
  taskDate?: string | undefined;
  status?: string | undefined;
  priority?: string | undefined;
  limit?: number | undefined;
}) {
  return useQuery({
    queryKey: ["tasks", params],
    queryFn: () => listTasks(params),
  });
}

export function useWorkload(teamId?: string, enabled = true) {
  return useQuery({
    queryKey: ["tasks-workload", teamId ?? "all"],
    queryFn: () => getWorkload(teamId),
    enabled,
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createTask,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["tasks-workload"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateTask>[1] }) =>
      updateTask(id, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["tasks-workload"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
      void qc.invalidateQueries({ queryKey: ["task-activity"] });
    },
  });
}

export function useMoveTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      columnId,
      beforeId,
      afterId,
    }: {
      id: string;
      columnId: string;
      beforeId?: string | null;
      afterId?: string | null;
    }) => moveTask(id, { columnId, beforeId, afterId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["tasks-workload"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useBulkTasks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: bulkTasks,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["tasks-workload"] });
    },
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteTask,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["tasks-workload"] });
      void qc.invalidateQueries({ queryKey: ["employee-kpis"] });
    },
  });
}

export function useCreateColumn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, data }: { boardId: string; data: Parameters<typeof createColumn>[1] }) =>
      createColumn(boardId, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["boards"] });
    },
  });
}

export function useUpdateColumn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, colId, data }: { boardId: string; colId: string; data: Parameters<typeof updateColumn>[2] }) =>
      updateColumn(boardId, colId, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["boards"] });
    },
  });
}

export function useDeleteColumn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, colId }: { boardId: string; colId: string }) => deleteColumn(boardId, colId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["boards"] });
    },
  });
}

export function useTaskComments(taskId: string | undefined) {
  return useQuery({
    queryKey: ["task-comments", taskId],
    queryFn: () => listTaskComments(taskId!),
    enabled: Boolean(taskId),
  });
}

export function useAddTaskComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, body }: { taskId: string; body: string }) => addTaskComment(taskId, body),
    onSuccess: (_res, { taskId }) => {
      void qc.invalidateQueries({ queryKey: ["task-comments", taskId] });
      void qc.invalidateQueries({ queryKey: ["task-activity", taskId] });
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
    },
  });
}

export function useTaskChecklist(taskId: string | undefined) {
  return useQuery({
    queryKey: ["task-checklist", taskId],
    queryFn: () => listTaskChecklist(taskId!),
    enabled: Boolean(taskId),
  });
}

export function useAddChecklistItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, text }: { taskId: string; text: string }) => addChecklistItem(taskId, text),
    onSuccess: (_res, { taskId }) => {
      void qc.invalidateQueries({ queryKey: ["task-checklist", taskId] });
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
    },
  });
}

export function useToggleChecklistItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, itemId, done }: { taskId: string; itemId: string; done: boolean }) =>
      toggleChecklistItem(taskId, itemId, done),
    onSuccess: (_res, { taskId }) => {
      void qc.invalidateQueries({ queryKey: ["task-checklist", taskId] });
      void qc.invalidateQueries({ queryKey: ["board-cards"] });
    },
  });
}

export function useTaskSubtasks(taskId: string | undefined) {
  return useQuery({
    queryKey: ["task-subtasks", taskId],
    queryFn: () => listTaskSubtasks(taskId!),
    enabled: Boolean(taskId),
  });
}

export function useTaskActivity(taskId: string | undefined) {
  return useQuery({
    queryKey: ["task-activity", taskId],
    queryFn: () => listTaskActivity(taskId!),
    enabled: Boolean(taskId),
  });
}

export function useEmployeeKPIs(teamId?: string) {
  return useQuery({
    queryKey: ["employee-kpis", teamId ?? "all"],
    queryFn: () => getEmployeeKPIs(teamId),
  });
}
