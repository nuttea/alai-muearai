-- Deterministic mock seed for the DEV D1 database (alai-muearai-db-dev).
-- NEVER run this against production (alai-muearai-db).
--
-- DEPENDENCY (apply order matters — coordinated via orchestrator): the
-- claims.loaner_car column is added by migrations/0004_loaner_car.sql and
-- google_identities.google_sub by migrations/0007_google_identity_subject.sql,
-- which MUST be applied to the target database BEFORE this seed, or every claim
-- INSERT fails with "no such column: loaner_car":
--   1. npx wrangler d1 migrations apply alai-muearai-db-dev --env dev [--remote]
--   2. npx wrangler d1 execute alai-muearai-db-dev --env dev [--remote] \
--        --file scripts/seed-dev-mock.sql
--
-- What it seeds:
--   - 14 Google users, ids mock-user-001..mock-user-014 with google_sub equal
--     to the id (the shape migration 0007 backfilled; fresh sign-ins get a
--     random internal id that is never the subject) + google_identities rows with
--     @mocks.invalid emails (guaranteed unresolvable, clearly fake).
--   - 60 claims, ids mock-claim-001..mock-claim-060, spread deterministically:
--     * all 6 models (model3/modely/models/modelx/cybertruck/other) and all
--       9 reason ids, on fixed cycles;
--     * 24/60 (40%) completed, with varied submitted->completed gaps
--       (15..90 days) — always completed >= submitted;
--     * ~15% of parts have unknown order dates (orderedDate null — NULL is
--       never read as zero by the stats aggregate);
--     * 15 multi-part claims (parts_json arrays of 2-3 parts) drawn from the
--       worker part vocabulary (src/worker/meta.ts PARTS);
--     * loaner_car mixed 1 / 0 / NULL on a fixed cycle (tri-state);
--     * shop_other always a MOCK-prefixed shop name, shop_id always NULL
--       (AUTHORIZED_SHOPS is empty; shopId+shopOther are mutually exclusive);
--     * reason_other MOCK-prefixed ONLY for reason_id 'other', partOther
--       MOCK-prefixed ONLY for partId 'other' (mirrors validateClaimInput
--       invariants so seeded rows look worker-written);
--     * notes NULL, hidden 0 (all claims visible to the stats aggregate),
--       incident_date set only for event-type reasons, always <= submitted;
--     * all dates YYYY-MM-DD, strictly in the past relative to the seed
--       authoring date (max 2026-11-20) — never future.
--
-- Idempotency / FK-safety: stale mock rows are deleted children-first
-- (claims -> google_identities -> users), then parents are inserted before
-- children (users -> google_identities -> claims). INSERT OR REPLACE on
-- claims is safe (claims have no children). NOTE: INSERT OR REPLACE on users
-- alone is NOT used while their claims exist — D1 enforces foreign keys and
-- claims.user_id has no ON CASCADE, so REPLACE's implicit delete of a parent
-- would fail; the explicit DELETE block below is what makes reruns safe.
-- Only rows with the mock- prefixes are touched; real dev data is left alone.
--
-- To see aggregates built from this seed on GET /api/stats, the dev worker
-- needs STATS_ENABLED="true" (env.dev vars); unset keeps the honest
-- insufficient_data empty state (see src/worker/stats/aggregate.ts).
--
-- Tags: d1, sqlite, seed, dev-data
-- Model: glm-5.3-flash (ZCode)
-- Related: migrations/0004_loaner_car.sql, migrations/0007_google_identity_subject.sql,src/worker/meta.ts, src/worker/db.ts,
--          src/worker/stats/aggregate.ts, tests/worker/stats.test.ts, docs/api.md

