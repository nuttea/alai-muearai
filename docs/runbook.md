# Operator runbook

<!--
How to run, deploy, verify, roll back and operate Alai Muearai. For the
operator (the project owner). Nothing here contains a secret: secret VALUES
are only ever typed into `wrangler secret put`, which prompts for them.

Tags: docs, runbook, deploy, rollback, moderation, turnstile, launch
Model: glm-5.4 (ZCode)
Related: README.md, docs/api.md, wrangler.jsonc, .github/workflows/deploy-dev.yml,
  playwright.config.ts, src/worker/app.ts (/health), scripts/seed-dev-mock.sql
-->

> **Who this page is for.** These are operator steps for the project owner.
> Only the owner has the Cloudflare account, the D1 databases and the
> Worker secrets they need, and nothing here runs from a fork. CI deploys
> **dev** on every push (section 2); **production** is deployed either by
> hand (section 3.8) or by the "Deploy production" workflow (manual run or a
> published release). The page is public because nothing in it is a
> secret and because visitors should be able to see how the site is run.
> To report a bug, request a feature or contribute code, start with
> [CONTRIBUTING.md](../CONTRIBUTING.md) instead.

How to run, deploy, verify, roll back and operate Alai Muearai. Two
environments exist in `wrangler.jsonc`:

