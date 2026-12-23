import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";

/**
 * Pure RFC 6238 TOTP (SHA-1, 6 digits, 30s period) and backup recovery-code helpers.
 * No external OTP dependencies required.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // excludes ambiguous 0/O/1/I
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const DEFAULT_ISSUER = "Saba Art Assistant";

/** Encode bytes to uppercase RFC 4648 Base32 without padding. */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

/** Decode RFC 4648 Base32 (ignores whitespace and `=` padding). */
export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid Base32 character in TOTP secret");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Generate a cryptographically random 160-bit Base32 TOTP secret. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** Build the standard `otpauth://totp/...` URI scanned by authenticator apps. */
export function buildOtpAuthUri(opts: {
  secret: string;
  email: string;
  issuer?: string;
}): string {
  const issuer = opts.issuer ?? DEFAULT_ISSUER;
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(opts.email)}`;
  const params = new URLSearchParams({
    secret: opts.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Compute the 6-digit HOTP/TOTP code for a given 30-second counter step. */
export function computeTotpCode(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, "0");
}

/** Return the current 30-second TOTP counter step for a millisecond timestamp. */
export function totpCounter(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * Constant-time TOTP verification allowing `window` steps of clock drift (default ±1 = ±30s).
 *
 * Returns the matched 30-second counter step (a positive integer) on success, or `false` on
 * failure. The caller should persist this counter and reject any future code whose step is ≤ the
 * stored value to prevent replay attacks.
 */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  nowMs: number = Date.now(),
  window = 1,
): number | false {
  const code = rawCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) return false;

  const base = totpCounter(nowMs);
  const givenBuf = Buffer.from(code, "utf8");
  let matchedStep: number | null = null;
  for (let delta = -window; delta <= window; delta++) {
    const step = base + delta;
    if (step < 0) continue;
    const expected = computeTotpCode(secretBase32, step);
    const expectedBuf = Buffer.from(expected, "utf8");
    // Always run timingSafeEqual for every window slot (constant-time).
    if (expectedBuf.length === givenBuf.length && timingSafeEqual(expectedBuf, givenBuf)) {
      if (matchedStep === null) matchedStep = step; // record earliest match only
    }
  }
  return matchedStep !== null ? matchedStep : false;
}

/** Normalize a recovery code for hashing/comparison (uppercase, no dashes/spaces). */
export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Generate `count` single-use recovery codes formatted `XXXX-XXXX`. */
export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(8);
    let chars = "";
    for (let j = 0; j < 8; j++) {
      chars += RECOVERY_ALPHABET[bytes[j]! % RECOVERY_ALPHABET.length];
    }
    codes.push(`${chars.slice(0, 4)}-${chars.slice(4, 8)}`);
  }
  return codes;
}

/** Hash recovery codes with argon2id before storing in DB. */
export async function hashRecoveryCodes(codes: string[]): Promise<string[]> {
  return Promise.all(
    codes.map((c) => argon2.hash(normalizeRecoveryCode(c), { type: argon2.argon2id })),
  );
}

/**
 * Verify a candidate recovery code against stored argon2id hashes.
 * If matched, removes the consumed hash and returns the remaining list.
 */
export async function consumeRecoveryCode(
  storedHashes: string[],
  rawInput: string,
): Promise<{ matched: boolean; remainingHashes: string[] }> {
  const normalized = normalizeRecoveryCode(rawInput);
  if (normalized.length !== 8) {
    return { matched: false, remainingHashes: storedHashes };
  }

  let matchedIndex = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    try {
      const ok = await argon2.verify(storedHashes[i]!, normalized);
      if (ok && matchedIndex === -1) {
        matchedIndex = i;
      }
    } catch {
      // ignore malformed hash entries
    }
  }

  if (matchedIndex === -1) {
    return { matched: false, remainingHashes: storedHashes };
  }

  return {
    matched: true,
    remainingHashes: storedHashes.filter((_, idx) => idx !== matchedIndex),
  };
}
