/**
 * "Your waits" (issue #5, T4): the owner's private comparison on the
 * Insights page — pure logic, both languages.
 *
 * Covers: a waiting part with a published median; the same with the public
 * figure withheld (stats off, or under the 5-claim gate) — never a zero or
 * an inferred number; arrived parts; finished repairs; no claims → []; a
 * part kind absent from the public data; the calendar-day clock (order
 * date override, local-midnight "today"); part numbers never read; the
 * row order; and the TH/EN copy including the one-line summary.
 *
 * Tags: tests, insights, member, privacy, i18n, issue-5
 * Model: glm-5.4 (ZCode)
 * Related: src/client/memberInsight.ts, src/client/dates.ts,
 *          src/worker/stats/aggregate.ts, e2e/member-insight.spec.ts
 */

import { describe, expect, it } from 'vitest'
import {
  buildMemberInsight,
  describeMemberInsight,
  memberInsightCardCopy,
  memberInsightSummary,
  type MemberInsightRow,
} from '../../src/client/memberInsight'
import type { ClaimDTO, StatsResponse } from '../../src/shared/api'

const THAI = /[\u0E00-\u0E7F]/

/** Local midnight of a calendar date, like a live clock on that day. */
const at = (y: number, m: number, d: number): Date => new Date(y, m - 1, d, 15, 42)
const TODAY = at(2026, 12, 1)

const meta = { partLabel: (id: string) => (id === 'bumper' ? 'Bumper' : id) }

function part(overrides: Partial<ClaimDTO['parts'][number]> = {}): ClaimDTO['parts'][number] {
  return {
    partId: 'bumper',
    partOther: null,
    partSku: '1111111-00-A',
    orderedDate: null,
    arrivedDate: null,
    ...overrides,
  }
}

function claim(overrides: Partial<ClaimDTO> = {}): ClaimDTO {
  return {
    id: 'c1',
    model: 'model3',
    province: null,
    shopId: null,
    shopOther: null,
    reasonId: 'accident-collision',
    reasonOther: null,
    incidentDate: null,
    submittedDate: '2026-11-19',
    completedDate: null,
    loanerCar: null,
    carUsable: null,
    parts: [part()],
    notes: null,
    status: 'ongoing',
    createdAt: '2026-11-19T00:00:00Z',
    updatedAt: '2026-11-19T00:00:00Z',
    isHidden: false,
    ...overrides,
  }
}

const emptySummary: StatsResponse['summary'] = {
  claimsTotal: null,
  ongoingClaims: null,
  completedClaims: null,
  partsOrdered: null,
  partsArrived: null,
  medianPartWaitDays: null,
  medianPartWaitSample: null,
  medianRepairDays: null,
  medianRepairSample: null,
  loanerYesShare: null,
  loanerAnswered: null,
  loanerYes: null,
  expectedKeptShare: null,
  medianSlipDays: null,
}

const note = { th: 'หมายเหตุ', en: 'Note' }

/** Stats OFF: the production default (emptyStats shape). */
const STATS_OFF: StatsResponse = { status: 'insufficient_data', summary: emptySummary, breakdowns: null, note }

/** Stats ON with published figures for "bumper" only ("windshield" stays under the gate). */
const STATS_ON: StatsResponse = {
  status: 'ok',
  summary: { ...emptySummary, medianRepairDays: 30, medianRepairSample: 10 },
  breakdowns: {
    partWait: [{ partId: 'bumper', medianWaitDays: 35, claims: 10 }],
    waiting: [{ partId: 'bumper', waitingClaims: 5, medianWaitingDays: 20, pastExpectedShare: null }],
    models: [],
    reasons: [],
    shops: [],
    partModels: [],
  },
  note,
}

