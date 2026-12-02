# ADR 0001: Approximate completion dates are accepted and stored unmarked

- Status: accepted (2026-11-22)
- Deciders: product owner via design review (grill-with-docs session)
- Related: migrations/0005_province_optional.sql, src/worker/claims/schema.ts,
  src/client/components/ClaimForm.tsx, GLOSSARY.md ("Ongoing claim")

## Context

The claim form's completion date had two failure modes:

1. A claim could only express "ongoing" (null) or "completed on an exact
   date" — an owner who finished the repair but could not recall the exact
   date had no honest input, so the case was simply lost from the completed
   counts.
2. The originally proposed fix — a third lifecycle state ("finished, date
   unknown" boolean) — was rejected in design review: the data model must
   stay binary (ยังรอ / เสร็จแล้ว), and a third state would ripple through
   the stats contract, DTO derivation, and every consumer for little gain.

Meanwhile the project's founding privacy principle says unknown dates are
never coerced into a value ("NULL is NEVER treated as zero").

## Decision

Owners are explicitly invited to enter an **approximate** completion date
("ถ้าจำวันที่แน่นอนไม่ได้ ใส่วันที่ใกล้เคียงที่สุดได้เลย") when they cannot
recall the exact day. The value is stored **unmarked** in the same
`completed_date` column: the data keeps exactly two lifecycle states, no
schema change tracks precision, and repair-duration medians knowingly mix
exact and approximate dates.

The line that keeps this compatible with the founding principle: the
**system never invents a date** — approximation is a conscious,
owner-supplied answer, not a coerced unknown. The quick-action UI also
defaults to "today" only as an editable prefill, never auto-submitted.

## Consequences

- Binary lifecycle stays: `completed_date != null` = completed. No
  migration for a third state, no DTO change beyond what already existed.
- Repair-duration medians gain samples that may each be off by days to
  weeks. Accepted: owner-supplied approximations beat missing completed
  cases, and median (not average) blunts single wild entries.
- If precision later matters (e.g. a "ราวๆ" UI tag or month-precision
  storage), it is an additive change — old rows simply carry no marking.
- The claimed dates remain private-to-aggregate as before; nothing about
  this decision exposes per-claim data publicly.
- Same stance applies to part order/arrival dates in copy, but only the
  completion date carries the explicit approximate-date hint today.
