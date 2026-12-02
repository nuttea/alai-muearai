/**
 * Claim-form test additions kept apart from the route-lifecycle suite:
 * Tesla's expected arrival date per part, and the rule that the completion
 * date belongs to the claim page — a form PATCH that simply omits it must
 * never wipe a stored finish date.
 *
 * Plus the version precondition of the targeted part-date PATCH (#15): a
 * request replayed after signing in again carries the version its date was
 * recorded against, and a claim that changed since answers 409.
 *
 * Tags: tests, claims, expected-arrival, completion, validation, concurrency
 * Model: glm-5.3-flash (ZCode); part-date precondition glm-5.4 (ZCode, #15)
 * Related: src/worker/claims/schema.ts, src/worker/claims/service.ts,
 *          src/shared/api.ts (PartInput.expectedArrivalDate),
 *          src/client/components/ClaimForm.tsx (never sends completedDate),
 *          tests/worker/claims.concurrency.test.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import { USER_A, applyMigrations, callApi, loginAs, makeEnv, validClaim, type AuthedSession, type Env } from "./helpers";
import type { ClaimDTO, ClaimInput } from "../../src/shared/api";

describe("expectedArrivalDate (Tesla's estimated delivery) per part", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  interface CreateBody {
    claim?: ClaimDTO;
    error?: { code: string; message: string };
  }

  /** The body is read ONCE here (a Response body cannot be read twice). */
  async function create(overrides: Partial<ClaimInput>): Promise<{ res: Response; body: CreateBody }> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim(overrides),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    return { res, body: (await res.json()) as CreateBody };
  }

  it("round-trips, accepting BOTH a past (overdue) and a future estimate", async () => {
    // A past estimate is a legitimate state (the part is overdue), and an
    // estimate is expected to lie ahead — neither may be rejected as a date
    // error or forced through the "not in the future" rule.
    for (const expectedArrivalDate of ["2020-01-05", "2027-06-01"]) {
      const { res, body } = await create({
        parts: [{ partId: "battery", partOther: null, orderedDate: null, arrivedDate: null, expectedArrivalDate }],
      });
      expect(res.status).toBe(201);
      expect(body.claim?.parts[0]?.expectedArrivalDate).toBe(expectedArrivalDate);
    }
  });

  it("normalizes an absent value to null (legacy clients)", async () => {
    const { body } = await create({});
    expect(body.claim?.parts[0]?.expectedArrivalDate).toBeNull();
  });

  it("rejects a malformed expected date", async () => {
    const { res, body } = await create({
      parts: [
        { partId: "battery", partOther: null, orderedDate: null, arrivedDate: null, expectedArrivalDate: "Dec 8, 2026" },
      ],
    });
    expect(res.status).toBe(400);
    expect(body.error?.code).toBe("invalid_date");
  });

  it("does not change the wait: an expected date alone never counts as an arrival", async () => {
    const { body } = await create({
      parts: [{ partId: "battery", partOther: null, orderedDate: null, arrivedDate: null, expectedArrivalDate: "2026-01-20" }],
    });
    expect(body.claim?.parts[0]?.arrivedDate).toBeNull();
    expect(body.claim?.status).toBe("ongoing");
  });

  it("the targeted part PATCH sets and clears it, leaving the sibling alone", async () => {
    const created = (await create({
      parts: [
        { partId: "battery", partOther: null, orderedDate: null, arrivedDate: null },
        { partId: "wiring", partOther: null, orderedDate: null, arrivedDate: null },
      ],
    })).body.claim;
    expect(created).toBeDefined();
    const claim = created!;
    const patch = (body: unknown) =>
      callApi(env, "PATCH", `/api/claims/${claim.id}/parts/1`, {
        body,
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });

    const set = await patch({ expectedArrivalDate: "2026-12-08" });
    expect(set.status).toBe(200);
    let updated = ((await set.json()) as { claim: ClaimDTO }).claim;
    expect(updated.parts[1]?.expectedArrivalDate).toBe("2026-12-08");
    expect(updated.parts[0]?.expectedArrivalDate).toBeNull();

    const cleared = await patch({ expectedArrivalDate: null });
    expect(cleared.status).toBe(200);
    updated = ((await cleared.json()) as { claim: ClaimDTO }).claim;
    expect(updated.parts[1]?.expectedArrivalDate).toBeNull();
  });
});

