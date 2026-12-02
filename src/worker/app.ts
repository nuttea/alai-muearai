/**
 * Alai Muearai Worker: the request handler and router, built per policy.
 *
 * ONE handler, TWO entry points. createApp() with no options is the
 * DEPLOYABLE Worker (src/worker/index.ts — what `wrangler deploy` uses for
 * the top level and env.dev): it verifies Turnstile under the "enforce"
 * policy, which refuses Cloudflare's official always-pass test secret with
 * 503 captcha_not_configured, whatever the environment, hostname, headers or
 * request properties say. The "local-test" policy is selected ONLY by the
 * local-test entry point (src/worker/index.local-test.ts), which the
 * Playwright webServer starts (positional entry-point argument of
 * `wrangler dev`) and which no deploy command references.
 *
 * Routes (all JSON; errors shaped {error:{code,message}}):
 *  GET    /health                            liveness + D1 probe, OUTSIDE /api: no
 *                                            session, no cookies, no log line (see
 *                                            healthResponse)
 *  GET    /api/meta                          public reference data (+csrf issue)
 *  POST   /api/auth/google                   verify Google ID token, set session
 *  POST   /api/auth/guest                    create guest account (per-colo+global ratelimit, captcha)
 *  POST   /api/auth/guest/recover            log in with recovery key (per-colo+global ratelimit, captcha)
 *  POST   /api/auth/guest/rotate             rotate recovery key (guest session, per-colo+global ratelimit)
 *  GET    /api/auth/me                       current user (or null) + csrf
 *  POST   /api/auth/logout                   clear session cookie
 *  DELETE /api/auth/account                   erase the signed-in account and all its claims
 *  POST   /api/claims                        create own claim
 *  GET    /api/claims                        list own claims
 *  GET    /api/claims/:id                    own claim
 *  PATCH  /api/claims/:id                    partial update (parts replaced wholesale)
 *  PATCH  /api/claims/:id/parts/:index       targeted part-date update (quick action;
 *                                             only orderedDate/arrivedDate, server-side merge)
 *  DELETE /api/claims/:id                    permanent delete
 *  GET    /api/stats                         public aggregate (opt-in via STATS_ENABLED;
 *                                            default: honest empty state). Also the ONE
 *                                            read behind #/shops/:id and #/parts/:id
 *                                            (per-shop and per-part-category figures,
 *                                            same flag, same gates, issue #6). There is
 *                                            deliberately NO /api/shops, /api/parts or
 *                                            /api/admin/shops route: the shop list is
 *                                            public reference data in /api/meta, and
 *                                            curating it means editing the seed file.
 *  GET    /api/admin/claims                  admin: inspect claims (?status=all|visible|hidden)
 *  POST   /api/admin/claims/:id/hide         admin: hide from stats ({note} required)
 *  POST   /api/admin/claims/:id/restore      admin: restore ({note} required)
 *  GET    /api/admin/claims/:id/log          admin: moderation history of one claim
 * Every hide/restore appends to the append-only moderation_log (0008).
 *
 * Security model:
 *  - Typed identities: sessions carry {type: google|guest, userId, …}.
 *    Guests have NO email anywhere (no fake emails); admin is Google-only.
 *    Google sign-in resolves through google_identities.google_sub; an unknown
 *    subject gets a fresh random internal id, so a deleted account's id is
 *    never re-created and no pre-deletion cookie works again (migration 0007).
 *  - CSRF: three layers on every mutating request — Origin/Referer must be
 *    the site's own origin or a PUBLIC_ORIGINS entry (origin_failed 403),
 *    a SIGNED token bound to the presented session echoes the __Host-csrf
 *    cookie in X-CSRF-Token (csrf_failed 403), and the cookie is __Host-
 *    prefixed so browsers refuse injected/fixated copies. Tokens rotate at
 *    every login/logout/rotate transition (see auth/csrf.ts).
 *  - Guest endpoints are FAIL-CLOSED on missing/broken abuse controls:
 *    per-location Workers Rate Limiting bindings (503 rate_limit_unavailable),
 *    the strict GLOBAL GUEST_LIMIT_DO Durable Object behind them (503 on any
 *    error or missing binding, 429 only on an explicit denial), and Turnstile
 *    verification (503 captcha_*) — never an in-memory pretend limiter. See
 *    auth/ratelimit.ts for the honest per-colo semantics and
 *    auth/global_ratelimit.ts for the global budgets and fail-closed contract.
 *  - Guest key rotation bumps users.account_version; sessions embed the
 *    version at mint time and the router refuses stale ones, so rotation
 *    invalidates every previous session of that account.
 *  - Expected owner: a mutating session route (claims, key rotation, account
 *    deletion) whose X-Account-Id header names another account than the
 *    session's is refused with 409 account_mismatch before any write — a
 *    page left open on account A cannot act under account B after a sign-in
 *    in another tab (auth/expectedOwner.ts). An absent header is accepted.
 *  - Retention: sign-out revocations (D1 denylist rows, opaque ids without
 *    an owner) are kept at most REVOKED_SESSION_RETENTION_MS (31 days) and
 *    removed by the DAILY cron below, with or without traffic. The handler
 *    touches nothing else. Account deletion writes no revocation row: the
 *    missing user row already ends every session of the account.
 *    Cron triggers are NOT inherited by named environments — wrangler.jsonc
 *    declares the schedule for the top level AND env.dev. A missed run only
 *    means rows live longer than the maximum; it never revives a signed-out
 *    session, whose token expires within the session TTL (30 days).
 *
 * Observability: every request gets a crypto.randomUUID() correlation id
 * (echoed back as X-Request-Id) and at most ONE sampled (10%) summary log
 * line to the Datadog intake — method, query-stripped path, status,
 * duration_ms, requestId, and unified service tags (env from the DD_ENV
 * config, "dev" as the fallback; version from DD_VERSION when configured) —
 * via the fail-soft buffered logger (logging.ts; no-op unless DD_API_KEY is
 * configured). Query strings, request bodies and sensitive headers never
 * reach a log line. APM traces ride Cloudflare's native OTel export
 * (wrangler.jsonc observability.traces → an Observability destination on
 * Datadog's OTLP intake) — no Datadog SDK in workerd.
 *
 * Error boundary: EVERYTHING that can throw while answering a request —
 * including reading the configuration (getConfig) — runs inside the try, so
 * a misconfiguration or a broken binding surfaces as a controlled JSON error
 * with the security headers, never as an unhandled exception.
 *
 * Tags: router, api, security, guest, turnstile, error-boundary, stats, shops, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/index.ts, src/worker/index.local-test.ts, docs/api.md,
 *   src/worker/env.ts, src/worker/auth/expectedOwner.ts,
 *   tests/worker/expectedOwner.test.ts, src/worker/auth/turnstile.ts,
 *   src/worker/auth/global_ratelimit.ts, src/worker/auth/guest_limit_do.ts,
 *   tests/worker/health.test.ts, docs/runbook.md
 */

