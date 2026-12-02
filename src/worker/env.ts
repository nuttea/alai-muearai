/**
 * Worker environment bindings and config parsing.
 *
 * Tags: config, worker, turnstile
 * Model: glm-5.4 (ZCode)
 * Related: wrangler.jsonc, .dev.vars.example, src/worker/app.ts,
 *   src/worker/index.ts, src/worker/index.local-test.ts, src/worker/auth/turnstile.ts
 */

import type { RateLimitBinding } from "./auth/ratelimit";
import type { GuestLimitNamespace } from "./auth/global_ratelimit";
import { turnstileRefused, type TurnstilePolicy } from "./auth/turnstile";

export interface Env {
  DB: D1Database;
  /** Google OAuth web client id — audience check for ID tokens. */
  GOOGLE_CLIENT_ID: string;
  /** Comma-separated lowercase admin emails. Empty disables moderation. */
  ADMIN_EMAILS: string;
  /** HMAC secret for session cookies. `wrangler secret put SESSION_SECRET`. */
  SESSION_SECRET: string;
  /**
   * INDEPENDENT HMAC secret for guest recovery-key hashes. REQUIRED for any
   * guest account to be created or recovered; fail-closed — recovery_key.ts
   * refuses to hash when this is empty, and there is deliberately NO fallback
   * to SESSION_SECRET (a leaked session key must not also expose key hashes).
   * `wrangler secret put GUEST_RECOVERY_SECRET`.
   * WARNING: setting or changing this value DESTROYS every existing recovery
   * key (old hashes can no longer be verified) — guest accounts become
   * unrecoverable. Set it once BEFORE the first guest account exists.
   * Keys hashed under SESSION_SECRET (the pre-launch dev scheme) exist only
   * in local/dev databases; production never verifies against SESSION_SECRET
   * and there is no migration path from those hashes (dev data is disposable).
   */
  GUEST_RECOVERY_SECRET: string;
  /** Session lifetime in days. */
  SESSION_TTL_DAYS?: string;
  /** Comma-separated CORS-allowed origins. Empty = same-origin only. */
  PUBLIC_ORIGINS?: string;
  /**
   * Turnstile (guest create + recover). BOTH keys must be configured or the
   * guest endpoints refuse with 503 — verification is never optional.
   * Site key is public (wrangler var); secret key via `wrangler secret put`.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /**
   * Comma-separated hostnames allowed in siteverify responses. REQUIRED:
   * when empty the guest endpoints fail CLOSED with 503 (anti-clone-domain
   * token reuse is never optional).
   */
  TURNSTILE_EXPECTED_HOSTNAMES?: string;
  /**
   * Per-location (per-colo) abuse protection for guest endpoints. REQUIRED
   * in production: if a binding is missing or errors, the endpoint fails
   * CLOSED (503 rate_limit_unavailable). See src/worker/auth/ratelimit.ts
   * for the honest per-colo semantics and docs/api.md for the launch
   * requirements this does NOT replace.
   */
  RATE_LIMIT_GUEST_CREATE?: RateLimitBinding;
  RATE_LIMIT_GUEST_RECOVER?: RateLimitBinding;
  RATE_LIMIT_GUEST_ROTATE?: RateLimitBinding;
  /**
   * Strict GLOBAL abuse limiting for the guest endpoints (Durable Object,
   * SQLite-backed — free-plan compatible via new_sqlite_classes). One
   * instance serves every colo, so its counters hold across locations —
   * the guarantee the per-location bindings above structurally cannot give.
   * REQUIRED in production: absent namespace, DO errors, or a malformed
   * decision all fail CLOSED (503 rate_limit_unavailable). Budgets are code
   * constants in auth/global_ratelimit.ts; see wrangler.jsonc `migrations`
   * (new_sqlite_classes) for the deployment wiring.
   */
  GUEST_LIMIT_DO?: GuestLimitNamespace;
  /**
   * Datadog Logs HTTP intake API key (OPTIONAL, documented secret —
   * `wrangler secret put DD_API_KEY`). Enables server-side log forwarding
   * (src/worker/logging.ts): request summaries + error context as batched
   * NDJSON. Missing/empty disables forwarding entirely (logger is a no-op).
   * The key is NEVER written to a log line — it travels only in the intake
   * request's DD-API-KEY header — and log lines carry no PII (static
   * denylist redaction, see logging.ts).
   */
  DD_API_KEY?: string;
  /**
   * Datadog unified service tagging (wrangler vars, see wrangler.jsonc
   * env.dev). DD_ENV names the environment ("dev" in env.dev), DD_VERSION
   * the deploy's version — both are stamped onto every forwarded log line
   * (env/version fields + ddtags, src/worker/logging.ts) and describe the
   * same tags APM traces carry (the OTLP trace export itself reports the
   * Worker name as service.name and Cloudflare's own version as
   * faas.version). DD_GIT_COMMIT_SHA is injected at deploy time once the
   * repo has commits (package.json "deploy" TODO) — deliberately NOT a
   * static placeholder var here.
   */
  DD_ENV?: string;
  DD_VERSION?: string;
  /**
   * Datadog unified service tagging, git half (injected at deploy time via
   * `wrangler deploy --var DD_GIT_COMMIT_SHA:$(git rev-parse HEAD)` from the
   * CI workflow / package.json deploy script — never a committed var). Stamped
   * onto every forwarded log line as git_commit_sha / git_repository_url so
   * logs join APM traces by the same git tags.
   */
  DD_GIT_COMMIT_SHA?: string;
  DD_GIT_REPOSITORY_URL?: string;
  /**
   * Public statistics feature flag for GET /api/stats (OPTIONAL var).
   * Opt-in and FAIL-CLOSED: only the literal value "true" (trimmed,
   * case-insensitive) turns the route on; anything else — absent, empty,
   * misspelled — keeps the honest disabled state. The default must stay
   * OFF: the current aggregate design (exact medians, rounded counts)
   * cannot withstand temporal differencing; see src/worker/stats/aggregate.ts.
   * Set per environment (e.g. STATS_ENABLED = "true" on the dev Worker in
   * wrangler.jsonc env.dev vars, or in .dev.vars for local experiments).
   */
  STATS_ENABLED?: string;
}

