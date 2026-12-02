/**
 * Guest account use-cases: create, recover (login), rotate.
 *
 * Guests and Google accounts are SEPARATE principal types — there is
 * deliberately NO linking/migration between them (approved decision). A guest
 * account's only credential is its recovery key: created once, shown once,
 * hash-stored (HMAC/HKDF — see recovery_key.ts), rotated by proving the
 * current key in an authenticated session.
 *
 * Rotation bumps users.account_version; sessions embed the version they were
 * minted against and the router refuses mismatches, so every OTHER session
 * dies at rotation while the rotating client gets a fresh cookie.
 *
 * Nothing in this module logs. Error messages never contain key material.
 *
 * Tags: guest, auth, recovery-key, account-version
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/db.ts, src/worker/auth/recovery_key.ts, src/worker/auth/session.ts, src/worker/index.ts
 */

import type { Config } from "../env";
import { HttpError } from "../http";
import {
  findGuestAccountByKeyHash,
  insertGuestUser,
  newGuestUserId,
  nowIso,
  rotateGuestCredential,
  touchLastSeen,
} from "../db";
import { guestSessionUser, type SessionUser } from "./session";
import {
  generateRecoveryKey,
  hashRecoveryKey,
  normalizeRecoveryKey,
} from "./recovery_key";

export interface GuestAccountCreated {
  sessionUser: SessionUser;
  /** Plaintext key — response body only, shown to the user exactly once. */
  recoveryKey: string;
}

const BAD_FORMAT =
  "Recovery keys are 32 characters in groups like XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX.";

/** Create a fresh guest account and mint its first session. */
export async function createGuestAccount(
  db: D1Database,
  config: Config,
): Promise<GuestAccountCreated> {
  const recoveryKey = generateRecoveryKey();
  const normalized = normalizeRecoveryKey(recoveryKey);
  if (normalized === null) {
    throw new Error("Generated recovery key failed normalization; refusing to create account.");
  }
  const keyHash = await hashRecoveryKey(normalized, config.recoveryKeySecret);
  const userId = newGuestUserId();
  await insertGuestUser(db, { userId, keyHash, at: nowIso() });
  return { sessionUser: guestSessionUser(userId, 1), recoveryKey };
}

/** Recover (log into) a guest account with its recovery key. */
export async function recoverGuestAccount(
  db: D1Database,
  config: Config,
  rawKey: unknown,
): Promise<SessionUser> {
  const normalized = normalizeRecoveryKey(rawKey);
  if (normalized === null) {
    throw new HttpError(400, "invalid_recovery_key", BAD_FORMAT);
  }
  const keyHash = await hashRecoveryKey(normalized, config.recoveryKeySecret);
  const account = await findGuestAccountByKeyHash(db, keyHash);
  if (account === null || account.identityType !== "guest") {
    // Same code for unknown keys and non-guest rows: no account-state leaks.
    throw new HttpError(401, "invalid_recovery_key", "No guest account matches that recovery key.");
  }
  await touchLastSeen(db, account.userId, nowIso());
  return guestSessionUser(account.userId, account.accountVersion);
}

/**
 * Rotate the caller's recovery key. Requires the CURRENT key even though the
 * session is authenticated: a stolen session alone must not be able to lock
 * the owner out by minting a new key.
 */
export async function rotateGuestKey(
  db: D1Database,
  config: Config,
  session: SessionUser,
  rawKey: unknown,
): Promise<GuestAccountCreated> {
  if (session.type !== "guest") {
    throw new HttpError(403, "forbidden", "Only guest accounts have a recovery key.");
  }
  const normalized = normalizeRecoveryKey(rawKey);
  if (normalized === null) {
    throw new HttpError(400, "invalid_recovery_key", BAD_FORMAT);
  }
  const keyHash = await hashRecoveryKey(normalized, config.recoveryKeySecret);
  const account = await findGuestAccountByKeyHash(db, keyHash);
  if (account === null || account.userId !== session.userId || account.identityType !== "guest") {
    throw new HttpError(401, "invalid_recovery_key", "That key does not match this account.");
  }
  const newKey = generateRecoveryKey();
  const newNormalized = normalizeRecoveryKey(newKey);
  if (newNormalized === null) {
    throw new Error("Generated recovery key failed normalization; refusing to rotate.");
  }
  const newHash = await hashRecoveryKey(newNormalized, config.recoveryKeySecret);
  if (session.accountVersion === null) {
    throw new HttpError(401, "unauthorized", "Guest session is missing its account version.");
  }
  const newVersion = await rotateGuestCredential(
    db,
    session.userId,
    session.accountVersion,
    keyHash,
    newHash,
    nowIso(),
  );
  if (newVersion === null) {
    // The conditional mutation applied nothing (stale session version or a
    // competing rotation already swapped the hash). The stored credential is
    // untouched, so the key this caller proved remains valid; the generated
    // key is discarded unheard.
    throw new HttpError(
      409,
      "key_already_rotated",
      "The recovery key was rotated elsewhere; recover with your newest key.",
    );
  }
  return { sessionUser: guestSessionUser(session.userId, newVersion), recoveryKey: newKey };
}
