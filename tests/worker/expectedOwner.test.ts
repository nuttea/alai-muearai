/**
 * Expected-owner precondition (X-Account-Id): the server half of the
 * "two tabs, two accounts" guard (src/worker/auth/expectedOwner.ts).
 *
 * For every route that needs a session AND mutates:
 *   - a header equal to the session's user id → normal behaviour;
 *   - a DIFFERENT header → 409 account_mismatch and NO change in the database
 *     (rows and counts are asserted, not just the status);
 *   - no header → accepted (older clients, requests not tied to a page).
 * Reads, the login routes and /health are unaffected: a header naming
 * somebody else changes nothing there.
 *
 * Tags: tests, security, expected-owner, account-mismatch, two-tabs
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/auth/expectedOwner.ts, src/worker/app.ts,
 *          tests/worker/accountDeletion.test.ts, tests/worker/recovery_key.test.ts,
 *          e2e/account-mismatch.spec.ts, docs/api.md
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  cookiesOf,
  createGuest,
  datadogLogPosts,
  loginAs,
  makeEnv,
  recoverGuest,
  signGoogleJwt,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import { ACCOUNT_MISMATCH_CODE, EXPECTED_OWNER_HEADER } from "../../src/worker/auth/expectedOwner";
import { CSRF_COOKIE } from "../../src/worker/auth/csrf";
import type { ClaimDTO } from "../../src/shared/api";

const MISMATCH_BODY = { error: { code: ACCOUNT_MISMATCH_CODE, message: expect.any(String) } };

/** A claim's parts key: the part's stable id when it has one, else its index. */
function partKeyOf(claim: ClaimDTO): string {
  return claim.parts[0]?.id ?? "0";
}

