import type {
  CreateInterviewRequest,
  InterviewItem,
  InterviewListResponse,
  InterviewResponse,
  Message,
  UpdateInterviewRequest,
} from "../types/index.ts";
import { api } from "./client.ts";

const enc = encodeURIComponent;

export interface InterviewListParams {
  status?: "upcoming" | "scheduled" | "rescheduled" | "completed" | "cancelled" | "all";
  customerId?: string;
  interviewerUserId?: string;
  mine?: "true" | "false";
  page?: number;
  limit?: number;
}

export const listInterviews = (params: InterviewListParams = {}, signal?: AbortSignal) =>
  api.get<InterviewListResponse>("/interviews", params, signal);

export const listCustomerInterviews = (customerId: string, signal?: AbortSignal) =>
  api.get<InterviewListResponse>(`/customers/${enc(customerId)}/interviews`, undefined, signal);

export const createInterview = (body: CreateInterviewRequest) =>
  api.post<InterviewResponse>("/interviews", body);

export const updateInterview = (id: string, body: UpdateInterviewRequest) =>
  api.patch<InterviewResponse>(`/interviews/${enc(id)}`, body);

export const cancelInterview = (id: string, reason?: string | null) =>
  api.post<InterviewResponse>(`/interviews/${enc(id)}/cancel`, reason ? { reason } : {});

export interface SendInterviewConfirmationResponse {
  ok: true;
  interview: InterviewItem;
  message: Message | null;
  renderedText: string;
}

export const sendInterviewConfirmation = (
  id: string,
  body?: { templateId?: string; variables?: Record<string, string> },
) => api.post<SendInterviewConfirmationResponse>(`/interviews/${enc(id)}/send-confirmation`, body ?? {});