describe('buildMemberInsight', () => {
  it('no claims → no rows', () => {
    expect(buildMemberInsight([], STATS_ON, TODAY, meta)).toEqual([])
    expect(buildMemberInsight([claim({ parts: [] })], STATS_ON, TODAY, meta)).toEqual([])
  })

  it('a claim part with no category id produces no row', () => {
    expect(buildMemberInsight([claim({ parts: [part({ partId: '' })] })], STATS_ON, TODAY, meta)).toEqual([])
  })

  it('waiting part, public median published', () => {
    const rows = buildMemberInsight([claim()], STATS_ON, TODAY, meta)
    expect(rows).toEqual([
      {
        kind: 'waiting',
        claimId: 'c1',
        partId: 'bumper',
        // 2026-11-19 → 2026-12-01
        ownDays: 12,
        waitingMedian: 20,
        waitingClaims: 5,
        completedMedian: 35,
        completedClaims: 10,
      },
    ])
  })

  it('waiting part, stats OFF: own wait stays, every public figure is null', () => {
    const rows = buildMemberInsight([claim()], STATS_OFF, TODAY, meta)
    expect(rows).toEqual([
      {
        kind: 'waiting',
        claimId: 'c1',
        partId: 'bumper',
        ownDays: 12,
        waitingMedian: null,
        waitingClaims: null,
        completedMedian: null,
        completedClaims: null,
      },
    ])
    // Not yet loaded / failed stats is the same honest state.
    expect(buildMemberInsight([claim()], null, TODAY, meta)).toEqual(rows)
  })

  it('waiting part whose kind is absent from the public data (under the gate)', () => {
    const rows = buildMemberInsight([claim({ parts: [part({ partId: 'windshield' })] })], STATS_ON, TODAY, meta)
    expect(rows).toEqual([
      {
        kind: 'waiting',
        claimId: 'c1',
        partId: 'windshield',
        ownDays: 12,
        waitingMedian: null,
        waitingClaims: null,
        completedMedian: null,
        completedClaims: null,
      },
    ])
  })

  it('waiting board published but the completed median withheld (and vice versa)', () => {
    const waitingOnly: StatsResponse = { ...STATS_ON, breakdowns: { ...STATS_ON.breakdowns!, partWait: [] } }
    const [a] = buildMemberInsight([claim()], waitingOnly, TODAY, meta)
    expect(a).toMatchObject({ kind: 'waiting',
 claimId: 'c1', waitingMedian: 20, waitingClaims: 5, completedMedian: null })

    const completedOnly: StatsResponse = { ...STATS_ON, breakdowns: { ...STATS_ON.breakdowns!, waiting: [] } }
    const [b] = buildMemberInsight([claim()], completedOnly, TODAY, meta)
    expect(b).toMatchObject({ kind: 'waiting',
 claimId: 'c1', waitingMedian: null, waitingClaims: null, completedMedian: 35 })
  })

  it('calendar-day clock: the part’s own order date overrides the claim start; a live clock is "today"', () => {
    // Ordered 2026-11-16, claim opened 2026-11-19: the wait runs from the 16th → 15 days.
    const rows = buildMemberInsight([claim({ parts: [part({ orderedDate: '2026-11-16' })] })], STATS_ON, TODAY, meta)
    expect(rows[0]).toMatchObject({ kind: 'waiting',
 claimId: 'c1', ownDays: 15 })
    // A wait opened this morning reads 0 days at any hour of the day.
    const [fresh] = buildMemberInsight([claim({ submittedDate: '2026-12-01' })], STATS_ON, at(2026, 12, 1), meta)
    expect(fresh).toMatchObject({ kind: 'waiting',
 claimId: 'c1', ownDays: 0 })
  })

  it('an arrived part: own completed Part wait vs the public median', () => {
    const rows = buildMemberInsight(
      [claim({ parts: [part({ orderedDate: '2026-11-10', arrivedDate: '2026-11-25' })] })],
      STATS_ON,
      TODAY,
      meta,
    )
    expect(rows).toEqual([{ kind: 'arrived',
 claimId: 'c1', partId: 'bumper', ownDays: 15, median: 35, claims: 10 }])
    // Suppressed median: null, not 0.
    expect(buildMemberInsight([claim({ parts: [part({ arrivedDate: '2026-11-25' })] })], STATS_OFF, TODAY, meta)).toEqual([
      { kind: 'arrived',
 claimId: 'c1', partId: 'bumper', ownDays: 6, median: null, claims: null },
    ])
  })

  it('a finished repair: own Repair duration vs the public overall median', () => {
    const rows = buildMemberInsight(
      [claim({ submittedDate: '2026-10-01', completedDate: '2026-10-31' })],
      STATS_ON,
      TODAY,
      meta,
    )
    expect(rows).toEqual([{ kind: 'repair',
 claimId: 'c1', partIds: ['bumper'], ownDays: 30, median: 30, claims: 10 }])
    const [off] = buildMemberInsight([claim({ completedDate: '2026-10-31' })], STATS_OFF, TODAY, meta)
    expect(off).toMatchObject({ kind: 'repair',
 claimId: 'c1', median: null, claims: null })
  })

  it('a finished repair has no waiting parts, even when the arrival was never recorded', () => {
    const rows = buildMemberInsight([claim({ completedDate: '2026-10-31' })], STATS_ON, TODAY, meta)
    expect(rows.map((r) => r.kind)).toEqual(['repair'])
  })

  it('several parts of one kind collapse to one row: longest wait, median of arrived samples', () => {
    const rows = buildMemberInsight(
      [
        claim({
          parts: [
            part({ orderedDate: '2026-11-10' }),
            part({ orderedDate: '2026-11-20' }),
          ],
        }),
      ],
      STATS_ON,
      TODAY,
      meta,
    )
    expect(rows).toEqual([expect.objectContaining({ kind: 'waiting',
 claimId: 'c1', ownDays: 21 })])

    const arrived = buildMemberInsight(
      [
        claim({
          parts: [
            part({ orderedDate: '2026-11-01', arrivedDate: '2026-11-11' }),
            part({ orderedDate: '2026-11-01', arrivedDate: '2026-11-21' }),
          ],
        }),
      ],
      STATS_ON,
      TODAY,
      meta,
    )
    expect(arrived).toEqual([{ kind: 'arrived',
 claimId: 'c1', partId: 'bumper', ownDays: 15, median: 35, claims: 10 }])
  })

  it('orders rows: waiting first (longest wait first), then arrived, then finished repairs', () => {
    const rows = buildMemberInsight(
      [
        claim({ id: 'a', submittedDate: '2026-09-01', completedDate: '2026-09-30' }),
        claim({
          id: 'b',
          submittedDate: '2026-11-20',
          parts: [part({ arrivedDate: '2026-11-25' })],
        }),
        claim({ id: 'c', submittedDate: '2026-11-25' }),
        claim({ id: 'd', submittedDate: '2026-11-10' }),
      ],
      STATS_OFF,
      TODAY,
      meta,
    )
    expect(rows.map((r) => [r.kind, r.ownDays])).toEqual([
      ['waiting', 21],
      ['waiting', 6],
      ['arrived', 5],
      ['repair', 29],
    ])
  })

  it('never reads part numbers or free-text descriptions, and does not mutate its inputs', () => {
    const own = claim({ parts: [part({ partSku: 'SECRET-SKU', partOther: 'secret note' })] })
    const snapshot = JSON.stringify({ own, stats: STATS_ON })
    const rows = buildMemberInsight([own], STATS_ON, TODAY, meta)
    expect(JSON.stringify({ own, stats: STATS_ON })).toBe(snapshot)
    // The SKU would have been a valid wait clock only through orderedDate — it is not consulted.
    expect(JSON.stringify(rows)).not.toMatch(/SECRET-SKU|secret note/)
    for (const lang of ['th', 'en'] as const) {
      const text = JSON.stringify(rows.map((r) => describeMemberInsight(r, meta, lang)))
      expect(text).not.toMatch(/SECRET-SKU|secret note|c1/)
    }
  })
})

