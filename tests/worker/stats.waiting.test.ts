/**
 * Wait clock, shortage board and kept-or-slipped tests for computeStats.
 *
 * The wait clock (GLOSSARY "Part wait") starts at a part's own order date
 * when given, otherwise at the claim start — Tesla's claim screen shows no
 * per-part order date. The shortage board answers the product's core
 * question (which part, how long, how many cases RIGHT NOW) and shares every
 * privacy gate with the other breakdowns: >= 5 distinct claims, medians
 * only, rounded counts, canonical part ids only.
 *
 * Tags: tests, stats, privacy, wait-clock, shortage-board
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/stats/aggregate.ts, GLOSSARY.md, tests/worker/stats.test.ts
 */

import { describe, expect, it } from "vitest";
import { makeClaimRow } from "./helpers";
import {
  MAX_PART_WAIT_ROWS,
  MIN_DISTINCT_CLAIMS,
  computeStats,
  emptyStats,
} from "../../src/worker/stats/aggregate";
import type { ClaimRow } from "../../src/worker/db";

/** Fixed "now" — computeStats takes it as a parameter so nothing depends on the wall clock. */
const TODAY = "2026-11-29";

interface PartDates {
  orderedDate?: string | null;
  arrivedDate?: string | null;
  expectedArrivalDate?: string | null;
}

function part(partId: string, dates: PartDates = {}): ClaimRow["parts"][number] {
  return {
    partId,
    partOther: null,
    orderedDate: dates.orderedDate ?? null,
    arrivedDate: dates.arrivedDate ?? null,
    expectedArrivalDate: dates.expectedArrivalDate ?? null,
  };
}

function claim(id: string, parts: ClaimRow["parts"], overrides: Partial<ClaimRow> = {}): ClaimRow {
  return { ...makeClaimRow({ id, userId: `u-${id}` }), parts, ...overrides };
}

/** An ongoing claim, opened `submittedDate`, waiting on one part. */
function waitingClaim(
  id: string,
  submittedDate: string,
  expected: string | null = null,
  partId = "bumper",
): ClaimRow {
  return claim(id, [part(partId, { expectedArrivalDate: expected })], { submittedDate });
}

describe("Part wait clock (claim start unless the part has an order date)", () => {
  it("counts a part's wait from the claim start when it has no order date", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) =>
      claim(`w${i}`, [part("bumper", { arrivedDate: "2026-01-31" })], { submittedDate: "2026-01-01" }),
    );
    const stats = computeStats(claims, TODAY);
    expect(stats.summary.medianPartWaitDays).toBe(30);
    expect(stats.summary.medianPartWaitSample).toBe(MIN_DISTINCT_CLAIMS);
    expect(stats.breakdowns?.partWait).toEqual([{ partId: "bumper", medianWaitDays: 30, claims: 5 }]);
  });

  it("a part's own order date overrides the claim start", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) =>
      claim(`o${i}`, [part("bumper", { orderedDate: "2026-01-11", arrivedDate: "2026-01-31" })], {
        submittedDate: "2026-01-01",
      }),
    );
    expect(computeStats(claims, TODAY).summary.medianPartWaitDays).toBe(20);
  });

  it("an arrival before the clock start is not a sample — never zero", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) =>
      claim(`x${i}`, [part("bumper", { arrivedDate: "2025-12-31" })], { submittedDate: "2026-01-01" }),
    );
    const stats = computeStats(claims, TODAY);
    expect(stats.summary.medianPartWaitDays).toBeNull();
    expect(stats.breakdowns?.partWait ?? []).toHaveLength(0);
  });

  it("a stored part with no expectedArrivalDate key at all is read as unknown", () => {
    // Parts saved before the field existed carry no key: stats must not crash
    // or invent a value.
    const legacy = { partId: "bumper", partOther: null, orderedDate: null, arrivedDate: "2026-01-31" };
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) =>
      claim(`l${i}`, [legacy], { submittedDate: "2026-01-01" }),
    );
    const stats = computeStats(claims, TODAY);
    expect(stats.summary.expectedKeptShare).toBeNull();
    expect(stats.summary.medianPartWaitDays).toBe(30);
  });
});

