/**
 * Rough "cost of being without the car" estimate for the owner's PRIVATE
 * claim page (inspired by the Tesla-Thailand "confused math lady" meme: car
 * parked at the service center since the 7th, parts wait of months, and
 * confused math over insurance/deductible/quote — this function is the
 * anti-meme: ONE simple line of math instead of four confused panels).
 *
 * The estimate is deliberately rough and clearly labeled as such in the UI:
 * one flat replacement-transport rate per day, over the window the car was
 * immobilized (earliest part order date → latest arrival, or today while
 * parts are still outstanding). It is a private, per-owner figure — it
 * NEVER enters public stats.
 *
 * Tags: cost-estimate, claims, private, i18n
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/pages/ClaimDetailPage.tsx (renders the estimate),
 *          migrations/0006_car_usable.sql (carUsable field),
 *          tests/client/costEstimate.test.ts
 */

import type { ClaimDTO } from './types'
import { daysBetween, parseISODate, todayISO } from './dates'

/**
 * Flat replacement-transport rate (ride-hail/commute substitute, THB/day).
 * A stated community-average assumption, not a quote — the UI must always
 * present it as such.
 */
export const REPLACEMENT_TRANSPORT_PER_DAY_THB = 350

export interface ImmobilizationEstimate {
  /** Whole days the car was (or has been) out of use. Always >= 1 when present. */
  days: number
  /** days × REPLACEMENT_TRANSPORT_PER_DAY_THB. */
  totalThb: number
  /** True while the repair is unfinished AND parts are still outstanding (the total climbs every day). */
  ongoing: boolean
  /** ISO start of the immobilization window (earliest known order date). */
  windowStart: string
  /** ISO end: latest known arrival date, the repair completion, or today while ongoing. */
  windowEnd: string
}

/**
 * Estimate the cost of NOT having the car while waiting for claim parts.
 *
 * Returns null unless the claim says the car was actually immobilized:
 * `carUsable` must be "not_drivable" or "parked_at_service" (unknown is
 * never treated as immobilized), AND a loaner car must NOT have been
 * answered with an explicit NO. A loaner means no transport cost, and an
 * UNANSWERED question is not a "no": estimating on a guess would present
 * an assumption as the owner's number, so the claim page asks instead (see
 * ClaimDetailPage) and this returns null until the answer is false.
 *
 * The window is the earliest known part order date to the latest known
 * arrival date — or to TODAY while the repair is unfinished and parts are
 * still outstanding. A recorded repair completion always ends the window:
 * a finished repair is no longer immobilized, even when an arrival date was
 * never entered for one of its parts. When no part has an order date yet,
 * the claim-opened date starts the window.
 */
export function estimateImmobilization(
  claim: Pick<ClaimDTO, 'carUsable' | 'loanerCar' | 'submittedDate' | 'completedDate' | 'parts'>,
  today = todayISO(),
  perDayThb = REPLACEMENT_TRANSPORT_PER_DAY_THB,
): ImmobilizationEstimate | null {
  if (claim.carUsable !== 'not_drivable' && claim.carUsable !== 'parked_at_service') return null
  if (claim.loanerCar !== false) return null // loaner, or unanswered: no estimate

  const orderedDates = claim.parts.map((p) => p.orderedDate).filter((d): d is string => d !== null && d !== undefined)
  const arrivedDates = claim.parts.map((p) => p.arrivedDate).filter((d): d is string => d !== null && d !== undefined)
  const anyOutstanding = claim.parts.some((p) => p.arrivedDate == null)
  const completedOn = claim.completedDate ?? null

  // Earliest order date starts the immobilization; fall back to the claim
  // opening when no order date is known yet.
  const start =
    orderedDates.length > 0
      ? orderedDates.reduce((a, b) => (a < b ? a : b))
      : claim.submittedDate

  let end: string
  let ongoing = false
  if (!anyOutstanding) {
    // Every part has an arrival: the latest one ends the window.
    end = arrivedDates.reduce((a, b) => (a > b ? a : b), start)
  } else if (completedOn !== null) {
    // Finished with an arrival never recorded: stop at the completion.
    end = completedOn
  } else {
    // Still in the shop with parts outstanding: the window is open.
    end = today > start ? today : start
    ongoing = true
  }
  // Clamp so a same-day (or contradictory) window still reads as one day.
  if (end < start) end = start

  // dates.ts works on Date objects; the ISO strings above are validated
  // DTO values, but parse defensively anyway.
  const startD = parseISODate(start)
  const endD = parseISODate(end)
  if (startD === null || endD === null) return null
  const days = Math.max(1, daysBetween(startD, endD))
  return { days, totalThb: days * perDayThb, ongoing, windowStart: start, windowEnd: end }
}