import { getConfig, isAdminEmail, publicGoogleClientId, publicTurnstileSiteKey, type Config, type Env } from "./env";
import {
  applyCors,
  corsPreflight,
  errorResponse,
  errorResponseFrom,
  jsonResponse,
  parseCookies,
  readJson,
  requireTrustedOrigin,
  withCookies,
  withSecurityHeaders,
} from "./http";
import { BufferedLogger, trackWaitUntil, type WaitUntilHost } from "./logging";
import { ensureCsrf, isMutating, mintCsrfWithCleanup, requireCsrf } from "./auth/csrf";
import { accountMismatch } from "./auth/expectedOwner";
import {
  SESSION_COOKIE,
  clearSessionCookies,
  createSessionToken,
  googleSessionUser,
  sessionCookie,
  verifySessionToken,
  type SessionUser,
} from "./auth/session";
import type { UserDTO } from "../shared/api";
import { GoogleAuthError, verifyGoogleIdToken } from "./auth/google";
import {
  createGuestAccount,
  recoverGuestAccount,
  rotateGuestKey,
} from "./auth/guest";
import { clientIp, enforceRateLimit } from "./auth/ratelimit";
import { enforceGuestGlobalLimit } from "./auth/global_ratelimit";
import { requireTurnstile, type TurnstilePolicy } from "./auth/turnstile";
import { metaResponse } from "./meta";
import {
  createClaim,
  deleteOwnClaim,
  getOwnClaim,
  listOwnClaims,
  patchOwnClaim,
  patchOwnPartDates,
  toClaimDTO,
} from "./claims/service";
import { computeStats, emptyStats } from "./stats/aggregate";
import {
  getClaim,
  getUserAccountState,
  isSessionRevoked,
  listClaimsAdmin,
  listModerationLog,
  listVisibleClaims,
  nowIso,
  pruneRevokedSessions,
  revokeSession,
  deleteUserAccount,
  setClaimHidden,
  resolveGoogleUser,
} from "./db";
import type { ClaimAdminDTO, ModerationLogEntryDTO } from "../shared/api";

