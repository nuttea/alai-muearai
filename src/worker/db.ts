/**
 * All D1 access lives here: SQL strings and row <-> domain mapping.
 *
 * Moderation (0008): every hide/unhide appends a moderation_log row
 * (setClaimHidden); the only removals are claim deletion and the erasure of
 * an acting account, both documented in migrations/0008_moderation_log.sql.
 *
 * Tags: d1, sql, db, retention, moderation
 * Model: glm-5.4 (ZCode)
 * Related: migrations/0001_init.sql, migrations/0002_revoked_sessions.sql,
 *   migrations/0007_google_identity_subject.sql, tests/worker/helpers.ts (D1 stub),
 *   src/worker/claims/service.ts, tests/worker/revocationRetention.test.ts, docs/api.md
 */

import type { PartInput } from "../shared/api";
import { randomHex } from "./base64";

export interface ClaimRow {
  id: string;
  userId: string;
  model: string;
  /** Optional since migration 0005: null = unknown/not provided. */
  province: string | null;
  shopId: string | null;
  shopOther: string | null;
  reasonId: string;
  reasonOther: string | null;
  incidentDate: string | null;
  submittedDate: string;
  completedDate: string | null;
  /** Tri-state loaner car answer: null = unanswered/unknown, else true/false. */
  loanerCar: boolean | null;
  /** Drivability during the repair (0006): null = unknown, else the enum. */
  carUsable: string | null;
  parts: PartInput[];
  notes: string | null;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ClaimSqlRow {
  id: string;
  user_id: string;
  model: string;
  province: string;
  shop_id: string | null;
  shop_other: string | null;
  reason_id: string;
  reason_other: string | null;
  incident_date: string | null;
  submitted_date: string;
  completed_date: string | null;
  loaner_car: number | null;
  car_usable: string | null;
  parts_json: string;
  notes: string | null;
  hidden: number;
  created_at: string;
  updated_at: string;
}

function mapClaimRow(row: ClaimSqlRow): ClaimRow {
  let parts: PartInput[] = [];
  try {
    const parsed = JSON.parse(row.parts_json) as unknown;
    if (Array.isArray(parsed)) parts = parsed as PartInput[];
  } catch {
    // Unparseable parts JSON: treat as empty rather than throwing. Rows are
    // only ever written through validateClaimInput, so this is defensive.
    parts = [];
  }
  return {
    id: row.id,
    userId: row.user_id,
    model: row.model,
    province: row.province,
    shopId: row.shop_id,
    shopOther: row.shop_other,
    reasonId: row.reason_id,
    reasonOther: row.reason_other,
    incidentDate: row.incident_date,
    submittedDate: row.submitted_date,
    completedDate: row.completed_date,
    // NULL/absent = unanswered (never read as "no"); only an exact 1 is true.
    loanerCar:
      row.loaner_car === null || row.loaner_car === undefined
        ? null
        : Number(row.loaner_car) === 1,
    // NULL/absent = unknown, never "drivable"; only exact enum strings pass
    // validation, so a passthrough here is safe for rows written by the worker.
    carUsable: row.car_usable ?? null,
    parts,
    notes: row.notes,
    hidden: row.hidden === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function newClaimId(): string {
  return randomHex(12);
}

export function newGuestUserId(): string {
  return `guest-${randomHex(12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * The version stamp for the NEXT write of a row that is currently at
 * `previous`. Strictly greater than `previous`, always: two writes inside
 * one millisecond would otherwise share a stamp, and the second would then
 * look "unchanged since I read it" to a compare-and-swap.
 */
export function nextUpdatedAt(previous: string): string {
  const now = nowIso();
  if (now > previous) return now;
  const bumped = Date.parse(previous) + 1;
  return Number.isNaN(bumped) ? now : new Date(bumped).toISOString();
}

// ---------------------------------------------------------------------------
// Typed identities: google accounts carry their email/name in
// google_identities (users has no email column at all); guests have none.
// ---------------------------------------------------------------------------

/** A fresh internal id for a new Google account. Opaque and random — never the Google subject. */
export function newGoogleUserId(): string {
  return `google-${randomHex(12)}`;
}

/**
 * Resolve a verified Google identity to its internal users.id, creating the
 * account (users row + identity mapping) when the subject is unknown.
 *
 * Sign-in resolves THROUGH google_identities.google_sub, never through
 * users.id: a first sign-in gets a fresh random internal id, so an id that
 * was deleted (DELETE /api/auth/account) can never be re-created and no
 * cookie issued before the deletion works again.
 *
 * One batch = one D1 transaction, and it is safe under concurrency without
 * a prior read: the users row is inserted only while no mapping for the
 * subject exists, the mapping insert is INSERT-or-update keyed on
 * google_sub, and a final sweep removes the candidate user row when another
 * simultaneous first sign-in won the mapping. The caller MUST mint the
 * session for the id THIS function returns (the mapping's actual owner),
 * never for an id it generated itself.
 *
 * Returns the internal users.id that owns the subject.
 */
export async function resolveGoogleUser(
  db: D1Database,
  identity: { sub: string; email: string; name: string | null },
  at: string,
): Promise<string> {
  const candidateId = newGoogleUserId();
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
         SELECT ?1, 'google', 1, ?2, ?2
         WHERE NOT EXISTS (SELECT 1 FROM google_identities WHERE google_sub = ?3)`,
      )
      .bind(candidateId, at, identity.sub),
    db
      .prepare(
        `INSERT INTO google_identities (user_id, google_sub, email, name)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(google_sub) DO UPDATE SET
           email = excluded.email,
           name = COALESCE(excluded.name, google_identities.name)`,
      )
      .bind(candidateId, identity.sub, identity.email, identity.name),
    db
      .prepare(
        `UPDATE users SET last_seen_at = ?2
         WHERE id = (SELECT user_id FROM google_identities WHERE google_sub = ?1)`,
      )
      .bind(identity.sub, at),
    db
      .prepare(
        `DELETE FROM users WHERE id = ?1
           AND NOT EXISTS (SELECT 1 FROM google_identities WHERE user_id = ?1)`,
      )
      .bind(candidateId),
  ]);
  const row = await db
    .prepare(`SELECT user_id FROM google_identities WHERE google_sub = ?1`)
    .bind(identity.sub)
    .first<string>("user_id");
  if (row === null || row === "") {
    // Unreachable: the batch above upserts the mapping in the same transaction.
    throw new Error("Google identity mapping missing after upsert.");
  }
  return row;
}

