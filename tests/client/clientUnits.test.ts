/**
 * Small client units added with the mobile / return-journey pass: English
 * dates and units, the owner's claim ordering, and the recovery-key copy
 * that tells owners the key is needed on THIS device too.
 *
 * Tags: tests, dates, i18n, claims-sort, recovery-key
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/dates.ts, src/client/pages/ClaimsPage.tsx,
 *          src/client/components/RecoveryKeyPanel.tsx
 */

import { describe, expect, it } from 'vitest'
import {
  daysBetween,
  daysSince,
  formatDate,
  formatDays,
  formatWaiting,
  partWaitingDays,
} from '../../src/client/dates'
import { sortClaimsForOwner } from '../../src/client/pages/ClaimsPage'
import { reasonCopy } from '../../src/client/components/RecoveryKeyPanel'
import type { ClaimDTO } from '../../src/shared/api'

function claim(id: string, status: 'ongoing' | 'completed', submittedDate: string): ClaimDTO {
  return {
    id,
    model: 'model3',
    province: null,
    shopId: null,
    shopOther: null,
    reasonId: 'accident-collision',
    reasonOther: null,
    incidentDate: null,
    submittedDate,
    completedDate: status === 'completed' ? '2026-06-01' : null,
    loanerCar: null,
    carUsable: null,
    parts: [],
    notes: null,
    status,
    createdAt: submittedDate,
    updatedAt: submittedDate,
    isHidden: false,
  }
}

describe('dates follow the UI language', () => {
  it('Thai shows the Buddhist-Era year, English the Gregorian year', () => {
    expect(formatDate('2026-11-29', 'th')).toBe('29 พ.ย. 2569')
    expect(formatDate('2026-11-29', 'en')).toBe('29 Nov 2026')
    // The app default stays Thai.
    expect(formatDate('2026-11-29')).toBe('29 พ.ย. 2569')
    expect(formatDate(null, 'en')).toBe('—')
  })

  it('durations use English units in English', () => {
    expect(formatDays(12, 'en')).toBe('12 days')
    expect(formatDays(1, 'en')).toBe('1 day')
    expect(formatDays(12, 'th')).toBe('12 วัน')
    expect(formatDays(null, 'en')).toBe('—')
  })

  it('a running wait is worded in the active language', () => {
    expect(formatWaiting(19, 'th')).toBe('รอมาแล้ว 19 วัน')
    expect(formatWaiting(19, 'en')).toBe('waiting 19 days')
  })
})

describe('a running wait counts calendar days', () => {
  // Regression: the distance from local midnight to "now" was rounded, so a
  // wait opened the same morning read as 1 day every afternoon.
  const openedAt8 = new Date(2026, 10, 29, 8, 0)
  const sameDayAfternoon = new Date(2026, 10, 29, 15, 32)
  const nextMorning = new Date(2026, 10, 30, 0, 5)

  it('is 0 on the opening day at any hour', () => {
    expect(daysBetween(openedAt8, sameDayAfternoon)).toBe(0)
    expect(daysSince('2026-11-29', sameDayAfternoon)).toBe(0)
  })

  it('becomes 1 at the next midnight', () => {
    expect(daysBetween(openedAt8, nextMorning)).toBe(1)
    expect(partWaitingDays({ orderedDate: null, arrivedDate: null }, '2026-11-29', nextMorning)).toBe(1)
  })

  it('is 0 for a part opened today, checked this afternoon', () => {
    expect(partWaitingDays({ orderedDate: null, arrivedDate: null }, '2026-11-29', sameDayAfternoon)).toBe(0)
  })
})

describe("an owner's claim list puts repairs in progress first", () => {
  it('ongoing above finished, newest first inside each group', () => {
    const sorted = sortClaimsForOwner([
      claim('old-done', 'completed', '2026-01-05'),
      claim('new-done', 'completed', '2026-05-01'),
      claim('older-open', 'ongoing', '2026-03-01'),
      claim('newer-open', 'ongoing', '2026-04-01'),
    ])
    expect(sorted.map((c) => c.id)).toEqual(['newer-open', 'older-open', 'new-done', 'old-done'])
  })

  it('does not mutate the array it was given', () => {
    const input = [claim('done', 'completed', '2026-01-01'), claim('open', 'ongoing', '2026-01-02')]
    sortClaimsForOwner(input)
    expect(input.map((c) => c.id)).toEqual(['done', 'open'])
  })
})

describe('recovery-key copy', () => {
  it('tells a new owner the key is needed on this device once the sign-in expires', () => {
    const created = reasonCopy('created', 30)
    expect(created.th).toContain('จากเครื่องนี้เอง')
    expect(created.th).toContain('30 วัน')
    expect(created.en).toContain('from this one')
    expect(created.en).toContain('30 days')
  })

  it('rotation copy points at the new key', () => {
    const rotated = reasonCopy('rotated', 30)
    expect(rotated.en).toContain('use the new key below')
  })
})
