# ADR 0002: The moderation log is append-only, and a claim's log rows are deleted with the claim

- Status: accepted (2026-11-30)
- Related: issue #7 (T6 — Moderation), migrations/0008_moderation_log.sql,
  src/worker/db.ts (`setClaimHidden`, `deleteClaimRow`, `deleteUserAccount`),
  docs/api.md ("Admin moderation"), tests/worker/moderationLog.test.ts

## Context

Issue #7 requires every hide/unhide to append an immutable
`moderation_log` row with actor and note, and leaves one choice open:
when a claim is permanently deleted, are its log references retained or
cascaded — "per documented decision — tested either way".

The alternatives:

1. **Keep the rows.** Preserves a full history of moderator activity, but
   every remaining row points at a claim id nobody can look up any more, and
   the only data left is a note and an email — nothing a moderator can act on.
2. **Delete the rows with the claim.** The log explains why a *claim* is out
   of the public statistics. Without the claim there is nothing to explain.

## Decision

Option 2. `deleteClaimRow` removes the claim's log rows in the same D1
batch as the claim itself; account erasure (`deleteUserAccount`) does the
same for every claim the account owned. Additionally, erasing an account
deletes the log rows that account *acted on* as a moderator: those rows
carry its email, and the right to erasure must not stop at the claims table.

Everything else is append-only. No worker code updates or deletes a log row
outside those two paths, and there is no UI to edit history.

## Consequences

- A hide or restore is logged in the same transaction as the state change,
  so the log can never claim a change that did not happen. A request for the
  state a claim is already in is a no-op and logs nothing.
- Per-claim moderator history is lost when the claim is deleted. Accepted:
  the tracker has a single operator, no audit obligation beyond the claim's
  own lifetime, and no member-facing appeal flow (out of scope in #7).
- The `actor_email` column is kept beside `actor_id` on purpose: a moderator
  who leaves (account erased) takes their rows with them, so an id that no
  longer resolves is never displayed.
- Should an audit trail outlive claims later (e.g. legal retention, or a
  report flow), that is a new migration plus a new decision — the current
  schema does not prevent it, it only chooses not to.
