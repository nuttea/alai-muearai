/**
 * Turnstile server-verification tests: the three-way fail-closed config gate
 * (site key + secret key + REQUIRED hostname allowlist ⇒ 503 when any is
 * missing), the action binding on BOTH endpoints (create↔recover cross-use
 * rejected 403), the hostname allowlist binding (missing hostname field and
 * out-of-allowlist hostname rejected 403), and transport failures (non-200,
 * non-JSON, unreachable ⇒ 503, never pass-through).
 *
 * Siteverify is mocked process-wide in tests/worker/helpers.ts; each token
 * string selects a canned response.
 *
 * TWO handlers share those checks. The DEPLOYABLE handler
 * (src/worker/index.ts — wrangler.jsonc `main`, what every deploy uses) also
 * REFUSES Cloudflare's official always-pass TEST secret outright (503
 * captcha_not_configured), whatever the environment, request properties or
 * hostname look like. The LOCAL-TEST handler (src/worker/index.local-test.ts —
 * started only by the Playwright webServer) accepts that one secret without
 * the action/hostname bindings, but never without a successful verification.
 *
 * Tags: tests, turnstile, captcha, fail-closed, action, hostname, local-test
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/auth/turnstile.ts, src/worker/env.ts, src/worker/app.ts,
 *   src/worker/index.ts, src/worker/index.local-test.ts, tests/worker/helpers.ts
 */

import { SESSION_COOKIE } from '../../src/worker/auth/session'
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyMigrations,
  callApi,
  cookiesOf,
  createGuest,
  recoverGuest,
  makeEnv,
  type Env,
} from "./helpers";
import { TURNSTILE_ALWAYS_PASS_TEST_SECRET } from "../../src/worker/auth/turnstile";
import app from "../../src/worker/index";
import localTestApp from "../../src/worker/index.local-test";
import type { WorkerApp } from "../../src/worker/app";

/** POST /api/auth/guest with a raw response (createGuest throws on failure). */
async function createRaw(env: Env, token = "good", handler: WorkerApp = app): Promise<Response> {
  const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me", { app: handler }))["__Host-csrf"];
  if (csrf === undefined) throw new Error("no csrf cookie issued");
  return callApi(env, "POST", "/api/auth/guest", {
    app: handler,
    body: { turnstileToken: token },
    cookies: { "__Host-csrf": csrf },
    headers: { "X-CSRF-Token": csrf },
  });
}

/** POST /api/auth/guest/recover with a raw response. */
async function recoverRaw(
  env: Env,
  recoveryKey: string,
  token = "good-recover",
  handler: WorkerApp = app,
): Promise<Response> {
  const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me", { app: handler }))["__Host-csrf"];
  if (csrf === undefined) throw new Error("no csrf cookie issued");
  return callApi(env, "POST", "/api/auth/guest/recover", {
    app: handler,
    body: { recoveryKey, turnstileToken: token },
    cookies: { "__Host-csrf": csrf },
    headers: { "X-CSRF-Token": csrf },
  });
}

interface ErrorBody {
  error: { code: string };
}

/**
 * POST /api/auth/guest, bypassing callApi's fixed http://worker.test origin:
 * the request is built by hand for an arbitrary URL, may carry a fake
 * `request.cf` object and an execution context, and is answered by `app`.
 */
async function createAt(
  env: Env,
  url: string,
  options: { cf?: Record<string, unknown>; ctx?: unknown } = {},
): Promise<Response> {
  const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"];
  if (csrf === undefined) throw new Error("no csrf cookie issued");
  const req = new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrf,
      Cookie: `__Host-csrf=${csrf}`,
      Origin: new URL(url).origin,
    },
    body: JSON.stringify({ turnstileToken: "official-test" }),
  });
  if (options.cf !== undefined) {
    Object.defineProperty(req, "cf", { value: options.cf, configurable: true });
  }
  return (app.fetch as (req: Request, env: Env, ctx?: unknown) => Promise<Response>)(
    req,
    env,
    options.ctx,
  );
}

describe("hostname allowlist is REQUIRED (fail-closed)", () => {
  it("create refuses with 503 captcha_not_configured when the allowlist is empty", async () => {
    const env = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "" });
    await applyMigrations(env.DB);
    const res = await createRaw(env);
    expect(res.status).toBe(503);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_not_configured");
  });

  it("recover refuses with 503 captcha_not_configured when the allowlist is empty", async () => {
    const env = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "" });
    await applyMigrations(env.DB);
    const res = await recoverRaw(env, "A".repeat(32));
    expect(res.status).toBe(503);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_not_configured");
  });

  it("hide the site key from /api/meta when the allowlist is empty (no broken widget)", async () => {
    const env = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "" });
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    expect(((await res.json()) as { turnstileSiteKey: string | null }).turnstileSiteKey).toBeNull();
  });

  it("still advertises the site key when fully configured", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/meta");
    const body = (await res.json()) as { turnstileSiteKey: string | null };
    expect(body.turnstileSiteKey).toBe(env.TURNSTILE_SITE_KEY);
  });
});

