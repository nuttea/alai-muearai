/**
 * Guest auth tests: account create, recovery-key login, key rotation with
 * account-version invalidation, fail-closed abuse controls (per-colo rate
 * limit binding absent/throwing/limit-exceeded; the strict GLOBAL
 * GUEST_LIMIT_DO binding absent/unreachable/denying, plus an end-to-end
 * sixth-create global denial; Turnstile missing/rejected/unreachable),
 * typed-identity admin gate, Google data preservation in migration 0003
 * against a SEEDED database with foreign keys ON, and the no-plaintext-key
 * storage invariant.
 *
 * Tags: tests, guest, recovery-key, fail-closed, turnstile, ratelimit, migration
 * Model: glm-5.3-flash (ZCode)
 * Related: migrations/0007_google_identity_subject.sql, tests/worker/googleIdentity.test.ts, src/worker/auth/guest.ts, src/worker/auth/ratelimit.ts, src/worker/auth/global_ratelimit.ts, src/worker/auth/turnstile.ts, tests/worker/guest_limit_helpers.ts, migrations/0003_guest_auth.sql
 */

import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { getConfig } from "../../src/worker/env";
import { guestSessionUser, SESSION_COOKIE,
} from "../../src/worker/auth/session";
import { rotateGuestKey } from "../../src/worker/auth/guest";
import { rotateGuestCredential } from "../../src/worker/db";
import { hashRecoveryKey } from "../../src/worker/auth/recovery_key";
import {
  ADMIN,
  D1Stub,
  USER_A,
  applyMigrations,
  callApi,
  cookiesOf,
  createGuest,
  loginAs,
  makeEnv,
  recoverGuest,
  validClaim,
  type Env,
} from "./helpers";
import { makeGuestLimitNamespace } from "./guest_limit_helpers";

const KEY_FORMAT = /^[0-9A-Z]{8}(-[0-9A-Z]{8}){3}$/;

