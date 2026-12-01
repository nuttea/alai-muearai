/**
 * Route comparisons use computeStats' own clock (the default), exactly like
 * the /api/stats route: a fixed date here matched the route only until the
 * calendar moved on and the waiting board grew by a day.
 *
 * T1–T4 acceptance-closing tests: the end-to-end contracts the per-suite
 * tests did not yet pin down, all driven through the real Worker handler
 * and real SQL (in-memory SQLite).
 *
 *  - a permanent delete removes the row AND drops it from every published
 *    metric at once (computeStats and the STATS_ENABLED route agree);
 *  - an "other / not sure" shop claim feeds the model + reason metrics while
 *    its free text (shop, reason, part name, description, SKU) reaches
 *    nothing public;
 *  - the public-endpoint contract: which unauthenticated routes exist, that
 *    every other /api path refuses a visitor, and that no public body
 *    carries claim rows, owner identifiers, emails or private free text;
 *  - setting completedDate on an ongoing claim through PATCH moves it from
 *    the ongoing figures into the repair-duration median.
 *
 * Tags: tests, acceptance, stats, privacy, claims, public-contract
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/stats/aggregate.ts, src/worker/app.ts (router),
 *   src/worker/db.ts (listVisibleClaims), tests/worker/stats.test.ts,
 *   tests/worker/claims.test.ts, docs/api.md, docs/decisions.md
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  CSRF_COOKIE,
  USER_A,
  applyMigrations,
  callApi,
  cookiesOf,
  createGuest,
  loginAs,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
  type GuestSession,
} from "./helpers";
import { computeStats } from "../../src/worker/stats/aggregate";
import { listVisibleClaims } from "../../src/worker/db";
import type { ClaimDTO, ClaimInput, StatsResponse } from "../../src/shared/api";

/** "today" for computeStats — fixed so the shortage board is deterministic. */

/** An in-range date `days` after 2026-01-01 (yyyy-mm-dd). */
function after(days: number): string {
  return new Date(Date.UTC(2026, 0, 1 + days)).toISOString().slice(0, 10);
}

/** One ordered → arrived bumper part, submitted 2026-01-01, wait = `days`. */
function waitedDays(days: number): ClaimInput {
  return validClaim({
    submittedDate: "2026-01-01",
    completedDate: null,
    parts: [{ partId: "bumper", partOther: null, orderedDate: null, arrivedDate: after(days) }],
  });
}

/** The same env's database, viewed through a Worker with STATS_ENABLED=true. */
function statsEnabled(env: Env): Env {
  return makeEnv({ DB: env.DB, STATS_ENABLED: "true" });
}

async function postClaim(env: Env, who: AuthedSession, claim: ClaimInput): Promise<ClaimDTO> {
  const res = await callApi(env, "POST", "/api/claims", {
    body: claim,
    cookies: who.cookies,
    headers: { "X-CSRF-Token": who.csrfToken },
  });
  if (res.status !== 201) throw new Error(`create failed (${res.status}): ${await res.text()}`);
  return ((await res.json()) as { claim: ClaimDTO }).claim;
}

