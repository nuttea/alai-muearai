/**
 * Cost-of-no-car estimate tests: eligibility (carUsable + loaner), window
 * math (earliest order → latest arrival or today), one-day floor, and the
 * per-day rate product.
 *
 * Tags: tests, cost-estimate, claims
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/costEstimate.ts
 */

import { describe, expect, it } from "vitest";
import { REPLACEMENT_TRANSPORT_PER_DAY_THB, estimateImmobilization } from "../../src/client/costEstimate";
import type { ClaimDTO } from "../../src/shared/api";

function claim(overrides: Partial<ClaimDTO> = {}): ClaimDTO {
  return {
    id: "c1",
    model: "modely",
    province: null,
    shopId: null,
    shopOther: null,
    reasonId: "water-damage",
    reasonOther: null,
    incidentDate: null,
    submittedDate: "2026-11-07",
    completedDate: null,
    loanerCar: false,
    carUsable: "parked_at_service",
    status: "ongoing",
    createdAt: "2026-11-07T00:00:00.000Z",
    updatedAt: "2026-11-07T00:00:00.000Z",
    isHidden: false,
    parts: [
      { partId: "battery", partOther: null, partDescription: null, partSku: null, orderedDate: "2026-11-10", arrivedDate: null },
    ],
    notes: null,
    ...overrides,
  } as ClaimDTO;
}

describe("estimateImmobilization", () => {
  it("is null unless the car was actually immobilized", () => {
    expect(estimateImmobilization(claim({ carUsable: null }))).toBeNull();
    expect(estimateImmobilization(claim({ carUsable: "drivable" }))).toBeNull();
  });

  it("needs an EXPLICIT 'no loaner' — a loaner or an unanswered question gives no estimate", () => {
    expect(estimateImmobilization(claim({ loanerCar: true }))).toBeNull()
    // Unanswered is not "no": the claim page asks instead of guessing.
    expect(estimateImmobilization(claim({ loanerCar: null }))).toBeNull()
    expect(estimateImmobilization(claim({ loanerCar: false }), "2026-11-21")).not.toBeNull()
  })

  it("counts from the earliest order date to today while parts are outstanding", () => {
    // Order 2026-11-10, still outstanding, today 2026-11-21 -> 11 days.
    const est = estimateImmobilization(claim(), "2026-11-21");
    expect(est).toEqual({
      days: 11,
      totalThb: 11 * REPLACEMENT_TRANSPORT_PER_DAY_THB,
      ongoing: true,
      windowStart: "2026-11-10",
      windowEnd: "2026-11-21",
    });
  });

  it("ends at the latest arrival when every part has arrived", () => {
    const est = estimateImmobilization(
      claim({
        parts: [
          { partId: "battery", partOther: null, partDescription: null, partSku: null, orderedDate: "2026-11-10", arrivedDate: "2026-12-05" },
          { partId: "wiring", partOther: null, partDescription: null, partSku: null, orderedDate: "2026-11-12", arrivedDate: "2026-11-25" },
        ],
      }),
      "2027-01-01",
    );
    expect(est?.ongoing).toBe(false);
    expect(est?.windowStart).toBe("2026-11-10"); // earliest order wins
    expect(est?.windowEnd).toBe("2026-12-05"); // latest arrival wins
    expect(est?.days).toBe(25);
    expect(est?.totalThb).toBe(25 * REPLACEMENT_TRANSPORT_PER_DAY_THB);
  });

  it("falls back to the claim-opened date when no order date is known", () => {
    const est = estimateImmobilization(
      claim({ parts: [{ partId: "battery", partOther: null, partDescription: null, partSku: null, orderedDate: null, arrivedDate: null }] }),
      "2026-11-17",
    );
    expect(est?.windowStart).toBe("2026-11-07"); // submittedDate
    expect(est?.days).toBe(10);
    expect(est?.ongoing).toBe(true);
  });

  it("never returns zero days (same-day window floors at 1)", () => {
    const est = estimateImmobilization(
      claim({
        parts: [{ partId: "bumper", partOther: null, partDescription: null, partSku: null, orderedDate: "2026-11-10", arrivedDate: "2026-11-10" }],
      }),
      "2026-11-21",
    );
    expect(est?.days).toBe(1);
    expect(est?.totalThb).toBe(REPLACEMENT_TRANSPORT_PER_DAY_THB);
  });

  it("stops at the repair completion when an arrival was never recorded", () => {
    // Regression: a FINISHED repair used to keep counting to today forever,
    // because the open arrival date looked like the car was still in the shop.
    const est = estimateImmobilization(claim({ completedDate: "2026-11-21" }), "2026-12-15");
    expect(est).toEqual({
      days: 11, // 10 Nov -> 21 Nov, not -> 15 Dec
      totalThb: 11 * REPLACEMENT_TRANSPORT_PER_DAY_THB,
      ongoing: false,
      windowStart: "2026-11-10",
      windowEnd: "2026-11-21",
    });
  });

  it("the same unfinished repair keeps running to today", () => {
    const est = estimateImmobilization(claim({ completedDate: null }), "2026-12-15");
    expect(est?.days).toBe(35);
    expect(est?.ongoing).toBe(true);
    expect(est?.windowEnd).toBe("2026-12-15");
  });

  it("never reports a finished or fully-arrived repair as ongoing", () => {
    // Finished two days after the order: the window is exactly those days.
    const finishedEarly = estimateImmobilization(claim({ completedDate: "2026-11-12" }), "2026-12-15");
    expect(finishedEarly?.days).toBe(2);
    expect(finishedEarly?.ongoing).toBe(false);
    // Contradictory data (completion recorded before the order date) is
    // clamped to one day — never negative.
    const contradictory = estimateImmobilization(claim({ completedDate: "2026-11-05" }), "2026-12-15");
    expect(contradictory?.days).toBe(1);
    expect(contradictory?.ongoing).toBe(false);
    const allArrived = estimateImmobilization(
      claim({
        parts: [{ partId: "battery", partOther: null, partDescription: null, partSku: null, orderedDate: "2026-11-10", arrivedDate: "2026-11-18" }],
      }),
      "2026-12-15",
    );
    expect(allArrived?.days).toBe(8);
    expect(allArrived?.ongoing).toBe(false);
  });
});
