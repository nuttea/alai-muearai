-- Loaner car during repair: tri-state boolean on claims.
--
-- Semantics (matches ClaimInput.loanerCar / ClaimDTO.loanerCar):
--   NULL = unanswered / unknown (every pre-existing row lands here; the
--          client checkbox starts untouched and stays NULL until used),
--   0    = no loaner car provided,
--   1    = a loaner car was provided during the repair.
--
-- Nullable on purpose: NULL is NEVER read as "no" — the same "unknown is not
-- zero" rule the date columns follow. No CHECK constraint (SQLite cannot add
-- one via ALTER TABLE); the worker enforces the NULL|0|1 invariant in code
-- (src/worker/claims/schema.ts rejects anything that is not boolean-or-null
-- before a row is ever written).
--
-- Tags: d1, sqlite, backend, claims
-- Model: glm-5.3-flash (ZCode)
-- Related: src/worker/db.ts, src/shared/api.ts, src/worker/claims/schema.ts, tests/worker/claims.test.ts

ALTER TABLE claims ADD COLUMN loaner_car INTEGER;
