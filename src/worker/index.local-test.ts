/**
 * Alai Muearai Worker: LOCAL-TEST entry point — never deploy this.
 *
 * The same handler as the deployable entry point (src/worker/index.ts), built
 * with the "local-test" Turnstile policy so the Playwright suite can create
 * guest accounts with Cloudflare's official always-pass TEST key pair: that
 * one exact secret is accepted without the action/hostname bindings its
 * canned reply never carries. Verification success is STILL required, and a
 * real secret keeps full action + hostname enforcement. The difference is
 * code this file selects — no environment variable, hostname, header or
 * request property can turn it on — so a Worker started from the deployable
 * entry point cannot reach it, whatever it is configured with.
 *
 * Nothing in wrangler.jsonc points here: `wrangler deploy` (top level and
 * `--env dev`) always uses its `main`, the deployable entry point. This file
 * is reached only by passing it as the positional entry-point argument of
 * `wrangler dev`, which only playwright.config.ts's webServer command does.
 * `wrangler dev` does not fire Cron Triggers on its own ("triggers.crons" is
 * deployment config), so the daily sign-out revocation cleanup is exercised
 * by the worker unit tests (tests/worker/revocationRetention.test.ts).
 *
 * Tags: entrypoint, worker, local-test, turnstile, e2e
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts, src/worker/index.ts, playwright.config.ts,
 *   src/worker/auth/turnstile.ts, .dev.vars.e2e, .github/workflows/deploy-dev.yml,
 *   tests/worker/revocationRetention.test.ts
 */

import { createApp } from "./app";

// Same deployment wiring as the deployable entry point: the Durable Object
// class must be exported from whatever entry point wrangler loads.
export { GuestRateLimitDO } from "./auth/guest_limit_do";

export default createApp({ turnstilePolicy: "local-test" });