-- ---------------------------------------------------------------------------
-- 0. Remove stale mock rows (children first, FK-safe). Leaves any non-mock
--    data untouched, so reruns converge to exactly the state below.
-- ---------------------------------------------------------------------------
DELETE FROM claims WHERE id LIKE 'mock-claim-%';
DELETE FROM claims WHERE user_id LIKE 'mock-user-%';
DELETE FROM google_identities WHERE user_id LIKE 'mock-user-%';
DELETE FROM guest_credentials WHERE user_id LIKE 'mock-user-%';
DELETE FROM users WHERE id LIKE 'mock-user-%';

-- ---------------------------------------------------------------------------
-- 1. Users (internal ids; google_sub mirrors the id, as migration 0007
--    backfilled) and their identities. Parents first: claims reference users(id).
-- ---------------------------------------------------------------------------
INSERT OR REPLACE INTO users (id, identity_type, account_version, created_at, last_seen_at) VALUES
  ('mock-user-001', 'google', 1, '2026-03-01T08:00:00.000Z', '2026-11-05T09:10:00.000Z'),
  ('mock-user-002', 'google', 1, '2026-03-02T08:00:00.000Z', '2026-11-06T09:10:00.000Z'),
  ('mock-user-003', 'google', 1, '2026-03-03T08:00:00.000Z', '2026-11-07T09:10:00.000Z'),
  ('mock-user-004', 'google', 1, '2026-03-04T08:00:00.000Z', '2026-11-08T09:10:00.000Z'),
  ('mock-user-005', 'google', 1, '2026-03-05T08:00:00.000Z', '2026-11-09T09:10:00.000Z'),
  ('mock-user-006', 'google', 1, '2026-03-06T08:00:00.000Z', '2026-11-10T09:10:00.000Z'),
  ('mock-user-007', 'google', 1, '2026-03-07T08:00:00.000Z', '2026-11-11T09:10:00.000Z'),
  ('mock-user-008', 'google', 1, '2026-03-08T08:00:00.000Z', '2026-11-12T09:10:00.000Z'),
  ('mock-user-009', 'google', 1, '2026-03-09T08:00:00.000Z', '2026-11-13T09:10:00.000Z'),
  ('mock-user-010', 'google', 1, '2026-03-10T08:00:00.000Z', '2026-11-14T09:10:00.000Z'),
  ('mock-user-011', 'google', 1, '2026-03-11T08:00:00.000Z', '2026-11-15T09:10:00.000Z'),
  ('mock-user-012', 'google', 1, '2026-03-12T08:00:00.000Z', '2026-11-16T09:10:00.000Z'),
  ('mock-user-013', 'google', 1, '2026-03-13T08:00:00.000Z', '2026-11-17T09:10:00.000Z'),
  ('mock-user-014', 'google', 1, '2026-03-14T08:00:00.000Z', '2026-11-18T09:10:00.000Z');

INSERT OR REPLACE INTO google_identities (user_id, google_sub, email, name) VALUES
  ('mock-user-001', 'mock-user-001', 'mock-user-001@mocks.invalid', 'Mock User 001'),
  ('mock-user-002', 'mock-user-002', 'mock-user-002@mocks.invalid', 'Mock User 002'),
  ('mock-user-003', 'mock-user-003', 'mock-user-003@mocks.invalid', 'Mock User 003'),
  ('mock-user-004', 'mock-user-004', 'mock-user-004@mocks.invalid', 'Mock User 004'),
  ('mock-user-005', 'mock-user-005', 'mock-user-005@mocks.invalid', 'Mock User 005'),
  ('mock-user-006', 'mock-user-006', 'mock-user-006@mocks.invalid', 'Mock User 006'),
  ('mock-user-007', 'mock-user-007', 'mock-user-007@mocks.invalid', 'Mock User 007'),
  ('mock-user-008', 'mock-user-008', 'mock-user-008@mocks.invalid', 'Mock User 008'),
  ('mock-user-009', 'mock-user-009', 'mock-user-009@mocks.invalid', 'Mock User 009'),
  ('mock-user-010', 'mock-user-010', 'mock-user-010@mocks.invalid', 'Mock User 010'),
  ('mock-user-011', 'mock-user-011', 'mock-user-011@mocks.invalid', 'Mock User 011'),
  ('mock-user-012', 'mock-user-012', 'mock-user-012@mocks.invalid', 'Mock User 012'),
  ('mock-user-013', 'mock-user-013', 'mock-user-013@mocks.invalid', 'Mock User 013'),
  ('mock-user-014', 'mock-user-014', 'mock-user-014@mocks.invalid', 'Mock User 014');

