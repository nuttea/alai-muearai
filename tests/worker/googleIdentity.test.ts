/**
 * Google identity mapping (migration 0007): a Google account is resolved
 * through google_identities.google_sub and carries an opaque internal
 * users.id. Deleting the account and signing in again creates a NEW account
 * under a NEW id, so no cookie issued before the deletion works again; an
 * ordinary repeat sign-in returns to the same account and claims.
 *
 * Tags: tests, google, identity, account-deletion, session, migration
 * Model: glm-5.4 (ZCode)
 * Related: migrations/0007_google_identity_subject.sql, src/worker/db.ts
 *          (resolveGoogleUser), src/worker/index.ts (auth/google route,
 *          session validity check), tests/worker/accountDeletion.test.ts,
 *          tests/worker/helpers.ts
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN,
  CSRF_COOKIE,
  USER_A,
  applyMigrations,
  applyMigrationsUpTo,
  callApi,
  cookiesOf,
  createGuest,
  loginAs,
  makeEnv,
  signGoogleJwt,
  validClaim,
  type AuthedSession,
  type Env,
  type TestIdentity,
} from "./helpers";
import type { ClaimAdminDTO, ClaimDTO, UserDTO } from "../../src/shared/api";

interface SignInResult {
  status: number;
  session: AuthedSession;
  user: UserDTO;
}

/** One raw POST /api/auth/google — returns whatever the Worker answered. */
async function googleSignIn(env: Env, identity: TestIdentity): Promise<SignInResult> {
  const me = await callApi(env, "GET", "/api/auth/me");
  const preCookies = cookiesOf(me);
  const csrf = preCookies[CSRF_COOKIE];
  if (csrf === undefined) throw new Error("GET /api/auth/me did not issue a csrf cookie");
  const credential = await signGoogleJwt(identity);
  const res = await callApi(env, "POST", "/api/auth/google", {
    body: { credential },
    cookies: { [CSRF_COOKIE]: csrf },
    headers: { "X-CSRF-Token": csrf },
  });
  if (res.status !== 200) {
    throw new Error(`google sign-in failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as { user: UserDTO; csrfToken: string };
  return {
    status: res.status,
    session: { cookies: { ...preCookies, ...cookiesOf(res) }, csrfToken: body.csrfToken, userId: body.user.id },
    user: body.user,
  };
}

async function count(env: Env, sql: string, ...params: string[]): Promise<number> {
  const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function createClaim(env: Env, session: AuthedSession, notes: string): Promise<ClaimDTO> {
  const res = await callApi(env, "POST", "/api/claims", {
    body: validClaim({ notes }),
    cookies: session.cookies,
    headers: { "X-CSRF-Token": session.csrfToken },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { claim: ClaimDTO }).claim;
}

async function listOwnClaims(env: Env, session: AuthedSession): Promise<Response> {
  return callApi(env, "GET", "/api/claims", { cookies: session.cookies });
}

describe("POST /api/auth/google — identity resolved through the subject column", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("a first sign-in creates one account with a fresh internal id that is NOT the subject", async () => {
    const { session, user } = await googleSignIn(env, USER_A);
    expect(user.id).not.toBe(USER_A.sub);
    expect(user.id).toMatch(/^google-[0-9a-f]{24}$/);
    expect(user).toMatchObject({ identity: "google", email: USER_A.email, name: USER_A.name });
    expect(await count(env, "SELECT COUNT(*) AS n FROM users")).toBe(1);
    expect(
      await count(env, "SELECT COUNT(*) AS n FROM google_identities WHERE google_sub = ?1 AND user_id = ?2", USER_A.sub, session.userId),
    ).toBe(1);
    // The session the response handed out is the one the database returned.
    expect((await listOwnClaims(env, session)).status).toBe(200);
  });

  it("a second ordinary sign-in returns the SAME account with its claims intact", async () => {
    const first = await googleSignIn(env, USER_A);
    const claim = await createClaim(env, first.session, "kept");

    const second = await googleSignIn(env, { ...USER_A, name: "A Renamed" });
    expect(second.user.id).toBe(first.user.id);
    expect(await count(env, "SELECT COUNT(*) AS n FROM users")).toBe(1);
    expect(await count(env, "SELECT COUNT(*) AS n FROM google_identities")).toBe(1);

    const listed = await listOwnClaims(env, second.session);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { claims: ClaimDTO[] }).claims.map((c) => c.id)).toEqual([claim.id]);
    // The first device's session is still valid too — nothing was invalidated.
    expect((await listOwnClaims(env, first.session)).status).toBe(200);
    // Profile data from the newer sign-in is refreshed on the same row.
    const me = await callApi(env, "GET", "/api/auth/me", { cookies: second.session.cookies });
    expect(((await me.json()) as { user: UserDTO }).user.name).toBe("A Renamed");
  });

  it("after delete, BOTH pre-deletion cookies are rejected and a re-sign-in gets a new, empty account", async () => {
    const here = await loginAs(env, USER_A);
    const otherDevice = await loginAs(env, USER_A); // independent second session
    const oldId = here.userId;
    await createClaim(env, here, "gone with the account");
    expect((await listOwnClaims(env, otherDevice)).status).toBe(200);

    const erased = await callApi(env, "DELETE", "/api/auth/account", {
      cookies: here.cookies,
      headers: { "X-CSRF-Token": here.csrfToken },
    });
    expect(erased.status).toBe(204);

    // Sign in again with the same Google subject: a NEW internal id.
    const again = await googleSignIn(env, USER_A);
    expect(again.user.id).not.toBe(oldId);
    expect(again.user.id).not.toBe(USER_A.sub);

    // Both old cookies are dead on an authenticated route, and signed out.
    for (const stale of [here, otherDevice]) {
      expect((await listOwnClaims(env, stale)).status).toBe(401);
      const me = await callApi(env, "GET", "/api/auth/me", { cookies: stale.cookies });
      expect(((await me.json()) as { user: unknown }).user).toBeNull();
    }
    // The new cookie works…
    const fresh = await listOwnClaims(env, again.session);
    expect(fresh.status).toBe(200);
    // …and the recreated account starts with zero claims.
    expect(((await fresh.json()) as { claims: ClaimDTO[] }).claims).toEqual([]);

    // Exactly one account and one mapping exist for the subject; the old id is gone for good.
    expect(await count(env, "SELECT COUNT(*) AS n FROM users")).toBe(1);
    expect(await count(env, "SELECT COUNT(*) AS n FROM users WHERE id = ?1", oldId)).toBe(0);
    expect(await count(env, "SELECT COUNT(*) AS n FROM google_identities WHERE google_sub = ?1", USER_A.sub)).toBe(1);
    expect(await count(env, "SELECT COUNT(*) AS n FROM claims")).toBe(0);
  });

  it("two simultaneous first sign-ins by the same subject produce ONE account, ONE mapping and one working session", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 6 }, () => googleSignIn(env, USER_A)),
    );
    const ids = new Set(attempts.map((a) => a.user.id));
    expect(ids.size).toBe(1);
    const [winnerId] = [...ids];
    expect(winnerId).not.toBe(USER_A.sub);
    expect(await count(env, "SELECT COUNT(*) AS n FROM users")).toBe(1); // no orphan user row
    expect(await count(env, "SELECT COUNT(*) AS n FROM google_identities WHERE google_sub = ?1 AND user_id = ?2", USER_A.sub, winnerId!)).toBe(1);
    // Every session was minted for the id the database returned, not for a
    // candidate id one request generated itself.
    for (const attempt of attempts) {
      expect(attempt.session.userId).toBe(winnerId);
      expect((await listOwnClaims(env, attempt.session)).status).toBe(200);
    }
  });

  it("moderator access by verified email still works, including on a recreated account", async () => {
    const owner = await loginAs(env, USER_A);
    const first = await createClaim(env, owner, "first life");
    const admin = await loginAs(env, ADMIN);
    const before = await callApi(env, "GET", "/api/admin/claims?status=all", { cookies: admin.cookies });
    expect(before.status).toBe(200);
    expect(((await before.json()) as { claims: ClaimAdminDTO[] }).claims.map((c) => c.id)).toEqual([first.id]);
    // The owner is not a moderator.
    expect((await callApi(env, "GET", "/api/admin/claims?status=all", { cookies: owner.cookies })).status).toBe(403);

    expect(
      (await callApi(env, "DELETE", "/api/auth/account", { cookies: owner.cookies, headers: { "X-CSRF-Token": owner.csrfToken } })).status,
    ).toBe(204);
    const recreated = await loginAs(env, USER_A);
    const second = await createClaim(env, recreated, "second life");
    const after = await callApi(env, "GET", "/api/admin/claims?status=all", { cookies: admin.cookies });
    expect(after.status).toBe(200);
    const rows = ((await after.json()) as { claims: ClaimAdminDTO[] }).claims;
    expect(rows.map((c) => c.id)).toEqual([second.id]);
    expect(rows[0]?.userId).toBe(recreated.userId);

    // Guests stay structurally unable to moderate.
    const guest = await createGuest(env);
    expect((await callApi(env, "GET", "/api/admin/claims?status=all", { cookies: guest.cookies })).status).toBe(403);
  });
});

describe("migration 0007 — backfills the subject column without touching live accounts", () => {
  it("keeps every existing Google user's internal id and claims, and enforces one subject per identity", async () => {
    const env = makeEnv();
    // Schema as it was BEFORE 0007, with rows in the pre-migration shape
    // (users.id was the Google sub; google_identities had no subject column).
    await applyMigrationsUpTo(env.DB, "0006_car_usable.sql");
    const at = "2026-01-01T00:00:00.000Z";
    for (const sub of ["1078AAAAAAAAAAAAAAAB", "1078CCCCCCCCCCCCCCCD"]) {
      await env.DB.prepare(
        `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
         VALUES (?1, 'google', 1, ?2, ?2)`,
      ).bind(sub, at).run();
      await env.DB.prepare(
        `INSERT INTO google_identities (user_id, email, name) VALUES (?1, ?2, ?3)`,
      ).bind(sub, `${sub.toLowerCase()}@example.com`, `Owner ${sub.slice(-2)}`).run();
      await env.DB.prepare(
        `INSERT INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id, reason_other,
           incident_date, submitted_date, completed_date, parts_json, notes, hidden, created_at, updated_at)
         VALUES (?1, ?2, 'model3', 'bangkok', NULL, 'shop', 'accident-collision', NULL, NULL, '2026-01-02',
           NULL, '[]', NULL, 0, ?3, ?3)`,
      ).bind(`claim-${sub.slice(-2)}`, sub, at).run();
    }
    await env.DB.prepare(
      `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
       VALUES ('guest-000000000000000000000000', 'guest', 1, ?1, ?1)`,
    ).bind(at).run();

    await env.DB.exec(readFileSync(new URL("../../migrations/0007_google_identity_subject.sql", import.meta.url), "utf8"));

    // Internal ids unchanged, subject backfilled from the old id, profile kept.
    const identities = await env.DB.prepare(
      `SELECT user_id, google_sub, email, name FROM google_identities ORDER BY google_sub`,
    ).all<{ user_id: string; google_sub: string; email: string; name: string }>();
    expect(identities.results.map((r) => [r.user_id, r.google_sub])).toEqual([
      ["1078AAAAAAAAAAAAAAAB", "1078AAAAAAAAAAAAAAAB"],
      ["1078CCCCCCCCCCCCCCCD", "1078CCCCCCCCCCCCCCCD"],
    ]);
    expect(identities.results[0]?.email).toBe("1078aaaaaaaaaaaaaaab@example.com");
    expect(await count(env, "SELECT COUNT(*) AS n FROM users WHERE identity_type = 'google'")).toBe(2);
    expect(await count(env, "SELECT COUNT(*) AS n FROM users WHERE id = 'guest-000000000000000000000000'")).toBe(1);
    expect(
      (await env.DB.prepare(`SELECT user_id FROM claims WHERE id = 'claim-AB'`).first<string>("user_id")),
    ).toBe("1078AAAAAAAAAAAAAAAB");
    expect((await env.DB.prepare(`PRAGMA foreign_key_check`).all<unknown>()).results).toEqual([]);

    // The column is NOT NULL and UNIQUE.
    await expect(
      env.DB.prepare(
        `INSERT INTO google_identities (user_id, email, name) VALUES ('x', 'x@example.com', NULL)`,
      ).run(),
    ).rejects.toThrow();
    await expect(
      env.DB.prepare(
        `INSERT INTO google_identities (user_id, google_sub, email, name)
         VALUES ('guest-000000000000000000000000', '1078AAAAAAAAAAAAAAAB', 'dup@example.com', NULL)`,
      ).run(),
    ).rejects.toThrow();
    const column = (await env.DB.prepare(`PRAGMA table_info(google_identities)`).all<{ name: string; notnull: number; pk: number }>()).results.find((c) => c.name === "google_sub");
    expect(column).toMatchObject({ notnull: 1, pk: 0 });

    // A live, backfilled account keeps resolving to the same id on sign-in.
    const live = await loginAs(env, {
      sub: "1078AAAAAAAAAAAAAAAB",
      email: "1078aaaaaaaaaaaaaaab@example.com",
      name: "Owner AB",
    });
    expect(live.userId).toBe("1078AAAAAAAAAAAAAAAB");
    const mine = await callApi(env, "GET", "/api/claims", { cookies: live.cookies });
    expect(((await mine.json()) as { claims: ClaimDTO[] }).claims.map((c) => c.id)).toEqual(["claim-AB"]);
  });
});
