/**
 * Issue #6 — verified-shop and part-category browsing, privacy gates.
 *
 * The per-shop breakdown and the per-part-category model ranking ride inside
 * GET /api/stats, behind the same STATS_ENABLED flag and the same gates as
 * every other public figure. These tests pin:
 *  - the 5-distinct-claims boundary for EVERY new figure (4 -> suppressed,
 *    5 -> shown), independently;
 *  - "other / not sure" shop claims: no per-shop entry anywhere, and their
 *    typed text appears in no payload, while they still feed the non-shop
 *    figures;
 *  - only shops on the verified list get a row (a stale/unknown shop id
 *    never does);
 *  - there is no shop/parts API and no admin shop endpoint (404), and with
 *    the flag off nothing is published.
 *
 * Tags: tests, stats, privacy, shops, parts, k-anonymity, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/stats/aggregate.ts, src/worker/shops.ts,
 *          src/worker/app.ts, tests/worker/stats.test.ts,
 *          tests/worker/stats.waiting.test.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN,
  applyMigrations,
  callApi,
  loginAs,
  makeClaimRow,
  makeEnv,
  type Env,
} from "./helpers";
import { computeStats } from "../../src/worker/stats/aggregate";
import { insertClaim, type ClaimRow } from "../../src/worker/db";
import { AUTHORIZED_SHOPS, PROVINCE_IDS } from "../../src/worker/meta";
import type { StatsResponse } from "../../src/shared/api";

const SHOP_A = "tesla-center-ramkhamhaeng";
const SHOP_B = "tesla-center-rama-5";
/** Measured against a fixed "today" so the waiting board is deterministic. */
const TODAY = "2026-03-01";

/** A claim at a verified shop. `over` adjusts the default fixture. */
function shopClaim(i: number, shopId: string | null, over: Partial<ClaimRow> = {}): ClaimRow {
  return makeClaimRow({
    id: `b-${i}`,
    userId: `u-${i}`,
    shopId,
    shopOther: shopId === null ? "somewhere" : null,
    ...over,
  });
}

/** Default fixture part arrived after 31 days; this one after `days`. */
function arrived(days: number) {
  return { partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: addDays(days) };
}

/** Default fixture part never arrived (still waiting). */
const waitingPart = { partId: "bumper", partOther: null, orderedDate: "2026-01-01", arrivedDate: null };

function addDays(days: number, from = "2026-01-01"): string {
  return new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)) + days))
    .toISOString()
    .slice(0, 10);
}

const shopsOf = (claims: ClaimRow[]) => computeStats(claims, TODAY).breakdowns?.shops ?? [];
const rowFor = (claims: ClaimRow[], shopId: string) => shopsOf(claims).find((r) => r.shopId === shopId);

