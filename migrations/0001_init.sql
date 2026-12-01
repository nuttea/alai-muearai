-- Alai Muearai initial schema.
-- Tags: d1, sqlite, backend
-- Model: glm-5.3-flash (ZCode)
-- Related: docs/api.md, src/worker/db.ts, GLOSSARY.md

CREATE TABLE users (
  -- Google subject (sub) claim. Stable across sign-ins; never an email.
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  -- Tesla model: model3|modely|models|modelx|cybertruck|other
  model TEXT NOT NULL,
  province TEXT NOT NULL,
  shop_id TEXT,
  shop_other TEXT,
  reason_id TEXT NOT NULL,
  reason_other TEXT,
  -- ISO dates (YYYY-MM-DD) or NULL when unknown. NULL is NEVER treated as zero.
  incident_date TEXT,
  submitted_date TEXT NOT NULL,
  completed_date TEXT,
  -- JSON array of {partId, partOther, orderedDate, arrivedDate}
  parts_json TEXT NOT NULL,
  -- Owner-private free text. Never leaves admin/owner endpoints.
  notes TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_claims_user ON claims(user_id, created_at DESC);
CREATE INDEX idx_claims_hidden ON claims(hidden);