/** What an entry point chooses. Only the local-test entry point passes a policy. */
export interface AppOptions {
  /**
   * Turnstile policy, "enforce" by default. "local-test" lets the official
   * always-pass test secret skip the action/hostname bindings (verification
   * success is still required) — it is never selected by configuration.
   */
  turnstilePolicy?: TurnstilePolicy;
}

/**
 * A built Worker: the fetch handler wrangler calls (ctx optional for tests)
 * and the Cron Trigger handler (wrangler.jsonc "triggers.crons", daily).
 */
export interface WorkerApp {
  fetch(req: Request, env: Env, executionCtx?: WaitUntilHost): Promise<Response>;
  /**
   * Daily retention cleanup: deletes sign-out revocation rows older than
   * REVOKED_SESSION_RETENTION_MS and nothing else. Reads the clock itself
   * (no request, no user traffic needed) and is one idempotent DELETE, so
   * overlapping runs are safe: each removes whatever is expired when it
   * starts, and a row is removed at most once.
   */
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void>;
}

interface RouteContext {
  config: Config;
  req: Request;
  db: D1Database;
  session: SessionUser | null;
  /** Turnstile policy chosen by the entry point that built this handler. */
  turnstilePolicy: TurnstilePolicy;
}

/** Typed user DTO: guests have email null and can never be admin. */
function userDTO(config: Config, session: SessionUser): UserDTO {
  return {
    id: session.userId,
    identity: session.type,
    email: session.type === "google" ? session.email : null,
    name: session.type === "google" ? session.name : null,
    // Google-only, structurally: guests have no email to allowlist.
    isAdmin: session.type === "google" && isAdminEmail(config, session.email),
  };
}

function toAdminDTO(row: Awaited<ReturnType<typeof getClaim>> & object): ClaimAdminDTO {
  const dto = toClaimDTO(row);
  return { ...dto, isHidden: row.hidden, userId: row.userId };
}

