import type { ProfileInput, ProfileResponse, OkResponse } from "../types/index.ts";
import { api } from "./client.ts";

/** GET /profile/me */
export const getMyProfile = (signal?: AbortSignal) => api.get<ProfileResponse>("/profile/me", undefined, signal);

/** PUT /profile/me — partial update; employeeCode is ignored for self-service. */
export const updateMyProfile = (body: ProfileInput) => api.put<ProfileResponse>("/profile/me", body);

/** GET /users/:id/profile (HR+) */
export const getUserProfile = (userId: string, signal?: AbortSignal) =>
  api.get<ProfileResponse>(`/users/${encodeURIComponent(userId)}/profile`, undefined, signal);

/** PUT /users/:id/profile (HR+) — may also set employeeCode. */
export const updateUserProfile = (userId: string, body: ProfileInput) =>
  api.put<ProfileResponse>(`/users/${encodeURIComponent(userId)}/profile`, body);

/** PATCH /users/:id/mfa (HR+) */
export const setUserMfaRequired = (userId: string, required: boolean) =>
  api.patch<OkResponse | Record<string, unknown>>(`/users/${encodeURIComponent(userId)}/mfa`, { required });

/** POST /users/:id/mfa/reset (HR+) */
export const resetUserMfa = (userId: string) =>
  api.post<OkResponse | Record<string, unknown>>(`/users/${encodeURIComponent(userId)}/mfa/reset`);
