import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getMyStatus, updateMyStatus } from "../api/presence.ts";
import { setActiveDndState } from "../lib/dndState.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type {
  EffectivePresenceStatus,
  MyPresenceStatusResponse,
  PresenceResponse,
  UpdateMyStatusRequest,
} from "../types/workforce.ts";
import { useAuth } from "./useAuth.ts";

/**
 * Own manual Teams-style status + automatic fallback:
 * - Fetches GET /presence/me
 * - Syncs global DND flag for toast suppression
 * - Schedules an in-tab timer to clear/refetch at `expiresAt` without requiring a refresh.
 */
export function useMyStatus() {
  const { isAuthenticated, user } = useAuth();
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: queryKeys.presence.me(),
    queryFn: ({ signal }) => getMyStatus(signal),
    enabled: isAuthenticated && Boolean(user?.id),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const data = query.data;
  const isDnd = data?.effectiveStatus === "dnd";
  const expiresAt = data?.expiresAt ?? null;

  useEffect(() => {
    setActiveDndState(Boolean(isDnd), expiresAt);
    return () => setActiveDndState(false, null);
  }, [isDnd, expiresAt]);

  // Automatically fall back when the manual status expiry instant passes in the open browser tab
  useEffect(() => {
    if (!expiresAt) return;
    const expMs = Date.parse(expiresAt);
    if (!Number.isFinite(expMs)) return;
    const delayMs = expMs - Date.now();
    if (delayMs <= 0) {
      void qc.invalidateQueries({ queryKey: queryKeys.presence.all });
      return;
    }
    // Cap timeout at 24 days to stay within JS 32-bit timer limit; periodic refetch handles >24d
    if (delayMs > 24 * 24 * 60 * 60 * 1000) return;
    const timer = window.setTimeout(() => {
      setActiveDndState(false, null);
      void qc.invalidateQueries({ queryKey: queryKeys.presence.all });
      void qc.invalidateQueries({ queryKey: queryKeys.analytics.all });
    }, delayMs + 250);
    return () => window.clearTimeout(timer);
  }, [expiresAt, qc]);

  const mutation = useMutation({
    mutationFn: (body: UpdateMyStatusRequest) => updateMyStatus(body),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: queryKeys.presence.me() });
      const prevMe = qc.getQueryData<MyPresenceStatusResponse>(queryKeys.presence.me());
      const prevMaps = qc.getQueriesData<PresenceResponse>({ queryKey: queryKeys.presence.map() });

      if (prevMe) {
        const nextEffective: EffectivePresenceStatus =
          vars.manualStatus === null
            ? prevMe.automaticStatus === "online"
              ? "available"
              : prevMe.automaticStatus
            : prevMe.automaticStatus === "offline"
              ? "offline"
              : vars.manualStatus;
        const nextMsg = vars.manualStatus === null ? null : (vars.statusMessage?.trim() || null);
        const nextExp = vars.manualStatus === null ? null : (vars.expiresAt ?? null);
        qc.setQueryData<MyPresenceStatusResponse>(queryKeys.presence.me(), {
          ...prevMe,
          manualStatus: vars.manualStatus,
          statusMessage: nextMsg,
          expiresAt: nextExp,
          effectiveStatus: nextEffective,
        });
        setActiveDndState(nextEffective === "dnd", nextExp);
      }

      if (user?.id) {
        qc.setQueriesData<PresenceResponse>({ queryKey: queryKeys.presence.map() }, (old) => {
          if (!old) return old;
          return {
            ...old,
            users: old.users.map((u) => {
              if (u.userId !== user.id) return u;
              const autoOffline = u.status === "offline";
              const nextEff: EffectivePresenceStatus =
                vars.manualStatus === null
                  ? u.status === "online"
                    ? "available"
                    : u.status
                  : autoOffline
                    ? "offline"
                    : vars.manualStatus;
              return {
                ...u,
                manualStatus: vars.manualStatus,
                statusMessage: vars.manualStatus === null ? null : (vars.statusMessage?.trim() || null),
                expiresAt: vars.manualStatus === null ? null : (vars.expiresAt ?? null),
                effectiveStatus: nextEff,
              };
            }),
          };
        });
      }

      return { prevMe, prevMaps };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevMe) {
        qc.setQueryData(queryKeys.presence.me(), ctx.prevMe);
        setActiveDndState(ctx.prevMe.effectiveStatus === "dnd", ctx.prevMe.expiresAt);
      }
      for (const [key, snapshot] of ctx?.prevMaps ?? []) {
        qc.setQueryData(key, snapshot);
      }
    },
    onSuccess: (res) => {
      qc.setQueryData(queryKeys.presence.me(), res);
      setActiveDndState(res.effectiveStatus === "dnd", res.expiresAt);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.presence.all });
      void qc.invalidateQueries({ queryKey: queryKeys.analytics.all });
    },
  });

  return {
    ...query,
    status: data,
    setStatus: mutation,
    isDnd: Boolean(isDnd),
  };
}
