/**
 * Route tests: Google login (Origin + signed session-bound CSRF-gated),
 * /api/auth/me, logout.
 *
 * Tags: tests, auth, google, csrf
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/index.ts, src/worker/auth/google.ts,
 *          src/worker/auth/csrf.ts, tests/worker/helpers.ts
 */

import { SESSION_COOKIE } from '../../src/worker/auth/session'
import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN,
  USER_A,
  applyMigrations,
  callApi,
  cookiesOf,
  CSRF_COOKIE,
  CSRF_TOKEN_PATTERN,
  loginAs,
  makeEnv,
  signGoogleJwt,
  signHs256Jwt,
  signRawJwt,
  type Env,
} from "./helpers";

/**
 * A real anonymous csrf token minted through the API (request-level): the
 * signed tokens are only valid as minted, so tests cannot hardcode values.
 */
async function anonCsrf(env: Env): Promise<string> {
  const res = await callApi(env, "GET", "/api/auth/me");
  const token = cookiesOf(res)[CSRF_COOKIE];
  if (token === undefined) throw new Error("GET /api/auth/me did not issue a csrf cookie");
  return token;
}

describe("POST /api/auth/google", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("rejects the login POST without a CSRF token", async () => {
    const credential = await signGoogleJwt(USER_A);
    const res = await callApi(env, "POST", "/api/auth/google", { body: { credential } });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("csrf_failed");
  });

  it("rejects a missing credential with 400", async () => {
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: {},
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "missing_credential",
    );
  });

  it("rejects an invalid token with 401", async () => {
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential: "not-a-jwt" },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_token");
  });

  it("rejects tokens for another OAuth audience", async () => {
    const credential = await signGoogleJwt(USER_A, { aud: "someone-elses-client-id" });
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
  });

  it("rejects unverified emails", async () => {
    const credential = await signGoogleJwt(USER_A, { emailVerified: false });
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "email_not_verified",
    );
  });

  it("rejects tokens expired an hour ago (beyond 60s skew)", async () => {
    const credential = await signGoogleJwt(USER_A, { expired: true });
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
  });

  it("rejects tokens without an exp claim", async () => {
    const credential = await signRawJwt({
      iss: "https://accounts.google.com",
      aud: "1234-alaitest.apps.googleusercontent.com",
      sub: "no-exp-sub",
      email: USER_A.email,
      email_verified: true,
      // note: no exp
    });
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
  });

  it("rejects HS256 tokens (algorithm confusion)", async () => {
    const credential = await signHs256Jwt(USER_A);
    const csrf = await anonCsrf(env);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
  });

  it("logs a valid user in: session cookie, csrf token, identity", async () => {
    const session = await loginAs(env, USER_A);
    expect(session.cookies[SESSION_COOKIE]).toBeDefined();
    expect(session.csrfToken).toMatch(CSRF_TOKEN_PATTERN);

    const res = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      user: { id: string; email: string; name: string | null; isAdmin: boolean } | null;
    };
    expect(body.user).not.toBeNull();
    expect(body.user?.email).toBe(USER_A.email);
    expect(body.user?.isAdmin).toBe(false);
  });

  it("marks configured admin emails as admin", async () => {
    const session = await loginAs(env, ADMIN);
    const res = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    const body = (await res.json()) as { user: { isAdmin: boolean } | null };
    expect(body.user?.isAdmin).toBe(true);
  });

  it("sets the session cookie HttpOnly and the csrf cookie readable", async () => {
    const me = await callApi(env, "GET", "/api/auth/me");
    const csrfCookie = res_cookies(me).find((c) => c.startsWith(`${CSRF_COOKIE}=`));
    expect(csrfCookie).toBeDefined();
    expect(csrfCookie).not.toContain("HttpOnly");
    expect(csrfCookie).toContain("Secure");
    expect(csrfCookie).toContain("Path=/");
    expect(csrfCookie).not.toContain("Domain="); // host-only (__Host- prefix)

    const csrf = cookiesOf(me)[CSRF_COOKIE];
    const credential = await signGoogleJwt(USER_A);
    const res = await callApi(env, "POST", "/api/auth/google", {
      body: { credential },
      cookies: { [CSRF_COOKIE]: csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    const sessionCookie = res_cookies(res).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(sessionCookie).toBeDefined();
    if (sessionCookie === undefined) return; // narrowed for the strict checks below
    expect(sessionCookie).toContain("HttpOnly");
    // Host-prefixed: the browser then refuses an injected twin with a Domain attribute.
    expect(sessionCookie.startsWith("__Host-session=")).toBe(true);
    expect(sessionCookie).not.toContain("Domain=");
    expect(sessionCookie).toContain("Secure");
    expect(sessionCookie).toContain("SameSite=Lax");
    // Login is a privilege transition: the csrf cookie ROTATES to a token
    // bound to the new session.
    const rotated = cookiesOf(res)[CSRF_COOKIE];
    expect(rotated).toBeDefined();
    expect(rotated).toMatch(CSRF_TOKEN_PATTERN);
    expect(rotated).not.toBe(csrf);
    expect(((await res.json()) as { csrfToken: string }).csrfToken).toBe(rotated);
  });
});

function res_cookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

describe("GET /api/auth/me + POST /api/auth/logout", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("returns user:null and a csrf token for anonymous users", async () => {
    const res = await callApi(env, "GET", "/api/auth/me");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: unknown; csrfToken: string };
    expect(body.user).toBeNull();
    expect(body.csrfToken).toMatch(CSRF_TOKEN_PATTERN);
    expect(cookiesOf(res)[CSRF_COOKIE]).toBe(body.csrfToken);
  });

  it("logs out: clears the session cookie", async () => {
    const session = await loginAs(env, USER_A);
    const res = await callApi(env, "POST", "/api/auth/logout", {
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
    expect(res.status).toBe(204);
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith("session="));
    expect(cleared).toContain("Max-Age=0");

    const after = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    const body = (await after.json()) as { user: unknown };
    expect(body.user).toBeNull();
  });

  it("requires CSRF to log out", async () => {
    const session = await loginAs(env, USER_A);
    const res = await callApi(env, "POST", "/api/auth/logout", { cookies: session.cookies });
    expect(res.status).toBe(403);
  });
});
