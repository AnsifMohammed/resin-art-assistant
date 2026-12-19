import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getMyProfile, getUserProfile, updateMyProfile, updateUserProfile } from "../api/profile.ts";
import { useAuth } from "./useAuth.ts";
import type { ProfileInput } from "../types/index.ts";

export const profileKeys = {
  me: ["profile", "me"] as const,
  user: (id: string) => ["profile", "user", id] as const,
};

/** GET /profile/me */
export function useMyProfile(opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: profileKeys.me,
    queryFn: ({ signal }) => getMyProfile(signal),
    enabled: opts.enabled ?? true,
  });
}

/** PUT /profile/me. Refreshes the auth user so profileCompleted updates guards immediately. */
export function useUpdateMyProfile() {
  const qc = useQueryClient();
  const { refreshUser } = useAuth();
  return useMutation({
    mutationFn: (body: ProfileInput) => updateMyProfile(body),
    onSuccess: async (res) => {
      qc.setQueryData(profileKeys.me, res);
      await refreshUser();
    },
  });
}

/** HR+: GET /users/:id/profile */
export function useUserProfile(userId: string | null) {
  return useQuery({
    queryKey: profileKeys.user(userId ?? ""),
    queryFn: ({ signal }) => getUserProfile(userId as string, signal),
    enabled: Boolean(userId),
  });
}

/** HR+: PUT /users/:id/profile. Refreshes the Users list (completion badge). */
export function useUpdateUserProfile(userId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProfileInput) => updateUserProfile(userId, body),
    onSuccess: (res) => {
      qc.setQueryData(profileKeys.user(userId), res);
      void qc.invalidateQueries({ queryKey: ["users"] });
    },
  });
}
