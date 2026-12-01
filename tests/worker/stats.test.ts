/**
 * Public statistics tests: the endpoint serves the honest disabled state by
 * DEFAULT (production never sets STATS_ENABLED), serves the gated
 * computeStats over non-hidden claims only when STATS_ENABLED=true, and
 * computeStats itself must uphold every privacy gate.
 *
 * Tags: tests, stats, privacy, k-anonymity, feature-flag
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/stats/aggregate.ts, src/worker/index.ts (route), tests/worker/helpers.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  USER_A,
  applyMigrations,
  callApi,
  loginAs,
  makeClaimRow,
  makeEnv,
  type Env,
} from "./helpers";
import {
  MAX_PART_WAIT_ROWS,
  MIN_DISTINCT_CLAIMS,
  computeStats,
  emptyStats,
} from "../../src/worker/stats/aggregate";
import { insertClaim, type ClaimRow } from "../../src/worker/db";
import type { StatsResponse, StatsSummary } from "../../src/shared/api";

/** A Google account with a chosen internal id (backfilled shape: id = google_sub). */
async function seedGoogleUser(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
       VALUES (?1, 'google', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .bind(userId)
    .run();
  await db
    .prepare(
      `INSERT INTO google_identities (user_id, google_sub, email, name) VALUES (?1, ?1, ?2, ?1)`,
    )
    .bind(userId, `${userId}@mock.test`)
    .run();
}

describe("GET /api/stats (public)", () => {
  let env: Env;
  let session: Awaited<ReturnType<typeof loginAs>>;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    session = await loginAs(env, USER_A);
  });

  it("serves the honest disabled state even with plenty of claims in the DB", async () => {
    // Seed >5 visible claims directly (the release still must not expose them).
    await env.DB.prepare(
      `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
       VALUES ('seed-user', 'google', 1, '2026-01-01', '2026-01-01')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO google_identities (user_id, google_sub, email, name)
       VALUES ('seed-user', 'seed-user', 'seed@example.com', 'Seed')`,
    ).run();
    for (let i = 0; i < 8; i++) {
      await env.DB.prepare(
        `INSERT INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id,
           reason_other, incident_date, submitted_date, completed_date, parts_json, notes,
           hidden, created_at, updated_at)
         VALUES (?1,?2,'model3','bangkok',NULL,'shop','accident-collision',NULL,NULL,'2026-01-01',NULL,'[]',NULL,0,'2026-01-01','2026-01-01')`,
      )
        .bind(`vis-${i}`, "seed-user")
        .run();
    }
    const res = await callApi(env, "GET", "/api/stats");
    expect(res.status).toBe(200);
    const body = (await res.json()) as StatsResponse;
    expect(body.status).toBe("insufficient_data");
    expect(body.breakdowns).toBeNull();
    for (const value of Object.values(body.summary)) {
      expect(value).toBeNull();
    }
    expect(body.note.en).toContain("temporal");
    expect(body.note.th.length).toBeGreaterThan(10);
  });

  it("issues a csrf cookie so clients can authenticate later", async () => {
    const res = await callApi(env, "GET", "/api/stats");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-csrf="))).toBe(true);
  });
});

