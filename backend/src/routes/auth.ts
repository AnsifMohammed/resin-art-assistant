import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import argon2 from "argon2";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, employeeLoginHistory, users } from "../db/schema.ts";
import { recordAttendanceFromLogin } from "../lib/attendanceFromLogin.ts";
import { decrypt, encrypt } from "../lib/crypto.ts";
import { AppError } from "../lib/errors.ts";
import { logger } from "../lib/logger.ts";
import { normalizeAttemptedEmail, recordLoginEvent } from "../lib/loginEvents.ts";
import {
  MFA_CHALLENGE_TTL_SECONDS,
  buildOtpauthUri,
  findRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCodes,
  isChallengeUsed,
  markChallengeUsed,
  mfaChallengeKey,
  newChallengeId,
  takeChallengeAttempt,
  verifyTotp,
} from "../lib/mfa.ts";
import { getProfileCompleted } from "../lib/profile.ts";
import { loginEmailRatelimit, loginRatelimit } from "../lib/redis.ts";
import { authenticate, type JwtPayload } from "../middleware/authenticate.ts";

type UserRow = typeof users.$inferSelect;

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1),
});

const codeSchema = z.string().trim().regex(/^\d{6}$/, "Expected a 6-digit code");

const verifySchema = z
  .object({
    challengeToken: z.string().min(1).max(4096),
    code: codeSchema.optional(),
    recoveryCode: z.string().trim().min(8).max(64).optional(),
  })
  .refine((b) => (b.code === undefined) !== (b.recoveryCode === undefined), "Provide either code or recoveryCode");

const enableSchema = z.object({ code: codeSchema });
const disableSchema = z.object({ password: z.string().min(1).max(1024), code: codeSchema });

interface ChallengePayload {
  sub: string;
  businessId: string;
  purpose: string;
  jti: string;
}

// A real argon2id hash of a random secret, computed once (lazily). When the
// email is unknown we still run argon2.verify against it so response timing
// does not reveal which accounts exist.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHashPromise ??= argon2.hash(randomBytes(32).toString("hex"), { type: argon2.argon2id });
  return dummyHashPromise;
}

function rateLimited(reply: FastifyReply, reset: number): AppError {
  const retryAfterSeconds = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  reply.header("Retry-After", String(retryAfterSeconds));
  return new AppError(429, "Too many login attempts. Try again in a few minutes.", "RATE_LIMITED");
}

function mfaLocked(reply: FastifyReply, reset?: number): AppError {
  const retryAfterSeconds = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 1000)) : MFA_CHALLENGE_TTL_SECONDS;
  reply.header("Retry-After", String(retryAfterSeconds));
  return new AppError(429, "Too many verification attempts. Sign in again later.", "MFA_LOCKED");
}

/** Per-account limiter key for 2FA code attempts (shares the login limiter, separate bucket). */
const mfaLimiterKey = (userId: string) => `mfa:${userId}`;

/** Onboarding applies to employee and team_lead only. Never throws. */
async function resolveProfileCompleted(user: Pick<UserRow, "id" | "businessId" | "role">): Promise<boolean> {
  if (user.role === "super_admin" || user.role === "hr_manager") return true;
  try {
    return await getProfileCompleted(user.id, user.businessId);
  } catch (err) {
    logger.warn({ userId: user.id, errCode: (err as { code?: unknown })?.code ?? null }, "profile completion lookup failed");
    return false;
  }
}

/** Public auth user. Never includes password hash or MFA secrets. */
async function toAuthUser(user: UserRow) {
  const mfaEnabled = user.mfaEnabled === true;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    businessId: user.businessId,
    mfaEnabled,
    mustSetupMfa: user.mfaRequired === true && !mfaEnabled,
    profileCompleted: await resolveProfileCompleted(user),
  };
}

async function loadUser(userId: string): Promise<UserRow | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  return user;
}

