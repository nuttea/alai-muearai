/**
 * Test helpers: a real-SQLite D1 stub (node:sqlite), env factory, API caller
 * (mutating calls carry the browser-equivalent same-origin Origin header by
 * default), Google test key + JWT minting, and login convenience wrappers.
 *
 * The D1 stub executes the worker's actual SQL against in-memory SQLite, so
 * query correctness is exercised without the workers test pool (which is not
 * in package.json). A `wrangler dev` smoke test covers real D1 separately.
 * The stub is not declared `implements D1Database`: @cloudflare/workers-types
 * "latest" carries overloads we never use (raw/withSession), so we cast at
 * the env boundary instead of satisfying the full interface.
 *
 * makeEnv also wires a REAL GuestRateLimitDO namespace (GUEST_LIMIT_DO) into
 * every env — guest routes are fail-closed on its absence, so tests that
 * exercise guest endpoints must always present one (see guest_limit_helpers.ts
 * for the fixture and the deny/throw/malformed overrides).
 *
 * The fetch stub also answers the Datadog log intake (logging.ts): with
 * makeEnv's default DD_API_KEY every request triggers the (sampled) buffered
 * logger, so the stub records intake POSTs into `datadogLogPosts` instead of
 * failing with "unexpected outbound fetch". Tests inspect/drain via
 * tests/worker/logging.test.ts; other suites simply ignore the records.
 *
 * Tags: tests, helpers, d1-stub, turnstile
 * Model: glm-5.4 (ZCode)
 * Related: migrations/0007_google_identity_subject.sql, tests/worker/googleIdentity.test.ts,
 *   src/worker/db.ts, src/worker/index.ts, src/worker/index.local-test.ts, src/worker/app.ts,
 *   src/worker/auth/global_ratelimit.ts, src/worker/logging.ts, tests/worker/guest_limit_helpers.ts,
 *   migrations/0001_init.sql
 */

import { SESSION_COOKIE } from '../../src/worker/auth/session'
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SignJWT, type JWTPayload } from "jose";
import { expect } from "vitest";
import app from "../../src/worker/index";
import type { WorkerApp } from "../../src/worker/app";
import type { Env } from "../../src/worker/env";
import type { ClaimRow } from "../../src/worker/db";
import type { ClaimInput } from "../../src/shared/api";
import { CSRF_COOKIE } from "../../src/worker/auth/csrf";
import { DATADOG_INTAKE_URL } from "../../src/worker/logging";
import { makeGuestLimitNamespace } from "./guest_limit_helpers";

export type { Env };

/** The __Host-csrf cookie name, re-exported for tests. */
export { CSRF_COOKIE };

/** Shape of a minted token: 64-hex nonce "." 43-char base64url signature. */
export const CSRF_TOKEN_PATTERN = /^[0-9a-f]{64}\.[A-Za-z0-9_-]{43}$/;

export const TEST_GOOGLE_CLIENT_ID = "1234-alaitest.apps.googleusercontent.com";
export const TEST_SESSION_SECRET = "vitest-session-secret-0123456789abcdef";
// DISTINCT from TEST_SESSION_SECRET on purpose: recovery-key hashes must be
// keyed by their own GUEST_RECOVERY_SECRET (no fallback), so tests prove the
// two uses never share key material.
export const TEST_GUEST_RECOVERY_SECRET = "vitest-guest-recovery-secret-0123456789abcdef";
export const TEST_KID = "alai-test-key";
export const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

// Cloudflare's official always-pass Turnstile test SITE key (it doubles as
// the one makeEnv advertises via meta). The SECRET is deliberately a
// real-looking stand-in and NOT the official always-pass test secret: the
// DEPLOYABLE handler (src/worker/index.ts, what callApi drives) refuses that
// one outright, and only the local-test entry point
// (src/worker/index.local-test.ts, what `app` in ApiCallOptions selects)
// accepts it without the action/hostname bindings. The unit tests exist to
// prove both halves; see turnstile.test.ts. Siteverify is mocked below, so the value
// never leaves the test process.
export const TEST_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
export const TEST_TURNSTILE_SECRET_KEY = "0x4AAAAAAAunit-test-secret-not-the-official-test-key";
export const TEST_TURNSTILE_HOSTNAME = "alai.test";
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Default DD_API_KEY for makeEnv (logger active in tests; intake stubbed). */
export const TEST_DD_API_KEY = "vitest-datadog-intake-key";

