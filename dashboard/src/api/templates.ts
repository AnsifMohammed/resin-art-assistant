import type {
  CreateTemplateRequest,
  TemplateListParams,
  TemplateListResponse,
  TemplateResponse,
  UpdateTemplateRequest,
} from "../types/index.ts";
import { api } from "./client.ts";

const enc = encodeURIComponent;

/** GET /templates (admin + staff; staff always get active only). Sorted by category, name. */
export const listTemplates = (params: TemplateListParams = {}, signal?: AbortSignal) =>
  api.get<TemplateListResponse>("/templates", params, signal);

/** GET /templates/:id */
export const getTemplate = (id: string, signal?: AbortSignal) =>
  api.get<TemplateResponse>(`/templates/${enc(id)}`, undefined, signal);

/** POST /templates (admin only). 409 TEMPLATE_NAME_TAKEN, 400 VALIDATION_ERROR with details. */
export const createTemplate = (body: CreateTemplateRequest) => api.post<TemplateResponse>("/templates", body);

/** PATCH /templates/:id (admin only) — any subset of the create fields. */
export const updateTemplate = (id: string, body: UpdateTemplateRequest) =>
  api.patch<TemplateResponse>(`/templates/${enc(id)}`, body);

/** DELETE /templates/:id (admin only) → 204. */
export const deleteTemplate = (id: string) => api.delete<void>(`/templates/${enc(id)}`);

/** POST /templates/:id/duplicate (admin only) → copy named "<name> (Copy)". */
export const duplicateTemplate = (id: string) => api.post<TemplateResponse>(`/templates/${enc(id)}/duplicate`);

/** GET /templates/categories — default categories + any custom ones in use. */
export const fetchTemplateCategories = (signal?: AbortSignal) =>
  api.get<{ categories: string[] }>("/templates/categories", undefined, signal);

export const deleteTemplateCategory = (category: string) =>
  api.delete<{ ok: boolean }>(`/templates/categories/${encodeURIComponent(category)}`);

/** POST /templates/sync (admin only) — pull template status/names from Meta and update local rows. */
export const syncTemplatesFromMeta = () =>
  api.post<{ synced: number; updated: number; metaTemplates: number }>("/templates/sync");

/** POST /templates/:id/submit-to-meta (admin only) — submit a local template to Meta for review. */
export const submitTemplateToMeta = (id: string, opts: { category?: string; language?: string } = {}) =>
  api.post<{ metaId: string; metaName: string; status: string }>(`/templates/${enc(id)}/submit-to-meta`, opts);
