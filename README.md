# Alai Muearai · อะไหล่เมื่อไหร่

An independent community tracker for Tesla repair and replacement-part waits in Thailand. Reports are self-reported, not independently verified; this project is not affiliated with Tesla.

## Report a bug / request a feature

รับรายงานบั๊กและข้อเสนอฟีเจอร์ทั้งภาษาไทยและภาษาอังกฤษ — bug reports and feature requests are welcome in Thai or English. Please use the issue forms so nothing important is missed:

- Something does not work: [Bug report](https://github.com/nuttea/alai-muearai/issues/new?template=bug_report.yml)
- Something is missing or hard to use: [Feature request](https://github.com/nuttea/alai-muearai/issues/new?template=feature_request.yml)
- A security problem: **do not open an issue** — see [SECURITY.md](SECURITY.md).

**Never post a VIN, a licence plate, a recovery key, a session cookie, an order number or an unredacted screenshot.** The issue forms carry the same warning. How to contribute code is in [CONTRIBUTING.md](CONTRIBUTING.md); the rules for everyone taking part are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Privacy

Do not submit VINs, number plates, photographs, or personal information in free-text fields. Part descriptions and part SKUs are private: they are visible only to the claim owner and administrators, and the part SKU field rejects values that look like VINs or shipment tracking numbers. Public statistics are currently disabled until a robust anti-differencing privacy design is implemented and verified. Owners control their own claims; administrators may hide inappropriate reports.

The default account is anonymous: no name, email or phone — a recovery key generated on the device, shown once, and stored only as a hash. Google sign-in is an optional alternative and its script is not even loaded until the owner opens that section. A guest sign-in lasts 30 days on the device; after that the recovery key brings the owner back to the exact page they were trying to open. Anyone can delete their account and every claim with it from the Account page (`DELETE /api/auth/account`). The in-app privacy page (`#/privacy`, `PrivacyPage.tsx`) states all of this to visitors in Thai and English, including how long each kind of data is kept: claims and account data until the owner deletes them; sign-out records at most 31 days, removed by a daily scheduled cleanup on the Worker (see `docs/api.md`, "Retention & Cron Trigger"); rate-limit counters within the hour; and operational logs under Datadog's retention settings. Deleting an account removes data from this system only — anything a third party has already received follows that service's retention settings.

Self-hosted assets: the fonts (IBM Plex Sans Thai / Mono, SIL OFL) and the icons are served from the app itself, so no third party sees visitors by default. The app is installable (`manifest.webmanifest`, opens on My claims).

## Licence

The project's own code is released under the [MIT License](LICENSE). Third-party
material redistributed here is not covered by it and keeps its own licence:
the OCR models and the derived TypeScript OCR runtime (Apache-2.0), the ONNX
Runtime Web binaries (MIT) and the IBM Plex fonts (SIL OFL 1.1). Every asset,
its upstream, version and checksum is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), with the full texts under
[`licenses/`](licenses/). This project is not affiliated with Tesla, Inc.


## Automation (GitHub Actions)

| Workflow | When | What |
|---|---|---|
| Deploy dev | every push to `main` | typecheck, unit tests, build, browser tests, then deploy the **dev** Worker (`--env dev`) |
| CI | pull requests, manual | the same checks with no secrets; safe on forks |
| Security | pull requests, weekly, manual | secrets in history (gitleaks), known dependency vulnerabilities (`npm audit`), dependency review, CodeQL, Semgrep security rules (findings in the Security tab) |
| Deploy production | manual, or when a release is published | the same checks, a guard that only the normal entry point ships, deploy the **production** Worker, then a live health check |
| Dependabot | weekly | dependency and Actions updates as pull requests |

Deploys need the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets; the
Worker's own secrets are set once with `wrangler secret put` (`docs/runbook.md`, section 3).

## Development

Install dependencies with `npm ci` (Node 22.12 or newer — `package.json` `engines`, the floor of the locked `vitest` and `wrangler`; the worker test suite runs real SQL against `node:sqlite`), then run `npm test` and `npm run build`. Google sign-in requires a Google Cloud OAuth web client, the application's exact authorized JavaScript origins, and runtime configuration. Production requires a separate Cloudflare D1 database, Worker secrets and a registered HTTPS origin. Never commit secrets.

### Operator runbook

`docs/runbook.md` is the operator manual: local run, the CI dev deploy, the production deploy checklist (create D1, set `database_id`, set `SESSION_SECRET` / `GUEST_RECOVERY_SECRET` / `TURNSTILE_SECRET_KEY` with `wrangler secret put` — names only, never values in the repo — apply migrations, deploy, verify `/health` and a guest sign-in), migrate and seed, rollback (Worker versions versus forward-only migrations), the moderation procedure, Turnstile key rotation, and what has to be true before `STATS_ENABLED` is ever set on production. The production deploy itself has not been done yet.

### Health endpoint

`GET /health` sits outside `/api`, needs no session, cookie, CSRF or Turnstile, and answers `200 {"status":"ok"}` when `SELECT 1` succeeds on D1, `503 {"status":"degraded"}` otherwise. It writes no log line. Contract: `docs/api.md` ("Health").

### Local runbook

Two fully local modes, no Cloudflare account needed:

- Split (hot reload): `npx wrangler dev --port 8790` — the API plus a local D1 simulator (copy `.dev.vars.example` to `.dev.vars` and replace the two `generate-with-openssl-rand-base64-32` placeholders with real random values; `npm run db:local` applies migrations to the local D1 simulator — it is `wrangler d1 migrations apply DB --local` with no environment, so it feeds the top-level config, not `--env dev`; port 8790 matches the Vite proxy in `vite.config.ts`) — plus `npm run dev` for the SPA on Vite's own port with `/api` proxied across. Local dev config comes from `.dev.vars` (git-ignored) and the top-level `wrangler.jsonc`. In this mode guest sign-in needs a real Turnstile key pair in `.dev.vars`: the always-pass test keys are accepted only under the local-test entry point the Playwright suite starts (see "E2E tests").
- Single origin (production-shaped): `npm run build && npx wrangler dev` after `npm run db:local` — wrangler serves the `dist/` bundle through the same `assets` config production uses: static files come from the asset layer, and only `/api/*` is routed to the Worker first (`run_worker_first`). Unknown non-API paths render the SPA shell.

`npm test` is offline: Google's JWKS and Turnstile siteverify are mocked, D1 is an in-memory SQLite stub, and the OCR sample test reads the committed fixture `tests/fixtures/ocr/sample-shipping-table.jpg` (skips cleanly if absent; override with `ALAI_OCR_SAMPLE=<path>`). A second test, `tests/client/ocr.tesla-order.test.ts`, runs the same pipeline over a real Tesla Repair Order screenshot that is **not in the repository** (it shows a real vehicle identifier): it skips unless `ALAI_OCR_TESLA_ORDER=<path>` points at a private copy of the image, next to which a `<name>.expect.json` holds the facts to assert. Both tests skip when they cannot run; neither is needed for `npm test` to pass.

### Server-side log forwarding (Datadog, optional)

Setting `DD_API_KEY` (documented secret — `npx wrangler secret put DD_API_KEY`; see `.dev.vars.example`) enables server-side forwarding to the Datadog log intake: one **unsampled** summary line per request (method, query-stripped path, status, duration, `X-Request-Id` correlation id, unified service tags `env`/`version` from the `DD_ENV`/`DD_VERSION` wrangler vars) — volume control happens in Datadog via index-level sampling filters, not in the app — complementing Cloudflare Workers Observability (`observability` in `wrangler.jsonc`: the Worker's own console/error logs are on in both environments; invocation logs and native traces are on in `env.dev` only — see "Datadog APM (traces)" below). Batches flush at 20 lines, on request completion, or after 5s; flushes ride `ctx.waitUntil` and are fail-soft — a missing key or a dead intake never affects responses. Privacy guarantees are structural (`src/worker/logging.ts`): request bodies are never loggable, a static denylist replaces authorization/cookie/CSRF headers, emails, recovery keys, tokens and secrets with `[redacted]`, email-shaped substrings are masked, and query strings are always stripped. The key itself never appears in a log line. Without `DD_API_KEY` the logger is a complete no-op.

### Datadog APM (traces) — development only

**Tracing is a development aid, not a production setting.** Server-side APM traces ride Cloudflare's **native OpenTelemetry trace export**: Workers Observability collects runtime traces (handler lifecycle, `fetch` calls, D1 / Durable Object binding spans) and ships them to an OTLP/HTTP destination — in development, Datadog's OTLP intake. There is no Datadog SDK in workerd; the only app-side wiring is `wrangler.jsonc` (`observability.traces` in `env.dev` only, with `head_sampling_rate: 1.0`) plus the `DD_ENV`/`DD_VERSION` vars described above. The OTel export carries traces and logs only — no metrics.

**Production (the top-level Worker) must not export traces.** Native traces record the full request URL (claim ids), the device user-agent and the caller's city on the root span, and a destination cannot redact attributes; invocation logs store the client IP, GPS coordinates, postal code, ISP and request headers per request. So the top level sets `observability.traces.enabled: false` and `observability.logs.invocation_logs: false`, carries no `traces.destinations`, and must stay that way: do not add a destination there, and do not copy the `env.dev` `observability` block up to the top level (`observability` is not inherited by named environments, so the dev setting never reaches production by itself). `tests/worker/observability.test.ts` pins all of this against the committed `wrangler.jsonc`. The one condition on which that could ever change is a product decision that has not been taken: move the claim id out of the URL first. It is not an operator step.

**What the Worker settings do not control:** the browser Datadog SDKs (RUM + browser logs, next section) are enabled at **build time** by `VITE_DD_APPLICATION_ID` / `VITE_DD_CLIENT_TOKEN`, nothing else. Those keys belong in a local `.env.local` (gitignored); they must not be present in a production build unless that is explicitly decided, because the Worker's privacy defaults say nothing about what the browser SDK sends.

Dashboard steps for the dev Worker (one-time, account level):

1. Cloudflare dashboard → **Observability** → **Destinations** → **Add destination**.
2. Name: `datadog-otlp` (any label — this exact name is what `wrangler.jsonc` references in step 6). Destination type: **Traces**.
3. OTLP endpoint — per Datadog's OpenTelemetry docs (verified 2026-11-21 against docs.datadoghq.com/opentelemetry): the traces intake is `https://otlp.<DD_SITE>/api/v2/apm/otlp/v1/traces` — e.g. `https://otlp.datadoghq.com/api/v2/apm/otlp/v1/traces` (US1 `datadoghq.com`), `https://otlp.us5.datadoghq.com/api/v2/apm/otlp/v1/traces` (US5), `https://otlp.datadoghq.eu/api/v2/apm/otlp/v1/traces` (EU). Older write-ups hosting the intake on `api.datadoghq.com` are superseded: current docs use the `otlp.<DD_SITE>` host. (Cloudflare's export guide additionally lists Datadog's Cloudflare-specific integration endpoint, `https://cloudflare.integrations.otlp.<DD_SITE>/v1/traces`, as its Datadog provider example — if the destination form offers a Datadog preset, prefer it; both accept OTLP/HTTP from Cloudflare, which sends JSON encoding only — never the binary protobuf format.)
4. Custom headers: `DD-API-KEY: <your Datadog API key>` — the intake authenticates on this header (use the same key as the `DD_API_KEY` secret for log forwarding).
5. **Save** — Cloudflare fires a test export with your endpoint + headers before accepting the destination, so a wrong URL or key fails at creation, not in production.
6. `wrangler.jsonc` already references the destination: `"destinations": ["datadog-otlp"]` inside `traces`, **inside `env.dev` only**. Only touch it if the destination was deleted and recreated under another name — and then in the dev block alone. Redeploy the dev Worker with `npm run deploy` (`wrangler deploy --env dev`). Optional: `"persist": false` inside the dev `traces` to make Datadog the sole trace store (otherwise traces also persist in Cloudflare for 7 days; from 2026-12-01 stored traces count toward Cloudflare Observability pricing). Events can take several minutes to reach the destination; look for the service `alai-muearai-api-dev` under APM → Traces (there is no `alai-muearai-api` trace service: production exports none).

Unified service tagging — Datadog merges traces, logs and RUM by `service`/`env`/`version` (+`git.commit.sha` for source linking); keep them consistent across the three streams:

| Tag | Source |
|-----|--------|
| `service` | Automatic: the trace export sets `service.name` to the Worker name (`alai-muearai-api` / `alai-muearai-api-dev`) on every span; the log forwarder's `service` field matches. |
| `env` | `DD_ENV` wrangler var (`env.dev` sets `"dev"`; the top-level production Worker does not set it) — stamped on every forwarded log line (`env` field + `ddtags`). Falls back to `"dev"` where the logger is built when unset. |
| `version` | `DD_VERSION` wrangler var (`env.dev` sets `"0.1.0-dev.1"`) — log lines carry a `version` field and `ddtags` of `env:<env>,version:<version>` when set. The trace export separately reports Cloudflare's own deployment id as `faas.version`. |
| `git.commit.sha`, `git.repository_url` | Deploy-time injection ONLY — deliberately not static vars. They are read from the pushed commit, so so `npm run deploy` prefixes `wrangler deploy --env dev` with `DD_GIT_COMMIT_SHA:$(git rev-parse HEAD)` and `DD_GIT_REPOSITORY_URL`, and CI passes `${{ github.sha }}` and the repository URL, so each dev deploy stamps its exact commit and Datadog links traces to source. A manual production deploy passes the same two `--var` flags (`docs/runbook.md`, section 3.8). |

In-worker implementation: `src/worker/logging.ts` reads the tags from `getConfig().ddEnv`/`ddVersion` (`src/worker/env.ts`, which surfaces the `DD_ENV`/`DD_VERSION` bindings); trace-side resource attributes are produced entirely by Cloudflare's exporter (`service.name`, `faas.name`, `faas.version`, `cloud.provider=cloudflare`, `cloudflare.colo`, …).

### E2E tests (Playwright)

`npm run test:e2e` runs the Playwright suite in `e2e/` (Chromium only; `npx playwright install chromium` once). The `playwright.config.ts` webServer is fully self-contained: it builds the SPA (`npm run build`), applies local D1 migrations for the dev environment (`wrangler d1 migrations apply DB --env dev --local`), and serves the production-shaped single-origin mode on `http://127.0.0.1:8797` via `wrangler dev src/worker/index.local-test.ts --env dev --env-file .dev.vars.e2e` (a dedicated port — 8788 is wrangler's default, so a manually started `wrangler dev` never collides with the suite).

**Turnstile, local vs deployed.** The Worker has two entry points over one handler (`src/worker/app.ts`). `src/worker/index.ts` is the deployable one — it is `main` in `wrangler.jsonc`, so it is what every `wrangler deploy` ships, for the top level and for `--env dev` alike — and it **always refuses Cloudflare's official always-pass Turnstile TEST secret**: configured with it, guest create/recover answer `503 captcha_not_configured` and `/api/meta` hides the site key. No environment variable, hostname, request header or request property turns that off, so a configuration slip cannot switch the human check off on a deployed Worker. `src/worker/index.local-test.ts` is the local-test one: the same handler, built with the policy that accepts that one exact test secret without the action/hostname binding its canned siteverify reply never carries. It still requires the verification service to answer success, and real secrets keep full action + hostname enforcement under it. It is reached only by passing it as the positional entry-point argument of `wrangler dev`, which only the Playwright webServer command does; the CI deploy job asserts `wrangler.jsonc`'s `main` is the normal entry point before deploying. `--env dev` is not "local": CI deploys that environment, which is why the split is by entry point and not by environment.

The suite runs in three projects: `chromium` at a desktop size (Thai, the default), `phone` (390×844, touch, mobile emulation) — the app is phone-first, so every journey runs again at that size — and `chromium-en`, the same desktop journeys in **English** (specs import `test` from `e2e/fixtures.ts`, which seeds the app's language key `am.lang` for that project; `e2e/language.spec.ts` covers the real toggle, `e2e/moderation.spec.ts` the guest half of the role matrix). The UI sign-up journeys stay in the `chromium` project only, so the English project adds no account creation. `e2e/phone.spec.ts` (phone project only) asserts that the public, sign-in, claims, new-claim and account pages have no horizontal overflow and that the primary buttons are at least 44px tall. Guest journeys run for real: the webServer uses Cloudflare's official always-pass Turnstile TEST keys with the local-test entry point, which accepts that one test secret without the action/hostname binding it requires of real keys (`src/worker/auth/turnstile.ts`). Covered: guest create → show-once recovery key checkbox gate → My claims (`guest-journey.spec.ts`), signed-out gate → recovery key → back on the same page, the minimal claim lifecycle (model + reason + one waiting part → claim page → mark arrived → two-step delete → empty list, `claims.spec.ts`), the public stats page, the sign-in surfaces and static-asset sanity. The suite mints its accounts in `e2e/global-setup.ts` — one shared guest for signed-in journeys plus one for the desktop sign-out-and-recover test (signing out revokes a session) — because guest creation is rate-limited to 5 per minute per IP and every local test is one IP. Two creations in setup plus the two UI sign-up journeys means **at most one full run per minute locally**; a second run started sooner fails in global setup with 429. Manual `wrangler dev` runs never read `.dev.vars.e2e` — they keep using `.dev.vars`, start the deployable entry point and therefore refuse the test secret. **These tests target the local worker only — never point the suite at a deploy.**


### Datadog (RUM + Logs)

Datadog real-user monitoring (`@datadog/browser-rum`) and browser logs (`@datadog/browser-logs`) are initialized together in `src/client/main.tsx` and enabled only when the build provides both `VITE_DD_APPLICATION_ID` and `VITE_DD_CLIENT_TOKEN` (put them in `.env.local`, which is gitignored); without them the app makes zero Datadog calls, so local development stays fully offline. **Session replay is OFF** (`sessionReplaySampleRate: 0`), as are user-interaction and anonymous-id tracking (`trackUserInteractions: false`, `trackAnonymousUser: false`) and `setUser`. This page carries claim details and a recovery key; a recording of it is a liability with no product benefit.

What Datadog receives, and nothing else:

- RUM view/resource/long-task events and uncaught errors forwarded as browser logs (`forwardErrorsToLogs`), tagged `service: alai-muearai`, `env: <build mode>`.
- The current route name (the `view` field of the hash router) as a global log context property `route`, set in `src/client/App.tsx`.
- No user object at all (`tests/client/telemetry.test.ts`). The only account-derived context is `account: 'guest' | 'google'` (removed on sign-out) — never an id, the email, the name, or any free-text field.
- Render crashes caught by the route-level `ErrorBoundary` (`src/client/components/ErrorBoundary.tsx`) via `datadogRum.addError`, carrying only the React component stack. The boundary's on-screen fallback is a Thai/English card reusing the `ErrorBanner` styling and never prints the raw error.

Before anything leaves the browser, `src/client/telemetry.ts` scrubs every RUM and log event in `beforeSend` (`scrubRumEvent` / `scrubLogEvent`): emails, phone numbers, recovery keys and standalone 24-hex claim ids are replaced in the modifiable text fields, and an event that still carries a claim id afterwards is dropped entirely. View names are route templates (`/claims/:id`), never the real id. The same denylist runs on the Worker's error descriptions (`maskSensitive`). **Native traces and invocation logs (audited 2026-11-29):** Cloudflare's own Worker traces record the full request URL (claim ids), the device user-agent and the caller's city, and a destination cannot redact attributes; Cloudflare's invocation logs store the client IP, GPS coordinates, postal code, ISP and request headers per request. Neither can be scrubbed, so the production-shaped Worker in `wrangler.jsonc` sets `traces.enabled: false` and `logs.invocation_logs: false`. Only `env.dev` keeps both on, as a development aid — it serves the owner's own test data only. Do not turn traces on for a public environment unless the claim id has been moved out of the URL.

The app code never logs emails, display names, recovery keys, or claim text; recovery keys additionally never enter URLs. The node-env unit test `tests/client/ErrorBoundary.test.tsx` pins the reporting contract and the bilingual fallback shape.

### Environments (wrangler.jsonc)

- **Top level = production** (`alai-muearai`, https://alai-muearai.dd-labs.workers.dev): assets from `dist/`, production D1 (`alai-muearai-db`, separate from dev), production rate limits, and the `GUEST_LIMIT_DO` Durable Object binding (see below).
- **`env.dev` = isolated sandbox** (`alai-muearai-api-dev`; `npx wrangler deploy --env dev`, `npx wrangler dev --env dev`): its own Worker on a `workers.dev` URL, its own D1 (`alai-muearai-db-dev`), relaxed per-colo rate limits for manual create/recover/rotate testing, and a real non-interactive Turnstile widget site key committed. It is a deployed environment, so it runs the deployable entry point: `TURNSTILE_SECRET_KEY` must be a real secret, because the official always-pass TEST secret is refused there with 503 (the test pair works only under the local-test entry point — see "E2E tests"). Var maps are NOT merged with the top level — the dev block carries the complete var set; `durable_objects` is not inherited either, so dev redefines it explicitly.
- **Placeholders provision nothing.** Before any REMOTE deploy (either environment): create the D1 database and paste the real `database_id`; set `SESSION_SECRET`, `GUEST_RECOVERY_SECRET` (set once — changing it destroys every recovery key) and `TURNSTILE_SECRET_KEY` via `npx wrangler secret put <NAME> --env dev`; set the real `TURNSTILE_EXPECTED_HOSTNAMES` (an empty allowlist fail-closes guest auth with 503). Local `wrangler dev` never contacts a remote database, so the placeholder ids are safe for local development only.

### Rate limiting: Durable Object strict limiter (deployed)

The simple rate-limiting bindings are approximate and per Cloudflare location (`src/worker/auth/ratelimit.ts`); they are layer 1 only. The strict global limiter is the `GUEST_LIMIT_DO` binding → `GuestRateLimitDO` (SQLite storage, migration tag `v1`, class in `src/worker/auth/guest_limit_do.ts`). It is built and deployed: wired for BOTH environments in `wrangler.jsonc` (`durable_objects` is non-inheritable, so dev redefines it), re-exported from the entrypoint `src/worker/index.ts`, and called on every guest create/recover/rotate after the per-colo bindings (docs/api.md → "Abuse protection"). The simple bindings remain as a cheap per-colo shed in front of it. Still open and not something the Worker config provides: a zone-level WAF rate-limiting rule on `/api/auth/guest*`, which has to be set in the Cloudflare dashboard before launch.

`npm run dev` exposes `#/stats-demo`, a dev-only synthetic statistics preview: all data is fake, generated locally from a fixed seed, the page never fetches anything (no API, no database), and it carries a loud Thai/English mock banner. The route and its code are gated behind `import.meta.env.DEV` with a dynamic import and are fully excluded from production builds (deep-linking `#/stats-demo` in production shows the standard not-found page). `/api/stats` remains disabled regardless.

Sign in with Google requests only basic identity. Google's testing exceptions for basic sign-in are distinct from restrictions on apps requesting sensitive permissions; verify the actual consent-screen settings and origin before launch. OAuth client availability and hosting limits may change.

Production is live at https://alai-muearai.dd-labs.workers.dev (deployed 2026-12-01 and smoke-checked on the live site: guest sign-up and account deletion, Turnstile, admin access). Public statistics are off there until an anti-differencing design exists. Refer to the project issues for current status.
