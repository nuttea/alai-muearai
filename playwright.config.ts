/**
 * Playwright E2E configuration — single-origin local worker, two viewports.
 *
 * The webServer is the PRODUCTION-SHAPED local mode: `npm run build` puts the
 * SPA bundle in dist/, `wrangler d1 migrations apply DB --env dev --local`
 * makes sure the local dev-environment D1 simulator has all migrations, and
 * `wrangler dev --env dev` serves dist/ through the same `assets` config
 * production uses (only /api/* reaches the Worker). Dev vars come from the
 * git-ignored `.dev.vars.e2e` via `--env-file` — disposable dev secrets plus
 * Cloudflare's official always-pass Turnstile TEST keys (the widget renders
 * and auto-solves anywhere).
 *
 * The worker started here is the LOCAL-TEST entry point
 * (src/worker/index.local-test.ts), passed as `wrangler dev`'s positional
 * entry-point argument: it is the only handler that accepts that one test
 * secret without the action/hostname binding it requires of real keys, and
 * it still requires the verification service to answer success. The
 * deployable entry point (wrangler.jsonc `main`, src/worker/index.ts) refuses
 * the test secret with 503, so nothing else has to be trusted for that. No
 * environment variable, hostname or request property selects the exemption.
 * Manual `wrangler dev` runs keep reading `.dev.vars` untouched and start the
 * deployable entry point.
 *
 * Three projects over the same specs: `chromium` at a desktop size (Thai,
 * the UI default), `phone` (390×844, touch, mobile emulation) — the app is
 * phone-first, so the phone project runs every journey again at that size
 * (`phone.spec.ts` runs there only) — and `chromium-en` (issue #8, T7): the
 * same desktop journeys in ENGLISH, the app's second language. Specs import
 * `test` from e2e/fixtures.ts, whose `page` override seeds the app's language
 * key (`am.lang` = `en`) for that project only; e2e/language.spec.ts covers
 * the real toggle in every project.
 *
 * Account budget, per run (guest creation is limited to 5/minute per address
 * and every local test is one address): global setup mints TWO accounts, the
 * UI sign-up journeys in guest-journey.spec.ts TWO more (desktop project
 * `chromium` only — they skip by project name everywhere else). `chromium-en`
 * therefore adds NO UI sign-up: it only re-runs journeys that need no new
 * account. A new UI sign-up journey must stay pinned to `chromium`, or the
 * budget is exceeded.
 *
 * These tests target the LOCAL worker only, on the dedicated port 8797
 * (8788 is wrangler's default — a manually started `wrangler dev` would sit
 * there, so E2E stays out of its way; `reuseExistingServer` only reuses a
 * LOCAL server, CI always starts fresh — and a server started by hand from
 * the deployable entry point would simply fail guest creation with 503,
 * never weaken the check). A DEPLOYED environment must use its
 * own real keys and hostnames — never point the suite at a deploy.
 *
 * Tests run in fresh browser contexts. Signed-in journeys SHARE one throwaway
 * account minted by e2e/global-setup.ts; only the two desktop sign-up
 * journeys mint accounts through the real UI.
 *
 * Tags: e2e, playwright, config, turnstile, mobile, bilingual
 * Model: glm-5.4 (ZCode)
 * Related: .dev.vars.e2e, e2e/fixtures.ts, e2e/helpers.ts, e2e/language.spec.ts,
 *   e2e/moderation.spec.ts, wrangler.jsonc (env.dev), README.md,
 *   src/worker/index.local-test.ts, src/worker/auth/turnstile.ts,
 *   src/client/context.tsx (am.lang), docs/runbook.md
 */

import { defineConfig, devices } from '@playwright/test'

const PORT = 8797
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  // One throwaway guest per run (guest creation is rate-limited per IP).
  globalSetup: './e2e/global-setup.ts',
  // Generous per-test budget: the auth surfaces depend on live CDNs
  // (accounts.google.com GIS + challenges.cloudflare.com Turnstile solves).
  timeout: 90_000,
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    {
      name: 'phone',
      use: { browserName: 'chromium', ...devices['iPhone 13'], defaultBrowserType: 'chromium' },
    },
    {
      // Same desktop size as `chromium`, same specs, ENGLISH. The language
      // comes from e2e/fixtures.ts (page override, seeds `am.lang`), not from
      // a storageState: the specs pick their own storageState per describe.
      name: 'chromium-en',
      use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } },
    },
  ],
  fullyParallel: true,
  retries: 1,
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  webServer: {
    // Build the SPA, then apply local D1 migrations for env dev (idempotent;
    // it records applied migrations in the simulator), then serve the whole
    // app from ONE origin on the dedicated port. The positional entry point
    // selects the LOCAL-TEST handler (see the header); wrangler.jsonc's env.dev
    // and .dev.vars.e2e supply the configuration, as before.
    command:
      'npm run build && npx wrangler d1 migrations apply DB --env dev --local && ' +
      `npx wrangler dev src/worker/index.local-test.ts --env dev --port ${PORT} --ip 127.0.0.1 --env-file .dev.vars.e2e`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
  // Playwright artifacts stay out of git (see .gitignore).
  outputDir: 'test-results/',
})
