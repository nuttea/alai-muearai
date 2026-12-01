<!--
Tags: docs, contributing, issues, privacy, development, e2e, bilingual
Model: glm-5.4 (ZCode)
Related: README.md, SECURITY.md, CODE_OF_CONDUCT.md,
  .github/ISSUE_TEMPLATE/, .github/PULL_REQUEST_TEMPLATE.md,
  .github/workflows/ci.yml, docs/runbook.md, playwright.config.ts,
  src/worker/index.local-test.ts, src/shared/clock.ts
-->

# Contributing to Alai Muearai · อะไหล่เมื่อไหร่

รับรายงานบั๊กและข้อเสนอฟีเจอร์ทั้งภาษาไทยและภาษาอังกฤษ — bug reports and feature
requests are welcome in Thai or English. Write in whichever language is
easier for you; code, comments and commit messages are in English, and the
app itself is bilingual Thai/English.

This is an independent community project, not affiliated with Tesla.

## The privacy rule

**Never post a VIN, a licence plate, a recovery key, a session cookie, an
order number, a photo of a repair order, or any unredacted screenshot — in
an issue, a pull request, a test fixture or a comment.**

- Blur or crop first. A screenshot of the app is useful; a screenshot that
  shows a claim page, an invoice or a Tesla account page is not, unless every
  identifying value is gone.
- Never paste your recovery key. Nobody can use it to help you, and anyone
  who reads it can take over your account.
- Never paste a real claim, part number or note from your own repair in a
  test fixture. Use the reserved example data patterns already in the tests
  (`example.com`, `example.org`, `.invalid`).
- If you post something by mistake, edit the issue or comment at once and say
  so. Git history keeps removed text, so a pull request needs a force-push,
  not just a new commit.

Issues that contain personal data may be hidden until it is removed.

## Reporting a bug

