import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isApiError } from "../api/client.ts";
import { sendHeartbeat, sendOffline } from "../api/presence.ts";
import { useAuth } from "./useAuth.ts";
import { useSocketEvent } from "./useSocket.ts";
import { queryKeys } from "../lib/queryKeys.ts";

const HEARTBEAT_MS = 60_000;
/** "active" = a mouse/keyboard/touch/scroll event within this window. */
const ACTIVE_WINDOW_MS = 60_000;
/** Listener throttle: at most one timestamp write per second. */
const ACTIVITY_THROTTLE_MS = 1_000;
/** Never send two heartbeats closer than this (the server rate-limits to ~2/min). */
const MIN_GAP_MS = 25_000;

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "wheel"] as const;

/**
 * Reports presence for the signed-in user. Mount ONCE in the authenticated layout.
 *
 * Privacy: the only thing sent is a single boolean ("was there any input in the last minute").
 * No keystrokes, pointer positions, page URLs or window titles are captured.
 * The server derives online/idle/offline from timestamps.
 */
export function usePresence(): void {
  const { user, isAuthenticated } = useAuth();
  const qc = useQueryClient();
  const userId = user?.id;
  const lastActivity = useRef(Date.now());
  const lastSent = useRef(0);
  const disabled = useRef(false);

  useEffect(() => {
    if (!isAuthenticated || !userId) return;
    disabled.current = false;
    lastActivity.current = Date.now();
    let lastStamp = 0;

    const onActivity = () => {
      const t = Date.now();
      if (t - lastStamp < ACTIVITY_THROTTLE_MS) return;
      lastStamp = t;
      lastActivity.current = t;
    };

    const beat = async (force = false) => {
      if (disabled.current) return;
      const t = Date.now();
      if (!force && t - lastSent.current < MIN_GAP_MS) return;
      lastSent.current = t;
      const hidden = document.visibilityState === "hidden";
      const active = !hidden && t - lastActivity.current <= ACTIVE_WINDOW_MS;
      const res = await sendHeartbeat(active).catch((err: unknown) => {
        // Older backend without presence: stop quietly for this session.
        if (isApiError(err) && (err.status === 404 || err.status === 403)) disabled.current = true;
        return null;
      });
      if (res?.status) {
        void qc.invalidateQueries({ queryKey: queryKeys.presence.me() });
      }
    };

    const onVisibility = () => {
      // Hidden tab: report "not active" right away. Visible again: report current state.
      void beat(document.visibilityState === "hidden");
    };
    const onPageHide = () => sendOffline();

    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);

    void beat(true);
    const timer = setInterval(() => void beat(), HEARTBEAT_MS);

    return () => {
      clearInterval(timer);
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [isAuthenticated, userId]);

  // Someone's status changed: refetch whichever presence queries are mounted.
  useSocketEvent("presence:changed", () => {
    void qc.invalidateQueries({ queryKey: queryKeys.presence.all });
    void qc.invalidateQueries({ queryKey: queryKeys.analytics.all });
  });
}