describe("per-shop breakdown — verified shops only, every figure gated", () => {
  it("publishes NO row for a shop with 4 claims, and a repair median at 5", () => {
    const done = (i: number) => shopClaim(i, SHOP_A, { completedDate: addDays(10 + i) });
    expect(shopsOf([done(0), done(1), done(2), done(3)])).toEqual([]);
    const row = rowFor([done(0), done(1), done(2), done(3), done(4)], SHOP_A);
    expect(row).toBeDefined();
    expect(row?.medianRepairDays).toBe(12); // median of 10..14
    expect(row?.medianRepairClaims).toBe(5);
  });

  it("gates the shop part-wait median on 5 distinct claims", () => {
    const open = (i: number) => shopClaim(i, SHOP_A);
    // 4 ongoing claims, each with an arrived part: no shop row at all.
    expect(shopsOf([open(0), open(1), open(2), open(3)])).toEqual([]);
    const row = rowFor([open(0), open(1), open(2), open(3), open(4)], SHOP_A);
    expect(row?.medianPartWaitDays).toBe(31);
    expect(row?.medianPartWaitClaims).toBe(5);
    // The repair median is still withheld (no completed claim).
    expect(row?.medianRepairDays).toBeNull();
  });

  it("gates the shop waiting-parts board on 5 distinct waiting claims", () => {
    const waiting = (i: number) => shopClaim(i, SHOP_A, { parts: [waitingPart] });
    expect(shopsOf([waiting(0), waiting(1), waiting(2), waiting(3)])).toEqual([]);
    const row = rowFor([waiting(0), waiting(1), waiting(2), waiting(3), waiting(4)], SHOP_A);
    expect(row?.waiting).toEqual([
      expect.objectContaining({ partId: "bumper", waitingClaims: 5, medianWaitingDays: 59 }),
    ]);
  });

  it("gates the per-model ranking INSIDE a shop on 5 distinct claims", () => {
    const y = (i: number) => shopClaim(i, SHOP_A, { model: "modely", completedDate: addDays(20 + i) });
    const three = shopClaim(90, SHOP_A, { model: "model3", completedDate: addDays(5) });
    // 4 Model Y claims + 1 Model 3: the SHOP has 5 claims (its own medians
    // publish) but no model has 5 -> no model row.
    const four = rowFor([y(0), y(1), y(2), y(3), three], SHOP_A);
    expect(four?.models).toEqual([]);
    const row = rowFor([y(0), y(1), y(2), y(3), y(4), three], SHOP_A);
    // Model Y clears the gate (5 claims); the lone Model 3 claim does not.
    expect(row?.models.map((m) => m.id)).toEqual(["modely"]);
    expect(row?.models[0]).toMatchObject({ medianRepairDays: 22, medianRepairClaims: 5 });
  });

  it("keeps shops apart: a second shop under the gate gets no row", () => {
    const a = [0, 1, 2, 3, 4].map((i) => shopClaim(i, SHOP_A, { completedDate: addDays(10) }));
    const b = [10, 11, 12].map((i) => shopClaim(i, SHOP_B, { completedDate: addDays(99) }));
    const rows = shopsOf([...a, ...b]);
    expect(rows.map((r) => r.shopId)).toEqual([SHOP_A]);
    // No 99-day trace anywhere.
    expect(JSON.stringify(rows)).not.toContain("99");
  });

  it("never publishes a shop total, ongoing or completed count", () => {
    const a = [0, 1, 2, 3, 4].map((i) => shopClaim(i, SHOP_A, { completedDate: addDays(10) }));
    const row = rowFor(a, SHOP_A) as unknown as Record<string, unknown>;
    expect(Object.keys(row).sort()).toEqual(
      ["medianPartWaitClaims", "medianPartWaitDays", "medianRepairClaims", "medianRepairDays", "models", "shopId", "waiting"].sort(),
    );
  });

  it("skips a stored shop id that is not on the verified list", () => {
    const ghost = [0, 1, 2, 3, 4].map((i) =>
      shopClaim(i, null, { shopId: "ghost-shop-not-verified", shopOther: null, completedDate: addDays(10) }),
    );
    expect(shopsOf(ghost)).toEqual([]);
    expect(JSON.stringify(computeStats(ghost, TODAY))).not.toContain("ghost-shop");
  });
});

describe('"other / not sure" shop claims', () => {
  const SECRET = "Secret Garage หมู่ที่ 7";

  it("produce no per-shop entry and their text appears in no payload", () => {
    const other = [0, 1, 2, 3, 4].map((i) =>
      makeClaimRow({
        id: `o-${i}`,
        userId: `ou-${i}`,
        shopId: null,
        shopOther: SECRET,
        completedDate: addDays(10 + i),
      }),
    );
    const stats = computeStats(other, TODAY);
    expect(stats.breakdowns?.shops).toEqual([]);
    const json = JSON.stringify(stats);
    expect(json).not.toContain("Secret");
    expect(json).not.toContain("หมู่ที่");
    expect(json).not.toContain("shopOther");
  });

  it("still feed the non-shop figures (part wait, models, per-part models)", () => {
    const other = [0, 1, 2, 3, 4].map((i) =>
      makeClaimRow({ id: `o-${i}`, userId: `ou-${i}`, shopId: null, shopOther: SECRET }),
    );
    const b = computeStats(other, TODAY).breakdowns;
    expect(b?.partWait).toEqual([expect.objectContaining({ partId: "bumper", claims: 5 })]);
    expect(b?.models.map((m) => m.id)).toEqual(["model3"]);
    expect(b?.partModels.map((r) => r.partId)).toEqual(["bumper"]);
  });

  it("mixed in with verified-shop claims, they change no shop row", () => {
    const a = [0, 1, 2, 3, 4].map((i) => shopClaim(i, SHOP_A, { completedDate: addDays(10) }));
    const others = [10, 11, 12].map((i) =>
      makeClaimRow({ id: `o-${i}`, userId: `ou-${i}`, shopId: null, shopOther: SECRET, completedDate: addDays(200) }),
    );
    const row = rowFor([...a, ...others], SHOP_A);
    expect(row?.medianRepairDays).toBe(10);
    expect(row?.medianRepairClaims).toBe(5);
  });
});

