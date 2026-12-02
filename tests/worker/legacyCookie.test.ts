/**
 * Only the __Host- prefixed session cookie is read. The name used before the
 * prefix ("session") is never accepted, even with a perfectly valid token: a
 * sibling subdomain able to plant a cookie under the old name could
 * otherwise put a visitor to work inside the attacker's account. It is still
 * cleared on sign-out and erasure so an old cookie does not linger.
 *
 * Tags: tests, session, cookies, cookie-injection, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/auth/session.ts, src/worker/app.ts (session lookup),
 *          tests/worker/auth.test.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import { SESSION_COOKIE, LEGACY_SESSION_COOKIES } from "../../src/worker/auth/session";
import {
  USER_A,
  applyMigrations,
  callApi,
  cookiesOf,
  loginAs,
  makeEnv,
} from "./helpers";
import type { AuthedSession, Env } from "./helpers";

describe("session cookie name", () => {
  let env: Env;
  let session: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    session = await loginAs(env, USER_A);
  });

  it("the __Host- cookie is the one accepted", async () => {
    const token = session.cookies[SESSION_COOKIE];
    expect(token).toBeDefined();
    const res = await callApi(env, "GET", "/api/claims", { cookies: { [SESSION_COOKIE]: token } });
    expect(res.status).toBe(200);
  });

  it.each([...LEGACY_SESSION_COOKIES])("a valid token under the old name %s is refused", async (name) => {
    const token = session.cookies[SESSION_COOKIE];
    const res = await callApi(env, "GET", "/api/claims", { cookies: { [name]: token } });
    expect(res.status).toBe(401);
  });

  it("the old name never overrides or rescues a missing prefixed cookie", async () => {
    const token = session.cookies[SESSION_COOKIE];
    const res = await callApi(env, "GET", "/api/claims", {
      cookies: { session: token, [SESSION_COOKIE]: "tampered" },
    });
    expect(res.status).toBe(401);
  });

  it("sign-out still clears the old name too", async () => {
    const res = await callApi(env, "POST", "/api/auth/logout", {
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
    expect(res.status).toBe(204);
    const cleared = cookiesOf(res);
    expect(cleared[SESSION_COOKIE]).toBe("");
    for (const name of LEGACY_SESSION_COOKIES) expect(cleared[name]).toBe("");
  });
});
