/**
 * Status pills for claims and parts.
 *
 * Each pill reads in the UI language only (issue #19 — they used to show
 * "Thai · English" together in every language).
 *
 * Tags: ui, status, i18n
 * Model: glm-5.4 (ZCode)
 * Related: GLOSSARY.md, src/shared/api.ts (status field), src/client/styles.css (.pill)
 */

import type { Claim, Part } from '../types'
import { useApp } from '../context'

/** Ongoing claim (no completion) vs completed repair — from the DTO status. */
export function ClaimStatusPill({ claim }: { claim: Pick<Claim, 'status'> }) {
  const { lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  if (claim.status === 'completed') {
    return <span className="pill pill-completed" lang={lang}><span className="pill-dot" />{t('ซ่อมเสร็จ', 'Completed')}</span>
  }
  return <span className="pill pill-ongoing" lang={lang}><span className="pill-dot" />{t('กำลังซ่อม', 'Ongoing')}</span>
}

export function HiddenPill() {
  const { lang } = useApp()
  return <span className="pill pill-hidden" lang={lang}>{lang === 'th' ? 'ถูกซ่อน' : 'Hidden'}</span>
}

/**
 * Part state from the part alone. There is no "not ordered" state any more:
 * a part's wait clock starts at the claim (GLOSSARY "Part wait"), so a part
 * without an arrival date is waiting from the day the claim was opened.
 */
export type PartState = 'waiting' | 'arrived'

export function partState(part: Pick<Part, 'arrivedDate'>): PartState {
  return part.arrivedDate ? 'arrived' : 'waiting'
}

/**
 * Part status. A finished repair has no waiting parts: when the repair is
 * done but an arrival was never recorded, say that instead of "waiting".
 * Pass `repairFinished` whenever the claim is known.
 */
export function PartStatusPill({
  part,
  repairFinished = false,
}: {
  part: Pick<Part, 'arrivedDate'>
  repairFinished?: boolean
}) {
  const { lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  if (partState(part) === 'arrived') {
    return <span className="pill pill-done" lang={lang}><span className="pill-dot" />{t('อะไหล่มาแล้ว', 'Arrived')}</span>
  }
  if (repairFinished) {
    return <span className="pill pill-pending" lang={lang}><span className="pill-dot" />{t('ไม่ได้บันทึกวันมาถึง', 'Arrival not recorded')}</span>
  }
  return <span className="pill pill-wait" lang={lang}><span className="pill-dot" />{t('รออะไหล่', 'Waiting')}</span>
}
