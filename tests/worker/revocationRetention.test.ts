/**
 * Retention of sign-out revocations (issue #13): the daily cron removes
 * expired denylist rows without any user traffic, never revives a session
 * that is still inside its window, and account deletion needs no deletion
 * record of its own to end every session of the deleted account.
 *
 * Tags: tests, retention, revocation, cron, privacy
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts (scheduled, DELETE /api/auth/account), src/worker/db.ts
 *   (REVOKED_SESSION_RETENTION_MS, pruneRevokedSessions, revokeSession),
 *   wrangler.jsonc (triggers.crons), tests/worker/accountDeletion.test.ts,
 *   tests/worker/googleIdentity.test.ts, src/client/pages/PrivacyPage.tsx, docs/api.md
 */

import { beforeEach, describe, expect, it } from "vitest";
import deployable from "../../src/worker/index";
import { REVOKED_SESSION_RETENTION_MS } from "../../src/worker/db";
import {
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  createGuest,
  datadogLogPosts,
  loginAs,
  makeEnv,
  recoverGuest,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A Cron Trigger controller stand-in: the handler reads nothing from it. */
const fakeController = {
  scheduledTime: Date.now(),
  cron: "17 3 * * *",
  noRetry: () => undefined,
} as unknown as ScheduledController;

const fakeCtx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

type RevokedRow = { jti: string; revoked_at: string };

async function rows(db: D1Database): Promise<RevokedRow[]> {
  const res = await db
    .prepare("SELECT jti, revoked_at FROM revoked_sessions ORDER BY jti")
    .all<RevokedRow>();
  return res.results;
}

async function insertRevocation(db: D1Database, jti: string, at: Date): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO revoked_sessions (jti, revoked_at) VALUES (?1, ?2)")
    .bind(jti, at.toISOString())
    .run();
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

/** Fire the deployable Worker's Cron Trigger handler, as wrangler would. */
function runCron(env: Env): Promise<void> {
  return deployable.scheduled(fakeController, env, fakeCtx);
}

async function expectSignedOut(env: Env, cookies: Record<string, string>): Promise<void> {
  const me = await callApi(env, "GET", "/api/auth/me", { cookies });
  expect(me.status).toBe(200);
  expect(((await me.json()) as { user: unknown }).user).toBeNull();
  expect((await callApi(env, "GET", "/api/claims", { cookies })).status).toBe(401);
}

async function signOut(env: Env, session: AuthedSession): Promise<void> {
  const res = await callApi(env, "POST", "/api/auth/logout", {
    cookies: session.cookies,
    headers: { "X-CSRF-Token": session.csrfToken },
  });
  expect(res.status).toBe(204);
}

async function count(db: D1Database, sql: string): Promise<number> {
  const row = await db.prepare(sql).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

describe("scheduled cleanup — sign-out revocation retention", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    // Shared per process: drop whatever an earlier test forwarded.
    datadogLogPosts.length = 0;
  });

  it("deletes only the rows older than the retention window", async () => {
    const cutoff = Date.now() - REVOKED_SESSION_RETENTION_MS;
    await insertRevocation(env.DB, "expired-31d", daysAgo(31.5));
    await insertRevocation(env.DB, "expired-1y", daysAgo(365));
    await insertRevocation(env.DB, "expired-edge", new Date(cutoff - 60 * 1000));
    await insertRevocation(env.DB, "inside-edge", new Date(cutoff + 60 * 1000));
    await insertRevocation(env.DB, "fresh-1d", daysAgo(1));

    await runCron(env);

    expect((await rows(env.DB)).map((row) => row.jti)).toEqual(["fresh-1d", "inside-edge"]);
  });

  it("touches nothing but revoked_sessions", async () => {
    const guest = await createGuest(env);
    const claim = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(claim.status).toBe(201);
    await insertRevocation(env.DB, "expired", daysAgo(40));

    await runCron(env);

    expect(await rows(env.DB)).toEqual([]);
    expect(await count(env.DB, "SELECT COUNT(*) AS n FROM users")).toBe(1);
    expect(await count(env.DB, "SELECT COUNT(*) AS n FROM claims")).toBe(1);
    expect(await count(env.DB, "SELECT COUNT(*) AS n FROM guest_credentials")).toBe(1);
    // The owner is untouched too: the same cookie still opens its claim.
    const mine = await callApi(env, "GET", "/api/claims", { cookies: guest.cookies });
    expect(mine.status).toBe(200);
  });

  it("keeps a live sign-out effective: the logged-out cookie is still rejected after cleanup", async () => {
    const a = await loginAs(env, USER_A);
    const staleCookies = { ...a.cookies };
    await signOut(env, a);
    await expectSignedOut(env, staleCookies);

    // The denylist row is what keeps the still-valid cookie out: it survives.
    await runCron(env);
    expect(await rows(env.DB)).toHaveLength(1);
    await expectSignedOut(env, staleCookies);
  });

  it("keeps a sign-out effective for the whole window", async () => {
    // A row written a day before the window ends is still inside it and must
    // survive the cleanup: the maximum is 31 days, not "the next run".
    await insertRevocation(env.DB, "old-but-inside", daysAgo(30.9));
    await runCron(env);
    expect((await rows(env.DB)).map((row) => row.jti)).toEqual(["old-but-inside"]);
  });

  it("runs with no user traffic", async () => {
    // No /api call at all before the cron fires, and nothing is logged or
    // forwarded: the handler builds no request logger.
    await insertRevocation(env.DB, "expired", daysAgo(60));
    await runCron(env);
    expect(await rows(env.DB)).toEqual([]);
    expect(datadogLogPosts.length).toBe(0);
  });

  it("is idempotent and safe to run concurrently", async () => {
    await insertRevocation(env.DB, "expired-a", daysAgo(50));
    await insertRevocation(env.DB, "expired-b", daysAgo(32));
    await insertRevocation(env.DB, "fresh", daysAgo(2));
    await Promise.all([runCron(env), runCron(env), runCron(env)]);
    await runCron(env);
    expect((await rows(env.DB)).map((row) => row.jti)).toEqual(["fresh"]);
  });

  it("does nothing when there is nothing to delete", async () => {
    await runCron(env);
    expect(await rows(env.DB)).toEqual([]);
  });
});

