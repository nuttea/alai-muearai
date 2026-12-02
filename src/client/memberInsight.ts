/**
 * "Your waits" — the signed-in owner's PRIVATE comparison on the Insights
 * page (issue #5, T4): the owner's own waits next to the PUBLIC medians for
 * the same part KIND.
 *
 * PRIVACY CONTRACT (non-negotiable):
 *  - Everything here is pure and CLIENT-SIDE. It reads two payloads the page
 *    already has (the owner's own /api/claims and the public /api/stats) and
 *    sends nothing anywhere. No endpoint, no telemetry: callers must not put
 *    claim ids or part numbers (partSku / partOther) in any Datadog context.
 *  - The comparison is keyed by the canonical part CATEGORY id only, because
 *    that is the only key the public figures use. Part numbers are private
 *    and are never read here, never aggregated, never shown.
 *  - Only figures the server ALREADY PUBLISHED are shown. When a public
 *    median is withheld (stats off, or under the 5-claim gate) the row says
 *    so with null — never a zero, never an inferred number.
 *
 * Clock definitions follow the GLOSSARY and src/client/dates.ts exactly:
 *  - Wait start = the part's own order date, else the claim's start date.
 *  - Part wait = wait start → actual arrival (arrived parts only).
 *  - Waiting so far = wait start → today (parts still waiting).
 *  - Repair duration = claim start → completion.
 * A part is "waiting" when its repair is unfinished and it has no arrival
 * date — the same rule as the public shortage board.
 *
 * Tags: insights, member, privacy, parts, waits, i18n, issue-5
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/StatsPage.tsx (renders the card),
 *          src/client/dates.ts (clock helpers), src/worker/stats/aggregate.ts
 *          (public medians and gates), tests/client/memberInsight.test.ts,
 *          e2e/member-insight.spec.ts, GLOSSARY.md
 */

import type { ClaimDTO, StatsResponse } from './types'
import { partWaitingDays, partWaitDays, repairDays } from './dates'

/** The owner's own wait, with every public figure null when withheld. */
export type MemberInsightRow =
  | {
      /** The part is still waiting: repair unfinished, no arrival date. */
      kind: 'waiting'
      /** The claim this row comes from — the card links to it to update. */
      claimId: string
      /** Canonical part category id from /api/meta. */
      partId: string
      /** Calendar days from wait start to today (>= 0). */
      ownDays: number
      /** Public median "waited so far" for this part kind; null = withheld. */
      waitingMedian: number | null
      /** Rounded distinct claims behind waitingMedian (already rounded by the server). */
      waitingClaims: number | null
      /** Public median completed wait for this part kind; null = withheld. */
      completedMedian: number | null
      /** Rounded distinct claims behind completedMedian. */
      completedClaims: number | null
    }
  | {
      /** The part has arrived: the owner's completed Part wait. */
      kind: 'arrived'
      claimId: string
      partId: string
      /** The owner's completed Part wait in whole days. */
      ownDays: number
      /** Public median completed wait for this part kind; null = withheld. */
      median: number | null
      /** Rounded distinct claims behind median. */
      claims: number | null
    }
  | {
      /** The repair is finished: the owner's Repair duration. */
      kind: 'repair'
      claimId: string
      /** The claim's part kinds, canonical ids (its label in the card). */
      partIds: string[]
      /** The owner's Repair duration in whole days. */
      ownDays: number
      /** Public OVERALL median repair duration; null = withheld. */
      median: number | null
      /** Rounded completed claims behind median. */
      claims: number | null
    }

/** One row plus the display strings for the active UI language. */
export interface MemberInsightCopy {
  /** Part name (or part-kind list for a finished repair). */
  label: string
  /** The owner's own figure, e.g. "waiting 12 days". */
  own: string
  /** The first public figure line, or the honest withheld line. */
  publicLine: string
  /** A second public figure line when there is one (waiting rows only). */
  publicLine2: string | null
  /** True when publicLine is the honest withheld line rather than a figure. */
  withheld: boolean
}

export type Lang = 'th' | 'en'