// ---------------------------------------------------------------------------
// Guest accounts: users row (identity_type='guest') + guest_credentials row
// holding ONLY the HMAC hash of the recovery key. The key itself is never
// stored, logged, or sent anywhere but the create/rotate response body.
// ---------------------------------------------------------------------------

/** Create a guest account atomically (users + guest_credentials). */
export async function insertGuestUser(
  db: D1Database,
  guest: { userId: string; keyHash: string; at: string },
): Promise<void> {
  const insertUser = db
    .prepare(
      `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
       VALUES (?1, 'guest', 1, ?2, ?2)`,
    )
    .bind(guest.userId, guest.at);
  const insertCredential = db
    .prepare(`INSERT INTO guest_credentials (user_id, key_hash, created_at) VALUES (?1, ?2, ?3)`)
    .bind(guest.userId, guest.keyHash, guest.at);
  await db.batch([insertUser, insertCredential]);
}

export interface GuestAccountState {
  identityType: string;
  accountVersion: number;
}

/** identity_type + account_version for one user, or null when absent. */
export async function getUserAccountState(
  db: D1Database,
  userId: string,
): Promise<GuestAccountState | null> {
  const row = await db
    .prepare(`SELECT identity_type, account_version FROM users WHERE id = ?1`)
    .bind(userId)
    .first<{ identity_type: string; account_version: number }>();
  if (row === null) return null;
  return { identityType: row.identity_type, accountVersion: Number(row.account_version) };
}

/** Resolve a recovery-key hash to its account (single indexed lookup). */
export async function findGuestAccountByKeyHash(
  db: D1Database,
  keyHash: string,
): Promise<(GuestAccountState & { userId: string }) | null> {
  const row = await db
    .prepare(
      `SELECT gc.user_id AS user_id, u.identity_type AS identity_type,
              u.account_version AS account_version
       FROM guest_credentials gc JOIN users u ON u.id = gc.user_id
       WHERE gc.key_hash = ?1`,
    )
    .bind(keyHash)
    .first<{ user_id: string; identity_type: string; account_version: number }>();
  if (row === null) return null;
  return {
    userId: row.user_id,
    identityType: row.identity_type,
    accountVersion: Number(row.account_version),
  };
}