describe("shortage board (parts owners are still waiting for)", () => {
  it("withholds a part under 5 waiting claims", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS - 1 }, (_, i) => waitingClaim(`g${i}`, "2026-11-01"));
    expect(computeStats(claims, TODAY).breakdowns?.waiting ?? []).toHaveLength(0);
  });

  it("publishes the median days waited so far and the rounded case count", () => {
    const claims = [
      waitingClaim("a", "2026-11-01"), // 28 days
      waitingClaim("b", "2026-11-10"), // 19
      waitingClaim("c", "2026-11-15"), // 14
      waitingClaim("d", "2026-11-20"), // 9
      waitingClaim("e", "2026-11-25"), // 4
    ];
    const stats = computeStats(claims, TODAY);
    expect(stats.breakdowns?.waiting).toEqual([
      { partId: "bumper", waitingClaims: 5, medianWaitingDays: 14, pastExpectedShare: null },
    ]);
  });

  it("is measured against the supplied today, not the wall clock", () => {
    const claims = Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, i) => waitingClaim(`t${i}`, "2026-11-01"));
    expect(computeStats(claims, "2026-11-29").breakdowns?.waiting[0]?.medianWaitingDays).toBe(28);
    expect(computeStats(claims, "2026-12-01").breakdowns?.waiting[0]?.medianWaitingDays).toBe(30);
  });

  it("counts each claim once, by its longest-running wait for that part", () => {
    const claims = [
      // Two waiting bumpers in ONE claim (ordered 10 and 6 days in): the
      // claim contributes a single sample — its longest wait.
      claim("multi", [
        part("bumper", { orderedDate: "2026-11-10" }),
        part("bumper", { orderedDate: "2026-11-23" }),
      ], { submittedDate: "2026-11-25" }),
      ...Array.from({ length: 4 }, (_, i) => waitingClaim(`s${i}`, "2026-11-01")),
    ];
    const row = computeStats(claims, TODAY).breakdowns?.waiting[0];
    // Samples: 19 (multi, longest) and 28 ×4 -> median 28, FIVE claims not six.
    expect(row?.medianWaitingDays).toBe(28);
    expect(row?.waitingClaims).toBe(5);
  });

  it("excludes parts that arrived and repairs that are finished", () => {
    const claims = [
      waitingClaim("a", "2026-11-01"),
      waitingClaim("b", "2026-11-01"),
      waitingClaim("c", "2026-11-01"),
      waitingClaim("d", "2026-11-01"),
      waitingClaim("e", "2026-11-01"),
      // Arrived: no longer waiting.
      claim("arrived", [part("bumper", { arrivedDate: "2026-11-20" })], { submittedDate: "2026-11-01" }),
      // Repair finished with the arrival never recorded: not waiting either —
      // a finished repair has no waiting parts.
      claim("done", [part("bumper")], { submittedDate: "2026-11-01", completedDate: "2026-11-25" }),
    ];
    // Only the five genuinely waiting claims count (6 would round to 5 too,
    // so also prove the exclusion through the median: all are 28 days).
    const rows = computeStats(claims, TODAY).breakdowns?.waiting ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.waitingClaims).toBe(5);
    expect(rows[0]?.medianWaitingDays).toBe(28);
    // Drop one waiting claim and the two excluded ones bring nothing back:
    // 4 waiting -> under the gate.
    expect(computeStats(claims.slice(1), TODAY).breakdowns?.waiting ?? []).toHaveLength(0);
  });

  it("pastExpectedShare needs 5 waiting claims that actually have a Tesla date", () => {
    const base = [
      waitingClaim("a", "2026-11-01", "2026-11-20"), // past due
      waitingClaim("b", "2026-11-01", "2026-11-15"), // past due
      waitingClaim("c", "2026-11-01", "2026-11-25"), // past due
      waitingClaim("d", "2026-11-01", "2026-12-15"), // still ahead
      waitingClaim("e", "2026-11-01", null), // no date given
    ];
    // Only 4 of 5 carry a date: the share is withheld, not guessed.
    expect(computeStats(base, TODAY).breakdowns?.waiting[0]?.pastExpectedShare).toBeNull();

    const allDated = base.map((c, i) =>
      i === 4 ? waitingClaim("e", "2026-11-01", "2026-12-20") : c,
    );
    expect(computeStats(allDated, TODAY).breakdowns?.waiting[0]?.pastExpectedShare).toBe(60);

    // A Tesla date equal to today is not yet past due.
    const dueToday = allDated.map((c, i) => (i < 2 ? waitingClaim(c.id, "2026-11-01", TODAY) : c));
    expect(computeStats(dueToday, TODAY).breakdowns?.waiting[0]?.pastExpectedShare).toBe(20);
  });

  it("ranks the longest waits first and caps the board at 10 parts", () => {
    const partIds = Array.from({ length: MAX_PART_WAIT_ROWS + 3 }, (_, i) => `part-${i}`);
    // Every part has 5 waiting claims. The LAST part is the slow one — if
    // sorting were broken it would simply fall off the end of the cap.
    const slowId = partIds[partIds.length - 1]!;
    const claims = partIds.flatMap((partId, i) =>
      Array.from({ length: MIN_DISTINCT_CLAIMS }, (_, j) =>
        waitingClaim(`c-${i}-${j}`, partId === slowId ? "2026-08-01" : "2026-11-01", null, partId),
      ),
    );
    const rows = computeStats(claims, TODAY).breakdowns?.waiting ?? [];
    expect(rows).toHaveLength(MAX_PART_WAIT_ROWS);
    expect(rows[0]).toEqual({
      partId: slowId,
      waitingClaims: MIN_DISTINCT_CLAIMS,
      medianWaitingDays: 120,
      pastExpectedShare: null,
    });
    // The nine remaining slots go to the first nine 28-day parts, in order.
    expect(rows.slice(1).map((r) => r.partId)).toEqual(partIds.slice(0, MAX_PART_WAIT_ROWS - 1));
    for (const row of rows) {
      expect(row.waitingClaims).toBe(MIN_DISTINCT_CLAIMS);
      expect(row.medianWaitingDays).toBe(row.partId === slowId ? 120 : 28);
    }
  });

  it("is absent from the disabled (empty) stats response", () => {
    expect(emptyStats().breakdowns).toBeNull();
  });
});

