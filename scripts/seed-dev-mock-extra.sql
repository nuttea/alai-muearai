-- Seed extension (dev D1 only): concentrated COMPLETED claims so the
-- per-model and per-reason REPAIR medians clear the >=5 distinct-claim gate
-- in the public stats breakdowns (the base seed spreads completions too
-- thin across dimensions). Ids mock-claim-061..073; users mock-user-001..014
-- must already exist (scripts/seed-dev-mock.sql). Safe to re-run
-- (INSERT OR REPLACE). MOCK shops only; never production data.
--
-- Tags: seed, dev, mock-data, stats
-- Model: glm-5.3-flash (ZCode)
-- Related: scripts/seed-dev-mock.sql, src/worker/stats/aggregate.ts

-- Flood repairs on Model Y: the classic months-long case (gaps 50-90d,
-- battery pack waits 40-75d).
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-061', 'mock-user-001', 'modely', 'bangkok', NULL, 'MOCK Bangkok Flood Recovery', 'water-damage', NULL, '2026-08-02', '2026-08-05', '2026-09-24', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-08-08","arrivedDate":"2026-09-25"}]', NULL, 0, '2026-08-05T03:30:00.000Z', '2026-09-24T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-062', 'mock-user-002', 'modely', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'water-damage', NULL, '2026-08-10', '2026-08-12', '2026-10-16', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-08-15","arrivedDate":"2026-10-01"},{"partId":"wiring","partOther":null,"orderedDate":"2026-08-15","arrivedDate":"2026-09-20"}]', NULL, 0, '2026-08-12T03:30:00.000Z', '2026-10-16T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-063', 'mock-user-003', 'modely', 'phuket', NULL, 'MOCK Phuket Auto Care', 'water-damage', NULL, '2026-08-20', '2026-08-22', '2026-10-31', 0,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-08-25","arrivedDate":"2026-10-20"}]', NULL, 0, '2026-08-22T03:30:00.000Z', '2026-10-31T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-064', 'mock-user-004', 'modely', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'water-damage', NULL, '2026-09-01', '2026-09-03', '2026-11-22', NULL,
   '[{"partId":"charge-port","partOther":null,"orderedDate":"2026-09-06","arrivedDate":"2026-11-10"}]', NULL, 0, '2026-09-03T03:30:00.000Z', '2026-11-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-065', 'mock-user-005', 'modely', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'water-damage', NULL, '2026-09-10', '2026-09-12', '2026-12-11', 0,
   '[{"partId":"interior","partOther":null,"orderedDate":"2026-09-15","arrivedDate":"2026-11-05"},{"partId":"sensors-cameras","partOther":null,"orderedDate":"2026-09-15","arrivedDate":"2026-11-28"}]', NULL, 0, '2026-09-12T03:30:00.000Z', '2026-12-11T10:15:00.000Z');

-- Flood repairs on Model S (concentrates the "models" dimension too).
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-066', 'mock-user-006', 'models', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'water-damage', NULL, '2026-08-15', '2026-08-18', '2026-10-12', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-08-22","arrivedDate":"2026-09-28"}]', NULL, 0, '2026-08-18T03:30:00.000Z', '2026-10-12T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-067', 'mock-user-007', 'models', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'water-damage', NULL, '2026-09-05', '2026-09-08', '2026-11-07', 0,
   '[{"partId":"wiring","partOther":null,"orderedDate":"2026-09-12","arrivedDate":"2026-10-25"}]', NULL, 0, '2026-09-08T03:30:00.000Z', '2026-11-07T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-068', 'mock-user-008', 'models', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'water-damage', NULL, '2026-08-25', '2026-08-28', '2026-12-26', NULL,
   '[{"partId":"battery","partOther":null,"orderedDate":"2026-09-01","arrivedDate":"2026-12-15"},{"partId":"lights","partOther":null,"orderedDate":"2026-09-01","arrivedDate":"2026-10-10"}]', NULL, 0, '2026-08-28T03:30:00.000Z', '2026-12-26T10:15:00.000Z');

-- Collision repairs on Model S (moderate gaps 25-45d).
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-069', 'mock-user-009', 'models', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'accident-collision', NULL, '2026-09-15', '2026-09-18', '2026-10-13', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-09-20","arrivedDate":"2026-10-05"}]', NULL, 0, '2026-09-18T03:30:00.000Z', '2026-10-13T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-070', 'mock-user-010', 'models', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'accident-collision', NULL, '2026-09-20', '2026-09-22', '2026-10-22', 0,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-09-25","arrivedDate":"2026-10-14"}]', NULL, 0, '2026-09-22T03:30:00.000Z', '2026-10-22T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-071', 'mock-user-011', 'models', 'phuket', NULL, 'MOCK Phuket Auto Care', 'accident-collision', NULL, '2026-10-01', '2026-10-03', '2026-11-07', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":"2026-10-06","arrivedDate":"2026-10-28"},{"partId":"suspension","partOther":null,"orderedDate":"2026-10-06","arrivedDate":"2026-10-20"}]', NULL, 0, '2026-10-03T03:30:00.000Z', '2026-11-07T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-072', 'mock-user-012', 'models', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'accident-collision', NULL, '2026-10-10', '2026-10-12', '2026-11-21', NULL,
   '[{"partId":"body-panel","partOther":null,"orderedDate":"2026-10-15","arrivedDate":"2026-11-08"}]', NULL, 0, '2026-10-12T03:30:00.000Z', '2026-11-21T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-073', 'mock-user-013', 'models', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'accident-collision', NULL, '2026-10-18', '2026-10-20', '2026-12-04', 0,
   '[{"partId":"lights","partOther":null,"orderedDate":"2026-10-24","arrivedDate":"2026-11-15"}]', NULL, 0, '2026-10-20T03:30:00.000Z', '2026-12-04T10:15:00.000Z');
