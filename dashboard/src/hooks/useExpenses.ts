import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createExpense,
  createExpenseCategory,
  createExpenseField,
  deleteExpense,
  getExpenseSummary,
  listExpenseCategories,
  listExpenseFields,
  listExpenses,
  updateExpense,
  updateExpenseCategory,
  updateExpenseField,
} from "../api/expenses.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type {
  CreateCategoryPayload,
  CreateExpensePayload,
  CreateFieldPayload,
  ExpenseListParams,
  UpdateCategoryPayload,
  UpdateFieldPayload,
} from "../types/expenses.ts";

export function useExpensesList(params: ExpenseListParams = {}) {
  return useQuery({
    queryKey: queryKeys.expenses.list(params),
    queryFn: ({ signal }) => listExpenses(params, signal),
    placeholderData: (prev) => prev,
  });
}

export function useExpenseSummary(params: { from?: string | undefined; to?: string | undefined } = {}) {
  return useQuery({
    queryKey: queryKeys.expenses.summary(params),
    queryFn: ({ signal }) => getExpenseSummary(params, signal),
  });
}

export function useExpenseCategories(includeInactive = true) {
  return useQuery({
    queryKey: queryKeys.expenses.categories(includeInactive),
    queryFn: ({ signal }) => listExpenseCategories(includeInactive, signal),
    select: (res) => res.categories,
  });
}

export function useExpenseFields(includeInactive = true) {
  return useQuery({
    queryKey: queryKeys.expenses.fields(includeInactive),
    queryFn: ({ signal }) => listExpenseFields(includeInactive, signal),
    select: (res) => res.fields,
  });
}

export function useCreateExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateExpensePayload) => createExpense(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useUpdateExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<CreateExpensePayload> }) => updateExpense(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useDeleteExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteExpense(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useCreateExpenseCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCategoryPayload) => createExpenseCategory(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useUpdateExpenseCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateCategoryPayload }) => updateExpenseCategory(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useCreateExpenseField() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateFieldPayload) => createExpenseField(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}

export function useUpdateExpenseField() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateFieldPayload }) => updateExpenseField(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.expenses.all });
    },
  });
}
