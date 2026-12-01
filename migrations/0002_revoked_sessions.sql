-- Session revocation denylist. Logout inserts the session jti here; the
-- router treats a revoked jti as unauthenticated even if the cookie itself
-- is still cryptographically valid.
-- Tags: d1, sqlite, backend, sessions
-- Model: glm-5.3-flash (ZCode)
-- Related: src/worker/auth/session.ts, src/worker/db.ts

CREATE TABLE revoked_sessions (
  jti TEXT PRIMARY KEY,
  revoked_at TEXT NOT NULL
);
