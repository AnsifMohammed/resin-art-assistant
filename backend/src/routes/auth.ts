import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from "fastify";
import argon2 from "argon2";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, users } from "../db/schema.ts";
import { decrypt, encrypt } from "../lib/crypto.ts";
import { AppError } from "../lib/errors.ts";
import {
  buildOtpAuthUri,
  consumeRecoveryCode,
  DEFAULT_ISSUER,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCodes,
  verifyTotpCode,
} from "../lib/mfa.ts";
import { config } from "../config.ts";
import { loginEmailRatelimit, loginRatelimit, redis } from "../lib/redis.ts";
import { authenticate, type JwtPayload } from "../middleware/authenticate.ts";
import { invalidateUserStatus } from "../lib/userStatus.ts";
import { sendEmergencyReset } from "../services/email.ts";

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1),
});

const challengeSchema = z.object({
  challengeToken: z.string().min(1),
});

const verifyCodeSchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().trim().min(6).max(16),
});

const regenerateSchema = z.object({
  code: z.string().trim().min(6).max(10),
});

const enableMfaStartSchema = z.object({
  password: z.string().min(1),
});

const enableMfaConfirmSchema = z.object({
  code: z.string().trim().min(6).max(10),
});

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
  return new AppError(429, "Too many attempts. Try again in a few minutes.", "RATE_LIMITED");
}

function verifyChallengeToken(app: FastifyInstance, token: string): JwtPayload {
  let payload: JwtPayload;
  try {
    payload = app.jwt.verify<JwtPayload>(token);
  } catch {
    throw new AppError(401, "Verification session expired. Please sign in again.", "CHALLENGE_EXPIRED");
  }
  if (!payload.mfaPending || !payload.sub || !payload.businessId) {
    throw new AppError(401, "Invalid verification session", "INVALID_CHALLENGE");
  }
  return payload;
}

function toAuthUser(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    businessId: user.businessId,
    mfaEnabled: Boolean(user.mfaEnabled),
  };
}

