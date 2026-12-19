import type {
  AssignRequest,
  AssignResponse,
  ClaimRequest,
  ClaimResponse,
  EscalationHistoryResponse,
  EscalationListParams,
  EscalationListResponse,
} from "../types/index.ts";
import { api } from "./client.ts";

/** GET /escalations — staff: only open, assigned to them or unassigned (server-enforced) */
export const listEscalations = (params: EscalationListParams = {}, signal?: AbortSignal) =>
  api.get<EscalationListResponse>("/escalations", params, signal);

/** POST /escalations/:id/assign (admin only) */
export const assignEscalation = (id: string, userId: string | null, note?: string) => {
  const body: AssignRequest = { userId, ...(note ? { note } : {}) };
  return api.post<AssignResponse>(`/escalations/${encodeURIComponent(id)}/assign`, body);
};

/** POST /escalations/:id/claim — pick up an unassigned escalation (staff or admin). */
export const claimEscalation = (id: string, note?: string) => {
  const body: ClaimRequest = note ? { note } : {};
  return api.post<ClaimResponse>(`/escalations/${encodeURIComponent(id)}/claim`, body);
};

/** GET /escalations/:id/history (admin, or the staff member it is assigned to) */
export const getEscalationHistory = (id: string, signal?: AbortSignal) =>
  api.get<EscalationHistoryResponse>(`/escalations/${encodeURIComponent(id)}/history`, undefined, signal);
