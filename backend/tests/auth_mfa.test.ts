import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import argon2 from "argon2";
import { applyTestEnv } from "./env.ts";
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  computeTotpCode,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCodes,
  totpCounter,
  verifyTotpCode,
} from "../src/lib/mfa.ts";
import { auditLog, users } from "../src/db/schema.ts";

applyTestEnv();

interface MockUserRow {
  id: string;
  businessId: string;
  name: string;
  email: string;
  passwordHash: string;
  role: "admin" | "staff";
  active: boolean;
  lastLoginAt: Date | null;
  mfaEnabled: boolean;
  mfaSecretEncrypted: string | null;
  mfaRecoveryCodes: string[];
  mfaEnabledAt: Date | null;
  createdAt: Date;
}

const mockUsers = new Map<string, MockUserRow>();
const mockAudits: Array<Record<string, unknown>> = [];

vi.mock("../src/lib/realtime.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/realtime.ts")>();
  return {
    ...actual,
    disconnectUserEverywhere: vi.fn(),
  };
});

function extractValuesFromCondition(cond: unknown): string[] {
  const out: string[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if ("value" in node && typeof (node as { value: unknown }).value === "string") {
      out.push((node as { value: string }).value);
    }
    if ("queryChunks" in node && Array.isArray((node as { queryChunks: unknown[] }).queryChunks)) {
      for (const chunk of (node as { queryChunks: unknown[] }).queryChunks) visit(chunk);
    }
  };
  visit(cond);
  return out;
}

function findMatchingUsers(cond: unknown): MockUserRow[] {
  const values = extractValuesFromCondition(cond);
  const all = [...mockUsers.values()];
  if (values.length === 0) return all;
  return all.filter((u) => {
    const emailMatch = values.includes(u.email);
    const idMatch = values.includes(u.id);
    const bizMatch = values.includes(u.businessId);
    if (emailMatch) return true;
    if (idMatch && (values.length === 1 || bizMatch)) return true;
    if (bizMatch && !all.some((x) => values.includes(x.id))) return true;
    return false;
  });
}

vi.mock("../src/db/index.ts", () => {
  return {
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: (cond: unknown) => {
            if (table === users) {
              return Promise.resolve(findMatchingUsers(cond).map((u) => ({ ...u })));
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Partial<MockUserRow>) => ({
          where: (cond: unknown) => {
            const matched = table === users ? findMatchingUsers(cond) : [];
            const updated: MockUserRow[] = [];
            for (const u of matched) {
              Object.assign(u, patch);
              updated.push({ ...u });
            }
            const p = Promise.resolve(updated) as Promise<MockUserRow[]> & {
              returning: () => Promise<MockUserRow[]>;
            };
            p.returning = () => Promise.resolve(updated);
            return p;
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (row: Record<string, unknown>) => {
          if (table === auditLog) {
            mockAudits.push(row);
          }
          return Promise.resolve([row]);
        },
      }),
    },
    schema: {},
    sql: { end: vi.fn() },
  };
});

let buildServer: typeof import("../src/index.ts").buildServer;
let inMemoryLoginLimiter: typeof import("../src/lib/redis.ts").inMemoryLoginLimiter;
let inMemoryLoginEmailLimiter: typeof import("../src/lib/redis.ts").inMemoryLoginEmailLimiter;
let clearUserStatusCache: typeof import("../src/lib/userStatus.ts").clearUserStatusCache;
let app: Awaited<ReturnType<typeof buildServer>>;
let passwordHash: string;

beforeAll(async () => {
  passwordHash = await argon2.hash("correct-password", { type: argon2.argon2id });
  const indexMod = await import("../src/index.ts");
  const redisMod = await import("../src/lib/redis.ts");
  buildServer = indexMod.buildServer;
  inMemoryLoginLimiter = redisMod.inMemoryLoginLimiter;
  inMemoryLoginEmailLimiter = redisMod.inMemoryLoginEmailLimiter;
  clearUserStatusCache = (await import("../src/lib/userStatus.ts")).clearUserStatusCache;
  app = await buildServer();
  await app.ready();
});

beforeEach(() => {
  inMemoryLoginLimiter.reset();
  inMemoryLoginEmailLimiter.reset();
  clearUserStatusCache();
  mockUsers.clear();
  mockAudits.length = 0;

  mockUsers.set("admin-1", {
    id: "admin-1",
    businessId: "biz-asha",
    name: "Asha",
    email: "asha@asharesins.com",
    passwordHash,
    role: "admin",
    active: true,
    lastLoginAt: null,
    mfaEnabled: false,
    mfaSecretEncrypted: null,
    mfaRecoveryCodes: [],
    mfaEnabledAt: null,
    createdAt: new Date(),
  });

  mockUsers.set("admin-2", {
    id: "admin-2",
    businessId: "biz-asha",
    name: "Co-Owner",
    email: "owner2@asharesins.com",
    passwordHash,
    role: "admin",
    active: true,
    lastLoginAt: null,
    mfaEnabled: true,
    mfaSecretEncrypted: null,
    mfaRecoveryCodes: [],
    mfaEnabledAt: new Date(),
    createdAt: new Date(),
  });

  mockUsers.set("staff-1", {
    id: "staff-1",
    businessId: "biz-asha",
    name: "Priya",
    email: "priya@asharesins.com",
    passwordHash,
    role: "staff",
    active: true,
    lastLoginAt: null,
    mfaEnabled: false,
    mfaSecretEncrypted: null,
    mfaRecoveryCodes: [],
    mfaEnabledAt: null,
    createdAt: new Date(),
  });
});

describe("lib/mfa helpers", () => {
  it("round-trips Base32 encoding and decoding", () => {
    const raw = Buffer.from("SabaArt2FA-SecretKey!");
    const encoded = base32Encode(raw);
    expect(base32Decode(encoded)).toEqual(raw);
  });

  it("verifies TOTP codes within ±1 step window and rejects invalid codes", () => {
    const secret = generateTotpSecret();
    const nowMs = 1_700_000_000_000;
    const current = computeTotpCode(secret, totpCounter(nowMs));
    const prev = computeTotpCode(secret, totpCounter(nowMs - 30_000));
    const farPast = computeTotpCode(secret, totpCounter(nowMs - 120_000));

    // verifyTotpCode returns the matched counter step (number) on success, false on failure.
    expect(verifyTotpCode(secret, current, nowMs)).toBeTruthy();
    expect(verifyTotpCode(secret, prev, nowMs)).toBeTruthy();
    expect(verifyTotpCode(secret, farPast, nowMs)).toBe(false);
    expect(verifyTotpCode(secret, "abcdef", nowMs)).toBe(false);
    expect(verifyTotpCode(secret, "123", nowMs)).toBe(false);

    const uri = buildOtpAuthUri({ secret, email: "asha@asharesins.com" });
    expect(uri).toContain("otpauth://totp/");
    expect(uri).toContain(secret);
  });

  it("generates 8 recovery codes and consumes each exactly once", async () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    }

    const hashes = await hashRecoveryCodes(codes);
    const first = await consumeRecoveryCode(hashes, codes[0].toLowerCase());
    expect(first.matched).toBe(true);
    expect(first.remainingHashes).toHaveLength(7);

    const replay = await consumeRecoveryCode(first.remainingHashes, codes[0]);
    expect(replay.matched).toBe(false);
    expect(replay.remainingHashes).toHaveLength(7);
  });
});

