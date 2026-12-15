import { api } from "./client.ts";

export interface AttendanceRecord {
  id: string;
  userId: string;
  businessId: string;
  workDate: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  totalHours: number | null;
  status: "present" | "late" | "half_day" | "absent";
  breakMinutes: number;
  notes: string | null;
  userName?: string;
  userEmail?: string;
  userRole?: string;
}

export interface HRStatusResponse {
  workDate: string;
  checkedIn: boolean;
  checkedOut: boolean;
  record: AttendanceRecord | null;
}

export interface LoginSession {
  id: string;
  userId: string;
  loginAt: string;
  logoutAt: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  userName: string;
  userEmail: string;
  userRole: string;
}

export const getHRStatus = () => api.get<HRStatusResponse>("/hr/status");

export const checkInHR = (notes?: string) =>
  api.post<{ record: AttendanceRecord }>("/hr/check-in", notes ? { notes } : {});

export const checkOutHR = () => api.post<{ record: AttendanceRecord }>("/hr/check-out", {});

export const listAttendance = (params?: {
  userId?: string;
  from?: string;
  to?: string;
  status?: string;
}) => api.get<{ records: AttendanceRecord[] }>("/hr/attendance", params);

export const listLoginHistory = (params?: { userId?: string; page?: number; limit?: number }) =>
  api.get<{ sessions: LoginSession[]; pagination: { page: number; limit: number; total: number } }>(
    "/hr/login-history",
    params,
  );
