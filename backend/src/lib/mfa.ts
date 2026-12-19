import { createHmac, randomBytes, randomUUID } from "node:crypto";
import argon2 from "argon2";
import * as OTPAuth from "otpauth";
import { config } from "../config.ts";

// TOTP per RFC 6238: SHA-1, 6 digits, 30 s period, accept ±1 step.
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD = 30;
export const TOTP_WINDOW = 1;
export const MFA_ISSUER = "Knowvya";
export const RECOVERY_CODE_COUNT = 8;
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
export const MFA_MAX_ATTEMPTS = 5;

function totpFor(secretBase32: string, label = "user"): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: MFA_ISSUER,
    label,
    algorithm: "SHA1",
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

/** New random 160-bit secret, base32-encoded. */
export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function buildOtpauthUri(secretBase32: string, accountLabel: string): string {
  return totpFor(secretBase32, accountLabel).toString();
}

/** Current code (tests / seed only). */
export function generateTotp(secretBase32: string, timestamp: number = Date.now()): string {
  return totpFor(secretBase32).generate({ timestamp });
}

// Replay guard: a code (time step) accepted for a user cannot be accepted
// again. In-memory, so it is per-instance; the ±1 window bounds the exposure.
const lastAcceptedCounter = new Map<string, { counter: number; expiresAt: number }>();

export function clearTotpReplayCache(): void {
  lastAcceptedCounter.clear();
}

/**
 * Verify a 6-digit TOTP code. `replayKey` (usually the user id) enables the
 * replay guard. Comparison inside otpauth is constant-time.
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  replayKey?: string,
  timestamp: number = Date.now(),
): boolean {
  const token = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(token)) return false;
  let delta: number | null;
  try {
    delta = totpFor(secretBase32).validate({ token, timestamp, window: TOTP_WINDOW });
  } catch {
    return false;
  }
  if (delta === null) return false;
  if (!replayKey) return true;

  const counter = OTPAuth.TOTP.counter({ period: TOTP_PERIOD, timestamp }) + delta;
  const now = Date.now();
  const prev = lastAcceptedCounter.get(replayKey);
  if (prev && prev.expiresAt > now && counter <= prev.counter) return false;
  lastAcceptedCounter.set(replayKey, { counter, expiresAt: now + (TOTP_WINDOW * 2 + 2) * TOTP_PERIOD * 1000 });
  if (lastAcceptedCounter.size > 10_000) {
    for (const [k, v] of lastAcceptedCounter) if (v.expiresAt <= now) lastAcceptedCounter.delete(k);
  }
  return true;
}

// ─── Recovery codes ──────────────────────────────────────────────────────────

const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o/1/l/i

/** Canonical form used for hashing: lowercase, separators removed. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** 8 codes formatted "xxxxx-xxxxx" (50 bits each). */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(10);
    let s = "";
    for (const b of bytes) s += RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length];
    codes.push(`${s.slice(0, 5)}-${s.slice(5)}`);
  }
  return codes;
}

export async function hashRecoveryCodes(codes: string[]): Promise<string[]> {
  return Promise.all(codes.map((c) => argon2.hash(normalizeRecoveryCode(c), { type: argon2.argon2id })));
}

/** Index of the stored hash matching `code`, or -1. Checks every hash (no early exit on the code value). */
export async function findRecoveryCode(hashes: string[], code: string): Promise<number> {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length < 8 || normalized.length > 32) return -1;
  let found = -1;
  for (let i = 0; i < hashes.length; i++) {
    let ok = false;
    try {
      ok = await argon2.verify(hashes[i]!, normalized);
    } catch {
      ok = false;
    }
    if (ok && found === -1) found = i;
  }
  return found;
}

// ─── Challenge tokens ────────────────────────────────────────────────────────

/**
 * Challenge tokens are signed with a key derived from JWT_SECRET (not the
 * session key), so they fail verification anywhere a session token is
 * expected, in addition to `authenticate` rejecting any `purpose` claim.
 */
export const mfaChallengeKey = (): string =>
  createHmac("sha256", config.JWT_SECRET).update("knowvya:mfa-challenge:v1").digest("hex");

export const newChallengeId = (): string => randomUUID();

interface ChallengeState {
  attempts: number;
  used: boolean;
  expiresAt: number;
}

// Per-challenge attempt counters (server-side, per instance). The per-account
// limiter in the verify route bounds attempts across instances/challenges.
const challenges = new Map<string, ChallengeState>();

function challengeState(jti: string): ChallengeState {
  const now = Date.now();
  let state = challenges.get(jti);
  if (!state || state.expiresAt <= now) {
    state = { attempts: 0, used: false, expiresAt: now + (MFA_CHALLENGE_TTL_SECONDS + 60) * 1000 };
    challenges.set(jti, state);
  }
  if (challenges.size > 10_000) {
    for (const [k, v] of challenges) if (v.expiresAt <= now) challenges.delete(k);
  }
  return state;
}

/** Count one attempt. Returns false when the challenge is used or out of attempts. */
export function takeChallengeAttempt(jti: string): boolean {
  const state = challengeState(jti);
  if (state.used || state.attempts >= MFA_MAX_ATTEMPTS) return false;
  state.attempts += 1;
  return true;
}

export function isChallengeUsed(jti: string): boolean {
  return challenges.get(jti)?.used === true;
}

export function markChallengeUsed(jti: string): void {
  challengeState(jti).used = true;
}

export function clearMfaChallenges(): void {
  challenges.clear();
}