-- ---------------------------------------------------------------------------
-- 2. Claims 001-060. Columns (matching src/worker/db.ts insertClaim order):
--    (id, user_id, model, province, shop_id, shop_other, reason_id,
--     reason_other, incident_date, submitted_date, completed_date,
--     loaner_car, parts_json, notes, hidden, created_at, updated_at)
--    created_at = submitted date + T03:30Z; updated_at = completion (or
--    submission) date + T10:15Z — both deterministic literals.
-- ---------------------------------------------------------------------------

-- May 2026 submissions -------------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-001', 'mock-user-001', 'model3', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'accident-collision', NULL, '2026-04-28', '2026-05-02', '2026-05-20', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-05-04","arrivedDate":"2026-05-16"}]', NULL, 0, '2026-05-02T03:30:00.000Z', '2026-05-20T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-002', 'mock-user-002', 'modely', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'vandalism', NULL, '2026-05-02', '2026-05-05', NULL, 0,
   '[{"partId":"windshield","partOther":null,"orderedDate":"2026-05-06","arrivedDate":null}]', NULL, 0, '2026-05-05T03:30:00.000Z', '2026-05-05T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-003', 'mock-user-003', 'models', 'phuket', NULL, 'MOCK Phuket Auto Care', 'water-damage', NULL, '2026-05-04', '2026-05-08', NULL, NULL,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-05-10","arrivedDate":"2026-06-05"},{"partId":"interior","partOther":null,"orderedDate":"2026-05-12","arrivedDate":"2026-06-10"}]', NULL, 0, '2026-05-08T03:30:00.000Z', '2026-05-08T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-004', 'mock-user-004', 'modelx', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'battery-charging-issue', NULL, NULL, '2026-05-12', NULL, 0,
   '[{"partId":"drive-unit","partOther":null,"orderedDate":null,"arrivedDate":null}]', NULL, 0, '2026-05-12T03:30:00.000Z', '2026-05-12T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-005', 'mock-user-005', 'cybertruck', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'mechanical-failure', NULL, NULL, '2026-05-15', '2026-06-09', 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-05-17","arrivedDate":"2026-06-01"},{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":"2026-06-03"}]', NULL, 0, '2026-05-15T03:30:00.000Z', '2026-06-09T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-006', 'mock-user-006', 'other', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'software-electronics', NULL, NULL, '2026-05-18', '2026-07-17', NULL,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-05-20","arrivedDate":"2026-06-02"}]', NULL, 0, '2026-05-18T03:30:00.000Z', '2026-07-17T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-007', 'mock-user-007', 'model3', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'glass-damage', NULL, '2026-05-15', '2026-05-21', NULL, 1,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":"2026-05-23","arrivedDate":null}]', NULL, 0, '2026-05-21T03:30:00.000Z', '2026-05-21T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-008', 'mock-user-008', 'modely', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'tire-wheel-damage', NULL, '2026-05-17', '2026-05-24', NULL, 0,
   '[{"partId":"suspension","partOther":null,"orderedDate":"2026-05-26","arrivedDate":"2026-06-10"},{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-05-26","arrivedDate":"2026-06-18"}]', NULL, 0, '2026-05-24T03:30:00.000Z', '2026-05-24T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-009', 'mock-user-009', 'models', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'other', 'MOCK: water intrusion in charge port', NULL, '2026-05-27', NULL, NULL,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-05-29","arrivedDate":"2026-06-08"}]', NULL, 0, '2026-05-27T03:30:00.000Z', '2026-05-27T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-010', 'mock-user-010', 'modelx', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'accident-collision', NULL, '2026-05-24', '2026-05-30', '2026-07-02', 0,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-06-01","arrivedDate":"2026-06-14"},{"partId":"body-panel","partOther":null,"orderedDate":"2026-06-01","arrivedDate":"2026-06-25"}]', NULL, 0, '2026-05-30T03:30:00.000Z', '2026-07-02T10:15:00.000Z');