async function claimCount(env: Env, id: string): Promise<number> {
  const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM claims WHERE id = ?1`).bind(id).first("n");
  return Number(n ?? 0);
}

async function statsRoute(env: Env): Promise<StatsResponse> {
  const res = await callApi(statsEnabled(env), "GET", "/api/stats");
  expect(res.status).toBe(200);
  return (await res.json()) as StatsResponse;
}

describe("permanent delete leaves no trace in the database or the public metrics", () => {
  let env: Env;
  let owner: GuestSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    owner = await createGuest(env);
  });

  it("removes the claims row itself (COUNT 1 before, 0 after, still 0 for the owner later)", async () => {
    const claim = await postClaim(env, owner, validClaim());
    expect(await claimCount(env, claim.id)).toBe(1);

    const res = await callApi(env, "DELETE", `/api/claims/${claim.id}`, {
      cookies: owner.cookies,
      headers: { "X-CSRF-Token": owner.csrfToken },
    });
    expect(res.status).toBe(204);
    expect(await claimCount(env, claim.id)).toBe(0);

    // Still gone after the owner re-reads their list and the row (no restore
    // path, no soft-delete flag to flip back).
    const list = await callApi(env, "GET", "/api/claims", { cookies: owner.cookies });
    expect(((await list.json()) as { claims: ClaimDTO[] }).claims).toEqual([]);
    const gone = await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: owner.cookies });
    expect(gone.status).toBe(404);
    expect(await claimCount(env, claim.id)).toBe(0);
    const columns = await env.DB
      .prepare(`SELECT name FROM pragma_table_info('claims')`)
      .all<{ name: string }>();
    expect(columns.results.map((c) => c.name)).not.toContain("deleted_at");
  });

  it("drops the deleted claim from every published metric (computeStats and GET /api/stats)", async () => {
    // Six claims with distinct waits 10..60 days: median (30+40)/2 = 35.
    // The longest (60d) is the one that gets deleted.
    const claims: ClaimDTO[] = [];
    for (const days of [10, 20, 30, 40, 50, 60]) {
      claims.push(await postClaim(env, owner, waitedDays(days)));
    }
    const victim = claims[5];

    const before = computeStats(await listVisibleClaims(env.DB));
    expect(before.summary.claimsTotal).toBe(5); // 6 rounds to 5
    expect(before.summary.medianPartWaitDays).toBe(35);
    expect(before.summary.medianPartWaitSample).toBe(5);
    expect(before.breakdowns?.partWait).toEqual([
      { partId: "bumper", medianWaitDays: 35, claims: 5 },
    ]);
    expect(before.breakdowns?.models).toEqual([
      {
        id: "model3",
        medianPartWaitDays: 35,
        medianPartWaitClaims: 5,
        medianRepairDays: null,
        medianRepairClaims: null,
      },
    ]);
    const routeBefore = await statsRoute(env);
    expect(routeBefore.summary).toEqual(before.summary);

    const res = await callApi(env, "DELETE", `/api/claims/${victim.id}`, {
      cookies: owner.cookies,
      headers: { "X-CSRF-Token": owner.csrfToken },
    });
    expect(res.status).toBe(204);

    // The five remaining waits 10..50: median 30. The route re-aggregates on
    // the very next request — no stale cached copy of the old median.
    const afterDelete = computeStats(await listVisibleClaims(env.DB));
    expect(afterDelete.summary.medianPartWaitDays).toBe(30);
    expect(afterDelete.summary.medianPartWaitSample).toBe(5);
    expect(afterDelete.summary.claimsTotal).toBe(5);
    expect(afterDelete.breakdowns?.partWait).toEqual([
      { partId: "bumper", medianWaitDays: 30, claims: 5 },
    ]);
    expect(afterDelete.breakdowns?.models?.[0]?.medianPartWaitDays).toBe(30);
    const routeAfter = await statsRoute(env);
    expect(routeAfter.summary).toEqual(afterDelete.summary);
    expect(routeAfter.breakdowns).toEqual(afterDelete.breakdowns);
  });

  it("suppresses a metric that falls to 4 eligible claims after the delete", async () => {
    // Exactly five claims → the part-wait metric publishes.
    for (const days of [10, 20, 30, 40, 50]) {
      await postClaim(env, owner, waitedDays(days));
    }
    expect((await statsRoute(env)).summary.medianPartWaitDays).toBe(30);

    // A second owner's claim is NOT in the sample under test; delete one of
    // the five and the metric drops under the gate.
    const list = await callApi(env, "GET", "/api/claims", { cookies: owner.cookies });
    const rows = ((await list.json()) as { claims: ClaimDTO[] }).claims;
    expect(rows).toHaveLength(5);
    const res = await callApi(env, "DELETE", `/api/claims/${rows[0].id}`, {
      cookies: owner.cookies,
      headers: { "X-CSRF-Token": owner.csrfToken },
    });
    expect(res.status).toBe(204);

    const stats = await statsRoute(env);
    expect(stats.summary.medianPartWaitDays).toBeNull();
    expect(stats.summary.medianPartWaitSample).toBeNull();
    expect(stats.breakdowns).toBeNull();
    expect(stats.status).toBe("insufficient_data");
    // claimsTotal is itself gated below 5: nothing at all is published.
    for (const value of Object.values(stats.summary)) {
      expect(value).toBeNull();
    }
  });
});

describe('"other / not sure" shop claims', () => {
  const SHOP_TEXT = "ZZZ Sombat Backyard Garage Rama 9 ZZZ";
  const REASON_TEXT = "ZZZ water got into the frunk while parked ZZZ";
  const PART_TEXT = "ZZZ fog lamp bezel left ZZZ";
  const DESCRIPTION_TEXT = "ZZZ clipped-in trim near the wheel arch ZZZ";
  const SKU_TEXT = "ZZZ-9987-12-B";
  const NOTES_TEXT = "ZZZ called the shop twice ZZZ";

  function otherShopClaim(): ClaimInput {
    return validClaim({
      shopId: null,
      shopOther: SHOP_TEXT,
      reasonId: "other",
      reasonOther: REASON_TEXT,
      submittedDate: "2026-01-01",
      completedDate: after(40),
      notes: NOTES_TEXT,
      parts: [
        {
          partId: "other",
          partOther: PART_TEXT,
          orderedDate: null,
          arrivedDate: after(25),
          partDescription: DESCRIPTION_TEXT,
          partSku: SKU_TEXT,
        },
      ],
    });
  }

  it("feed the model and reason metrics while none of their free text is published", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const owner = await createGuest(env);
    for (let i = 0; i < 5; i++) await postClaim(env, owner, otherShopClaim());

    const stats = await statsRoute(env);
    expect(stats.status).toBe("ok");
    // Five distinct claims, all on the same canonical model and reason id:
    // both dimensions publish both medians (repair 40d, part wait 25d).
    expect(stats.breakdowns?.models).toEqual([
      {
        id: "model3",
        medianPartWaitDays: 25,
        medianPartWaitClaims: 5,
        medianRepairDays: 40,
        medianRepairClaims: 5,
      },
    ]);
    expect(stats.breakdowns?.reasons).toEqual([
      {
        id: "other",
        medianPartWaitDays: 25,
        medianPartWaitClaims: 5,
        medianRepairDays: 40,
        medianRepairClaims: 5,
      },
    ]);
    // The part ranking groups by the canonical id, never the entered name.
    expect(stats.breakdowns?.partWait).toEqual([{ partId: "other", medianWaitDays: 25, claims: 5 }]);
    expect(stats.summary.medianRepairDays).toBe(40);

    // Negative proof over the whole serialized payload.
    const payload = JSON.stringify(stats);
    for (const text of [SHOP_TEXT, REASON_TEXT, PART_TEXT, DESCRIPTION_TEXT, SKU_TEXT, NOTES_TEXT]) {
      expect(payload).not.toContain(text);
    }
    expect(payload).not.toContain("ZZZ");
    expect(payload).not.toContain("Sombat");

    // Without the flag the same data still produces the empty refusal.
    const off = (await (
      await callApi(env, "GET", "/api/stats")
    ).json()) as StatsResponse;
    expect(off.status).toBe("insufficient_data");
    expect(JSON.stringify(off)).not.toContain("ZZZ");
  });

  it("publishes no province dimension, and no shop row for 'other / not sure' claims", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const owner = await createGuest(env);
    for (let i = 0; i < 5; i++) await postClaim(env, owner, otherShopClaim());

    const stats = await statsRoute(env);
    // Shop and part-category breakdowns exist since issue #6, but a shop row
    // is only ever made for a VERIFIED shop: five "other / not sure" claims
    // produce none. There is no province dimension.
    expect(Object.keys(stats.breakdowns ?? {}).sort()).toEqual([
      "models",
      "partModels",
      "partWait",
      "reasons",
      "shops",
      "waiting",
    ]);
    expect(stats.breakdowns?.shops ?? []).toEqual([]);
    for (const row of [
      ...(stats.breakdowns?.models ?? []),
      ...(stats.breakdowns?.reasons ?? []),
    ]) {
      expect(Object.keys(row).sort()).toEqual([
        "id",
        "medianPartWaitClaims",
        "medianPartWaitDays",
        "medianRepairClaims",
        "medianRepairDays",
      ]);
    }
  });
});

describe("public endpoint contract (unauthenticated visitor)", () => {
  // Markers only a claim row / owner record carries. Every public body must
  // stay free of ALL of them.
  const OWNER_EMAIL = USER_A.email; // a@example.com
  const SHOP_TEXT = "QQQ unverified garage name QQQ";
  const REASON_TEXT = "QQQ private reason story QQQ";
  const PART_TEXT = "QQQ private part name QQQ";
  const DESCRIPTION_TEXT = "QQQ private part description QQQ";
  const SKU_TEXT = "QQQ-5555-Q";
  const NOTES_TEXT = "QQQ private owner notes QQQ";

  const FORBIDDEN_KEYS = [
    "userId",
    "user_id",
    "email",
    "shopOther",
    "reasonOther",
    "partOther",
    "partDescription",
    "partSku",
    "notes",
    "claims",
    "parts_json",
    "submittedDate",
    "completedDate",
  ];

  /**
   * Every key name anywhere in a nested structure that could be carrying
   * DATA: a string, an object or an array. Two legitimate non-data shapes
   * are skipped: /api/meta carries `other.shopOther: true` (the boolean
   * capability flag telling the UI the "other shop" input exists), and the
   * stats breakdowns carry `claims: 5` (a rounded count, never rows). A
   * boolean or a number can carry no text and no row.
   */
  function keyNames(value: unknown, out: Set<string> = new Set()): Set<string> {
    if (Array.isArray(value)) {
      for (const item of value) keyNames(item, out);
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (typeof item === "string" || typeof item === "object") out.add(key);
        keyNames(item, out);
      }
    }
    return out;
  }

  function expectPrivate(body: unknown, owners: string[]): void {
    const text = JSON.stringify(body);
    for (const marker of [
      "QQQ",
      OWNER_EMAIL,
      "example.com",
      ...owners,
    ]) {
      expect(text).not.toContain(marker);
    }
    const keys = keyNames(body);
    for (const key of FORBIDDEN_KEYS) {
      expect(keys.has(key), `public body carries key "${key}"`).toBe(false);
    }
  }

  let env: Env;
  let google: AuthedSession;
  let guest: GuestSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    google = await loginAs(env, USER_A);
    guest = await createGuest(env);
    const privateClaim: ClaimInput = validClaim({
      submittedDate: "2026-01-01",
      shopOther: SHOP_TEXT,
      reasonId: "other",
      reasonOther: REASON_TEXT,
      completedDate: after(40),
      notes: NOTES_TEXT,
      parts: [
        {
          partId: "other",
          partOther: PART_TEXT,
          orderedDate: null,
          arrivedDate: after(25),
          partDescription: DESCRIPTION_TEXT,
          partSku: SKU_TEXT,
        },
      ],
    });
    await postClaim(env, google, privateClaim);
    for (let i = 0; i < 6; i++) await postClaim(env, guest, privateClaim);
  });

  /** An anonymous visitor's CSRF pair (GET /api/auth/me issues it to anyone). */
  async function visitorCsrf(): Promise<{ cookies: Record<string, string>; token: string }> {
    const me = await callApi(env, "GET", "/api/auth/me");
    const cookies = cookiesOf(me);
    const token = cookies[CSRF_COOKIE];
    if (token === undefined) throw new Error("no csrf cookie for the visitor");
    return { cookies, token };
  }

  it("GET /api/meta: public reference data only", async () => {
    const res = await callApi(env, "GET", "/api/meta");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { other: { shopOther: unknown } } & Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "categories",
      "csrfToken",
      "googleClientId",
      "models",
      "other",
      "parts",
      "provinces",
      "sessionTtlDays",
      "shops",
      "shopsSourceChecked",
      "turnstileSiteKey",
    ]);
    expectPrivate(body, [google.userId, guest.userId]);
    // The only "shopOther" in a public body: the boolean capability flag.
    expect(body.other.shopOther).toBe(true);
  });

  it("GET /api/stats: public in both states, never a claim row", async () => {
    const off = await callApi(env, "GET", "/api/stats");
    expect(off.status).toBe(200);
    expectPrivate(await off.json(), [google.userId, guest.userId]);

    const on = await callApi(statsEnabled(env), "GET", "/api/stats");
    expect(on.status).toBe(200);
    const body = (await on.json()) as StatsResponse;
    // Published data, so the negative assertions below have something to fail on.
    expect(body.status).toBe("ok");
    expect(body.summary.medianRepairDays).toBe(40);
    expectPrivate(body, [google.userId, guest.userId]);
  });

  it("GET /api/auth/me: a visitor is nobody (user: null), plus a csrf pair", async () => {
    const res = await callApi(env, "GET", "/api/auth/me");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: unknown; csrfToken: string };
    expect(body.user).toBeNull();
    expectPrivate(body, [google.userId, guest.userId]);
  });

  it("every other /api route refuses a visitor (401) or does not exist (404)", async () => {
    const csrf = await visitorCsrf();
    const attempt = (method: string, path: string) =>
      callApi(env, method, path, {
        cookies: csrf.cookies,
        // A VALID anonymous CSRF pair, so the answer comes from the route's
        // session check, not from the CSRF wall in front of it.
        headers: { "X-CSRF-Token": csrf.token },
      });

    // Every non-public route in src/worker/app.ts, with a plausible id.
    const privateRoutes: Array<[string, string]> = [
      ["GET", "/api/claims"],
      ["POST", "/api/claims"],
      ["GET", "/api/claims/abc123"],
      ["PATCH", "/api/claims/abc123"],
      ["DELETE", "/api/claims/abc123"],
      ["PATCH", "/api/claims/abc123/parts/0"],
      // The whole /api/claims subtree sits behind the session wall: even a
      // nonexistent sub-path answers as private, never as "not found".
      ["GET", "/api/claims/abc123/nope"],
      ["DELETE", "/api/auth/account"],
      ["POST", "/api/auth/guest/rotate"],
      ["GET", "/api/admin/claims"],
      ["GET", "/api/admin/claims?status=hidden"],
      ["POST", "/api/admin/claims/abc123/hide"],
      ["POST", "/api/admin/claims/abc123/restore"],
    ];
    for (const [method, path] of privateRoutes) {
      const res = await attempt(method, path);
      expect(res.status, `${method} ${path}`).toBe(401);
      expectPrivate(await res.json(), [google.userId, guest.userId]);
    }

    // A real id from the database changes nothing: no existence leak.
    const list = await callApi(env, "GET", "/api/claims", { cookies: guest.cookies });
    const realId = ((await list.json()) as { claims: ClaimDTO[] }).claims[0].id;
    for (const method of ["GET", "PATCH", "DELETE"]) {
      expect((await attempt(method, `/api/claims/${realId}`)).status).toBe(401);
    }

    // Sign-in routes exist without a session but cannot return data to one:
    // an empty request is a validation error, never an identity.
    expect((await attempt("POST", "/api/auth/google")).status).toBe(400); // missing_credential
    expect((await attempt("POST", "/api/auth/guest/recover")).status).toBe(400); // missing key
    expect(
      (
        await callApi(env, "POST", "/api/auth/guest/recover", {
          body: { recoveryKey: "not-a-key" },
          cookies: csrf.cookies,
          headers: { "X-CSRF-Token": csrf.token },
        })
      ).status,
    ).toBe(400); // malformed key
    expect((await attempt("POST", "/api/auth/logout")).status).toBe(204); // empty body

    // Everything else under /api is not a route.
    for (const path of [
      "/api",
      "/api/",
      "/api/nope",
      "/api/claim/abc123",
      "/api/stats/abc123",
      "/api/meta/abc123",
      "/api/admin",
      "/api/admin/users",
      "/api/users",
      "/api/shops",
      "/api/insights",
      "/api/auth/me/extra",
    ]) {
      for (const method of ["GET", "POST"]) {
        expect((await attempt(method, path)).status, `${method} ${path}`).toBe(404);
      }
    }
    // Outside /api the worker answers the JSON 404 as well.
    expect((await callApi(env, "GET", "/claims")).status).toBe(404);
  });

  it("non-admin members get no admin data either (403, no rows)", async () => {
    for (const who of [google, guest]) {
      const res = await callApi(env, "GET", "/api/admin/claims", { cookies: who.cookies });
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).not.toContain("QQQ");
      expect(text).not.toContain(google.userId);
    }
  });
});

describe("end to end: completing an ongoing claim (PATCH completedDate)", () => {
  it("leaves the ongoing figures and enters the repair-duration median", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const owner = await createGuest(env);

    // 6 ongoing claims (bumper still waiting) + 4 completed with repair
    // durations 10, 10, 50, 50 days. The distinct-claim gate is 5, so before
    // the patch neither the completed count nor the repair median publishes.
    const ongoing: ClaimDTO[] = [];
    for (let i = 0; i < 6; i++) {
      ongoing.push(
        await postClaim(
          env,
          owner,
          validClaim({
            submittedDate: "2026-01-01",
            completedDate: null,
            parts: [{ partId: "bumper", partOther: null, orderedDate: null, arrivedDate: null }],
          }),
        ),
      );
    }
    for (const days of [10, 10, 50, 50]) {
      await postClaim(env, owner, { ...waitedDays(days), completedDate: after(days) });
    }

    const statsNow = async () => computeStats(await listVisibleClaims(env.DB));
    const before = await statsNow();
    expect(before.summary.claimsTotal).toBe(10);
    expect(before.summary.completedClaims).toBeNull(); // 4 < 5
    expect(before.summary.ongoingClaims).toBeNull(); // published only together with completed
    expect(before.summary.medianRepairDays).toBeNull();
    expect(before.summary.medianRepairSample).toBeNull();
    const beforeRoute = await statsRoute(env);
    expect(beforeRoute.summary).toEqual(before.summary);
    // 4 part-wait samples and 4 repair samples: the model row is withheld.
    expect(beforeRoute.breakdowns?.models ?? []).toEqual([]);

    // The core flow: the repair finishes on 2026-01-31 → 30 days.
    const target = ongoing[0];
    expect(target.status).toBe("ongoing");
    const patch = await callApi(env, "PATCH", `/api/claims/${target.id}`, {
      body: { completedDate: "2026-01-31" },
      cookies: owner.cookies,
      headers: { "X-CSRF-Token": owner.csrfToken },
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { claim: ClaimDTO }).claim.status).toBe("completed");

    // 5 completed (10, 10, 30, 50, 50 → median 30) and 5 ongoing.
    const afterPatch = await statsNow();
    expect(afterPatch.summary.claimsTotal).toBe(10);
    expect(afterPatch.summary.completedClaims).toBe(5);
    expect(afterPatch.summary.ongoingClaims).toBe(5);
    expect(afterPatch.summary.medianRepairDays).toBe(30);
    expect(afterPatch.summary.medianRepairSample).toBe(5);
    // The sample is exactly the five: had the patched claim NOT entered, the
    // median would still be withheld (4 samples).
    const model = afterPatch.breakdowns?.models?.find((r) => r.id === "model3");
    expect(model?.medianRepairDays).toBe(30);
    expect(model?.medianRepairClaims).toBe(5);

    const afterRoute = await statsRoute(env);
    expect(afterRoute.summary).toEqual(afterPatch.summary);
    expect(afterRoute.breakdowns).toEqual(afterPatch.breakdowns);

    // The moved claim is a real sample: an extreme completion shifts it.
    const again = await callApi(env, "PATCH", `/api/claims/${target.id}`, {
      body: { completedDate: "2026-03-01" }, // 59 days
      cookies: owner.cookies,
      headers: { "X-CSRF-Token": owner.csrfToken },
    });
    expect(again.status).toBe(200);
    // {10, 10, 50, 50, 59} → median 50.
    expect((await statsRoute(env)).summary.medianRepairDays).toBe(50);
  });
});