async function audit(
  request: FastifyRequest,
  businessId: string,
  action: string,
  targetUserId: string,
  actor: { id: string; role: string } = { id: request.user.sub, role: request.user.role },
): Promise<void> {
  try {
    await db
      .insert(auditLog)
      .values({ businessId, actorId: actor.id, actorType: actor.role, action, targetUserId, details: {} });
  } catch (err) {
    logger.warn({ userId: targetUserId, action, errCode: (err as { code?: unknown })?.code ?? null }, "audit insert failed");
  }
}

export const authRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  /** Issue the session after password (and, if enabled, 2FA) succeeded. */
  async function completeLogin(request: FastifyRequest, user: UserRow, mfaUsed: boolean) {
    const now = new Date();
    const token = app.jwt.sign({
      sub: user.id,
      businessId: user.businessId,
      role: user.role,
      name: user.name,
    });

    await db
      .update(users)
      .set({ lastLoginAt: now })
      .where(eq(users.id, user.id));

    try {
      await db
        .insert(employeeLoginHistory)
        .values({
          userId: user.id,
          businessId: user.businessId,
          loginAt: now,
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"] ?? null,
        });
    } catch {
      // login history is best-effort
    }

    await recordLoginEvent(request, {
      businessId: user.businessId,
      userId: user.id,
      emailAttempted: user.email,
      success: true,
      mfaUsed,
    });
    await recordAttendanceFromLogin(user.id, user.businessId, now);

    return { token, user: await toAuthUser(user) };
  }

  app.post("/auth/login", async (request, reply) => {
    const rawEmail = normalizeAttemptedEmail((request.body as { email?: unknown } | null)?.email);

    // Per-IP limit first, before parsing or touching the DB.
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) {
      await recordLoginEvent(request, { emailAttempted: rawEmail, success: false, failureReason: "rate_limited" });
      throw rateLimited(reply, ipLimit.reset);
    }

    const parseResult = loginSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new AppError(400, "Invalid email or password format", "VALIDATION_ERROR");
    }

    const { email, password } = parseResult.data;

    // Per-account limit, independent of source IP.
    const emailLimit = await loginEmailRatelimit.limit(email);
    if (!emailLimit.success) {
      await recordLoginEvent(request, { emailAttempted: email, success: false, failureReason: "rate_limited" });
      throw rateLimited(reply, emailLimit.reset);
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email));

    // Always run argon2.verify, even for unknown emails.
    const hash = user?.passwordHash ?? (await getDummyHash());
    let valid = false;
    try {
      valid = await argon2.verify(hash, password);
    } catch {
      valid = false;
    }

    if (!user || !valid) {
      await recordLoginEvent(request, {
        businessId: user?.businessId,
        userId: user?.id,
        emailAttempted: email,
        success: false,
        failureReason: "invalid_credentials",
      });
      throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
    }

    // Only reveal deactivation once the password is proven correct.
    // Blocked (active=false) and soft-deleted accounts are both rejected.
    if (!user.active || user.deletedAt) {
      await recordLoginEvent(request, {
        businessId: user.businessId,
        userId: user.id,
        emailAttempted: email,
        success: false,
        failureReason: "deactivated",
      });
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }

    // The account owner proved the password: clear their per-account bucket.
    // (The per-IP bucket is not refunded; the limiter only supports a full
    // reset, which would let one valid account wipe an attacker's IP bucket.)
    await loginEmailRatelimit.resetIdentifier(email);

    if (user.mfaEnabled && user.mfaSecretEncrypted) {
      // Password OK, second factor pending: no session token yet.
      const challengePayload: ChallengePayload = {
        sub: user.id,
        businessId: user.businessId,
        purpose: "mfa",
        jti: newChallengeId(),
      };
      const challengeToken = app.jwt.sign(challengePayload as unknown as JwtPayload, {
        key: mfaChallengeKey(),
        expiresIn: `${MFA_CHALLENGE_TTL_SECONDS}s`,
      });
      await recordLoginEvent(request, {
        businessId: user.businessId,
        userId: user.id,
        emailAttempted: email,
        success: false,
        failureReason: "mfa_required",
      });
      return { mfaRequired: true, challengeToken };
    }

    return completeLogin(request, user, false);
  });

  // POST /auth/2fa/verify - second step of login. The challenge token is the credential.
  app.post("/auth/2fa/verify", async (request, reply) => {
    const parsed = verifySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Provide the challenge token and a 6-digit code or a recovery code", "VALIDATION_ERROR");
    }
    const { challengeToken, code, recoveryCode } = parsed.data;

    let challenge: ChallengePayload;
    try {
      challenge = app.jwt.verify<ChallengePayload>(challengeToken, { key: mfaChallengeKey() });
    } catch {
      throw new AppError(401, "Verification expired. Sign in again.", "MFA_CHALLENGE_INVALID");
    }
    if (challenge.purpose !== "mfa" || !challenge.sub || !challenge.jti || isChallengeUsed(challenge.jti)) {
      throw new AppError(401, "Verification expired. Sign in again.", "MFA_CHALLENGE_INVALID");
    }

    const user = await loadUser(challenge.sub);
    if (!user || user.businessId !== challenge.businessId) {
      throw new AppError(401, "Verification expired. Sign in again.", "MFA_CHALLENGE_INVALID");
    }
    const eventBase = { businessId: user.businessId, userId: user.id, emailAttempted: user.email, mfaUsed: true };

    // Max 5 attempts per challenge, and per account across challenges/instances.
    if (!takeChallengeAttempt(challenge.jti)) {
      await recordLoginEvent(request, { ...eventBase, success: false, failureReason: "rate_limited" });
      throw mfaLocked(reply);
    }
    const accountLimit = await loginEmailRatelimit.limit(mfaLimiterKey(user.id));
    if (!accountLimit.success) {
      await recordLoginEvent(request, { ...eventBase, success: false, failureReason: "rate_limited" });
      throw mfaLocked(reply, accountLimit.reset);
    }

    if (!user.active || user.deletedAt) {
      await recordLoginEvent(request, { ...eventBase, success: false, failureReason: "deactivated" });
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new AppError(401, "Verification expired. Sign in again.", "MFA_CHALLENGE_INVALID");
    }

    let ok = false;
    if (code !== undefined) {
      let secret: string | null = null;
      try {
        secret = decrypt(user.mfaSecretEncrypted);
      } catch {
        secret = null;
      }
      ok = secret !== null && verifyTotp(secret, code, user.id);
    } else if (recoveryCode !== undefined) {
      const hashes = Array.isArray(user.mfaRecoveryHashes) ? user.mfaRecoveryHashes : [];
      const idx = await findRecoveryCode(hashes, recoveryCode);
      if (idx >= 0) {
        // Single use: drop the matched hash.
        await db
          .update(users)
          .set({ mfaRecoveryHashes: hashes.filter((_, i) => i !== idx) })
          .where(eq(users.id, user.id));
        ok = true;
      }
    }

    if (!ok) {
      await recordLoginEvent(request, { ...eventBase, success: false, failureReason: "mfa_failed" });
      throw new AppError(401, "Invalid verification code", "MFA_INVALID_CODE");
    }

    markChallengeUsed(challenge.jti);
    await loginEmailRatelimit.resetIdentifier(mfaLimiterKey(user.id));
    if (recoveryCode !== undefined) {
      await audit(request, user.businessId, "mfa_recovery_code_used", user.id, { id: user.id, role: user.role });
    }
    return completeLogin(request, user, true);
  });

  // POST /auth/2fa/setup - generate a pending secret (stored encrypted, not enabled yet).
  app.post("/auth/2fa/setup", { preHandler: [authenticate] }, async (request) => {
    const user = await loadUser(request.user.sub);
    if (!user || !user.active) throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-factor authentication is already enabled", "MFA_ALREADY_ENABLED");
    }
    const secret = generateTotpSecret();
    await db
      .update(users)
      .set({ mfaSecretEncrypted: encrypt(secret) })
      .where(eq(users.id, user.id));
    return { otpauthUri: buildOtpauthUri(secret, user.email), secret };
  });

  // POST /auth/2fa/enable { code } - confirm the pending secret; returns recovery codes once.
  app.post("/auth/2fa/enable", { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = enableSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw new AppError(400, "Expected a 6-digit code", "VALIDATION_ERROR");

    const user = await loadUser(request.user.sub);
    if (!user || !user.active) throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-factor authentication is already enabled", "MFA_ALREADY_ENABLED");
    }
    if (!user.mfaSecretEncrypted) {
      throw new AppError(400, "Start two-factor setup first", "MFA_SETUP_REQUIRED");
    }

    const limit = await loginEmailRatelimit.limit(mfaLimiterKey(user.id));
    if (!limit.success) throw mfaLocked(reply, limit.reset);

    let secret: string;
    try {
      secret = decrypt(user.mfaSecretEncrypted);
    } catch {
      throw new AppError(400, "Start two-factor setup again", "MFA_SETUP_REQUIRED");
    }
    if (!verifyTotp(secret, parsed.data.code, user.id)) {
      throw new AppError(400, "Invalid verification code", "MFA_INVALID_CODE");
    }
    await loginEmailRatelimit.resetIdentifier(mfaLimiterKey(user.id));

    const recoveryCodes = generateRecoveryCodes();
    await db
      .update(users)
      .set({
        mfaEnabled: true,
        mfaEnabledAt: new Date(),
        mfaRecoveryHashes: await hashRecoveryCodes(recoveryCodes),
      })
      .where(eq(users.id, user.id));
    await audit(request, user.businessId, "mfa_enabled", user.id);
    return { recoveryCodes };
  });

  // POST /auth/2fa/disable { password, code }
  app.post("/auth/2fa/disable", { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = disableSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw new AppError(400, "Password and a 6-digit code are required", "VALIDATION_ERROR");

    const user = await loadUser(request.user.sub);
    if (!user || !user.active) throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    if (user.mfaRequired) {
      throw new AppError(403, "Two-factor authentication is required for your account", "MFA_REQUIRED");
    }
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new AppError(400, "Two-factor authentication is not enabled", "MFA_NOT_ENABLED");
    }

    const limit = await loginEmailRatelimit.limit(mfaLimiterKey(user.id));
    if (!limit.success) throw mfaLocked(reply, limit.reset);

    let passwordOk = false;
    try {
      passwordOk = await argon2.verify(user.passwordHash, parsed.data.password);
    } catch {
      passwordOk = false;
    }
    let codeOk = false;
    try {
      codeOk = verifyTotp(decrypt(user.mfaSecretEncrypted), parsed.data.code, user.id);
    } catch {
      codeOk = false;
    }
    // 400 (not 401) so the dashboard does not treat it as an expired session.
    if (!passwordOk) throw new AppError(400, "Incorrect password", "INVALID_PASSWORD");
    if (!codeOk) throw new AppError(400, "Invalid verification code", "MFA_INVALID_CODE");
    await loginEmailRatelimit.resetIdentifier(mfaLimiterKey(user.id));

    await db
      .update(users)
      .set({ mfaEnabled: false, mfaSecretEncrypted: null, mfaRecoveryHashes: [], mfaEnabledAt: null })
      .where(eq(users.id, user.id));
    await audit(request, user.businessId, "mfa_disabled", user.id);
    return { ok: true };
  });

  app.get("/auth/me", { preHandler: [authenticate] }, async (request) => {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, request.user.sub));

    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }

    return { user: await toAuthUser(user) };
  });

  app.post("/auth/logout", async (request) => {
    try {
      const payload = await request.jwtVerify<{ sub: string; businessId: string }>();
      const [latest] = await db
        .select({ id: employeeLoginHistory.id })
        .from(employeeLoginHistory)
        .where(
          and(
            eq(employeeLoginHistory.userId, payload.sub),
            eq(employeeLoginHistory.businessId, payload.businessId),
          ),
        )
        .orderBy(desc(employeeLoginHistory.loginAt))
        .limit(1);
      if (latest) {
        await db
          .update(employeeLoginHistory)
          .set({ logoutAt: new Date() })
          .where(eq(employeeLoginHistory.id, latest.id));
      }
    } catch {
      // ignore if token missing/expired on logout
    }
    return { ok: true };
  });
};