/**
 * Atomically rotate a guest credential. The key swap is the single ARBITER:
 * its WHERE clause carries BOTH preconditions (current key hash AND the
 * expected account version via scalar subquery), so the key can never change
 * unless the whole precondition set holds in one statement. The version bump
 * runs second in the same batch (one D1 transaction), gated on the swap
 * having visibly applied, so a lost race commits as a pure no-op.
 *
 * Why not two independent CAS updates (the previous implementation): a stale
 * session whose account version no longer matches could still pass the
 * key-hash condition (it proves the CURRENT key — proof and CAS are not one
 * step) while failing the version condition. The batch then COMMITTED the key
 * swap (a transaction commits zero-change statements silently) and the caller
 * reported 409 — the stored hash became a key nobody ever received, locking
 * the account out permanently. With the arbiter, null STRICTLY means nothing
 * was mutated: the caller's known key remains valid after a 409.
 *
 * Returns the new account version (expectedVersion + 1), or null when a
 * precondition failed and the database was left untouched.
 */
export async function rotateGuestCredential(
  db: D1Database,
  userId: string,
  expectedVersion: number,
  oldKeyHash: string,
  newKeyHash: string,
  at: string,
): Promise<number | null> {
  const swapKey = db
    .prepare(
      `UPDATE guest_credentials SET key_hash = ?3, rotated_at = ?4
       WHERE user_id = ?1 AND key_hash = ?2
         AND ?5 = (SELECT account_version FROM users WHERE id = ?1)`,
    )
    .bind(userId, oldKeyHash, newKeyHash, at, expectedVersion);
  const bumpVersion = db
    .prepare(
      `UPDATE users SET account_version = account_version + 1
       WHERE id = ?1 AND account_version = ?2
         AND ?3 = (SELECT key_hash FROM guest_credentials WHERE user_id = ?1)`,
    )
    .bind(userId, expectedVersion, newKeyHash);
  const results = await db.batch([swapKey, bumpVersion]);
  const keySwapped = Number(results[0]?.meta?.changes ?? 0) === 1;
  if (!keySwapped) return null; // Arbiter failed: batch applied nothing.
  const versionBumped = Number(results[1]?.meta?.changes ?? 0) === 1;
  if (!versionBumped) {
    // Unreachable on D1 (batch is one transaction) and in the sequential test
    // stub; heal anyway so the version invariant survives a non-transactional
    // executor. CAS on the expected version: no-op if the bump already applied.
    await db
      .prepare(
        `UPDATE users SET account_version = account_version + 1
         WHERE id = ?1 AND account_version = ?2`,
      )
      .bind(userId, expectedVersion)
      .run();
  }
  return expectedVersion + 1;
}

export async function touchLastSeen(db: D1Database, userId: string, at: string): Promise<void> {
  await db.prepare(`UPDATE users SET last_seen_at = ?2 WHERE id = ?1`).bind(userId, at).run();
}

export async function getClaim(db: D1Database, id: string): Promise<ClaimRow | null> {
  const row = await db.prepare(`SELECT * FROM claims WHERE id = ?1`).bind(id).first<ClaimSqlRow>();
  return row === null ? null : mapClaimRow(row);
}

export async function listClaimsByUser(db: D1Database, userId: string): Promise<ClaimRow[]> {
  const res = await db
    .prepare(`SELECT * FROM claims WHERE user_id = ?1 ORDER BY created_at DESC, id DESC`)
    .bind(userId)
    .all<ClaimSqlRow>();
  return res.results.map(mapClaimRow);
}

/**
 * Every non-hidden claim, unscoped. Served ONLY to GET /api/stats when
 * STATS_ENABLED=true: computeStats expects hidden claims pre-filtered by its
 * caller, and this is that pre-filter. Never surface rows to owners or
 * admins through this path (owner rows go through listClaimsByUser; admin
 * through listClaimsAdmin).
 */
export async function listVisibleClaims(db: D1Database): Promise<ClaimRow[]> {
  const res = await db.prepare(`SELECT * FROM claims WHERE hidden = 0`).all<ClaimSqlRow>();
  return res.results.map(mapClaimRow);
}

export async function listClaimsAdmin(
  db: D1Database,
  status: "all" | "visible" | "hidden",
): Promise<ClaimRow[]> {
  const res =
    status === "all"
      ? await db.prepare(`SELECT * FROM claims ORDER BY created_at DESC`).all<ClaimSqlRow>()
      : await db
          .prepare(`SELECT * FROM claims WHERE hidden = ?1 ORDER BY created_at DESC`)
          .bind(status === "hidden" ? 1 : 0)
          .all<ClaimSqlRow>();
  return res.results.map(mapClaimRow);
}