describe("X-Account-Id — the expected-owner precondition", () => {
  let env: Env;
  let a: AuthedSession;
  let b: AuthedSession;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    a = await loginAs(env, USER_A);
    b = await loginAs(env, USER_B);
    datadogLogPosts.length = 0;
  });

  async function count(sql: string, ...params: string[]): Promise<number> {
    const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
    return Number(row?.n ?? 0);
  }

  async function claimRow(id: string): Promise<Record<string, unknown>> {
    return (await env.DB.prepare("SELECT * FROM claims WHERE id = ?1").bind(id).first()) as Record<string, unknown>;
  }

  /** The guest key hash and the account version — the two things a rotation changes. */
  async function keyState(userId: string): Promise<{ hash: unknown; version: unknown }> {
    const row = await env.DB.prepare(
      "SELECT g.key_hash AS hash, u.account_version AS version FROM guest_credentials g JOIN users u ON u.id = g.user_id WHERE g.user_id = ?1",
    ).bind(userId).first<{ hash: unknown; version: unknown }>();
    return { hash: row?.hash ?? null, version: row?.version ?? null };
  }

  /** A mutating call as `who`, naming `expected` (undefined = no header). */
  function call(
    method: string,
    path: string,
    who: AuthedSession,
    expected: string | undefined,
    body?: unknown,
  ): Promise<Response> {
    return callApi(env, method, path, {
      body,
      cookies: who.cookies,
      headers: {
        "X-CSRF-Token": who.csrfToken,
        ...(expected === undefined ? {} : { [EXPECTED_OWNER_HEADER]: expected }),
      },
    });
  }

  async function createOwnClaim(who: AuthedSession, expected = who.userId): Promise<ClaimDTO> {
    const res = await call("POST", "/api/claims", who, expected, validClaim());
    expect(res.status).toBe(201);
    return ((await res.json()) as { claim: ClaimDTO }).claim;
  }

  async function expectMismatch(res: Response): Promise<void> {
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toEqual(MISMATCH_BODY);
    // No account id leaks in the answer — neither the session's nor the header's.
    const text = JSON.stringify(body);
    expect(text).not.toContain(a.userId);
    expect(text).not.toContain(b.userId);
  }

  it("answers 409 account_mismatch without an id, and logs none", async () => {
    const res = await call("POST", "/api/claims", a, b.userId, validClaim());
    await expectMismatch(res);
    // The request log line carries method + route + status only.
    for (const post of datadogLogPosts) {
      expect(post.body).not.toContain(a.userId);
      expect(post.body).not.toContain(b.userId);
    }
  });

  it("is checked only AFTER the CSRF proof (a bad token is 403, not 409)", async () => {
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: a.cookies,
      headers: { "X-CSRF-Token": "not-the-token", [EXPECTED_OWNER_HEADER]: b.userId },
    });
    expect(res.status).toBe(403);
  });

  it("supplements, never replaces, authorization (a stranger's row stays 404)", async () => {
    const claim = await createOwnClaim(b);
    const res = await call("DELETE", `/api/claims/${claim.id}`, a, a.userId);
    expect(res.status).toBe(404);
    expect(await count("SELECT COUNT(*) AS n FROM claims WHERE id = ?1", claim.id)).toBe(1);
  });

  describe("POST /api/claims", () => {
    it("matching header → creates for the session's account", async () => {
      const claim = await createOwnClaim(a);
      expect(claim.id).toMatch(/^[0-9a-f]{24}$/);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", a.userId)).toBe(1);
    });

    it("mismatching header → 409 and nothing is created for anyone", async () => {
      const res = await call("POST", "/api/claims", a, b.userId, validClaim());
      await expectMismatch(res);
      expect(await count("SELECT COUNT(*) AS n FROM claims")).toBe(0);
    });

    it("absent header → accepted", async () => {
      const res = await call("POST", "/api/claims", a, undefined, validClaim());
      expect(res.status).toBe(201);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", a.userId)).toBe(1);
    });
  });

  describe("PATCH /api/claims/:id", () => {
    it("matching → updates; absent → updates", async () => {
      const claim = await createOwnClaim(a);
      const ok = await call("PATCH", `/api/claims/${claim.id}`, a, a.userId, { completedDate: "2026-03-01" });
      expect(ok.status).toBe(200);
      const absent = await call("PATCH", `/api/claims/${claim.id}`, a, undefined, { completedDate: "2026-03-02" });
      expect(absent.status).toBe(200);
      expect(((await absent.json()) as { claim: ClaimDTO }).claim.completedDate).toBe("2026-03-02");
    });

    it("mismatching → 409 and the row is unchanged", async () => {
      const claim = await createOwnClaim(a);
      const before = await claimRow(claim.id);
      const res = await call("PATCH", `/api/claims/${claim.id}`, a, b.userId, { completedDate: "2026-03-01" });
      await expectMismatch(res);
      expect(await claimRow(claim.id)).toEqual(before);
    });
  });

  describe("PATCH /api/claims/:id/parts/:key", () => {
    it("matching → records the arrival; absent → records it", async () => {
      const claim = await createOwnClaim(a);
      const path = `/api/claims/${claim.id}/parts/${partKeyOf(claim)}`;
      expect((await call("PATCH", path, a, a.userId, { arrivedDate: "2026-02-01" })).status).toBe(200);
      const absent = await call("PATCH", path, a, undefined, { arrivedDate: "2026-02-02" });
      expect(absent.status).toBe(200);
      expect(((await absent.json()) as { claim: ClaimDTO }).claim.parts[0]?.arrivedDate).toBe("2026-02-02");
    });

    it("mismatching → 409 and the parts array is unchanged", async () => {
      const claim = await createOwnClaim(a);
      const before = await claimRow(claim.id);
      const res = await call("PATCH", `/api/claims/${claim.id}/parts/${partKeyOf(claim)}`, a, b.userId, { arrivedDate: "2026-02-01" });
      await expectMismatch(res);
      expect(await claimRow(claim.id)).toEqual(before);
    });
  });

  describe("DELETE /api/claims/:id", () => {
    it("matching → deletes; absent → deletes", async () => {
      const first = await createOwnClaim(a);
      expect((await call("DELETE", `/api/claims/${first.id}`, a, a.userId)).status).toBe(204);
      const second = await createOwnClaim(a);
      expect((await call("DELETE", `/api/claims/${second.id}`, a, undefined)).status).toBe(204);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", a.userId)).toBe(0);
    });

    it("mismatching → 409 and the claim survives unchanged", async () => {
      const claim = await createOwnClaim(a);
      const before = await claimRow(claim.id);
      const res = await call("DELETE", `/api/claims/${claim.id}`, a, b.userId);
      await expectMismatch(res);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE id = ?1", claim.id)).toBe(1);
      expect(await claimRow(claim.id)).toEqual(before);
    });
  });

  describe("POST /api/auth/guest/rotate", () => {
    it("matching → rotates; absent → rotates", async () => {
      const guest = await createGuest(env);
      const res = await call("POST", "/api/auth/guest/rotate", guest, guest.userId, { currentKey: guest.recoveryKey });
      expect(res.status).toBe(200);
      expect(typeof ((await res.json()) as { recoveryKey: unknown }).recoveryKey).toBe("string");
      const second = await createGuest(env);
      expect((await call("POST", "/api/auth/guest/rotate", second, undefined, { currentKey: second.recoveryKey })).status).toBe(200);
    });

    it("mismatching → 409 and the key hash and account version are unchanged", async () => {
      const guest = await createGuest(env);
      const before = await keyState(guest.userId);
      const res = await call("POST", "/api/auth/guest/rotate", guest, a.userId, { currentKey: guest.recoveryKey });
      await expectMismatch(res);
      expect(await keyState(guest.userId)).toEqual(before);
      // The OLD key still signs in: nothing was rotated.
      const again = await recoverGuest(env, guest.recoveryKey);
      expect(again.userId).toBe(guest.userId);
    });
  });

  describe("DELETE /api/auth/account", () => {
    it("matching → erases", async () => {
      await createOwnClaim(b);
      expect((await call("DELETE", "/api/auth/account", b, b.userId)).status).toBe(204);
      expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", b.userId)).toBe(0);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", b.userId)).toBe(0);
    });

    it("mismatching → 409 and the account, its claims and its session survive", async () => {
      await createOwnClaim(b);
      const res = await call("DELETE", "/api/auth/account", b, a.userId);
      await expectMismatch(res);
      expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", b.userId)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?1", b.userId)).toBe(1);
      // The refusal ended no session: the same cookie still works.
      const me = await callApi(env, "GET", "/api/auth/me", { cookies: b.cookies });
      expect(((await me.json()) as { user: { id: string } | null }).user?.id).toBe(b.userId);
      // The other account was not touched either.
      expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", a.userId)).toBe(1);
    });

    it("absent header → erases", async () => {
      expect((await call("DELETE", "/api/auth/account", b, undefined)).status).toBe(204);
      expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", b.userId)).toBe(0);
    });
  });

  describe("reads never look at the header", () => {
    it("GET /api/claims, /api/claims/:id, /api/meta, /api/stats, /api/auth/me, /health", async () => {
      const claim = await createOwnClaim(a);
      // A's cookie with a header naming B: still A's own, unchanged answers.
      const as = (path: string) =>
        callApi(env, "GET", path, { cookies: a.cookies, headers: { [EXPECTED_OWNER_HEADER]: b.userId } });
      const list = await as("/api/claims");
      expect(list.status).toBe(200);
      expect(((await list.json()) as { claims: ClaimDTO[] }).claims.map((c) => c.id)).toEqual([claim.id]);
      expect((await as(`/api/claims/${claim.id}`)).status).toBe(200);
      expect((await as("/api/meta")).status).toBe(200);
      expect((await as("/api/stats")).status).toBe(200);
      const me = await as("/api/auth/me");
      expect(((await me.json()) as { user: { id: string } | null }).user?.id).toBe(a.userId);
      expect((await as("/health")).status).toBe(200);
    });
  });

  describe("login routes are untouched", () => {
    /** A fresh anonymous csrf cookie + token, as a sign-in page holds. */
    async function anonCsrf(): Promise<string> {
      const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))[CSRF_COOKIE];
      if (csrf === undefined) throw new Error("no csrf cookie");
      return csrf;
    }

    it("POST /api/auth/google signs in whoever the credential says, whatever the header", async () => {
      const credential = await signGoogleJwt(USER_A);
      const csrf = await anonCsrf();
      const res = await callApi(env, "POST", "/api/auth/google", {
        body: { credential },
        cookies: { [CSRF_COOKIE]: csrf },
        headers: { "X-CSRF-Token": csrf, [EXPECTED_OWNER_HEADER]: b.userId },
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { user: { id: string } }).user.id).toBe(a.userId);
    });

    it("POST /api/auth/guest creates an account whatever the header", async () => {
      const csrf = await anonCsrf();
      const res = await callApi(env, "POST", "/api/auth/guest", {
        body: { turnstileToken: "good" },
        cookies: { [CSRF_COOKIE]: csrf },
        headers: { "X-CSRF-Token": csrf, [EXPECTED_OWNER_HEADER]: b.userId },
      });
      expect(res.status).toBe(200);
      const created = (await res.json()) as { user: { id: string } };
      expect(created.user.id).not.toBe(b.userId);
      expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?1", created.user.id)).toBe(1);
    });

    it("POST /api/auth/guest/recover signs the key's account in, whatever the header", async () => {
      const guest = await createGuest(env);
      const csrf = await anonCsrf();
      const res = await callApi(env, "POST", "/api/auth/guest/recover", {
        body: { recoveryKey: guest.recoveryKey, turnstileToken: "good-recover" },
        cookies: { [CSRF_COOKIE]: csrf },
        headers: { "X-CSRF-Token": csrf, [EXPECTED_OWNER_HEADER]: b.userId },
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { user: { id: string } }).user.id).toBe(guest.userId);
    });

    it("POST /api/auth/logout ends the session whatever the header", async () => {
      const res = await callApi(env, "POST", "/api/auth/logout", {
        body: {},
        cookies: a.cookies,
        headers: { "X-CSRF-Token": a.csrfToken, [EXPECTED_OWNER_HEADER]: b.userId },
      });
      expect(res.status).toBe(204);
      const me = await callApi(env, "GET", "/api/auth/me", { cookies: a.cookies });
      expect(((await me.json()) as { user: unknown }).user).toBeNull();
    });
  });
});
