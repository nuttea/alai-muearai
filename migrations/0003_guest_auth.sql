-- Guest accounts with typed identities.
--
-- Design (approved): guest and Google accounts are SEPARATE principal types;
-- there is NO linking/migration between them. Guests authenticate with a
-- high-entropy recovery key and never carry an email address — the users
-- table loses its email/name columns entirely, and Google account data moves
-- to google_identities. Nothing is ever copied into a fake/placeholder email.
--
-- Steps (order matters — google data is copied BEFORE the columns are dropped):
--   1. google_identities: preserves every existing Google user's email/name.
--   2. users: drop email/name (guests structurally cannot have an email).
--   3. users: add identity_type ('google' default covers all existing rows)
--      and account_version (guest key rotation bumps it, killing old sessions).
--   4. guest_credentials: one recovery-key hash per guest account.
--
-- identity_type has no CHECK constraint (SQLite cannot add one via ALTER
-- TABLE); the worker enforces the 'google' | 'guest' invariant in code and
-- tests. account_version defaults to 1; only guest rotation increments it.
--
-- Tags: d1, sqlite, backend, guest, identities
-- Model: glm-5.3-flash (ZCode)
-- Related: src/worker/db.ts, src/worker/auth/guest.ts, tests/worker/guest.test.ts

CREATE TABLE google_identities (
  -- users.id IS the Google sub for Google accounts; 1:1 row per Google user.
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT
);

-- Preserve existing Google account data before dropping the columns.
INSERT INTO google_identities (user_id, email, name)
  SELECT id, email, name FROM users;

ALTER TABLE users DROP COLUMN email;
ALTER TABLE users DROP COLUMN name;

ALTER TABLE users ADD COLUMN identity_type TEXT NOT NULL DEFAULT 'google';
ALTER TABLE users ADD COLUMN account_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE guest_credentials (
  -- users.id of a guest account ('guest-…' prefixed).
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- HMAC-SHA256(key, HKDF(SESSION_SECRET)) of the normalized recovery key.
  -- The key itself is 160 bits of CSPRNG output, never stored or logged.
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  rotated_at TEXT
);
