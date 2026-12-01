-- Google identity mapping with its own subject column.
--
-- Why: since 0003, users.id of a Google account WAS the Google `sub`. After
-- DELETE /api/auth/account a new Google sign-in recreated the user under
-- that same id, so every session cookie issued before the deletion (other
-- devices) became valid again. Guest accounts are protected by an
-- account-version check; Google accounts had no equivalent.
--
-- What: google_identities gains `google_sub` (the Google subject), TEXT NOT
-- NULL UNIQUE. Sign-in resolves THROUGH that column; a first-time subject
-- gets a fresh random internal users.id that is never the subject, so a
-- deleted internal id can never be re-created.
--
-- Backfill: every existing google_identities row is a Google account whose
-- users.id still equals its Google sub (no guest ever had an identity row),
-- so google_sub := user_id. Every live account KEEPS its internal id, so
-- claims keep their owner and every unexpired session cookie keeps working.
--
-- SQLite cannot ALTER TABLE ADD COLUMN with a UNIQUE constraint, so the
-- table is rebuilt: create new -> copy -> drop old -> rename. The table has
-- no dependent triggers/views/indexes to carry over (the only index is the
-- user_id PRIMARY KEY; UNIQUE creates sqlite_autoindex_g..._2).
--
-- Tags: d1, sqlite, backend, identities, google
-- Model: glm-5.4 (ZCode)
-- Related: migrations/0003_guest_auth.sql, src/worker/db.ts (resolveGoogleUser), src/worker/index.ts, tests/worker/googleIdentity.test.ts

CREATE TABLE google_identities_new (
  -- Internal users.id (opaque; fresh ids are 'google-' + 24 hex chars).
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Google `sub` claim: the stable external identifier, one per account.
  google_sub TEXT NOT NULL UNIQUE CHECK (google_sub <> ''),
  email TEXT NOT NULL,
  name TEXT
);

INSERT INTO google_identities_new (user_id, google_sub, email, name)
  SELECT user_id, user_id, email, name FROM google_identities;

DROP TABLE google_identities;
ALTER TABLE google_identities_new RENAME TO google_identities;
