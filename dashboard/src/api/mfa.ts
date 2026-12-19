import type {
  LoginResponse,
  MfaDisableRequest,
  MfaEnableResponse,
  MfaSetupResponse,
  MfaVerifyRequest,
  OkResponse,
} from "../types/index.ts";
import { api } from "./client.ts";

/** POST /auth/2fa/verify — anonymous (the challenge token is the credential). */
export const verifyMfa = (body: MfaVerifyRequest) =>
  api.post<LoginResponse>("/auth/2fa/verify", body, { anonymous: true });

/** POST /auth/2fa/setup — stores a pending secret; not enabled until /enable. */
export const setupMfa = () => api.post<MfaSetupResponse>("/auth/2fa/setup");

/** POST /auth/2fa/enable { code } — returns the 8 recovery codes once. */
export const enableMfa = (code: string) => api.post<MfaEnableResponse>("/auth/2fa/enable", { code });

/** POST /auth/2fa/disable { password, code } — 403 MFA_REQUIRED when HR requires 2FA. */
export const disableMfa = (body: MfaDisableRequest) => api.post<OkResponse>("/auth/2fa/disable", body);
