/**
 * Cloudflare Turnstile server-side verification for unauthenticated guest
 * endpoints (account create + key recovery).
 *
 * TWO POLICIES, ONE DEPLOYABLE: the default "enforce" policy treats
 * Cloudflare's official always-pass TEST secret as a misconfiguration and
 * refuses guest auth with 503 captcha_not_configured — a deployed Worker can
 * never be configured into accepting test tokens. The "local-test" policy
 * (only the local-test entry point wires it, see index.local-test.ts) lets
 * that one secret skip the action/hostname bindings, never the verification.
 *
 * FAIL-CLOSED: guest auth requires a site key (rendered by the frontend), a
 * secret key (server verification) AND a non-empty hostname allowlist
 * (TURNSTILE_EXPECTED_HOSTNAMES). If any of the three is missing from the
 * environment the endpoints refuse with 503 captcha_not_configured — there
 * is no "verification optional" mode and no "allowlist optional" mode. If
 * the siteverify call itself fails (network, non-200, non-JSON) the request
 * is refused 503, never let through.
 *
 * TOKEN BINDING (anti-reuse):
 *  - `action`: the frontend widget MUST set data-action="create" or
 *    "recover"; the server requires the siteverify response's action to
 *    match the endpoint, so a token solved for one endpoint cannot be
 *    replayed against the other.
 *  - `hostname`: the response hostname must be in the configured
 *    TURNSTILE_EXPECTED_HOSTNAMES allowlist (comma separated, REQUIRED) —
 *    tokens solved on a clone domain are rejected, and an empty allowlist
 *    disables guest auth entirely (fail-closed above).
 *
 * Tokens longer than 4096 chars are rejected before any upstream call.
 * No token, key, or secret value is ever logged.
 *
 * Tags: turnstile, captcha, abuse, security, fail-closed, local-test
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/auth/guest.ts, src/worker/env.ts, src/worker/app.ts,
 *   src/worker/index.ts, src/worker/index.local-test.ts, docs/api.md
 */

import { HttpError } from "../http";
import type { Config } from "../env";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN_LENGTH = 4096; // real Turnstile tokens are far below this

/** The widget action each guest endpoint expects. */
export type TurnstileAction = "create" | "recover";

/**
 * Cloudflare's documented always-pass TEST secret. Every token passes with
 * it, so a Worker configured with it has no human check at all. The
 * DEPLOYABLE entry point (src/worker/index.ts) therefore refuses guest auth
 * outright whenever the configured secret equals this value; the exemption
 * from the action/hostname bindings exists ONLY behind the "local-test"
 * policy, which nothing but the local-test entry point
 * (src/worker/index.local-test.ts) selects — never an environment variable,
 * hostname, header or request property.
 */
// Reviewed false positive in the security scan: this is Cloudflare's publicly
// documented always-pass TEST secret, which the Worker REFUSES to accept.
export const TURNSTILE_ALWAYS_PASS_TEST_SECRET = "1x0000000000000000000000000000000AA"; // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret

/**
 * Who is verifying. "enforce" is the only policy the deployable Worker ever
 * uses: the official test secret is a misconfiguration (503). "local-test"
 * is wired solely by the local-test entry point the Playwright suite starts.
 */
export type TurnstilePolicy = "enforce" | "local-test";

const NOT_CONFIGURED_MESSAGE =
  "Guest authentication is temporarily unavailable (verification or hostname allowlist not configured).";

/** True when the secret is, exactly, Cloudflare's official always-pass test secret. */
export function isAlwaysPassTestSecret(secretKey: string): boolean {
  return secretKey === TURNSTILE_ALWAYS_PASS_TEST_SECRET;
}

/**
 * True when guest auth must refuse BEFORE any token handling: either a
 * fail-closed half is missing, or (enforce policy only) the secret is the
 * official always-pass test value. The message never names which case, and
 * never carries a value.
 */
export function turnstileRefused(config: Config, policy: TurnstilePolicy): boolean {
  return (
    !captchaEnabled(config) ||
    (policy === "enforce" && isAlwaysPassTestSecret(config.turnstileSecretKey))
  );
}

/** True when the operator configured all three fail-closed halves of Turnstile. */
export function captchaEnabled(config: Config): boolean {
  return (
    config.turnstileSiteKey !== "" &&
    config.turnstileSecretKey !== "" &&
    config.turnstileExpectedHostnames.size > 0
  );
}

interface SiteverifyResult {
  success?: unknown;
  action?: unknown;
  hostname?: unknown;
}

/**
 * Verify a Turnstile token from a JSON body field `turnstileToken`.
 * `ip` is forwarded as remoteip when known (best practice, optional upstream).
 *
 * `policy` defaults to "enforce": the official test secret is refused 503
 * before any siteverify call, and every successful verification is bound to
 * the endpoint's action and the hostname allowlist. "local-test" additionally
 * lets that one secret through WITHOUT the two bindings (its canned reply
 * carries neither) — but still only after the verification service answers
 * success, and only for that exact secret.
 */
export async function requireTurnstile(
  config: Config,
  body: Record<string, unknown>,
  ip: string | null,
  expectedAction: TurnstileAction,
  policy: TurnstilePolicy = "enforce",
): Promise<void> {
  if (turnstileRefused(config, policy)) {
    throw new HttpError(503, "captcha_not_configured", NOT_CONFIGURED_MESSAGE);
  }
  const token = typeof body.turnstileToken === "string" ? body.turnstileToken : "";
  if (token === "") {
    throw new HttpError(400, "missing_captcha", "A Turnstile token is required.");
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new HttpError(400, "invalid_captcha", "Turnstile token rejected.");
  }
  let response: Response;
  try {
    const form = new URLSearchParams();
    form.set("secret", config.turnstileSecretKey);
    form.set("response", token);
    if (ip) form.set("remoteip", ip);
    response = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
  } catch {
    throw new HttpError(
      503,
      "captcha_unavailable",
      "Verification service is unreachable; request refused.",
    );
  }
  if (!response.ok) {
    throw new HttpError(
      503,
      "captcha_unavailable",
      "Verification service is unavailable; request refused.",
    );
  }
  let parsed: SiteverifyResult;
  try {
    parsed = (await response.json()) as SiteverifyResult;
  } catch {
    throw new HttpError(
      503,
      "captcha_unavailable",
      "Verification service returned an unreadable response; request refused.",
    );
  }
  if (parsed.success !== true) {
    throw new HttpError(403, "captcha_failed", "Captcha verification failed.");
  }
  if (policy === "local-test" && isAlwaysPassTestSecret(config.turnstileSecretKey)) {
    // Official test secret under the local-test policy: its reply has no
    // action/hostname to bind. Verification success was already required.
    return;
  }
  // Cross-endpoint token reuse: the token's action must be this endpoint's.
  if (parsed.action !== expectedAction) {
    throw new HttpError(403, "captcha_failed", "Captcha verification failed.");
  }
  // Cross-domain token reuse: hostname must be in the configured allowlist.
  // captchaEnabled already guaranteed the allowlist is non-empty (fail-closed
  // above), so this check is unconditional on this path.
  const hostname = typeof parsed.hostname === "string" ? parsed.hostname.toLowerCase() : "";
  if (hostname === "" || !config.turnstileExpectedHostnames.has(hostname)) {
    throw new HttpError(403, "captcha_failed", "Captcha verification failed.");
  }
}