describe("siteverify action binding (cross-endpoint token reuse rejected)", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("create rejects a token solved for action=recover with 403", async () => {
    const res = await createRaw(env, "good-recover");
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });

  it("recover rejects a token solved for action=create with 403", async () => {
    const guest = await createGuest(env);
    const res = await recoverRaw(env, guest.recoveryKey, "good");
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });

  it("a success response with a MISSING action field is rejected with 403", async () => {
    const res = await createRaw(env, "good-no-action");
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });

  it("accepts the matching action on each endpoint (control)", async () => {
    const created = await createGuest(env);
    const session = await recoverGuest(env, created.recoveryKey);
    expect(session.cookies[SESSION_COOKIE]).toBeDefined();
  });
});

describe("hostname binding", () => {
  it("a success response with NO hostname field is rejected with 403", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const res = await createRaw(env, "good-no-hostname");
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });

  it("a hostname outside the allowlist is rejected with 403 on create", async () => {
    const strict = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "other.example" });
    await applyMigrations(strict.DB);
    const res = await createRaw(strict);
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });
});

describe("siteverify transport failures fail closed with 503", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("non-200 siteverify response ⇒ 503 captcha_unavailable", async () => {
    const res = await createRaw(env, "http500");
    expect(res.status).toBe(503);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_unavailable");
  });

  it("non-JSON siteverify response ⇒ 503 captcha_unavailable", async () => {
    const res = await createRaw(env, "badjson");
    expect(res.status).toBe(503);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_unavailable");
  });

  it("network failure ⇒ 503 captcha_unavailable", async () => {
    await expect(createGuest(env, { token: "throw" })).rejects.toThrow("503");
  });
});

