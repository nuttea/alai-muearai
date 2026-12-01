/**
 * Demo aggregation tests (hand-built fixtures): median gating at n >= 5,
 * "unknown dates are never zeroed", distinct-claim vs part-instance counts,
 * ranking order and stability, ongoing/completed split.
 *
 * Tags: tests, demo, stats, median, privacy-threshold
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/demo/aggregate.ts, src/client/demo/syntheticData.ts,
 *          tests/worker/stats.test.ts (production rules mirror)
 */

import { describe, expect, it } from 'vitest'
import {
  DEMO_MIN_SAMPLE,
  aggregateDemoCases,
  medianOf,
  type DemoAggregate,
  type DemoPartRankRow,
} from '../../../src/client/demo/aggregate'
import type { DemoCase, DemoPart } from '../../../src/client/demo/syntheticData'

function part(partId: string, orderedDate: string | null, arrivedDate: string | null): DemoPart {
  return { partId, orderedDate, arrivedDate }
}

function claim(partial: Partial<DemoCase> & { id: string }): DemoCase {
  return {
    model: 'model3',
    reasonId: 'accident-collision',
    provinceId: 'bangkok',
    submittedDate: '2026-01-01',
    completedDate: null,
    parts: [],
    ...partial,
  }
}

describe('medianOf', () => {
  it('returns null for an empty sample', () => {
    expect(medianOf([])).toBeNull()
  })

  it('takes the middle value for odd samples', () => {
    expect(medianOf([30, 10, 20])).toBe(20)
    expect(medianOf([9])).toBe(9)
  })

  it('averages the two middle values (rounded) for even samples', () => {
    expect(medianOf([10, 20, 30, 40])).toBe(25)
    expect(medianOf([10, 21])).toBe(16) // (10+21)/2 = 15.5 → 16, mirroring the worker
  })
})

describe('aggregateDemoCases — median gating (n >= 5)', () => {
  it('withholds medians when the sample is under the threshold', () => {
    // 4 completed claims → repair median must stay null even though values exist.
    const cases = Array.from({ length: 4 }, (_, i) =>
      claim({
        id: `c${i}`,
        completedDate: `2026-02-0${i + 1}`,
      }),
    )
    const agg = aggregateDemoCases(cases)
    expect(agg.completedClaims).toBe(4)
    expect(agg.medianRepairDays).toBeNull()
    expect(agg.medianRepairSample).toBe(4)
    expect(agg.hasPublishedMedians).toBe(false)
  })

  it('publishes the median exactly at the threshold (n = 5)', () => {
    const cases = Array.from({ length: 5 }, (_, i) =>
      claim({ id: `c${i}`, completedDate: `2026-02-1${i}` }),
    )
    const agg = aggregateDemoCases(cases)
    expect(DEMO_MIN_SAMPLE).toBe(5)
    expect(agg.medianRepairDays).not.toBeNull()
    expect(agg.medianRepairSample).toBe(5)
    expect(agg.hasPublishedMedians).toBe(true)
  })

  it('computes the correct odd-sample repair median', () => {
    // 5 completions with durations 4, 8, 12, 16, 24 days → median 12.
    const durations = [4, 24, 8, 16, 12]
    const cases = durations.map((d, i) =>
      claim({
        id: `r${i}`,
        submittedDate: '2026-01-01',
        completedDate: `2026-01-${String(1 + d).padStart(2, '0')}`,
      }),
    )
    expect(aggregateDemoCases(cases).medianRepairDays).toBe(12)
  })

  it('gates per-part median waits at n >= 5 too', () => {
    const waiters = (n: number, id: string) =>
      Array.from({ length: n }, (_, i) =>
        claim({
          id: `${id}-${i}`,
          parts: [part('bumper', '2026-01-01', `2026-01-${String(11 + (i % 9)).padStart(2, '0')}`)],
        }),
      )
    const under = aggregateDemoCases(waiters(DEMO_MIN_SAMPLE - 1, 'u'))
    const bumperUnder = under.partRanks.find((r) => r.partId === 'bumper') as DemoPartRankRow
    expect(bumperUnder.waitSamples).toBe(DEMO_MIN_SAMPLE - 1)
    expect(bumperUnder.medianWaitDays).toBeNull()

    const at = aggregateDemoCases(waiters(DEMO_MIN_SAMPLE, 'a'))
    const bumperAt = at.partRanks.find((r) => r.partId === 'bumper') as DemoPartRankRow
    expect(bumperAt.waitSamples).toBe(DEMO_MIN_SAMPLE)
    expect(bumperAt.medianWaitDays).not.toBeNull()
  })
})

