/**
 * Meta endpoint tests: bilingual reference data, authorized-shop honesty, and
 * Google client id exposure rules (never a placeholder).
 *
 * Tags: tests, meta, config
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/meta.ts, src/worker/env.ts, tests/worker/helpers.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  callApi,
  CSRF_TOKEN_PATTERN,
  makeEnv,
  TEST_GOOGLE_CLIENT_ID,
  type Env,
} from "./helpers";
import { AUTHORIZED_SHOPS, PROVINCE_IDS } from "../../src/worker/meta";
const SHOP_VERIFICATIONS = new Set(["tesla", "tesla-extract", "operator-declared"]);
const SHOP_KINDS = new Set(["service", "body", "service+body"]);

interface MetaBody {
  models: { id: string; th: string; en: string }[];
  categories: unknown[];
  parts: unknown[];
  provinces: { id: string }[];
  googleClientId: string | null;
  shops: { id: string; nameTh: string; nameEn: string; province: string }[];
  shopsSourceChecked: boolean;
  csrfToken: string;
}

describe("GET /api/meta", () => {
  it("serves bilingual reference data with 77 provinces", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetaBody;
    expect(body.provinces).toHaveLength(77);
    expect(body.models.map((m) => m.id)).toEqual([
      "model3",
      "modely",
      "models",
      "modelx",
      "cybertruck",
      "other",
    ]);
    expect(body.models.find((item) => item.id === "modely")).toMatchObject({ en: "Model Y/YL", th: "รุ่น Y/YL" });
    expect(body.models.find((item) => item.id === "cybertruck")?.th).toBe("ไซเบอร์ทรัค");
    for (const item of body.models) {
      expect(item.th.length).toBeGreaterThan(0);
      expect(item.en.length).toBeGreaterThan(0);
    }
    // Issue #6: every entry names a checked source (src/worker/shops.ts) —
    // hence source-checked. Each entry also carries kind + verification.
    expect(body.shopsSourceChecked).toBe(true);
    expect(body.shops.map((s) => s.id)).toEqual(AUTHORIZED_SHOPS.map((s) => s.id));
    for (const shop of body.shops as typeof AUTHORIZED_SHOPS) {
      expect(shop.nameTh.trim()).not.toBe("");
      expect(shop.nameEn.trim()).not.toBe("");
      // A province is either a canonical id or an admitted "not confirmed".
      expect(shop.province === null || PROVINCE_IDS.has(shop.province)).toBe(true);
      // How the entry was verified travels with it, so the UI can label it
      // honestly (Listed by Tesla vs operator-declared). Still no contact
      // detail or address — only the public source page and its check date.
      expect(SHOP_VERIFICATIONS.has(shop.verification)).toBe(true);
      expect(SHOP_KINDS.has(shop.kind)).toBe(true);
      expect(shop.sourceUrl).toMatch(/^https:\/\//);
      expect(shop.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Object.keys(shop).sort()).toEqual([
        "checkedOn",
        "id",
        "kind",
        "nameEn",
        "nameTh",
        "province",
        "sourceUrl",
        "verification",
      ]);
    }
    expect(body.csrfToken).toMatch(CSRF_TOKEN_PATTERN);
  });

  it("exposes the configured Google client id when it is valid", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    const body = (await res.json()) as MetaBody;
    expect(body.googleClientId).toBe(TEST_GOOGLE_CLIENT_ID);
  });

  it("never exposes a placeholder client id", async () => {
    const env = makeEnv({ GOOGLE_CLIENT_ID: "REPLACE_WITH_GOOGLE_OAUTH_CLIENT_ID" });
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    const body = (await res.json()) as MetaBody;
    expect(body.googleClientId).toBeNull();
  });

  it("never exposes a malformed client id", async () => {
    const env = makeEnv({ GOOGLE_CLIENT_ID: "not-a-google-client-id" });
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    const body = (await res.json()) as MetaBody;
    expect(body.googleClientId).toBeNull();
  });

  it("responds 404 for non-API paths and unknown API routes", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    expect((await callApi(env, "GET", "/")).status).toBe(404);
    expect((await callApi(env, "GET", "/api/unknown")).status).toBe(404);
  });
});
