import type {
  CreateUserRequest,
  DeleteUserRequest,
  OkResponse,
  ResendCredentialsResponse,
  UpdateUserRequest,
  UserListResponse,
  UserResponse,
} from "../types/index.ts";
import { api } from "./client.ts";

/** GET /users (Team Lead+ for recruiter/interviewer lists) */
export const listUsers = (signal?: AbortSignal) => api.get<UserListResponse>("/users", undefined, signal);

/** POST /users (HR+ only) */
export const createUser = (body: CreateUserRequest) => api.post<UserResponse>("/users", body);

/** PATCH /users/:id (HR+, hierarchy enforced) — { active, reason? }. active=false blocks. */
export const updateUser = (id: string, body: UpdateUserRequest) =>
  api.patch<UserResponse>(`/users/${encodeURIComponent(id)}`, body);

/** POST /users/:id/resend-credentials (HR+ only) */
export const resendUserCredentials = (id: string) =>
  api.post<ResendCredentialsResponse>(`/users/${encodeURIComponent(id)}/resend-credentials`, {});

/** DELETE /users/:id (HR+, hierarchy enforced) — soft delete; body { confirmEmail } must equal the user's email. */
export const deleteUser = (id: string, body: DeleteUserRequest) =>
  api.delete<OkResponse>(`/users/${encodeURIComponent(id)}`, body);