export interface Config {
  googleClientId: string;
  sessionSecret: string;
  /**
   * Independent recovery-key hashing secret (GUEST_RECOVERY_SECRET). Never
   * derived from sessionSecret — empty stays empty and callers fail closed.
   */
  recoveryKeySecret: string;
  sessionTtlSeconds: number;
  adminEmails: ReadonlySet<string>;
  publicOrigins: ReadonlySet<string>;
  turnstileSiteKey: string;
  turnstileSecretKey: string;
  turnstileExpectedHostnames: ReadonlySet<string>;
  /** Fail-closed per-location abuse controls (see auth/ratelimit.ts). */
  rateLimits: {
    guestCreate: RateLimitBinding | undefined;
    guestRecover: RateLimitBinding | undefined;
    guestRotate: RateLimitBinding | undefined;
  };
  /**
   * Fail-closed strict GLOBAL abuse control for guest endpoints (see
   * auth/global_ratelimit.ts and auth/guest_limit_do.ts). Undefined stays
   * undefined — callers refuse, there is no fallback.
   */
  guestLimit: GuestLimitNamespace | undefined;
  /**
   * Datadog intake API key (DD_API_KEY). Empty disables log forwarding
   * (fail-soft no-op logger). Documented secret — NEVER logged; it appears
   * only in the intake POST's DD-API-KEY header.
   */
  ddApiKey: string;
  /**
   * Datadog env tag (DD_ENV). Empty falls back to "dev" where the logger is
   * built (index.ts) so an unconfigured Worker keeps its current tag.
   */
  ddEnv: string;
  /** Datadog service version (DD_VERSION). Empty omits the version field. */
  ddVersion: string;
  /** Datadog git tags (DD_GIT_COMMIT_SHA / DD_GIT_REPOSITORY_URL). Empty omits. */
  ddGitCommitSha: string;
  ddGitRepositoryUrl: string;
  /**
   * Whether GET /api/stats serves real aggregates (STATS_ENABLED === "true").
   * False (the default) serves emptyStats() — see Env.STATS_ENABLED and
   * src/worker/stats/aggregate.ts for the privacy rationale behind the
   * fail-closed default.
   */
  statsEnabled: boolean;
}