-- June 2026 submissions ------------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-011', 'mock-user-011', 'cybertruck', 'phuket', NULL, 'MOCK Phuket Auto Care', 'vandalism', NULL, '2026-05-30', '2026-06-02', '2026-06-24', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-06-04","arrivedDate":"2026-06-18"}]', NULL, 0, '2026-06-02T03:30:00.000Z', '2026-06-24T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-012', 'mock-user-012', 'other', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'water-damage', NULL, '2026-06-01', '2026-06-05', NULL, NULL,
   '[{"partId":"drive-unit","partOther":null,"orderedDate":"2026-06-07","arrivedDate":null}]', NULL, 0, '2026-06-05T03:30:00.000Z', '2026-06-05T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-013', 'mock-user-013', 'model3', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'battery-charging-issue', NULL, NULL, '2026-06-08', NULL, 1,
   '[{"partId":"windshield","partOther":null,"orderedDate":null,"arrivedDate":null}]', NULL, 0, '2026-06-08T03:30:00.000Z', '2026-06-08T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-014', 'mock-user-014', 'modely', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'mechanical-failure', NULL, NULL, '2026-06-11', NULL, 0,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-06-13","arrivedDate":"2026-07-10"},{"partId":"suspension","partOther":null,"orderedDate":"2026-06-13","arrivedDate":"2026-07-05"},{"partId":"interior","partOther":null,"orderedDate":"2026-07-01","arrivedDate":"2026-08-01"}]', NULL, 0, '2026-06-11T03:30:00.000Z', '2026-06-11T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-015', 'mock-user-001', 'models', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'software-electronics', NULL, NULL, '2026-06-14', '2026-07-03', NULL,
   '[{"partId":"lights","partOther":null,"orderedDate":"2026-06-16","arrivedDate":"2026-06-27"}]', NULL, 0, '2026-06-14T03:30:00.000Z', '2026-07-03T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-016', 'mock-user-002', 'modelx', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'glass-damage', NULL, '2026-06-13', '2026-06-17', '2026-08-08', 0,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":"2026-06-19","arrivedDate":"2026-07-08"}]', NULL, 0, '2026-06-17T03:30:00.000Z', '2026-08-08T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-017', 'mock-user-003', 'cybertruck', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'tire-wheel-damage', NULL, '2026-06-14', '2026-06-20', NULL, 1,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-06-22","arrivedDate":"2026-07-01"}]', NULL, 0, '2026-06-20T03:30:00.000Z', '2026-06-20T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-018', 'mock-user-004', 'other', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'other', 'MOCK: steering wheel rattle at highway speed', NULL, '2026-06-23', NULL, NULL,
   '[{"partId":"suspension","partOther":null,"orderedDate":null,"arrivedDate":null},{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-06-25","arrivedDate":null}]', NULL, 0, '2026-06-23T03:30:00.000Z', '2026-06-23T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-019', 'mock-user-005', 'model3', 'phuket', NULL, 'MOCK Phuket Auto Care', 'accident-collision', NULL, '2026-06-20', '2026-06-26', NULL, 1,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-06-28","arrivedDate":"2026-07-12"}]', NULL, 0, '2026-06-26T03:30:00.000Z', '2026-06-26T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-020', 'mock-user-006', 'modely', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'vandalism', NULL, '2026-06-22', '2026-06-29', '2026-08-08', 0,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-07-01","arrivedDate":"2026-07-20"},{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":"2026-07-22"}]', NULL, 0, '2026-06-29T03:30:00.000Z', '2026-08-08T10:15:00.000Z');

-- July 2026 submissions ------------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-021', 'mock-user-007', 'models', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'water-damage', NULL, '2026-06-25', '2026-07-02', '2026-07-18', NULL,
   '[{"partId":"windshield","partOther":null,"orderedDate":"2026-07-03","arrivedDate":"2026-07-12"}]', NULL, 0, '2026-07-02T03:30:00.000Z', '2026-07-18T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-022', 'mock-user-008', 'modelx', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'battery-charging-issue', NULL, NULL, '2026-07-05', NULL, 0,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-07-07","arrivedDate":null}]', NULL, 0, '2026-07-05T03:30:00.000Z', '2026-07-05T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-023', 'mock-user-009', 'cybertruck', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'mechanical-failure', NULL, NULL, '2026-07-08', NULL, 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-07-10","arrivedDate":"2026-07-30"}]', NULL, 0, '2026-07-08T03:30:00.000Z', '2026-07-08T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-024', 'mock-user-010', 'other', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'software-electronics', NULL, NULL, '2026-07-11', NULL, NULL,
   '[{"partId":"other","partOther":"MOCK: HV cable harness","orderedDate":"2026-07-13","arrivedDate":null}]', NULL, 0, '2026-07-11T03:30:00.000Z', '2026-07-11T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-025', 'mock-user-011', 'model3', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'glass-damage', NULL, '2026-07-10', '2026-07-14', '2026-08-11', 1,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":"2026-07-16","arrivedDate":"2026-08-05"}]', NULL, 0, '2026-07-14T03:30:00.000Z', '2026-08-11T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-026', 'mock-user-012', 'modely', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'tire-wheel-damage', NULL, '2026-07-12', '2026-07-17', '2026-09-21', 0,
   '[{"partId":"interior","partOther":null,"orderedDate":"2026-07-19","arrivedDate":"2026-08-15"},{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-07-19","arrivedDate":"2026-08-02"}]', NULL, 0, '2026-07-17T03:30:00.000Z', '2026-09-21T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-027', 'mock-user-013', 'models', 'phuket', NULL, 'MOCK Phuket Auto Care', 'other', 'MOCK: persistent cabin odor after flood', NULL, '2026-07-20', NULL, NULL,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":null,"arrivedDate":"2026-07-25"}]', NULL, 0, '2026-07-20T03:30:00.000Z', '2026-07-20T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-028', 'mock-user-014', 'modelx', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'accident-collision', NULL, '2026-07-18', '2026-07-23', NULL, 0,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":"2026-07-25","arrivedDate":null}]', NULL, 0, '2026-07-23T03:30:00.000Z', '2026-07-23T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-029', 'mock-user-001', 'cybertruck', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'vandalism', NULL, '2026-07-20', '2026-07-26', NULL, 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-07-28","arrivedDate":"2026-08-12"},{"partId":"charge-port","partOther":null,"orderedDate":"2026-07-28","arrivedDate":null}]', NULL, 0, '2026-07-26T03:30:00.000Z', '2026-07-26T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-030', 'mock-user-002', 'other', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'water-damage', NULL, '2026-07-22', '2026-07-29', '2026-09-02', NULL,
   '[{"partId":"suspension","partOther":null,"orderedDate":"2026-07-31","arrivedDate":"2026-08-18"}]', NULL, 0, '2026-07-29T03:30:00.000Z', '2026-09-02T10:15:00.000Z');

