import type {
  LoginRequest,
  LoginResponse,
  MeResponse,
  MfaSetupConfirmResponse,
  MfaSetupStartResponse,
  MfaVerifyResponse,
  OkResponse,
} from "../types/index.ts";
import { api } from "./client.ts";

/** POST /auth/login — anonymous: a 401 here means bad credentials, not an expired session. */
export const login = (body: LoginRequest) =>
  api.post<LoginResponse>("/auth/login", body, { anonymous: true });

/** POST /auth/mfa/setup/start — anonymous (guarded by short-lived challengeToken). */
export const startMfaSetup = (challengeToken: string) =>
  api.post<MfaSetupStartResponse>("/auth/mfa/setup/start", { challengeToken }, { anonymous: true });

/** POST /auth/mfa/setup/confirm — verify 6-digit code, activate 2FA, return JWT + recovery codes. */
export const confirmMfaSetup = (challengeToken: string, code: string) =>
  api.post<MfaSetupConfirmResponse>("/auth/mfa/setup/confirm", { challengeToken, code }, { anonymous: true });

/** POST /auth/mfa/verify — verify 6-digit TOTP or backup recovery code, return JWT. */
export const verifyMfa = (challengeToken: string, code: string) =>
  api.post<MfaVerifyResponse>("/auth/mfa/verify", { challengeToken, code }, { anonymous: true });

/** POST /auth/mfa/recovery-codes/regenerate — authenticated, requires current 6-digit TOTP code. */
export const regenerateRecoveryCodes = (code: string) =>
  api.post<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes/regenerate", { code });

/** POST /auth/mfa/enable/start — authenticated, requires current password. Returns QR URI + secret. */
export const startMfaEnable = (password: string) =>
  api.post<{ uri: string; secret: string }>("/auth/mfa/enable/start", { password });

/** POST /auth/mfa/enable/confirm — authenticated, verify TOTP code, activate 2FA. Returns recovery codes. */
export const confirmMfaEnable = (code: string) =>
  api.post<{ recoveryCodes: string[] }>("/auth/mfa/enable/confirm", { code });

/** POST /auth/mfa/disable — disable own 2FA (requires password) */
export const disableMfa = (password: string) =>
  api.post<{ ok: true }>("/auth/mfa/disable", { password });

/** POST /auth/mfa/emergency-reset — request email link when locked out */
export const requestEmergencyReset = (email: string) =>
  api.post<{ ok: true }>("/auth/mfa/emergency-reset", { email }, { anonymous: true });

/** POST /auth/mfa/emergency-reset/confirm — confirm emergency reset with token */
export const confirmEmergencyReset = (token: string) =>
  api.post<{ ok: true }>("/auth/mfa/emergency-reset/confirm", { token }, { anonymous: true });

/** POST /auth/change-password */
export const changePassword = (currentPassword: string, newPassword: string) =>
  api.post<{ ok: true }>("/auth/change-password", { currentPassword, newPassword });

/** GET /auth/me */
export const me = (signal?: AbortSignal) => api.get<MeResponse>("/auth/me", undefined, signal);

/** POST /auth/logout — stateless on the server; the client drops the token. */
export const logout = () => api.post<OkResponse>("/auth/logout");
