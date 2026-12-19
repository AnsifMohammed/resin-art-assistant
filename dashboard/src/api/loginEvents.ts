import type {
  LoginEventsParams,
  LoginEventsResponse,
  LoginSummaryResponse,
  MyLoginEventsResponse,
} from "../types/workforce.ts";
import { api } from "./client.ts";

/** GET /login-events (HR+). */
export const listLoginEvents = (params: LoginEventsParams, signal?: AbortSignal) =>
  api.get<LoginEventsResponse>("/login-events", params, signal);

/** GET /login-events/summary (HR+). */
export const getLoginSummary = (signal?: AbortSignal) =>
  api.get<LoginSummaryResponse>("/login-events/summary", undefined, signal);

/** GET /login-events/me (any signed-in user, own events only). */
export const getMyLoginEvents = (signal?: AbortSignal) =>
  api.get<MyLoginEventsResponse>("/login-events/me", undefined, signal);