describe("the deployable handler refuses Cloudflare's official always-pass TEST secret", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  let consoleOutput = "";
  const record = (...args: unknown[]) => {
    consoleOutput += args.map(String).join(" ") + "\n";
  };

  beforeEach(async () => {
    consoleOutput = "";
    consoleError.mockImplementation(record);
  });

  afterEach(() => {
    consoleError.mockReset();
  });

  /** Exactly what a local/E2E-style configuration looks like — and what a deployed `--env dev` Worker looks like after a slip. */
  function testSecretEnv(overrides: Partial<Env> = {}): Env {
    return makeEnv({
      TURNSTILE_SECRET_KEY: TURNSTILE_ALWAYS_PASS_TEST_SECRET,
      TURNSTILE_EXPECTED_HOSTNAMES: "localhost,127.0.0.1,alai-muearai-api-dev.example.workers.dev",
      DD_ENV: "development",
      ...overrides,
    });
  }

  async function ready(overrides: Partial<Env> = {}): Promise<Env> {
    const env = testSecretEnv(overrides);
    await applyMigrations(env.DB);
    return env;
  }

  async function expectRefused(res: Response): Promise<void> {
    expect(res.status).toBe(503);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_not_configured");
  }

  it("answers create with 503 captcha_not_configured", async () => {
    await expectRefused(await createRaw(await ready(), "official-test"));
  });

  it("answers recover the same way", async () => {
    await expectRefused(await recoverRaw(await ready(), "A".repeat(32), "official-test"));
  });

  it("never contacts the verification service (refused before any token handling)", async () => {
    // An unknown token makes the siteverify stub throw; had it been called the
    // answer would be 503 captcha_unavailable instead.
    await expectRefused(await createRaw(await ready(), "unexpected-should-not-be-sent"));
  });

  it("creates no account and issues no session cookie", async () => {
    const env = await ready();
    const res = await createRaw(env, "official-test");
    expect(res.status).toBe(503);
    expect(cookiesOf(res)[SESSION_COOKIE]).toBeUndefined();
    const me = await callApi(env, "GET", "/api/auth/me");
    expect(((await me.json()) as { user: unknown }).user).toBeNull();
  });

  it.each([
    "http://127.0.0.1:8797/api/auth/guest",
    "http://localhost/api/auth/guest",
    "http://alai-muearai-api-dev.dd-labs.workers.dev/api/auth/guest",
  ])("is not swayed by a local-looking or dev request URL (%s)", async (url) => {
    await expectRefused(await createAt(await ready(), url));
  });

  it("is not swayed by request headers that claim a local development Worker", async () => {
    const env = await ready();
    const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"];
    if (csrf === undefined) throw new Error("no csrf cookie issued");
    const res = await callApi(env, "POST", "/api/auth/guest", {
      body: { turnstileToken: "official-test" },
      cookies: { "__Host-csrf": csrf },
      headers: {
        "X-CSRF-Token": csrf,
        "X-Environment": "local",
        "X-Local-Test": "true",
        "Cf-Worker": "localhost",
      },
    });
    await expectRefused(res);
  });

  it("is not swayed by a request.cf that claims a local development Worker, with or without an execution context", async () => {
    const env = await ready();
    const cf = { asOrganization: "local", country: "TH", city: "Bangkok" };
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
      props: {},
    };
    await expectRefused(await createAt(env, "http://127.0.0.1:8797/api/auth/guest", { cf }));
    await expectRefused(await createAt(env, "http://127.0.0.1:8797/api/auth/guest", { cf, ctx }));
    await expectRefused(await createAt(env, "http://127.0.0.1:8797/api/auth/guest"));
  });

  it("is not swayed by development-looking environment variables", async () => {
    const env = await ready({
      NODE_ENV: "development",
      ENVIRONMENT: "local",
      LOCAL_TEST: "true",
      TURNSTILE_LOCAL_TEST: "1",
      CF_ENVIRONMENT: "dev",
    } as Partial<Env>);
    await expectRefused(await createRaw(env, "official-test"));
  });

  it("hides the site key from /api/meta (no widget for a flow that would refuse)", async () => {
    const res = await callApi(await ready(), "GET", "/api/meta");
    expect(((await res.json()) as { turnstileSiteKey: string | null }).turnstileSiteKey).toBeNull();
  });

  it("is a controlled JSON error: security headers, request id, nothing secret logged", async () => {
    const res = await createRaw(await ready(), "official-test");
    expect(res.status).toBe(503);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    for (const header of ["X-Content-Type-Options", "Referrer-Policy", "Cache-Control", "X-Frame-Options"]) {
      expect(res.headers.get(header)).not.toBeNull();
    }
    expect(res.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
    const body = await res.text();
    expect(body).not.toContain(TURNSTILE_ALWAYS_PASS_TEST_SECRET);
    expect(body).not.toContain("1x0000");
    // The refusal is a typed HttpError: no operator log line at all, so no
    // secret value can reach console.error or the log intake.
    expect(consoleOutput).not.toContain(TURNSTILE_ALWAYS_PASS_TEST_SECRET);
  });

  it("grants no exemption to a secret that merely resembles the test one", async () => {
    const lookalike = TURNSTILE_ALWAYS_PASS_TEST_SECRET.slice(0, -1) + "B";
    const env = makeEnv({ TURNSTILE_SECRET_KEY: lookalike });
    await applyMigrations(env.DB);
    const res = await createRaw(env, "good-no-action");
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_failed");
  });
});

