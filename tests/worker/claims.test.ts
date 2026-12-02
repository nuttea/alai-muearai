/**
 * Route tests: claim CRUD, ownership isolation, CSRF gating, validation and
 * chronology rules (part order<=arrival, completion>=submission, no future
 * dates). Another user's claim must look exactly like a missing one (404).
 * Also covers the private partDescription/partSku fields: owner round-trip,
 * conservative identifier rejection (VIN-shaped, tracking-shaped) across
 * partSku AND the free-text partDescription/partOther — including OCR-style
 * labeled/spaced forms ("VIN: 5YJ 3E1 EA7 KF3 17642") — with no-false-positive
 * coverage for ordinary descriptions and generic SKUs, PATCH semantics, and
 * backward compatibility with rows stored before the fields existed.
 * Also covers the tri-state loanerCar field (migrations/0004_loaner_car.sql):
 * true/false/null round-trip through create/get/list/patch, strict
 * boolean-or-null validation (strings/numbers rejected, no truthy coercion),
 * absent-input normalization to null, patch preservation, and legacy rows
 * stored before the column existed reading as null (never as "no").
 * The delete test asserts the hard delete by row count (1 before, 0 after,
 * unchanged after refused CSRF and non-owner attempts); the metric-side
 * effect of a delete lives in tests/worker/acceptance.t1.test.ts.
 *
 * Tags: tests, claims, ownership, validation, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/claims/schema.ts, src/worker/claims/service.ts,
 *   tests/worker/helpers.ts, tests/worker/acceptance.t1.test.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  loginAs,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import type { ClaimDTO, ClaimInput } from "../../src/shared/api";

describe("claim lifecycle", () => {
  let env: Env;
  let userA: AuthedSession;
  let userB: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
    userB = await loginAs(env, USER_B);
  });

  async function createClaim(
    session: AuthedSession,
    claim: ClaimInput = validClaim(),
  ): Promise<Response> {
    return callApi(env, "POST", "/api/claims", {
      body: claim,
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
  }

  it("requires a session to create a claim", async () => {
    const res = await callApi(env, "POST", "/api/claims", { body: validClaim() });
    expect(res.status).toBe(401);
  });

  it("requires CSRF to create a claim", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: userA.cookies,
    });
    expect(res.status).toBe(403);
  });

  it("creates a claim and returns it as ongoing", async () => {
    const res = await createClaim(userA);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.id).toMatch(/^[0-9a-f]{24}$/);
    expect(body.claim.status).toBe("ongoing");
    expect(body.claim.model).toBe("model3");
    expect(body.claim.submittedDate).toBe("2026-01-12");
    expect(body.claim.completedDate).toBeNull();
  });

  it("creates a completed claim with status completed", async () => {
    const res = await createClaim(
      userA,
      validClaim({ completedDate: "2026-02-01" }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.status).toBe("completed");
  });

  it("lists only the owner's claims", async () => {
    await createClaim(userA, validClaim({ submittedDate: "2026-01-12" }));
    await createClaim(userA, validClaim({ submittedDate: "2026-02-12" }));
    await createClaim(userB);

    const resA = await callApi(env, "GET", "/api/claims", { cookies: userA.cookies });
    const listA = (await resA.json()) as { claims: ClaimDTO[] };
    expect(listA.claims).toHaveLength(2);
    // Membership is what matters; ORDER is spec-defined as
    // created_at DESC, id DESC. Two same-millisecond inserts tie on
    // created_at and their random ids decide, so asserting "index 0 is the
    // second insert" would be flaky. Instead assert the response exactly
    // matches the spec's total order:
    const specSorted = [...listA.claims].sort((a, b) =>
      a.createdAt !== b.createdAt
        ? a.createdAt < b.createdAt
          ? 1
          : -1
        : a.id < b.id
          ? 1
          : -1,
    );
    expect(listA.claims).toEqual(specSorted);
    expect(listA.claims.map((claim) => claim.submittedDate).sort()).toEqual([
      "2026-01-12",
      "2026-02-12",
    ]);

    const resB = await callApi(env, "GET", "/api/claims", { cookies: userB.cookies });
    const listB = (await resB.json()) as { claims: ClaimDTO[] };
    expect(listB.claims).toHaveLength(1);
  });

  it("hides other users' claims behind 404 (no existence leak)", async () => {
    const created = (await (await createClaim(userA)).json()) as { claim: ClaimDTO };
    const id = created.claim.id;

    const resGet = await callApi(env, "GET", `/api/claims/${id}`, { cookies: userB.cookies });
    expect(resGet.status).toBe(404);

    const resPatch = await callApi(env, "PATCH", `/api/claims/${id}`, {
      body: { completedDate: "2026-03-01" },
      cookies: userB.cookies,
      headers: { "X-CSRF-Token": userB.csrfToken },
    });
    expect(resPatch.status).toBe(404);

    const resDelete = await callApi(env, "DELETE", `/api/claims/${id}`, {
      cookies: userB.cookies,
      headers: { "X-CSRF-Token": userB.csrfToken },
    });
    expect(resDelete.status).toBe(404);

    const still = await callApi(env, "GET", `/api/claims/${id}`, { cookies: userA.cookies });
    expect(still.status).toBe(200);
  });

  it("patches dates as information arrives and recalculates status", async () => {
    const created = (await (await createClaim(userA)).json()) as { claim: ClaimDTO };
    const id = created.claim.id;

    const patch = await callApi(env, "PATCH", `/api/claims/${id}`, {
      body: {
        completedDate: "2026-03-01",
        parts: [
          {
            partId: "bumper",
            partOther: null,
            orderedDate: "2026-01-15",
            arrivedDate: "2026-02-20",
          },
        ],
      },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patch.status).toBe(200);
    const body = (await patch.json()) as { claim: ClaimDTO };
    expect(body.claim.status).toBe("completed");
    expect(body.claim.parts).toHaveLength(1);
    expect(body.claim.parts[0]?.arrivedDate).toBe("2026-02-20");
  });

  it("replaces the whole parts array on patch", async () => {
    const created = (await (
      await createClaim(userA, validClaim({
        parts: [
          { partId: "bumper", partOther: null, orderedDate: "2026-01-15", arrivedDate: null },
          { partId: "windshield", partOther: null, orderedDate: null, arrivedDate: null },
        ],
      }))
    ).json()) as { claim: ClaimDTO };

    const patch = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { parts: [
        { partId: "glass-roof", partOther: null, orderedDate: null, arrivedDate: null },
      ] },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    const body = (await patch.json()) as { claim: ClaimDTO };
    expect(body.claim.parts).toHaveLength(1);
    expect(body.claim.parts[0]?.partId).toBe("glass-roof");
  });

  it("rejects a patch whose merged state breaks chronology", async () => {
    const created = (await (await createClaim(userA)).json()) as { claim: ClaimDTO };
    const res = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { completedDate: "2025-12-01" }, // before stored submittedDate 2026-01-12
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_chronology",
    );
  });

  it("deletes permanently (row removed), owner only, CSRF required", async () => {
    const created = (await (await createClaim(userA)).json()) as { claim: ClaimDTO };
    const id = created.claim.id;

    // Row-count assertion: the claim is a real row before the delete.
    const countRow = async (): Promise<number> =>
      Number(
        (await env.DB.prepare(`SELECT COUNT(*) AS n FROM claims WHERE id = ?1`).bind(id).first("n")) ?? 0,
      );
    expect(await countRow()).toBe(1);

    const noCsrf = await callApi(env, "DELETE", `/api/claims/${id}`, {
      cookies: userA.cookies,
    });
    expect(noCsrf.status).toBe(403);
    expect(await countRow()).toBe(1); // refused deletes change nothing

    const notOwner = await callApi(env, "DELETE", `/api/claims/${id}`, {
      cookies: userB.cookies,
      headers: { "X-CSRF-Token": userB.csrfToken },
    });
    expect(notOwner.status).toBe(404);
    expect(await countRow()).toBe(1); // another member cannot remove it

    const res = await callApi(env, "DELETE", `/api/claims/${id}`, {
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(204);

    // Hard delete: the row is gone from the database, not flagged.
    expect(await countRow()).toBe(0);

    const gone = await callApi(env, "GET", `/api/claims/${id}`, { cookies: userA.cookies });
    expect(gone.status).toBe(404);
    const list = await callApi(env, "GET", "/api/claims", { cookies: userA.cookies });
    expect(((await list.json()) as { claims: ClaimDTO[] }).claims).toEqual([]);
    // Still gone after the owner's follow-up reads (no restore path).
    expect(await countRow()).toBe(0);
  });
});

describe("claim validation", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  function expectReject(claim: ClaimInput, code: string): () => Promise<void> {
    return async () => {
      const res = await callApi(env, "POST", "/api/claims", {
        body: claim,
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    };
  }

  it("rejects an unknown Tesla model",
    expectReject(validClaim({ model: "iphone13" as ClaimInput["model"] }), "invalid_model"));
  it("rejects an unknown province",
    expectReject(validClaim({ province: "wakanda" }), "invalid_province"));
  it("rejects an unknown reasonId",
    expectReject(validClaim({ reasonId: "meteor-strike" }), "invalid_reason"));
  it("accepts reasonId=other WITHOUT reasonOther (the detail text is optional now)", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ reasonId: "other", reasonOther: null }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { claim: ClaimDTO }).claim.reasonOther).toBeNull();
  });
  it("rejects reasonOther on a non-other reason", expectReject(validClaim({ reasonId: "vandalism", reasonOther: "text" }), "conflicting_field"));
  it("rejects both shopId and shopOther",
    expectReject(validClaim({ shopId: "shop-x", shopOther: "also text" }), "conflicting_field"));
  it("rejects a shopId that is not source-checked",
    expectReject(validClaim({ shopId: "shop-x", shopOther: null }), "invalid_shop"));
  it("rejects an empty parts array", expectReject(validClaim({ parts: [] }), "missing_field"));
  it("rejects an unknown partId",
    expectReject(validClaim({
      parts: [{ partId: "flux-capacitor", partOther: null, orderedDate: null, arrivedDate: null }],
    }), "invalid_part"));
  it("rejects partId=other without partOther", expectReject(validClaim({
    parts: [{ partId: "other", partOther: null, orderedDate: null, arrivedDate: null }],
  }), "missing_field"));
  it("rejects a part arriving before its order date", expectReject(validClaim({
    parts: [{ partId: "bumper", partOther: null, orderedDate: "2026-02-01", arrivedDate: "2026-01-15" }],
  }), "invalid_chronology"));
  it("rejects future dates", expectReject(validClaim({ submittedDate: "2030-06-01" }), "invalid_date"));
  it("rejects completion before submission", expectReject(validClaim({
    submittedDate: "2026-01-12",
    completedDate: "2026-01-01",
  }), "invalid_chronology"));
  it("rejects a missing submittedDate",
    expectReject(validClaim({ submittedDate: null as unknown as string }), "missing_field"));

  it("accepts honest nulls for unknown dates", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        incidentDate: null,
        completedDate: null,
        parts: [{ partId: "bumper", partOther: null, orderedDate: null, arrivedDate: null }],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[0]?.orderedDate).toBeNull();
    expect(body.claim.parts[0]?.arrivedDate).toBeNull();
  });
});

describe("private part description and SKU", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  async function createClaim(claim: ClaimInput = validClaim()): Promise<{ claim: ClaimDTO }> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: claim,
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { claim: ClaimDTO };
  }

  function expectReject(claim: ClaimInput, code: string): () => Promise<void> {
    return async () => {
      const res = await callApi(env, "POST", "/api/claims", {
        body: claim,
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    };
  }

  it("round-trips partDescription and partSku through create, get and list", async () => {
    const created = await createClaim(
      validClaim({
        parts: [
          {
            partId: "bumper",
            partOther: null,
            partDescription: "Rear bumper upper cover, cracked mount",
            partSku: "1494419-00-A",
            orderedDate: "2026-01-15",
            arrivedDate: null,
          },
        ],
      }),
    );
    expect(created.claim.parts[0]?.partDescription).toBe(
      "Rear bumper upper cover, cracked mount",
    );
    expect(created.claim.parts[0]?.partSku).toBe("1494419-00-A");

    const got = await callApi(env, "GET", `/api/claims/${created.claim.id}`, {
      cookies: userA.cookies,
    });
    const single = (await got.json()) as { claim: ClaimDTO };
    expect(single.claim.parts[0]?.partSku).toBe("1494419-00-A");

    const list = await callApi(env, "GET", "/api/claims", { cookies: userA.cookies });
    const all = (await list.json()) as { claims: ClaimDTO[] };
    expect(all.claims[0]?.parts[0]?.partDescription).toBe(
      "Rear bumper upper cover, cracked mount",
    );
  });

  it("normalizes absent private part fields to explicit nulls (legacy clients)", async () => {
    const created = await createClaim();
    expect(created.claim.parts[0]?.partDescription).toBeNull();
    expect(created.claim.parts[0]?.partSku).toBeNull();
  });

  it("rejects SKU-shaped VINs, case-insensitively and with separators stripped",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects lowercase VINs",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "5yj3e1ea7kf317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects VINs hidden with spaces and dashes",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "5YJ3-E1EA7-KF317-642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects labeled VINs pasted from OCR/shipping documents",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "VIN:5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects labeled tracking numbers pasted from OCR/shipping documents",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "Tracking:123456789012",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects word-split VINs inside private free-text descriptions",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: null,
        partDescription: "กันชนหลัง 5YJ 3E1 EA7 KF3 17642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects UPS-style tracking numbers",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "1Z999AA10123456784",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects long pure-digit tracking numbers",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "9400111899223197428490",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects VIN labels glued without separator in partSku (OCR drops spacing)",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "VIN5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects VIN labels hidden behind a generic prefix in partSku",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "SKU 5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));

  // --- OCR-style labeled/spaced identifiers in the FREE-TEXT part fields ---
  // partDescription and partOther hold prose, so they use the cautious scan:
  // labeled/bare identifier tokens are rejected with "sensitive_identifier"
  // while ordinary descriptions and generic SKUs keep passing.
  it("rejects lowercase labeled VINs in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "vin: 5yj3e1ea7kf317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects label-glued VINs in partDescription (OCR drops spacing)",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "VIN5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects chassis-labeled VINs in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "Chassis No. 5YJ3E1EA7KF317642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects bare VIN tokens embedded in partDescription prose",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "Panel refs 5YJ3E1EA7KF317642 doc",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects bare spaced VIN groups in partOther",
    expectReject(validClaim({
      parts: [{
        partId: "other", partOther: "5YJ 3E1 EA7 KF3 17642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects dashed VIN groups in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "5YJ3-E1EA7-KF317-642 scratched",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects carrier tracking numbers in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "FedEx tracking 7489 9102 8345",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects tracking labels in partOther",
    expectReject(validClaim({
      parts: [{
        partId: "other", partOther: "Tracking No: 123456789012",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects whole-value grouped tracking numbers in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "9400 1118 9922 3197 4284 90",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects a SLASH-fragmented labeled VIN in partDescription (OCR reads etch lines as slashes)",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "กันชน VIN: 5YJ/ 3E1/ EA7/ KF3/17642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects a bare slash-grouped VIN in partOther",
    expectReject(validClaim({
      parts: [{
        partId: "other", partOther: "5YJ/3E1/EA7/KF3/17642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("rejects a slash-grouped VIN as a whole-value partSku",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "5YJ/3E1/EA7/KF3/17642",
        orderedDate: null, arrivedDate: null,
      }],
    }), "invalid_sku"));
  it("rejects a slash-grouped tracking number in partDescription",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null,
        partDescription: "Tracking: 123/456/7890/12",
        orderedDate: null, arrivedDate: null,
      }],
    }), "sensitive_identifier"));
  it("end-to-end: the OCR import row the parser emits for the slash-VIN sample line is accepted", async () => {
    // parse.test.ts asserts the parser scrubs
    // "TP-4512 กันชน VIN: 5YJ/ 3E1/ EA7/ KF3/17642" down to exactly these
    // saved fields; here the same values go through the real API flow.
    const created = await createClaim(validClaim({
      parts: [{
        partId: "bumper",
        partOther: null,
        partDescription: "กันชน",
        partSku: "TP-4512",
        orderedDate: null, arrivedDate: null,
      }],
    }));
    expect(created.claim.parts[0]?.partSku).toBe("TP-4512");
    expect(created.claim.parts[0]?.partDescription).toBe("กันชน");
  });
  it("accepts ordinary slash-separated dates in a description (no tracking false positive)", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        parts: [{
          partId: "bumper", partOther: null,
          partDescription: "scratched 15/03/2025 replaced 20/03/2025",
          orderedDate: null, arrivedDate: null,
        }],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[0]?.partDescription).toBe(
      "scratched 15/03/2025 replaced 20/03/2025",
    );
  });
  it("rejects a sensitive partOther on PATCH (same invariant on every write)", async () => {
    const created = await createClaim();
    const res = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: {
        parts: [{
          partId: "other", partOther: "Tracking: 123456789012",
          orderedDate: null, arrivedDate: null,
        }],
      },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "sensitive_identifier",
    );
  });
  it("gives an actionable error naming the field and the fix", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        parts: [{
          partId: "bumper", partOther: null,
          partDescription: "VIN:5YJ3E1EA7KF317642",
          orderedDate: null, arrivedDate: null,
        }],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("sensitive_identifier");
    expect(body.error.message).toContain("parts[0].partDescription");
    expect(body.error.message).toMatch(/VIN/);
    expect(body.error.message).toMatch(/describe the part/i);
  });
  it("accepts ordinary part descriptions that merely look identifier-adjacent", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        parts: [
          {
            partId: "bumper", partOther: null,
            partDescription: "Oil filter housing cracked; replaced 06J115403C",
            orderedDate: null, arrivedDate: null,
          },
          {
            partId: "windshield", partOther: null,
            partDescription: "Tracking issues with supplier; new ETA 2026-02-01",
            orderedDate: null, arrivedDate: null,
          },
          {
            partId: "wheels-tires", partOther: null,
            partDescription: "bolt pattern 5x114 3, vinyl wrap peeled at the corner",
            orderedDate: null, arrivedDate: null,
          },
          {
            partId: "glass-roof", partOther: null,
            partDescription: "chassis mounted brackets replaced, floor mat set 123456",
            orderedDate: null, arrivedDate: null,
          },
        ],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.parts).toHaveLength(4);
    expect(body.claim.parts[2]?.partDescription).toBe(
      "bolt pattern 5x114 3, vinyl wrap peeled at the corner",
    );
  });
  it("accepts generic SKUs and ordinary partOther text untouched by the scan", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        parts: [
          {
            partId: "bumper", partOther: null,
            partDescription: "part no 1494419-00-A",
            partSku: "sku 6005913",
            orderedDate: null, arrivedDate: null,
          },
          {
            partId: "other", partOther: "aftermarket front lip kit",
            orderedDate: null, arrivedDate: null,
          },
        ],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[0]?.partSku).toBe("sku 6005913");
    expect(body.claim.parts[0]?.partDescription).toBe("part no 1494419-00-A");
    expect(body.claim.parts[1]?.partOther).toBe("aftermarket front lip kit");
  });
  it("rejects over-long SKUs",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partSku: "a".repeat(41),
        orderedDate: null, arrivedDate: null,
      }],
    }), "field_too_long"));
  it("rejects over-long part descriptions",
    expectReject(validClaim({
      parts: [{
        partId: "bumper", partOther: null, partDescription: "x".repeat(201),
        orderedDate: null, arrivedDate: null,
      }],
    }), "field_too_long"));

  it("accepts generic Tesla part numbers that are not VINs or tracking", async () => {
    const created = await createClaim(
      validClaim({
        parts: [
          {
            partId: "bumper",
            partOther: null,
            partDescription: null,
            partSku: "1494419-00-A",
            orderedDate: null,
            arrivedDate: null,
          },
          {
            partId: "windshield",
            partOther: null,
            partDescription: null,
            partSku: "112995100G",
            orderedDate: null,
            arrivedDate: null,
          },
          {
            partId: "wheels-tires",
            partOther: null,
            partDescription: null,
            partSku: "6005913",
            orderedDate: null,
            arrivedDate: null,
          },
        ],
      }),
    );
    expect(created.claim.parts.map((p) => p.partSku)).toEqual([
      "1494419-00-A",
      "112995100G",
      "6005913",
    ]);
  });

  it("replaces parts wholesale on patch, including the private fields", async () => {
    const created = await createClaim(
      validClaim({
        parts: [
          {
            partId: "bumper",
            partOther: null,
            partDescription: "old description",
            partSku: "1494419-00-A",
            orderedDate: null,
            arrivedDate: null,
          },
        ],
      }),
    );

    const patch = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: {
        parts: [
          {
            partId: "glass-roof",
            partOther: null,
            partDescription: "new glass panel",
            partSku: "1081725-00-B",
            orderedDate: null,
            arrivedDate: null,
          },
        ],
      },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patch.status).toBe(200);
    const body = (await patch.json()) as { claim: ClaimDTO };
    expect(body.claim.parts).toHaveLength(1);
    expect(body.claim.parts[0]?.partDescription).toBe("new glass panel");
    expect(body.claim.parts[0]?.partSku).toBe("1081725-00-B");
  });

  it("keeps stored private part fields on patches that do not touch parts", async () => {
    const created = await createClaim(
      validClaim({
        parts: [
          {
            partId: "bumper",
            partOther: null,
            partDescription: "kept description",
            partSku: "1494419-00-A",
            orderedDate: "2026-01-15",
            arrivedDate: null,
          },
        ],
      }),
    );

    const patch = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { completedDate: "2026-03-01" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patch.status).toBe(200);
    const body = (await patch.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[0]?.partDescription).toBe("kept description");
    expect(body.claim.parts[0]?.partSku).toBe("1494419-00-A");
  });

  it("backward-compatible: legacy rows without the new keys read as null and patch cleanly", async () => {
    // Direct row in the exact pre-field shape (parts JSON carries only the
    // four original keys), bypassing validation like a row written before
    // this feature shipped.
    const insert = await env.DB.prepare(
      `INSERT INTO claims
        (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
         incident_date, submitted_date, completed_date, parts_json, notes, hidden,
         created_at, updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)`,
    )
      .bind(
        "legacy0a1b2c3d4e5f60718293",
        userA.userId,
        "model3",
        "bangkok",
        null,
        "somewhere",
        "accident-collision",
        null,
        null,
        "2026-01-12",
        null,
        '[{"partId":"bumper","partOther":null,"orderedDate":"2026-01-15","arrivedDate":null}]',
        null,
        0,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      )
      .run();
    expect(Number(insert.meta?.changes ?? 0)).toBe(1);

    const got = await callApi(env, "GET", "/api/claims/legacy0a1b2c3d4e5f60718293", {
      cookies: userA.cookies,
    });
    expect(got.status).toBe(200);
    const body = (await got.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[0]?.partId).toBe("bumper");
    expect(body.claim.parts[0]?.partDescription).toBeNull();
    expect(body.claim.parts[0]?.partSku).toBeNull();

    const patch = await callApi(env, "PATCH", "/api/claims/legacy0a1b2c3d4e5f60718293", {
      body: { completedDate: "2026-03-01" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patch.status).toBe(200);
    const patched = (await patch.json()) as { claim: ClaimDTO };
    expect(patched.claim.status).toBe("completed");
    expect(patched.claim.parts[0]?.orderedDate).toBe("2026-01-15");
    expect(patched.claim.parts[0]?.partSku).toBeNull();
  });
});

describe("loaner car field", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  async function createClaim(claim: ClaimInput = validClaim()): Promise<{ claim: ClaimDTO }> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: claim,
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { claim: ClaimDTO };
  }

  function expectReject(overrides: Record<string, unknown>, code: string): () => Promise<void> {
    return async () => {
      const res = await callApi(env, "POST", "/api/claims", {
        body: { ...validClaim(), ...overrides },
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    };
  }

  it("round-trips true/false/null through create, get, list and patch", async () => {
    const created = await createClaim(validClaim({ loanerCar: true }));
    expect(created.claim.loanerCar).toBe(true);

    const got = await callApi(env, "GET", `/api/claims/${created.claim.id}`, {
      cookies: userA.cookies,
    });
    expect(((await got.json()) as { claim: ClaimDTO }).claim.loanerCar).toBe(true);

    const list = await callApi(env, "GET", "/api/claims", { cookies: userA.cookies });
    expect(((await list.json()) as { claims: ClaimDTO[] }).claims[0]?.loanerCar).toBe(true);

    const no = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { loanerCar: false },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(no.status).toBe(200);
    expect(((await no.json()) as { claim: ClaimDTO }).claim.loanerCar).toBe(false);

    // Back to unknown is a legitimate answer change, not an error.
    const unknown = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { loanerCar: null },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(unknown.status).toBe(200);
    expect(((await unknown.json()) as { claim: ClaimDTO }).claim.loanerCar).toBeNull();
  });

  it("normalizes an absent loanerCar to null on create (legacy clients)", async () => {
    const created = await createClaim();
    expect(created.claim.loanerCar).toBeNull();
  });

  it("keeps the stored answer on patches that do not mention loanerCar", async () => {
    const created = await createClaim(validClaim({ loanerCar: true }));
    const patched = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { completedDate: "2026-03-01" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { claim: ClaimDTO }).claim.loanerCar).toBe(true);
  });

  it("rejects string loanerCar (no truthy coercion)",
    expectReject({ loanerCar: "yes" }, "invalid_loaner_car"));
  it("rejects numeric loanerCar (0/1 are the storage encoding, not API values)",
    expectReject({ loanerCar: 1 }, "invalid_loaner_car"));
  it("rejects a bad loanerCar on PATCH too", async () => {
    const created = await createClaim();
    const res = await callApi(env, "PATCH", `/api/claims/${created.claim.id}`, {
      body: { loanerCar: "no" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_loaner_car",
    );
  });

  it("backward-compatible: rows stored before loaner_car existed read as null and patch cleanly", async () => {
    // Direct row in the exact pre-column shape (no loaner_car column in the
    // INSERT), bypassing validation like a row written before
    // migrations/0004_loaner_car.sql shipped.
    const insert = await env.DB.prepare(
      `INSERT INTO claims
        (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
         incident_date, submitted_date, completed_date, parts_json, notes, hidden,
         created_at, updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)`,
    )
      .bind(
        "loanerlegacy0a1b2c3d4e5f6",
        userA.userId,
        "model3",
        "bangkok",
        null,
        "somewhere",
        "accident-collision",
        null,
        null,
        "2026-01-12",
        null,
        '[{"partId":"bumper","partOther":null,"orderedDate":"2026-01-15","arrivedDate":null}]',
        null,
        0,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      )
      .run();
    expect(Number(insert.meta?.changes ?? 0)).toBe(1);

    const got = await callApi(env, "GET", "/api/claims/loanerlegacy0a1b2c3d4e5f6", {
      cookies: userA.cookies,
    });
    expect(got.status).toBe(200);
    const body = (await got.json()) as { claim: ClaimDTO };
    // Unknown, never silently read as "no".
    expect(body.claim.loanerCar).toBeNull();

    const patched = await callApi(env, "PATCH", "/api/claims/loanerlegacy0a1b2c3d4e5f6", {
      body: { loanerCar: false },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { claim: ClaimDTO }).claim.loanerCar).toBe(false);
  });
});

describe("optional province/shop (migration 0005)", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  it("accepts a claim with no province and no shop (both optional now)", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ province: null, shopId: null, shopOther: null }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.province).toBeNull();
    expect(body.claim.shopId).toBeNull();
    expect(body.claim.shopOther).toBeNull();
    // Round-trip: the stored row reads back with the same explicit nulls.
    const got = await callApi(env, "GET", `/api/claims/${body.claim.id}`, {
      cookies: userA.cookies,
    });
    expect(got.status).toBe(200);
    const read = (await got.json()) as { claim: ClaimDTO };
    expect(read.claim.province).toBeNull();
    expect(read.claim.shopOther).toBeNull();
  });

  it("still rejects an unknown province VALUE when one is provided", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ province: "wakanda" }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_province");
  });

  it("lets PATCH clear province to null", async () => {
    const created = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    const { claim } = (await created.json()) as { claim: ClaimDTO };
    const res = await callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      body: { province: null },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.province).toBeNull();
    // Model untouched by the partial patch.
    expect(body.claim.model).toBe("model3");
  });
});

describe("targeted part date PATCH /api/claims/:id/parts/:index", () => {
  let env: Env;
  let userA: AuthedSession;
  let userB: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
    userB = await loginAs(env, USER_B);
  });

  async function createTwoPartClaim(): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        parts: [
          { partId: "bumper", partOther: null, orderedDate: "2026-01-15", arrivedDate: null },
          { partId: "battery", partOther: null, orderedDate: "2026-01-20", arrivedDate: null },
        ],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  it("sets ONE part's arrival date and leaves the sibling untouched", async () => {
    const claim = await createTwoPartClaim();
    const res = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/1`, {
      body: { arrivedDate: "2026-02-20" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { claim: ClaimDTO };
    expect(body.claim.parts[1]?.arrivedDate).toBe("2026-02-20");
    expect(body.claim.parts[1]?.orderedDate).toBe("2026-01-20");
    // Sibling part is byte-identical to what was stored before.
    expect(body.claim.parts[0]?.arrivedDate).toBeNull();
    expect(body.claim.parts[0]?.orderedDate).toBe("2026-01-15");
    expect(body.claim.parts[0]?.partId).toBe("bumper");
  });

  it("can also update the order date, and rejects non-date keys", async () => {
    const claim = await createTwoPartClaim();
    const ok = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/0`, {
      body: { orderedDate: "2026-01-16" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(ok.status).toBe(200);
    expect((((await ok.json()) as { claim: ClaimDTO }).claim.parts[0])?.orderedDate).toBe("2026-01-16");

    const bad = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/0`, {
      body: { partId: "battery" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_field");
  });

  it("rejects a foreign claim and an out-of-range index with 404 (no leak)", async () => {
    const claim = await createTwoPartClaim();
    const foreign = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/0`, {
      body: { arrivedDate: "2026-02-01" },
      cookies: userB.cookies,
      headers: { "X-CSRF-Token": userB.csrfToken },
    });
    expect(foreign.status).toBe(404);

    const oob = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/9`, {
      body: { arrivedDate: "2026-02-01" },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(oob.status).toBe(404);
  });

  it("revalidates chronology on the merged part (arrival before order)", async () => {
    const claim = await createTwoPartClaim();
    const res = await callApi(env, "PATCH", `/api/claims/${claim.id}/parts/0`, {
      body: { arrivedDate: "2026-01-01" }, // before orderedDate 2026-01-15
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_chronology");
  });
});

describe("carUsable drivability field (migration 0006)", () => {
  let env: Env;
  let userA: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
  });

  it("round-trips every enum value and normalizes absent to null", async () => {
    for (const carUsable of ["drivable", "not_drivable", "parked_at_service"] as const) {
      const res = await callApi(env, "POST", "/api/claims", {
        body: validClaim({ carUsable }),
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });
      expect(res.status).toBe(201);
      const { claim } = (await res.json()) as { claim: ClaimDTO };
      expect(claim.carUsable).toBe(carUsable);
    }
    // Absent (legacy client) -> null, never "drivable".
    const legacy = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(((await legacy.json()) as { claim: ClaimDTO }).claim.carUsable).toBeNull();
  });

  it("rejects junk without coercion", async () => {
    for (const junk of ["yes", 1, true, "DRIVABLE"]) {
      const res = await callApi(env, "POST", "/api/claims", {
        body: validClaim({ carUsable: junk as ClaimInput["carUsable"] }),
        cookies: userA.cookies,
        headers: { "X-CSRF-Token": userA.csrfToken },
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_car_usable");
    }
  });

  it("PATCH can set and clear it", async () => {
    const created = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ carUsable: "parked_at_service" }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    const { claim } = (await created.json()) as { claim: ClaimDTO };
    const patch = await callApi(env, "PATCH", `/api/claims/${claim.id}`, {
      body: { carUsable: null },
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { claim: ClaimDTO }).claim.carUsable).toBeNull();
  });
});