export const authRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.post("/auth/login", async (request, reply) => {
    // Per-IP limit first, before parsing or touching the DB.
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parseResult = loginSchema.safeParse(request.body);
    if (!parseResult.success) {
      throw new AppError(400, "Invalid email or password format", "VALIDATION_ERROR");
    }

    const { email, password } = parseResult.data;

    // Per-account limit, independent of source IP.
    const emailLimit = await loginEmailRatelimit.limit(email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    const [user] = await db.select().from(users).where(eq(users.email, email));

    // Always run argon2.verify, even for unknown emails.
    const hash = user?.passwordHash ?? (await getDummyHash());
    let valid = false;
    try {
      valid = await argon2.verify(hash, password);
    } catch {
      valid = false;
    }

    if (!user || !valid) {
      throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
    }

    // Only reveal deactivation once the password is proven correct.
    if (!user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }

    await loginEmailRatelimit.resetIdentifier(email);

    // If 2FA is not yet enabled for this user, issue a full JWT directly.
    // Users can enable 2FA from their profile settings once logged in.
    if (!user.mfaEnabled) {
      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      const token = app.jwt.sign({
        sub: user.id,
        businessId: user.businessId,
        role: user.role,
        name: user.name,
        tokenVersion: user.tokenVersion,
      });
      return { mfaRequired: false, token, user: toAuthUser(user) };
    }

    // User has 2FA enabled — issue a short-lived challenge token.
    const challengeToken = app.jwt.sign(
      {
        sub: user.id,
        businessId: user.businessId,
        role: user.role,
        name: user.name,
        mfaPending: true,
        mfaSetupRequired: false,
      },
      { expiresIn: "5m" },
    );

    return {
      mfaRequired: true,
      mfaSetupRequired: false,
      challengeToken,
      user: toAuthUser(user),
    };
  });

  // Start mandatory TOTP enrollment using the short-lived challenge token
  app.post("/auth/mfa/setup/start", async (request, reply) => {
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = challengeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Missing verification session", "VALIDATION_ERROR");
    }

    const challenge = verifyChallengeToken(app, parsed.data.challengeToken);
    if (!challenge.mfaSetupRequired) {
      throw new AppError(409, "Two-step verification is already enabled", "MFA_ALREADY_ENABLED");
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, challenge.sub), eq(users.businessId, challenge.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-step verification is already enabled", "MFA_ALREADY_ENABLED");
    }

    const secret = generateTotpSecret();
    const secretEncrypted = encrypt(secret);
    await db
      .update(users)
      .set({ mfaSecretEncrypted: secretEncrypted })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    const otpauthUri = buildOtpAuthUri({ secret, email: user.email, issuer: DEFAULT_ISSUER });
    return { secret, otpauthUri, issuer: DEFAULT_ISSUER, email: user.email };
  });

  // Confirm enrollment with a 6-digit authenticator code, generate 8 recovery codes, and issue full JWT
  app.post("/auth/mfa/setup/confirm", async (request, reply) => {
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = verifyCodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Enter the 6-digit code from your authenticator app", "VALIDATION_ERROR");
    }

    const challenge = verifyChallengeToken(app, parsed.data.challengeToken);
    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, challenge.sub), eq(users.businessId, challenge.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-step verification is already enabled", "MFA_ALREADY_ENABLED");
    }
    if (!user.mfaSecretEncrypted) {
      throw new AppError(400, "Start 2FA setup first", "MFA_SETUP_NOT_STARTED");
    }

    const emailLimit = await loginEmailRatelimit.limit(user.email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    let secret: string;
    try {
      secret = decrypt(user.mfaSecretEncrypted);
    } catch {
      throw new AppError(500, "Failed to read verification secret", "INTERNAL_ERROR");
    }

    if (!verifyTotpCode(secret, parsed.data.code)) {
      throw new AppError(401, "Invalid verification code. Please check your app and try again.", "INVALID_MFA_CODE");
    }

    await loginEmailRatelimit.resetIdentifier(user.email);

    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = await hashRecoveryCodes(recoveryCodes);
    const now = new Date();

    await db
      .update(users)
      .set({
        mfaEnabled: true,
        mfaEnabledAt: now,
        mfaRecoveryCodes: recoveryHashes,
        lastLoginAt: now,
      })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    await db.insert(auditLog).values({
      businessId: user.businessId,
      actorId: user.id,
      actorType: user.role,
      action: "mfa_enabled",
      targetUserId: user.id,
      details: { method: "totp" },
    });

    const token = app.jwt.sign({
      sub: user.id,
      businessId: user.businessId,
      role: user.role,
      name: user.name,
      tokenVersion: user.tokenVersion,
    });

    return {
      token,
      user: { ...toAuthUser(user), mfaEnabled: true },
      recoveryCodes,
    };
  });

  // Verify TOTP code or single-use backup recovery code on sign-in
  app.post("/auth/mfa/verify", async (request, reply) => {
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = verifyCodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Enter a valid verification or recovery code", "VALIDATION_ERROR");
    }

    const challenge = verifyChallengeToken(app, parsed.data.challengeToken);
    if (challenge.mfaSetupRequired) {
      throw new AppError(400, "Complete 2FA setup first", "MFA_SETUP_REQUIRED");
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, challenge.sub), eq(users.businessId, challenge.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new AppError(400, "Two-step verification is not configured", "MFA_SETUP_REQUIRED");
    }

    const emailLimit = await loginEmailRatelimit.limit(user.email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    let secret: string;
    try {
      secret = decrypt(user.mfaSecretEncrypted);
    } catch {
      throw new AppError(500, "Failed to read verification secret", "INTERNAL_ERROR");
    }

    const totpResult = verifyTotpCode(secret, parsed.data.code);
    let ok = false;
    let usedRecoveryCode = false;
    let remainingHashes = Array.isArray(user.mfaRecoveryCodes) ? user.mfaRecoveryCodes : [];
    let matchedTotpCounter: number | null = null;

    if (totpResult !== false) {
      // Fix 1: replay-attack guard — reject a code whose counter step has already been used.
      if (user.mfaLastUsedCounter !== null && totpResult <= user.mfaLastUsedCounter) {
        throw new AppError(401, "Code already used", "MFA_CODE_ALREADY_USED");
      }
      ok = true;
      matchedTotpCounter = totpResult;
    } else if (remainingHashes.length > 0) {
      const recovery = await consumeRecoveryCode(remainingHashes, parsed.data.code);
      if (recovery.matched) {
        ok = true;
        usedRecoveryCode = true;
        remainingHashes = recovery.remainingHashes;
      }
    }

    if (!ok) {
      throw new AppError(401, "Invalid verification code", "INVALID_MFA_CODE");
    }

    await loginEmailRatelimit.resetIdentifier(user.email);

    const now = new Date();
    await db
      .update(users)
      .set({
        lastLoginAt: now,
        ...(usedRecoveryCode ? { mfaRecoveryCodes: remainingHashes } : {}),
        ...(matchedTotpCounter !== null ? { mfaLastUsedCounter: matchedTotpCounter } : {}),
      })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    if (usedRecoveryCode) {
      await db.insert(auditLog).values({
        businessId: user.businessId,
        actorId: user.id,
        actorType: user.role,
        action: "mfa_recovery_code_used",
        targetUserId: user.id,
        details: { remainingRecoveryCodes: remainingHashes.length },
      });
    }

    const token = app.jwt.sign({
      sub: user.id,
      businessId: user.businessId,
      role: user.role,
      name: user.name,
      tokenVersion: user.tokenVersion,
    });

    // Fix 2: only expose recovery-code fields when a recovery code was actually used.
    return {
      token,
      user: toAuthUser(user),
      ...(usedRecoveryCode
        ? { usedRecoveryCode: true, remainingRecoveryCodes: remainingHashes.length }
        : {}),
    };
  });

  // Regenerate 8 fresh backup recovery codes (requires current 6-digit TOTP code)
  app.post("/auth/mfa/recovery-codes/regenerate", { preHandler: [authenticate] }, async (request, reply) => {
    // Fix 3: rate-limit this sensitive endpoint the same way other auth endpoints are.
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = regenerateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Enter your current 6-digit authenticator code", "VALIDATION_ERROR");
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, request.user.sub), eq(users.businessId, request.user.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new AppError(400, "Two-step verification is not enabled", "MFA_NOT_ENABLED");
    }

    const emailLimit = await loginEmailRatelimit.limit(user.email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    const secret = decrypt(user.mfaSecretEncrypted);
    const totpResult = verifyTotpCode(secret, parsed.data.code);

    if (totpResult === false) {
      throw new AppError(401, "Invalid authenticator code", "INVALID_MFA_CODE");
    }

    // Fix 1: replay-attack guard for regenerate endpoint.
    if (user.mfaLastUsedCounter !== null && totpResult <= user.mfaLastUsedCounter) {
      throw new AppError(401, "Code already used", "MFA_CODE_ALREADY_USED");
    }

    const recoveryCodes = generateRecoveryCodes(8);
    const hashes = await hashRecoveryCodes(recoveryCodes);

    await db
      .update(users)
      .set({ mfaRecoveryCodes: hashes, mfaLastUsedCounter: totpResult })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    await db.insert(auditLog).values({
      businessId: user.businessId,
      actorId: user.id,
      actorType: user.role,
      action: "mfa_recovery_codes_regenerated",
      targetUserId: user.id,
      details: { count: recoveryCodes.length },
    });

    return { recoveryCodes };
  });

  // Enable 2FA from within the app (authenticated user, requires password re-verification)
  app.post("/auth/mfa/enable/start", { preHandler: [authenticate] }, async (request, reply) => {
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = enableMfaStartSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Current password is required", "VALIDATION_ERROR");
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, request.user.sub), eq(users.businessId, request.user.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-factor authentication is already enabled", "MFA_ALREADY_ENABLED");
    }

    const emailLimit = await loginEmailRatelimit.limit(user.email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    let valid = false;
    try {
      valid = await argon2.verify(user.passwordHash, parsed.data.password);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new AppError(401, "Invalid password", "INVALID_CREDENTIALS");
    }

    const secret = generateTotpSecret();
    const secretEncrypted = encrypt(secret);
    await db
      .update(users)
      .set({ mfaSecretEncrypted: secretEncrypted })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    const uri = buildOtpAuthUri({ secret, email: user.email, issuer: DEFAULT_ISSUER });
    return { uri, secret };
  });

  // Confirm in-app 2FA enrollment with a 6-digit TOTP code
  app.post("/auth/mfa/enable/confirm", { preHandler: [authenticate] }, async (request, reply) => {
    const ip = request.ip ?? "unknown";
    const ipLimit = await loginRatelimit.limit(ip);
    if (!ipLimit.success) throw rateLimited(reply, ipLimit.reset);

    const parsed = enableMfaConfirmSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError(400, "Enter the 6-digit code from your authenticator app", "VALIDATION_ERROR");
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, request.user.sub), eq(users.businessId, request.user.businessId)));
    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }
    if (user.mfaEnabled) {
      throw new AppError(409, "Two-factor authentication is already enabled", "MFA_ALREADY_ENABLED");
    }
    if (!user.mfaSecretEncrypted) {
      throw new AppError(400, "Start 2FA setup first", "MFA_SETUP_NOT_STARTED");
    }

    const emailLimit = await loginEmailRatelimit.limit(user.email);
    if (!emailLimit.success) throw rateLimited(reply, emailLimit.reset);

    let secret: string;
    try {
      secret = decrypt(user.mfaSecretEncrypted);
    } catch {
      throw new AppError(500, "Failed to read verification secret", "INTERNAL_ERROR");
    }

    const totpResult = verifyTotpCode(secret, parsed.data.code);
    if (totpResult === false) {
      throw new AppError(401, "Invalid verification code. Please check your app and try again.", "INVALID_MFA_CODE");
    }

    await loginEmailRatelimit.resetIdentifier(user.email);

    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = await hashRecoveryCodes(recoveryCodes);
    const now = new Date();

    await db
      .update(users)
      .set({
        mfaEnabled: true,
        mfaEnabledAt: now,
        mfaRecoveryCodes: recoveryHashes,
        mfaLastUsedCounter: null,
      })
      .where(and(eq(users.id, user.id), eq(users.businessId, user.businessId)));

    await db.insert(auditLog).values({
      businessId: user.businessId,
      actorId: user.id,
      actorType: user.role,
      action: "mfa_enabled",
      targetUserId: user.id,
      details: { method: "totp", source: "in_app" },
    });

    return { recoveryCodes };
  });

  app.get("/auth/me", { preHandler: [authenticate] }, async (request) => {
    const [user] = await db.select().from(users).where(eq(users.id, request.user.sub));

    if (!user || !user.active) {
      throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
    }

    return {
      user: {
        ...toAuthUser(user),
        recoveryCodesRemaining: Array.isArray(user.mfaRecoveryCodes) ? user.mfaRecoveryCodes.length : 0,
      },
    };
  });

  // POST /auth/mfa/disable — authenticated: disable own 2FA with password confirmation
  app.post("/auth/mfa/disable", { preHandler: [authenticate] }, async (request) => {
    const { password } = z.object({ password: z.string().min(1) }).parse(request.body);
    const { sub, businessId } = request.user;

    const [user] = await db.select().from(users).where(and(eq(users.id, sub), eq(users.businessId, businessId)));
    if (!user) throw new AppError(404, "User not found", "NOT_FOUND");
    if (!user.mfaEnabled) throw new AppError(400, "2FA is not enabled", "MFA_NOT_ENABLED");

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) throw new AppError(401, "Incorrect password", "INVALID_PASSWORD");

    await db.update(users).set({
      mfaEnabled: false,
      mfaSecretEncrypted: null,
      mfaRecoveryCodes: [],
      mfaEnabledAt: null,
      mfaLastUsedCounter: null,
    }).where(eq(users.id, sub));

    await db.insert(auditLog).values({
      businessId,
      actorId: sub,
      actorType: user.role,
      action: "mfa_disabled_self",
      details: { email: user.email },
    });

    return { ok: true };
  });

  // POST /auth/mfa/emergency-reset — public: send reset link by email
  app.post("/auth/mfa/emergency-reset", async (request, reply) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) }).parse(request.body);

    // Rate limit by email to prevent abuse
    const emailLimit = await loginEmailRatelimit.limit(email);
    if (!emailLimit.success) {
      reply.header("Retry-After", String(Math.ceil((emailLimit.reset - Date.now()) / 1000)));
      throw new AppError(429, "Too many requests. Try again later.", "RATE_LIMITED");
    }

    // Look up user silently — always return ok to prevent enumeration
    const [user] = await db.select().from(users).where(eq(users.email, email));
    if (user && user.mfaEnabled) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const token = ((request.server as FastifyInstance).jwt.sign as any)(
        { sub: user.id, businessId: user.businessId, purpose: "mfa_emergency_reset" },
        { expiresIn: "15m" }
      ) as string;
      await sendEmergencyReset({ to: user.email, name: user.name ?? user.email, token, dashboardUrl: config.DASHBOARD_URL });
    }

    return { ok: true };
  });

  // POST /auth/mfa/emergency-reset/confirm — public: consume reset link and disable 2FA
  app.post("/auth/mfa/emergency-reset/confirm", async (request) => {
    const { token } = z.object({ token: z.string().min(1) }).parse(request.body);

    let payload: { sub: string; businessId: string; purpose: string };
    try {
      payload = (request.server as FastifyInstance).jwt.verify(token) as typeof payload;
    } catch {
      throw new AppError(400, "Invalid or expired reset link", "INVALID_TOKEN");
    }

    if (payload.purpose !== "mfa_emergency_reset") {
      throw new AppError(400, "Invalid token purpose", "INVALID_TOKEN");
    }

    // Prevent replay: check if token was already used
    const usedKey = `mfa_er_used:${token}`;
    const alreadyUsed = await redis.get(usedKey);
    if (alreadyUsed) throw new AppError(400, "This reset link has already been used", "TOKEN_ALREADY_USED");

    const [user] = await db.select().from(users).where(eq(users.id, payload.sub));
    if (!user) throw new AppError(404, "User not found", "NOT_FOUND");

    await db.update(users).set({
      mfaEnabled: false,
      mfaSecretEncrypted: null,
      mfaRecoveryCodes: [],
      mfaEnabledAt: null,
      mfaLastUsedCounter: null,
    }).where(eq(users.id, payload.sub));

    // Mark token as used (20 min TTL)
    await redis.setex(usedKey, 1200, "1");

    await db.insert(auditLog).values({
      businessId: payload.businessId,
      actorId: payload.sub,
      actorType: "system",
      action: "mfa_emergency_reset",
      details: { email: user.email },
    });

    return { ok: true };
  });

  // POST /auth/change-password — authenticated: change own password
  app.post("/auth/change-password", { preHandler: [authenticate] }, async (request) => {
    const { currentPassword, newPassword } = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8, "New password must be at least 8 characters"),
    }).parse(request.body);

    const { sub, businessId } = request.user;
    const [user] = await db.select().from(users).where(and(eq(users.id, sub), eq(users.businessId, businessId)));
    if (!user) throw new AppError(404, "User not found", "NOT_FOUND");

    const valid = await argon2.verify(user.passwordHash, currentPassword);
    if (!valid) throw new AppError(401, "Current password is incorrect", "INVALID_PASSWORD");

    const newHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    // Bug 4.4: increment tokenVersion so all existing sessions on other devices are rejected.
    await db.update(users).set({
      passwordHash: newHash,
      tokenVersion: sql`${users.tokenVersion} + 1`,
    }).where(eq(users.id, sub));

    invalidateUserStatus(sub);

    await db.insert(auditLog).values({
      businessId,
      actorId: sub,
      actorType: user.role,
      action: "password_changed",
      details: {},
    });

    return { ok: true };
  });

  // Bug 4.4: increment tokenVersion on logout so the token is rejected on all devices.
  // This makes logout server-side: any copy of the token that leaves the client
  // (e.g. another browser tab that didn't clear localStorage) is immediately invalid.
  app.post("/auth/logout", { preHandler: [authenticate] }, async (request) => {
    const { sub } = request.user;
    await db.update(users).set({
      tokenVersion: sql`${users.tokenVersion} + 1`,
    }).where(eq(users.id, sub));
    invalidateUserStatus(sub);
    return { ok: true };
  });
};
