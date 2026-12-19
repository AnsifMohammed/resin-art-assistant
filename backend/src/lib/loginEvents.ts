import type { FastifyRequest } from "fastify";
import { config } from "../config.ts";
import { db } from "../db/index.ts";
import { loginEvents } from "../db/schema.ts";
import { logger } from "./logger.ts";

export type LoginFailureReason =
  | "invalid_credentials"
  | "deactivated"
  | "mfa_failed"
  | "mfa_required"
  | "rate_limited";

const MAX_UA_LENGTH = 512;
const MAX_EMAIL_LENGTH = 254;

/**
 * Small, dependency-free User-Agent parser producing labels like
 * "Chrome on macOS" or "Safari on iOS". Unknown parts fall back to
 * "Unknown browser" / "Unknown OS"; a missing UA returns null.
 */
export function parseDeviceLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent || !userAgent.trim()) return null;
  const ua = userAgent.slice(0, MAX_UA_LENGTH);

  let os = "Unknown OS";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "Unknown browser";
  if (/Edg(e|A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/i.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && /Version\//i.test(ua)) browser = "Safari";
  else if (/curl\//i.test(ua)) browser = "curl";
  else if (/PostmanRuntime/i.test(ua)) browser = "Postman";

  return `${browser} on ${os}`;
}

export interface LoginEventInput {
  businessId?: string | null | undefined;
  userId?: string | null | undefined;
  emailAttempted?: string | null | undefined;
  success: boolean;
  failureReason?: LoginFailureReason | null | undefined;
  mfaUsed?: boolean | undefined;
}

// Rate-limited attempts can arrive in floods; keep at most one row per
// ip+email per minute so an attacker cannot use the limiter to fill the table.
const RATE_LIMITED_THROTTLE_MS = 60_000;
const rateLimitedSeen = new Map<string, number>();

function shouldRecordRateLimited(key: string, now: number): boolean {
  const last = rateLimitedSeen.get(key);
  if (last !== undefined && now - last < RATE_LIMITED_THROTTLE_MS) return false;
  rateLimitedSeen.set(key, now);
  if (rateLimitedSeen.size > 5000) {
    for (const [k, t] of rateLimitedSeen) if (now - t >= RATE_LIMITED_THROTTLE_MS) rateLimitedSeen.delete(k);
  }
  return true;
}

/** Test helper. */
export function clearLoginEventThrottle(): void {
  rateLimitedSeen.clear();
}

/** Normalise an attempted email for storage (never store passwords or codes). */
export function normalizeAttemptedEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed ? trimmed.slice(0, MAX_EMAIL_LENGTH) : null;
}

/**
 * Insert one login_events row. Never throws: a failure to record must never
 * break login. Logs IDs only.
 */
export async function recordLoginEvent(request: FastifyRequest, input: LoginEventInput): Promise<void> {
  try {
    const ip = request.ip ?? null;
    const email = normalizeAttemptedEmail(input.emailAttempted);
    if (input.failureReason === "rate_limited" && !shouldRecordRateLimited(`${ip}|${email ?? ""}`, Date.now())) {
      return;
    }
    const rawUa = request.headers["user-agent"];
    const userAgent = typeof rawUa === "string" ? rawUa.slice(0, MAX_UA_LENGTH) : null;
    await db.insert(loginEvents).values({
      businessId: input.businessId || config.BUSINESS_ID,
      userId: input.userId ?? null,
      emailAttempted: email,
      success: input.success,
      failureReason: input.success ? null : (input.failureReason ?? null),
      mfaUsed: input.mfaUsed ?? false,
      ip,
      userAgent,
      deviceLabel: parseDeviceLabel(userAgent),
    });
  } catch (err) {
    logger.warn(
      { userId: input.userId ?? null, reason: input.failureReason ?? null, errCode: (err as { code?: unknown })?.code ?? null },
      "failed to record login event",
    );
  }
}
