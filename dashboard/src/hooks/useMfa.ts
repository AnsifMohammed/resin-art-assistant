import { useMutation, useQueryClient } from "@tanstack/react-query";
import { disableMfa, enableMfa, setupMfa } from "../api/mfa.ts";
import { resetUserMfa, setUserMfaRequired } from "../api/profile.ts";
import { useAuth } from "./useAuth.ts";
import type { MfaDisableRequest } from "../types/index.ts";

/** POST /auth/2fa/setup */
export function useMfaSetup() {
  return useMutation({ mutationFn: () => setupMfa() });
}

/** POST /auth/2fa/enable. The caller must show the returned recovery codes before refreshing the user. */
export function useMfaEnable() {
  return useMutation({ mutationFn: (code: string) => enableMfa(code) });
}

/** POST /auth/2fa/disable */
export function useMfaDisable() {
  const { refreshUser } = useAuth();
  return useMutation({
    mutationFn: (body: MfaDisableRequest) => disableMfa(body),
    onSuccess: () => refreshUser(),
  });
}

/** HR+: PATCH /users/:id/mfa */
export function useSetUserMfaRequired() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, required }: { id: string; required: boolean }) => setUserMfaRequired(id, required),
    onSettled: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });
}

/** HR+: POST /users/:id/mfa/reset */
export function useResetUserMfa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => resetUserMfa(id),
    onSettled: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });
}