describe("kept or slipped against Tesla's expected date", () => {
  const arrived = (id: string, expected: string | null, actual: string): ClaimRow =>
    claim(id, [part("battery", { orderedDate: "2026-11-01", arrivedDate: actual, expectedArrivalDate: expected })], {
      submittedDate: "2026-11-01",
    });

  it("is withheld under 5 distinct claims", () => {
    const claims = [
      arrived("a", "2026-11-10", "2026-11-07"),
      arrived("b", "2026-11-10", "2026-11-10"),
      arrived("c", "2026-11-10", "2026-11-12"),
      arrived("d", "2026-11-10", "2026-11-19"),
    ];
    const stats = computeStats(claims, TODAY);
    expect(stats.summary.expectedKeptShare).toBeNull();
    expect(stats.summary.medianSlipDays).toBeNull();
  });

  it("publishes the on-time share and the median slip (0 = on the day)", () => {
    const claims = [
      arrived("a", "2026-11-10", "2026-11-07"), // 3 days early
      arrived("b", "2026-11-10", "2026-11-10"), // on the day
      arrived("c", "2026-11-10", "2026-11-12"), // 2 days late
      arrived("d", "2026-11-10", "2026-11-19"), // 9 days late
      arrived("e", "2026-11-15", "2026-11-11"), // 4 days early
    ];
    const stats = computeStats(claims, TODAY);
    expect(stats.summary.expectedKeptShare).toBe(60); // 3 of 5 on time
    expect(stats.summary.medianSlipDays).toBe(0); // median of -4, -3, 0, 2, 9
  });

  it("counts only parts with BOTH a Tesla date and an actual arrival", () => {
    const claims = [
      arrived("a", "2026-11-10", "2026-11-12"),
      arrived("b", "2026-11-10", "2026-11-12"),
      arrived("c", "2026-11-10", "2026-11-12"),
      // Arrived, but Tesla gave no date.
      arrived("d", null, "2026-11-12"),
      // Still waiting with a Tesla date: nothing to compare yet.
      claim("e", [part("battery", { expectedArrivalDate: "2026-11-10" })], { submittedDate: "2026-11-01" }),
    ];
    expect(computeStats(claims, TODAY).summary.expectedKeptShare).toBeNull();
  });
});
