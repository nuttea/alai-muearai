/**
 * Demo aggregation — client-side statistics over SYNTHETIC cases (dev only).
 *
 * Pure functions, no network, no database. The rules deliberately mirror the
 * worker's future production implementation (src/worker/stats/aggregate.ts):
 *   - medians only (never averages), via the same odd/even median rule,
 *   - a median is published only when its underlying sample has at least
 *     DEMO_MIN_SAMPLE (= 5) observations — otherwise null,
 *   - part wait = orderedDate → arrivedDate, counted only when BOTH dates
 *     are known (unknown dates are excluded, never zeroed),
 *   - repair duration = submittedDate → completedDate (completed claims only),
 *   - ongoing + completed sum to total (published together),
 *   - rankings sort by case count descending, ties broken by id for stable
 *     rendering; per-part median waits are gated at n >= 5 too.
 *
 * Unlike production, the demo HAS no anti-differencing requirement (fake
 * local data, dev-only route), so counts are shown exactly as computed.
 *
 * Tags: demo, synthetic, stats, median, privacy-threshold, pure-functions
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/demo/syntheticData.ts, src/client/demo/DemoStatsPage.tsx,
 *          src/worker/stats/aggregate.ts (mirrored rules)
 */

import type { DemoCase } from './syntheticData'

/** Privacy threshold mirrored from the production design (MIN_DISTINCT_CLAIMS). */
export const DEMO_MIN_SAMPLE = 5

export interface DemoPartRankRow {
  partId: string
  /** Distinct claims containing this part. */
  claims: number
  /** Part instances with an order date known. */
  ordered: number
  /** Part instances with an arrival date known. */
  arrived: number
  /** Part instances with BOTH dates known (the median's sample). */
  waitSamples: number
  /** Null unless waitSamples >= DEMO_MIN_SAMPLE (never faked). */
  medianWaitDays: number | null
}

export interface DemoReasonRankRow {
  reasonId: string
  claims: number
}

export interface DemoAggregate {
  casesTotal: number
  ongoingClaims: number
  completedClaims: number
  partsOrdered: number
  partsArrived: number
  medianPartWaitDays: number | null
  medianPartWaitSample: number
  medianRepairDays: number | null
  medianRepairSample: number
  /** Sorted by claims desc (tie: partId asc). */
  partRanks: DemoPartRankRow[]
  /** Sorted by claims desc (tie: reasonId asc). */
  reasonRanks: DemoReasonRankRow[]
  /** True when at least one median cleared the n >= 5 threshold. */
  hasPublishedMedians: boolean
}

/** Same median rule as src/worker/stats/aggregate.ts. */
export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

function gatedMedian(values: readonly number[]): { median: number | null; sample: number } {
  return { median: values.length >= DEMO_MIN_SAMPLE ? medianOf(values) : null, sample: values.length }
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000)
}

/** Aggregate synthetic cases into the demo stats model. */
export function aggregateDemoCases(cases: readonly DemoCase[]): DemoAggregate {
  const total = cases.length
  const completedCases = cases.filter((c) => c.completedDate !== null)
  const ongoing = total - completedCases.length

  const waitSamples: number[] = []
  let partsOrdered = 0
  let partsArrived = 0

  // Per-part ranking accumulators.
  const partClaims = new Map<string, Set<string>>()
  const partOrdered = new Map<string, number>()
  const partArrived = new Map<string, number>()
  const partWaits = new Map<string, number[]>()

  // Per-reason ranking accumulators.
  const reasonClaims = new Map<string, number>()

  for (const claim of cases) {
    reasonClaims.set(claim.reasonId, (reasonClaims.get(claim.reasonId) ?? 0) + 1)

    for (const part of claim.parts) {
      if (part.orderedDate !== null) partsOrdered++
      if (part.arrivedDate !== null) partsArrived++

      let claims = partClaims.get(part.partId)
      if (!claims) partClaims.set(part.partId, (claims = new Set()))
      claims.add(claim.id)

      if (part.orderedDate !== null) {
        partOrdered.set(part.partId, (partOrdered.get(part.partId) ?? 0) + 1)
      }
      if (part.arrivedDate !== null) {
        partArrived.set(part.partId, (partArrived.get(part.partId) ?? 0) + 1)
      }
      if (part.orderedDate !== null && part.arrivedDate !== null) {
        const wait = daysBetween(part.orderedDate, part.arrivedDate)
        waitSamples.push(wait)
        partWaits.set(part.partId, [...(partWaits.get(part.partId) ?? []), wait])
      }
    }
  }

  const partWait = gatedMedian(waitSamples)
  const repair = gatedMedian(
    completedCases.map((c) => daysBetween(c.submittedDate, c.completedDate as string)),
  )

  const partRanks: DemoPartRankRow[] = [...partClaims.keys()].map((partId) => {
    const waits = partWaits.get(partId) ?? []
    return {
      partId,
      claims: partClaims.get(partId)!.size,
      ordered: partOrdered.get(partId) ?? 0,
      arrived: partArrived.get(partId) ?? 0,
      waitSamples: waits.length,
      medianWaitDays: waits.length >= DEMO_MIN_SAMPLE ? medianOf(waits) : null,
    }
  })
  partRanks.sort((a, b) => b.claims - a.claims || (a.partId < b.partId ? -1 : 1))

  const reasonRanks: DemoReasonRankRow[] = [...reasonClaims.entries()].map(([reasonId, claims]) => ({
    reasonId,
    claims,
  }))
  reasonRanks.sort((a, b) => b.claims - a.claims || (a.reasonId < b.reasonId ? -1 : 1))

  return {
    casesTotal: total,
    ongoingClaims: ongoing,
    completedClaims: completedCases.length,
    partsOrdered,
    partsArrived,
    medianPartWaitDays: partWait.median,
    medianPartWaitSample: partWait.sample,
    medianRepairDays: repair.median,
    medianRepairSample: repair.sample,
    partRanks,
    reasonRanks,
    hasPublishedMedians: partWait.median !== null || repair.median !== null,
  }
}
