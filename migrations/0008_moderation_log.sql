-- Append-only moderation log: one row per hide / unhide of a claim.
--
-- Why: an operator who removes a claim from the public statistics must leave
-- a trace another operator can read — who hid it, when, and why — so the
-- decision can be reviewed and reversed with context (issue #7 / T6).
--
-- What: moderation_log (claim_id, action 'hide'|'unhide', actor_id = the
-- moderator's internal users.id, actor_email, note 1-200 chars, created_at).
-- The email is stored beside the id so the entry stays readable after the
-- acting account is gone from users; it is OPERATOR data and is never part
-- of any public payload (admin-only read).
--
-- Append-only: no worker code updates or deletes a row except these two
-- documented removals, both in src/worker/db.ts —
--   1. Deleting a claim permanently (owner DELETE, or account erasure)
--      deletes its log rows. DECISION: the log describes a claim that no
--      longer exists; keeping a dangling claim id serves no moderation
--      purpose, and owner erasure must not leave the claim's trace behind.
--   2. Account erasure also deletes rows the account ACTED on (actor_id):
--      they carry the account's email, which the owner has a right to remove.
--
-- No ON DELETE CASCADE: claims/google_identities keep their own delete
-- paths and the worker removes the rows explicitly in the same batch.
--
-- Tags: d1, sqlite, backend, moderation, append-only
-- Model: glm-5.4 (ZCode)
-- Related: migrations/0001_init.sql (claims.hidden), src/worker/db.ts
--   (setClaimHidden, listModerationLog, deleteClaimRow, deleteUserAccount),
--   src/worker/app.ts, tests/worker/admin.test.ts, docs/api.md

CREATE TABLE moderation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL REFERENCES claims(id),
  action TEXT NOT NULL CHECK (action IN ('hide', 'unhide')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_email TEXT NOT NULL CHECK (actor_email <> ''),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL
);

CREATE INDEX moderation_log_claim_idx ON moderation_log(claim_id);
CREATE INDEX moderation_log_actor_idx ON moderation_log(actor_id);
