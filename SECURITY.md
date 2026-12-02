<!--
Tags: docs, security, disclosure, privacy, vulnerability
Model: glm-5.4 (ZCode)
Related: CONTRIBUTING.md, .github/ISSUE_TEMPLATE/config.yml, docs/runbook.md,
  docs/api.md, src/worker/logging.ts, wrangler.jsonc
-->

# Security policy

## Supported scope

Only the production site, **https://alai-muearai.dd-labs.workers.dev**, is in
scope. The dev environment (`alai-muearai-api-dev`) is a sandbox with mock
data; report anything you find there, but it is treated as low severity. A
self-hosted copy is out of scope.

## What is in scope

- Accessing, changing or deleting another owner's claim, account, recovery
  key or session without being that owner.
- Signing in as a moderator, or using the moderation endpoints, without an
  account in `ADMIN_EMAILS`.
- Bypassing the Cross-Site Request Forgery check or the Origin check on
  mutating endpoints.
- Reading private data through the public API: part descriptions, part SKUs,
  free-text notes, owner identifiers, or anything the privacy page
  (`#/privacy`) says is not public.
- Recovering one owner's wait from the public statistics, including by
  differencing the aggregates over time.
- Turnstile bypass on guest sign-in and recovery, or rate-limit bypass that
  allows bulk account creation.
- Leaked secrets in the repository, the built bundle or a log line.
- Stored content that is rendered to another user (claims, notes, shop
  names) in a way that executes script or injects markup.
- Any violation of what the in-app privacy page promises: data kept longer
  than stated, data sent to a third party that the page does not name.

## What is out of scope

- Self-XSS and anything that needs the victim to paste a script or a token.
- Missing security headers that no realistic attack exploits on their own;
  still welcome as a hardening report.
- Reports from automated scanners without a demonstrated impact.
- The absence of a `security.txt`, a bug bounty, or a CDN-level WAF on
  `workers.dev` (known — see `docs/runbook.md`, section 3.6).
- Anything about Tesla's own systems.

## How to report

**Prefer GitHub's private vulnerability reporting:** the
**Security** tab of the repository → **Report a vulnerability**
(<https://github.com/nuttea/alai-muearai/security/advisories/new>). It reaches
the owner only, lets you talk privately, and allows a fix to be published as a
security advisory with credit to you.

**Or email the owner at `nuttea@gmail.com`** if you prefer. Please do not use
both for the same report.

**Please do not open a public issue for a vulnerability**, and do not post
it in a pull request or a comment. A public issue tells everyone before a
fix exists.

Include:

- what the problem is and which page or endpoint it concerns;
- the steps or a proof of concept — the smallest that shows the issue;
- what an attacker would gain;
- your own test account only. **Never include another owner's data, and
  never a VIN, a licence plate, a recovery key, a session cookie or a repair
  order** — not even to prove a leak. Describe the kind of data instead.

The target for a first reply is **within 7 days**. That is a target, not a
guarantee: this is a one-person project. If a fix is warranted you will be
told when it is deployed, and you are welcome to ask for credit in the
commit message. Please give reasonable time to fix before publishing
anything.

## What the site does with owner data

So that a report can be judged quickly: accounts are anonymous by default,
recovery keys are stored only as a hash, part descriptions and SKUs are
private, public statistics are disabled in production, and the production
Worker has traces and invocation logs turned off. The full statement is the
in-app privacy page and `README.md` ("Privacy"); the controls are listed in
`docs/runbook.md`, section 9.
