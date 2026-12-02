/**
 * Concurrent-edit hardening for claims: stable part ids (a part is addressed
 * by identity, not by its position in the array) and optimistic concurrency
 * on the whole-form edit (a stale editor is refused instead of silently
 * overwriting a change made elsewhere).
 *
 * Tags: tests, claims, concurrency, part-ids, stale-edit
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/claims/service.ts (withPartIds, expectedUpdatedAt,
 *          patchOwnPartDates), src/worker/claims/schema.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  loginAs,
  makeClaimRow,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import {
  getClaim,
  insertClaim,
  nextUpdatedAt,
  updateClaimRowIfUnchanged,
} from "../../src/worker/db";
import type { ClaimDTO, ClaimInput } from "../../src/shared/api";

const PART_ID = /^[0-9a-f]{8}$/;

function twoPartClaim(): ClaimInput {
  return validClaim({
    parts: [
      { partId: "battery", partOther: null, orderedDate: null, arrivedDate: null },
      { partId: "wiring", partOther: null, orderedDate: null, arrivedDate: null },
    ],
  });
}

describe("stable part ids", () => {
  let env: Env;
  let a: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    a = await loginAs(env, USER_A);
  });

  async function create(body: ClaimInput = twoPartClaim()): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body,
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  const patchPart = (claimId: string, key: string, body: unknown, session: AuthedSession = a) =>
    callApi(env, "PATCH", `/api/claims/${claimId}/parts/${key}`, {
      body,
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });

  it("assigns every part a unique well-formed id on create", async () => {
    const claim = await create();
    const ids = claim.parts.map((p) => p.id);
    for (const id of ids) expect(id).toMatch(PART_ID);
    expect(new Set(ids).size).toBe(2);
  });

  it("keeps ids across a whole-form edit and gives new parts fresh ones", async () => {
    const claim = await create();
    const [first, second] = claim.parts;
    const { completedDate: _omit, ...formShaped } = claim;
    void _omit;
    const res = await callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      // The form sends back exactly what it loaded, plus one new part.
      body: {
        ...formShaped,
        parts: [
          { ...second, id: second?.id },
          { ...first, id: first?.id },
          { partId: "bumper", partOther: null, orderedDate: null, arrivedDate: null },
        ],
      },
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    expect(res.status).toBe(200);
    const saved = ((await res.json()) as { claim: ClaimDTO }).claim;
    expect(saved.parts.map((p) => p.id)).toEqual([second?.id, first?.id, expect.stringMatching(PART_ID)]);
  });

  it("addresses a part by id even after the array was reordered", async () => {
    const claim = await create();
    const wiring = claim.parts[1]!;
    // Another tab reorders the parts (battery moves to the end).
    const { completedDate: _omit, ...formShaped } = claim;
    void _omit;
    await callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      body: { ...formShaped, parts: [claim.parts[1]!, claim.parts[0]!] },
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    // This tab still holds the OLD layout (wiring at index 1, which is now
    // the battery). By id the arrival lands on the right part…
    const byId = await patchPart(claim.id, wiring.id!, { arrivedDate: "2026-02-01" });
    expect(byId.status).toBe(200);
    const byIdClaim = ((await byId.json()) as { claim: ClaimDTO }).claim;
    expect(byIdClaim.parts.find((p) => p.id === wiring.id)?.arrivedDate).toBe("2026-02-01");
    expect(byIdClaim.parts.find((p) => p.partId === "battery")?.arrivedDate).toBeNull();
  });

  it("still accepts a numeric index for rows saved before ids existed", async () => {
    // A legacy row: parts carry no id at all.
    await insertClaim(env.DB, {
      ...makeClaimRow({ id: "legacy-claim", userId: a.userId }),
      parts: [
        { partId: "battery", partOther: null, orderedDate: "2026-01-05", arrivedDate: null },
      ],
    });
    const res = await patchPart("legacy-claim", "0", { arrivedDate: "2026-02-05" });
    expect(res.status).toBe(200);
    const saved = ((await res.json()) as { claim: ClaimDTO }).claim;
    expect(saved.parts[0]?.arrivedDate).toBe("2026-02-05");
  });

  it("a part id that does not exist is a 404, and another owner's claim stays invisible", async () => {
    const claim = await create();
    expect((await patchPart(claim.id, "deadbeef", { arrivedDate: "2026-02-01" })).status).toBe(404);
    const b = await loginAs(env, USER_B);
    expect((await patchPart(claim.id, claim.parts[0]!.id!, { arrivedDate: "2026-02-01" }, b)).status).toBe(404);
  });

  it("drops a client-supplied id that is not well formed, or duplicated", async () => {
    const claim = await create(
      validClaim({
        parts: [
          { id: "'; DROP TABLE users;--", partId: "battery", partOther: null, orderedDate: null, arrivedDate: null },
          { id: "12345678", partId: "wiring", partOther: null, orderedDate: null, arrivedDate: null },
          { id: "12345678", partId: "bumper", partOther: null, orderedDate: null, arrivedDate: null },
        ],
      }),
    );
    const ids = claim.parts.map((p) => p.id!);
    expect(ids[0]).toMatch(PART_ID); // junk replaced
    expect(ids[1]).toBe("12345678"); // well-formed, first occurrence kept
    expect(ids[2]).toMatch(PART_ID);
    expect(new Set(ids).size).toBe(3); // the duplicate got its own id
  });
});

describe("stale whole-form edits are refused (expectedUpdatedAt)", () => {
  let env: Env;
  let a: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    a = await loginAs(env, USER_A);
  });

  async function create(): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: twoPartClaim(),
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  const formPatch = (claim: ClaimDTO, expectedUpdatedAt: string) =>
    callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      body: { ...twoPartClaim(), notes: "edited in the form", expectedUpdatedAt },
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });

  it("refuses an edit built on an outdated copy of the claim", async () => {
    const claim = await create();
    // Someone else (another tab) marks a part arrived AFTER the form loaded.
    await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/${claim.parts[0]!.id}`, {
      body: { arrivedDate: "2026-02-01" },
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    // The form still submits the claim as IT loaded it (no arrival date).
    const res = await formPatch(claim, claim.updatedAt);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("stale_claim");
    // The other tab's change survived untouched.
    const current = (await (await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: a.cookies })).json()) as {
      claim: ClaimDTO;
    };
    expect(current.claim.parts[0]?.arrivedDate).toBe("2026-02-01");
    expect(current.claim.notes).toBeNull();
  });

  it("accepts an edit built on the current copy, and one that sends no precondition", async () => {
    const claim = await create();
    const fresh = (await (await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: a.cookies })).json()) as {
      claim: ClaimDTO;
    };
    expect((await formPatch(fresh.claim, fresh.claim.updatedAt)).status).toBe(200);

    const res = await callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      body: { notes: "no precondition" },
      cookies: a.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    expect(res.status).toBe(200);
  });

  // Third review (Brief A P1): the stale check used to be SELECT-then-UPDATE
  // and compared millisecond stamps that two fast writes could SHARE, so a
  // stale edit was accepted (seen as a flaky 409-vs-200 in CI).
  it("gives every write a strictly newer version stamp, even two in one millisecond", async () => {
    const claim = await create();
    const first = (await formPatch(claim, undefined as unknown as string)).status;
    expect(first).toBe(200);
    const after1 = ((await (await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: a.cookies })).json()) as {
      claim: ClaimDTO;
    }).claim;
    expect(after1.updatedAt > claim.updatedAt).toBe(true);
    expect(nextUpdatedAt("2999-01-01T00:00:00.000Z")).toBe("2999-01-01T00:00:00.001Z");
  });

  it("refuses a write whose version was superseded, even by a same-millisecond edit", async () => {
    const claim = await create();
    await formPatch(claim, undefined as unknown as string);
    await formPatch(claim, undefined as unknown as string);
    const res = await formPatch(claim, claim.updatedAt);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("stale_claim");
  });

  it("the compare-and-swap itself writes nothing when the version moved", async () => {
    const claim = await create();
    await formPatch(claim, undefined as unknown as string); // the version moves on
    const current = (await getClaim(env.DB, claim.id))!;
    const written = await updateClaimRowIfUnchanged(env.DB, { ...current, notes: "should not land" }, claim.updatedAt);
    expect(written).toBe(false);
    // Unchanged: still what the earlier edit saved, not "should not land".
    expect((await getClaim(env.DB, claim.id))!.notes).toBe("edited in the form");
  });
});