describe("GET /api/stats (STATS_ENABLED feature flag)", () => {
  // Repair durations (days) for the 5 visible completed claims; median of the
  // sorted set {10,20,25,30,40} is 25.
  const REPAIR_GAPS = [30, 20, 40, 10, 25];

  /**
   * Seed via the existing row fixtures + the worker's own insertClaim helper:
   * 5 completed claims (varied submitted->completed gaps), 5 ongoing claims,
   * each with the default one ordered->arrived part, PLUS one HIDDEN claim
   * whose 59-day repair must never leak into the aggregates (the route's
   * listVisibleClaims pre-filter is part of the computeStats contract).
   */
  async function seedVisibleAndHiddenClaims(db: D1Database): Promise<void> {
    const rows: ClaimRow[] = [];
    for (let i = 0; i < REPAIR_GAPS.length; i++) {
      rows.push(
        makeClaimRow({
          id: `flag-done-${i}`,
          userId: `flag-done-user-${i}`,
          submittedDate: "2026-01-01",
          completedDate: new Date(Date.UTC(2026, 0, 1 + REPAIR_GAPS[i]))
            .toISOString()
            .slice(0, 10),
        }),
      );
    }
    for (let i = 0; i < 5; i++) {
      rows.push(makeClaimRow({ id: `flag-open-${i}`, userId: `flag-open-user-${i}` }));
    }
    rows.push(
      makeClaimRow({
        id: "flag-hidden-0",
        userId: "flag-hidden-user",
        hidden: true,
        completedDate: "2026-03-01", // 2026-01-01 -> 2026-03-01 = 59 days
      }),
    );
    for (const row of rows) {
      // FK: claims.user_id references users(id) — create each owner first with
      // a fixed id (seeded rows only; real sign-ins get random internal ids).
      await seedGoogleUser(db, row.userId);
      await insertClaim(db, row);
    }
  }

  it("serves ok with real medians when STATS_ENABLED=true", async () => {
    const enabledEnv = makeEnv({ STATS_ENABLED: "true" });
    await applyMigrations(enabledEnv.DB);
    await seedVisibleAndHiddenClaims(enabledEnv.DB);
    const res = await callApi(enabledEnv, "GET", "/api/stats");
    expect(res.status).toBe(200);
    const body = (await res.json()) as StatsResponse;
    expect(body.status).toBe("ok");
    // 10 visible claims (the hidden one must be excluded): 5 completed + 5
    // ongoing, both past the gate, so all three counts publish.
    expect(body.summary.claimsTotal).toBe(10);
    expect(body.summary.ongoingClaims).toBe(5);
    expect(body.summary.completedClaims).toBe(5);
    // Default part fixture: 2026-01-05 -> 2026-02-05 = 31 days, one pair per
    // claim across all 10 visible claims.
    expect(body.summary.medianPartWaitDays).toBe(31);
    expect(body.summary.medianPartWaitSample).toBe(10);
    expect(body.summary.partsOrdered).toBe(10);
    expect(body.summary.partsArrived).toBe(10);
    // Hidden-claim exclusion proof: the repair median is computed over EXACTLY
    // the 5 visible completed claims — median of {10,20,25,30,40} is 25. If
    // the hidden 59-day repair leaked in, the sample would be 6 with median 28.
    expect(body.summary.medianRepairDays).toBe(25);
    expect(body.summary.medianRepairSample).toBe(5);
    // Same client contract as the disabled state: csrf cookie still issued.
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-csrf="))).toBe(true);
  });

  it("stays on the honest disabled state without the flag or with non-'true' values", async () => {
    // undefined = production default; "0"/"1" prove parsing is the strict
    // literal "true", never truthy-string coercion.
    for (const statsEnabled of [undefined, "0", "1"]) {
      const env = makeEnv(statsEnabled === undefined ? {} : { STATS_ENABLED: statsEnabled });
      await applyMigrations(env.DB);
      await seedVisibleAndHiddenClaims(env.DB);
      const res = await callApi(env, "GET", "/api/stats");
      expect(res.status).toBe(200);
      const body = (await res.json()) as StatsResponse;
      expect(body.status).toBe("insufficient_data");
      for (const value of Object.values(body.summary)) {
        expect(value).toBeNull();
      }
    }
  });
});

