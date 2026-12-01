/**
 * Date helpers for the wait clock (GLOSSARY "Part wait") and the part
 * status: the clock starts at a part's own order date when given, otherwise
 * at the claim start, and a part with no arrival date is WAITING — there is
 * no "not ordered" state any more.
 *
 * Tags: tests, dates, wait-clock, status
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/dates.ts, src/client/components/StatusPill.tsx, GLOSSARY.md
 */

import { describe, expect, it } from 'vitest'
import { isoDaysBetween, partWaitDays, partWaitingDays } from '../../src/client/dates'
import { partState } from '../../src/client/components/StatusPill'

const TODAY = new Date(2026, 10, 29) // 29 Nov 2026, local midnight

describe('partWaitDays (completed wait)', () => {
  it('falls back to the claim start when the part has no order date', () => {
    expect(partWaitDays({ orderedDate: null, arrivedDate: '2026-01-31' }, '2026-01-01')).toBe(30)
  })

  it("prefers the part's own order date", () => {
    expect(partWaitDays({ orderedDate: '2026-01-11', arrivedDate: '2026-01-31' }, '2026-01-01')).toBe(20)
  })

  it('is null until the part has actually arrived', () => {
    expect(partWaitDays({ orderedDate: '2026-01-11', arrivedDate: null }, '2026-01-01')).toBeNull()
  })
})

describe('partWaitingDays (running wait)', () => {
  it('counts a still-waiting part from the claim start up to today', () => {
    expect(partWaitingDays({ orderedDate: null, arrivedDate: null }, '2026-11-01', TODAY)).toBe(28)
  })

  it("uses the part's own order date when it has one", () => {
    expect(partWaitingDays({ orderedDate: '2026-11-10', arrivedDate: null }, '2026-11-01', TODAY)).toBe(19)
  })

  it('is null once the part has arrived', () => {
    expect(partWaitingDays({ orderedDate: null, arrivedDate: '2026-11-15' }, '2026-11-01', TODAY)).toBeNull()
  })
})

describe('isoDaysBetween', () => {
  it('is b minus a in whole days, and null when a date is absent', () => {
    expect(isoDaysBetween('2026-11-29', '2026-12-08')).toBe(9)
    expect(isoDaysBetween('2026-11-29', '2026-11-20')).toBe(-9)
    expect(isoDaysBetween('2026-11-29', null)).toBeNull()
  })
})

describe('partState', () => {
  it('has no "not ordered" state: no arrival date means waiting', () => {
    expect(partState({ arrivedDate: null })).toBe('waiting')
    expect(partState({ arrivedDate: '2026-11-20' })).toBe('arrived')
  })
})
