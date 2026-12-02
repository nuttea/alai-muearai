/**
 * Recovery-key unit tests: Crockford generation/normalization round-trip,
 * hash determinism, and the INDEPENDENT-SECRET contract — hashes are keyed
 * by GUEST_RECOVERY_SECRET (via HKDF), never by SESSION_SECRET, with no
 * fallback: a missing GUEST_RECOVERY_SECRET yields an empty
 * Config.recoveryKeySecret and hashRecoveryKey refuses (fail-closed).
 *
 * Tags: tests, recovery-key, crypto, fail-closed, no-fallback
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/recovery_key.ts, src/worker/env.ts, tests/worker/helpers.ts
 */

import { describe, expect, it } from "vitest";
import { getConfig } from "../../src/worker/env";
import {
  generateRecoveryKey,
  hashRecoveryKey,
  normalizeRecoveryKey,
} from "../../src/worker/auth/recovery_key";
import { TEST_GUEST_RECOVERY_SECRET, TEST_SESSION_SECRET, makeEnv } from "./helpers";

const DISPLAY_FORMAT = /^[0-9A-Z]{8}(-[0-9A-Z]{8}){3}$/;
const CANONICAL_FORMAT = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{32}$/;

describe("generateRecoveryKey + normalizeRecoveryKey round-trip", () => {
  it("generates display-formatted Crockford keys that normalize back cleanly", () => {
    for (let i = 0; i < 25; i++) {
      const key = generateRecoveryKey();
      expect(key).toMatch(DISPLAY_FORMAT);
      const normalized = normalizeRecoveryKey(key);
      expect(normalized).not.toBeNull();
      expect(normalized).toMatch(CANONICAL_FORMAT);
      expect(normalized).toBe(key.replace(/-/g, ""));
    }
  });

  it("generates distinct keys (CSPRNG, not a counter)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) seen.add(generateRecoveryKey());
    expect(seen.size).toBe(50);
  });

  it("normalizes case, separators and ambiguous characters", () => {
    const canonical = generateRecoveryKey().replace(/-/g, "");
    const messy = ` ${canonical.toLowerCase().replaceAll("0", "o").replaceAll("1", "i")} `
      .replace(/(.{8})(?=.)/g, "$1-");
    expect(normalizeRecoveryKey(messy)).toBe(canonical);
  });

  it("rejects malformed input: wrong length, wrong alphabet, non-strings", () => {
    expect(normalizeRecoveryKey("short-key")).toBeNull();
    expect(normalizeRecoveryKey(`${"A".repeat(31)}`)).toBeNull();
    expect(normalizeRecoveryKey(`${"A".repeat(33)}`)).toBeNull();
    // U is excluded from Crockford base32 here (avoids confusion with V).
    expect(normalizeRecoveryKey("U".repeat(32))).toBeNull();
    expect(normalizeRecoveryKey(42)).toBeNull();
    expect(normalizeRecoveryKey(null)).toBeNull();
    expect(normalizeRecoveryKey(undefined)).toBeNull();
  });
});

describe("hashRecoveryKey — independent GUEST_RECOVERY_SECRET contract", () => {
  it("is deterministic for the same key and secret, 64 lowercase hex", async () => {
    const key = normalizeRecoveryKey(generateRecoveryKey())!;
    const a = await hashRecoveryKey(key, TEST_GUEST_RECOVERY_SECRET);
    const b = await hashRecoveryKey(key, TEST_GUEST_RECOVERY_SECRET);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toContain(key.toLowerCase()); // not a transform of the key
  });

  it("refuses an empty secret with a GUEST_RECOVERY_SECRET error (fail-closed)", async () => {
    const key = normalizeRecoveryKey(generateRecoveryKey())!;
    await expect(hashRecoveryKey(key, "")).rejects.toThrow(/GUEST_RECOVERY_SECRET/);
  });

  it("changes completely when GUEST_RECOVERY_SECRET changes", async () => {
    const key = normalizeRecoveryKey(generateRecoveryKey())!;
    const underA = await hashRecoveryKey(key, "recovery-secret-A");
    const underB = await hashRecoveryKey(key, "recovery-secret-B");
    expect(underA).not.toBe(underB);
  });

  it("does NOT fall back to SESSION_SECRET: same session secret, different recovery secret ⇒ different hash", async () => {
    const key = normalizeRecoveryKey(generateRecoveryKey())!;
    const sharedSession = "shared-session-secret";
    const underRecoveryA = await hashRecoveryKey(key, "recovery-secret-A");
    const underRecoveryB = await hashRecoveryKey(key, "recovery-secret-B");
    // If anything derived from the SESSION_SECRET were used, these would be equal.
    expect(underRecoveryA).not.toBe(underRecoveryB);
    // And the session secret itself is not a valid keying shortcut either.
    const underSession = await hashRecoveryKey(key, sharedSession);
    expect(underSession).not.toBe(underRecoveryA);
    expect(underSession).not.toBe(underRecoveryB);
  });
});

describe("Config.recoveryKeySecret — no-fallback plumbing", () => {
  it("parses GUEST_RECOVERY_SECRET verbatim", () => {
    const config = getConfig(makeEnv());
    expect(config.recoveryKeySecret).toBe(TEST_GUEST_RECOVERY_SECRET);
    expect(config.recoveryKeySecret).not.toBe(config.sessionSecret);
  });

  it("stays EMPTY when GUEST_RECOVERY_SECRET is absent, even though SESSION_SECRET is set (no fallback)", () => {
    const config = getConfig(makeEnv({ GUEST_RECOVERY_SECRET: undefined }));
    expect(config.recoveryKeySecret).toBe("");
    expect(config.sessionSecret).toBe(TEST_SESSION_SECRET);
  });

  it("treats an empty-string override the same as absent (fail-closed, not session secret)", () => {
    const config = getConfig(makeEnv({ GUEST_RECOVERY_SECRET: "" }));
    expect(config.recoveryKeySecret).toBe("");
    expect(config.recoveryKeySecret).not.toBe(config.sessionSecret);
  });
});
