import type {
  CustomerListParams,
  CustomerListResponse,
  CustomerOrdersResponse,
  CustomerResponse,
  UpdateCustomerRequest,
} from "../types/index.ts";
import { API_BASE_URL, ApiError, api, getToken } from "./client.ts";

const enc = encodeURIComponent;

/** GET /customers (admin/team_lead). Default limit 24; counts are business-wide per segment. */
export const listCustomers = (params: CustomerListParams = {}, signal?: AbortSignal) =>
  api.get<CustomerListResponse>("/customers", params, signal);

/** GET /customers/:id */
export const getCustomer = (id: string, signal?: AbortSignal) =>
  api.get<CustomerResponse>(`/customers/${enc(id)}`, undefined, signal);

/** PATCH /customers/:id */
export const updateCustomer = (id: string, body: UpdateCustomerRequest) =>
  api.patch<CustomerResponse>(`/customers/${enc(id)}`, body);

/** GET /customers/:id/orders — newest first, deleted excluded (cancelled included). */
export const getCustomerOrders = (id: string, signal?: AbortSignal) =>
  api.get<CustomerOrdersResponse>(`/customers/${enc(id)}/orders`, undefined, signal);

export interface CreateLeadRequest {
  name: string;
  handleOrPhone: string;
  channel?: "whatsapp" | "instagram";
  roleApplied?: string | null;
  source?: string | null;
  city?: string | null;
  notes?: string | null;
  leadStage?: "new" | "screened" | "shortlisted" | "interview" | "placed" | "rejected";
  experienceYears?: number | null;
  experienceLevel?: string | null;
  skills?: string[];
  leadCategory?: string | null;
  assignedToUserId?: string | null;
}

export interface ImportLeadsResponse {
  created: number;
  createdCount: number;
  skippedDuplicates: number;
  errors: Array<{ index: number; handleOrPhone: string; reason: string }>;
}

export interface ImportPreviewRowInput {
  name?: string;
  handleOrPhone?: string;
  channel?: string;
  roleApplied?: string | null;
  source?: string | null;
  city?: string | null;
  experienceYears?: number | string | null;
  skills?: string[] | string;
  notes?: string | null;
}

export interface ImportPreviewRowResult {
  rowNumber: number;
  status: "valid" | "duplicate" | "error";
  errors: string[];
  data: {
    name: string;
    handleOrPhone: string;
    channel: "whatsapp" | "instagram";
    roleApplied: string | null;
    source: string | null;
    city: string | null;
    experienceYears: number | null;
    skills: string[];
    notes: string | null;
  };
}

export interface ImportPreviewResponse {
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  rows: ImportPreviewRowResult[];
}

export interface ResumeUploadResponse {
  ok: true;
  resume: {
    customerId: string;
    url: string;
    downloadPath: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
  };
}

/** POST /customers — create a manual candidate */
export const createCustomer = (body: CreateLeadRequest) =>
  api.post<CustomerResponse>("/customers", body);

/** POST /customers/import/preview — validate CSV rows and check duplicates */
export const previewImportCustomers = (rows: ImportPreviewRowInput[]) =>
  api.post<ImportPreviewResponse>("/customers/import/preview", { rows });

/** POST /customers/import — bulk candidate import */
export const importCustomers = (leads: CreateLeadRequest[]) =>
  api.post<ImportLeadsResponse>("/customers/import", { leads });

/** GET /customers/import/template — download CSV template with auth header */
export async function downloadCandidatesCsvTemplate(): Promise<void> {
  const token = getToken();
  const res = await fetch(`${API_BASE_URL}/customers/import/template`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    throw new ApiError({ status: res.status, message: "Failed to download template", code: `HTTP_${res.status}` });
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "knowvya-candidates-template.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** POST /customers/:id/resume — upload PDF/DOC/DOCX resume */
export function uploadCustomerResume(customerId: string, file: File, signal?: AbortSignal) {
  const formData = new FormData();
  formData.append("file", file);
  return api.upload<ResumeUploadResponse>(`/customers/${enc(customerId)}/resume`, formData, signal);
}

/** GET /customers/:id/resume — role-gated view or download */
export async function openOrDownloadCustomerResume(
  customerId: string,
  mode: "view" | "download",
  fallbackName?: string | null,
): Promise<void> {
  const token = getToken();
  const qs = mode === "download" ? "?download=1" : "";
  const res = await fetch(`${API_BASE_URL}/customers/${enc(customerId)}/resume${qs}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let msg = "Could not load resume";
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) msg = json.error;
    } catch {
      /* ignore */
    }
    throw new ApiError({ status: res.status, message: msg, code: `HTTP_${res.status}` });
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (mode === "view") {
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } else {
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName || "candidate-resume.pdf";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}