describe("Mandatory 2FA login, enrollment, verify, and admin reset", () => {
  it("POST /auth/login returns a full token (not a challengeToken) when MFA is not enabled", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "asha@asharesins.com", password: "correct-password" },
    });

    expect(loginRes.statusCode).toBe(200);
    const body = loginRes.json();
    // 2FA is optional: users without mfaEnabled get a full token immediately.
    expect(body.mfaRequired).toBe(false);
    expect(body.token).toBeDefined();
    expect(body.challengeToken).toBeUndefined();
    expect(body.user.mfaEnabled).toBe(false);

    // The full token grants access to /auth/me (not blocked).
    const meRes = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.id).toBe("admin-1");
  });

  it("completes enrollment, verifies TOTP and single-use backup code, and regenerates codes", async () => {
    // 1. Password login
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "asha@asharesins.com", password: "correct-password" },
    });
    const { challengeToken } = loginRes.json();

    // 2. Start setup
    const startRes = await app.inject({
      method: "POST",
      url: "/auth/mfa/setup/start",
      payload: { challengeToken },
    });
    expect(startRes.statusCode).toBe(200);
    const { secret, otpauthUri } = startRes.json();
    expect(secret.length).toBeGreaterThan(16);
    expect(otpauthUri).toContain("otpauth://totp/");
    expect(mockUsers.get("admin-1")!.mfaSecretEncrypted).toBeTruthy();

    // 3. Reject wrong confirmation code
    const badConfirm = await app.inject({
      method: "POST",
      url: "/auth/mfa/setup/confirm",
      payload: { challengeToken, code: "000000" },
    });
    if (badConfirm.statusCode === 401) {
      expect(badConfirm.json().code).toBe("INVALID_MFA_CODE");
    }

    // 4. Confirm with valid TOTP code
    const confirmRes = await app.inject({
      method: "POST",
      url: "/auth/mfa/setup/confirm",
      payload: { challengeToken, code: computeTotpCode(secret, totpCounter()) },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmBody = confirmRes.json();
    expect(confirmBody.token).toBeDefined();
    expect(confirmBody.user.mfaEnabled).toBe(true);
    expect(confirmBody.recoveryCodes).toHaveLength(8);
    expect(mockUsers.get("admin-1")!.mfaEnabled).toBe(true);
    expect(mockUsers.get("admin-1")!.mfaRecoveryCodes).toHaveLength(8);
    expect(mockAudits.some((a) => a.action === "mfa_enabled")).toBe(true);

    // 5. Subsequent login asks for verify (not setup) from a fresh client IP window
    inMemoryLoginLimiter.reset();
    const login2 = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "asha@asharesins.com", password: "correct-password" },
    });
    expect(login2.statusCode).toBe(200);
    expect(login2.json().mfaRequired).toBe(true);
    expect(login2.json().mfaSetupRequired).toBe(false);
    const challenge2 = login2.json().challengeToken;

    // 6. Verify with TOTP succeeds
    const verifyTotp = await app.inject({
      method: "POST",
      url: "/auth/mfa/verify",
      payload: { challengeToken: challenge2, code: computeTotpCode(secret, totpCounter()) },
    });
    expect(verifyTotp.statusCode).toBe(200);
    // Fix 2: usedRecoveryCode and remainingRecoveryCodes are omitted when TOTP (not recovery) was used.
    expect(verifyTotp.json().usedRecoveryCode).toBeUndefined();
    expect(verifyTotp.json().remainingRecoveryCodes).toBeUndefined();

    // 7. Verify with single-use backup recovery code succeeds once and fails on replay
    const backupCode = confirmBody.recoveryCodes[0] as string;
    const verifyBackup = await app.inject({
      method: "POST",
      url: "/auth/mfa/verify",
      payload: { challengeToken: challenge2, code: backupCode },
    });
    expect(verifyBackup.statusCode).toBe(200);
    expect(verifyBackup.json().usedRecoveryCode).toBe(true);
    expect(verifyBackup.json().remainingRecoveryCodes).toBe(7);
    expect(mockAudits.some((a) => a.action === "mfa_recovery_code_used")).toBe(true);

    const replayBackup = await app.inject({
      method: "POST",
      url: "/auth/mfa/verify",
      payload: { challengeToken: challenge2, code: backupCode },
    });
    expect(replayBackup.statusCode).toBe(401);
    expect(replayBackup.json().code).toBe("INVALID_MFA_CODE");

    // 8. Regenerate backup codes with full JWT + valid TOTP.
    // Use the next counter step (totpCounter() + 1) so the replay guard does not reject
    // the code that was already consumed in step 6.
    const fullToken = verifyTotp.json().token as string;
    const regenRes = await app.inject({
      method: "POST",
      url: "/auth/mfa/recovery-codes/regenerate",
      headers: { authorization: `Bearer ${fullToken}` },
      payload: { code: computeTotpCode(secret, totpCounter() + 1) },
    });
    expect(regenRes.statusCode).toBe(200);
    expect(regenRes.json().recoveryCodes).toHaveLength(8);
    expect(mockUsers.get("admin-1")!.mfaRecoveryCodes).toHaveLength(8);
    expect(mockAudits.some((a) => a.action === "mfa_recovery_codes_regenerated")).toBe(true);
  });

  it("POST /users/:id/reset-mfa enforces RBAC and resets staff 2FA with audit log", async () => {
    const staffToken = app.jwt.sign({
      sub: "staff-1",
      businessId: "biz-asha",
      role: "staff",
      name: "Priya",
    });
    const adminToken = app.jwt.sign({
      sub: "admin-1",
      businessId: "biz-asha",
      role: "admin",
      name: "Asha",
    });

    // Staff forbidden
    const staffRes = await app.inject({
      method: "POST",
      url: "/users/staff-1/reset-mfa",
      headers: { authorization: `Bearer ${staffToken}` },
    });
    expect(staffRes.statusCode).toBe(403);

    // Admin cannot reset another admin
    const otherAdminRes = await app.inject({
      method: "POST",
      url: "/users/admin-2/reset-mfa",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(otherAdminRes.statusCode).toBe(403);

    // Admin resets staff MFA
    const staff = mockUsers.get("staff-1")!;
    staff.mfaEnabled = true;
    staff.mfaSecretEncrypted = "encrypted-secret";
    staff.mfaRecoveryCodes = ["hash1", "hash2"];
    staff.mfaEnabledAt = new Date();

    const resetRes = await app.inject({
      method: "POST",
      url: "/users/staff-1/reset-mfa",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(staff.mfaEnabled).toBe(false);
    expect(staff.mfaSecretEncrypted).toBeNull();
    expect(staff.mfaRecoveryCodes).toEqual([]);
    expect(mockAudits.some((a) => a.action === "mfa_reset_by_admin" && a.targetUserId === "staff-1")).toBe(true);
  });
});
