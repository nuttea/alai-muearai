/**
 * Alai Muearai Worker: DEPLOYABLE entry point.
 *
 * This is the `main` of wrangler.jsonc — what `wrangler deploy` uses for the
 * top level AND for `--env dev` — and the CI deploy job asserts on exactly
 * that before deploying. It builds the handler with NO options, i.e. the
 * "enforce" Turnstile policy: Cloudflare's official always-pass test secret
 * is refused (503 captcha_not_configured), so no configuration slip can
 * switch the human check off on a deployed Worker. The test-secret exemption
 * for the local browser suite lives in a separate entry point that no deploy
 * command references (src/worker/index.local-test.ts). See app.ts for the
 * router, the security model and the error boundary.
 * Google sign-in resolves through google_identities.google_sub and a deleted
 * account's internal id is never re-created (migration 0007) — see app.ts.
 * The default export also carries the Cron Trigger handler (`scheduled`: the
 * daily sign-out revocation cleanup); wrangler.jsonc declares the schedule.
 *
 * Tags: entrypoint, worker, deployable, turnstile, cron
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts, src/worker/index.local-test.ts,
 *   wrangler.jsonc, src/worker/auth/turnstile.ts,
 *   .github/workflows/deploy-dev.yml, tests/worker/revocationRetention.test.ts
 */

import { createApp } from "./app";

// wrangler registers Durable Object classes only when they are exported from
// the entrypoint (`wrangler deploy --dry-run` fails locally otherwise, and
// wrangler.jsonc binds GUEST_LIMIT_DO → GuestRateLimitDO). The class itself
// lives in auth/guest_limit_do.ts; this re-export is the deployment wiring.
export { GuestRateLimitDO } from "./auth/guest_limit_do";

export default createApp();