/** Read the Nth migration file (1-based, filename order). */
function migrationFile(index: number): string {
  const dir = new URL("../../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  return readFileSync(new URL(files[index - 1]!, dir), "utf8");
}

/** A well-formed key that matches no account. */
const WRONG_KEY = "A".repeat(32);

describe("POST /api/auth/guest (create)", () => {
  let env: Env;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
  });

  it("rejects the POST without a CSRF token", async () => {
    const res = await callApi(env, "POST", "/api/auth/guest", { body: { turnstileToken: "good" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
  });

  it("creates an account: key format, guest identity, no email, not admin", async () => {
    const session = await createGuest(env);
    expect(session.recoveryKey).toMatch(KEY_FORMAT);
    expect(session.userId).toMatch(/^guest-/);
    expect(session.cookies[SESSION_COOKIE]).toBeDefined();

    const me = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    const body = (await me.json()) as {
      user: { identity: string; email: string | null; name: string | null; isAdmin: boolean } | null;
    };
    expect(body.user?.identity).toBe("guest");
    expect(body.user?.email).toBeNull(); // NO fake emails, ever
    expect(body.user?.name).toBeNull();
    expect(body.user?.isAdmin).toBe(false);
  });

  it("stores only a 64-hex hash, never the plaintext key", async () => {
    const session = await createGuest(env);
    const normalized = session.recoveryKey.replace(/-/g, "");
    const row = await env.DB.prepare(`SELECT key_hash FROM guest_credentials`)
      .first<{ key_hash: string }>();
    expect(row?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.key_hash).not.toBe(normalized);
    expect(row?.key_hash).not.toBe(session.recoveryKey);
  });

  it("requires a Turnstile token", async () => {
    const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"];
    const res = await callApi(env, "POST", "/api/auth/guest", {
      body: {},
      cookies: { "__Host-csrf": csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("missing_captcha");
  });

  it("rejects a failed Turnstile verification with 403", async () => {
    const res = await createGuest(env, { token: "reject" }).catch((err: Error) => err);
    expect(res).toBeInstanceOf(Error);
    expect((res as Error).message).toContain("403");
  });

  it("fails closed with 503 when siteverify is unreachable", async () => {
    const res = await createGuest(env, { token: "throw" }).catch((err: Error) => err);
    expect((res as Error).message).toContain("503");
  });

  it("fails closed with 503 when Turnstile is not configured", async () => {
    const unconfigured = makeEnv({ TURNSTILE_SECRET_KEY: "" });
    await applyMigrations(unconfigured.DB);
    await expect(createGuest(unconfigured)).rejects.toThrow("503");
  });

  it("answers 429 when the rate limit is exceeded", async () => {
    const limited = makeEnv({
      RATE_LIMIT_GUEST_CREATE: { limit: async () => ({ success: false }) },
    });
    await applyMigrations(limited.DB);
    await expect(createGuest(limited)).rejects.toThrow("429");
  });

  it("fails closed with 503 when the rate limit binding is missing", async () => {
    const noBinding = makeEnv({ RATE_LIMIT_GUEST_CREATE: undefined });
    await applyMigrations(noBinding.DB);
    await expect(createGuest(noBinding)).rejects.toThrow("503");
  });

  it("fails closed with 503 when the rate limit binding throws", async () => {
    const broken = makeEnv({
      RATE_LIMIT_GUEST_CREATE: {
        limit: async () => {
          throw new Error("colo unavailable");
        },
      },
    });
    await applyMigrations(broken.DB);
    await expect(createGuest(broken)).rejects.toThrow("503");
  });

  it("fails closed with 503 when the GLOBAL limiter binding is missing", async () => {
    const noDo = makeEnv({ GUEST_LIMIT_DO: undefined });
    await applyMigrations(noDo.DB);
    const res = await createGuest(noDo).catch((err: Error) => err);
    expect((res as Error).message).toContain("503");
    expect((res as Error).message).toContain("rate_limit_unavailable");
  });

  it("fails closed with 503 when the GLOBAL limiter DO is unreachable", async () => {
    const broken = makeEnv({
      GUEST_LIMIT_DO: makeGuestLimitNamespace({ behavior: "throw" }),
    });
    await applyMigrations(broken.DB);
    await expect(createGuest(broken)).rejects.toThrow("503");
  });

  it("answers 429 rate_limited when the GLOBAL limiter denies", async () => {
    const denied = makeEnv({
      GUEST_LIMIT_DO: makeGuestLimitNamespace({ behavior: "deny" }),
    });
    await applyMigrations(denied.DB);
    const res = await createGuest(denied).catch((err: Error) => err);
    expect((res as Error).message).toContain("429");
    expect((res as Error).message).toContain("rate_limited");
  });

  it("denies the SIXTH same-IP create globally even with a permissive per-colo binding", async () => {
    // The per-colo binding allows everything (makeEnv default); the global DO
    // holds every colo to the same per-IP budget (GUEST_LIMITS.create.perKey).
    for (let i = 0; i < 5; i++) {
      await createGuest(env, { ip: "203.0.113.9" });
    }
    const sixth = await createGuest(env, { ip: "203.0.113.9" }).catch((err: Error) => err);
    expect((sixth as Error).message).toContain("429");
    // A different IP is unaffected (per-key, not per-route, budget).
    const otherIp = await createGuest(env, { ip: "203.0.113.10" });
    expect(otherIp.userId).toMatch(/^guest-/);
  });
});

describe("POST /api/auth/guest/recover", () => {
  let env: Env;
  let created: Awaited<ReturnType<typeof createGuest>>;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    created = await createGuest(env);
  });

  it("logs in with the exact generated key", async () => {
    const session = await recoverGuest(env, created.recoveryKey);
    const me = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    const body = (await me.json()) as { user: { identity: string; id: string } | null };
    expect(body.user?.identity).toBe("guest");
    expect(body.user?.id).toBe(created.userId);
  });

  it("normalizes case, separators and ambiguous characters", async () => {
    const messy = created.recoveryKey
      .replace(/-/g, " ")
      .toLowerCase()
      .replaceAll("0", "o")
      .replaceAll("1", "i");
    const session = await recoverGuest(env, messy);
    expect(session.cookies[SESSION_COOKIE]).toBeDefined();
  });

  it("rejects a malformed key with 400", async () => {
    await expect(recoverGuest(env, "not-a-key")).rejects.toThrow("400");
  });

  it("rejects a well-formed unknown key with 401", async () => {
    await expect(recoverGuest(env, WRONG_KEY)).rejects.toThrow("401");
  });

  it("keeps the creating session valid (recovery does not rotate)", async () => {
    const second = await recoverGuest(env, created.recoveryKey);
    for (const cookies of [created.cookies, second.cookies]) {
      const me = await callApi(env, "GET", "/api/auth/me", { cookies });
      expect(((await me.json()) as { user: unknown }).user).not.toBeNull();
    }
  });

  it("requires a Turnstile token", async () => {
    const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"];
    const res = await callApi(env, "POST", "/api/auth/guest/recover", {
      body: { recoveryKey: created.recoveryKey },
      cookies: { "__Host-csrf": csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(400);
  });

  it("rejects a token solved for a different action (cross-endpoint reuse)", async () => {
    // "good" carries action "create"; recover demands action "recover".
    await expect(recoverGuest(env, created.recoveryKey, { token: "good" })).rejects.toThrow(
      "403",
    );
  });

  it("rejects tokens from a hostname outside the allowlist", async () => {
    const strict = makeEnv({ TURNSTILE_EXPECTED_HOSTNAMES: "other.example" });
    await applyMigrations(strict.DB);
    await expect(recoverGuest(strict, created.recoveryKey)).rejects.toThrow("403");
  });

  it("fails closed with 503 when the rate limit binding is missing", async () => {
    const noBinding = makeEnv({ RATE_LIMIT_GUEST_RECOVER: undefined });
    await applyMigrations(noBinding.DB);
    await expect(recoverGuest(noBinding, created.recoveryKey)).rejects.toThrow("503");
  });

  it("answers 429 when the rate limit is exceeded", async () => {
    const limited = makeEnv({
      RATE_LIMIT_GUEST_RECOVER: { limit: async () => ({ success: false }) },
    });
    await applyMigrations(limited.DB);
    await expect(recoverGuest(limited, created.recoveryKey)).rejects.toThrow("429");
  });

  it("fails closed with 503 when the GLOBAL limiter binding is missing", async () => {
    const noDo = makeEnv({ GUEST_LIMIT_DO: undefined });
    await applyMigrations(noDo.DB);
    await expect(recoverGuest(noDo, created.recoveryKey)).rejects.toThrow(
      "503",
    );
    await expect(recoverGuest(noDo, created.recoveryKey)).rejects.toThrow(
      "rate_limit_unavailable",
    );
  });

  it("answers 429 rate_limited when the GLOBAL limiter denies", async () => {
    const denied = makeEnv({
      GUEST_LIMIT_DO: makeGuestLimitNamespace({ behavior: "deny" }),
    });
    await applyMigrations(denied.DB);
    await expect(recoverGuest(denied, created.recoveryKey)).rejects.toThrow("429");
    await expect(recoverGuest(denied, created.recoveryKey)).rejects.toThrow("rate_limited");
  });
});

describe("POST /api/auth/guest/rotate", () => {
  let env: Env;
  let created: Awaited<ReturnType<typeof createGuest>>;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    created = await createGuest(env);
  });

  async function rotate(
    session: { cookies: Record<string, string>; csrfToken: string },
    currentKey: string,
    withCsrf = true,
  ): Promise<Response> {
    return callApi(env, "POST", "/api/auth/guest/rotate", {
      body: { currentKey },
      cookies: session.cookies,
      headers: withCsrf ? { "X-CSRF-Token": session.csrfToken } : {},
    });
  }

  it("requires a session (401)", async () => {
    const csrf = cookiesOf(await callApi(env, "GET", "/api/auth/me"))["__Host-csrf"];
    const res = await callApi(env, "POST", "/api/auth/guest/rotate", {
      body: { currentKey: created.recoveryKey },
      cookies: { "__Host-csrf": csrf },
      headers: { "X-CSRF-Token": csrf },
    });
    expect(res.status).toBe(401);
  });

  it("refuses Google sessions (403)", async () => {
    const google = await loginAs(env, USER_A);
    const res = await rotate(google, WRONG_KEY);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
  });

  it("requires CSRF", async () => {
    const res = await rotate(created, created.recoveryKey, false);
    expect(res.status).toBe(403);
  });

  it("rejects a malformed current key with 400", async () => {
    expect((await rotate(created, "bad-key")).status).toBe(400);
  });

  it("rejects a well-formed key that belongs to nobody with 401", async () => {
    expect((await rotate(created, WRONG_KEY)).status).toBe(401);
  });

  it("rotates: new key works, old key dies, response carries a fresh session", async () => {
    const res = await rotate(created, created.recoveryKey);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { recoveryKey: string; user: { identity: string } };
    expect(body.recoveryKey).toMatch(KEY_FORMAT);
    expect(body.recoveryKey).not.toBe(created.recoveryKey);
    expect(body.user.identity).toBe("guest");

    const freshCookies = { ...created.cookies, ...cookiesOf(res) };
    const refreshed = await callApi(env, "GET", "/api/auth/me", { cookies: freshCookies });
    expect(((await refreshed.json()) as { user: unknown }).user).not.toBeNull();

    await expect(recoverGuest(env, created.recoveryKey)).rejects.toThrow("401");
    const withNew = await recoverGuest(env, body.recoveryKey);
    expect(withNew.cookies[SESSION_COOKIE]).toBeDefined();
  });

  it("invalidates OTHER sessions of the same account via account version", async () => {
    const other = await recoverGuest(env, created.recoveryKey); // second device, v1

    const res = await rotate(created, created.recoveryKey); // device one rotates
    expect(res.status).toBe(200);

    // The other device's v1 session must now be unauthenticated…
    const stale = await callApi(env, "GET", "/api/auth/me", { cookies: other.cookies });
    expect(((await stale.json()) as { user: unknown }).user).toBeNull();

    // …while the rotating device's fresh cookie (from the response) works.
    const freshCookies = { ...created.cookies, ...cookiesOf(res) };
    const me = await callApi(env, "GET", "/api/auth/me", { cookies: freshCookies });
    expect(((await me.json()) as { user: { identity: string } | null }).user?.identity).toBe(
      "guest",
    );
  });

  it("returns 409 when a racing rotation lost the compare-and-swap", async () => {
    // Model the true race at the service layer: the second device presents a
    // key that still MATCHES the stored hash, but its session was minted
    // against the pre-rotation account version (its in-flight read predates
    // the winner's commit). The conditional mutation must apply NOTHING and
    // the caller must get 409, never a usable key.
    const first = await rotate(created, created.recoveryKey);
    expect(first.status).toBe(200);
    const newKey = ((await first.json()) as { recoveryKey: string }).recoveryKey;

    const config = getConfig(makeEnv());
    const storedBefore = await env.DB
      .prepare(`SELECT key_hash, rotated_at FROM guest_credentials WHERE user_id = ?1`)
      .bind(created.userId)
      .first<{ key_hash: string; rotated_at: string | null }>();
    const staleSession = guestSessionUser(created.userId, 1); // minted at v1
    await expect(rotateGuestKey(env.DB, config, staleSession, newKey)).rejects.toMatchObject({
      status: 409,
      code: "key_already_rotated",
    });
    // Nothing changed: the hash is still the winner's, version still 2. The
    // stored hash MUST NOT be replaced by the loser's unheard-of key (that
    // permanently locked the account out — regression for the CAS-then-409 bug).
    const state = await env.DB.prepare(`SELECT account_version FROM users WHERE id = ?1`)
      .bind(created.userId)
      .first<{ account_version: number }>();
    expect(state?.account_version).toBe(2);
    const storedAfter = await env.DB
      .prepare(`SELECT key_hash, rotated_at FROM guest_credentials WHERE user_id = ?1`)
      .bind(created.userId)
      .first<{ key_hash: string; rotated_at: string | null }>();
    expect(storedAfter?.key_hash).toBe(storedBefore?.key_hash);
    expect(storedAfter?.rotated_at).toBe(storedBefore?.rotated_at);
    // The caller's known key still works: recovery succeeds after the 409.
    const stillIn = await recoverGuest(env, newKey);
    expect(stillIn.cookies[SESSION_COOKIE]).toBeDefined();
    // …and the loser's discarded key matches no account (it never existed).
    await expect(recoverGuest(env, WRONG_KEY)).rejects.toThrow("401");
  });

  it("answers 429 when the rate limit is exceeded", async () => {
    const limited = makeEnv({
      RATE_LIMIT_GUEST_ROTATE: { limit: async () => ({ success: false }) },
    });
    await applyMigrations(limited.DB);
    const guest = await createGuest(limited);
    const res = await callApi(limited, "POST", "/api/auth/guest/rotate", {
      body: { currentKey: guest.recoveryKey },
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
  });

  it("fails closed with 503 when the GLOBAL limiter binding is missing", async () => {
    // The guest is created while the DO binding is present — create is ALSO
    // fail-closed on it, so a missing binding must be introduced afterwards.
    const guest = await createGuest(env);
    env.GUEST_LIMIT_DO = undefined; // binding disappears mid-session
    const res = await callApi(env, "POST", "/api/auth/guest/rotate", {
      body: { currentKey: guest.recoveryKey },
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "rate_limit_unavailable",
    );
  });

  it("answers 429 rate_limited when the GLOBAL limiter denies", async () => {
    const guest = await createGuest(env);
    // Swap the binding for a DO stub that answers allowed:false.
    env.GUEST_LIMIT_DO = makeGuestLimitNamespace({ behavior: "deny" });
    const res = await callApi(env, "POST", "/api/auth/guest/rotate", {
      body: { currentKey: guest.recoveryKey },
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
  });
});

describe("rotateGuestCredential atomicity (regression: CAS-then-409 brick)", () => {
  // The old implementation ran two independent CAS updates in one batch:
  // a stale-version caller could pass the key-hash condition (it proved the
  // CURRENT key) and fail the version condition, committing a hash swap the
  // caller never learned — the account's only credential was destroyed while
  // the API reported 409. These tests pin the fixed contract: null from
  // rotateGuestCredential STRICTLY means nothing was persisted.
  let env: Env;
  let config: ReturnType<typeof getConfig>;
  let userId: string;
  let keyOne: string; // v1 key
  let hashOne: string;
  const at1 = "2026-01-01T00:00:00.000Z";

  const storedState = async () =>
    env.DB
      .prepare(`SELECT key_hash, rotated_at FROM guest_credentials WHERE user_id = ?1`)
      .bind(userId)
      .first<{ key_hash: string; rotated_at: string | null }>();

  const versionOf = async () =>
    (
      await env.DB
        .prepare(`SELECT account_version AS v FROM users WHERE id = ?1`)
        .bind(userId)
        .first<{ v: number }>()
    )?.v;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    config = getConfig(makeEnv());
    const created = await createGuest(env);
    userId = created.userId;
    keyOne = created.recoveryKey;
    hashOne = await hashRecoveryKey(
      keyOne.replace(/-/g, ""),
      config.recoveryKeySecret,
    );
    const row = await storedState();
    expect(row?.key_hash).toBe(hashOne);
    expect(row?.rotated_at).toBeNull();
  });

  it("swaps the hash and bumps the version when both preconditions hold", async () => {
    const hashTwo = "b".repeat(64);
    const version = await rotateGuestCredential(env.DB, userId, 1, hashOne, hashTwo, at1);
    expect(version).toBe(2);
    const row = await storedState();
    expect(row?.key_hash).toBe(hashTwo);
    expect(row?.rotated_at).toBe(at1);
    expect(await versionOf()).toBe(2);
  });

  it("changes NOTHING when the version precondition is stale (the brick scenario)", async () => {
    // Loser proves the current hash but its expected version is stale —
    // exactly the request whose key swap the old code committed before 409ing.
    const losersHash = "c".repeat(64);
    const before = await storedState();
    const version = await rotateGuestCredential(env.DB, userId, 99, hashOne, losersHash, at1);
    expect(version).toBeNull();
    const after = await storedState();
    expect(after?.key_hash).toBe(before?.key_hash); // persisted hash untouched
    expect(after?.rotated_at).toBe(before?.rotated_at);
    expect(await versionOf()).toBe(1);
    // The caller's proven key still authenticates the account.
    const session = await recoverGuest(env, keyOne);
    expect(session.cookies[SESSION_COOKIE]).toBeDefined();
  });

  it("lets exactly one of two racing rotations win; the loser applies nothing", async () => {
    // Both racers prove the same current hash (their in-flight lookups both
    // predate either commit) with the same expected version, but each mints a
    // different replacement hash.
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const [a, b] = await Promise.all([
      rotateGuestCredential(env.DB, userId, 1, hashOne, hashA, at1),
      rotateGuestCredential(env.DB, userId, 1, hashOne, hashB, at1),
    ]);
    const versions = [a, b].filter((v) => v !== null);
    expect(versions).toEqual([2]); // exactly one winner
    const row = await storedState();
    expect(row?.key_hash).toBe(a === 2 ? hashA : hashB); // winner's hash only
    expect(await versionOf()).toBe(2);
    // The v1 key both racers proved is gone; the winner's replacement is the
    // only live credential (asserted above via the stored hash).
    await expect(recoverGuest(env, keyOne)).rejects.toThrow("401");
  });

  it("service-level: interleaved rotations from two v1 sessions yield one winner and a consistent account", async () => {
    // Two sessions minted at v1 rotate concurrently. Both pass the key proof
    // against the same stored hash before either CAS runs; the CAS must let
    // exactly one through.
    const sessionB = await recoverGuest(env, keyOne); // second device, v1
    const mintedA = guestSessionUser(userId, 1);
    const mintedB = guestSessionUser(userId, 1);
    const [resA, resB] = await Promise.all([
      rotateGuestKey(env.DB, config, mintedA, keyOne).then(
        (ok) => ({ ok: true as const, out: ok }),
        (err: unknown) => ({ ok: false as const, err }),
      ),
      rotateGuestKey(env.DB, config, mintedB, keyOne).then(
        (ok) => ({ ok: true as const, out: ok }),
        (err: unknown) => ({ ok: false as const, err }),
      ),
    ]);
    const successes = [resA, resB].filter((r) => r.ok);
    expect(successes).toHaveLength(1);
    const loser = resA.ok ? resB : resA;
    expect(loser.ok).toBe(false);
    if (!loser.ok) {
      expect(loser.err).toMatchObject({ status: 409, code: "key_already_rotated" });
    }
    expect(await versionOf()).toBe(2); // advanced exactly once
    // The winner's freshly minted key recovers the account; its stale-version
    // session is dead (minted at v1, account now at v2).
    const winner = (resA.ok ? resA : resB) as Extract<typeof resA, { ok: true }>;
    const viaNewKey = await recoverGuest(env, winner.out.recoveryKey);
    expect(viaNewKey.cookies[SESSION_COOKIE]).toBeDefined();
    // The loser's device still holds a v1 session: dead by version mismatch.
    const staleMe = await callApi(env, "GET", "/api/auth/me", { cookies: sessionB.cookies });
    expect(((await staleMe.json()) as { user: unknown }).user).toBeNull();
  });
});

describe("guest ownership and the Google-only admin gate", () => {
  it("guests own their claims; other users get 404", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const guest = await createGuest(env);
    const created = await callApi(env, "POST", "/api/claims", {
      body: validClaim(),
      cookies: guest.cookies,
      headers: { "X-CSRF-Token": guest.csrfToken },
    });
    expect(created.status).toBe(201);
    const claimId = ((await created.json()) as { claim: { id: string } }).claim.id;

    const mine = await callApi(env, "GET", "/api/claims", { cookies: guest.cookies });
    expect(((await mine.json()) as { claims: unknown[] }).claims).toHaveLength(1);

    const google = await loginAs(env, USER_A);
    const foreign = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: google.cookies });
    expect(foreign.status).toBe(404); // no existence leak
  });

  it("guests can never administer, even with their id in ADMIN_EMAILS", async () => {
    const seeded = makeEnv();
    await applyMigrations(seeded.DB);
    const guest = await createGuest(seeded);
    const typed = makeEnv({ ADMIN_EMAILS: guest.userId }); // hostile misconfig
    await applyMigrations(typed.DB);
    const guestOnTyped = await createGuest(typed);
    const res = await callApi(typed, "GET", "/api/admin/claims", {
      cookies: guestOnTyped.cookies,
    });
    expect(res.status).toBe(403);
    // And the real admin path still works for a Google session.
    const admin = await loginAs(seeded, ADMIN);
    expect((await callApi(seeded, "GET", "/api/admin/claims", { cookies: admin.cookies })).status).toBe(200);
  });
});

describe("migration 0003 on a SEEDED database (foreign keys ON)", () => {
  it("preserves Google email/name, keeps claims FK-valid, drops email columns", async () => {
    const db = new D1Stub();
    await db.exec(`${migrationFile(1)}\n;\n${migrationFile(2)}`); // 0001 + 0002
    const at = "2026-01-01T00:00:00.000Z";
    await db
      .prepare(
        `INSERT INTO users (id, email, name, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?4)`,
      )
      .bind("seeded-sub", "seeded@example.com", "Seeded", at)
      .run();
    await db
      .prepare(
        `INSERT INTO claims (id, user_id, model, province, shop_id, shop_other, reason_id,
         reason_other, incident_date, submitted_date, completed_date, parts_json, notes,
         hidden, created_at, updated_at)
         VALUES ('c1', 'seeded-sub', 'model3', 'bangkok', NULL, NULL, 'vandalism', NULL,
         NULL, '2026-01-02', NULL, '[]', NULL, 0, ?1, ?1)`,
      )
      .bind(at)
      .run();

    await db.exec(migrationFile(3)); // + 0003 (guest auth)

    // Google data preserved verbatim.
    const identity = await db
      .prepare(`SELECT email, name FROM google_identities WHERE user_id = 'seeded-sub'`)
      .first<{ email: string; name: string }>();
    expect(identity?.email).toBe("seeded@example.com");
    expect(identity?.name).toBe("Seeded");

    // users is typed: no email/name columns; defaults backfilled.
    const columns = (
      (await db.prepare(`PRAGMA table_info(users)`).all<{ name: string }>()).results
    ).map((c) => c.name);
    expect(columns).not.toContain("email");
    expect(columns).not.toContain("name");
    expect(columns).toContain("identity_type");
    expect(columns).toContain("account_version");
    const user = await db
      .prepare(`SELECT identity_type, account_version FROM users WHERE id = 'seeded-sub'`)
      .first<{ identity_type: string; account_version: number }>();
    expect(user?.identity_type).toBe("google");
    expect(user?.account_version).toBe(1);

    // Pre-existing claims still resolve (FK intact), and the DB passes the
    // foreign-key consistency check after the rebuild.
    const claim = await db
      .prepare(`SELECT user_id FROM claims WHERE id = 'c1'`)
      .first<{ user_id: string }>();
    expect(claim?.user_id).toBe("seeded-sub");
    expect((await db.prepare(`PRAGMA foreign_key_check`).all<unknown>()).results).toEqual([]);

    // Google login on the migrated row refreshes the same identity row.
    await db
      .prepare(
        `INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at)
         VALUES ('other-sub', 'google', 1, ?1, ?1)`,
      )
      .bind(at)
      .run();
    const stillOne = await db
      .prepare(`SELECT COUNT(*) AS n FROM google_identities WHERE user_id = 'seeded-sub'`)
      .first<{ n: number }>();
    expect(stillOne?.n).toBe(1);
  });

  it("google login still maps a backfilled user (id = google_sub) to the same account", async () => {
    const env = makeEnv();
    await applyMigrations(env.DB);
    const at = "2026-01-01T00:00:00.000Z";
    await env.DB.prepare(`INSERT INTO users (id, identity_type, account_version, created_at, last_seen_at) VALUES ('seeded-sub', 'google', 1, ?1, ?1)`).bind(at).run();
    await env.DB.prepare(`INSERT INTO google_identities (user_id, google_sub, email, name) VALUES ('seeded-sub', 'seeded-sub', 'seeded@example.com', 'Seeded')`).run();
    const session = await loginAs(env, {
      sub: "seeded-sub",
      email: "seeded@example.com",
      name: "Seeded",
    });
    const me = await callApi(env, "GET", "/api/auth/me", { cookies: session.cookies });
    const body = (await me.json()) as {
      user: { id: string; identity: string; email: string | null } | null;
    };
    expect(body.user?.id).toBe("seeded-sub");
    expect(body.user?.identity).toBe("google");
    expect(body.user?.email).toBe("seeded@example.com");
  });
});
