/**
 * Bangkok time — the ONE clock the app uses for anything calendar-shaped.
 *
 * Every owner, part and repair in this product is in Thailand, so "today" is
 * always the calendar date in Bangkok (UTC+7), whatever clock the server or
 * the device is set to:
 *  - the Worker runs in UTC, where the date is behind Bangkok from midnight
 *    to 07:00 every day;
 *  - a visitor's phone set to another time zone must still see Bangkok's
 *    "today" in a date input's max, and count waits in Bangkok days.
 *
 * Timestamps (when something happened) stay UTC instants; only calendar
 * dates come from here.
 *
 * Tags: time, timezone, bangkok, calendar, dates
 * Model: glm-5.4 (ZCode)
 * Related: src/client/dates.ts, src/worker/stats/aggregate.ts, e2e/fixtures.ts
 */

/** UTC+7. Thailand has no daylight saving. */
export const BANGKOK_OFFSET_MS = 7 * 3_600_000;

/** `yyyy-mm-dd` of the given instant in Bangkok. */
export function bangkokDateISO(now: Date = new Date()): string {
  const t = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  const mm = String(t.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(t.getUTCDate()).padStart(2, "0");
  return `${t.getUTCFullYear()}-${mm}-${dd}`;
}

/**
 * The instant of Bangkok midnight of a calendar date — as a Date whose UTC
 * fields show the PREVIOUS day 17:00. Use it with the helpers here or with
 * `timeZone: "UTC"` formatting after adding the offset; never with local
 * getters.
 */
export function bangkokMidnight(dateISO: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateISO);
  if (!m) return null;
  const utcMidnight = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(utcMidnight - BANGKOK_OFFSET_MS);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * A calendar date as a plain day number (days since the epoch, Bangkok
 * calendar), for whole-day arithmetic. Accepts Bangkok-midnight Dates from
 * `bangkokMidnight` and live clocks alike.
 */
export function bangkokDayNumber(d: Date): number {
  const t = new Date(d.getTime() + BANGKOK_OFFSET_MS);
  return Math.floor(
    Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) / 86_400_000,
  );
}

/** A Date whose Bangkok clock reads the given wall time (for tests). */
export function atBangkok(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - BANGKOK_OFFSET_MS);
}