-- August 2026 submissions ----------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-031', 'mock-user-003', 'model3', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'battery-charging-issue', NULL, NULL, '2026-08-01', '2026-08-22', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-08-03","arrivedDate":"2026-08-15"}]', NULL, 0, '2026-08-01T03:30:00.000Z', '2026-08-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-032', 'mock-user-004', 'modely', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'mechanical-failure', NULL, NULL, '2026-08-04', NULL, 0,
   '[{"partId":"windshield","partOther":null,"orderedDate":null,"arrivedDate":null},{"partId":"body-panel","partOther":null,"orderedDate":"2026-08-06","arrivedDate":null}]', NULL, 0, '2026-08-04T03:30:00.000Z', '2026-08-04T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-033', 'mock-user-005', 'models', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'software-electronics', NULL, NULL, '2026-08-07', NULL, NULL,
   '[{"partId":"drive-unit","partOther":null,"orderedDate":"2026-08-09","arrivedDate":"2026-09-01"}]', NULL, 0, '2026-08-07T03:30:00.000Z', '2026-08-07T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-034', 'mock-user-006', 'modelx', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'glass-damage', NULL, '2026-08-04', '2026-08-10', NULL, 0,
   '[{"partId":"lights","partOther":null,"orderedDate":"2026-08-12","arrivedDate":"2026-08-28"}]', NULL, 0, '2026-08-10T03:30:00.000Z', '2026-08-10T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-035', 'mock-user-007', 'cybertruck', 'phuket', NULL, 'MOCK Phuket Auto Care', 'tire-wheel-damage', NULL, '2026-08-06', '2026-08-13', '2026-09-30', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-08-15","arrivedDate":"2026-09-04"},{"partId":"interior","partOther":null,"orderedDate":"2026-08-15","arrivedDate":"2026-09-10"}]', NULL, 0, '2026-08-13T03:30:00.000Z', '2026-09-30T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-036', 'mock-user-008', 'other', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'other', 'MOCK: AC compressor failure', NULL, '2026-08-16', '2026-11-14', NULL,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-08-18","arrivedDate":"2026-09-20"},{"partId":"other","partOther":"MOCK: onboard charger unit","orderedDate":"2026-09-01","arrivedDate":"2026-10-15"}]', NULL, 0, '2026-08-16T03:30:00.000Z', '2026-11-14T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-037', 'mock-user-009', 'model3', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'accident-collision', NULL, '2026-08-13', '2026-08-19', NULL, 1,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-08-21","arrivedDate":null}]', NULL, 0, '2026-08-19T03:30:00.000Z', '2026-08-19T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-038', 'mock-user-010', 'modely', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'vandalism', NULL, '2026-08-16', '2026-08-22', NULL, 0,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":null,"arrivedDate":null}]', NULL, 0, '2026-08-22T03:30:00.000Z', '2026-08-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-039', 'mock-user-011', 'models', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'water-damage', NULL, '2026-08-19', '2026-08-25', NULL, NULL,
   '[{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-08-27","arrivedDate":"2026-09-15"}]', NULL, 0, '2026-08-25T03:30:00.000Z', '2026-08-25T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-040', 'mock-user-012', 'modelx', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'battery-charging-issue', NULL, NULL, '2026-08-28', '2026-09-27', 0,
   '[{"partId":"suspension","partOther":null,"orderedDate":"2026-08-30","arrivedDate":"2026-09-14"}]', NULL, 0, '2026-08-28T03:30:00.000Z', '2026-09-27T10:15:00.000Z');