describe("computeStats privacy gates (future implementation, unit tests)", () => {
  function visible(n: number, overrides: Partial<ClaimRow> = {}): ClaimRow[] {
    return Array.from({ length: n }, (_, i) =>
      makeClaimRow({ id: `c${i}`, userId: `u${i}`, ...overrides }),
    );
  }

  it("withholds every metric under the distinct-claim threshold", () => {
    const stats = computeStats(visible(MIN_DISTINCT_CLAIMS - 1));
    expect(stats.status).toBe("insufficient_data");
    for (const value of Object.values(stats.summary)) {
      expect(value).toBeNull();
    }
  });

  it("publishes claimsTotal only at the threshold, rounded to nearest 5", () => {
    const atThreshold = computeStats(visible(MIN_DISTINCT_CLAIMS));
    expect(atThreshold.summary.claimsTotal).toBe(5);

    const seven = computeStats(visible(7));
    expect(seven.summary.claimsTotal).toBe(5); // round(7/5)=1 -> 5

    const eight = computeStats(visible(8));
    expect(eight.summary.claimsTotal).toBe(10); // round(8/5)=2 -> 10
  });

  it("publishes ongoing+completed only when BOTH pass the gate (sum consistency)", () => {
    const both = computeStats([
      ...visible(5, { completedDate: null }),
      ...visible(5, { completedDate: "2026-02-01", id: "x" }).map((c, i) => ({ ...c, id: `d${i}` })),
    ]);
    expect(both.summary.ongoingClaims).toBe(5);
    expect(both.summary.completedClaims).toBe(5);

    const unbalanced = computeStats([
      ...visible(5, { completedDate: "2026-02-01" }),
      ...visible(3),
    ]);
    expect(unbalanced.summary.completedClaims).toBeNull();
    expect(unbalanced.summary.ongoingClaims).toBeNull();
    // Total itself may still publish (it cannot be split without both parts).
    expect(unbalanced.summary.claimsTotal).toBe(10); // 8 claims -> round(1.6)*5 = 10
  });

  it("excludes unknown dates from the part-wait median and gates by distinct claims", () => {
    const claims = visible(MIN_DISTINCT_CLAIMS).map((c, i) => ({
      ...c,
      parts: [
        {
          partId: "bumper",
          partOther: null,
          orderedDate: "2026-01-05",
          // Only 4 of 5 claims have an arrival date; the null must be excluded,
          // leaving 4 samples -> gate fails -> median withheld.
          arrivedDate: i < 4 ? "2026-02-04" : null,
        },
      ],
    }));
    const stats = computeStats(claims);
    expect(stats.summary.medianPartWaitDays).toBeNull();
    expect(stats.summary.medianPartWaitSample).toBeNull();
  });

  it("computes the part-wait median over complete pairs only", () => {
    // 5 distinct claims, one complete pair each: 30d, 10d, 20d, 40d, 20d -> median 20.
    const waits = [30, 10, 20, 40, 20];
    const claims = waits.map((days, i) => ({
      ...makeClaimRow({ id: `w${i}`, userId: `u${i}` }),
      parts: [
        {
          partId: "bumper",
          partOther: null,
          orderedDate: "2026-01-01",
          arrivedDate: `2026-0${days > 27 ? 2 : 1}-${String(days > 27 ? days - 27 : days + 1).padStart(2, "0")}`,
        },
      ],
    }));
    // Simplify: use fixed pairs built from explicit dates.
    const explicit = waits.map((days, i) => ({
      ...makeClaimRow({ id: `x${i}`, userId: `u${i}` }),
      parts: [
        {
          partId: "bumper",
          partOther: null,
          orderedDate: "2026-01-01",
          arrivedDate: new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10),
        },
      ],
    }));
    const stats = computeStats(explicit);
    expect(stats.summary.medianPartWaitDays).toBe(20);
    expect(stats.summary.medianPartWaitSample).toBe(5);
    void claims;
  });

  it("gates the repair median on completed claims", () => {
    const completed = (n: number): ClaimRow[] =>
      Array.from({ length: n }, (_, i) =>
        makeClaimRow({
          id: `r${i}`,
          userId: `ru${i}`,
          submittedDate: "2026-01-01",
          completedDate: "2026-01-31", // 30 days
        }),
      );
    const notEnough = computeStats(completed(MIN_DISTINCT_CLAIMS - 1));
    expect(notEnough.summary.medianRepairDays).toBeNull();
    expect(notEnough.summary.medianRepairSample).toBeNull();

    const enough = computeStats(completed(MIN_DISTINCT_CLAIMS));
    expect(enough.summary.medianRepairDays).toBe(30);
    expect(enough.summary.medianRepairSample).toBe(5);
  });

  it("gates part counts by distinct claims", () => {
    const claims = visible(MIN_DISTINCT_CLAIMS).map((c, i) => ({
      ...c,
      parts:
        i < 4
          ? [{ partId: "bumper", partOther: null, orderedDate: "2026-01-02", arrivedDate: null }]
          : [{ partId: "battery", partOther: null, orderedDate: null, arrivedDate: null }],
    }));
    const stats = computeStats(claims);
    // Every reported part is a requested part: the wait clock starts at the
    // claim even without an explicit order date (GLOSSARY "Part wait").
    expect(stats.summary.partsOrdered).toBe(5); // 5 parts across 5 claims
    expect(stats.summary.partsArrived).toBeNull(); // 0 arrived
  });

  it("never counts unknown dates as zero", () => {
    const claims = visible(MIN_DISTINCT_CLAIMS + 5).map((c, i) => ({
      ...c,
      completedDate: i % 2 === 0 ? "2026-03-01" : null,
    }));
    const stats = computeStats(claims);
    // Repair median needs >=5 completed; 5 of 10 have completion dates, each
    // spanning 2026-01-01 -> 2026-03-01 = 59 days. Unknowns excluded, no zeros.
    expect(stats.summary.medianRepairDays).toBe(59);
    expect(stats.summary.medianRepairSample).toBe(5);
    const emptySummary: StatsSummary = emptyStats().summary;
    expect(emptySummary.claimsTotal).toBeNull();
  });
});

