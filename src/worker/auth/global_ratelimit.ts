/**
 * Strict GLOBAL guest abuse limiting via a Durable Object (SQLite-backed).
 *
 * The guest endpoints are protected by THREE independent layers, all of which
 * must pass (order on the route: per-colo -> global -> captcha):
 *   1. Workers Rate Limiting bindings — approximate, PER-COLO (per Cloudflare
 *      location). See auth/ratelimit.ts. Unchanged by this module.
 *   2. THIS module — exact GLOBAL counters in `GuestRateLimitDO`. Every colo
 *      funnels into ONE Durable Object instance (`idFromName`), whose SQLite
 *      rows survive eviction and restart, so the counts hold across all
 *      locations — the thing per-colo bindings structurally cannot do.
 *   3. Real Turnstile on create/recover — auth/turnstile.ts. Unchanged.
 *
 * FAIL-CLOSED, NO BYPASS: a missing binding, an idFromName/get/check error,
 * an unknown scope, a bad key, or a malformed decision all refuse the request
 * with 503 rate_limit_unavailable. Only an explicit `allowed: true` decision
 * proceeds; only an explicit `allowed: false` produces a 429. There is no
 * bypass flag, no dev allowlist, no in-memory fallback limiter (a per-isolate
 * counter would look like protection while providing none).
 *
 * Counting semantics: EVERY check counts — denied attempts included — so an
 * attacker cannot probe the boundary at zero cost. Trade-off (accepted, and
 * identical in spirit to the per-colo bindings): an attacker who burns a
 * shared IP's budget also blocks that IP's legitimate users until the window
 * rolls over. Windows are fixed and short (60s), and Turnstile still gates
 * create/recover, so the residual lockout risk is small and time-bounded.
 *
 * Tags: ratelimit, abuse, security, fail-closed, durable-objects
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest_limit_do.ts, src/worker/auth/ratelimit.ts, src/worker/env.ts, wrangler.jsonc, docs/api.md
 */

import { HttpError } from "../http";

/** The guest endpoint scopes a global limit exists for. */
export type GuestScope = "create" | "recover" | "rotate";

export const GUEST_SCOPES: readonly GuestScope[] = ["create", "recover", "rotate"];

export function isGuestScope(value: string): value is GuestScope {
  return GUEST_SCOPES.some((scope) => scope === value);
}

export interface GuestScopeLimit {
  /**
   * Attempts allowed per window per key (key = client IP for create/recover,
   * guest account id for rotate) — globally, across every colo. Mirrors the
   * matching per-colo binding budget in wrangler.jsonc on purpose: the DO
   * layer must never be looser than the binding layer, so a multi-colo
   * attacker is held to the same per-source budget as a single-colo one.
   */
  perKey: number;
  /**
   * Attempts allowed per window across ALL keys of this scope — the global
   * ceiling that caps distributed (many-IP) attacks the per-key budget alone
   * cannot cap. Sized generously above legitimate traffic for this site;
   * raise deliberately, never remove.
   */
  total: number;
  /** Fixed window length in seconds. */
  windowSeconds: number;
}

/**
 * Single source of truth for the global budgets, shared by the caller and by
 * `GuestRateLimitDO` (which refuses unknown scopes rather than guessing).
 * `perKey` values mirror wrangler.jsonc `ratelimits` (namespaces 1001-1003);
 * if you change one side, change both — tests pin this contract.
 */
export const GUEST_LIMITS: Record<GuestScope, GuestScopeLimit> = {
  create: { perKey: 5, total: 100, windowSeconds: 60 },
  recover: { perKey: 10, total: 200, windowSeconds: 60 },
  rotate: { perKey: 5, total: 100, windowSeconds: 60 },
};

/**
 * Stable identity of the single limiter DO instance. Versioned suffix: bump
 * it to start from empty buckets (deploy-time escape hatch), never to "fix"
 * an active attack — windows are 60s and self-clear.
 */
export const GUEST_LIMIT_DO_IDENTITY = "guest-abuse-global-v1";

/**
 * Bucket key reserved for a scope's global-ceiling counter inside the DO.
 * Regular keys are validated to never equal it (see the DO and
 * enforceGuestGlobalLimit), so it cannot collide with an IP or account id.
 */
export const TOTAL_BUCKET_KEY = "__total__";

const MAX_KEY_LENGTH = 256;

/** One decision from the limiter DO. */
export interface GuestLimitDecision {
  allowed: boolean;
  /** Seconds until the current window closes (>= 1) when denied. */
  retryAfterSeconds: number;
}

/** The one RPC method the limiter DO exposes to the worker. */
export interface GuestRateLimitStub {
  check(scope: string, key: string): Promise<GuestLimitDecision>;
}

/**
 * Minimal structural view of a `DurableObjectNamespace` bound as
 * `GUEST_LIMIT_DO`. The real namespace (and wrangler dev's local one)
 * satisfies this structurally; tests fabricate it directly. Declared here so
 * neither env.ts nor the tests depend on workers-types RPC generics.
 */
export interface GuestLimitNamespace {
  idFromName(name: string): { toString(): string };
  get(id: { toString(): string }): GuestRateLimitStub;
}

/**
 * Enforce one global check. Throws 503 when the namespace is absent or
 * anything goes wrong (fail-closed), 429 only on an explicit denial.
 *
 * `key` is the client IP (`clientIp(req)`) for create/recover and the guest
 * account id (`session.userId`) for rotate — the same keys the per-colo
 * bindings use, so both layers agree on what "one source" is.
 */
export async function enforceGuestGlobalLimit(
  namespace: GuestLimitNamespace | undefined,
  scope: GuestScope,
  key: string,
): Promise<void> {
  // Scope and key are validated BEFORE the namespace is touched: a
  // programming error must fail closed here, never mutate the DO with a
  // scope/limit pair it does not know.
  if (!isGuestScope(scope)) {
    throw new HttpError(503, "rate_limit_unavailable", "Abuse protection is unavailable; request refused.");
  }
  const normalizedKey = typeof key === "string" ? key.trim() : "";
  if (
    normalizedKey === "" ||
    normalizedKey.length > MAX_KEY_LENGTH ||
    normalizedKey === TOTAL_BUCKET_KEY
  ) {
    throw new HttpError(503, "rate_limit_unavailable", "Abuse protection is unavailable; request refused.");
  }
  if (namespace === undefined) {
    throw new HttpError(
      503,
      "rate_limit_unavailable",
      "Abuse protection is not configured; guest authentication is disabled.",
    );
  }
  try {
    const stub = namespace.get(namespace.idFromName(GUEST_LIMIT_DO_IDENTITY));
    const decision = (await stub.check(scope, normalizedKey)) as unknown;
    if (
      decision === null ||
      typeof decision !== "object" ||
      typeof (decision as GuestLimitDecision).allowed !== "boolean"
    ) {
      // Malformed response = we cannot know the decision = refuse.
      throw new HttpError(
        503,
        "rate_limit_unavailable",
        "Abuse protection is unavailable; request refused.",
      );
    }
    const verdict = decision as GuestLimitDecision;
    if (verdict.allowed !== true) {
      const seconds =
        typeof verdict.retryAfterSeconds === "number" && Number.isFinite(verdict.retryAfterSeconds)
          ? Math.max(1, Math.ceil(verdict.retryAfterSeconds))
          : GUEST_LIMITS[scope].windowSeconds;
      throw new HttpError(429, "rate_limited", `Too many requests. Try again in about ${seconds} seconds.`);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      503,
      "rate_limit_unavailable",
      "Abuse protection is unavailable; request refused.",
    );
  }
}
