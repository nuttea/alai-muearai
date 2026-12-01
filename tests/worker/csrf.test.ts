/**
 * REQUEST-LEVEL CSRF tests (through app.fetch, not unit helpers): Origin
 * enforcement, signed session-bound token transitions (login, logout,
 * rotate, cross-user binding), legacy cookie rejection, and the clear 503
 * fail-closed errors for missing secrets.
 *
 * Tags: tests, csrf, security, origin, request-level
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/csrf.ts, src/worker/http.ts (requireTrustedOrigin),
 *          src/worker/index.ts, tests/worker/helpers.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  callApi,
  cookiesOf,
  CSRF_COOKIE,
  CSRF_TOKEN_PATTERN,
  createGuest,
  loginAs,
  makeEnv,
  USER_A,
  USER_B,
  validClaim,
  WORKER_ORIGIN,
  type Env,
  type GuestSession,
} from "./helpers";

const EVIL_ORIGIN = "https://evil.example";

/** Mint a fresh anonymous token pair through the API. */
async function anonCsrf(env: Env): Promise<{ token: string; cookies: Record<string, string> }> {
  const res = await callApi(env, "GET", "/api/auth/me");
  const cookies = cookiesOf(res);
  const token = cookies[CSRF_COOKIE];
  if (token === undefined) throw new Error("GET /api/auth/me did not issue a csrf cookie");
  return { token, cookies };
}

describe("Origin enforcement (mutating /api requests)", () => {
  let env: Env;
  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("rejects a mutating POST with no Origin and no Referer", async () => {
    const { token } = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential: "x" },
      cookies: { [CSRF_COOKIE]: token },
      headers: { "X-CSRF-Token": token, Origin: "" },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("origin_failed");
  });

  it("rejects a cross-origin POST before any handler work", async () => {
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential: "x" },
      headers: { Origin: EVIL_ORIGIN },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("origin_failed");
  });

  it("rejects a POST whose Referer (fallback) is cross-origin", async () => {
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential: "x" },
      headers: { Origin: "", Referer: `${EVIL_ORIGIN}/login` },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("origin_failed");
  });

  it("accepts the Referer fallback when Origin is absent (same-origin)", async () => {
    const { token } = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: {}, // 400 missing_credential — proves the origin gate passed
      cookies: { [CSRF_COOKIE]: token },
      headers: {
        "X-CSRF-Token": token,
        Origin: "", // omitted by the caller: simulates no Origin header
        Referer: `${WORKER_ORIGIN}/signin`,
      },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "missing_credential",
    );
  });

  it("accepts a PUBLIC_ORIGINS allowlisted Origin on mutating requests", async () => {
    const corsEnv = makeEnv({ PUBLIC_ORIGINS: "https://app.example" });
    await applyMigrations(corsEnv.DB);
    const { token } = await anonCsrf(corsEnv);
    const res = await callApi(corsEnv, "POST", "/api/auth/google", {
      body: {}, // 400 missing_credential — proves the origin gate passed
      cookies: { [CSRF_COOKIE]: token },
      headers: { "X-CSRF-Token": token, Origin: "https://app.example" },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "missing_credential",
    );
    // CORS also echoes the allowlisted origin on the response.
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example");
  });

  it("rejects an Origin that is not allowlisted even with PUBLIC_ORIGINS set", async () => {
    const corsEnv = makeEnv({ PUBLIC_ORIGINS: "https://app.example" });
    await applyMigrations(corsEnv.DB);
    const res = await callApi(corsEnv, "POST", "/api/auth/google", {
      body: { credential: "x" },
      headers: { Origin: "https://nearby-app.example" },
    });
    expect(res.status).toBe(403);
  });

  it("does not require Origin on GET routes", async () => {
    const res = await callApi(env, "GET", "/api/meta", { headers: { Origin: "" } });
    expect(res.status).toBe(200);
  });

  it("does not require Origin on CORS preflight (OPTIONS)", async () => {
    const res = await callApi(env, "OPTIONS", "/api/claims", {
      headers: { Origin: EVIL_ORIGIN },
    });
    expect(res.status).toBe(204); // preflight is answered; the POST would not be
  });
});