export interface MemberInsightMeta {
  /** Display name of a canonical part id in the active language. */
  partLabel: (partId: string) => string
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/**
 * Build the owner's comparison rows from their own claims and the public
 * stats. Pure: `today` and `meta` are injected.
 *
 * Row order: waiting parts first (longest own wait first), then arrived
 * parts (longest own wait first), then finished repairs (longest own
 * duration first). Claims with no part, parts with no category id, and
 * unmeasurable dates (a start that cannot be read) produce no row. Several
 * parts of one kind inside one claim collapse to one row, as in the public
 * aggregates: the longest waiting sample, the median of arrived samples.
 *
 * The public side reads ONLY what the server published: a row absent from
 * `breakdowns`, or a stats response whose status is not "ok", is a null.
 */
export function buildMemberInsight(
  claims: readonly ClaimDTO[],
  stats: StatsResponse | null,
  today: Date,
  meta: MemberInsightMeta,
): MemberInsightRow[] {
  const rows: MemberInsightRow[] = []
  const breakdowns = stats !== null && stats.status === 'ok' ? stats.breakdowns : null
  const waitingRows = breakdowns?.waiting ?? []
  const partWaitRows = breakdowns?.partWait ?? []

  for (const claim of claims) {
    const finished = claim.completedDate !== null && claim.completedDate !== ''

    // kind -> samples for this claim.
    const waiting = new Map<string, number[]>()
    const arrived = new Map<string, number[]>()
    for (const part of claim.parts) {
      if (!part.partId) continue
      if (!finished && !part.arrivedDate) {
        const days = partWaitingDays(part, claim.submittedDate, today)
        if (days === null) continue
        waiting.set(part.partId, [...(waiting.get(part.partId) ?? []), days])
      } else if (part.arrivedDate) {
        const days = partWaitDays(part, claim.submittedDate)
        if (days === null) continue
        arrived.set(part.partId, [...(arrived.get(part.partId) ?? []), days])
      }
    }

    for (const [partId, samples] of waiting) {
      const publicRow = waitingRows.find((r) => r.partId === partId) ?? null
      const completedRow = partWaitRows.find((r) => r.partId === partId) ?? null
      rows.push({
        kind: 'waiting',
        claimId: claim.id,
        partId,
        ownDays: Math.max(...samples),
        waitingMedian: publicRow ? publicRow.medianWaitingDays : null,
        waitingClaims: publicRow ? publicRow.waitingClaims : null,
        completedMedian: completedRow ? completedRow.medianWaitDays : null,
        completedClaims: completedRow ? completedRow.claims : null,
      })
    }

    for (const [partId, samples] of arrived) {
      const completedRow = partWaitRows.find((r) => r.partId === partId) ?? null
      rows.push({
        kind: 'arrived',
        claimId: claim.id,
        partId,
        ownDays: median(samples),
        median: completedRow ? completedRow.medianWaitDays : null,
        claims: completedRow ? completedRow.claims : null,
      })
    }

    if (finished) {
      const own = repairDays(claim)
      if (own === null) continue
      const partIds = [...new Set(claim.parts.map((p) => p.partId).filter(Boolean))]
      if (partIds.length === 0) continue
      rows.push({
        kind: 'repair',
        claimId: claim.id,
        partIds,
        ownDays: own,
        median: stats?.summary.medianRepairDays ?? null,
        claims: stats?.summary.medianRepairSample ?? null,
      })
    }
  }

  const rank = (r: MemberInsightRow): number =>
    r.kind === 'waiting' ? 0 : r.kind === 'arrived' ? 1 : 2
  return rows.sort((a, b) => rank(a) - rank(b) || b.ownDays - a.ownDays)
}

const days = (n: number, lang: Lang): string =>
  lang === 'th' ? `${n} วัน` : n === 1 ? '1 day' : `${n} days`

/** "20 days · n ≈ 5" — the public figure with its PUBLISHED (rounded) sample. */
function published(value: number, sample: number | null, lang: Lang): string {
  return sample !== null ? `${days(value, lang)} · n ≈ ${sample}` : days(value, lang)
}

const WITHHELD: Record<Lang, string> = {
  th: 'ยังมีรายงานไม่พอสำหรับอะไหล่ประเภทนี้',
  en: 'Not enough reports yet for this part type',
}

/** Statistics are not published in this environment at all (not a sample-size matter). */
const STATS_OFF: Record<Lang, string> = {
  th: 'ยังไม่เปิดสถิติสาธารณะ',
  en: 'Public statistics are off',
}

/** Copy for one row, in the active UI language. */
export function describeMemberInsight(
  row: MemberInsightRow,
  meta: MemberInsightMeta,
  lang: Lang,
  statsOff = false,
): MemberInsightCopy {
  const list = (ids: string[]): string =>
    ids
      .map((id) => meta.partLabel(id))
      .join(lang === 'th' ? ' · ' : ', ')
  if (row.kind === 'waiting') {
    const { waitingMedian, waitingClaims, completedMedian, completedClaims } = row
    const waitingLine =
      waitingMedian === null
        ? (statsOff ? STATS_OFF : WITHHELD)[lang]
        : lang === 'th'
          ? `กำลังรอ มัธยฐาน ${published(waitingMedian, waitingClaims, lang)}`
          : `median waiting ${published(waitingMedian, waitingClaims, lang)}`
    const completedLine =
      completedMedian === null
        ? null
        : lang === 'th'
          ? `ของที่มาแล้ว มัธยฐาน ${published(completedMedian, completedClaims, lang)}`
          : `arrived: median ${published(completedMedian, completedClaims, lang)}`
    return {
      label: meta.partLabel(row.partId),
      own: lang === 'th' ? `รอมาแล้ว ${days(row.ownDays, lang)}` : `waiting ${days(row.ownDays, lang)}`,
      publicLine: waitingLine,
      publicLine2: completedLine,
      withheld: waitingMedian === null,
    }
  }
  if (row.kind === 'arrived') {
    return {
      label: meta.partLabel(row.partId),
      own: lang === 'th' ? `รอ ${days(row.ownDays, lang)} มาแล้ว` : `waited ${days(row.ownDays, lang)}, arrived`,
      publicLine:
        row.median !== null
          ? lang === 'th'
            ? `มัธยฐาน ${published(row.median, row.claims, lang)}`
            : `median ${published(row.median, row.claims, lang)}`
          : (statsOff ? STATS_OFF : WITHHELD)[lang],
      publicLine2: null,
      withheld: row.median === null,
    }
  }
  return {
    label: list(row.partIds),
    own: lang === 'th' ? `ซ่อมเสร็จใน ${days(row.ownDays, lang)}` : `repaired in ${days(row.ownDays, lang)}`,
    publicLine:
      row.median !== null
        ? lang === 'th'
          ? `มัธยฐานระยะเวลาซ่อม ${published(row.median, row.claims, lang)}`
          : `median repair duration ${published(row.median, row.claims, lang)}`
        : lang === 'th'
          ? 'ยังมีรายงานไม่พอสำหรับระยะเวลาซ่อม'
          : 'Not enough reports yet for repair duration',
    publicLine2: null,
    withheld: row.median === null,
  }
}

/**
 * The one-line summary: the owner's LONGEST current wait against the public
 * median waited so far for that part kind. Null when the owner waits on
 * nothing — there is then nothing honest to summarise.
 */
export function memberInsightSummary(
  rows: readonly MemberInsightRow[],
  meta: MemberInsightMeta,
  lang: Lang,
): string | null {
  const longest = rows.find((r) => r.kind === 'waiting')
  if (!longest || longest.kind !== 'waiting') return null
  const name = meta.partLabel(longest.partId)
  if (longest.waitingMedian !== null) {
    return lang === 'th'
      ? `คุณรอ${name}มาแล้ว ${days(longest.ownDays, lang)} ส่วนเจ้าของที่รออะไหล่ประเภทเดียวกัน รอมาแล้วเป็นมัธยฐาน ${days(longest.waitingMedian, lang)}`
      : `You have been waiting ${days(longest.ownDays, lang)} for ${name.toLowerCase()}; the median owner waiting on this part type has waited ${days(longest.waitingMedian, lang)}.`
  }
  return lang === 'th'
    ? `คุณรอ${name}มาแล้ว ${days(longest.ownDays, lang)} — ยังไม่มีตัวเลขสาธารณะให้เทียบสำหรับอะไหล่ประเภทนี้`
    : `You have been waiting ${days(longest.ownDays, lang)} for ${name.toLowerCase()}; no public figure is published for this part type yet.`
}

/** Card-level copy: kicker, title, lede (the by-part-type and privacy note). */
export function memberInsightCardCopy(lang: Lang): { kicker: string; title: string; lede: string } {
  return lang === 'th'
    ? {
        kicker: 'ส่วนตัว',
        title: 'การรอของคุณ',
        lede: 'เวลารอของคุณเทียบกับมัธยฐานสาธารณะของอะไหล่ประเภทเดียวกัน (เทียบตามประเภทอะไหล่ ไม่ใช่หมายเลขอะไหล่) — คำนวณในเครื่องของคุณจากเคลมของคุณและตัวเลขที่เผยแพร่แล้วเท่านั้น ไม่มีข้อมูลถูกส่งออกไป และตัวเลขสาธารณะรวมเคลมของคุณด้วย',
      }
    : {
        kicker: 'Private',
        title: 'Your waits',
        lede: 'Your own waits next to the public median for the same part type (compared by part type, never by part number) — worked out on your device from your claims and the published figures only. Nothing is sent anywhere, and the public figures include your own claim.',
      }
}