/**
 * Recorded Datadog intake POSTs from the global fetch stub (one entry per
 * flush: the DD-API-KEY header value and the raw NDJSON body). Reset with
 * `datadogLogPosts.length = 0` in a beforeEach.
 */
export const datadogLogPosts: Array<{ apiKey: string | null; body: string }> = [];

/**
 * Always-succeed rate limiter stub (structural RateLimitBinding). Tests
 * override individual bindings with success:false / throwing / undefined
 * stubs to prove 429 and fail-closed 503 behavior.
 */
export const okRateLimit = { limit: async () => ({ success: true }) };

// ---------------------------------------------------------------------------
// D1 stub over real SQLite
// ---------------------------------------------------------------------------

class StubStatement {
  constructor(
    private readonly database: DatabaseSync,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): StubStatement {
    return new StubStatement(this.database, this.sql, values);
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const row = this.database.prepare(this.sql).get(...this.params) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return null;
    if (colName !== undefined) return (row[colName] ?? null) as T;
    return row as T;
  }

  async all<T = unknown>(): Promise<D1Result<T>> {
    const rows = this.database.prepare(this.sql).all(...this.params) as unknown[];
    return {
      results: rows as T[],
      success: true,
      meta: { duration: 0, changes: 0, last_row_id: 0, rows_read: rows.length, rows_written: 0 },
    } as unknown as D1Result<T>;
  }

  async run<T = unknown>(): Promise<D1Result<T>> {
    const info = this.database.prepare(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
        rows_read: 0,
        rows_written: Number(info.changes),
      },
    } as unknown as D1Result<T>;
  }

  async raw(): Promise<unknown[]> {
    throw new Error("raw() is not supported by the test D1 stub.");
  }
}

export class D1Stub {
  private readonly database = new DatabaseSync(":memory:");

  prepare(sql: string): StubStatement {
    return new StubStatement(this.database, sql);
  }

  async batch<T = unknown>(statements: StubStatement[]): Promise<T[]> {
    const results: T[] = [];
    for (const statement of statements) {
      results.push((await statement.run()) as T);
    }
    return results;
  }

  async exec(sql: string): Promise<void> {
    this.database.exec(sql);
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  withSession(): D1Stub {
    return this;
  }
}

/** Migration files in filename order (0001, 0002, ...). */
const MIGRATION_FILES: string[] = readdirSync(new URL("../../migrations", import.meta.url))
  .filter((name) => name.endsWith(".sql"))
  .sort();

function migrationSql(name: string): string {
  return readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
}

/** Concatenated migrations, applied in filename order. */
const MIGRATIONS_SQL = MIGRATION_FILES.map((name) => migrationSql(name)).join("\n;\n");

export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: new D1Stub() as unknown as D1Database,
    GOOGLE_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    ADMIN_EMAILS: "admin@example.com",
    SESSION_SECRET: TEST_SESSION_SECRET,
    GUEST_RECOVERY_SECRET: TEST_GUEST_RECOVERY_SECRET,
    DD_API_KEY: TEST_DD_API_KEY,
    SESSION_TTL_DAYS: "7",
    PUBLIC_ORIGINS: "",
    TURNSTILE_SITE_KEY: TEST_TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET_KEY,
    TURNSTILE_EXPECTED_HOSTNAMES: TEST_TURNSTILE_HOSTNAME,
    RATE_LIMIT_GUEST_CREATE: okRateLimit,
    RATE_LIMIT_GUEST_RECOVER: okRateLimit,
    RATE_LIMIT_GUEST_ROTATE: okRateLimit,
    // Strict GLOBAL guest limiter (GuestRateLimitDO): a REAL counting DO
    // instance per makeEnv() call, so each test starts from empty 60s windows.
    // Guest-route tests override with deny/throw/malformed/undefined stubs
    // (see makeGuestLimitNamespace) to drive the fail-closed paths.
    GUEST_LIMIT_DO: makeGuestLimitNamespace(),
    DD_ENV: "dev",
    DD_VERSION: "test-0.1.0",
    DD_GIT_COMMIT_SHA: "testsha00000000000000000000000000000000",
    DD_GIT_REPOSITORY_URL: "https://github.com/nuttea/alai-muearai",
    ...overrides,
  };
}

export async function applyMigrations(db: D1Database): Promise<void> {
  await db.exec(MIGRATIONS_SQL);
}

/**
 * Apply only the migrations whose file name sorts at or before `lastName`
 * (e.g. "0006_car_usable.sql"), leaving the schema in that historical state
 * so a later migration can be exercised against seeded rows.
 */