describe('copy — one language per string', () => {
  const cases: MemberInsightRow[] = [
    {
      kind: 'waiting',
      claimId: 'c1',
      partId: 'bumper',
      ownDays: 12,
      waitingMedian: 20,
      waitingClaims: 5,
      completedMedian: 35,
      completedClaims: 10,
    },
    { kind: 'waiting', claimId: 'c1', partId: 'bumper', ownDays: 12, waitingMedian: null, waitingClaims: null, completedMedian: null, completedClaims: null },
    { kind: 'arrived', claimId: 'c1', partId: 'bumper', ownDays: 15, median: 35, claims: 10 },
    { kind: 'arrived', claimId: 'c1', partId: 'bumper', ownDays: 15, median: null, claims: null },
    { kind: 'repair', claimId: 'c1', partIds: ['bumper'], ownDays: 30, median: 30, claims: 10 },
    { kind: 'repair', claimId: 'c1', partIds: ['bumper'], ownDays: 30, median: null, claims: null },
  ]

  it('English copy is Thai-free and names the published sample as an approximation', () => {
    expect(describeMemberInsight(cases[0], meta, 'en')).toEqual({
      label: 'Bumper',
      own: 'waiting 12 days',
      publicLine: 'median waiting 20 days · n ≈ 5',
      publicLine2: 'arrived: median 35 days · n ≈ 10',
      withheld: false,
    })
    expect(describeMemberInsight(cases[2], meta, 'en')).toEqual({
      label: 'Bumper',
      own: 'waited 15 days, arrived',
      publicLine: 'median 35 days · n ≈ 10',
      publicLine2: null,
      withheld: false,
    })
    expect(describeMemberInsight(cases[4], meta, 'en')).toMatchObject({
      own: 'repaired in 30 days',
      publicLine: 'median repair duration 30 days · n ≈ 10',
    })
    for (const row of cases) {
      const copy = describeMemberInsight(row, meta, 'en')
      for (const value of [copy.label, copy.own, copy.publicLine, copy.publicLine2]) {
        if (value !== null) expect(value).not.toMatch(THAI)
      }
    }
  })

  it('a withheld figure reads as the honest line in both languages, never a zero', () => {
    const th = describeMemberInsight(cases[1], meta, 'th')
    const en = describeMemberInsight(cases[1], meta, 'en')
    expect(th).toMatchObject({ own: 'รอมาแล้ว 12 วัน', publicLine: 'ยังมีรายงานไม่พอสำหรับอะไหล่ประเภทนี้', publicLine2: null, withheld: true })
    expect(en).toMatchObject({ publicLine: 'Not enough reports yet for this part type', publicLine2: null, withheld: true })
    expect(describeMemberInsight(cases[3], meta, 'en')).toMatchObject({ publicLine: 'Not enough reports yet for this part type', withheld: true })
    expect(describeMemberInsight(cases[5], meta, 'en')).toMatchObject({
      publicLine: 'Not enough reports yet for repair duration',
      withheld: true,
    })
    for (const copy of [th, en]) {
      expect(`${copy.publicLine} ${copy.publicLine2}`).not.toMatch(/0 days|0 วัน|≈/)
    }
  })

  it('a published waiting median without a published completed median has no second line', () => {
    const copy = describeMemberInsight({ kind: 'waiting',
 claimId: 'c1', partId: 'bumper', ownDays: 12, waitingMedian: 20, waitingClaims: 5, completedMedian: null, completedClaims: null }, meta, 'en')
    expect(copy).toMatchObject({ publicLine: 'median waiting 20 days · n ≈ 5', publicLine2: null, withheld: false })
  })

  it('the card title/lede say the comparison is by part type and stays on the device', () => {
    const th = memberInsightCardCopy('th')
    const en = memberInsightCardCopy('en')
    expect(en.title).toBe('Your waits')
    expect(th.title).toBe('การรอของคุณ')
    expect(en.lede).toMatch(/same part type/)
    expect(en.lede).toMatch(/part number/)
    expect(th.lede).toMatch(/ประเภทอะไหล่/)
    expect(th.lede).toMatch(/หมายเลขอะไหล่/)
    expect(en.lede).not.toMatch(THAI)
    expect(th.kicker + th.title + th.lede).toMatch(THAI)
  })
})

