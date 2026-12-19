import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { assignEscalation, claimEscalation, getEscalationHistory, listEscalations } from "../api/escalations.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { EscalationListParams } from "../types/index.ts";

/** GET /escalations. Server scopes staff to open + (assigned to them | unassigned). */
export function useEscalations(params: EscalationListParams = {}) {
  return useQuery({
    queryKey: queryKeys.escalations.list(params),
    queryFn: ({ signal }) => listEscalations(params, signal),
    select: (res) => res.escalations,
  });
}

/** Admin only: POST /escalations/:id/assign. userId null = unassign. */
export function useAssignEscalation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ escalationId, userId, note }: { escalationId: string; userId: string | null; note?: string }) =>
      assignEscalation(escalationId, userId, note),
    onSettled: (res) => {
      void qc.invalidateQueries({ queryKey: queryKeys.escalations.all });
      if (res) {
        void qc.invalidateQueries({ queryKey: queryKeys.conversations.detail(res.escalation.conversationId) });
      }
      void qc.invalidateQueries({ queryKey: queryKeys.conversations.lists() });
    },
  });
}

/**
 * POST /escalations/:id/claim: staff/admin picks up an unassigned escalation.
 * Also settles on 409 (someone else got it first) so the queue refetches.
 */
export function useClaimEscalation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ escalationId, note }: { escalationId: string; conversationId?: string; note?: string }) =>
      claimEscalation(escalationId, note),
    onSettled: (res, _err, vars) => {
      void qc.invalidateQueries({ queryKey: queryKeys.escalations.all });
      const conversationId = res?.escalation.conversationId ?? vars.conversationId;
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: queryKeys.conversations.detail(conversationId) });
      }
      void qc.invalidateQueries({ queryKey: queryKeys.conversations.lists() });
    },
  });
}

/** GET /escalations/:id/history. Pass enabled=false until the timeline is opened. */
export function useEscalationHistory(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.escalations.history(id ?? ""),
    queryFn: () => getEscalationHistory(id ?? ""),
    select: (res) => res.history,
    enabled: enabled && Boolean(id),
  });
}