Open a [bug report](https://github.com/nuttea/alai-muearai/issues/new?template=bug_report.yml).
The form asks what happened, where, whether you were signed in, the steps to
reproduce, and what you expected. Before you file, search the existing issues
for the same problem. A report that says "it doesn't work" cannot be acted
on; one that says what you pressed and what you saw can.

Sign-in problems: the default account is anonymous, so there is no email to
look up. Say whether you were signed in as a guest or with Google, and never
include your recovery key — nobody needs it, and the project owner cannot
restore an account from it.

## Requesting a feature

Open a [feature request](https://github.com/nuttea/alai-muearai/issues/new?template=feature_request.yml).
Describe the problem you face first, then the change you would like. Requests
that lower privacy for owners — publishing statistics that could be traced
back to one person, showing part numbers publicly, anything that asks for a
VIN — will be declined; that is a design decision, not a missing feature. See
`docs/decisions.md` and `docs/adr/` for the reasoning.

## Setting up locally

You need Node **22.12 or newer** (`engines` in `package.json` — it is the
floor of the locked `vitest` and `wrangler`). No Cloudflare account is needed
for anything below.

```bash
git clone https://github.com/nuttea/alai-muearai.git
cd alai-muearai
npm ci
cp .dev.vars.example .dev.vars          # git-ignored; never commit it
npx wrangler d1 migrations apply DB --local
npm test
```

`npx wrangler d1 migrations apply DB --local` is the `npm run db:local`
script: it creates the local D1 simulator database for the top-level
configuration in `wrangler.jsonc` and applies every file in `migrations/`.
It has no `--env` on purpose — see "Two local environments" below.

`.dev.vars.example` carries Cloudflare's always-pass Turnstile TEST keys and
localhost settings, so it works as copied for the unit tests, for browsing
the app and for the read API. Replace its two `generate-with-openssl-rand-base64-32`
placeholders with real random values (`openssl rand -base64 32`) once you
touch anything that needs a session.

To see the app:

- **Split, hot reload:** `npx wrangler dev --port 8790` in one terminal,
  `npm run dev` in another. Vite serves the SPA and proxies `/api` to 8790.
- **Single origin, production-shaped:** `npm run build && npx wrangler dev`.
  Wrangler serves `dist/` and routes `/api/*` and `/health` to the Worker,
  exactly as production does.

Guest sign-in does not work in either mode with the test keys: the
deployable entry point refuses them by design. Use the browser suite's
local-test entry point (below) if you need to sign in as a guest locally.

### Two local environments

`wrangler.jsonc` has two configurations and each has its own local simulator
state:

| What you run | Migrations command |
| --- | --- |
| `npx wrangler dev` (no environment) — what the split and single-origin modes above use | `npx wrangler d1 migrations apply DB --local` (= `npm run db:local`) |
| `npx wrangler dev --env dev` — dev vars, relaxed rate limits | `npx wrangler d1 migrations apply DB --env dev --local` |

The browser suite always uses the second one, for `--env dev`, and its
webServer command applies those migrations itself before starting.

## Checks before a pull request

Run all of these from the repository root and make them pass:

```bash
npx tsc --noEmit      # strict typecheck
npx vitest run        # unit tests (npm test)
npm run build         # typecheck + production bundle
```

Two OCR tests need image files that are not always present and skip
cleanly when they are absent (`ALAI_OCR_SAMPLE`, `ALAI_OCR_TESLA_ORDER`);
a skipped test is not a failure. Then, for any change to `src/client`,
`e2e/`, `index.html` or `public/`, run the browser suite too:

```bash
npx playwright test
```

Pull requests are checked by the same commands in CI
(`.github/workflows/ci.yml`): typecheck, unit tests, build and the browser
suite. It uses no secrets and deploys nothing.

## Running the browser suite locally

`npx playwright test` runs the Playwright journeys in `e2e/` — desktop Thai,
phone and desktop English — against a local Worker on `http://127.0.0.1:8797`.
It never touches a deployed environment.

### 1. Create `.dev.vars.e2e`

The suite reads a separate, git-ignored file, `.dev.vars.e2e`, at the
repository root. Manual `wrangler dev` runs never read it. Create it with
this content — Cloudflare's official always-pass Turnstile TEST keys and
throwaway secrets, the same values CI writes (see "Write throwaway E2E vars"
in `.github/workflows/deploy-dev.yml`):

```
SESSION_SECRET=local-e2e-throwaway-session-secret-0000000000
GUEST_RECOVERY_SECRET=local-e2e-throwaway-recovery-secret-000000
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
TURNSTILE_EXPECTED_HOSTNAMES=localhost,127.0.0.1,example.com
PUBLIC_ORIGINS=
```

Never put a real secret in this file, and never commit it.

### 2. Install the browser and apply migrations

```bash
npx playwright install chromium
npx wrangler d1 migrations apply DB --env dev --local
```

The webServer command in `playwright.config.ts` already runs the migrations
step for `--env dev --local` every time (it is idempotent); run it by hand
only if you changed that command or want to see its output on its own.
Applying the top-level `npm run db:local` instead does **not** help: it
feeds a different simulator state.

### 3. Run it — at most one full run per minute

Account creation is rate-limited to five per minute per address and every
local test comes from `127.0.0.1`. One run creates four accounts (two in
`e2e/global-setup.ts`, two through the sign-up UI), so a second run started
less than a minute after the first fails in global setup with `429`. Wait a
minute and run again; do not raise the limit.

The suite needs internet access: the Turnstile widget and Google's sign-in
script load from live CDNs.

### The local-test entry point

The suite starts `wrangler dev src/worker/index.local-test.ts --env dev`, the
local-test entry point. It is the same handler as the deployable
`src/worker/index.ts` but accepts Cloudflare's always-pass TEST secret, which
the deployable entry point refuses with `503 captcha_not_configured` — on
purpose, so no configuration slip can switch the human check off on a
deployed Worker. Only the Playwright webServer command passes that entry
point; `wrangler.jsonc`'s `main` is always the deployable one, and CI asserts
that before deploying. Do not change this arrangement.

## Coding conventions

- **TypeScript, strict.** `npx tsc --noEmit` is part of `npm run build`; no
  new `any`, no unchecked casts to silence the compiler.
- **Bilingual strings.** Every user-visible string exists in Thai and
  English. Use the app's `t(th, en)` helper from `useApp()` and pass
  `lang={lang}` on elements whose language differs from the page, as the
  existing pages do. `tests/client/bilingualCopy.test.tsx` and
  `tests/client/honestCopy.test.ts` scan `src/client` and fail on strings
  that skip the helper or on copy that overpromises.
- **File header comments.** Every new file starts with a comment carrying
  `Tags:`, `Model:` and `Related:` lines, like the existing files (see
  `src/worker/logging.ts` for the shape).
- **Dates in Bangkok time.** Every calendar date — "today", a wait in days, a
  date input's maximum — comes from `src/shared/clock.ts`, never from the
  device or server clock directly. The Worker runs in UTC, which is behind
  Bangkok from midnight to 07:00.
- **Privacy gates are non-negotiable.** Public statistics keep their
  minimum-cells gate and stay disabled in production until an
  anti-differencing design exists (`docs/runbook.md`, section 8); the
  production `wrangler.jsonc` keeps traces and invocation logs off; recovery
  keys never enter URLs or logs; `tests/worker/stats*.test.ts` and
  `tests/worker/observability.test.ts` pin all of this. A pull request that
  weakens one of them will be declined.
- **Architecture.** The Worker (`src/worker/`) is the API; the SPA
  (`src/client/`) talks to it only through `/api`. Database changes are new
  forward-only files in `migrations/` — never edit an applied migration.
  The API contract is documented in `docs/api.md`; `GLOSSARY.md` defines the
  terms (claim, part, wait start, …) — use them.
- **Test fixtures** use reserved domains only (`example.com`, `example.org`,
  `.invalid`) and no real names, phones, plates or part numbers.

## Pull requests

Fill in the [pull request template](.github/PULL_REQUEST_TEMPLATE.md): what
changed, how you checked it, and the checklist. Keep one change per pull
request. By contributing you agree that your contribution is licensed under
the project's [MIT License](LICENSE), and you follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

Deploys are done by the project owner: CI deploys the dev environment on
every push to `main` and production is deployed by hand (`docs/runbook.md`).
There is nothing for a contributor to deploy.