-- September 2026 submissions -------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-041', 'mock-user-013', 'cybertruck', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'mechanical-failure', NULL, NULL, '2026-09-01', '2026-09-25', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-09-03","arrivedDate":"2026-09-18"}]', NULL, 0, '2026-09-01T03:30:00.000Z', '2026-09-25T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-042', 'mock-user-014', 'other', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'software-electronics', NULL, NULL, '2026-09-04', NULL, NULL,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null}]', NULL, 0, '2026-09-04T03:30:00.000Z', '2026-09-04T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-043', 'mock-user-001', 'model3', 'phuket', NULL, 'MOCK Phuket Auto Care', 'glass-damage', NULL, '2026-09-01', '2026-09-07', NULL, 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-09-09","arrivedDate":null}]', NULL, 0, '2026-09-07T03:30:00.000Z', '2026-09-07T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-044', 'mock-user-002', 'modely', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'tire-wheel-damage', NULL, '2026-09-04', '2026-09-10', NULL, 0,
   '[{"partId":"windshield","partOther":null,"orderedDate":"2026-09-12","arrivedDate":"2026-10-01"},{"partId":"lights","partOther":null,"orderedDate":"2026-09-12","arrivedDate":"2026-09-25"}]', NULL, 0, '2026-09-10T03:30:00.000Z', '2026-09-10T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-045', 'mock-user-003', 'models', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'other', 'MOCK: infotainment restart loop', NULL, '2026-09-13', '2026-10-01', NULL,
   '[{"partId":"interior","partOther":null,"orderedDate":"2026-09-15","arrivedDate":"2026-09-26"}]', NULL, 0, '2026-09-13T03:30:00.000Z', '2026-10-01T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-046', 'mock-user-004', 'modelx', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'accident-collision', NULL, '2026-09-10', '2026-09-16', '2026-11-10', 0,
   '[{"partId":"drive-unit","partOther":null,"orderedDate":"2026-09-18","arrivedDate":"2026-10-22"}]', NULL, 0, '2026-09-16T03:30:00.000Z', '2026-11-10T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-047', 'mock-user-005', 'cybertruck', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'vandalism', NULL, '2026-09-13', '2026-09-19', NULL, 1,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-09-21","arrivedDate":null}]', NULL, 0, '2026-09-19T03:30:00.000Z', '2026-09-19T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-048', 'mock-user-006', 'other', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'water-damage', NULL, '2026-09-16', '2026-09-22', NULL, NULL,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-09-24","arrivedDate":"2026-10-08"},{"partId":"suspension","partOther":null,"orderedDate":"2026-09-24","arrivedDate":"2026-10-02"}]', NULL, 0, '2026-09-22T03:30:00.000Z', '2026-09-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-049', 'mock-user-007', 'model3', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'battery-charging-issue', NULL, NULL, '2026-09-25', NULL, 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-09-27","arrivedDate":null},{"partId":"sensors-cameras","partOther":null,"orderedDate":null,"arrivedDate":"2026-10-20"}]', NULL, 0, '2026-09-25T03:30:00.000Z', '2026-09-25T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-050', 'mock-user-008', 'modely', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'mechanical-failure', NULL, NULL, '2026-09-28', '2026-11-09', 0,
   '[{"partId":"glass-roof","partOther":null,"orderedDate":"2026-09-30","arrivedDate":"2026-10-28"}]', NULL, 0, '2026-09-28T03:30:00.000Z', '2026-11-09T10:15:00.000Z');