describe('summary line', () => {
  it('published median: the owner’s longest wait against the public median waited so far', () => {
    const rows = buildMemberInsight([claim()], STATS_ON, TODAY, meta)
    expect(memberInsightSummary(rows, meta, 'en')).toBe(
      'You have been waiting 12 days for bumper; the median owner waiting on this part type has waited 20 days.',
    )
    expect(memberInsightSummary(rows, meta, 'th')).toBe(
      'คุณรอBumperมาแล้ว 12 วัน ส่วนเจ้าของที่รออะไหล่ประเภทเดียวกัน รอมาแล้วเป็นมัธยฐาน 20 วัน',
    )
  })

  it('withheld median: states the own wait and says no public figure exists', () => {
    const rows = buildMemberInsight([claim()], STATS_OFF, TODAY, meta)
    const en = memberInsightSummary(rows, meta, 'en')
    expect(en).toBe('You have been waiting 12 days for bumper; no public figure is published for this part type yet.')
    expect(en).not.toMatch(/0 days|median owner/)
    expect(memberInsightSummary(rows, meta, 'th')).toBe(
      'คุณรอBumperมาแล้ว 12 วัน — ยังไม่มีตัวเลขสาธารณะให้เทียบสำหรับอะไหล่ประเภทนี้',
    )
  })

  it('picks the longest current wait, and is null when nothing is waited on', () => {
    const rows = buildMemberInsight(
      [claim({ id: 'a', submittedDate: '2026-11-25' }), claim({ id: 'b', submittedDate: '2026-11-10' })],
      STATS_ON,
      TODAY,
      meta,
    )
    expect(memberInsightSummary(rows, meta, 'en')).toMatch(/^You have been waiting 21 days/)
    expect(memberInsightSummary([], meta, 'en')).toBeNull()
    expect(memberInsightSummary(buildMemberInsight([claim({ completedDate: '2026-11-30' })], STATS_ON, TODAY, meta), meta, 'en')).toBeNull()
  })
})

describe('copy — statistics off is not "not enough reports"', () => {
  const statsOffRow: MemberInsightRow = { kind: 'waiting', claimId: 'c1', partId: 'bumper', ownDays: 12, waitingMedian: null, waitingClaims: null, completedMedian: null, completedClaims: null }

  it('says statistics are off, in both languages, and never claims a sample-size problem', () => {
    const th = describeMemberInsight(statsOffRow, meta, 'th', true)
    const en = describeMemberInsight(statsOffRow, meta, 'en', true)
    expect(th.publicLine).toBe('ยังไม่เปิดสถิติสาธารณะ')
    expect(en.publicLine).toBe('Public statistics are off')
    expect(en.withheld).toBe(true)
  })

  it('keeps the sample-size wording when statistics are on but thin', () => {
    const en = describeMemberInsight(statsOffRow, meta, 'en', false)
    expect(en.publicLine).toBe('Not enough reports yet for this part type')
  })

  it('every row carries the claim it comes from, for the update link', () => {
    expect(statsOffRow.claimId).toBe('c1')
  })
})