describe("per-part-category model ranking", () => {
  it("publishes no model row at 4 claims and one at 5", () => {
    const y = (i: number) => makeClaimRow({ id: `p-${i}`, userId: `pu-${i}`, model: "modely" });
    // 4 claims: nothing clears any gate, so there is no breakdowns object at all.
    expect(computeStats([y(0), y(1), y(2), y(3)], TODAY).breakdowns?.partModels ?? []).toEqual([]);
    const rows = computeStats([y(0), y(1), y(2), y(3), y(4)], TODAY).breakdowns?.partModels ?? [];
    expect(rows).toEqual([
      {
        partId: "bumper",
        models: [
          expect.objectContaining({
            id: "modely",
            medianPartWaitDays: 31,
            medianPartWaitClaims: 5,
            medianRepairDays: null,
            medianRepairClaims: null,
          }),
        ],
      },
    ]);
  });

  it("samples ONLY the wait for that part kind, not the claim's other parts", () => {
    const mixed = [0, 1, 2, 3, 4].map((i) =>
      makeClaimRow({
        id: `m-${i}`,
        userId: `mu-${i}`,
        model: "modely",
        parts: [arrived(10), { ...arrived(100), partId: "windshield" }],
      }),
    );
    const rows = computeStats(mixed, TODAY).breakdowns?.partModels ?? [];
    const by = (id: string) => rows.find((r) => r.partId === id)?.models[0].medianPartWaitDays;
    expect(by("bumper")).toBe(10);
    expect(by("windshield")).toBe(100);
  });

  it("gates each model on its own 5 claims within the part category", () => {
    const y = [0, 1, 2, 3, 4].map((i) => makeClaimRow({ id: `g-${i}`, userId: `gu-${i}`, model: "modely" }));
    const three = [10, 11, 12].map((i) => makeClaimRow({ id: `g-${i}`, userId: `gu-${i}`, model: "model3" }));
    const rows = computeStats([...y, ...three], TODAY).breakdowns?.partModels ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0].models.map((m) => m.id)).toEqual(["modely"]);
  });

  it("never keys on free-text part descriptions", () => {
    const claims = [0, 1, 2, 3, 4].map((i) =>
      makeClaimRow({
        id: `f-${i}`,
        userId: `fu-${i}`,
        parts: [{ ...arrived(10), partId: "other", partOther: "SKU-99-" + i }],
      }),
    );
    const stats = computeStats(claims, TODAY);
    expect(stats.breakdowns?.partModels.map((r) => r.partId)).toEqual(["other"]);
    expect(JSON.stringify(stats)).not.toContain("SKU-99");
  });
});

