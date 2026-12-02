/**
 * Formatting helpers for the public browsing pages (#/shops, #/parts): turn
 * the worker's gated rows into BarList items and resolve canonical ids to
 * bilingual labels. Pure functions — no data is invented here: a row the
 * server withheld simply has no item, and the pages say "not enough data".
 *
 * Mirrors the item builders inside StatsPage.tsx (kept separate so the
 * landing page stays untouched apart from its links to these pages).
 *
 * Tags: stats, formatting, i18n, shops, parts, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/BrowsePages.tsx, src/client/pages/StatsPage.tsx,
 *          src/client/components/BarList.tsx, src/shared/api.ts
 */

import type { BarListItem } from '../components/BarList'
import type { Lang, MetaItem, StatsDimensionRow, StatsWaitingRow } from '../types'

/** Days in the UI language ("25 วัน" / "25 days"). */
export function daysText(n: number, lang: Lang): string {
  return lang === 'th' ? `${n} วัน` : `${n} days`
}

/** Rounded claim count in the UI language ("10 เคลม" / "10 claims"). */
export function claimsText(n: number, lang: Lang): string {
  return lang === 'th' ? `${n} เคลม` : `${n} claims`
}

/**
 * Label for a canonical meta id. "other" gets the page's own fallback
 * label; an id that is not in the list renders as the raw canonical id
 * (never free text — ids are server-side constants).
 */
export function canonicalLabel(
  list: MetaItem[] | undefined,
  id: string,
  lang: Lang,
  otherTh: string,
  otherEn: string,
): string {
  const hit = list?.find((entry) => entry.id === id)
  if (hit) return lang === 'th' ? hit.th : hit.en
  return id === 'other' ? (lang === 'th' ? otherTh : otherEn) : id
}

/**
 * Bars for a model/dimension ranking: the bar is repair duration when any
 * row cleared that gate, otherwise part wait; rows withheld for the chosen
 * metric are dropped (the gate hides them). The other metric, when
 * published, rides the sub-line.
 */
export function dimensionItems(
  rows: StatsDimensionRow[],
  labelOf: (id: string) => string,
  lang: Lang,
): BarListItem[] {
  if (rows.length === 0) return []
  const byRepair = rows.some((r) => r.medianRepairDays !== null)
  const items: BarListItem[] = []
  for (const r of rows) {
    const label = labelOf(r.id)
    if (byRepair) {
      if (r.medianRepairDays === null) continue
      items.push({
        id: r.id,
        label,
        value: r.medianRepairDays,
        valueLabel: daysText(r.medianRepairDays, lang),
        subLabel:
          r.medianPartWaitDays !== null
            ? `${lang === 'th' ? 'รออะไหล่' : 'part wait'} ~${daysText(r.medianPartWaitDays, lang)} · ${claimsText(r.medianRepairClaims ?? 0, lang)}`
            : claimsText(r.medianRepairClaims ?? 0, lang),
      })
    } else {
      if (r.medianPartWaitDays === null) continue
      items.push({
        id: r.id,
        label,
        value: r.medianPartWaitDays,
        valueLabel: daysText(r.medianPartWaitDays, lang),
        subLabel: claimsText(r.medianPartWaitClaims ?? 0, lang),
      })
    }
  }
  return items
}

/** Bars for a waiting-parts board: median days waited so far + rounded waiting count. */
export function waitingItems(
  rows: StatsWaitingRow[],
  labelOf: (id: string) => string,
  lang: Lang,
): BarListItem[] {
  return rows.map((r) => ({
    id: r.partId,
    label: labelOf(r.partId),
    value: r.medianWaitingDays,
    valueLabel: daysText(r.medianWaitingDays, lang),
    subLabel:
      `${lang === 'th' ? 'กำลังรอ' : 'waiting'} ${claimsText(r.waitingClaims, lang)}` +
      (r.pastExpectedShare !== null
        ? ` · ${lang === 'th' ? 'เลยกำหนด' : 'past due'} ${r.pastExpectedShare}%`
        : ''),
  }))
}
