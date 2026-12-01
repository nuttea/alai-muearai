/**
 * Fail-closed abuse protection over the Workers Rate Limiting binding.
 *
 * HONEST SEMANTICS (verified against Cloudflare docs, 2026-11): the native
 * `ratelimits` binding ("simple" mode — the ONLY mode) is approximate and
 * PER-CLOUDFLARE-LOCATION (per colo). It is NOT a globally strict counter:
 * each location keeps its own count and even that is locally cached. Periods
 * are constrained to 10 or 60 seconds. It therefore raises attack cost but
 * cannot cap a multi-location attacker by itself — strict global limiting
 * needs a Durable Object (documented as a launch requirement, see docs/api.md
 * "Abuse protection"). We deliberately do NOT implement an in-memory limiter:
 * a per-isolate counter would look like protection while providing none.
 *
 * FAIL-CLOSED: if the binding is missing from the environment (operator
 * misconfiguration) or the limit() call throws, guest auth is REFUSED with
 * 503 rate_limit_unavailable — never allowed through unprotected.
 *
 * Tags: ratelimit, abuse, security, fail-closed
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest.ts, wrangler.jsonc, docs/api.md
 */

import { HttpError } from "../http";

/**
 * Minimal structural type for the Workers Rate Limiting binding
 * (`env.RATE_LIMIT_*`). Declared locally so we don't depend on a specific
 * @cloudflare/workers-types version's `RateLimit` shape.
 */
export interface RateLimitBinding {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Enforce one limit check. Throws 503 when the binding is absent or errors,
 * 429 when the caller exceeded the configured per-location budget.
 */
export async function enforceRateLimit(
  binding: RateLimitBinding | undefined,
  key: string,
): Promise<void> {
  if (binding === undefined) {
    throw new HttpError(
      503,
      "rate_limit_unavailable",
      "Abuse protection is not configured; guest authentication is disabled.",
    );
  }
  let result: { success: boolean };
  try {
    result = await binding.limit({ key });
  } catch {
    throw new HttpError(
      503,
      "rate_limit_unavailable",
      "Abuse protection is unavailable; request refused.",
    );
  }
  if (!result || result.success !== true) {
    throw new HttpError(429, "rate_limited", "Too many requests. Try again later.");
  }
}

/** Client IP for rate-limit keys; "unknown" collapses only when absent. */
export function clientIp(req: Request): string {
  return req.headers.get("CF-Connecting-IP")?.trim() || "unknown";
}