describe("the targeted part-date PATCH carries a version precondition (#15)", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  async function createWithPart(): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ parts: [{ partId: "battery", partOther: null, orderedDate: null, arrivedDate: null }] }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  const patchPart = (claim: ClaimDTO, body: unknown) =>
    callApi(env, "PATCH", `/api/claims/${claim.id}/parts/${claim.parts[0]!.id}`, {
      body,
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });

  it("200 and a new version when the precondition matches the stored row", async () => {
    const claim = await createWithPart();
    const res = await patchPart(claim, { arrivedDate: "2026-11-30", expectedUpdatedAt: claim.updatedAt });
    expect(res.status).toBe(200);
    const updated = ((await res.json()) as { claim: ClaimDTO }).claim;
    expect(updated.parts[0]?.arrivedDate).toBe("2026-11-30");
    expect(updated.updatedAt > claim.updatedAt).toBe(true);
  });

  it("409 stale_claim and nothing written when the claim changed since", async () => {
    const claim = await createWithPart();
    // Another device records the arrival first (without a precondition).
    const first = await patchPart(claim, { arrivedDate: "2026-11-28" });
    expect(first.status).toBe(200);
    const stored = ((await first.json()) as { claim: ClaimDTO }).claim;

    // The replayed request: the date it was typed against the OLD version.
    const replay = await patchPart(claim, { arrivedDate: "2026-11-30", expectedUpdatedAt: claim.updatedAt });
    expect(replay.status).toBe(409);
    expect(((await replay.json()) as { error?: { code?: string } }).error?.code).toBe("stale_claim");

    // Refused, never merged: the first arrival is still what is stored.
    const after = await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: userA.cookies });
    const reloaded = ((await after.json()) as { claim: ClaimDTO }).claim;
    expect(reloaded.parts[0]?.arrivedDate).toBe("2026-11-28");
    expect(reloaded.updatedAt).toBe(stored.updatedAt);
  });

  it("still works without a precondition, and still refuses any other key", async () => {
    const claim = await createWithPart();
    expect((await patchPart(claim, { arrivedDate: "2026-11-30" })).status).toBe(200);
    const other = await patchPart(claim, { partId: "wiring" });
    expect(other.status).toBe(400);
    expect(((await other.json()) as { error?: { code?: string } }).error?.code).toBe("invalid_field");
  });
});

describe("the finish date belongs to the claim page, not the form", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  async function createClaim(): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  const patchClaim = async (id: string, body: unknown): Promise<ClaimDTO> => {
    const res = await callApi(env, "PATCH", `/api/claims/${id}`, {
      body,
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  };

  it("a form PATCH that omits completedDate keeps the stored finish date", async () => {
    const claim = await createClaim();
    await patchClaim(claim.id, { completedDate: "2026-02-01" });
    // The form sends every field EXCEPT completedDate (ClaimFormInput).
    const { completedDate: _omitted, ...formShaped } = validClaim();
    void _omitted;
    const after = await patchClaim(claim.id, { ...formShaped, notes: "edited in the form" });
    expect(after.completedDate).toBe("2026-02-01");
    expect(after.status).toBe("completed");
    expect(after.notes).toBe("edited in the form");
  });

  it("a new claim starts ongoing (no finish date is ever sent at creation)", async () => {
    const { completedDate: _omitted, ...formShaped } = validClaim();
    void _omitted;
    const res = await callApi(env, "POST", "/api/claims", {
      body: formShaped,
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const claim = ((await res.json()) as { claim: ClaimDTO }).claim;
    expect(claim.completedDate).toBeNull();
    expect(claim.status).toBe("ongoing");
  });

  it("the finish date can be cleared to reopen the repair", async () => {
    const claim = await createClaim();
    await patchClaim(claim.id, { completedDate: "2026-02-01" });
    const reopened = await patchClaim(claim.id, { completedDate: null });
    expect(reopened.completedDate).toBeNull();
    expect(reopened.status).toBe("ongoing");
  });
});
