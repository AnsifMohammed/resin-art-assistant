/**
 * Employee-track types: presence, login activity, attendance rules and the
 * `workforceLive` analytics block. Mirrors the API contract in the employee-track spec.
 */

export type PresenceStatus = "online" | "idle" | "offline";

export type ManualStatus = "available" | "busy" | "dnd" | "brb" | "away" | "offline";

export type EffectivePresenceStatus = "available" | "busy" | "dnd" | "brb" | "away" | "idle" | "offline";

export interface PresenceUser {
  userId: string;
  name: string;
  role: string;
  teamId: string | null;
  status: PresenceStatus;
  manualStatus?: ManualStatus | null | undefined;
  statusMessage?: string | null | undefined;
  expiresAt?: string | null | undefined;
  effectiveStatus?: EffectivePresenceStatus | undefined;
  statusSince: string | null;
  lastSeenAt: string | null;
}

export type PresenceBreakdown = Record<EffectivePresenceStatus, number>;

export interface PresenceCounts {
  online: number;
  idle: number;
  offline: number;
}

/** GET /presence (scoped server-side: HR+ all, team lead own team, employee self or own team when includeTeam=true). */
export interface PresenceResponse {
  users: PresenceUser[];
  counts: PresenceCounts;
  breakdown?: PresenceBreakdown | undefined;
}

/** GET /presence/me */
export interface MyPresenceStatusResponse {
  manualStatus: ManualStatus | null;
  statusMessage: string | null;
  expiresAt: string | null;
  automaticStatus: PresenceStatus;
  effectiveStatus: EffectivePresenceStatus;
  timezone?: string | undefined;
}

/** PUT /presence/me/status */
export interface UpdateMyStatusRequest {
  manualStatus: ManualStatus | null;
  statusMessage?: string | null | undefined;
  expiresAt?: string | null | undefined;
}

export interface PresenceSummaryUser {
  userId: string;
  name: string;
  activeMinutes: number;
  idleMinutes: number;
}

/** GET /presence/summary?date= (HR+). */
export interface PresenceSummaryResponse {
  users: PresenceSummaryUser[];
}

export type LoginFailureReason =
  | "invalid_credentials"
  | "deactivated"
  | "mfa_failed"
  | "mfa_required"
  | "rate_limited";

export interface LoginEvent {
  id: string;
  userId: string | null;
  userName: string | null;
  emailAttempted: string;
  success: boolean;
  failureReason: LoginFailureReason | null;
  mfaUsed: boolean;
  ip: string | null;
  deviceLabel: string | null;
  createdAt: string;
}

export interface LoginEventsParams {
  userId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  success?: boolean | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

export interface LoginEventsResponse {
  events: LoginEvent[];
  total: number;
}

export interface LoginSummaryUser {
  userId: string;
  name: string;
  role: string;
  lastLoginAt: string | null;
  firstLoginToday: string | null;
  lateToday: boolean;
  lateByMinutes: number | null;
  failed24h: number;
  newDeviceToday: boolean;
}

export interface LoginSummaryResponse {
  users: LoginSummaryUser[];
}

export interface MyAttendanceToday {
  status: "present" | "late" | "half_day" | "absent" | string;
  lateByMinutes: number | null;
  source: "login" | "manual" | null;
}

/** GET /login-events/me. */
export interface MyLoginEventsResponse {
  events: LoginEvent[];
  firstLoginToday: string | null;
  attendanceToday: MyAttendanceToday | null;
}

export interface AttendanceSettings {
  autoAttendanceFromLogin: boolean;
  shiftStart: string;
  lateGraceMinutes: number;
  workingDays: number[];
  timezone: string;
}

export interface PresenceSettings {
  enabled: boolean;
  idleMinutes: number;
}

export interface WorkforceLive {
  presence: PresenceCounts;
  attendanceToday: {
    present: number;
    late: number;
    absent: number;
    total: number;
    attendanceRate: number;
  };
  lateTrend: Array<{ date: string; present: number; late: number }>;
  avgFirstLoginTime: string | null;
  profileCompletionAvg: number;
  mfaAdoption: { enabled: number; total: number; percent: number };
  failedLogins24h: number;
  topLate: Array<{ userId: string; name: string; lateCount: number }>;
}