describe('aggregateDemoCases — unknown dates are never zeroed', () => {
  it('counts part wait only when BOTH order and arrival dates are known', () => {
    const cases = [
      claim({ id: 'a', parts: [part('bumper', null, '2026-02-01')] }), // arrival-only: excluded
      claim({ id: 'b', parts: [part('bumper', '2026-01-01', null)] }), // order-only: excluded
      claim({ id: 'c', parts: [part('bumper', null, null)] }), // nothing known
      claim({ id: 'd', parts: [part('bumper', '2026-01-10', '2026-01-20')] }), // wait = 10
      claim({ id: 'e', parts: [part('bumper', '2026-01-01', '2026-01-16')] }), // wait = 15
      claim({ id: 'f', parts: [part('bumper', '2026-01-05', '2026-01-20')] }), // wait = 15
      claim({ id: 'g', parts: [part('bumper', '2026-01-02', '2026-01-19')] }), // wait = 17
      claim({ id: 'h', parts: [part('bumper', '2026-01-03', '2026-01-18')] }), // wait = 15
    ]
    const agg = aggregateDemoCases(cases)
    const bumper = agg.partRanks.find((r) => r.partId === 'bumper') as DemoPartRankRow
    expect(bumper.claims).toBe(8) // distinct claims
    expect(bumper.ordered).toBe(6) // arrival-only (a) + the five both-known
    expect(bumper.arrived).toBe(6) // order-only (b) + the five both-known
    expect(bumper.waitSamples).toBe(5) // only both-known
    expect(agg.medianPartWaitDays).toBe(15)
    expect(agg.partsOrdered).toBe(6)
    expect(agg.partsArrived).toBe(6)
  })
})

describe('aggregateDemoCases — rankings', () => {
  it('ranks parts by distinct claims, breaking ties by part id', () => {
    const cases = [
      claim({ id: 'a', parts: [part('windshield', null, null), part('bumper', null, null)] }),
      claim({ id: 'b', parts: [part('windshield', null, null)] }),
      claim({ id: 'c', parts: [part('windshield', null, null)] }),
      claim({ id: 'd', parts: [part('lights', null, null)] }),
    ]
    const agg = aggregateDemoCases(cases)
    expect(agg.partRanks.map((r) => r.partId)).toEqual(['windshield', 'bumper', 'lights'])
    expect(agg.partRanks[0].claims).toBe(3)
  })

  it('counts a claim once per part id even when the id repeats across claims', () => {
    const cases = [
      claim({ id: 'a', parts: [part('bumper', null, null), part('bumper', null, null)] }),
      claim({ id: 'b', parts: [part('bumper', null, null)] }),
    ]
    const agg = aggregateDemoCases(cases)
    const bumper = agg.partRanks.find((r) => r.partId === 'bumper') as DemoPartRankRow
    expect(bumper.claims).toBe(2) // distinct claims, not part instances
  })

  it('ranks reasons by claim count descending', () => {
    const cases = [
      ...Array.from({ length: 6 }, (_, i) => claim({ id: `g${i}`, reasonId: 'glass-damage' })),
      ...Array.from({ length: 9 }, (_, i) => claim({ id: `v${i}`, reasonId: 'vandalism' })),
      ...Array.from({ length: 2 }, (_, i) => claim({ id: `w${i}`, reasonId: 'water-damage' })),
    ]
    const agg = aggregateDemoCases(cases)
    expect(agg.reasonRanks.map((r) => r.reasonId)).toEqual(['vandalism', 'glass-damage', 'water-damage'])
    expect(agg.reasonRanks[0].claims).toBe(9)
  })
})

describe('aggregateDemoCases — totals', () => {
  it('splits ongoing vs completed and they sum to the total', () => {
    const cases = [
      claim({ id: 'a', completedDate: '2026-02-01' }),
      claim({ id: 'b', completedDate: '2026-03-01' }),
      claim({ id: 'c', completedDate: null }),
      claim({ id: 'd', completedDate: null }),
      claim({ id: 'e', completedDate: null }),
    ]
    const agg: DemoAggregate = aggregateDemoCases(cases)
    expect(agg.casesTotal).toBe(5)
    expect(agg.completedClaims).toBe(2)
    expect(agg.ongoingClaims).toBe(3)
    expect(agg.completedClaims + agg.ongoingClaims).toBe(agg.casesTotal)
  })
})
