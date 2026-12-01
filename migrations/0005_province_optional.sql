-- Province becomes OPTIONAL: rebuild claims to drop NOT NULL on province.
--
-- Why a rebuild: SQLite cannot alter a column's nullability in place; the
-- only path is the create-copy-drop-rename dance. None of the other columns
-- change — the new table matches the live shape exactly (0001 columns +
-- loaner_car from 0004) except province.
--
-- Product decision (reviewed): province and shop feed NO current public
-- insight (src/worker/stats/aggregate.ts reads model/reason/dates/parts
-- only), so requiring them blocked claim entry for zero dashboard value.
-- NULL = "not provided / unknown" — the same never-fabricated discipline as
-- the date columns; the worker validates a non-null value against /api/meta.
--
-- Tags: d1, sqlite, backend, claims
-- Model: glm-5.3-flash (ZCode)
-- Related: migrations/0001_init.sql, migrations/0004_loaner_car.sql,
--          src/worker/claims/schema.ts, docs/adr/0001-approximate-completion-dates.md

CREATE TABLE claims_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  -- Tesla model: model3|modely|models|modelx|cybertruck|other
  model TEXT NOT NULL,
  -- Optional from 0005: NULL = unknown/not provided. Province id from
  -- /api/meta when provided.
  province TEXT,
  shop_id TEXT,
  shop_other TEXT,
  reason_id TEXT NOT NULL,
  reason_other TEXT,
  -- ISO dates (YYYY-MM-DD) or NULL when unknown. NULL is NEVER treated as zero.
  -- An OWNER-SUPPLIED approximate completion date is allowed (see
  -- docs/adr/0001-approximate-completion-dates.md); the system never invents one.
  incident_date TEXT,
  submitted_date TEXT NOT NULL,
  completed_date TEXT,
  -- Tri-state loaner answer from 0004: NULL/0/1.
  loaner_car INTEGER,
  -- JSON array of {partId, partOther, partDescription, partSku, orderedDate, arrivedDate}
  parts_json TEXT NOT NULL,
  -- Owner-private free text. Never leaves admin/owner endpoints.
  notes TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO claims_new
  (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
   incident_date, submitted_date, completed_date, loaner_car, parts_json, notes,
   hidden, created_at, updated_at)
SELECT
  id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
  incident_date, submitted_date, completed_date, loaner_car, parts_json, notes,
  hidden, created_at, updated_at
FROM claims;

DROP TABLE claims;
ALTER TABLE claims_new RENAME TO claims;

CREATE INDEX idx_claims_user ON claims(user_id, created_at DESC);
CREATE INDEX idx_claims_hidden ON claims(hidden);
