import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  cancelInterview,
  createInterview,
  listCustomerInterviews,
  listInterviews,
  sendInterviewConfirmation,
  updateInterview,
  type InterviewListParams,
} from "../api/interviews.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { CreateInterviewRequest, UpdateInterviewRequest } from "../types/index.ts";

export function useInterviews(params: InterviewListParams = {}, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.interviews.list(params as Record<string, unknown>),
    queryFn: ({ signal }) => listInterviews(params, signal),
    enabled: opts.enabled ?? true,
  });
}

export function useCustomerInterviews(customerId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.interviews.byCustomer(customerId ?? ""),
    queryFn: ({ signal }) => listCustomerInterviews(customerId as string, signal),
    select: (res) => res.interviews,
    enabled: Boolean(customerId),
  });
}

export function useCreateInterview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateInterviewRequest) => createInterview(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.interviews.all });
      void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
    },
  });
}

export function useUpdateInterview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateInterviewRequest }) => updateInterview(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.interviews.all });
      void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
    },
  });
}

export function useCancelInterview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string | null }) => cancelInterview(id, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.interviews.all });
      void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
    },
  });
}

export function useSendInterviewConfirmation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, templateId }: { id: string; templateId?: string }) =>
      sendInterviewConfirmation(id, templateId ? { templateId } : undefined),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.interviews.all });
      void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
      void qc.invalidateQueries({ queryKey: queryKeys.conversations.all });
    },
  });
}