describe("computeStats partWait breakdown (privacy gates)", () => {
  /** A claim with one complete order→arrival pair for `partId` after `days`. */
  function claimWithPart(id: string, partId: string, days: number): ClaimRow {
    return {
      ...makeClaimRow({ id, userId: `u-${id}` }),
      parts: [
        {
          partId,
          partOther: null,
          orderedDate: "2026-01-01",
          arrivedDate: new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10),
        },
      ],
    };
  }

  it("is null when stats are disabled (emptyStats contract)", () => {
    expect(emptyStats().breakdowns).toBeNull();
  });

  it("withholds parts under the distinct-claim threshold", () => {
    const claims = [
      ...Array.from({ length: MIN_DISTINCT_CLAIMS - 1 }, (_, i) =>
        claimWithPart(`b${i}`, "bumper", 30 + i),
      ),
      // A different part clears nothing either — only 1 claim.
      claimWithPart("w0", "windshield", 10),
    ];
    const stats = computeStats(claims);
    // Neither part clears the 5-claim gate, so the part ranking is empty even
    // though the model/reason dimensions legitimately publish their own
    // gated metrics (all 5 claims share the fixture model/reason).
    expect(stats.breakdowns?.partWait ?? []).toHaveLength(0);
    expect(stats.breakdowns?.models.map((r) => r.medianPartWaitDays)).toEqual([31]);
  });

  it("publishes model and reason dimensions with per-metric gates", () => {
    const claims: ClaimRow[] = [];
    // modely: 6 claims, repair gap 40d -> repair median 40, part wait 31.
    for (let i = 0; i < 6; i++) {
      claims.push({
        ...claimWithPart(`y${i}`, "bumper", 31),
        model: "modely",
        submittedDate: "2026-01-01",
        completedDate: "2026-02-10", // 40 days
      });
    }
    // models: 5 claims, part wait known but NONE completed -> part wait
    // publishes, repair stays hidden (independent gates).
    for (let i = 0; i < 5; i++) {
      claims.push({ ...claimWithPart(`s${i}`, "windshield", 20), model: "models" });
    }
    // modelx: only 4 claims -> the whole dimension row is withheld.
    for (let i = 0; i < MIN_DISTINCT_CLAIMS - 1; i++) {
      claims.push(claimWithPart(`x${i}`, "battery", 15));
    }
    const stats = computeStats(claims);
    const models = stats.breakdowns?.models ?? [];
    expect(models).toHaveLength(2); // modelx withheld entirely (4 claims)
    // Ranked longest repair first: modely (40d repair) above models (none).
    const modely = models.find((r) => r.id === "modely");
    const modelsRow = models.find((r) => r.id === "models");
    expect(modely).toEqual({
      id: "modely",
      medianPartWaitDays: 31,
      medianPartWaitClaims: 5,
      medianRepairDays: 40,
      medianRepairClaims: 5,
    });
    expect(modelsRow).toEqual({
      id: "models",
      medianPartWaitDays: 20,
      medianPartWaitClaims: 5,
      medianRepairDays: null,
      medianRepairClaims: null,
    });
    // Ranking: the row with a repair median comes first.
    expect(models[0]?.id).toBe("modely");
    // Reasons: all claims share the fixture reason -> publishes with the
    // mixed per-claim samples (6 completed + 11 with part pairs).
    expect(stats.breakdowns?.reasons).toHaveLength(1);
    expect(stats.breakdowns?.reasons[0]?.id).toBe("accident-collision");
    expect(stats.breakdowns?.reasons[0]?.medianRepairDays).toBe(40);
    expect(stats.breakdowns?.reasons[0]?.medianRepairClaims).toBe(5); // round(6/5)*5
  });

  it("never publishes free-text reason or model identifiers", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) => ({
      ...claimWithPart(`o${i}`, "other", 25),
      reasonId: "other",
      reasonOther: i === 0 ? "Somchai's flood case near VIN XXX" : `custom reason ${i}`,
    }));
    const stats = computeStats(claims);
    const reasons = stats.breakdowns?.reasons ?? [];
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.id).toBe("other");
    const payload = JSON.stringify(stats);
    expect(payload).not.toContain("Somchai");
    expect(payload).not.toContain("custom reason");
  });

  it("ranks parts by median wait, longest first, with rounded claim counts", () => {
    const claims = [
      // bumper: 5 claims, waits 30,40,50,60,70 -> median 50
      ...Array.from({ length: 5 }, (_, i) => claimWithPart(`b${i}`, "bumper", 30 + i * 10)),
      // battery: 6 claims, waits 10,11,12,13,14,15 -> median 12.5 -> median() rounds to 13
      ...Array.from({ length: 6 }, (_, i) => claimWithPart(`t${i}`, "battery", 10 + i)),
    ];
    const stats = computeStats(claims);
    expect(stats.breakdowns).not.toBeNull();
    expect(stats.breakdowns?.partWait).toEqual([
      { partId: "bumper", medianWaitDays: 50, claims: 5 },
      { partId: "battery", medianWaitDays: 13, claims: 5 }, // round(6/5)*5 = 5
    ]);
  });

  it("counts each claim once per part, even with duplicate rows in one claim", () => {
    const base = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) =>
      claimWithPart(`b${i}`, "bumper", 20),
    );
    // One claim reports TWO bumper rows (10d + 30d): its single contribution
    // must be that claim's own median (20), not two weighted samples.
    const doubled = {
      ...base[0],
      parts: [
        { partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: "2026-01-11" },
        { partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: "2026-01-31" },
      ],
    };
    const stats = computeStats([doubled, ...base.slice(1)]);
    // All 5 claims at 20d -> median 20, sample exactly 5 distinct claims.
    expect(stats.breakdowns?.partWait).toEqual([{ partId: "bumper", medianWaitDays: 20, claims: 5 }]);
    expect(stats.summary.medianPartWaitSample).toBe(5);
  });

  it("never publishes free-text part identifiers", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) => {
      const row = claimWithPart(`o${i}`, "other", 25);
      return {
        ...row,
        parts: [
          {
            ...row.parts[0],
            partOther: i === 0 ? "VIN XYZ1234 windshield glass" : `custom thing ${i}`,
            partSku: i === 0 ? "1122334-45-A" : null,
          },
        ],
      };
    });
    const stats = computeStats(claims);
    const rows = stats.breakdowns?.partWait ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.partId).toBe("other");
    // The serialized payload must not carry ANY free-text or SKU content.
    expect(JSON.stringify(stats)).not.toContain("VIN");
    expect(JSON.stringify(stats)).not.toContain("custom thing");
    expect(JSON.stringify(stats)).not.toContain("1122334");
  });

  it("caps the ranking at MAX_PART_WAIT_ROWS", () => {
    const partIds = Array.from({ length: MAX_PART_WAIT_ROWS + 5 }, (_, i) => `part-${i}`);
    const claims = partIds.map((partId, i) =>
      Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, j) =>
        claimWithPart(`c-${i}-${j}`, partId, 10 + i),
      ),
    ).flat();
    const stats = computeStats(claims);
    expect(stats.breakdowns?.partWait).toHaveLength(MAX_PART_WAIT_ROWS);
    // Longest-wait parts survive the cap.
    expect(stats.breakdowns?.partWait?.[0]?.partId).toBe(`part-${partIds.length - 1}`);
  });

  it("excludes incomplete pairs from breakdown samples", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) => {
      if (i !== 0) return claimWithPart(`p${i}`, "bumper", 20);
      // First claim: order known, arrival unknown -> not a complete pair.
      return {
        ...claimWithPart(`p0`, "bumper", 20),
        parts: [{ partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: null }],
      };
    });
    const stats = computeStats(claims);
    // Only 4 complete pairs -> gate fails -> no rows (and the summary median
    // is withheld for the same reason).
    expect(stats.breakdowns).toBeNull();
    expect(stats.summary.medianPartWaitDays).toBeNull();
  });
});