async function handle(ctx: RouteContext, segments: string[]): Promise<Response> {
  const { req, config, db, session } = ctx;
  const method = req.method;

  // ----- public -----------------------------------------------------------
  if (method === "GET" && isPath(segments, "meta")) {
    const csrf = await ensureCsrf(req, session?.jti ?? null, config.sessionSecret);
    const body = {
      ...metaResponse(
        publicGoogleClientId(config),
        publicTurnstileSiteKey(config, ctx.turnstilePolicy),
        Math.round(config.sessionTtlSeconds / 86400),
      ),
      csrfToken: csrf.token,
    };
    return withCookies(jsonResponse(body), csrf.cookies);
  }

  if (method === "GET" && isPath(segments, "stats")) {
    const csrf = await ensureCsrf(req, session?.jti ?? null, config.sessionSecret);
    // Opt-in feature flag (STATS_ENABLED, fail-closed default OFF — production
    // never sets it yet): with the flag set, serve computeStats over NON-HIDDEN
    // claims only (hidden claims are pre-filtered here, per the computeStats
    // contract); without it, the honest disabled empty state. The privacy
    // rationale for the default (temporal differencing) lives in
    // stats/aggregate.ts and applies to the enabled path too. The browsing
    // dimensions (per-shop, per-part-category) ride inside this same payload
    // so one page view costs one read and nothing is gated differently.
    const body = config.statsEnabled
      ? computeStats(await listVisibleClaims(db))
      : emptyStats();
    return withCookies(jsonResponse(body), csrf.cookies);
  }

  // ----- auth: google ------------------------------------------------------
  if (method === "POST" && isPath(segments, "auth", "google")) {
    await requireCsrf(req, session?.jti ?? null, config.sessionSecret);
    const body = (await readJson(req)) as Record<string, unknown>;
    const credential = typeof body.credential === "string" ? body.credential : "";
    if (credential === "") {
      return errorResponse(400, "missing_credential", "credential (Google ID token) is required.");
    }
    let identity;
    try {
      identity = await verifyGoogleIdToken(credential, config.googleClientId);
    } catch (err) {
      if (err instanceof GoogleAuthError) return errorResponse(401, err.code, err.message);
      throw err;
    }
    // Resolves through google_identities.google_sub; an unknown subject gets a
    // fresh random internal id, so a deleted id is never re-created. The
    // session is minted for the id the database operation returned.
    const userId = await resolveGoogleUser(db, identity, nowIso());
    const sessionUser = googleSessionUser(userId, identity.email, identity.name);
    return await sessionResponse(ctx, sessionUser);
  }

  // ----- auth: guest --------------------------------------------------------
  // Fail-closed order on unauthenticated endpoints: CSRF -> per-colo rate
  // limit -> GLOBAL DO rate limit -> captcha -> logic. Missing bindings/keys
  // refuse with 503, never pass; the DO check throws 503 on any failure and
  // 429 only on an explicit allowed:false (see auth/global_ratelimit.ts).
  if (method === "POST" && isPath(segments, "auth", "guest")) {
    await requireCsrf(req, session?.jti ?? null, config.sessionSecret);
    await enforceRateLimit(config.rateLimits.guestCreate, clientIp(req));
    await enforceGuestGlobalLimit(config.guestLimit, "create", clientIp(req));
    const body = (await readJson(req)) as Record<string, unknown>;
    await requireTurnstile(config, body, clientIp(req), "create", ctx.turnstilePolicy);
    const { sessionUser, recoveryKey } = await createGuestAccount(db, config);
    // Privilege transition: rotate the CSRF token to one bound to the NEW
    // session so no pre-login token survives the login.
    const csrf = await mintCsrfWithCleanup(sessionUser.jti, config.sessionSecret);
    return withCookies(
      jsonResponse(
        { user: userDTO(config, sessionUser), csrfToken: csrf.token, recoveryKey },
      ),
      await transitionCookies(ctx, sessionUser, csrf),
    );
  }

  if (method === "POST" && isPath(segments, "auth", "guest", "recover")) {
    await requireCsrf(req, session?.jti ?? null, config.sessionSecret);
    await enforceRateLimit(config.rateLimits.guestRecover, clientIp(req));
    await enforceGuestGlobalLimit(config.guestLimit, "recover", clientIp(req));
    const body = (await readJson(req)) as Record<string, unknown>;
    await requireTurnstile(config, body, clientIp(req), "recover", ctx.turnstilePolicy);
    const sessionUser = await recoverGuestAccount(db, config, body.recoveryKey);
    return await sessionResponse(ctx, sessionUser);
  }

  if (method === "POST" && isPath(segments, "auth", "guest", "rotate")) {
    if (session === null) {
      return errorResponse(401, "unauthorized", "Sign in with the current recovery key first.");
    }
    if (session.type !== "guest") {
      return errorResponse(403, "forbidden", "Only guest accounts have a recovery key.");
    }
    await requireCsrf(req, session.jti, config.sessionSecret);
    // The page must act for the account the cookie belongs to (#two-tabs).
    const mismatch = accountMismatch(req, session);
    if (mismatch !== null) return mismatch;
    await enforceRateLimit(config.rateLimits.guestRotate, session.userId);
    // Rotate keys GLOBALLY by guest account id — a multi-colo attacker rotating
    // one account from many locations still hits the same per-account budget.
    await enforceGuestGlobalLimit(config.guestLimit, "rotate", session.userId);
    const body = (await readJson(req)) as Record<string, unknown>;
    const { sessionUser, recoveryKey } = await rotateGuestKey(db, config, session, body.currentKey);
    // Fresh cookie for the caller: the version bump killed every prior
    // session on this account, including the one making this request. The
    // CSRF token rotates with it (bound to the new session's jti).
    const csrf = await mintCsrfWithCleanup(sessionUser.jti, config.sessionSecret);
    return withCookies(
      jsonResponse(
        { user: userDTO(config, sessionUser), csrfToken: csrf.token, recoveryKey },
      ),
      await transitionCookies(ctx, sessionUser, csrf),
    );
  }

  // ----- auth: session info / logout ---------------------------------------
  if (method === "GET" && isPath(segments, "auth", "me")) {
    const csrf = await ensureCsrf(req, session?.jti ?? null, config.sessionSecret);
    return withCookies(
      jsonResponse({ user: session ? userDTO(config, session) : null, csrfToken: csrf.token }),
      csrf.cookies,
    );
  }

  if (method === "POST" && isPath(segments, "auth", "logout")) {
    await requireCsrf(req, session?.jti ?? null, config.sessionSecret);
    // A sign-out is for the account the page shows. One sent under another
    // account's id would end that other account's session instead (two tabs,
    // two accounts), so it is refused and the session stays valid. A visitor
    // without a session still gets the cookies cleared.
    if (session !== null) {
      const mismatch = accountMismatch(req, session);
      if (mismatch !== null) return mismatch;
    }
    // Server-side revocation: the stateless cookie alone cannot invalidate a
    // session, so the jti goes on the denylist (one indexed D1 read per
    // authenticated request).
    if (session !== null) await revokeSession(db, session.jti, nowIso());
    // Transition out: rotate to a fresh anon-bound token so the session-bound
    // one dies with the session it was bound to.
    const csrf = await mintCsrfWithCleanup(null, config.sessionSecret);
    return withCookies(new Response(null, { status: 204 }), [
      ...clearSessionCookies(),
      ...csrf.cookies,
    ]);
  }

  // ----- auth: erase the account ------------------------------------------
  // The owner's right to erasure: the signed-in account and EVERY claim it
  // owns are deleted in one transaction (db.deleteUserAccount). Nothing here
  // takes a user id from the request — the session alone decides whose
  // account goes, so it can never touch anyone else's data. The session is
  // NOT written to the revocation denylist, deliberately: every
  // authenticated request re-checks that the account exists, so the missing
  // user row ends every session of the account at once — the requesting
  // device's included, even if it keeps its cookie. See deleteUserAccount.
  //
  // Expected-owner precondition (auth/expectedOwner.ts): a page that named
  // the account it acts for (X-Account-Id) is refused with 409
  // account_mismatch when the cookie now belongs to someone else — a
  // confirmation made on one account's screen must never erase another.
  if (method === "DELETE" && isPath(segments, "auth", "account")) {
    if (session === null) {
      return errorResponse(401, "unauthorized", "Sign in first.");
    }
    await requireCsrf(req, session.jti, config.sessionSecret);
    const mismatch = accountMismatch(req, session);
    if (mismatch !== null) return mismatch;
    await deleteUserAccount(db, session.userId);
    const csrf = await mintCsrfWithCleanup(null, config.sessionSecret);
    return withCookies(new Response(null, { status: 204 }), [
      ...clearSessionCookies(),
      ...csrf.cookies,
    ]);
  }

  // ----- claims (owner-scoped) --------------------------------------------
  if (segments[0] === "claims") {
    if (session === null) {
      return errorResponse(401, "unauthorized", "Sign in first.");
    }
    // Private reads carry the same precondition as writes: a page that
    // acts for A is never answered with the cookie's account B (the
    // Insights card, "My claims" and the claim page all read this way).
    if (req.method === "GET") {
      const mismatch = accountMismatch(req, session);
      if (mismatch !== null) return mismatch;
    }

    // Every mutation below carries the expected-owner precondition
    // (auth/expectedOwner.ts), checked AFTER the CSRF proof and before any
    // write: refused with 409 account_mismatch when the page acts for an
    // account other than the session's. Reads never check.
    const asOwner = (): Response | null => accountMismatch(req, session);

    if (method === "POST" && segments.length === 1) {
      await requireCsrf(req, session.jti, config.sessionSecret);
      const mismatch = asOwner();
      if (mismatch !== null) return mismatch;
      const body = await readJson(req);
      return jsonResponse({ claim: await createClaim(db, session.userId, body) }, 201);
    }
    if (method === "GET" && segments.length === 1) {
      return jsonResponse({ claims: await listOwnClaims(db, session.userId) });
    }
    if (segments.length === 2) {
      const id = segments[1];
      if (method === "GET") {
        return jsonResponse({ claim: await getOwnClaim(db, id, session.userId) });
      }
      if (method === "PATCH") {
        await requireCsrf(req, session.jti, config.sessionSecret);
        const mismatch = asOwner();
        if (mismatch !== null) return mismatch;
        const body = await readJson(req);
        return jsonResponse({ claim: await patchOwnClaim(db, id, session.userId, body) });
      }
      if (method === "DELETE") {
        await requireCsrf(req, session.jti, config.sessionSecret);
        const mismatch = asOwner();
        if (mismatch !== null) return mismatch;
        await deleteOwnClaim(db, id, session.userId);
        return new Response(null, { status: 204 });
      }
    }
    // Targeted single-part date update: PATCH /api/claims/:id/parts/:index
    // ("อะไหล่มาแล้ว" quick action). Server-side merge keeps the rest of the
    // parts array safe from stale-client overwrites; only the two date keys
    // are patchable.
    if (method === "PATCH" && segments.length === 4 && segments[2] === "parts") {
      await requireCsrf(req, session.jti, config.sessionSecret);
      const mismatch = asOwner();
      if (mismatch !== null) return mismatch;
      const id = segments[1];
      // The last segment is the part's stable id, or its index for clients
      // and rows that predate ids (resolved server-side).
      const key = segments[3];
      const body = await readJson(req);
      return jsonResponse({
        claim: await patchOwnPartDates(db, id, session.userId, key, body),
      });
    }
  }

  // ----- admin moderation (Google-only) ------------------------------------
  if (segments[0] === "admin" && segments[1] === "claims") {
    if (session === null) return errorResponse(401, "unauthorized", "Sign in first.");
    // Typed check: guests can never administer, independent of email. The
    // email is what the admin allowlist AND the moderation log (actor_email)
    // are keyed on, so a session without one is refused here as well.
    if (session.type !== "google" || session.email === null || !isAdminEmail(config, session.email)) {
      return errorResponse(403, "forbidden", "Administrator access is required.");
    }

    if (method === "GET" && segments.length === 2) {
      const statusParam = new URL(req.url).searchParams.get("status") ?? "all";
      const status = statusParam === "visible" || statusParam === "hidden" ? statusParam : "all";
      const rows = await listClaimsAdmin(db, status);
      return jsonResponse({ claims: rows.map(toAdminDTO) });
    }
    if (method === "POST" && segments.length === 4) {
      const id = segments[2];
      const hidden = segments[3] === "hide" ? true : segments[3] === "restore" ? false : null;
      if (hidden === null) return errorResponse(404, "not_found", "Unknown admin action.");
      await requireCsrf(req, session.jti, config.sessionSecret);
      // As everywhere else: the action is for the account the page shows,
      // and the log names the administrator who really performed it.
      const mismatch = accountMismatch(req, session);
      if (mismatch !== null) return mismatch;
      const body = (await readJson(req)) as Record<string, unknown>;
      // The note is required: a moderation action nobody can explain is not
      // reviewable. Validated BEFORE anything is written.
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (note.length < 1 || note.length > 200) {
        return errorResponse(400, "invalid_note", "note must be 1-200 characters.");
      }
      const changed = await setClaimHidden(
        db,
        id,
        hidden,
        { actorId: session.userId, actorEmail: session.email, note },
        nowIso(),
      );
      if (!changed) return errorResponse(404, "not_found", "Claim not found.");
      const row = await getClaim(db, id);
      return jsonResponse({ claim: row === null ? null : toAdminDTO(row) });
    }
    // Moderation history of one claim — admin-only, like everything here.
    // The operator email in it is never part of any public payload.
    if (method === "GET" && segments.length === 4 && segments[3] === "log") {
      if ((await getClaim(db, segments[2])) === null) {
        return errorResponse(404, "not_found", "Claim not found.");
      }
      const log: ModerationLogEntryDTO[] = (await listModerationLog(db, segments[2])).map((row) => ({
        id: row.id,
        action: row.action,
        actorEmail: row.actorEmail,
        note: row.note,
        createdAt: row.createdAt,
      }));
      return jsonResponse({ log });
    }
  }

  return errorResponse(404, "not_found", "Unknown API route.");
}

