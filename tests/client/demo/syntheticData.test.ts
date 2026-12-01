/**
 * Synthetic demo dataset tests: determinism, domain validity, coverage and
 * demo-readiness (enough samples that every published median has n >= 5).
 * The generator must stay pure — no network, no Date.now(), no Math.random().
 *
 * Tags: tests, demo, synthetic, deterministic
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/demo/syntheticData.ts, src/client/demo/aggregate.ts
 */

import { describe, expect, it } from 'vitest'
import type { ModelId } from '../../../src/client/types'
import {
  DEMO_CASE_COUNT,
  DEMO_MODELS,
  DEMO_PARTS,
  DEMO_REASONS,
  DEFAULT_DEMO_SEED,
  demoLabel,
  generateSyntheticCases,
} from '../../../src/client/demo/syntheticData'
import { aggregateDemoCases } from '../../../src/client/demo/aggregate'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MODEL_IDS: ModelId[] = DEMO_MODELS.map((m) => m.id as ModelId)
const REASON_IDS = DEMO_REASONS.map((r) => r.id)
const PART_IDS = DEMO_PARTS.map((p) => p.id)

describe('generateSyntheticCases — determinism', () => {
  it('returns identical output for the same seed', () => {
    const a = generateSyntheticCases(DEFAULT_DEMO_SEED)
    const b = generateSyntheticCases(DEFAULT_DEMO_SEED)
    expect(a).toEqual(b)
  })

  it('uses a different seed to produce a different dataset', () => {
    const a = generateSyntheticCases(DEFAULT_DEMO_SEED)
    const b = generateSyntheticCases(DEFAULT_DEMO_SEED + 1)
    expect(a).not.toEqual(b)
    // Different seeds still yield the same shape guarantees.
    expect(b).toHaveLength(DEMO_CASE_COUNT)
  })

  it('keeps every case id unique', () => {
    const ids = generateSyntheticCases().map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('generateSyntheticCases — domain validity', () => {
  const cases = generateSyntheticCases()

  it('always provides at least one part per case', () => {
    for (const c of cases) expect(c.parts.length).toBeGreaterThanOrEqual(1)
  })

  it('uses only known model/reason/part/province ids from the mirrored tables', () => {
    for (const c of cases) {
      expect(MODEL_IDS).toContain(c.model)
      expect(REASON_IDS).toContain(c.reasonId)
      expect(c.provinceId).toMatch(/^[a-z-]+$/)
      for (const p of c.parts) expect(PART_IDS).toContain(p.partId)
    }
  })

  it('formats every date as YYYY-MM-DD and never dates the future', () => {
    const AS_OF = '2026-11-15'
    for (const c of cases) {
      expect(ISO_DATE.test(c.submittedDate)).toBe(true)
      expect(c.submittedDate <= AS_OF).toBe(true)
      if (c.completedDate !== null) {
        expect(ISO_DATE.test(c.completedDate)).toBe(true)
        expect(c.completedDate >= c.submittedDate).toBe(true)
        expect(c.completedDate <= AS_OF).toBe(true)
      }
      for (const p of c.parts) {
        if (p.orderedDate !== null) {
          expect(ISO_DATE.test(p.orderedDate)).toBe(true)
          expect(p.orderedDate >= c.submittedDate).toBe(true)
        }
        if (p.arrivedDate !== null) {
          expect(ISO_DATE.test(p.arrivedDate)).toBe(true)
          expect(p.arrivedDate <= AS_OF).toBe(true)
          if (p.orderedDate !== null) expect(p.arrivedDate >= p.orderedDate).toBe(true)
        }
      }
    }
  })

  it('includes parts whose order date is unknown and parts whose arrival is unknown', () => {
    const parts = cases.flatMap((c) => c.parts)
    expect(parts.some((p) => p.orderedDate === null)).toBe(true)
    expect(parts.some((p) => p.arrivedDate === null)).toBe(true)
    // And the aggregate rule "unknown is not zeroed" has real material: both
    // dates known on a meaningful number of parts.
    expect(parts.filter((p) => p.orderedDate !== null && p.arrivedDate !== null).length).toBeGreaterThanOrEqual(20)
  })
})

describe('generateSyntheticCases — variety guarantees', () => {
  const cases = generateSyntheticCases()

  it('covers every Tesla model id', () => {
    const present = new Set(cases.map((c) => c.model))
    for (const id of MODEL_IDS) expect(present.has(id)).toBe(true)
  })

  it('covers every repair reason id', () => {
    const present = new Set(cases.map((c) => c.reasonId))
    for (const id of REASON_IDS) expect(present.has(id)).toBe(true)
  })

  it('covers every part id somewhere in the dataset', () => {
    const present = new Set(cases.flatMap((c) => c.parts.map((p) => p.partId)))
    for (const id of PART_IDS) expect(present.has(id)).toBe(true)
  })

  it('mixes ongoing and completed claims (both >= 20% of the set)', () => {
    const agg = aggregateDemoCases(cases)
    expect(agg.casesTotal).toBe(DEMO_CASE_COUNT)
    expect(agg.completedClaims).toBeGreaterThanOrEqual(Math.round(DEMO_CASE_COUNT * 0.2))
    expect(agg.ongoingClaims).toBeGreaterThanOrEqual(Math.round(DEMO_CASE_COUNT * 0.2))
    expect(agg.completedClaims + agg.ongoingClaims).toBe(agg.casesTotal)
  })
})

describe('demo readiness', () => {
  it('ships enough volume that both overall medians clear n >= 5', () => {
    const agg = aggregateDemoCases(generateSyntheticCases())
    expect(agg.medianPartWaitDays).not.toBeNull()
    expect(agg.medianPartWaitSample).toBeGreaterThanOrEqual(5)
    expect(agg.medianRepairDays).not.toBeNull()
    expect(agg.medianRepairSample).toBeGreaterThanOrEqual(5)
    expect(agg.hasPublishedMedians).toBe(true)
  })

  it('offers a multi-row part ranking and reason ranking', () => {
    const agg = aggregateDemoCases(generateSyntheticCases())
    expect(agg.partRanks.length).toBeGreaterThanOrEqual(6)
    expect(agg.reasonRanks.length).toBe(REASON_IDS.length)
    expect(agg.partRanks[0].claims).toBeGreaterThan(agg.partRanks[agg.partRanks.length - 1].claims)
  })
})

describe('demoLabel', () => {
  it('returns the Thai label, the English label, and falls back to the id', () => {
    expect(demoLabel(DEMO_PARTS, 'bumper', 'th')).toBe('กันชน')
    expect(demoLabel(DEMO_PARTS, 'bumper', 'en')).toBe('Bumper')
    expect(demoLabel(DEMO_PARTS, 'nope', 'th')).toBe('nope')
  })
})
