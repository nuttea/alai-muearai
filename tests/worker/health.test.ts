/**
 * GET /health contract (issue #8, T7): a liveness + D1 probe OUTSIDE /api.
 *
 *   - 200 { status: "ok" } when `SELECT 1` answers on the D1 binding;
 *   - 503 { status: "degraded" } when the binding is missing, throws, or
 *     does not answer in time — with nothing about the failure in the body;
 *   - no session read, no cookie issued, no log line (Datadog or console),
 *     and reachable without Turnstile/CSRF/a trusted Origin, i.e. while the
 *     rest of the Worker is misconfigured and would answer 503 to everything;
 *   - only the exact GET is special: other methods and look-alike paths fall
 *     through to the normal 404.
 *
 * Tags: tests, health, d1, observability, launch
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts (healthResponse), wrangler.jsonc
 *   (assets.run_worker_first), docs/runbook.md, tests/worker/logPrivacy.test.ts
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi, datadogLogPosts, makeEnv, type Env } from "./helpers";

/** A D1 binding whose every statement throws (the binding is "down"). */
const throwingDb = {
  prepare: () => {
    throw new Error("D1_ERROR: the database is unavailable (secret detail)");
  },
} as unknown as D1Database;

/** A D1 binding that never answers — the probe must give up on its own. */
const hangingDb = {
  prepare: () => ({ first: () => new Promise<unknown>(() => {}) }),
} as unknown as D1Database;

describe("GET /health", () => {
  let env: Env;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    env = makeEnv();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    datadogLogPosts.length = 0;
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('answers 200 { status: "ok" } when D1 answers SELECT 1', async () => {
    const res = await callApi(env, "GET", "/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  });

  it('answers 503 { status: "degraded" } when D1 throws, without the error', async () => {
    const res = await callApi({ ...env, DB: throwingDb }, "GET", "/health");
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: "degraded" });
    expect(text).not.toContain("secret detail");
    expect(text).not.toContain("D1_ERROR");
  });

  it('answers 503 { status: "degraded" } when the D1 binding is missing', async () => {
    const { DB: _omitted, ...withoutDb } = env;
    const res = await callApi(withoutDb as Env, "GET", "/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded" });
  });

  it('answers 503 { status: "degraded" } when D1 never answers (bounded wait)', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = callApi({ ...env, DB: hangingDb }, "GET", "/health");
      // Let the request reach the probe, then exhaust its deadline.
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: "degraded" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("issues no cookie, reads no session, and is not cacheable", async () => {
    // A stale session cookie and an anonymous call must get the same answer.
    const withCookie = await callApi(env, "GET", "/health", {
      cookies: { session: "not-a-real-session", "__Host-csrf": "not-a-real-token" },
    });
    expect(withCookie.headers.get("Set-Cookie")).toBeNull();
    expect(withCookie.headers.get("Cache-Control")).toBe("no-store");
    expect(withCookie.status).toBe(200);
    const anonymous = await callApi(env, "GET", "/health");
    expect(await anonymous.json()).toEqual({ status: "ok" });
    expect(anonymous.headers.get("Set-Cookie")).toBeNull();
  });

  it("is reachable while everything else is unconfigured (503) — no Turnstile, no secrets", async () => {
    const bare = {
      DB: env.DB,
    } as unknown as Env;
    const health = await callApi(bare, "GET", "/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    // The same env cannot even serve the public meta endpoint.
    const meta = await callApi(bare, "GET", "/api/meta");
    expect(meta.status).toBe(503);
  });

  it("writes no log line — neither to the Datadog intake nor to the console", async () => {
    // makeEnv carries DD_API_KEY, so ordinary requests DO forward summary
    // lines; the probe must not add any, healthy or degraded.
    const warm = await callApi(env, "GET", "/api/meta");
    expect(warm.status).toBe(200);
    const before = datadogLogPosts.length;
    expect(before).toBeGreaterThan(0);

    expect((await callApi(env, "GET", "/health")).status).toBe(200);
    expect((await callApi({ ...env, DB: throwingDb }, "GET", "/health")).status).toBe(503);
    expect(datadogLogPosts).toHaveLength(before);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("is only the exact GET: other methods and look-alike paths are not special", async () => {
    // Not a mutating method for the CSRF wall, and no route matches.
    expect((await callApi(env, "HEAD", "/health")).status).toBe(404);
    expect((await callApi(env, "POST", "/health", { body: {} })).status).toBe(404);
    expect((await callApi(env, "GET", "/health/")).status).toBe(404);
    expect((await callApi(env, "GET", "/api/health")).status).toBe(404);
    expect((await callApi(env, "GET", "/healthz")).status).toBe(404);
  });
});
