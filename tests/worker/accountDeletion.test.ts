/**
 * Account erasure (DELETE /api/auth/account): the owner's right to delete
 * the account together with every claim it owns — and to have every session
 * of that account stop working at once, on every device.
 *
 * Tags: tests, account-deletion, privacy, erasure, session
 * Model: glm-5.3-flash (ZCode)
 * Related: tests/worker/googleIdentity.test.ts (Google delete + re-sign-in), src/worker/index.ts (route), src/worker/db.ts (deleteUserAccount),
 *          src/worker/auth/session.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  cookiesOf,
  createGuest,
  loginAs,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import type { ClaimDTO } from "../../src/shared/api";

describe("DELETE /api/auth/account — erase the signed-in account", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  async function count(sql: string, ...params: string[]): Promise<number> {
    const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
    return Number(row?.n ?? 0);
  }

  async function createOwnClaim(session: AuthedSession): Promise<ClaimDTO> {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  const erase = (session: AuthedSession, withCsrf = true) =>
    callApi(env, "DELETE", "/api/auth/account", {
      cookies: session.cookies,
      ...(withCsrf ? { headers: { "X-CSRF-Token": session.csrfToken } } : {}),
    });

  it("refuses without a session and without the CSRF token", async () => {
    expect((await callApi(env, "DELETE", "/api/auth/account")).status).toBe(401);
    const a = await loginAs(env, USER_A);
    const res = await erase(a, false);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
    // Nothing was deleted.
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", a.userId)).toBe(1);
  });

  it("erases a guest account with its claims and ends the session", async () => {
    const guest = await createGuest(env);
    const claim = await createOwnClaim(guest);
    expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", guest.userId)).toBe(1);

    const res = await erase(guest);
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(true);

    // Every trace of the account is gone: claims, the key hash, the user row.
    expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", guest.userId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM guest_credentials WHERE user_id = ?1", guest.userId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", guest.userId)).toBe(0);

    // The cookie the browser still holds is dead…
    const me = await callApi(env, "GET", "/api/auth/me", { cookies: guest.cookies });
    expect(((await me.json()) as { user: unknown }).user).toBeNull();
    // …and so is every route it used to open.
    expect(
      (await callApi(env, "GET", `/api/claims/${claim.id}`, { cookies: guest.cookies })).status,
    ).toBe(401);

    // The recovery key no longer opens anything.
    const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"]!;
    const recover = await callApi(env, "POST", "/api/auth/guest/recover", {
      body: { recoveryKey: guest.recoveryKey, turnstileToken: "good-recover" },
      cookies: { "__Host-csrf": csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(recover.status).toBe(401);
    expect(recover.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(false);
  });

  it("erases a Google account, its identity row and its claims", async () => {
    const a = await loginAs(env, USER_A);
    await createOwnClaim(a);
    const res = await erase(a);
    expect(res.status).toBe(204);
    expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", a.userId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM google_identities WHERE user_id = ?1", a.userId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", a.userId)).toBe(0);
  });

  it("ends EVERY session of the account, not just the one that asked", async () => {
    const here = await loginAs(env, USER_A);
    const otherDevice = await loginAs(env, USER_A); // a second, independent session
    expect((await erase(here)).status).toBe(204);
    expect(
      (await callApi(env, "GET", "/api/claims", { cookies: otherDevice.cookies })).status,
    ).toBe(401);
  });

  it("never touches anyone else's data", async () => {
    const a = await loginAs(env, USER_A);
    const b = await loginAs(env, USER_B);
    const claimOfB = await createOwnClaim(b);
    expect((await erase(a)).status).toBe(204);
    const stillThere = await callApi(env, "GET", `/api/claims/${claimOfB.id}`, {
      cookies: b.cookies,
    });
    expect(stillThere.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", b.userId)).toBe(1);
  });
});