export async function insertClaim(db: D1Database, row: ClaimRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO claims
        (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
         incident_date, submitted_date, completed_date, loaner_car, car_usable, parts_json, notes, hidden,
         created_at, updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
    )
    .bind(
      row.id,
      row.userId,
      row.model,
      row.province,
      row.shopId,
      row.shopOther,
      row.reasonId,
      row.reasonOther,
      row.incidentDate,
      row.submittedDate,
      row.completedDate,
      row.loanerCar === null ? null : row.loanerCar ? 1 : 0,
      row.carUsable ?? null,
      JSON.stringify(row.parts),
      row.notes,
      row.hidden ? 1 : 0,
      row.createdAt,
      row.updatedAt,
    )
    .run();
}

/** Unconditional write (creation paths, admin). */
export async function updateClaimRow(db: D1Database, row: ClaimRow): Promise<void> {
  await updateClaimRowWhere(db, row, null);
}

const UPDATE_CLAIM_SQL = `UPDATE claims SET
         model = ?2, province = ?3, shop_id = ?4, shop_other = ?5, reason_id = ?6,
         reason_other = ?7, incident_date = ?8, submitted_date = ?9, completed_date = ?10,
         loaner_car = ?11, car_usable = ?12, parts_json = ?13, notes = ?14, updated_at = ?15
       WHERE id = ?1`;

/**
 * Atomic compare-and-swap for owner edits. The row is written ONLY if its
 * `updated_at` still equals the version the caller read; the check and the
 * write are one statement, so two overlapping requests can never both pass
 * (a SELECT-then-UPDATE can: both read the same version, both write, and the
 * later one silently erases the earlier one). Returns false when the row
 * changed in between — the caller answers 409 and nothing was written.
 */
export async function updateClaimRowIfUnchanged(
  db: D1Database,
  row: ClaimRow,
  expectedUpdatedAt: string,
): Promise<boolean> {
  const result = await updateClaimRowWhere(db, row, expectedUpdatedAt);
  return (result.meta.changes ?? 0) > 0;
}

async function updateClaimRowWhere(
  db: D1Database,
  row: ClaimRow,
  expectedUpdatedAt: string | null,
): Promise<D1Result> {
  const sql =
    expectedUpdatedAt === null
      ? UPDATE_CLAIM_SQL
      : `${UPDATE_CLAIM_SQL} AND updated_at = ?16`;
  return db
    .prepare(sql)
    .bind(
      row.id,
      row.model,
      row.province,
      row.shopId,
      row.shopOther,
      row.reasonId,
      row.reasonOther,
      row.incidentDate,
      row.submittedDate,
      row.completedDate,
      row.loanerCar === null ? null : row.loanerCar ? 1 : 0,
      row.carUsable ?? null,
      JSON.stringify(row.parts),
      row.notes,
      row.updatedAt,
      ...(expectedUpdatedAt === null ? [] : [expectedUpdatedAt]),
    )
    .run();
}

/** One moderation_log row (migrations/0008). */
export interface ModerationLogRow {
  id: number;
  claimId: string;
  action: "hide" | "unhide";
  actorId: string;
  actorEmail: string;
  note: string;
  createdAt: string;
}

/**
 * Hide or restore a claim AND append the action to the append-only
 * moderation_log, in one batch (one D1 transaction): a state change is never
 * committed without its log row, and a log row never describes a change that
 * did not happen.
 *
 * Returns false when the claim does not exist (nothing written, not even a
 * log row). A request asking for the state the claim is already in is a
 * no-op that returns true and logs NOTHING — the log records transitions.
 */
export async function setClaimHidden(
  db: D1Database,
  id: string,
  hidden: boolean,
  entry: { actorId: string; actorEmail: string; note: string },
  at: string,
): Promise<boolean> {
  const update = db
    .prepare(`UPDATE claims SET hidden = ?2, updated_at = ?3 WHERE id = ?1 AND hidden = ?4`)
    .bind(id, hidden ? 1 : 0, at, hidden ? 0 : 1);
  const log = db
    .prepare(
      `INSERT INTO moderation_log (claim_id, action, actor_id, actor_email, note, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT changes()) > 0`,
    )
    .bind(id, hidden ? "hide" : "unhide", entry.actorId, entry.actorEmail, entry.note, at);
  const results = await db.batch([update, log]);
  if (Number(results[0]?.meta?.changes ?? 0) > 0) return true;
  // No transition: the claim is already in the requested state, or it does
  // not exist. Only the latter is an error.
  const row = await db
    .prepare(`SELECT 1 AS present FROM claims WHERE id = ?1`)
    .bind(id)
    .first("present");
  return row !== null;
}