describe("computeStats loaner insight (>=30d part-wait eligibility)", () => {
  /**
   * A claim with one complete order->arrival pair of `waitDays` days and the
   * given loaner answer (null = unanswered/"not sure").
   */
  function loanerClaim(id: string, waitDays: number, loaner: boolean | null): ClaimRow {
    return {
      ...makeClaimRow({ id, userId: `u-${id}`, loanerCar: loaner }),
      parts: [
        {
          partId: "bumper",
          partOther: null,
          orderedDate: "2026-01-01",
          arrivedDate: new Date(Date.UTC(2026, 0, 1 + waitDays)).toISOString().slice(0, 10),
        },
      ],
    };
  }

  it("is null under the answered-claims gate", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS - 1 }, (_, i) =>
      loanerClaim(`g${i}`, 40, i % 2 === 0),
    );
    const stats = computeStats(claims);
    expect(stats.summary.loanerYesShare).toBeNull();
    expect(stats.summary.loanerAnswered).toBeNull();
    expect(stats.summary.loanerYes).toBeNull();
  });

  it("publishes the answered-only share at the threshold (30d pair is eligible)", () => {
    // 6 eligible answered claims: 3 yes / 3 no -> 50%. One "not sure" claim
    // must stay out of BOTH numerator and denominator.
    const claims = [
      ...Array.from({ length: 3 }, (_, i) => loanerClaim(`y${i}`, 30, true)),
      ...Array.from({ length: 3 }, (_, i) => loanerClaim(`n${i}`, 45, false)),
      loanerClaim("u0", 60, null),
    ];
    const stats = computeStats(claims);
    expect(stats.summary.loanerYesShare).toBe(50);
    expect(stats.summary.loanerAnswered).toBe(5); // round(6/5)*5
    // 3 yes < 5: the yes-count itself stays gated (roundCount5) — the share
    // is the published insight, the small count is withheld.
    expect(stats.summary.loanerYes).toBeNull();
  });

  it("excludes 29-day waits and claims with no complete pair", () => {
    const claims = [
      ...Array.from({ length: 6 }, (_, i) => loanerClaim(`f${i}`, 40, true)), // eligible, all yes
      // 29-day pair: below the threshold -> NOT eligible despite an answer.
      loanerClaim("short", 29, false),
      // No complete pair: unmeasurable -> excluded from the denominator.
      {
        ...makeClaimRow({ id: "nopair", userId: "u-nopair", loanerCar: false }),
        parts: [{ partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: null }],
      },
    ];
    const stats = computeStats(claims);
    expect(stats.summary.loanerYesShare).toBe(100);
    expect(stats.summary.loanerAnswered).toBe(5); // round(6/5)*5 — the two excluded claims add nothing
    expect(stats.summary.loanerYes).toBe(5);
  });

  it("rounds the share to the nearest percent (1/5 -> 20)", () => {
    const claims = [
      loanerClaim("a", 30, true),
      loanerClaim("b", 31, false),
      loanerClaim("c", 32, false),
      ...Array.from({ length: 2 }, (_, i) => loanerClaim(`d${i}`, 33, false)),
    ];
    const stats = computeStats(claims);
    expect(stats.summary.loanerYesShare).toBe(20); // round(20) = 20
    expect(stats.summary.loanerAnswered).toBe(5);
    expect(stats.summary.loanerYes).toBeNull(); // 1 yes < 5: count gated
  });
});