/**
 * Login-style response for a PRIVILEGE TRANSITION (google login, guest
 * recover): user + a CSRF token freshly minted and bound to the NEW session
 * (never the pre-login token) + fresh session cookie. Binding rotation here
 * is what makes a stolen pre-login anonymous token useless after login.
 */
async function sessionResponse(ctx: RouteContext, sessionUser: SessionUser): Promise<Response> {
  const csrf = await mintCsrfWithCleanup(sessionUser.jti, ctx.config.sessionSecret);
  return withCookies(
    jsonResponse({ user: userDTO(ctx.config, sessionUser), csrfToken: csrf.token }),
    [
      sessionCookie(await createSessionToken(sessionUser, ctx.config), ctx.config),
      ...csrf.cookies,
    ],
  );
}

/**
 * Cookies for guest create/rotate with the transition-minted CSRF token the
 * response body already carries (pass the SAME mint — never mint twice, the
 * body token and the cookie must match).
 */
async function transitionCookies(
  ctx: RouteContext,
  sessionUser: SessionUser,
  csrf: { cookies: string[] },
): Promise<string[]> {
  return [
    sessionCookie(await createSessionToken(sessionUser, ctx.config), ctx.config),
    ...csrf.cookies,
  ];
}

/**
 * How long the D1 probe may take before /health reports "degraded": a
 * database that does not answer is as unusable as one that refuses, and a
 * health check must not hang with it.
 */