describe("Signed session-bound token transitions (request-level)", () => {
  let env: Env;
  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  async function createClaimWith(session: {
    cookies: Record<string, string>;
    csrfToken: string;
  }): Promise<Response> {
    return callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
  }

  it("rotates the token at login: the pre-login anon token stops working", async () => {
    const anon = await anonCsrf(env);
    const session = await loginAs(env, USER_A);

    // Stale replay: anon token + session cookie → binding mismatch → 403.
    const replay = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: session.cookies,
      headers: { "X-CSRF-Token": anon.token },
    });
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");

    // The minted session-bound token drives the same request fine.
    expect((await createClaimWith(session)).status).toBe(201);
  });

  it("binds the token to the session: user A's token cannot drive user B", async () => {
    const a = await loginAs(env, USER_A);
    const b = await loginAs(env, USER_B);

    const stolen = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: b.cookies,
      headers: { "X-CSRF-Token": a.csrfToken },
    });
    expect(stolen.status).toBe(403);
    expect(((await stolen.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
  });

  it("kills the session-bound token at logout (binding falls back to anon)", async () => {
    const session = await loginAs(env, USER_A);
    const logout = await callApi(env, "POST", "/api/auth/logout", {
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
    expect(logout.status).toBe(204);
    // Logout rotated the csrf cookie back to an anon-bound token.
    const fresh = cookiesOf(logout)[CSRF_COOKIE];
    expect(fresh).toBeDefined();
    expect(fresh).toMatch(CSRF_TOKEN_PATTERN);
    expect(fresh).not.toBe(session.csrfToken);

    // The old token no longer verifies: the presented session is revoked, so
    // the binding is anon while the token is session-bound. /api/auth/google
    // has no session precheck — CSRF is its first gate — so the rejection is
    // csrf_failed, proving the binding-level kill (not a mere 401).
    const after = await callApi(env, "POST", "/api/auth/google", {
      body: { credential: "x" },
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
    expect(after.status).toBe(403);
    expect(((await after.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
  });

  it("rotates the token at guest key rotation and invalidates the old one", async () => {
    const guest: GuestSession = await createGuest(env);
    const rotate = await callApi(env, "POST", "/api/auth/guest/rotate", {
      body: { currentKey: guest.recoveryKey },
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(rotate.status).toBe(200);
    const body = (await rotate.json()) as { csrfToken: string };
    const rotatedCookie = cookiesOf(rotate)[CSRF_COOKIE];
    expect(body.csrfToken).toMatch(CSRF_TOKEN_PATTERN);
    expect(body.csrfToken).not.toBe(guest.csrfToken);
    expect(rotatedCookie).toBe(body.csrfToken); // body token and cookie agree

    // The OLD token is bound to a session the rotation killed: the claims
    // route's session precheck answers 401 (the identity is gone) — and even
    // routes without a precheck would reject the stale binding (403), as the
    // logout test proves.
    const stale = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(stale.status).toBe(401);
    expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("unauthorized");

    // The new token + the cookies the rotate response set (new session AND
    // new csrf) work together.
    const fresh = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: { ...guest.cookies, ...cookiesOf(rotate) },
      headers: { "X-CSRF-Token": body.csrfToken },
    });
    expect(fresh.status).toBe(201);
  });

  it("rejects the legacy unsigned 64-hex csrf cookie", async () => {
    const session = await loginAs(env, USER_A);
    const legacy = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: { ...session.cookies, [CSRF_COOKIE]: "c".repeat(64) },
      headers: { "X-CSRF-Token": "c".repeat(64) },
    });
    expect(legacy.status).toBe(403);
    expect(((await legacy.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
  });

  it("minting clears the legacy csrf cookie alongside the new one", async () => {
    const res = await callApi(env, "GET", "/api/auth/me");
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${CSRF_COOKIE}=`))).toBe(true);
    const legacyClear = setCookies.find((c) => c.startsWith("csrf=;"));
    expect(legacyClear).toBeDefined();
    expect(legacyClear).toContain("Max-Age=0");
  });

  it("rotates a minted token when the cookie value is tampered", async () => {
    const first = await anonCsrf(env);
    const [nonce, sig] = first.token.split(".");
    const tampered = `${nonce!}${sig!.slice(0, 2)}.${sig!.slice(2)}`;
    const res = await callApi(env, "GET", "/api/auth/me", {
      cookies: { [CSRF_COOKIE]: tampered },
    });
    const reminted = cookiesOf(res)[CSRF_COOKIE];
    expect(reminted).toMatch(CSRF_TOKEN_PATTERN);
    expect(reminted).not.toBe(tampered);
    expect(((await res.json()) as { csrfToken: string }).csrfToken).toBe(reminted);
  });
});

describe("Missing secrets fail closed with CLEAR errors (no secret values)", () => {
  it("503 session_secret_missing on GET minting when SESSION_SECRET is empty", async () => {
    const env = makeEnv({ SESSION_SECRET: "" });
    await applyMigrations(env.DB);
    const res = await callApi(env, "GET", "/api/auth/me");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("session_secret_missing");
    // The client-facing message is generic — it never names the env var VALUE.
    expect(body.error.message).not.toContain("vitest-session-secret");
  });

  it("503 session_secret_missing on a mutating POST when SESSION_SECRET is empty", async () => {
    const env = makeEnv({ SESSION_SECRET: "" });
    await applyMigrations(env.DB);
    // Format-valid token pair so verification reaches the signing step, which
    // is where the missing secret refuses (a malformed token would 403 first).
    const fake = `${"a".repeat(64)}.${"A".repeat(43)}`;
    const res = await callApi(env, "POST", "/api/auth/logout", {
      body: {},
      cookies: { [CSRF_COOKIE]: fake },
      headers: { "X-CSRF-Token": fake },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "session_secret_missing",
    );
  });

  it("503 recovery_secret_missing on guest create when GUEST_RECOVERY_SECRET is empty", async () => {
    const env = makeEnv({ GUEST_RECOVERY_SECRET: "" });
    await applyMigrations(env.DB);
    const { token } = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/guest", {
      body: { turnstileToken: "good" },
      cookies: { [CSRF_COOKIE]: token },
      headers: { "X-CSRF-Token": token },
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("recovery_secret_missing");
    expect(body.error.message).not.toContain("vitest-guest-recovery-secret");
  });

  it("503 recovery_secret_missing on guest recover when GUEST_RECOVERY_SECRET is empty", async () => {
    const env = makeEnv({ GUEST_RECOVERY_SECRET: "" });
    await applyMigrations(env.DB);
    const { token } = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/guest/recover", {
      body: { recoveryKey: "AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAAA", turnstileToken: "good-recover" },
      cookies: { [CSRF_COOKIE]: token },
      headers: { "X-CSRF-Token": token },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "recovery_secret_missing",
    );
  });

  it("csrf failure stays 403 (not 503) while secrets are configured", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    // Logout has no session precheck, so CSRF is the first gate on the route.
    const res = await callApi(env, "POST", "/api/auth/logout", { body: {} });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
  });
});