describe("a misconfiguration is answered inside the request error boundary", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  let logged = "";
  beforeEach(() => {
    logged = "";
    consoleError.mockReset();
    consoleError.mockImplementation((...args: unknown[]) => {
      logged += args.map(String).join(" ") + "\n";
    });
  });
  afterEach(() => {
    consoleError.mockReset();
  });

  it("a secret binding that throws while the config is read answers controlled JSON, not a rejection", async () => {
    const env = makeEnv();
    Object.defineProperty(env, "TURNSTILE_SECRET_KEY", {
      get() {
        throw new Error("binding read failed");
      },
    });
    await applyMigrations(env.DB);
    // No csrf cookie can be fetched first (every route shares the broken
    // config), so the guest request is sent bare: it must still be answered.
    const res = await callApi(env, "POST", "/api/auth/guest", { body: { turnstileToken: "good" } });
    expect([500, 503]).toContain(res.status);
    expect(((await res.json()) as ErrorBody).error.code).toMatch(/^(internal_error|captcha_not_configured)$/);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
    // The operator gets the sanitized description of the normal error path
    // (describeError masks the message); the raw error is not printed.
    expect(logged).toContain("Unhandled worker error");
    expect(logged).not.toContain("at ");
    // And the same request is answered through the deployable AND the
    // local-test handler alike — the boundary is shared.
    const viaLocal = await callApi(env, "POST", "/api/auth/guest", {
      app: localTestApp,
      body: { turnstileToken: "good" },
    });
    expect([500, 503]).toContain(viaLocal.status);
  });

  it("the same misconfiguration on a public read route is controlled JSON too", async () => {
    const env = makeEnv();
    Object.defineProperty(env, "TURNSTILE_SECRET_KEY", {
      get() {
        throw new Error("binding read failed");
      },
    });
    const res = await callApi(env, "GET", "/api/meta");
    expect([500, 503]).toContain(res.status);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("the local-test handler (the only one that accepts the test secret)", () => {
  function localEnv(overrides: Partial<Env> = {}): Env {
    return makeEnv({
      TURNSTILE_SECRET_KEY: TURNSTILE_ALWAYS_PASS_TEST_SECRET,
      TURNSTILE_EXPECTED_HOSTNAMES: "localhost,127.0.0.1",
      ...overrides,
    });
  }

  async function ready(overrides: Partial<Env> = {}): Promise<Env> {
    const env = localEnv(overrides);
    await applyMigrations(env.DB);
    return env;
  }

  it("advertises the site key, so the test widget renders", async () => {
    const env = await ready();
    const res = await callApi(env, "GET", "/api/meta", { app: localTestApp });
    expect(((await res.json()) as { turnstileSiteKey: string | null }).turnstileSiteKey).toBe(
      env.TURNSTILE_SITE_KEY,
    );
  });

  it("accepts Cloudflare's official test reply on create and recover", async () => {
    const env = await ready();
    const res = await createRaw(env, "official-test", localTestApp);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recoveryKey?: string };
    expect(body.recoveryKey).toBeDefined();
    expect((await recoverRaw(env, body.recoveryKey ?? "", "official-test", localTestApp)).status).toBe(200);
  });

  it("still requires the verification service to answer success", async () => {
    const env = await ready();
    expect((await createRaw(env, "reject", localTestApp)).status).toBe(403);
    expect((await createRaw(env, "", localTestApp)).status).toBe(400);
    expect((await createRaw(env, "http500", localTestApp)).status).toBe(503);
    expect((await createRaw(env, "badjson", localTestApp)).status).toBe(503);
    await expect(createGuest(env, { token: "throw" })).rejects.toThrow("503");
  });

  it("still fail-closes on a missing site key or hostname allowlist", async () => {
    for (const overrides of [{ TURNSTILE_SITE_KEY: "" }, { TURNSTILE_EXPECTED_HOSTNAMES: "" }]) {
      const env = await ready(overrides);
      const res = await createRaw(env, "official-test", localTestApp);
      expect(res.status).toBe(503);
      expect(((await res.json()) as ErrorBody).error.code).toBe("captcha_not_configured");
    }
  });

  it("grants no exemption to a secret that merely resembles the test one", async () => {
    const lookalike = TURNSTILE_ALWAYS_PASS_TEST_SECRET.slice(0, -1) + "B";
    const env = await ready({ TURNSTILE_SECRET_KEY: lookalike });
    const res = await createRaw(env, "official-test", localTestApp);
    expect(res.status).toBe(403);
  });

  it("keeps full action + hostname enforcement for a real secret", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    expect((await createRaw(env, "good-no-action", localTestApp)).status).toBe(403);
    expect((await createRaw(env, "good-no-hostname", localTestApp)).status).toBe(403);
    expect((await createRaw(env, "good-recover", localTestApp)).status).toBe(403);
    const strict = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "other.example" });
    await applyMigrations(strict.DB);
    expect((await createRaw(strict, "good", localTestApp)).status).toBe(403);
    expect((await createRaw(env, "good", localTestApp)).status).toBe(200);
  });
});

describe("only the deployable entry point is deployable", () => {
  it("wrangler.jsonc sets exactly one main, the normal entry point", () => {
    const config = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
    const mains = [...config.matchAll(/^\s*"main"\s*:\s*"([^"]+)"/gm)].map((match) => match[1]);
    expect(mains).toEqual(["src/worker/index.ts"]);
  });

  it("no other wrangler configuration exists to deploy", () => {
    const files = readdirSync(new URL("../../", import.meta.url)).filter((name) => name.startsWith("wrangler."));
    expect(files).toEqual(["wrangler.jsonc"]);
  });

  it("the Playwright webServer starts the local-test entry point", () => {
    const config = readFileSync(new URL("../../playwright.config.ts", import.meta.url), "utf8");
    expect(config).toContain("wrangler dev src/worker/index.local-test.ts --env dev");
  });
});