const HEALTH_PROBE_TIMEOUT_MS = 5_000;

/**
 * GET /health — the endpoint the deploy checklist and any future uptime
 * monitor call (docs/runbook.md). Contract:
 *   - OUTSIDE /api, on purpose: no session is read, no CSRF cookie is issued,
 *     no Origin check applies, so it answers to anyone with or without a
 *     session cookie, and it stays reachable while Turnstile or any other
 *     feature is misconfigured (it never touches the configuration).
 *   - 200 {"status":"ok"} when `SELECT 1` answers on the D1 binding;
 *     503 {"status":"degraded"} when the binding is missing, throws or does
 *     not answer within HEALTH_PROBE_TIMEOUT_MS. Nothing about the failure
 *     (no error text, no ids) is revealed to the caller.
 *   - Never logged: no Datadog line and no console output, because a probe
 *     is polled and the caller supplies nothing worth recording. The
 *     failure itself is visible through the status code.
 *   - `Cache-Control: no-store` (with the security headers) so no cache
 *     turns a stale "ok" into a lie.
 */
async function healthResponse(db: D1Database | undefined): Promise<Response> {
  const body = (status: "ok" | "degraded") =>
    withSecurityHeaders(jsonResponse({ status }, status === "ok" ? 200 : 503));
  if (db === undefined) return body("degraded");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = db.prepare("SELECT 1").first();
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), HEALTH_PROBE_TIMEOUT_MS);
    });
    const row = await Promise.race([probe, timeout]);
    return row === null ? body("degraded") : body("ok");
  } catch {
    return body("degraded");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isPath(segments: string[], ...expected: string[]): boolean {
  return segments.length === expected.length && expected.every((part, i) => segments[i] === part);
}

/** Stamp the per-request correlation id onto the response (visible to clients). */
function withRequestId(response: Response, requestId: string): Response {
  const out = new Response(response.body, response);
  out.headers.set("X-Request-Id", requestId);
  return out;
}

/**
 * Build the Worker's fetch handler. Called with NO options by the deployable
 * entry point; the local-test entry point is the only caller that passes
 * { turnstilePolicy: "local-test" }.
 */
export function createApp(options: AppOptions = {}): WorkerApp {
  const turnstilePolicy: TurnstilePolicy = options.turnstilePolicy ?? "enforce";
  return {
    async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
      // Runs outside any request: no logger, no config and no rate limits are
      // needed — only the database. A failed run rejects (Cloudflare reports
      // it); the next day's run catches up, because the DELETE is keyed on
      // each row's own age.
      await pruneRevokedSessions(env.DB, nowIso());
    },
    async fetch(req: Request, env: Env, executionCtx?: WaitUntilHost): Promise<Response> {
      // Everything below is filled inside the try: a request must never be
      // answered by a rejected promise, whatever the configuration or the
      // request itself does.
      let logger: BufferedLogger | null = null;
      let startedAtMs = Date.now();
      let requestId = "";
      let requestPath = "";
      const finish = (response: Response): Response => {
        if (requestPath !== "") {
          logger?.request(req.method, requestPath, response.status, Date.now() - startedAtMs, requestId);
          logger?.flushOnRequestCompletion();
        }
        return requestId === "" ? response : withRequestId(response, requestId);
      };
      try {
        startedAtMs = Date.now();
        requestId = crypto.randomUUID();
        requestPath = new URL(req.url).pathname;
        const config = getConfig(env);
        // Per-request buffered Datadog logger (see logging.ts): disabled
        // entirely unless DD_API_KEY is configured; batched (20 lines /
        // request completion / 5s interval), flushed via ctx.waitUntil,
        // fail-soft, PII-scrubbed and query-stripped. The sampled request
        // line carries method, path, status, duration and this requestId —
        // never the query string, headers or body.
        logger = new BufferedLogger({
          apiKey: config.ddApiKey,
          waitUntil: (promise) => trackWaitUntil(executionCtx, promise),
          // Unified service tagging from config (DD_ENV / DD_VERSION wrangler
          // vars — see wrangler.jsonc env.dev). "dev" stays the fallback for
          // an unconfigured Worker (top-level production sets its own DD_ENV
          // later).
          envTag: config.ddEnv || "dev",
          version: config.ddVersion,
          gitCommitSha: config.ddGitCommitSha,
          gitRepositoryUrl: config.ddGitRepositoryUrl,
        });
        if (req.method === "OPTIONS") return finish(corsPreflight(env, req));
        const url = new URL(req.url);
        // Liveness probe: answered before the CSRF wall, the session lookup
        // and the logger's request line (see healthResponse). Only the exact
        // GET is special; any other method or path falls through as usual.
        // wrangler.jsonc routes it to the Worker (`run_worker_first`), since
        // the asset layer would otherwise answer with the SPA shell.
        if (req.method === "GET" && url.pathname === "/health") {
          return withRequestId(
            await healthResponse(env.DB),
            requestId,
          );
        }
        const segments = url.pathname.split("/").filter((segment) => segment !== "");
        if (segments[0] !== "api") {
          return finish(withSecurityHeaders(errorResponse(404, "not_found", "API routes live under /api.")));
        }
        // CSRF wall 1 — Origin: every mutating /api request must come from
        // the site's own origin or an allowlisted one, before any handler or
        // DB read runs. See http.requireTrustedOrigin; csrf.ts documents the
        // full three-layer scheme (__Host- cookie, signed session-bound
        // token, this).
        if (isMutating(req.method)) requireTrustedOrigin(req, config);
        const cookies = parseCookies(req);
        let session: SessionUser | null = null;
        // ONLY the __Host- prefixed cookie is read. The name used before the
        // prefix is never accepted again: a browser without the prefixed
        // cookie could otherwise be handed a valid token planted under the
        // old name by a sibling subdomain, and would quietly work inside
        // that account. Sign-ins from before the prefix simply sign in again.
        const rawSession = cookies[SESSION_COOKIE];
        if (rawSession !== undefined) {
          session = await verifySessionToken(rawSession, config);
        }
        if (session !== null && (await isSessionRevoked(env.DB, session.jti))) {
          session = null; // Logged out: denylist beats the still-valid signature.
        }
        if (session !== null) {
          // A session is only valid while its account still exists and is of
          // the kind the session claims — so deleting an account ends every
          // session of it at once, Google ones included. Guest sessions are
          // additionally bound to their mint-time account version: rotating
          // the recovery key invalidates all earlier sessions.
          const state = await getUserAccountState(env.DB, session.userId);
          if (
            state === null ||
            state.identityType !== session.type ||
            (session.type === "guest" && state.accountVersion !== session.accountVersion)
          ) {
            session = null;
          }
        }
        const ctx: RouteContext = { config, req, db: env.DB, session, turnstilePolicy };
        const response = await handle(ctx, segments.slice(1));
        return finish(applyCors(env, req, withSecurityHeaders(response)));
      } catch (err) {
        // req is passed so the operator log carries method + ROUTE TEMPLATE
        // (http.requestLogContext) — never the query string or a record id.
        // The same sanitized description (error name + masked message) goes
        // to the Datadog intake via the fail-soft logger; the raw Error
        // object is never logged anywhere.
        return finish(
          withSecurityHeaders(
            errorResponseFrom(err, req, (fields) => logger?.log(fields)),
          ),
        );
      }
    },
  };
}