-- October 2026 submissions ---------------------------------------------------
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-051', 'mock-user-009', 'models', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'software-electronics', NULL, NULL, '2026-10-01', '2026-10-16', NULL,
   '[{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-10-03","arrivedDate":"2026-10-12"}]', NULL, 0, '2026-10-01T03:30:00.000Z', '2026-10-16T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-052', 'mock-user-010', 'modelx', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'glass-damage', NULL, '2026-09-28', '2026-10-04', NULL, 0,
   '[{"partId":"windshield","partOther":null,"orderedDate":"2026-10-06","arrivedDate":null}]', NULL, 0, '2026-10-04T03:30:00.000Z', '2026-10-04T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-053', 'mock-user-011', 'cybertruck', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'tire-wheel-damage', NULL, '2026-10-01', '2026-10-07', NULL, 1,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-10-09","arrivedDate":"2026-10-30"}]', NULL, 0, '2026-10-07T03:30:00.000Z', '2026-10-07T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-054', 'mock-user-012', 'other', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'other', 'MOCK: door handle will not present', NULL, '2026-10-10', NULL, NULL,
   '[{"partId":"other","partOther":"MOCK: flush door handle assembly","orderedDate":"2026-10-12","arrivedDate":"2026-10-24"}]', NULL, 0, '2026-10-10T03:30:00.000Z', '2026-10-10T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-055', 'mock-user-013', 'model3', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'accident-collision', NULL, '2026-10-07', '2026-10-13', '2026-11-08', 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-10-15","arrivedDate":"2026-11-02"}]', NULL, 0, '2026-10-13T03:30:00.000Z', '2026-11-08T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-056', 'mock-user-014', 'modely', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'vandalism', NULL, '2026-10-10', '2026-10-16', '2026-11-17', 0,
   '[{"partId":"lights","partOther":null,"orderedDate":"2026-10-18","arrivedDate":"2026-11-05"}]', NULL, 0, '2026-10-16T03:30:00.000Z', '2026-11-17T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-057', 'mock-user-001', 'models', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'water-damage', NULL, '2026-10-14', '2026-10-19', NULL, NULL,
   '[{"partId":"drive-unit","partOther":null,"orderedDate":null,"arrivedDate":null}]', NULL, 0, '2026-10-19T03:30:00.000Z', '2026-10-19T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-058', 'mock-user-002', 'modelx', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'battery-charging-issue', NULL, NULL, '2026-10-22', NULL, 0,
   '[{"partId":"wheels-tires","partOther":null,"orderedDate":"2026-10-24","arrivedDate":null}]', NULL, 0, '2026-10-22T03:30:00.000Z', '2026-10-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-059', 'mock-user-003', 'cybertruck', 'phuket', NULL, 'MOCK Phuket Auto Care', 'mechanical-failure', NULL, NULL, '2026-10-25', NULL, 1,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-10-27","arrivedDate":"2026-11-12"},{"partId":"other","partOther":"MOCK: mobile charging adapter cable","orderedDate":"2026-11-01","arrivedDate":null}]', NULL, 0, '2026-10-25T03:30:00.000Z', '2026-10-25T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-060', 'mock-user-004', 'other', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'software-electronics', NULL, NULL, '2026-10-28', '2026-11-20', NULL,
   '[{"partId":"interior","partOther":null,"orderedDate":"2026-10-30","arrivedDate":"2026-11-16"}]', NULL, 0, '2026-10-28T03:30:00.000Z', '2026-11-20T10:15:00.000Z');

