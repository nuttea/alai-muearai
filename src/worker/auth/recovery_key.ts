/**
 * Guest recovery keys: generation, normalization, and hashing.
 *
 * The key is 20 bytes of CSPRNG output (160 bits) encoded as Crockford
 * base32 — 32 unambiguous characters, displayed as four dash-separated
 * groups: XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX. It is the ONLY credential for
 * a guest account: high entropy means no online brute-force is feasible
 * (2^160), so it is compared by hash lookup, no slow KDF needed.
 *
 * Storage: HMAC-SHA256 over the normalized key, keyed by an HKDF derivation
 * of the dedicated GUEST_RECOVERY_SECRET (salt/info domain-separate it; the
 * secret is INDEPENDENT of SESSION_SECRET — deliberately NO fallback, so a
 * leaked or rotated session secret neither exposes nor invalidates key
 * hashes by itself) — a database leak alone does not reveal usable key
 * hashes. The plaintext key exists exactly once: in the create/rotate JSON
 * response. It is NEVER stored, logged, or included in errors.
 *
 * Fail-closed: an empty GUEST_RECOVERY_SECRET makes hashing (and therefore
 * guest create/recover/rotate) throw — there is no "hash with whatever is
 * around" mode. WARNING for operators: setting or changing
 * GUEST_RECOVERY_SECRET destroys every existing recovery key (old hashes can
 * no longer be verified). Configure it ONCE before the first guest account
 * exists. Keys hashed under SESSION_SECRET (the pre-launch dev scheme) exist
 * only in local/dev databases; there is no verification or migration path
 * from those hashes — production never trusts SESSION_SECRET here.
 *
 * Normalization is Crockford: case-insensitive, dashes/spaces ignored, and
 * the ambiguous letters I/L → 1 and O → 0 are mapped on input.
 *
 * Tags: guest, recovery-key, crypto, hmac, hkdf
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest.ts, src/worker/env.ts, src/worker/base64.ts
 */

import { ConfigurationError } from "../http";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
export const RECOVERY_KEY_CHARS = 32; // 32 chars = 160 bits
const KEY_BYTES = 20; // 20 bytes = 160 bits = 32 * 5, no padding bits

const encoder = new TextEncoder();

/** Generate a display-formatted recovery key: XXXXXXXX-XXXXXXXX-… (4 groups). */
export function generateRecoveryKey(): string {
  const bytes = new Uint8Array(new ArrayBuffer(KEY_BYTES));
  crypto.getRandomValues(bytes);
  let buffer = 0;
  let bits = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    buffer = (buffer << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.replace(/(.{8})(?=.)/g, "$1-");
}

/**
 * Canonicalize user input for hashing. Returns the 32-char canonical string,
 * or null when the input is not a well-formed key (wrong length/alphabet) —
 * callers turn null into 400 invalid_recovery_key.
 */
export function normalizeRecoveryKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/I/g, "1")
    .replace(/L/g, "1")
    .replace(/O/g, "0");
  if (!/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{32}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * HMAC-SHA256(HKDF-SHA256(secret), normalizedKey) as lowercase hex.
 * `secret` is the dedicated GUEST_RECOVERY_SECRET material (Config.recoveryKeySecret)
 * — never SESSION_SECRET; HKDF domain-separates this use. Fail-closed: an
 * empty secret refuses to hash (and empty Config.recoveryKeySecret is the
 * only state a missing GUEST_RECOVERY_SECRET can produce — no fallback).
 */
export async function hashRecoveryKey(normalized: string, secret: string): Promise<string> {
  if (secret === "") {
    // Typed so the router maps it to a CLEAR 503 (code recovery_secret_missing)
    // instead of a generic 500; the message names the env var, never a value.
    throw new ConfigurationError(
      "recovery_secret_missing",
      "GUEST_RECOVERY_SECRET is not configured; refusing to hash recovery keys.",
    );
  }
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const hmacKeyBytes = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("alai-muearai:guest-recovery-key:v1"),
      info: encoder.encode("hmac-sha256"),
    },
    baseKey,
    256,
  );
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    hmacKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(normalized));
  const bytes = new Uint8Array(signature);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += (bytes[i]! & 0xff).toString(16).padStart(2, "0");
  return hex;
}