describe("DELETE /api/auth/account — no deletion record, every session dead anyway", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  const erase = (session: AuthedSession) =>
    callApi(env, "DELETE", "/api/auth/account", {
      cookies: session.cookies,
      headers: { "X-CSRF-Token": session.csrfToken },
    });

  it("guest: both devices stay signed out, with no row inserted", async () => {
    const here = await createGuest(env);
    const otherDevice = await recoverGuest(env, here.recoveryKey);
    expect((await erase(here)).status).toBe(204);

    expect(await rows(env.DB)).toEqual([]);
    await expectSignedOut(env, here.cookies);
    await expectSignedOut(env, otherDevice.cookies);

    // …and stay so after a cleanup pass.
    await runCron(env);
    await expectSignedOut(env, here.cookies);
    await expectSignedOut(env, otherDevice.cookies);
  });

  it("Google: both devices stay signed out, with no row inserted", async () => {
    const here = await loginAs(env, USER_A);
    const otherDevice = await loginAs(env, USER_A);
    expect((await erase(here)).status).toBe(204);

    expect(await rows(env.DB)).toEqual([]);
    await expectSignedOut(env, here.cookies);
    await expectSignedOut(env, otherDevice.cookies);

    await runCron(env);
    await expectSignedOut(env, here.cookies);
    await expectSignedOut(env, otherDevice.cookies);
  });

  it("never removes a logout's revocation for an account that still exists", async () => {
    // A signs out on one device and stays signed in on another; B's deletion
    // in between must not take A's denylist row with it — neither in the
    // route nor in the cleanup that follows.
    const signedOutDevice = await loginAs(env, USER_A);
    const aStale = { ...signedOutDevice.cookies };
    const aHere = await loginAs(env, USER_A);
    await signOut(env, signedOutDevice);
    const b = await loginAs(env, USER_B);
    expect((await erase(b)).status).toBe(204);
    expect(await rows(env.DB)).toHaveLength(1);

    await runCron(env);

    expect(await rows(env.DB)).toHaveLength(1);
    // A's logged-out cookie stays rejected; A's other device keeps working.
    await expectSignedOut(env, aStale);
    expect(
      (await callApi(env, "GET", "/api/claims", { cookies: aHere.cookies })).status,
    ).toBe(200);
  });
});
