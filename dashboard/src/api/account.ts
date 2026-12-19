import { api } from "./client.ts";

export interface PasswordStatusResponse {
  mustChangePassword: boolean;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface ChangePasswordResponse {
  ok: true;
  mustChangePassword: false;
}

export const getPasswordStatus = (signal?: AbortSignal) =>
  api.get<PasswordStatusResponse>("/account/password-status", undefined, signal);

export const changePassword = (body: ChangePasswordRequest) =>
  api.post<ChangePasswordResponse>("/account/change-password", body);