const DAY_SECONDS = 86400;

export function getConfig(env: Env): Config {
  // 30 days (was 7): repairs run for weeks, and an owner coming back to
  // mark a part arrived should not find themselves signed out first. The
  // recovery key still covers every later return.
  let ttlDays = 30;
  if (env.SESSION_TTL_DAYS) {
    const parsed = Number.parseInt(env.SESSION_TTL_DAYS, 10);
    if (Number.isFinite(parsed)) ttlDays = Math.min(30, Math.max(1, parsed));
  }
  const adminEmails = new Set(
    (env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
  const publicOrigins = new Set(
    (env.PUBLIC_ORIGINS ?? "")
      .split(",")
      .map((o) => o.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  );
  return {
    googleClientId: env.GOOGLE_CLIENT_ID ?? "",
    sessionSecret: env.SESSION_SECRET ?? "",
    // NO fallback to SESSION_SECRET: the recovery-key hash secret is its own
    // credential (see Env.GUEST_RECOVERY_SECRET). Missing ⇒ empty ⇒ callers
    // refuse (fail-closed), never silently reuse the session secret.
    recoveryKeySecret: env.GUEST_RECOVERY_SECRET ?? "",
    sessionTtlSeconds: ttlDays * DAY_SECONDS,
    adminEmails,
    publicOrigins,
    turnstileSiteKey: (env.TURNSTILE_SITE_KEY ?? "").trim(),
    turnstileSecretKey: (env.TURNSTILE_SECRET_KEY ?? "").trim(),
    turnstileExpectedHostnames: new Set(
      (env.TURNSTILE_EXPECTED_HOSTNAMES ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
    rateLimits: {
      guestCreate: env.RATE_LIMIT_GUEST_CREATE,
      guestRecover: env.RATE_LIMIT_GUEST_RECOVER,
      guestRotate: env.RATE_LIMIT_GUEST_ROTATE,
    },
    guestLimit: env.GUEST_LIMIT_DO,
    ddApiKey: (env.DD_API_KEY ?? "").trim(),
    ddEnv: (env.DD_ENV ?? "").trim(),
    ddVersion: (env.DD_VERSION ?? "").trim(),
    ddGitCommitSha: (env.DD_GIT_COMMIT_SHA ?? "").trim(),
    ddGitRepositoryUrl: (env.DD_GIT_REPOSITORY_URL ?? "").trim(),
    // Opt-in only: the literal "true" enables public stats; every other
    // value (absent/empty/anything else) keeps the route fail-closed OFF.
    statsEnabled: (env.STATS_ENABLED ?? "").trim().toLowerCase() === "true",
  };
}

export function isAdminEmail(config: Config, email: string | undefined | null): boolean {
  if (!email) return false;
  return config.adminEmails.has(email.toLowerCase());
}

/**
 * The Google client id is public (it appears in page HTML), but a placeholder
 * must never leak to clients: sign-in is impossible with it and it would
 * mislead the frontend. Returns null unless the id looks fully configured.
 */
export function publicGoogleClientId(config: Config): string | null {
  const id = config.googleClientId;
  if (id === "" || id.startsWith("REPLACE_WITH")) return null;
  if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) return null;
  return id;
}

/**
 * The Turnstile SITE key is public and rendered by the frontend; it is only
 * exposed when verification is fully configured — site key, secret key AND
 * the hostname allowlist (all three are fail-closed, see auth/turnstile.ts).
 * Advertising the widget without any half would mislead the frontend into
 * showing a flow the endpoints would refuse with 503, just like a
 * placeholder Google client id would. Under the default policy the site key
 * is likewise hidden when the SECRET is Cloudflare's official always-pass
 * test value: guest auth refuses it (auth/turnstile.ts), so the widget must
 * not be advertised. `policy` is "local-test" only for the local-test entry
 * point (src/worker/index.local-test.ts).
 */
export function publicTurnstileSiteKey(
  config: Config,
  policy: TurnstilePolicy = "enforce",
): string | null {
  if (turnstileRefused(config, policy)) {
    return null;
  }
  return config.turnstileSiteKey;
}