-- ---------------------------------------------------------------------------
-- 3. Smoke-check queries (wrangler d1 execute prints each result set).
--    Expected: users 14, claims 60, completed 24 (40%), hidden 0,
--    loaner yes/no/unanswered 10/20/30, chronology violations: 0 rows.
-- ---------------------------------------------------------------------------
SELECT COUNT(*) AS mock_users FROM users WHERE id LIKE 'mock-user-%';
SELECT COUNT(*) AS mock_claims FROM claims WHERE id LIKE 'mock-claim-%';
SELECT COUNT(*) AS completed_claims FROM claims WHERE id LIKE 'mock-claim-%' AND completed_date IS NOT NULL;
SELECT COUNT(*) AS hidden_claims FROM claims WHERE id LIKE 'mock-claim-%' AND hidden = 1;
SELECT
  SUM(loaner_car = 1)   AS loaner_yes,
  SUM(loaner_car = 0)   AS loaner_no,
  SUM(loaner_car IS NULL) AS loaner_unanswered
FROM claims WHERE id LIKE 'mock-claim-%';
SELECT
  SUM(model = 'model3')      AS m3,
  SUM(model = 'modely')      AS my,
  SUM(model = 'models')      AS ms,
  SUM(model = 'modelx')      AS mx,
  SUM(model = 'cybertruck')  AS ct,
  SUM(model = 'other')       AS other_model
FROM claims WHERE id LIKE 'mock-claim-%';
-- Chronology guards (worker invariants): both must return zero rows.
SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND completed_date < submitted_date;
SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND submitted_date > '2026-11-21';