export async function applyMigrationsUpTo(
  db: D1Database,
  lastName: string,
): Promise<void> {
  if (!MIGRATION_FILES.includes(lastName)) throw new Error(`unknown migration: ${lastName}`);
  await db.exec(
    MIGRATION_FILES.filter((name) => name <= lastName)
      .map((name) => migrationSql(name))
      .join("\n;\n"),
  );
}

// ---------------------------------------------------------------------------
// API caller
// ---------------------------------------------------------------------------

export interface ApiCallOptions {
  /**
   * Which built Worker answers: the deployable handler by default, or the
   * local-test one (`localTestApp` from src/worker/index.local-test).
   */
  app?: WorkerApp;
  body?: unknown;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}

/** Origin the worker serves in tests — callApi requests carry it by default. */
export const WORKER_ORIGIN = "http://worker.test";

export async function callApi(
  env: Env,
  method: string,
  path: string,
  options: ApiCallOptions = {},
): Promise<Response> {
  const headers = new Headers();
  // Empty-string header values mean "omit" — how tests request a genuinely
  // absent header (e.g. Origin: "" to simulate a browser that sends none).
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value !== "") headers.set(name, value);
  }
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  // Browsers attach Origin to every mutating fetch; mirror that here so the
  // suite exercises the same code paths a real SPA hits. Applies only when
  // the caller did NOT mention Origin at all — `Origin: ""` above is an
  // explicit omission (used to prove origin enforcement).
  const mutating = method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE";
  const callerMentionedOrigin = options.headers !== undefined && "Origin" in options.headers;
  if (mutating && !callerMentionedOrigin) {
    headers.set("Origin", WORKER_ORIGIN);
  }
  const cookieHeader = Object.entries(options.cookies ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookieHeader !== "") headers.set("Cookie", cookieHeader);
  const request = new Request(`${WORKER_ORIGIN}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return (options.app ?? app).fetch(request, env);
}

/** Parse Set-Cookie headers into a plain name->value map. */
export function cookiesOf(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const setCookies = res.headers.getSetCookie();
  for (const cookie of setCookies) {
    const [pair] = cookie.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Google identity test double
// ---------------------------------------------------------------------------

// Promise-cached: two concurrent callers must share ONE keygen, or the JWKS
// would serve a different key than the one that signed the test tokens.
let keyPairPromise: Promise<CryptoKeyPair> | null = null;
export function testKeyPair(): Promise<CryptoKeyPair> {
  if (keyPairPromise === null) {
    keyPairPromise = crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    ) as Promise<CryptoKeyPair>;
  }
  return keyPairPromise;
}

export interface TestIdentity {
  sub: string;
  email: string;
  name?: string | null;
}

export interface GoogleJwtOptions {
  /** Override the audience claim (default: our test client id). */
  aud?: string;
  /** Set email_verified on the token (default true). */
  emailVerified?: boolean;
  /** Expire the token one hour ago (well beyond the 60s verify tolerance). */
  expired?: boolean;
  /** Omit exp entirely (requiredClaims must reject it). */
  noExp?: boolean;
}

export async function signGoogleJwt(
  identity: TestIdentity,
  options: GoogleJwtOptions = {},
): Promise<string> {
  const { privateKey } = await testKeyPair();
  const jwt = new SignJWT({
    email: identity.email,
    email_verified: options.emailVerified ?? true,
    name: identity.name ?? identity.email.split("@")[0],
  })
    .setProtectedHeader({ alg: "RS256", kid: TEST_KID })
    .setIssuer("https://accounts.google.com")
    .setAudience(options.aud ?? TEST_GOOGLE_CLIENT_ID)
    .setSubject(identity.sub)
    .setIssuedAt();
  if (options.noExp) {
    // No exp claim at all — requiredClaims must reject this token.
  } else if (options.expired) {
    jwt.setExpirationTime(Math.floor(Date.now() / 1000) - 3600);
  } else {
    jwt.setExpirationTime("10m");
  }
  return jwt.sign(privateKey);
}

/** Hand-built payload helper for claim-presence tests (no exp at all). */
export async function signRawJwt(payload: JWTPayload): Promise<string> {
  const { privateKey } = await testKeyPair();
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: TEST_KID })
    .sign(privateKey);
}

/** Symmetric (HS256) token to prove algorithm confusion is rejected. */
export async function signHs256Jwt(identity: TestIdentity): Promise<string> {
  const secret = new TextEncoder().encode("symmetric-not-rsa-secret");
  return new SignJWT({
    email: identity.email,
    email_verified: true,
    name: identity.name ?? identity.email.split("@")[0],
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://accounts.google.com")
    .setAudience(TEST_GOOGLE_CLIENT_ID)
    .setSubject(identity.sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

// Replaced process-wide: serve Google's JWKS from the test key. Each vitest
// file runs in its own process, so this cannot leak across files; jose caches
// the key set after the first verification.
const jwkPromise = (async () => {
  const { publicKey } = await testKeyPair();
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as Record<string, string>;
  return { ...jwk, kid: TEST_KID, use: "sig", alg: "RS256" };
})();

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url === JWKS_URL) {
    const jwk = await jwkPromise;
    return new Response(JSON.stringify({ keys: [jwk] }), {
      headers: { "content-type": "application/json" },
    });
  }
  if (url === DATADOG_INTAKE_URL) {
    // Buffered logger flush: record the batch (DD-API-KEY header + raw NDJSON
    // body) so logging tests can assert on exactly what would reach Datadog.
    const rawBody = init?.body;
    const headers = new Headers(init?.headers);
    datadogLogPosts.push({
      apiKey: headers.get("DD-API-KEY"),
      body: typeof rawBody === "string" ? rawBody : String(rawBody ?? ""),
    });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url === SITEVERIFY_URL) {
    // Test Turnstile tokens: "good" passes with action "create",
    // "good-recover" passes with action "recover", "reject" fails
    // verification, "throw" simulates a network failure (worker → 503),
    // "http500" a non-200 siteverify (worker → 503), "badjson" an
    // unreadable body (worker → 503), "good-no-hostname" a success response
    // with NO hostname field (worker → 403 via the hostname allowlist), and
    // "good-no-action" a success response with NO action field (worker → 403
    // via the action binding under the enforce policy), and "official-test"
    // the reply Cloudflare documents for the always-pass TEST secret (no
    // action, dummy hostname) — accepted ONLY by the local-test handler.
    const rawBody = init?.body;
    const text = typeof rawBody === "string" ? rawBody : String(rawBody ?? "");
    const token = new URLSearchParams(text).get("response") ?? "";
    if (token === "throw") throw new Error("siteverify unreachable");
    if (token === "http500") {
      return new Response("gateway error", { status: 500 });
    }
    if (token === "badjson") {
      return new Response("<html>not json</html>", {
        headers: { "content-type": "application/json" },
      });
    }
    if (token === "reject") {
      return new Response(
        JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }),
        { headers: { "content-type": "application/json" } },
      );
    }
    const action = token === "good-recover" ? "recover" : "create";
    if (token === "good-no-hostname") {
      return new Response(JSON.stringify({ success: true, action }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (token === "official-test") {
      return new Response(
        JSON.stringify({ success: true, hostname: "dummy-key-pass", "error-codes": [] }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (token === "good-no-action") {
      return new Response(
        JSON.stringify({ success: true, hostname: TEST_TURNSTILE_HOSTNAME }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ success: true, action, hostname: TEST_TURNSTILE_HOSTNAME }),
      { headers: { "content-type": "application/json" } },
    );
  }
  throw new Error(`Unexpected outbound fetch in tests: ${url}`);
};

// ---------------------------------------------------------------------------
// Session login helper
// ---------------------------------------------------------------------------

export interface AuthedSession {
  cookies: Record<string, string>;
  csrfToken: string;
  /** Internal users.id the session was minted for (opaque; NOT the Google sub). */
  userId: string;
}

export async function loginAs(env: Env, identity: TestIdentity): Promise<AuthedSession> {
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
    throw new Error(`login failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as { user: { id: string } | null; csrfToken: string };
  // The login response ROTATES the csrf cookie to one bound to the new
  // session; merge so later calls carry the fresh token.
  const cookies = { ...preCookies, ...cookiesOf(res) };
  expect(cookies[SESSION_COOKIE]).toBeDefined();
  expect(cookies[CSRF_COOKIE]).toBe(body.csrfToken);
  expect(body.csrfToken).toMatch(CSRF_TOKEN_PATTERN);
  if (body.user?.id === undefined || body.user.id === "") {
    throw new Error("login response carried no user id");
  }
  return { cookies, csrfToken: body.csrfToken, userId: body.user.id };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export function validClaim(overrides: Partial<ClaimInput> = {}): ClaimInput {
  return {
    model: "model3",
    province: "bangkok",
    shopId: null,
    shopOther: "Tesla Service Center (pending verification)",
    reasonId: "accident-collision",
    reasonOther: null,
    incidentDate: "2026-01-10",
    submittedDate: "2026-01-12",
    completedDate: null,
    parts: [
      { partId: "bumper", partOther: null, orderedDate: "2026-01-15", arrivedDate: null },
    ],
    notes: null,
    ...overrides,
  };
}

/** Deterministic row-id source — tests must not depend on Math.random()
 * (its hex string can even come out short/empty, which would silently break
 * the distinct-claim Set counts the stats privacy-gate tests rely on). */
let claimRowSeq = 0;

/** Row fixture for computeStats unit tests (bypasses validation). */
export function makeClaimRow(overrides: Partial<ClaimRow> = {}): ClaimRow {
  return {
    id: `claim-${String((claimRowSeq += 1)).padStart(3, "0")}`,
    userId: "user-a",
    model: "model3",
    province: "bangkok",
    shopId: null,
    shopOther: "somewhere",
    reasonId: "accident-collision",
    reasonOther: null,
    incidentDate: null,
    submittedDate: "2026-01-01",
    completedDate: null,
    // Tri-state like production rows: null = unanswered (matches the
    // claims.loaner_car column from migrations/0004_loaner_car.sql).
    loanerCar: null,
    carUsable: null,
    parts: [
      { partId: "bumper", partOther: null, orderedDate: "2026-01-05", arrivedDate: "2026-02-05" },
    ],
    notes: null,
    hidden: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export const USER_A: TestIdentity = { sub: "google-sub-a", email: "a@example.com", name: "A" };
export const USER_B: TestIdentity = { sub: "google-sub-b", email: "b@example.com", name: "B" };
export const ADMIN: TestIdentity = {
  sub: "google-sub-admin",
  email: "admin@example.com",
  name: "Admin",
};

// ---------------------------------------------------------------------------
// Guest helpers
// ---------------------------------------------------------------------------

export interface GuestSession extends AuthedSession {
  userId: string;
  recoveryKey: string;
}

interface GuestUserBody {
  user: { id: string; identity: string; email: string | null; isAdmin: boolean };
  csrfToken: string;
  recoveryKey?: string;
}

async function csrfOf(env: Env): Promise<string> {
  const res = await callApi(env, "GET", "/api/auth/me");
  const csrf = cookiesOf(res)[CSRF_COOKIE];
  if (csrf === undefined) throw new Error("GET /api/auth/me did not issue a csrf cookie");
  return csrf;
}

/** Create a guest account (CSRF + passing Turnstile token by default). */
export async function createGuest(
  env: Env,
  opts: { token?: string; ip?: string } = {},
): Promise<GuestSession> {
  const csrf = await csrfOf(env);
  const res = await callApi(env, "POST", "/api/auth/guest", {
    body: { turnstileToken: opts.token ?? "good" },
    cookies: { [CSRF_COOKIE]: csrf },
    headers: {
      "X-CSRF-Token": csrf,
      ...(opts.ip !== undefined ? { "CF-Connecting-IP": opts.ip } : {}),
    },
  });
  if (res.status !== 200) {
    throw new Error(`guest create failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as GuestUserBody;
  if (body.recoveryKey === undefined) throw new Error("guest create returned no recoveryKey");
  // The create response ROTATES the csrf cookie to one bound to the new
  // guest session — merge so later mutating calls carry the fresh token.
  return {
    cookies: { [CSRF_COOKIE]: csrf, ...cookiesOf(res) },
    csrfToken: body.csrfToken,
    userId: body.user.id,
    recoveryKey: body.recoveryKey,
  };
}

/** Recover (log into) a guest account with a recovery key. */
export async function recoverGuest(
  env: Env,
  recoveryKey: string,
  opts: { token?: string; ip?: string } = {},
): Promise<AuthedSession> {
  const csrf = await csrfOf(env);
  const res = await callApi(env, "POST", "/api/auth/guest/recover", {
    body: { recoveryKey, turnstileToken: opts.token ?? "good-recover" },
    cookies: { [CSRF_COOKIE]: csrf },
    headers: {
      "X-CSRF-Token": csrf,
      ...(opts.ip !== undefined ? { "CF-Connecting-IP": opts.ip } : {}),
    },
  });
  if (res.status !== 200) {
    throw new Error(`guest recover failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as GuestUserBody;
  return {
    cookies: { [CSRF_COOKIE]: csrf, ...cookiesOf(res) },
    csrfToken: body.csrfToken,
    userId: body.user.id,
  };
}
