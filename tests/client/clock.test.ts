/**
 * Bangkok time is the app's one calendar clock: "today" for date inputs and
 * the statistics, day counting for waits, and display of claim dates — all
 * independent of the device's or the server's time zone.
 *
 * The CI runner is a UTC machine and this one is set to Bangkok, so the same
 * assertions run under two device zones.
 *
 * Tags: tests, time, timezone, bangkok, calendar, dates
 * Model: glm-5.4 (ZCode)
 * Related: src/shared/clock.ts, src/client/dates.ts,
 *          src/worker/stats/aggregate.ts, tests/client/clientUnits.test.ts
 */

import { describe, expect, it } from 'vitest'
import {
  atBangkok,
  bangkokDateISO,
  bangkokDayNumber,
  BANGKOK_OFFSET_MS,
} from '../../src/shared/clock'
import { daysBetween, formatDate, parseISODate, todayISO } from '../../src/client/dates'

/** An instant given in UTC. */
const utc = (iso: string) => new Date(iso)

describe('bangkokDateISO', () => {
  it('is the Bangkok calendar date, ahead of UTC from midnight to 07:00', () => {
    // 00:30 on 1 Dec in Bangkok is still 30 Nov in UTC.
    expect(bangkokDateISO(utc('2026-11-30T17:30:00Z'))).toBe('2026-12-01')
    // 06:59 Bangkok vs 07:00 Bangkok is the moment UTC catches up.
    expect(bangkokDateISO(utc('2026-11-30T23:59:59Z'))).toBe('2026-12-01')
    expect(bangkokDateISO(utc('2026-12-01T00:00:00Z'))).toBe('2026-12-01')
    expect(bangkokDateISO(utc('2026-12-01T16:59:59Z'))).toBe('2026-12-01')
    expect(bangkokDateISO(utc('2026-12-01T17:00:00Z'))).toBe('2026-12-02')
  })

  it('todayISO() is the Bangkok date of now', () => {
    expect(todayISO()).toBe(bangkokDateISO(new Date()))
  })

  it('the offset is exactly seven hours and positive', () => {
    expect(BANGKOK_OFFSET_MS).toBe(7 * 3_600_000)
  })
})

describe('atBangkok', () => {
  it('builds the instant of a Bangkok wall time', () => {
    expect(atBangkok(2026, 12, 1, 0, 30).toISOString()).toBe('2026-11-30T17:30:00.000Z')
    expect(bangkokDateISO(atBangkok(2026, 12, 1, 0, 30))).toBe('2026-12-01')
  })
})

describe('day counting is in Bangkok calendar days', () => {
  it('a wait opened this morning is 0 days old all day, whatever the device zone', () => {
    expect(daysBetween(atBangkok(2026, 11, 29, 8), atBangkok(2026, 11, 29, 15, 32))).toBe(0)
    expect(daysBetween(atBangkok(2026, 11, 29, 23, 59), atBangkok(2026, 11, 30, 0, 1))).toBe(1)
  })

  it('turns one day older at Bangkok midnight, not UTC midnight', () => {
    const opened = atBangkok(2026, 11, 29, 9)
    // 23:30 in Bangkok on the 29th (16:30 UTC): still the opening day.
    expect(daysBetween(opened, utc('2026-11-29T16:30:00Z'))).toBe(0)
    // 00:30 in Bangkok on the 30th (17:30 UTC, still the 29th in UTC): day 1.
    expect(daysBetween(opened, utc('2026-11-29T17:30:00Z'))).toBe(1)
  })

  it('counts between two claim dates whatever the device zone', () => {
    const a = parseISODate('2026-11-10')
    const b = parseISODate('2026-11-17')
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(daysBetween(a!, b!)).toBe(7)
    expect(bangkokDayNumber(a!)).toBeGreaterThan(0)
  })
})

describe('displaying a claim date', () => {
  it('shows the claim own calendar day in both languages', () => {
    expect(formatDate('2026-11-29', 'th')).toBe('29 พ.ย. 2569')
    expect(formatDate('2026-11-29', 'en')).toBe('29 Nov 2026')
    expect(formatDate('2026-12-01', 'en')).toBe('1 Dec 2026')
    expect(formatDate(null, 'en')).toBe('—')
  })
})