describe("routes — flag gate and the absence of any shop endpoint", () => {
  let env: Env;

  async function seedFiveShopClaims(db: D1Database): Promise<void> {
    for (let i = 0; i < 5; i++) {
      const row = shopClaim(i, SHOP_A, { completedDate: addDays(10 + i) });
      await db
        .prepare(
          `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
           VALUES (?1, 'google', 1, '2026-01-01', '2026-01-01')`,
        )
        .bind(row.userId)
        .run();
      await insertClaim(db, row);
    }
  }

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("STATS_ENABLED=true: /api/stats carries the shop and part rows", async () => {
    const on = makeEnv({ STATS_ENABLED: "true" });
    await applyMigrations(on.DB);
    await seedFiveShopClaims(on.DB);
    const res = await callApi(on, "GET", "/api/stats");
    expect(res.status).toBe(200);
    const body = (await res.json()) as StatsResponse;
    expect(body.status).toBe("ok");
    expect(body.breakdowns?.shops.map((r) => r.shopId)).toEqual([SHOP_A]);
    expect(body.breakdowns?.partModels.map((r) => r.partId)).toEqual(["bumper"]);
  });

  it("flag off (the default): the same claims publish no shop or part figure", async () => {
    await seedFiveShopClaims(env.DB);
    const res = await callApi(env, "GET", "/api/stats");
    const body = (await res.json()) as StatsResponse;
    expect(body.status).toBe("insufficient_data");
    expect(body.breakdowns).toBeNull();
    const text = JSON.stringify(body);
    expect(text).not.toContain(SHOP_A);
    expect(text).not.toContain("medianRepairDays\":1");
  });

  it("has no /api/shops or /api/parts route (the list lives in /api/meta, figures in /api/stats)", async () => {
    for (const path of ["/api/shops", `/api/shops/${SHOP_A}`, "/api/parts", "/api/parts/bumper"]) {
      expect((await callApi(env, "GET", path)).status, path).toBe(404);
    }
    // The shop LIST itself is public reference data, with canonical ids only.
    const meta = (await (await callApi(env, "GET", "/api/meta")).json()) as { shops: unknown[] };
    expect(meta.shops).toHaveLength(AUTHORIZED_SHOPS.length);
  });

  it("has NO admin shop endpoint: 404 signed out AND as admin, for every method", async () => {
    const paths = [
      "/api/admin/shops",
      "/api/admin/shops/new",
      `/api/admin/shops/${SHOP_A}`,
      `/api/admin/shops/${SHOP_A}/hide`,
      "/api/admin/parts",
      "/api/admin/categories",
    ];
    for (const path of paths) {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        expect((await callApi(env, method, path)).status, `${method} ${path}`).toBe(404);
      }
    }
    const admin = await loginAs(env, ADMIN);
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        expect((await callApi(env, method, path, { cookies: admin.cookies })).status, `admin ${method} ${path}`).toBe(404);
      }
    }
  });

  it("public payloads never carry a claim row, owner id or free text", async () => {
    const on = makeEnv({ STATS_ENABLED: "true" });
    await applyMigrations(on.DB);
    await seedFiveShopClaims(on.DB);
    await on.DB
      .prepare(
        `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
         VALUES ('ou-0', 'google', 1, '2026-01-01', '2026-01-01')`,
      )
      .run();
    await insertClaim(
      on.DB,
      makeClaimRow({
        id: "o-route",
        userId: "ou-0",
        shopId: null,
        shopOther: "Private Text Garage",
        notes: "call Bob 081-222-3333",
      }),
    );
    // (/api/meta legitimately carries the capability flag other.shopOther:true;
    // /api/stats must not carry the field name at all.)
    for (const path of ["/api/stats", "/api/meta"]) {
      const text = await (await callApi(on, "GET", path)).text();
      const leaks =
        path === "/api/stats"
          ? ["Private Text", "call Bob", "081-222", "shopOther", "userId", "ou-0", "parts_json"]
          : ["Private Text", "call Bob", "081-222", "userId", "ou-0", "parts_json"];
      for (const leak of leaks) {
        expect(text, `${path} leaks ${leak}`).not.toContain(leak);
      }
    }
  });
});

describe("verified shop seed", () => {
  it("has unique ids, bilingual names and canonical provinces", () => {
    const ids = AUTHORIZED_SHOPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
    for (const s of AUTHORIZED_SHOPS) {
      expect(s.id).toMatch(/^[a-z0-9-]+$/);
      expect(s.nameTh.trim()).not.toBe("");
      expect(s.nameEn.trim()).not.toBe("");
      // Canonical province, or null for an entry whose province is unconfirmed.
      expect(s.province === null || PROVINCE_IDS.has(s.province), s.province ?? "null").toBe(true);
      expect(["tesla", "tesla-extract", "operator-declared"]).toContain(s.verification);
      expect(["service", "body", "service+body"]).toContain(s.kind);
    }
  });
});
