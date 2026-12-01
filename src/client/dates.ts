/**
 * Date and duration helpers.
 *
 * Tags: dates, thai-locale, durations, instants, moderation
 * Model: glm-5.3-flash; formatDateTimeInstant: glm-5.4 (ZCode)
 * Related: GLOSSARY.md, src/client/types.ts,
 *   src/client/components/ModerationNote.tsx (formatDateTimeInstant),
 *   tests/client/moderationContent.test.tsx
 *
 * All claim/part dates are ISO yyyy-mm-dd and every calendar date is a
 * BANGKOK date (UTC+7), whatever time zone the device is set to: "today" for
 * a date input's max, the days a part has been waited for, and how a date is
 * displayed. Formatting uses the UTC zone on an offset date, so a phone set
 * abroad never shifts a claim date by a day.
 *
 * Display language: Thai shows the Buddhist-Era year (2569); English shows
 * the Gregorian year (2026) and English units. The app default is Thai, so
 * callers that pass no language keep the Thai form.
 *
 * Two kinds of input, two formatters (do not mix them up):
 * - formatDate: a CALENDAR date (yyyy-mm-dd) — see above.
 * - formatDateTimeInstant: a stored INSTANT (the moderation log's createdAt,
 *   an ISO UTC timestamp) — shown as the Bangkok wall-clock date + time it
 *   happened at, so a few minutes after Bangkok midnight is today, not the
 *   UTC yesterday.
 */

import { bangkokDateISO, bangkokDayNumber, bangkokMidnight, BANGKOK_OFFSET_MS } from '../shared/clock'

const DAY_MS = 86_400_000

/**
 * Parse `yyyy-mm-dd` (or a full ISO timestamp) to BANGKOK midnight of that
 * date; null when absent/unparseable. The result is only meaningful to the
 * helpers in this file and in shared/clock.ts (never to local getters).
 */
export function parseISODate(value: string | null | undefined): Date | null {
  if (!value) return null
  return bangkokMidnight(value)
}

/** Today as yyyy-mm-dd in BANGKOK time (the max of date inputs, the "now" of waits). */
export function todayISO(): string {
  return bangkokDateISO(new Date())
}

/**
 * Whole CALENDAR days (Bangkok calendar) from a to b; b later gives a
 * positive number. Both operands are reduced to their Bangkok calendar date
 * first, so a live clock (`new Date()`) means "today", not "today at 15:32" —
 * rounding the raw distance from midnight once counted a wait opened this
 * morning as 1 day every afternoon.
 */
export function daysBetween(a: Date, b: Date): number {
  return bangkokDayNumber(b) - bangkokDayNumber(a)
}

export type DateLang = 'th' | 'en'

// timeZone UTC on an offset date: the displayed day is the claim's own day,
// never shifted by the device's zone.
const dateFmtTh = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const dateFmtEn = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

/** Thai `15 พ.ย. 2568` or English `15 Nov 2025`; em dash when absent. */
export function formatDate(value: string | null | undefined, lang: DateLang = 'th'): string {
  const d = parseISODate(value)
  if (!d) return '—'
  // parseISODate returns Bangkok midnight (previous day 17:00 UTC); add the
  // offset back so the UTC formatter shows the right calendar day.
  const asUtcDay = new Date(d.getTime() + BANGKOK_OFFSET_MS)
  return (lang === 'en' ? dateFmtEn : dateFmtTh).format(asUtcDay)
}

// Instants are formatted IN the Bangkok zone: the displayed day is the day
// the action happened on in Bangkok, whatever the device's zone.
const instantFmtTh = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Bangkok',
})
const instantFmtEn = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Bangkok',
})

/**
 * An ISO INSTANT (e.g. a moderation log's createdAt) as the Bangkok
 * wall-clock date + 24h time: Thai `1 ธ.ค. 2569 01:00` (Buddhist year),
 * English `1 Dec 2026, 01:00`. `2026-11-30T18:00:00Z` is 1 Dec, 01:00 in
 * Bangkok. Em dash when absent or unparseable. Never shifts with the
 * device's zone.
 */
export function formatDateTimeInstant(
  value: string | null | undefined,
  lang: DateLang = 'th',
): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return (lang === 'en' ? instantFmtEn : instantFmtTh).format(d)
}

/** Thai `12 วัน` or English `12 days`; em dash when there is no duration. */
export function formatDays(days: number | null | undefined, lang: DateLang = 'th'): string {
  if (days === null || days === undefined || Number.isNaN(days)) return '—'
  const n = Math.round(days)
  if (lang === 'en') return n === 1 ? '1 day' : `${n} days`
  return `${n} วัน`
}

/** How long a still-waiting part has been waited for: Thai `รอมาแล้ว 12 วัน`. */
export function formatWaiting(days: number | null | undefined, lang: DateLang = 'th'): string {
  return lang === 'en' ? `waiting ${formatDays(days, lang)}` : `รอมาแล้ว ${formatDays(days, lang)}`
}

/**
 * Wait-clock start for one part (GLOSSARY "Part wait"): the part's own order
 * date when the owner gave one, otherwise the claim's start date. Tesla's
 * claim screen shows no per-part order date, so the claim start is the clock
 * for nearly every part.
 */
export function partWaitStart(
  part: { orderedDate: string | null | undefined },
  submittedDate: string | null | undefined,
): Date | null {
  return parseISODate(part.orderedDate || submittedDate)
}

/**
 * Part wait (GLOSSARY): wait-clock start → actual arrival. Null until the
 * part has arrived — a wait is never measured against "now".
 */
export function partWaitDays(
  part: { orderedDate: string | null; arrivedDate: string | null },
  submittedDate?: string | null,
): number | null {
  const start = partWaitStart(part, submittedDate)
  const arrived = parseISODate(part.arrivedDate)
  if (!start || !arrived) return null
  return Math.max(0, daysBetween(start, arrived))
}

/**
 * Days a STILL-WAITING part has been waited for, up to `today`. Null once
 * the part has arrived. This is a running figure, not a completed wait.
 */
export function partWaitingDays(
  part: { orderedDate: string | null; arrivedDate: string | null },
  submittedDate: string | null | undefined,
  today: Date = new Date(),
): number | null {
  if (part.arrivedDate) return null
  const start = partWaitStart(part, submittedDate)
  if (!start) return null
  return Math.max(0, daysBetween(start, today))
}

/** Whole days from ISO date `a` to ISO date `b`; null when either is absent. */
export function isoDaysBetween(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const from = parseISODate(a)
  const to = parseISODate(b)
  if (!from || !to) return null
  return daysBetween(from, to)
}

/** Repair duration (GLOSSARY): claim start to repair completion, both known. */
export function repairDays(claim: {
  submittedDate: string | null
  completedDate: string | null
}): number | null {
  const submitted = parseISODate(claim.submittedDate)
  const completed = parseISODate(claim.completedDate)
  if (!submitted || !completed) return null
  return Math.max(0, daysBetween(submitted, completed))
}

/** Ongoing claim (GLOSSARY): no recorded repair completion date. */
export function isOngoing(claim: {
  completedDate: string | null
}): boolean {
  return claim.completedDate === null || claim.completedDate === ''
}

/** Days elapsed since an ISO date up to today (>= 0); null when the date is absent. */
export function daysSince(value: string | null | undefined, now: Date = new Date()): number | null {
  const d = parseISODate(value)
  if (!d) return null
  return Math.max(0, daysBetween(d, now))
}
