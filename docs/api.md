# Alai Muearai API — worker contract (v5)

Backend: Cloudflare Worker + D1, source in `src/worker/`, migrations in `migrations/`.
Shared TS types the frontend can import: `src/shared/api.ts`.

Base: same origin as the SPA (Worker serves API under `/api`; cookies are
SameSite=Lax). Errors are ALWAYS:

```json
{ "error": { "code": "...", "message": "..." } }
```

Statuses: 400 validation, 401 unauthenticated / bad token, 403 CSRF, origin
or non-admin, 404 not found (also used to hide other users' rows), 405, 409
rotation race / expected-owner mismatch (`account_mismatch`, see below), 413,
429 rate-limited, 503 fail-closed abuse controls and
missing required secrets (`session_secret_missing` /
`recovery_secret_missing` — the client-facing message is generic; only the
console names the exact env var, never a value).

## CSRF (all POST/PATCH/DELETE)

Three layers, enforced before any handler work:

1. **Origin** — every mutating request must carry an `Origin` (fallback
   `Referer`) equal to the site's own origin or a `PUBLIC_ORIGINS` entry.
   Missing or foreign origin: 403 `origin_failed`.
2. **Signed, session-bound double submit** — send the `__Host-csrf` cookie
   value in header `X-CSRF-Token`. The token is `nonce.signature` where the
   signature is an HMAC (keyed by an HKDF subkey of `SESSION_SECRET`) over
   the nonce AND the presented session's id (or `anon` when signed out), so
   a token observed for one session is worthless for another and cannot be
   forged. Any GET (`meta`, `auth/me`, `stats`) issues/refreshes the cookie
   and returns the same token in the body as `csrfToken`. Failure:
   403 `csrf_failed`.
3. **`__Host-` cookie prefix** — browsers refuse to accept `__Host-csrf`
   from Set-Cookie unless it is host-only, `Secure`, `Path=/`, without a
   `Domain` attribute, so sibling subdomains cannot inject or fixate it. The
   legacy unsigned `csrf` cookie is no longer read; minting clears it.

Login/session transitions rotate the token: every login (google, guest
create/recover), key rotation, and logout mints a token bound to the new
session state and sets the fresh cookie (`csrfToken` in the body matches).
If `SESSION_SECRET` is unset, CSRF minting/verification — like session
minting — fails CLOSED with 503 `session_secret_missing`; there is no
unsigned fallback.

## Expected owner — `X-Account-Id` (the "two tabs, two accounts" guard)

The session cookie alone says WHO the browser is signed in as, not which
account a page is showing. With account A on screen, a sign-in as account B
in another tab replaces the cookie; a save from the first page would then
write A's entries under B, and a confirmed account deletion would erase B
while the screen still describes A. The expected-owner precondition closes
that: the request states the account the page believes it acts for, and the
worker refuses to act under anybody else.

**Applies to** the session routes that act for the account a page is
showing — every mutation, and the two private reads (a page that lists
account A must not render account B's claims after a sign-in in another
tab):

| Route |
| --- |
| `POST /api/claims` |
| `GET /api/claims`, `GET /api/claims/:id` |
| `PATCH /api/claims/:id`, `DELETE /api/claims/:id` |
| `PATCH /api/claims/:id/parts/:key` |
| `POST /api/auth/guest/rotate` |
| `POST /api/auth/logout` |
| `DELETE /api/auth/account` |
| `POST /api/admin/claims/:id/hide`, `POST /api/admin/claims/:id/restore` |

**Header contract** — `X-Account-Id: <internal user id>` (the `id` of the
session user, as `GET /api/auth/me` returns it):

| Header | Answer |
| --- | --- |
| equal to the session's user id | the request goes on as usual |
| present but different | `409 {"error":{"code":"account_mismatch","message":…}}`, **nothing written, nothing read** |
| absent | accepted — an older client, or a request not tied to a page (scripts, direct API use) |

Rules:

- It is a PRECONDITION, checked after the CSRF proof and before anything is
  read or written (so a bad token is still `403 csrf_failed`, never a 409). It supplements
  authorization and never replaces it: every query stays owner-scoped, and a
  stranger's row is still `404 not_found` whatever the header says.
- Not a sign-out. The session is untouched by the refusal — the other tab,
  signed in as B, keeps working. That includes a refused `logout`: sent with
  the id of an account that is not the session's, it answers `409` and the
  session stays valid, so one tab cannot end another account's session.
- The answer and the request log carry no account id.
- Never sent by the login routes' callers or expected by them:
  `/api/auth/google`, `/api/auth/guest`, `/api/auth/guest/recover` change the
  account on purpose and ignore the header, as do the public reads
  (`/api/meta`, `/api/stats`), `/api/auth/me` and `/health`. A client may
  send it there; nothing happens.
- A header-less `logout` still signs out whatever session the browser holds.
  The SPA relies on that on purpose: when the wrong account signed in during
  an in-place re-authentication, it signs that session back out without a
  header. The user's own "Sign out" button sends the id of the account the
  page shows.

**The SPA** sends the header on those calls with the id of the session it is
showing (read live at request time), and none when signed out. An in-place
re-authentication replay names the ORIGINAL owner, so a cookie that belongs
to somebody else is refused here instead of carrying the action. On
`409 account_mismatch` the page keeps the typed entries, performs nothing,
signs nobody out, and asks to be reloaded
(`src/client/useReauth.ts`, `src/client/components/ReauthPanel.tsx`).
The id travels only in this same-origin header — never a URL, a body, a log
line or telemetry.

## Health

`GET /health` — liveness plus a D1 probe. OUTSIDE `/api` on purpose: no
session is read, no CSRF cookie is issued, no Origin check applies, and it
never reads the configuration, so it answers while Turnstile or anything
else is misconfigured.

| Condition | Answer |
| --- | --- |
| `SELECT 1` returns on the `DB` binding | `200 {"status":"ok"}` |
| binding missing, throws, or silent for 5 s | `503 {"status":"degraded"}` — nothing about the cause |

Never logged (no Datadog line, no console output); `Cache-Control: no-store`
with the usual security headers; no `Set-Cookie`. Only the exact `GET
/health` is special — other methods and look-alike paths get the normal 404.
`wrangler.jsonc` lists `/health` in `assets.run_worker_first`; without that
the SPA fallback would answer the probe with `index.html` and a 200.
Operator use: `docs/runbook.md`.

## Meta

`GET /api/meta` →

```json
{
  "models":     [{ "id": "model3", "th": "รุ่น 3", "en": "Model 3" }, ...],
  "categories": [ ... ],
  "parts":      [ ... ],
  "provinces":  [ ... 77 items ... ],
  "googleClientId": "1234-xxx.apps.googleusercontent.com" | null,
  "turnstileSiteKey": "0xAAAA..." | null,
  "sessionTtlDays": 30,                       // sign-in lifetime; shown in the key-saving copy
  "shops": [                                 // curated list (seed): Tesla-listed AND operator-declared
    { "id": "tesla-center-ramkhamhaeng",
      "nameTh": "Tesla Center Ramkhamhaeng, Bangkok",   // English only: nameTh === nameEn
      "nameEn": "Tesla Center Ramkhamhaeng, Bangkok",
      "kind": "service+body",                        // "service" | "body" | "service+body"
      "verification": "tesla",                       // "tesla" | "tesla-extract" | "operator-declared"
      "province": "bangkok",                         // canonical id, or null when unconfirmed
      "sourceUrl": "https://www.tesla.com/en_IE/findus/list/bodyshops/Thailand",
      "checkedOn": "2026-12-01" },
    { "id": "ace-auto-service-srinakarin",
      "nameTh": "ACE Auto Service Srinakarin",
      "nameEn": "ACE Auto Service Srinakarin",
      "kind": "body",
      "verification": "operator-declared",
      "province": null,                              // province not confirmed: none is shown
      "sourceUrl": "https://www.prakanthai.com/en/articles/tesla-approved-body-shop-tab-44",
      "checkedOn": "2026-12-01" },
    ...
  ],
  "shopsSourceChecked": true,
  "other": { "reasonId": "other", "partId": "other", "modelId": "other", "shopOther": true },
  "csrfToken": "..."
}
```

`googleClientId` is null unless a well-formed client id is configured — if
null, sign-in must be disabled in the UI. `turnstileSiteKey` is null unless
Turnstile is fully configured — guest auth MUST be hidden/disabled in the UI
then (the worker fail-closes regardless). `shops` is a CURATED SEED (issue #6):
Tesla's service locations (read off Tesla's own Find Us list for Thailand,
https://www.tesla.com/findus/list/services/Thailand, checked 2026-11-30) plus
Tesla Approved Body Shops that are OPERATOR-DECLARED and corroborated by two
independent sources but not confirmed on Tesla's own list, which blocks
automated reads. Each entry carries its `kind` (service / body / service+body)
and `verification` level; sources and dates are in the header of
`src/worker/shops.ts`. Names are ENGLISH ONLY (`nameTh` equals `nameEn`):
Tesla publishes no Thai names, so none are invented. `province` is a canonical
province id, or **null** for an entry whose province is only a guess (ACE
Srinakarin, Masterpiece Ratchaphruek) — it is then shown without one. Each
entry carries its `kind`, its `verification` level, the `sourceUrl` it was
read on and the `checkedOn` date, so the UI labels it per entry: "Listed by
Tesla" versus "Tesla Approved Body Shop — stated by the operator, not
confirmed on Tesla's list" (`src/client/shopLabels.ts`). Never describe the
whole list as coming from Tesla. No contact detail or address is published.
`shopsSourceChecked` is true only while every entry is covered by a cited
source — the frontend shows the picker only then. There is NO endpoint to create, edit or delete a
shop or a category (`/api/admin/shops…` is 404): curating means editing the
seed file. A claim may instead use "other / not sure" (`shopOther`): that text
is private, never appears in any public payload, and never creates a shop.
The claim form's picker lists exactly these shops plus "other".

## Auth — typed identities

Sessions carry a typed identity: `google` or `guest`. The two account kinds
are SEPARATE — there is NO linking, migration, or merge. `UserDTO`:

```json
{ "id": "…", "identity": "google" | "guest", "email": "…" | null,
  "name": "…" | null, "isAdmin": false }
```

Guests have `email: null` ALWAYS — there are no placeholder emails anywhere.

- `POST /api/auth/google` `{ "credential": "<Google ID token>" }` →
  `200 { "user", "csrfToken" }` + `session` cookie (HttpOnly, Secure,
  SameSite=Lax, 7d). Rotating `SESSION_SECRET` invalidates all sessions;
  logout revokes the single session via a D1 jti denylist.
  **Identity contract (migration `0007`).** The account is resolved through
  `google_identities.google_sub` (the token's `sub` claim; UNIQUE, NOT NULL),
  never through `users.id`. `user.id` is an opaque internal id: for an
  unknown subject a fresh random id (`google-` + 24 hex chars, never the
  subject) is created together with its mapping in one D1 transaction, and
  the session is minted for the id that operation returned. A repeat sign-in
  returns the same `user.id` and the same claims. After
  `DELETE /api/auth/account` the internal id is gone for good: signing in
  with the same Google account creates a NEW, empty account under a NEW id,
  so every cookie issued before the deletion is rejected on every device.
  Clients must treat `user.id` as opaque (accounts created before migration
  `0007` keep their old id, which equals their Google subject).
- `GET /api/auth/me` → `{ "user": UserDTO|null, "csrfToken" }`.
- `POST /api/auth/logout` → `204`, clears cookies; the session is revoked
  server-side (a denylist row kept at most 31 days, see "Retention & Cron
  Trigger"). With an `X-Account-Id` that is not the session's → `409
  account_mismatch` and the session stays valid; with no header it signs out
  as before (see "Expected owner" above).

Admin (`ADMIN_EMAILS`) is Google-only: a guest session can never administer
even if its id were somehow allowlisted (typed check, not just email absence).

## Auth — guest recovery keys

A guest account's ONLY credential is a recovery key: 160 bits of CSPRNG
output, Crockford base32, displayed ONCE as
`XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX`. Only an HMAC-SHA256 hash (keyed via
HKDF from the dedicated `GUEST_RECOVERY_SECRET` — deliberately NOT
`SESSION_SECRET`, and with no fallback to it) is stored; the plaintext key is
never logged and never retrievable. THE FRONTEND MUST show it once with a
confirmation step. OPERATOR WARNING: setting or changing
`GUEST_RECOVERY_SECRET` destroys every existing recovery key (accounts become
unrecoverable) — configure it ONCE before the first guest account exists.
Keys hashed under `SESSION_SECRET` (the pre-launch dev scheme) exist only in
local/dev databases; there is no verification or migration path from those
hashes.

Both unauthenticated guest endpoints require a Turnstile token (body field
`turnstileToken`) from a widget rendered with `data-action` matching the
endpoint (`"create"` / `"recover"` — the server REJECTS cross-endpoint token
reuse, and a success response missing the `action` or `hostname` field is
rejected too), and are rate-limited per IP. All guest endpoints FAIL CLOSED:
missing Turnstile site/secret keys, an EMPTY `TURNSTILE_EXPECTED_HOSTNAMES`
allowlist (it is REQUIRED, not launch-optional), a hostname outside the
allowlist, a missing rate-limit binding, or a failing verification service ⇒
`503 captcha_not_configured` / `503 captcha_unavailable` /
`503 rate_limit_unavailable` — never an unprotected fallback.
There is no exception on a deployed Worker. Cloudflare's documented always-pass
TEST secret (`1x000…AA`) is itself a misconfiguration there: with it configured,
`POST /api/auth/guest` and `POST /api/auth/guest/recover` answer
`503 captcha_not_configured` before any token is looked at (and `GET /api/meta`
returns `turnstileSiteKey: null`), whatever the environment variables,
hostname, request headers or request properties say. The one place the test
secret is accepted is the separate local-test entry point
(`src/worker/index.local-test.ts`, started only by the Playwright suite's
`wrangler dev` command); there it skips the action/hostname binding because its
canned siteverify response never echoes them, but the verification service must
still answer success. The deployable entry point (`src/worker/index.ts`, the
`main` of `wrangler.jsonc` for the top level and `env.dev` alike) never selects
that mode — keep real secrets in `wrangler secret`. The refusal is produced by
the request error boundary like every other error: a JSON body with the
security headers, and no secret value in any log.

- `POST /api/auth/guest` `{ "turnstileToken": "…" }` →
  `200 { "user", "csrfToken", "recoveryKey" }` + session cookie.
  Errors: 403 `csrf_failed`, 400 `missing_captcha`, 400 `invalid_captcha`,
  403 `captcha_failed`, 429 `rate_limited`, 503 `*`.
- `POST /api/auth/guest/recover` `{ "recoveryKey": "…", "turnstileToken": "…" }` →
  `200 { "user", "csrfToken" }` + session cookie. Input is normalized
  case-insensitively; dashes/spaces ignored; I/L→1, O→0.
  Errors: 400 `invalid_recovery_key` (malformed), 401 `invalid_recovery_key`
  (no match), plus the shared set above.
- `POST /api/auth/guest/rotate` `{ "currentKey": "…" }` — guest session + CSRF.
  Atomically (single D1 transaction, compare-and-swap on key hash AND account
  version): replaces the key hash, bumps `users.account_version`, so EVERY
  previous session of the account is invalidated; the response carries a
  fresh session cookie for the caller. Requiring `currentKey` re-proves
  possession — a stolen session alone cannot lock out the owner.
  `200 { "user", "csrfToken", "recoveryKey" }`.
  Errors: 401 `unauthorized`, 403 `forbidden` (Google sessions have no key),
  400/401 `invalid_recovery_key`, 409 `key_already_rotated` (a concurrent
  rotation won; nothing was changed by this request), 429, 503.

- `DELETE /api/auth/account` — session + CSRF (any identity type). Permanently
  deletes the account's claims, its Google identity or guest credential row and
  the user row, and clears the cookie → `204`. There is no
  undo and no recovery-key path afterwards. The internal id is never reused:
  a Google account that signs in again afterwards starts a new, empty account
  under a new id. Errors: 401 `unauthorized`, 403 `csrf_failed`.
- Every authenticated request re-checks that the account still exists (and, for
  guests, that its account version matches the session), so a session issued
  before a deletion or a key rotation is `401`, never a half-working view.
  This is what makes deletion end EVERY session of the account on every
  device, guests and Google accounts alike. Deletion therefore writes no
  revocation row (see [Retention](#retention--cron-trigger)): the missing
  user row is the whole mechanism.

## Retention & Cron Trigger

The Worker has one scheduled task (`WorkerApp.scheduled` in
`src/worker/app.ts`), declared in `wrangler.jsonc` for the top level AND for
`env.dev` — Cron Triggers are not inherited by named environments, so a new
environment must re-declare `triggers.crons`.

| Schedule | Handler | What it does |
| --- | --- | --- |
| `17 3 * * *` (daily, 03:17 UTC) | `scheduled(controller, env, ctx)` | One `DELETE FROM revoked_sessions WHERE revoked_at < now − 31 days`. Nothing else. |

- **What is removed:** sign-out revocations older than
  `REVOKED_SESSION_RETENTION_MS` (31 days — one day more than the longest
  possible session lifetime, so a removed id can no longer match any valid
  token). The rows are opaque token ids with no owner column.
- **Why a cron:** pruning used to run only inside `revokeSession()`, i.e.
  only when somebody else logged out. Without traffic, expired rows stayed
  forever — there was no maximum. The cron makes the 31-day figure a real
  maximum that the privacy page may state.
- **Safety:** a single idempotent `DELETE`, so overlapping runs are
  harmless. A row inside its window is never touched, so a signed-out
  session stays rejected for as long as its cookie could be valid. A missed
  or delayed run only means rows live a little longer than the maximum; it
  never revives a session. A failing run rejects so Cloudflare reports it;
  the next run catches up on its own.
- **Not touched:** claims, accounts, rate-limit counters (the Durable Object
  prunes its own rows, see "Abuse protection"), logs.
- **Retention boundaries as stated on the privacy page** (`#/privacy`,
  "How long we keep it"):

| Data | Boundary |
| --- | --- |
| Claims and account data | Until the owner deletes them; no automatic deletion |
| Unfinished claim (form state) | This browser tab only; never sent before save; gone when the tab closes |
| Sign-out revocations | At most 31 days, removed by the daily cron |
| Abuse counters | 1-minute windows; the limiter deletes rows older than one hour |
| Operational logs | Route templates and status only (no account/claim ids, no IPs); forwarded to Datadog and kept under Datadog's retention settings |

  Data already sent to a third party (Cloudflare Turnstile, Google,
  Datadog) is not deleted by an account deletion; it follows that
  service's retention settings. The in-app page says exactly that.

- **Local development:** `wrangler dev` does not fire Cron Triggers on its
  own; the handler is covered by `tests/worker/revocationRetention.test.ts`
  (a `scheduled()` call with a fake controller).

## Abuse protection — honest scope (LAUNCH NOTES)

The Workers Rate Limiting bindings (`ratelimits` in wrangler.jsonc) are
**approximate and per Cloudflare location (per colo)**; periods are 10 or 60
seconds only. They are NOT a globally strict counter and do not cap a
multi-location attacker by themselves. REQUIRED BEFORE PRODUCTION LAUNCH:

1. `TURNSTILE_SECRET_KEY` + `TURNSTILE_SITE_KEY` configured and
   `TURNSTILE_EXPECTED_HOSTNAMES` set to the production hostname(s) — all
   three are enforced FAIL-CLOSED in code now (an empty allowlist hard-disables
   guest auth with 503 `captcha_not_configured`; non-matching hostnames and
   missing `action`/`hostname` fields are rejected 403), so this item is about
   configuring the REAL values, not about enabling the checks. Also set
   `GUEST_RECOVERY_SECRET` (independent recovery-key hash secret) before the
   first guest account is created.
2. A zone-level control in front of the Worker (Cloudflare WAF rate-limiting
   rule on `/api/auth/guest*`) as the independent global layer, and the
   Durable Object strict limiter as the in-Worker global cap. The DO is a
   coordinated contract with the limiter workstream (via the project
   orchestrator): binding `GUEST_LIMIT_DO` → class `GuestRateLimitDO`,
   SQLite storage (free-plan compatible, `new_sqlite_classes`), migration
   tag `v1`. The wrangler config for BOTH environments (top level and
   `env.dev` — `durable_objects` is NOT inherited by named environments, so
   dev redefines it explicitly) is wired in wrangler.jsonc. THE CLASS HAS
   LANDED: `src/worker/auth/guest_limit_do.ts` (exact fixed-window counters
   in the DO's SQLite — every attempt counts, per-key AND global-ceiling
   buckets per scope, counts survive eviction/restart) plus the fail-closed
   caller `src/worker/auth/global_ratelimit.ts` (missing namespace, DO
   errors, malformed decisions ⇒ 503 `rate_limit_unavailable`; budgets in
   `GUEST_LIMITS` mirror the per-colo bindings). Wired into all three guest
   routes (order: CSRF → per-colo → global DO → captcha → logic) and the
   `export { GuestRateLimitDO }` entry re-export happen via the router
   workstream's integration patch; unit tests live in
   `tests/worker/guest_limit_do.test.ts` and
   `tests/worker/global_ratelimit.test.ts`. Until the WAF rule is deployed
   AND the routed patch is live, guest endpoints remain launch-BLOCKED.

## Claims (owner-scoped)

- `POST /api/claims` → `201 { "claim": {...} }`
- `GET /api/claims` → `{ "claims": [...own only, newest first...] }`
- `GET /api/claims/:id` → `{ "claim": {...} }` | `404`
- `PATCH /api/claims/:id` (partial; `parts` replaces the WHOLE array) → `200`
- `PATCH /api/claims/:id/parts/:key` (key = part `id`, or its 1–2 digit
  index) — targeted single-part date update
  (the "อะไหล่มาแล้ว" quick action). Body: `{ "orderedDate": ...|null,
  "arrivedDate": ...|null, "expectedArrivalDate": ...|null }` (only these
  three keys; anything else → `invalid_field`). The server merges into the
  stored part at `index` and revalidates the merged part, so sibling parts
  can never be lost to a stale client copy. Foreign claim / out-of-range
  index → `404 not_found`. Also accepts `expectedUpdatedAt` (same `409`).
- `DELETE /api/claims/:id` → `204` permanent
- Concurrency (two tabs / phone + desktop on the same claim): every part in a
  DTO carries a stable 8-hex `id` (older rows get one on first write; `null`
  only for a legacy part whose id could not be generated). Prefer the targeted
  part endpoint below over re-sending the whole array. `PATCH /api/claims/:id`
  accepts an optional `expectedUpdatedAt` (the `updatedAt` the client last saw):
  if it no longer matches, nothing is written and the answer is `409 stale_claim`
  with the current claim, so the client can show the newer version instead of
  silently overwriting it. The check is an ATOMIC compare-and-swap (`UPDATE …
  WHERE updated_at = <the version the client read>`), and every write's
  `updatedAt` is strictly greater than the previous one, so two overlapping
  requests can never both be accepted — with or without `expectedUpdatedAt`
  in the body. The targeted part endpoint below uses the same swap: a part
  update that loses a race answers `409 stale_claim` instead of dropping the
  other request's change.
- Another user's claim is `404`, never `403` (no existence leak).
- `notes` is private: returned only to the owner and admins.
- `partDescription` and `partSku` (per part) are private the same way: owner
  and admin DTOs only, never in any public payload. `partSku` is a GENERIC
  part-number field (no Tesla catalog validation) and is conservatively
  rejected with 400 `invalid_sku` when the value looks like a VIN (any
  17-character alphanumeric string, separators stripped, case-insensitive)
  or a shipment tracking number (`1Z…` carriers, or 10+ pure digits).
  Both fields are optional on input for backward compatibility with rows
  stored before they existed; the worker always emits them as explicit
  `null` in DTOs when unset.
- Listing order: `created_at DESC, id DESC` — deterministic total order.
  Same-millisecond inserts tie on `created_at` and random ids decide the
  tiebreak; clients MUST NOT assume creation order across sub-millisecond
  inserts.

Claim shape (see `ClaimInput` in `src/shared/api.ts`):

```json
{
  "model": "model3|modely|models|modelx|cybertruck|other",
  "province": "<province id from meta>" | null,   // OPTIONAL (0005): null = unknown
  "shopId": null, "shopOther": "text",            // OPTIONAL; XOR when both provided
                                                 // shopId must be a /api/meta shops[].id;
                                                 // shopOther text is PRIVATE (never public)
  "reasonId": "<category id>", "reasonOther": null, // OPTIONAL text when reasonId=other
  "incidentDate": "2026-01-10" | null,
  "submittedDate": "2026-01-12",                  // required
  "completedDate": null,                          // null = ongoing; owner-supplied
                                                  // approximate dates are allowed (ADR 0001)
  "loanerCar": null,                              // tri-state: null = unanswered
  "parts": [                                      // 1..20 entries
    { "partId": "bumper", "partOther": null,
      "partDescription": "text", "partSku": "1494419-00-A",  // private, optional
      "orderedDate": "2026-01-15",                // OPTIONAL override of the wait clock
      "arrivedDate": null,                        // null = still waiting
      "expectedArrivalDate": "2026-02-01" }       // Tesla's estimate; past = overdue
  ],
  "notes": null
}
```

**Wait clock (GLOSSARY "Part wait").** A part's wait runs from its
`orderedDate` when given, otherwise from the claim's `submittedDate` —
Tesla's claim screen shows no per-part order date, so most parts carry
`orderedDate: null` and are still fully measurable. Only parts people had to
wait for are reported (in-stock parts are not entered), so every wait figure
describes waited-for parts. `expectedArrivalDate` is Tesla's own estimated
delivery date: it is never used to measure a wait (only compared against the
actual arrival, and used to flag parts still waiting past it), it is NOT
subject to the no-future-date rule (an estimate is expected to lie ahead),
and a past value is a legitimate state (overdue), never an error.

**Finish date ownership.** The claim form never sends `completedDate`: a new
claim starts ongoing, and a `PATCH` that omits the key keeps the stored value
(the worker merges patch fields). The completion date is set and cleared only
through `PATCH { "completedDate": ... | null }` from the claim page's
"repair finished" action.

Validation: unknown dates MUST be `null` (never zero/epoch). Chronology
enforced ONLY: part `orderedDate <= arrivedDate`, claim
`submittedDate <= completedDate`, no future dates (+36h tolerance).
`loanerCar` is tri-state and strict: `null` = unanswered/unknown (legacy
clients may omit it; absent normalizes to null), otherwise a real boolean —
strings/numbers are rejected (`invalid_loaner_car`), null is never read as
"no". Private part limits: `partDescription` <= 200 chars, `partSku` <= 40
chars (VIN/tracking-shaped values rejected as above). `province` and the
shop pair are OPTIONAL since migration 0005 — they feed no public insight,
so requiring them only blocked entry; a provided value must still be a
known meta id, and an approximate OWNER-SUPPLIED `completedDate` is
accepted and stored unmarked (see docs/adr/0001-approximate-completion-dates.md).
DTO adds `id`,
`status: "ongoing"|"completed"`, `loanerCar` (always present), `createdAt`,
`updatedAt`.

## Public stats — DISABLED BY DEFAULT

`GET /api/stats` is unauthenticated and always answers `200` with a
`StatsResponse` (`src/shared/api.ts`). Which of the two states it serves is
decided per request by the `STATS_ENABLED` var — strictly the literal
`"true"` (`trim` + lowercase); anything else, including unset, is OFF:

| State | When | Body |
| --- | --- | --- |
| Disabled (default) | `STATS_ENABLED` unset / not `"true"` — every deployment except the dev Worker | static `emptyStats()` below; **no database read at all** |
| Enabled | `STATS_ENABLED="true"` — `wrangler.jsonc` `env.dev` only | `computeStats()` over `listVisibleClaims()` |

```json
{
  "status": "insufficient_data",
  "publication": "off",
  "summary": { "claimsTotal": null, "ongoingClaims": null, "completedClaims": null,
               "partsOrdered": null, "partsArrived": null,
               "medianPartWaitDays": null, "medianPartWaitSample": null,
               "medianRepairDays": null, "medianRepairSample": null,
               "loanerYesShare": null, "loanerAnswered": null, "loanerYes": null,
               "expectedKeptShare": null, "medianSlipDays": null },
  "breakdowns": null,
  "note": { "en": "...", "th": "..." }
}
```

`publication` tells the two "no figures" answers apart. `"off"` (disabled
state only) means figures are withheld on purpose, whatever the data says —
the interface then says statistics are off and offers no "add the first
case" nudge. Absent means the figures were computed; `status` then says
whether enough claims exist to publish any. The field is optional, so an
older cached body without it still renders.

Enabled state, in full (see `src/worker/stats/aggregate.ts`):

- `status: "ok"` once any summary figure publishes, else `"insufficient_data"`.
- `summary`: rounded counts (`roundCount5`, withheld under 5), medians, the
  loaner share (claims whose longest known part wait is ≥ 30 days and whose
  owner answered), and the kept-vs-slipped share for parts with both a Tesla
  expected date and an actual arrival. `ongoingClaims` and `completedClaims`
  publish only when BOTH sides pass the gate (they sum to the total).
- `breakdowns`: `partWait` (parts ranked by completed wait, max 10 rows),
  `waiting` (parts owners are still waiting for), `models` and `reasons`
  (per-metric gates). Dimensions are **model and reason only** — there is no
  per-shop and no province breakdown today (`docs/decisions.md`, decision 7).
  Rows carry canonical ids only.

Every value needs ≥ 5 distinct claims (`MIN_DISTINCT_CLAIMS`). Unknown dates
are excluded from medians, never counted as zero. Hidden claims
(`hidden = 1`, "Admin moderation") are pre-filtered by the query and never
reach `computeStats()`; a permanently deleted claim is gone from the table
and therefore from every metric on the next request.

What may appear in a public body — nothing else does (contract test:
`tests/worker/acceptance.t1.test.ts`): canonical model/reason/part ids,
rounded counts, medians and shares, plus the two note strings. Never: claim
rows, `userId`, emails, `shopOther`, `reasonOther`, `partOther`,
`partDescription`, `partSku`, `notes`. A claim entered under "other / not
sure" shop contributes to the model and reason metrics and to the summary;
the typed shop name is stored for moderators only.

`/api/meta` is the other unauthenticated data route (reference lists and
public config, `GET` only). `/api/auth/me` answers a visitor with
`{ "user": null, "csrfToken": "..." }`. Every other `/api/*` route needs a
session (401 for a visitor) or does not exist (404).

Why disabled by default, and the read cost of the enabled path:
`docs/decisions.md` (decisions 6 and 7).

### Browsing dimensions inside `/api/stats` (issue #6)

Design choice: the per-shop and per-part-category figures are two more arrays
inside the SAME `breakdowns` object of `/api/stats`, not separate
`/api/shops` + `/api/parts/:id` routes. Reasons: (1) one flag — there is a
single place (`STATS_ENABLED`) that decides whether any figure leaves the
worker, so a new route cannot forget the gate; (2) one D1 read per page view
(`listVisibleClaims` once) on the free tier, instead of one read per endpoint;
(3) no exposure difference — every public endpoint is equally reachable, so
splitting would only add code paths, not privacy. The shop LIST (names,
provinces) is not a statistic and stays in `/api/meta`, which is public
regardless of the flag. `/api/shops` and `/api/parts/…` do not exist (404).

When stats are enabled, `breakdowns` also carries:

```json
"shops": [
  { "shopId": "tesla-center-ramkhamhaeng",
    "medianRepairDays": 25, "medianRepairClaims": 5,
    "medianPartWaitDays": 31, "medianPartWaitClaims": 5,
    "models": [ { "id": "modely", "medianPartWaitDays": 20, "medianPartWaitClaims": 5,
                  "medianRepairDays": 26, "medianRepairClaims": 5 } ],
    "waiting": [ { "partId": "bumper", "waitingClaims": 5,
                   "medianWaitingDays": 18, "pastExpectedShare": null } ] }
],
"partModels": [
  { "partId": "bumper",
    "models": [ { "id": "modely", "...": "StatsDimensionRow" } ] }
]
```

`breakdowns.shops` — one row per VERIFIED shop that has at least one figure
past the gates:
- `shopId` — a canonical id from `/api/meta.shops`. A stored shop id that is
  not on the verified list is skipped; a claim with `shop_id` NULL ("other /
  not sure") can never be in a row and its typed text is never read.
- `medianRepairDays` / `medianRepairClaims`, `medianPartWaitDays` /
  `medianPartWaitClaims` — the shop's own medians, each gated on ≥ 5 distinct
  claims, counts rounded to the nearest 5 (`null` when withheld).
- `models` — `StatsDimensionRow[]` per model at that shop, same gates per metric.
- `waiting` — `StatsWaitingRow[]`, the shop's waiting-parts board, same gates.
- Deliberately NO total / ongoing / completed counts: next to the global
  summary they would subtract to the number of "other / not sure" claims.

`breakdowns.partModels` — one row per part category (canonical `partId`) that
has at least one model row past the gates; `models` is `StatsDimensionRow[]`
where the part-wait sample is each claim's wait for THAT part kind. The part's
own overall figures are not repeated here (they are in `partWait` / `waiting`).

A shop or part with nothing past the gates has no row: absence means
"not enough data", never zero. With the flag off, `breakdowns` is `null` and
neither array exists. Public pages: `#/shops`, `#/shops/:id`, `#/parts/:id`.

## Admin moderation

Session email must be in the `ADMIN_EMAILS` env (comma-separated); everyone
else gets `403 forbidden`. All routes below are admin-only; nothing they
return is ever part of a public payload.

- `GET /api/admin/claims?status=all|visible|hidden` → full rows incl. notes,
  `partDescription`/`partSku` and `userId`, `isHidden`.
- `POST /api/admin/claims/:id/hide` and `POST /api/admin/claims/:id/restore`
  — body `{ note: string }`, **required**: trimmed, 1–200 characters. A
  missing/blank/over-long note is `400 invalid_note` and nothing is written.
  Success → `200 { claim: ClaimAdminDTO }`; unknown claim → `404`. Hidden
  claims are excluded from every public aggregate; the owner keeps full
  access (edit/delete). Asking for the state the claim is already in is a
  `200` no-op that logs nothing.
- `GET /api/admin/claims/:id/log` → `200 { log: ModerationLogEntryDTO[] }`,
  oldest first; `404` for an unknown claim. Entries:
  `{ id, action: "hide" | "unhide", actorEmail, note, createdAt }`.

### Moderation log (`moderation_log`, migration `0008`)

Append-only: one row per state change, written in the same D1 batch as the
`claims.hidden` update, so a change is never committed without its log row.
Columns: `id` (autoincrement), `claim_id`, `action`, `actor_id` (the
moderator's internal `users.id`), `actor_email`, `note`, `created_at`. No
worker code updates a row. Two deletions exist, both deliberate:

1. **Claim deleted** (owner `DELETE /api/claims/:id`, or account erasure)
   → its log rows are deleted. The log describes a claim that no longer
   exists; a dangling claim id serves no moderation purpose, and owner
   erasure must not leave the claim's trace behind.
2. **Moderator's account erased** → rows that account *acted on* are
   deleted, because they carry its email.

The email is operator data: readable by admins through the log endpoint
only, never returned to the claim owner or the public. The owner's own
`ClaimDTO` carries `isHidden` (so the owner can see the status) and nothing
about who hid the claim or why.

## Configuration

| Binding/var | Meaning |
| --- | --- |
| `DB` | D1 database; apply migrations with `wrangler d1 migrations apply` |
| `GOOGLE_CLIENT_ID` | OAuth web client id (public; placeholder → meta returns null) |
| `SESSION_SECRET` | secret (`wrangler secret put SESSION_SECRET`); session-cookie HMAC and (via HKDF subkey) CSRF-token signing |
| `GUEST_RECOVERY_SECRET` | secret; independent HKDF keying for guest key hashes (NO fallback to `SESSION_SECRET`); REQUIRED before the first guest account — setting/changing it DESTROYS all existing recovery keys |
| `ADMIN_EMAILS` | comma-separated admin emails (lowercase); Google sessions only |
| `SESSION_TTL_DAYS` | session lifetime, default **30** (clamped 1..30). Sign-out revocations are kept at most 31 days and removed by the daily Cron Trigger (see "Retention & Cron Trigger") |
| `PUBLIC_ORIGINS` | CORS allowlist AND the Origin allowlist for mutating requests (CSRF wall 1); empty = same-origin only. The vite dev server (cross-origin to `wrangler dev` through the proxy) must be listed here, e.g. `http://localhost:5173` |
| `TURNSTILE_SITE_KEY` | var (public); guest widget; hidden from meta unless fully configured |
| `TURNSTILE_SECRET_KEY` | secret; server siteverify; empty → guest auth fail-closed |
| `TURNSTILE_EXPECTED_HOSTNAMES` | comma-separated hostname allowlist for siteverify responses; REQUIRED — empty disables guest auth (503), non-matching/missing hostname ⇒ 403 |
| `RATE_LIMIT_GUEST_CREATE` | ratelimits binding, 5/60s per IP per location |
| `RATE_LIMIT_GUEST_RECOVER` | ratelimits binding, 10/60s per IP per location |
| `RATE_LIMIT_GUEST_ROTATE` | ratelimits binding, 5/60s per account per location |
| `GUEST_LIMIT_DO` | Durable Object binding (`GuestRateLimitDO`, SQLite, migration `v1`) — strict GLOBAL guest limiter; code lands with the limiter workstream (see "Abuse protection") |

### Deployment layout (wrangler.jsonc)

- **Top level = production Worker** `alai-muearai`, at https://alai-muearai.dd-labs.workers.dev. Static SPA from
  `dist/` (run `npm run build` first — the `deploy` script does) served by
  the asset layer with `run_worker_first: ["/api/*", "/health"]`: only API
  paths and the health probe invoke the Worker; unknown non-API paths render
  the SPA shell, and the Worker's legacy JSON 404 for other non-`/api` paths
  is unreachable in production. Operator procedure: `docs/runbook.md`.
- **`env.dev` = isolated dev Worker** `alai-muearai-api-dev`
  (`npx wrangler deploy --env dev` / `npx wrangler dev --env dev`):
  workers.dev URL, own D1 (`alai-muearai-db-dev`, placeholder id), relaxed
  per-colo rate limits (30/60, 60/60, 30/60) for manual testing, official
  Turnstile TEST site key. Var maps are NOT merged with the top level (the
  dev `vars` block is complete), and `durable_objects` is NOT inherited
  (dev redefines it; migrations are repeated for clarity — each environment
  is its own Worker with its own `v1` migration).
- **Placeholders provision nothing**: both `database_id`s are sentinels
  (`0000…`/`1111…`) until `wrangler d1 create` output is pasted in; secrets
  are set per environment with `wrangler secret put <NAME> --env dev`.
  Local `wrangler dev` runs fully against the local D1 simulator and never
  contacts a remote database. See the README "Development" runbook for the
  two local modes.

Migration `0003_guest_auth.sql` is NOT purely additive: it moves existing
Google users' email/name into `google_identities` (data preserved verbatim)
and then DROPS the `users.email`/`users.name` columns so guest accounts
structurally cannot carry an email. Verified against a seeded database with
foreign keys ON (claims FK intact, `PRAGMA foreign_key_check` clean) and
applied successfully to real local D1.

Migration `0007_google_identity_subject.sql` rebuilds `google_identities` to
add `google_sub` (TEXT NOT NULL UNIQUE), backfilled from `user_id`: every
pre-0007 Google account's `users.id` was its Google subject, and guests have
no identity row. It is additive in effect: every live account keeps its
internal id and claims, and unexpired session cookies keep working. Nothing
in the Worker writes `google_sub` except the sign-in mapping.

## Tests

`npm test` — worker tests across `tests/worker/` (session units incl.
legacy-cookie compat and guest version checks, Google verification incl.
expired/missing-exp/alg-confusion/audience, claim CRUD + ownership +
validation + chronology + deterministic ordering + the private
partDescription/partSku fields (owner round-trip, conservative SKU rejection
of VIN-shaped and tracking-shaped values, patch semantics, and read/patch
backward compatibility with pre-field rows), moderation authz +
hide/restore with a required note, and the moderation-log suite
(`moderationLog.test.ts`: one append-only row per action with actor + note,
invalid/missing note refused with nothing logged, 403 on log read for
non-admins, hide suppressing a 5-claim aggregate and restore bringing it
back, owner DTO `isHidden`, log rows removed on claim delete and account
erasure, and the log absent from owner and public payloads), Google
identity mapping (`googleIdentity.test.ts`: fresh
internal ids, repeat sign-in keeping claims, delete then re-sign-in rejecting
both old cookies, simultaneous first sign-ins yielding one account,
moderator-by-email, and the migration 0007 backfill on a seeded database),
meta exposure rules, stats disabled state + flag-on aggregates +
privacy gates, the T1–T4 acceptance suite (`acceptance.t1.test.ts`:
permanent delete by row count and in the metrics, other-shop free text
never published, the public-endpoint contract, completing an ongoing
claim), and the guest suite: create/recover/rotate, key normalization, hash
storage invariant, rotation race CAS at service level, other-session
invalidation, admin gate, migration preservation on a seeded FK-enabled
database, and fail-closed abuse controls — missing binding/config, throwing
limiter, unreachable siteverify, wrong captcha action/hostname). Dedicated
suites cover the recovery-key contract (`recovery_key.test.ts`: Crockford
round-trip, deterministic hashing, fail-closed empty-secret refusal, and the
no-fallback proof that a missing `GUEST_RECOVERY_SECRET` yields an empty
`Config.recoveryKeySecret` even when `SESSION_SECRET` is set, plus hash
sensitivity to the recovery secret), the Turnstile gate
(`turnstile.test.ts`: required hostname allowlist ⇒ 503 on both endpoints
plus site-key hidden from meta, action binding rejected in both directions
and on a missing `action`/`hostname` field, and non-200/non-JSON/unreachable
siteverify ⇒ 503), and the request-level CSRF suite (`csrf.test.ts`, through
`app.fetch`: Origin/Referer enforcement on every mutating route incl. the
`PUBLIC_ORIGINS` allowlist and preflight exemption, token rotation at
login/logout/guest-key-rotation transitions, session binding across users,
legacy unsigned-cookie rejection with mint-time cleanup, tamper re-mint, and
the clear 503 `session_secret_missing` / `recovery_secret_missing` bodies
that never echo secret values).

The suite runs the worker's real SQL against in-memory SQLite (`node:sqlite`)
with foreign keys ON and mocks only Google's JWKS and Turnstile siteverify.
`npx tsc --noEmit` and `npm run build` are clean; migration 0003 was applied
successfully to real local D1 via `wrangler d1 migrations apply DB --local`.
