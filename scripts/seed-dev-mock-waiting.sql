-- Seed extension (dev D1 only): WAITING claims for the shortage board.
--
-- The base seed and the first extension spread parts thinly, so no part kind
-- has 5+ claims waiting at once and the "waiting now" board stays empty. This
-- file adds 25 ongoing claims concentrated on four part kinds, each carrying
-- Tesla's expected delivery date (expectedArrivalDate) - some already past
-- (overdue), some still ahead - so the board, its past-due share and the
-- owner's overdue flag can be seen working.
--
-- Ids mock-claim-074..098; users mock-user-001..014 must already exist
-- (scripts/seed-dev-mock.sql). Safe to re-run (INSERT OR REPLACE).
--
-- NOTE: seed-dev-mock.sql deletes every claim owned by a mock user when it
-- runs, so re-apply this file (and seed-dev-mock-extra.sql) after re-running
-- the base seed. MOCK shops only; never production data. Measured against
-- 2026-11-29 - the waits grow on their own afterwards.
--
-- Tags: seed, dev, mock-data, shortage-board
-- Model: glm-5.3-flash
-- Related: scripts/seed-dev-mock.sql, scripts/seed-dev-mock-extra.sql,
--          src/worker/stats/aggregate.ts (waitingBreakdown)

INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-074', 'mock-user-001', 'model3', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'accident-collision', NULL, NULL, '2026-06-22', NULL, 1,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-10-20"}]', NULL, 0, '2026-06-22T03:30:00.000Z', '2026-06-22T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-075', 'mock-user-002', 'modely', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'vandalism', NULL, NULL, '2026-08-01', NULL, 0,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-04"}]', NULL, 0, '2026-08-01T03:30:00.000Z', '2026-08-01T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-076', 'mock-user-003', 'models', 'phuket', NULL, 'MOCK Phuket Auto Care', 'water-damage', NULL, NULL, '2026-08-26', NULL, NULL,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-11"}]', NULL, 0, '2026-08-26T03:30:00.000Z', '2026-08-26T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-077', 'mock-user-004', 'modelx', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'mechanical-failure', NULL, NULL, '2026-09-20', NULL, 1,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-20"}]', NULL, 0, '2026-09-20T03:30:00.000Z', '2026-09-20T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-078', 'mock-user-005', 'cybertruck', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'glass-damage', NULL, NULL, '2026-10-12', NULL, 0,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-20"}]', NULL, 0, '2026-10-12T03:30:00.000Z', '2026-10-12T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-079', 'mock-user-006', 'other', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'accident-collision', NULL, NULL, '2026-10-27', NULL, NULL,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-05"}]', NULL, 0, '2026-10-27T03:30:00.000Z', '2026-10-27T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-080', 'mock-user-007', 'model3', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'vandalism', NULL, NULL, '2026-11-08', NULL, 1,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-26"}]', NULL, 0, '2026-11-08T03:30:00.000Z', '2026-11-08T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-081', 'mock-user-008', 'modely', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'water-damage', NULL, NULL, '2026-11-17', NULL, 0,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-29"}]', NULL, 0, '2026-11-17T03:30:00.000Z', '2026-11-17T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-082', 'mock-user-009', 'models', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'mechanical-failure', NULL, NULL, '2026-08-11', NULL, NULL,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-10-30"}]', NULL, 0, '2026-08-11T03:30:00.000Z', '2026-08-11T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-083', 'mock-user-010', 'modelx', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'glass-damage', NULL, NULL, '2026-09-16', NULL, 1,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-14"}]', NULL, 0, '2026-09-16T03:30:00.000Z', '2026-09-16T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-084', 'mock-user-011', 'cybertruck', 'phuket', NULL, 'MOCK Phuket Auto Care', 'accident-collision', NULL, NULL, '2026-10-10', NULL, 0,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-18"}]', NULL, 0, '2026-10-10T03:30:00.000Z', '2026-10-10T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-085', 'mock-user-012', 'other', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'vandalism', NULL, NULL, '2026-11-02', NULL, NULL,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-07"}]', NULL, 0, '2026-11-02T03:30:00.000Z', '2026-11-02T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-086', 'mock-user-013', 'model3', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'water-damage', NULL, NULL, '2026-11-14', NULL, 1,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-27"}]', NULL, 0, '2026-11-14T03:30:00.000Z', '2026-11-14T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-087', 'mock-user-014', 'modely', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'mechanical-failure', NULL, NULL, '2026-11-23', NULL, 0,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-24"}]', NULL, 0, '2026-11-23T03:30:00.000Z', '2026-11-23T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-088', 'mock-user-001', 'models', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'glass-damage', NULL, NULL, '2026-09-02', NULL, NULL,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-11"}]', NULL, 0, '2026-09-02T03:30:00.000Z', '2026-09-02T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-089', 'mock-user-002', 'modelx', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'accident-collision', NULL, NULL, '2026-09-29', NULL, 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-18"}]', NULL, 0, '2026-09-29T03:30:00.000Z', '2026-09-29T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-090', 'mock-user-003', 'cybertruck', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'vandalism', NULL, NULL, '2026-10-20', NULL, 0,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-24"}]', NULL, 0, '2026-10-20T03:30:00.000Z', '2026-10-20T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-091', 'mock-user-004', 'other', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'water-damage', NULL, NULL, '2026-11-07', NULL, NULL,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-26"}]', NULL, 0, '2026-11-07T03:30:00.000Z', '2026-11-07T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-092', 'mock-user-005', 'model3', 'phuket', NULL, 'MOCK Phuket Auto Care', 'mechanical-failure', NULL, NULL, '2026-11-20', NULL, 1,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-13"}]', NULL, 0, '2026-11-20T03:30:00.000Z', '2026-11-20T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-093', 'mock-user-006', 'modely', 'khon-kaen', NULL, 'MOCK Khon Kaen Service Point', 'glass-damage', NULL, NULL, '2026-11-26', NULL, 0,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2027-01-01"}]', NULL, 0, '2026-11-26T03:30:00.000Z', '2026-11-26T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-094', 'mock-user-007', 'models', 'chonburi', NULL, 'MOCK Chonburi Panel Shop', 'accident-collision', NULL, NULL, '2026-10-15', NULL, NULL,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-11-22"}]', NULL, 0, '2026-10-15T03:30:00.000Z', '2026-10-15T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-095', 'mock-user-008', 'modelx', 'songkhla', NULL, 'MOCK Songkhla Motorworks', 'vandalism', NULL, NULL, '2026-10-30', NULL, 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-10"}]', NULL, 0, '2026-10-30T03:30:00.000Z', '2026-10-30T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-096', 'mock-user-009', 'cybertruck', 'nakhon-ratchasima', NULL, 'MOCK Korat EV Workshop', 'water-damage', NULL, NULL, '2026-11-11', NULL, 0,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-23"}]', NULL, 0, '2026-11-11T03:30:00.000Z', '2026-11-11T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-097', 'mock-user-010', 'other', 'surat-thani', NULL, 'MOCK Surat Thani Garage', 'mechanical-failure', NULL, NULL, '2026-11-18', NULL, NULL,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-04"}]', NULL, 0, '2026-11-18T03:30:00.000Z', '2026-11-18T03:30:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-098', 'mock-user-011', 'model3', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'glass-damage', NULL, NULL, '2026-11-25', NULL, 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":null,"expectedArrivalDate":"2026-12-17"}]', NULL, 0, '2026-11-25T03:30:00.000Z', '2026-11-25T03:30:00.000Z');

