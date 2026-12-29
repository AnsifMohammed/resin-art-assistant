import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { users } from "../db/schema.ts";
import { AppError } from "./errors.ts";

// Short-lived cache of { active, businessId } per user id so every
// authenticated request doesn't hit the DB. Deactivation calls
// invalidateUserStatus() so it takes effect immediately on this instance;
// other instances pick it up within CACHE_TTL_MS.
const CACHE_TTL_MS = 30_000;
const ERROR_TTL_MS = 5_000; // brief back-off when DB is unavailable

interface UserStatus {
  exists: boolean;
  active: boolean;
  businessId: string | null;
  tokenVersion: number;
}

const cache = new Map<string, { status: UserStatus; expiresAt: number }>();
// In-flight deduplication: reuse the same promise for concurrent lookups of the same userId
const inflight = new Map<string, Promise<UserStatus>>();

async function loadUserStatus(userId: string): Promise<UserStatus> {
  const cached = cache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.status;

  // If a query is already running for this userId, reuse it instead of firing another
  const existing = inflight.get(userId);
  if (existing) return existing;

  const promise = db
    .select({ active: users.active, businessId: users.businessId, tokenVersion: users.tokenVersion })
    .from(users)
    .where(eq(users.id, userId))
    .then(([row]) => {
      const status: UserStatus = row
        ? { exists: true, active: row.active === true, businessId: row.businessId ?? null, tokenVersion: row.tokenVersion }
        : { exists: false, active: false, businessId: null, tokenVersion: 0 };
      cache.set(userId, { status, expiresAt: Date.now() + CACHE_TTL_MS });
      return status;
    })
    .catch((err: unknown) => {
      // Cache a "not found" stub briefly so rapid retries don't pile on the pool
      const stub: UserStatus = { exists: false, active: false, businessId: null, tokenVersion: 0 };
      cache.set(userId, { status: stub, expiresAt: Date.now() + ERROR_TTL_MS });
      throw err;
    })
    .finally(() => {
      inflight.delete(userId);
    });

  inflight.set(userId, promise);
  return promise;
}

export type UserStatusCheck =
  | { ok: true }
  | { ok: false; statusCode: 401 | 403; message: string; code: "ACCOUNT_DEACTIVATED" | "TOKEN_REVOKED" };

/** Verify a JWT subject still maps to an active user in the JWT's business. */
export async function checkUserStatus(userId: string, businessId: string, tokenVersion?: number): Promise<UserStatusCheck> {
  const status = await loadUserStatus(userId);
  if (!status.exists) {
    return { ok: false, statusCode: 401, message: "Account not found", code: "ACCOUNT_DEACTIVATED" };
  }
  if (status.businessId !== businessId) {
    return { ok: false, statusCode: 401, message: "Account not found", code: "ACCOUNT_DEACTIVATED" };
  }
  if (!status.active) {
    return { ok: false, statusCode: 403, message: "Account deactivated", code: "ACCOUNT_DEACTIVATED" };
  }
  // Bug 4.4: reject tokens issued before a password change or logout.
  // tokenVersion is undefined on old tokens (before this feature): let them through so we don't
  // break existing sessions on deploy. Once a user logs out or changes their password the new
  // token will carry the version and old tokens will be rejected.
  if (tokenVersion !== undefined && tokenVersion !== status.tokenVersion) {
    return { ok: false, statusCode: 401, message: "Session expired, please sign in again", code: "TOKEN_REVOKED" };
  }
  return { ok: true };
}

/** Throwing variant for HTTP handlers. */
export async function assertUserActive(userId: string, businessId: string, tokenVersion?: number): Promise<void> {
  const result = await checkUserStatus(userId, businessId, tokenVersion);
  if (!result.ok) throw new AppError(result.statusCode, result.message, result.code);
}

export function invalidateUserStatus(userId: string): void {
  cache.delete(userId);
}

export function clearUserStatusCache(): void {
  cache.clear();
}