/** The moderation history of one claim, oldest first. Admin-only caller. */
export async function listModerationLog(db: D1Database, claimId: string): Promise<ModerationLogRow[]> {
  const res = await db
    .prepare(
      `SELECT id, claim_id, action, actor_id, actor_email, note, created_at
       FROM moderation_log WHERE claim_id = ?1 ORDER BY created_at ASC, id ASC`,
    )
    .bind(claimId)
    .all<{
      id: number;
      claim_id: string;
      action: string;
      actor_id: string;
      actor_email: string;
      note: string;
      created_at: string;
    }>();
  return res.results.map((row) => ({
    id: Number(row.id),
    claimId: row.claim_id,
    action: row.action === "hide" ? "hide" : "unhide",
    actorId: row.actor_id,
    actorEmail: row.actor_email,
    note: row.note,
    createdAt: row.created_at,
  }));
}

/**
 * Permanently delete a claim together with its moderation history (one
 * batch = one transaction). Documented decision, migrations/0008: the log
 * describes a claim that no longer exists, so it goes with it.
 */
export async function deleteClaimRow(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM moderation_log WHERE claim_id = ?1`).bind(id),
    db.prepare(`DELETE FROM claims WHERE id = ?1`).bind(id),
  ]);
}

/**
 * How long a revoked session id is remembered — the sign-out retention
 * window, and the only maximum the privacy page may promise for it. A
 * session token lives at most SESSION_TTL_DAYS (clamped to 30), so an id
 * revoked longer ago than that can no longer match any valid token and is
 * deleted. Rows carry no owner: they are opaque token ids, never a link
 * between an account and its sessions.
 *
 * The maximum is guaranteed by the DAILY cron (WorkerApp.scheduled ->
 * pruneRevokedSessions), not by traffic: revokeSession prunes as well, but
 * only when somebody logs out.
 */
export const REVOKED_SESSION_RETENTION_MS = 31 * 24 * 60 * 60 * 1000;

/** Delete every revocation row older than the retention window. */
export async function pruneRevokedSessions(db: D1Database, at: string): Promise<number> {
  const cutoff = new Date(Date.parse(at) - REVOKED_SESSION_RETENTION_MS).toISOString();
  const res = await db
    .prepare(`DELETE FROM revoked_sessions WHERE revoked_at < ?1`)
    .bind(cutoff)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Put a session id on the denylist and prune what has expired. Idempotent
 * (INSERT OR IGNORE): an id that is already listed keeps its ORIGINAL
 * revoked_at, so a repeated logout never extends the window.
 */
export async function revokeSession(db: D1Database, jti: string, at: string): Promise<void> {
  const cutoff = new Date(Date.parse(at) - REVOKED_SESSION_RETENTION_MS).toISOString();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO revoked_sessions (jti, revoked_at) VALUES (?1, ?2)`).bind(jti, at),
    db.prepare(`DELETE FROM revoked_sessions WHERE revoked_at < ?1`).bind(cutoff),
  ]);
}

/**
 * Delete an account together with everything it owns (the owner's right to
 * erase). One D1 batch = one transaction: claims, the Google identity row,
 * the guest credential (recovery-key hash) and the users row itself. The
 * caller must never touch another user's rows.
 *
 * No revocation row is written for a deletion, on purpose: every
 * authenticated request re-checks that the account exists, so the missing
 * user row alone ends EVERY session of the account at once — the caller's
 * included. A row for just the requesting session would be hygiene without
 * an effect (revoked_sessions has no owner column, so the account's other
 * sessions could not be listed anyway).
 *
 * Moderation log (0008): rows for the claims being deleted go with them, and
 * so do rows the account ACTED on as a moderator — they carry its email.
 */
export async function deleteUserAccount(db: D1Database, userId: string): Promise<void> {
  await db.batch([
    db.prepare(
      `DELETE FROM moderation_log WHERE claim_id IN (SELECT id FROM claims WHERE user_id = ?1)`,
    ).bind(userId),
    db.prepare(`DELETE FROM moderation_log WHERE actor_id = ?1`).bind(userId),
    db.prepare(`DELETE FROM claims WHERE user_id = ?1`).bind(userId),
    db.prepare(`DELETE FROM google_identities WHERE user_id = ?1`).bind(userId),
    db.prepare(`DELETE FROM guest_credentials WHERE user_id = ?1`).bind(userId),
    db.prepare(`DELETE FROM users WHERE id = ?1`).bind(userId),
  ]);
}

export async function isSessionRevoked(db: D1Database, jti: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS revoked FROM revoked_sessions WHERE jti = ?1`)
    .bind(jti)
    .first<number>("revoked");
  return row !== null;
}
