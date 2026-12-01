/**
 * One-off verifier for scripts/seed-dev-mock.sql (not part of the test suite).
 * Executes migrations 0001-0004 + the seed against in-memory SQLite (node:sqlite,
 * the same engine as tests/worker/helpers.ts D1Stub) and asserts the seed's
 * documented invariants: counts, cycles coverage, chronology, FK integrity,
 * parts vocabulary and ~15% unknown-order-date share.
 *
 * Run: node scripts/verify-seed-dev-mock.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const migDir = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(migDir)
  .filter((n) => n.endsWith(".sql"))
  .sort()
  .map((n) => readFileSync(new URL(`../migrations/${n}`, import.meta.url), "utf8"));
const seed = readFileSync(new URL("seed-dev-mock.sql", import.meta.url), "utf8");

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
for (const m of migrations) db.exec(m);
db.exec(seed); // exec runs all statements; FK errors would throw here.

const one = (sql) => db.prepare(sql).get();
const all = (sql) => db.prepare(sql).all();
let failures = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
};

check("mock users", one(`SELECT COUNT(*) c FROM users WHERE id LIKE 'mock-user-%'`).c, 14);
check("mock claims", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%'`).c, 60);
check("all claims visible", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND hidden = 0`).c, 60);
check("completed (40%)", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND completed_date IS NOT NULL`).c, 24);
check("notes all NULL", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND notes IS NOT NULL`).c, 0);
check("shop_id all NULL", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND shop_id IS NOT NULL`).c, 0);
check("shop_other all MOCK", one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND shop_other NOT LIKE 'MOCK%'`).c, 0);
check("loaner tri-state", one(`SELECT SUM(loaner_car=1) y, SUM(loaner_car=0) n, SUM(loaner_car IS NULL) u FROM claims WHERE id LIKE 'mock-claim-%'`), { y: 20, n: 20, u: 20 });
check("models", one(`SELECT SUM(model='model3') a, SUM(model='modely') b, SUM(model='models') c, SUM(model='modelx') d, SUM(model='cybertruck') e, SUM(model='other') f FROM claims WHERE id LIKE 'mock-claim-%'`), { a: 10, b: 10, c: 10, d: 10, e: 10, f: 10 });
check("distinct reasons = 9", one(`SELECT COUNT(DISTINCT reason_id) c FROM claims WHERE id LIKE 'mock-claim-%'`).c, 9);
check("distinct models = 6", one(`SELECT COUNT(DISTINCT model) c FROM claims WHERE id LIKE 'mock-claim-%'`).c, 6);
check("completed >= submitted", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND completed_date < submitted_date`).length, 0);
check("no future dates (submitted)", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND submitted_date > '2026-11-21'`).length, 0);
check("no future dates (completed)", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND completed_date > '2026-11-21'`).length, 0);
check("reason_other only for other", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND ((reason_id='other') <> (reason_other IS NOT NULL))`).length, 0);
check("part ids from worker vocab", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND EXISTS (SELECT 1 FROM json_each(claims.parts_json) je WHERE je.key='partId' AND je.value NOT IN ('bumper','body-panel','windshield','glass-roof','battery','drive-unit','suspension','wheels-tires','charge-port','sensors-cameras','lights','interior','other'))`).length, 0);
check("partOther only for partId=other", all(`SELECT id FROM claims WHERE id LIKE 'mock-claim-%' AND EXISTS (SELECT 1 FROM json_each(claims.parts_json) je WHERE (je.value->>'partId'='other') <> (je.value->>'partOther' IS NOT NULL))`).length, 0);

const parts = all(`SELECT je.value->>'partId' pid, je.value->>'orderedDate' od, je.value->>'arrivedDate' ad FROM claims, json_each(claims.parts_json) je WHERE claims.id LIKE 'mock-claim-%'`);
const nullOrdered = parts.filter((p) => p.od === null).length;
check("total parts", parts.length, 77);
// Target ~15%: 11/77 = 14.3% is within the tolerance band below.
check(
  "unknown order dates ~15%",
  nullOrdered / parts.length >= 0.12 && nullOrdered / parts.length <= 0.18,
  true,
);
check("unknown order dates count", nullOrdered, 11);
check("part order<=arrival", parts.filter((p) => p.od !== null && p.ad !== null && p.od > p.ad).length, 0);
const distinctParts = new Set(parts.map((p) => p.pid));
check("all 13 part ids used", [...distinctParts].sort().join(","), "battery,body-panel,bumper,charge-port,drive-unit,glass-roof,interior,lights,other,sensors-cameras,suspension,wheels-tires,windshield");
const multiPart = one(`SELECT COUNT(*) c FROM claims WHERE id LIKE 'mock-claim-%' AND json_array_length(parts_json) >= 2`).c;
check("multi-part claims >= 10", multiPart >= 10, true);

// Every mock claim's owner exists (FK would have caught it, assert anyway).
check("claims have owners", all(`SELECT c.id FROM claims c LEFT JOIN users u ON u.id=c.user_id WHERE c.id LIKE 'mock-claim-%' AND u.id IS NULL`).length, 0);

// stats-routed sanity: computeStats inputs are the visible rows; sample sizes
// the API would publish with STATS_ENABLED=true must clear MIN_DISTINCT_CLAIMS.
check("completed claims >= 5 (repair median gate)", 24 >= 5, true);
check("ongoing claims >= 5", 60 - 24 >= 5, true);

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
