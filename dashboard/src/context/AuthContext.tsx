import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import * as Sentry from "@sentry/react";
import { toast } from "sonner";
import * as authApi from "../api/auth.ts";
import * as mfaApi from "../api/mfa.ts";
import { sendOffline as sendPresenceOffline } from "../api/presence.ts";
import { clearToken, getToken, isApiError, setToken, setUnauthorizedHandler } from "../api/client.ts";
import type { AuthUser, JwtPayload, LoginResponse, MfaVerifyRequest, Role } from "../types/index.ts";

export type { AuthUser, Role };

/** Result of the password step: a session, or a 2FA challenge to complete with verifyMfa(). */
export type LoginOutcome =
  | { kind: "session"; user: AuthUser }
  | { kind: "mfa"; challengeToken: string };
export type AuthStatus = "loading" | "authenticated" | "anonymous";

export interface AuthContextValue {
  status: AuthStatus;
  isAuthenticated: boolean;
  /** The signed-in user, as returned by the backend (POST /auth/login or GET /auth/me). */
  user: AuthUser | null;
  /** Role from the backend user/JWT only. Never set client-side. */
  role: Role | null;
  isAdmin: boolean;
  /** Throws ApiError on failure (401 invalid credentials, 403 deactivated, 429 rate limited). */
  login: (email: string, password: string) => Promise<LoginOutcome>;
  /** Second step for users with 2FA: POST /auth/2fa/verify, then the same session handling as login. */
  verifyMfa: (body: MfaVerifyRequest) => Promise<AuthUser>;
  /** Re-fetch GET /auth/me (e.g. after the profile is completed or 2FA changes). */
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

/** Service-worker runtime cache for API GETs (see vite.config.ts). */
const API_CACHE_NAME = "api-cache";

/** Decode (not verify) the JWT payload. Used to render the app frame before /auth/me answers, and as an offline fallback. */
function decodeToken(token: string): AuthUser | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json) as Partial<JwtPayload> & { exp?: number };
    if (!payload.sub || !payload.role || !payload.businessId || !payload.name) return null;
    if (payload.exp && payload.exp * 1000 < Date.now()) return null;
    return { id: payload.sub, name: payload.name, role: payload.role, businessId: payload.businessId };
  } catch {
    return null;
  }
}

/** Remove per-user state that could leak to the next person on a shared phone. */
async function purgeDeviceState(): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if ("caches" in window) {
    tasks.push(caches.delete(API_CACHE_NAME).catch(() => false));
  }
  // Stop escalation pushes for the previous user on this device. The endpoint becomes
  // invalid, so the backend receives 410 on the next send and deletes the row.
  if ("serviceWorker" in navigator) {
    tasks.push(
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => reg?.pushManager?.getSubscription())
        .then((sub) => sub?.unsubscribe())
        .catch(() => undefined),
    );
  }
  await Promise.all(tasks);
}

/** Legacy key from the mock-data prototype; removed so no fake session lingers on this device. */
const LEGACY_MOCK_USER_KEY = "saba_art_auth_user";

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  // With a stored token, start from its (unverified) payload so the app frame renders at once;
  // GET /auth/me below confirms or replaces it, and the server enforces access either way.
  const [user, setUser] = useState<AuthUser | null>(() => {
    const token = getToken();
    return token ? decodeToken(token) : null;
  });
  const [status, setStatus] = useState<AuthStatus>(() => (getToken() ? "loading" : "anonymous"));

  // Latest location for the 401 handler without re-registering it each navigation.
  const locationRef = useRef(location);
  locationRef.current = location;

  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_MOCK_USER_KEY);
      localStorage.removeItem("saba_art_ai_paused");
    } catch {
      /* storage unavailable */
    }
  }, []);

  const clearSession = useCallback(() => {
    clearToken();
    queryClient.clear();
    setUser(null);
    setStatus("anonymous");
    Sentry.setUser(null);
  }, [queryClient]);

  // Global 401 → drop the session and send the user to /login (remembering where they were).
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearSession();
      void purgeDeviceState();
      const loc = locationRef.current;
      if (loc.pathname !== "/login") {
        navigate("/login", { replace: true, state: { from: loc } });
      }
    });
  }, [clearSession, navigate]);

  // On load with a token, restore the session from GET /auth/me.
  useEffect(() => {
    const token = getToken();
    if (!token) return;
    const controller = new AbortController();
    authApi
      .me(controller.signal)
      .then(({ user: me }) => {
        setUser(me);
        setStatus("authenticated");
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (isApiError(err) && (err.isNetworkError || err.status >= 500)) {
          // Offline / server down: trust the unexpired token locally; the server still enforces access.
          const decoded = decodeToken(token);
          if (decoded) {
            setUser(decoded);
            setStatus("authenticated");
            return;
          }
        }
        // 401 is already handled globally; anything else also ends the session.
        clearSession();
      });
    return () => controller.abort();
  }, [clearSession]);

  useEffect(() => {
    if (user) Sentry.setUser({ id: user.id, role: user.role } as Sentry.User);
  }, [user]);

  const startSession = useCallback(
    async (res: LoginResponse) => {
      // Fresh start: nothing from a previous session may be shown to this user.
      queryClient.clear();
      await purgeDeviceState();
      setToken(res.token);
      setUser(res.user);
      setStatus("authenticated");
      return res.user;
    },
    [queryClient],
  );

  const login = useCallback(
    async (email: string, password: string): Promise<LoginOutcome> => {
      const res = await authApi.login({ email: email.trim().toLowerCase(), password });
      if ("mfaRequired" in res && res.mfaRequired) {
        return { kind: "mfa", challengeToken: res.challengeToken };
      }
      return { kind: "session", user: await startSession(res as LoginResponse) };
    },
    [startSession],
  );

  const verifyMfa = useCallback(
    async (body: MfaVerifyRequest) => startSession(await mfaApi.verifyMfa(body)),
    [startSession],
  );

  const refreshUser = useCallback(async () => {
    try {
      const { user: me } = await authApi.me();
      setUser(me);
    } catch {
      /* keep the current user; the 401 handler covers expired sessions */
    }
  }, []);

  const logout = useCallback(async () => {
    // Tell the server we are offline while the token is still valid (keepalive fetch, best effort).
    sendPresenceOffline();
    // Stateless server-side; best effort, never block logout on it.
    await authApi.logout().catch(() => undefined);
    clearSession();
    await purgeDeviceState();
    toast.info("Logged out");
    navigate("/login", { replace: true });
  }, [clearSession, navigate]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      isAuthenticated: status === "authenticated" && user !== null,
      user,
      role: user?.role ?? null,
      isAdmin:
        user?.role === "super_admin" ||
        user?.role === "hr_manager" ||
        user?.role === "team_lead",
      login,
      verifyMfa,
      refreshUser,
      logout,
    }),
    [status, user, login, verifyMfa, refreshUser, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
