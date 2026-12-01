# Decisions — as built versus as specified

<!--
Tags: decisions, adr, data-model, privacy, stats, sessions, d1-budget
Model: glm-5.4 (ZCode)
Related: docs/api.md, docs/adr/0001-approximate-completion-dates.md,
  migrations/, src/worker/stats/aggregate.ts, src/worker/db.ts,
  src/worker/auth/session.ts, tests/worker/acceptance.t1.test.ts
-->

Record of where the implementation differs from tickets #2–#5, and why. Each
entry states what the code does **today**; none of them is a to-do list.
Per-topic ADRs live in `docs/adr/`; this page is the index of deviations a
reviewer of #2–#5 needs.

Status of every decision below: **accepted, as built** (2026-11-30).

## 1. Data model: `parts_json`, taxonomies in code, no `sessions` / `shops` tables

Ticket #2 specified `sessions`, `shops`, `part_categories`,
`reason_categories`, `claim_parts` and `moderation_log` tables. Built instead:

| Specified | As built | Why |
| --- | --- | --- |
| `claim_parts` rows | `claims.parts_json` — one JSON array per claim (`migrations/0001_init.sql`) | Parts are read and replaced only together with their parent claim; there is no query that addresses a part on its own. One row per claim keeps every owner read and write at one row. |
| `part_categories`, `reason_categories` seeded tables | Constants in `src/worker/meta.ts` (`PARTS`, `CATEGORIES`, `MODELS`, `PROVINCES`), validated against `*_IDS` sets in `claims/schema.ts` | The lists are fixed and bilingual. Seeding them would add a join on every validation and a migration for every wording fix, for no data the owner produces. |
| `shops` curated seed | No table. `AUTHORIZED_SHOPS` in `meta.ts` is populated from `src/worker/shops.ts` (issue #6) and `SHOPS_SOURCE_CHECKED = true`: each entry names its source and check date, and a claim's `shopId` must be one of them. Anything else is `shopOther` free text, which never becomes a shop | Listing a shop without a cited source would misrepresent it; the list carries its verification level so the UI can say which names Tesla lists and which the operator only declares. |
| `sessions` table with hashed tokens | No table. Stateless HMAC-signed cookie + `revoked_sessions` denylist (`migrations/0002_revoked_sessions.sql`) — see decision 3 | |
| `moderation_log` | Built (`migrations/0008_moderation_log.sql`): append-only, one row per hide/restore written in the same batch as the `claims.hidden` update; read by admins through `GET /api/admin/claims/:id/log`. `hidden` remains an `INTEGER NOT NULL DEFAULT 0` flag with index `idx_claims_hidden` | |
| `province NOT NULL` | Optional since `migrations/0005_province_optional.sql` | Province feeds no public insight; requiring it only blocked claim entry. |

Not re-built here on purpose: converting `parts_json` into rows or moving
taxonomies into tables is a schema migration and was out of scope for the
acceptance pass that wrote this page.

## 2. Anti-differencing: complementary suppression is superseded

Ticket #2 asked for complementary suppression across overlapping groupings
(category × shop × model × province), implemented and tested. That is **not**
what shipped, and it should not be built as specified:

- Complementary suppression across *space* (overlapping groups) does not
  address the actual exposure, which is *time*: a watcher polling the stats
  route sees exact medians, exact sample sizes and count transitions.
- So the decision is simpler and stronger: **public statistics stay OFF by
  default.** `GET /api/stats` serves the static disabled response unless
  `STATS_ENABLED="true"`, which is set only in `wrangler.jsonc` `env.dev`.
  The production (top-level) Worker does not set it.
- `computeStats()` (`src/worker/stats/aggregate.ts`) is the gated
  implementation behind the flag: ≥ 5 distinct claims per published value,
  counts rounded to the nearest 5, canonical ids only, free text never
  published, at most 10 rows per part ranking. It is **not** claimed to be
  differencing-safe, and it is not a launch gate passed — only a dev view.

To turn stats on in production a robust anti-differencing design must exist
first (for example noise or secure aggregation over time-bounded release
windows). Until then the honest empty state is the product. Complementary
suppression is therefore **not implemented**, by decision.

## 3. Sessions are stateless signed cookies; recovery keys are hashed

- A session is a signed cookie (`src/worker/auth/session.ts`, HMAC over
  `SESSION_SECRET`, HttpOnly + Secure + SameSite) carrying
  `{type: google|guest, userId, jti, accountVersion, exp}`. There is **no
  server-side token-hash store**.
- Sign-out writes the cookie's `jti` to `revoked_sessions`; every request
  with a session does one indexed read there. Rows are pruned after 31 days
  by the daily Cron Trigger (`docs/api.md` "Retention & Cron Trigger").
- A session is valid only while its account row exists and — for guests —
  while `users.account_version` matches the version at mint time, so
  deleting the account or rotating the recovery key ends every session at
  once without a write per session.
- Guest recovery keys are stored **hashed only**, keyed by HKDF material from
  `GUEST_RECOVERY_SECRET` (no fallback to `SESSION_SECRET`). Setting or
  changing that secret destroys all existing recovery keys.

This replaces ticket #3's "`sessions` table with hashed tokens" and its
acceptance line "token stored hashed server-side". Cookie attributes
(HttpOnly + Secure + SameSite) are as specified.

## 4. Sign-in is anonymous guest by default; Google is optional

Ticket #3 described Google sign-in as the identity. As built, the default
path is an **anonymous guest account** (`POST /api/auth/guest`, Turnstile +
rate limits) that returns a recovery key and carries no email anywhere.
Google sign-in (`POST /api/auth/google`, basic `openid email profile`
scopes, unverified-email accounts rejected) is optional and is the only way
to become an administrator (`ADMIN_EMAILS`). `/api/meta` reports
`googleClientId: null` when it is not configured and the UI must then hide
it. See `docs/api.md` "Auth — typed identities" and "Auth — guest recovery
keys".

## 5. Dimensions: models and reasons only

*(Amended 2026-11-30, issue #6: verified shops and part categories were
added as gated dimensions. There is still no province dimension.)*

`computeStats()` has **no province dimension**.

| Ticket #2 / #5 dimension | As built |
| --- | --- |
| Part category (part ranking) | `breakdowns.partWait`, `breakdowns.waiting` — by canonical part id |
| Model | `breakdowns.models` |
| Reason | `breakdowns.reasons` |
| Verified shop | `breakdowns.shops` — one row per VERIFIED shop from `src/worker/shops.ts` that has at least one gated figure, under the same gates as everything else (decision 2). |
| Province | **Not built.** `province` is optional and read by no aggregate. |

A claim with an "other / not sure" shop therefore contributes to everything
that is published (models, reasons, part rankings, summary) and to no shop
figure, because its shop is not on the verified list. Adding a province
dimension is a product decision, not a gap closed here.

## 6. Public-read strategy and the D1 read budget

**What the code does today** (`src/worker/app.ts`, `GET /api/stats`):

- `STATS_ENABLED` unset or not `"true"` → the static disabled response. **No
  database query.** This is every deployment except the dev Worker.
- `STATS_ENABLED="true"` → per request, `SELECT * FROM claims WHERE hidden = 0`
  (`listVisibleClaims`, `src/worker/db.ts`), then `computeStats()` in the
  Worker. Every request reads the whole visible table again; nothing is
  cached.

**Estimate** — rough, from the query shape. Assumptions:

1. The free tier allows **5,000,000 rows read per day** (Cloudflare's
   published D1 free limit at the time of writing — confirm before relying
   on it).
2. One request reads about **one row per claim** in the table: the filter
   either scans the table (hidden rows included) or walks `idx_claims_hidden`
   and fetches each visible row. Both cost roughly N; hidden rows change it
   little.
3. A visitor triggers **no other database read** (no session → no
   revocation or account lookup). Writes and the signed-in reads are small
   and ignored here.
4. The SPA fetches `/api/stats` once per visit to the landing page (no
   polling).

| Claims in D1 | Rows read per request | Requests/day that reach 5,000,000 | Sustained rate that reaches it | 100 requests/day | 1,000 requests/day |
| --- | --- | --- | --- | --- | --- |
| 1,000 | ~1,000 | 5,000 | ~3.5 requests/minute all day | 100,000 rows (2% of budget) | 1,000,000 rows (20%) |
| 10,000 | ~10,000 | 500 | one request every ~2.9 minutes all day | 1,000,000 rows (20%) | 10,000,000 rows (200% — over) |

Reading: at 1,000 claims the enabled route is comfortable for a low-traffic
site and is exhausted by modest polling. At 10,000 claims it cannot be
served uncached at all — a single page view every three minutes, all day,
uses the whole free read budget. Traffic is bursty, so real exhaustion comes
sooner. The disabled default costs 0 rows per request regardless of size.

**First scaling step (planned, NOT implemented here):** a cached snapshot
table — e.g. `stats_snapshot` holding the serialized `StatsResponse`,
recomputed when a claim is created, patched, deleted, hidden or restored (or
by the daily Cron Trigger), so a public read costs **one row** instead of N.
A 10,000-claim deployment would then read 1,000 rows/day at 1,000
requests/day. Later steps, if ever needed: the Workers Cache API in front of
the route, and time-bucketed release as part of the anti-differencing work
(decision 2) — the snapshot also makes differencing *harder*, because the
public numbers change only when the snapshot does.

## 7. Bangkok time is the only calendar clock

Decided 2026-12-01 (product owner: "Always use Bangkok time").

Every calendar date in the app is a **Bangkok (UTC+7) date**, whatever time
zone the server or the device is set to:

- "Today" for the shortage board and the statistics on the Worker
  (`src/worker/stats/aggregate.ts`), which otherwise ran on the UTC date and
  was a day behind Bangkok from midnight to 07:00.
- "Today" in the browser: the maximum of date inputs, the days a part has
  been waited for, and the displayed day of a claim date
  (`src/client/dates.ts`), independent of the device's zone.
- The browser test suite computes its dates the same way, so a run on a UTC
  runner at Bangkok's early morning is not a day off.

Timestamps that record *when* something happened (`created_at`, `updated_at`,
log lines) stay UTC instants; they are not calendar dates. The helpers live
in `src/shared/clock.ts`; there is no daylight saving in Thailand, so the
offset is a constant seven hours.

## Open, undecided (for the product owner)

- **Private per-member summary ("insights")** — ticket #5 section 3: a
  signed-in member's own parts, repair durations, part waits and ongoing
  items next to the public medians. **Built** (T4, issue #5) as a private
  "Your waits" card at the top of the Insights page (`StatsPage.tsx`,
  `src/client/memberInsight.ts`): computed in the browser from the owner's
  own `GET /api/claims`, rendered only for that signed-in owner, never
  stored or sent anywhere, and where a public figure is withheld it says so
  instead of comparing. Decided; no longer open.
- Turning `STATS_ENABLED` on in production — blocked on decision 2.