| Environment | Worker | Database | Deployed by |
| --- | --- | --- | --- |
| Top level = **production** | `alai-muearai` (https://alai-muearai.dd-labs.workers.dev) | `alai-muearai-db` | By hand, with the checklist below |
| `env.dev` = **dev sandbox** | `alai-muearai-api-dev` | `alai-muearai-db-dev` | CI, on every push to `main` |

Var maps are not merged between them: the dev `vars` block is the dev
Worker's complete set. Nothing in dev is ever production data.

**Status (2026-12-01):** production IS deployed at
https://alai-muearai.dd-labs.workers.dev — Worker `alai-muearai`, its own D1
`alai-muearai-db`, the three secrets set, migrations 0001–0008 applied, and
the live checks of section 3.9 passed. Section 3 stays as the checklist for a
fresh environment or a re-deploy; the rollback procedure in section 5 has not
yet been exercised on a real incident.

Contents: [1. Local run](#1-local-run) · [2. Dev deploy](#2-dev-deploy-ci) ·
[3. Production deploy checklist](#3-production-deploy-checklist) ·
[4. Migrate and seed](#4-migrate-and-seed) · [5. Rollback](#5-rollback) ·
[6. Moderation procedure](#6-moderation-procedure) ·
[7. Turnstile key rotation](#7-turnstile-key-rotation) ·
[8. Enabling public stats](#8-enabling-public-stats) ·
[9. What the production Worker records](#9-what-the-production-worker-records)

---

## 1. Local run

No Cloudflare account is needed. Node 22.12 or newer (`engines` in
`package.json`: the locked vitest and wrangler need it, and the worker
tests use `node:sqlite`).

```bash
npm ci
cp .dev.vars.example .dev.vars      # git-ignored; never commit it
npm run db:local                     # migrations -> local D1 simulator
npm test                             # offline unit tests (vitest)
```

`.dev.vars.example` already carries Cloudflare's always-pass Turnstile TEST
keys and the localhost settings, so it works as copied for reading the app
and the API. Replace its two `generate-with-openssl-rand-base64-32`
placeholders (`SESSION_SECRET`, `GUEST_RECOVERY_SECRET`) with real random
values from `openssl rand -base64 32`. `npm run db:local` has no
environment: it is `npx wrangler d1 migrations apply DB --local`, which
feeds the top-level configuration that plain `wrangler dev` uses.

Two ways to serve the app:

- **Split, hot reload:** `npx wrangler dev --port 8790` (API + local D1) in
  one terminal, `npm run dev` (the SPA, `/api` proxied) in another.
- **Single origin, production-shaped:** `npm run build && npx wrangler dev`.
  Static files come from the asset layer, only `/api/*` and `/health` reach
  the Worker — the same routing production uses.

With `--env dev` (`npx wrangler dev --env dev`) you get the dev vars and
its relaxed rate limits instead. That is a different local simulator
state, so apply its migrations with the command spelled out:
`npx wrangler d1 migrations apply DB --env dev --local` — `npm run db:local`
deliberately has no `--env dev`.

Local guest sign-in needs Turnstile keys that the DEPLOYABLE entry point
accepts. Cloudflare's always-pass TEST secret is refused by it on purpose
(503 `captcha_not_configured`); it only works under the local-test entry
point the Playwright suite starts (see "E2E tests" in the README).

Checks before pushing anything: `npx tsc --noEmit`, `npm test`, `npm run
build`. `npm run test:e2e` runs the browser suite (desktop Thai, phone,
desktop English) against a local Worker on port 8797. It needs the
git-ignored `.dev.vars.e2e` first — [CONTRIBUTING.md](../CONTRIBUTING.md)
lists the throwaway content — and allows at most **one full run per
minute**: guest creation is limited to five per minute per address.

## 2. Dev deploy (CI)

`.github/workflows/deploy-dev.yml` runs on every push to `main` of the
PUBLIC repository (`nuttea/alai-muearai`). Both environments deploy from
there and from nowhere else: the deploy workflows on the private repository
are disabled, so a push to its `main` runs only CI and the security scans.
Move a change to the public repository before expecting it online.

1. `npm ci`, `npm test`, `npm run build`.
2. A guard asserts `wrangler.jsonc`'s `main` is `src/worker/index.ts`, so
   the local-test entry point (which accepts the always-pass Turnstile test
   secret) can never be deployed.
3. `wrangler deploy --env dev` with the commit sha and repository URL as
   Datadog tags. Needs the repository secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID`.
4. A separate `e2e` job runs the Playwright suite against a LOCAL Worker;
   a red run there does not hold the dev deploy, but it means a browser
   journey broke.

`.github/workflows/ci.yml` is the credential-free companion: the same checks
plus the browser suite, on pull requests and manual runs. It deploys nothing.

Dev migrations are not applied by CI. After adding one, apply it by hand:

```bash
npx wrangler d1 migrations list alai-muearai-db-dev --env dev --remote
npx wrangler d1 migrations apply alai-muearai-db-dev --env dev --remote
```

Verify a dev deploy: open the workers.dev URL, `curl -i https://<dev-host>/health`
(expect `200 {"status":"ok"}`), then create a guest through the real UI.

## 3. Production deploy checklist

Do these in order. Each step says how to confirm it before moving on.

- [ ] **3.1 Free plan only.** In the Cloudflare dashboard confirm the
      account is on the Workers Free plan and that no paid service (Workers
      Paid, D1 paid rows beyond the free tier, paid Observability features)
      is enabled. Confirm from `npx wrangler d1 info alai-muearai-db` and
      the Workers & Pages plan page.
- [ ] **3.2 Tests green on the commit to be deployed.** `npx tsc --noEmit`,
      `npm test`, `npm run build`, and one full `npm run test:e2e` (all
      three projects) on `main`.
- [ ] **3.3 Create the production database.**
      `npx wrangler d1 create alai-muearai-db`. The command prints a
      `database_id`; paste it into the TOP-LEVEL `d1_databases` block of
      `wrangler.jsonc` (not into `env.dev`, which has its own). Commit that
      one-line change. Confirm: `npx wrangler d1 info alai-muearai-db`.
- [ ] **3.4 Public vars in the top-level `vars` of `wrangler.jsonc`:**
      `GOOGLE_CLIENT_ID` (set; the same web client as dev, whose Authorized
      JavaScript Origins must include the production hostname),
      `ADMIN_EMAILS` (lowercase, comma-separated; empty disables
      moderation), `TURNSTILE_SITE_KEY`, `TURNSTILE_EXPECTED_HOSTNAMES`
      (the real production hostname(s), lowercase, comma-separated — empty
      fail-closes guest sign-in with 503). `PUBLIC_ORIGINS` stays empty
      unless the SPA is served from another origin. `STATS_ENABLED` is NOT
      set (see section 8).
- [ ] **3.5 Secrets** — names only; values are typed at the prompt.
      `GUEST_RECOVERY_SECRET` must be set ONCE, before the first guest
      account exists: setting or changing it later destroys every existing
      recovery key (see section 7's warning and `docs/api.md`).

      ```bash
      npx wrangler secret put SESSION_SECRET
      npx wrangler secret put GUEST_RECOVERY_SECRET
      npx wrangler secret put TURNSTILE_SECRET_KEY
      ```

      Generate `SESSION_SECRET` and `GUEST_RECOVERY_SECRET` each with its
      own `openssl rand -base64 32`; the two HMAC secrets must be
      independent (there is deliberately no fallback from one to the other).
      `TURNSTILE_SECRET_KEY` is NOT generated: it is the secret of the real
      Turnstile widget for the production hostname (Turnstile dashboard, or
      the account's challenges/widgets API). Confirm: `npx wrangler secret list` shows the three
      names. Never paste a value into `wrangler.jsonc`, a file, a ticket or
      a chat.
- [x] **3.6 Zone-level rate limit — NOT AVAILABLE on workers.dev** (decided
      2026-12-01). Production is served on
      `https://alai-muearai.dd-labs.workers.dev`, and a zone's WAF rules do
      not apply to `workers.dev` addresses. Guest sign-in is protected by the
      in-Worker layers only: Turnstile, the per-address Workers rate limits
      (5 / 10 / 5 per minute) and the Durable Object global caps (documented
      in `docs/api.md` "Abuse protection"). To add the independent WAF layer
      later, attach a Workers Custom Domain on a zone you own (e.g.
      `alai.46010352.xyz`), add the hostname to `TURNSTILE_EXPECTED_HOSTNAMES`
      and to the Turnstile widget, and set `workers_dev: false`.
- [ ] **3.7 Apply migrations** (section 4) to the EMPTY production database,
      then confirm `npx wrangler d1 migrations list alai-muearai-db --remote`
      reports nothing pending.
- [ ] **3.8 Deploy** (by hand, or with the "Deploy production" workflow —
      manual run from `main`, or automatically when a release is published.
      The workflow runs every check first and will not deploy from any other
      branch. Its **`production` environment** on GitHub carries the approval
      rule: Settings → Environments → production → Required reviewers must
      name the owner, so every production deploy waits for an approval click.
      This rule lives on the PUBLIC repository, where `main` is also the
      only branch allowed to deploy — which is why production deploys from
      there (section 2). GitHub refuses required reviewers on a private
      repository's Free plan, so a run started from the private repository
      would wait for nobody; its deploy workflows are therefore disabled):

      ```bash
      npm run build
      npx wrangler deploy --var DD_GIT_COMMIT_SHA:$(git rev-parse HEAD) --var DD_GIT_REPOSITORY_URL:https://github.com/nuttea/alai-muearai
      ```

      No `--env`: the top level IS production. Confirm the printed Worker
      name is `alai-muearai` and that the output lists the `GUEST_LIMIT_DO`
      binding and the D1 binding.
- [ ] **3.9 Verify:**
      1. `curl -i https://<production-host>/health` → `200
         {"status":"ok"}`, `Cache-Control: no-store`, no `Set-Cookie`.
         A `200` with HTML means `/health` is not reaching the Worker
         (`run_worker_first` in `wrangler.jsonc`); `503
         {"status":"degraded"}` means the D1 binding is missing or failing.
      2. A **guest sign-in through the real UI** in a private window:
         Turnstile solves, a recovery key is shown once, Done lands on My
         claims, sign out, sign back in with the key. Then delete the
         account from the Account page (it is a real production account).
      3. `curl -s https://<production-host>/api/stats` → the disabled
         state (`status` not `ok`), no numbers.
      4. `curl -i -X POST https://<production-host>/api/auth/guest` without
         Origin/CSRF/Turnstile → `403`, never a session.
      5. The daily cron appears under the Worker's Triggers (`17 3 * * *`).
      6. `npx wrangler deployments list` shows the new deployment.

## 4. Migrate and seed

**Migrations are forward-only.** Every file in `migrations/` is applied in
filename order and recorded in D1's own `d1_migrations` table; there is no
down migration and no undo. Apply to production only after checking:

- `npx wrangler d1 migrations list alai-muearai-db --remote` — what is
  pending.
- The new file for destructive statements (`DROP TABLE/COLUMN`, table
  rebuilds through `CREATE new; INSERT; DROP old; ALTER RENAME`, `DELETE`,
  `UPDATE` on key columns). Two existing migrations are of that kind:
  `0003_guest_auth.sql` rebuilds `users`, `0007_google_identity_subject.sql`
  rebuilds `google_identities`. Read how each preserved data (see
  `docs/api.md` "Deployment layout") and require the same for a new one.
- That the Worker version ALREADY deployed can run against the new schema
  (or that the migration and the deploy ship together and in which order) —
  a migration that renames or drops something the old Worker still reads
  breaks production between the two steps.
- A backup taken first (section 5).
- It has been applied to a local simulator and to dev (`--env dev --remote`)
  and the test suite is green against it.

Apply (interactive; it shows the pending files and asks to confirm):

```bash
npx wrangler d1 migrations apply alai-muearai-db --remote
```

Without `--remote` this targets the local simulator and touches nothing
remote.

**Seed — dev only.** There is no production seed: production starts empty
and fills with real reports. The mock data is for `alai-muearai-db-dev`:

```bash
npx wrangler d1 migrations apply alai-muearai-db-dev --env dev --remote
npx wrangler d1 execute alai-muearai-db-dev --env dev --remote --file scripts/seed-dev-mock.sql
npx wrangler d1 execute alai-muearai-db-dev --env dev --remote --file scripts/seed-dev-mock-waiting.sql
npx wrangler d1 execute alai-muearai-db-dev --env dev --remote --file scripts/seed-dev-mock-extra.sql
```

Order matters (the extensions need the base seed's users), all three are
mock data with `@mocks.invalid` emails, and none must ever be pointed at
`alai-muearai-db`. Local simulator: the same commands with `--env dev
--local`. `node scripts/verify-seed-dev-mock.mjs` checks the base seed
offline. Curating the seed (which parts, how many claims per model) is
editing those three SQL files; keep every count above the 5-claims privacy
gate so the dev stats pages show their real shape.

## 5. Rollback

Production is deployed by hand (section 3.8), so the last good state is a
**Worker version**, not a CI run.

### 5.1 What a Worker version does and does not include

A version is the deployed **code together with its bindings**, including
plain-text vars (`wrangler.jsonc` `vars`). It does **not** include:

- the contents of the D1 database (claims, accounts, logs);
- routes / the workers.dev address, and cron triggers;
- secrets as values — a secret change creates a new version, but rolling
  back to an older version does **not** restore an older secret value.

### 5.2 Roll the Worker back to the last good version

```bash
npx wrangler deployments status --name alai-muearai     # what is live now
npx wrangler deployments list --name alai-muearai       # every deployment, newest first
# Find the version id of the last deployment that worked, then:
npx wrangler rollback <version-id> --name alai-muearai --message "why"
```

Confirm afterwards: `curl -s https://alai-muearai.dd-labs.workers.dev/health`
answers `{"status":"ok"}` and the site loads.

### 5.3 If you must rebuild instead

Rolling back restores the OLD code and the OLD bindings together. Only
rebuild from source when you also need a new fix. Then check out **the whole
known-good source revision**, never "current code with an old
`wrangler.jsonc`" — that can redeploy the broken code under the old
configuration and undo the rollback:

```bash
git checkout <known-good-commit>
npm ci && npx tsc --noEmit && npx vitest run && npx vite build
npx wrangler deploy
```

### 5.4 Database

Migrations are forward-only; `wrangler d1 migrations apply` cannot be undone.

- Before any migration: export the production database
  (`npx wrangler d1 export alai-muearai-db --remote --output backup.sql`)
  and keep the file somewhere private.
- D1 Time Travel can restore the database to a point in the last 30 days:
  find the bookmark with `npx wrangler d1 time-travel info alai-muearai-db
  --remote`, then `npx wrangler d1 time-travel restore <bookmark>`. This
  **replaces everything**, including claims owners added since; use it only
  for a real data emergency, and tell owners if their recent reports vanish.
- A rolled-back Worker running against a newer schema is the normal risk:
  prefer additive migrations (new nullable columns, new tables) so the
  previous version keeps working.

### 5.5 Secrets

A secret cannot be read back. If a secret must be replaced, set a new value
with `wrangler secret put NAME` (this creates a new version) and record that
the previous value is gone. Changing `GUEST_RECOVERY_SECRET` invalidates every
existing recovery key — never rotate it as part of a routine rollback.

## 6. Moderation procedure

Moderation is for hiding inappropriate or identifying content from PUBLIC
aggregates and for reviewing what is there. It is Google-only: the session's
email must be in `ADMIN_EMAILS` (comma-separated, lowercase, in
`wrangler.jsonc`). Guests can never be admins, whatever the email.

What an admin sees and can do:

- `#/moderation` lists every claim with filters (all / ongoing /
  completed / hidden) and a search box. Each row has **ตรวจเนื้อหา / Review
  content**, which opens the full claim from the admin API: model, province,
  shop (verified name or the typed "other" text), reason and its typed text,
  incident / claim start / finish dates, every part (category, description,
  part number, ordered / arrived / expected dates), the loaner / car-usable
  answers and the private notes — the same fields and labels the owner sees.
  This is the only place anyone but the owner sees those fields — treat it
  as confidential. Admins cannot open the owner's view (the owner endpoint
  refuses another account), so this disclosure is how you read a claim.
- **Hide** (`POST /api/admin/claims/:id/hide`) removes the claim from any
  public aggregate. The owner still sees it, unchanged, and can still edit
  or delete it. **Restore** (`/restore`) reverses it. Both need a short
  reason (1–200 characters) and append it to the claim's moderation log,
  which the row's **ประวัติ / History** toggle shows (action, Bangkok date
  and time, moderator, reason). Both are reversible; neither notifies the
  owner.
- An admin cannot edit or delete another person's claim. Permanent deletion
  belongs to the owner (`DELETE /api/claims/:id`, or the whole account via
  `DELETE /api/auth/account`). If content must go entirely, ask the owner,
  or hide it and let the owner delete it.

Procedure for a report:

1. Open `#/moderation`, search for the claim (model, province, shop,
   reason or the owner's id), then press **ตรวจเนื้อหา / Review content**
   on its row to read the notes, the typed shop text and every part. Do not
   try the owner's view — it refuses any account but the owner's.
2. Decide: is it identifying (name, phone, plate, VIN, address), abusive,
   or unrelated to a Tesla repair wait? If only the free text is the
   problem, hide it — public stats never include free text, so hiding is
   enough until the owner edits.
3. Hide. Type the reason in the inline form (required); it is written to
   the claim's append-only moderation log with your email and the Bangkok
   time. The row's **ประวัติ / History** shows it.
   Keep a claim id in your own records only if you need to find it again —
   the log already holds the reason.
4. If the owner asks, explain what was hidden and why, and that they can
   edit the free text; restore once it is fixed.
5. Never copy notes, part numbers or owner ids into chats or screenshots.

Stats are disabled in production today (section 8), so hiding currently
changes nothing public — the habit should still be kept, because it is the
control that will matter the day stats are enabled.

Admin change: edit `ADMIN_EMAILS` in `wrangler.jsonc` and deploy (production
top level; `env.dev` for the sandbox). Removing an email takes effect on the
admin's next request. Admin changes (who was made an admin) are not logged
— only hide and restore are; adding an admin is adding someone who can read
every claim.

First-run moderation QA (before the first real report; on the sandbox or
with your own test claim — the operator journey is not covered by the
browser tests because they cannot sign in as a Google admin):

1. Sign in with an account in `ADMIN_EMAILS` and open `#/moderation`; the
   claim list loads and the header shows the Moderation link.
2. Press **ตรวจเนื้อหา / Review content** on your test claim: the model,
   shop, reason, dates, every part and the notes you typed are all there.
   Repeat at a 390px phone width (browser devtools): nothing is clipped and
   the buttons are comfortable to tap.
3. Press **ซ่อนจากสาธารณะ / Hide from stats**: the confirm button stays
   disabled until a reason is typed. Type one and confirm; the row shows
   the Hidden pill.
4. Press **ประวัติ / History**: one entry — Hid, the reason, your email,
   today's Bangkok date and time (not yesterday's around midnight).
5. Press **กู้คืน / Restore**, type a reason, confirm: the pill clears and
   the history shows a second entry (Restored).
6. Switch TH/EN and repeat steps 2–5: every label follows the language.

## 7. Turnstile key rotation

Turnstile has two values: the **site key** (public, a `vars` entry,
rendered into the page) and the **secret key** (a Worker secret, used for
`siteverify`). Plus `TURNSTILE_EXPECTED_HOSTNAMES`, the hostnames tokens
are accepted for.

Routine rotation (no downtime if done in this order):

1. In the Cloudflare dashboard (Turnstile → the widget) create the new
   site/secret key pair for the production hostname(s).
2. `npx wrangler secret put TURNSTILE_SECRET_KEY` — paste the NEW secret
   key. Old tokens stop verifying the moment this lands; the page still
   shows the OLD site key until step 3, so guest create/recover answers
   403 `captcha_failed` for that window. Keep it short.
3. Set `TURNSTILE_SITE_KEY` to the new site key in `wrangler.jsonc` and
   deploy. Guest sign-in works again.
4. Verify a guest sign-in in a private window and `/health`.
5. Delete the old widget in the dashboard once you are satisfied.

To avoid the window entirely: many Turnstile widgets allow adding a second
hostname to one widget instead — when only the hostname changes (new
domain), add the hostname to the existing widget and to
`TURNSTILE_EXPECTED_HOSTNAMES`, deploy, and only then remove the old one.

- Emergency (secret key leaked): do step 2 immediately, accept the short
  outage of guest create/recover, then steps 1, 3, 4. Signed-in sessions
  are unaffected — Turnstile guards only create and recover.
- `TURNSTILE_EXPECTED_HOSTNAMES` empty, or missing the real hostname,
  fail-closes guest auth (503 / 403). Always include every hostname the SPA
  is served from, lowercase, comma-separated.
- The official always-pass TEST keys work only under the local-test entry
  point; the deployable Worker refuses them. Never put a test key in a
  deployed environment.
- Dev uses its own widget; rotate it the same way with `--env dev`.

## 8. Enabling public stats

`GET /api/stats` serves the honest "not published yet" state until the var
`STATS_ENABLED` is `"true"` for that environment. It is set ONLY on
`env.dev` (mock data), and it must NOT be set on the production Worker until
an anti-differencing design exists and has been verified.

Why: the current aggregate (exact medians, counts rounded to 5) can be
differenced over time. Someone who watches the numbers before and after one
owner posts, updates or deletes a claim can work back to that person's
wait, even though no row is ever shown. The 5-claims-per-cell gate slows
this down but does not stop it (`src/worker/stats/aggregate.ts` carries the
full rationale). Complementary suppression — withholding a cell whenever
publishing it would narrow a neighbouring cell below the gate — is the
minimum design to design, implement and test first.

When that is done and reviewed:

1. The privacy tests in `tests/worker/stats*.test.ts` pass, including
   fixtures for complementary suppression, and the in-app privacy page
   (`src/client/pages/PrivacyPage.tsx`) still describes exactly what is
   published.
2. Confirm dev (`--env dev`, mock seed) shows the intended shape.
3. Add `"STATS_ENABLED": "true"` to the top-level `vars` of
   `wrangler.jsonc`, deploy, and watch `/api/stats` for a few days.
4. To switch it off again: remove the var and deploy. Hidden claims
   (section 6) are excluded from every aggregate either way.

Until then the production config deliberately has no `STATS_ENABLED`.

## 9. What the production Worker records

The decisions the production-shaped config in `wrangler.jsonc` makes, so
nobody flips them by accident:

- **Anonymous guests by default.** No name, email or phone; a recovery key
  generated on the device, shown once, stored only as a hash. Google
  sign-in is optional and its script is not loaded until opened.
- **Native traces OFF** (`observability.traces.enabled: false`): Cloudflare
  records the full request URL (claim ids), the user-agent and the city on
  the root span, and that cannot be redacted. Do not turn traces on for a
  public environment unless the claim id leaves the URL.
- **Invocation logs OFF** (`observability.logs.invocation_logs: false`):
  they store the client IP, GPS coordinates, postal code, ISP and every
  request header per request.
- **What remains:** this app's own structured logs — route templates,
  method, status, duration, a random correlation id; never a query string,
  body, account or claim id, email, key or IP — plus error contexts.
  `DD_API_KEY` (optional secret) forwards them to Datadog. `/health` writes
  no log line at all.
- `env.dev` keeps traces and invocation logs on: it only ever serves the
  owner's own test data. Never copy that block to the top level.