-- Arrived parts that ALSO carry a Tesla expected date (ids mock-claim-099..104):
-- the sample behind "on time vs Tesla's date". Three made it (two early, one
-- on the day), three slipped (3, 8 and 23 days late).
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-099', 'mock-user-001', 'modely', 'bangkok', NULL, 'MOCK Bangkok Bodyshop (Rama IV)', 'accident-collision', NULL, NULL, '2026-09-01', '2026-11-10', 1,
   '[{"partId":"battery","partOther":null,"orderedDate":null,"arrivedDate":"2026-10-15","expectedArrivalDate":"2026-10-20"}]', NULL, 0, '2026-09-01T03:30:00.000Z', '2026-11-10T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-100', 'mock-user-002', 'model3', 'nonthaburi', NULL, 'MOCK Nonthaburi EV Center', 'accident-collision', NULL, NULL, '2026-09-10', '2026-10-20', NULL,
   '[{"partId":"lights","partOther":null,"orderedDate":null,"arrivedDate":"2026-10-09","expectedArrivalDate":"2026-10-01"}]', NULL, 0, '2026-09-10T03:30:00.000Z', '2026-10-20T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-101', 'mock-user-003', 'modely', 'pathum-thani', NULL, 'MOCK Pathum Thani Garage', 'accident-collision', NULL, NULL, '2026-10-01', '2026-11-05', 1,
   '[{"partId":"bumper","partOther":null,"orderedDate":null,"arrivedDate":"2026-10-25","expectedArrivalDate":"2026-10-25"}]', NULL, 0, '2026-10-01T03:30:00.000Z', '2026-11-05T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-102', 'mock-user-004', 'models', 'chiang-mai', NULL, 'MOCK Chiang Mai EV Garage', 'accident-collision', NULL, NULL, '2026-08-20', '2026-11-15', NULL,
   '[{"partId":"body-panel","partOther":null,"orderedDate":null,"arrivedDate":"2026-11-02","expectedArrivalDate":"2026-10-10"}]', NULL, 0, '2026-08-20T03:30:00.000Z', '2026-11-15T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-103', 'mock-user-005', 'model3', 'rayong', NULL, 'MOCK Rayong Bodyshop', 'accident-collision', NULL, NULL, '2026-09-25', '2026-11-12', 1,
   '[{"partId":"charge-port","partOther":null,"orderedDate":null,"arrivedDate":"2026-10-30","expectedArrivalDate":"2026-11-05"}]', NULL, 0, '2026-09-25T03:30:00.000Z', '2026-11-12T10:15:00.000Z');
INSERT OR REPLACE INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other, incident_date, submitted_date, completed_date, loaner_car, parts_json, notes, hidden, created_at, updated_at) VALUES
  ('mock-claim-104', 'mock-user-006', 'modelx', 'samut-prakan', NULL, 'MOCK Samut Prakan Service', 'accident-collision', NULL, NULL, '2026-10-05', '2026-11-18', NULL,
   '[{"partId":"suspension","partOther":null,"orderedDate":null,"arrivedDate":"2026-11-04","expectedArrivalDate":"2026-11-01"}]', NULL, 0, '2026-10-05T03:30:00.000Z', '2026-11-18T10:15:00.000Z');
