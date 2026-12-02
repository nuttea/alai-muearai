/**
 * Claim summary card (owner views).
 * Reference ids resolve through /api/meta labels in the active language.
 *
 * Tags: ui, claims, i18n, moderation
 * Model: glm-5.3-flash
 * Related: GLOSSARY.md, src/client/meta.ts, src/client/dates.ts,
 *   src/client/components/ModerationNote.tsx (HiddenNotice)
 */

import type { ReactNode } from 'react'
import { daysSince, formatDate, formatDays, formatWaiting, partWaitDays, partWaitingDays, repairDays, todayISO } from '../dates'
import { itemDisplay, modelDisplay, partDisplay, shopDisplay } from '../meta'
import type { ClientMeta, Claim } from '../types'
import { useApp } from '../context'
import { ClaimStatusPill, HiddenPill, PartStatusPill } from './StatusPill'
import { HiddenNotice } from './ModerationNote'

export function ClaimCard({
  claim,
  meta,
  href,
  footer,
}: {
  claim: Claim
  meta: ClientMeta | null
  /** When set, the whole card is a link to the claim detail. */
  href?: string
  /** Extra actions row (unused on owner views today). */
  footer?: ReactNode
}) {
  const { lang } = useApp()

  // Wait clock (GLOSSARY "Part wait"): each part's own order date, else the
  // claim start. Completed waits and still-running waits both count towards
  // "longest", so an owner sees how long their worst part has taken so far.
  const completed = claim.status === 'completed'
  const waits = claim.parts
    .map((p) => (completed ? partWaitDays(p, claim.submittedDate) : partWaitingDays(p, claim.submittedDate)))
    .filter((d): d is number => d !== null)
  const longestWait = waits.length > 0 ? Math.max(...waits) : null
  const waitingCount = completed ? 0 : claim.parts.filter((p) => !p.arrivedDate).length
  // Parts already past the date Tesla gave — the ones worth following up.
  const today = todayISO()
  const overdueCount =
    completed
      ? 0
      : claim.parts.filter(
          (p) => !p.arrivedDate && !!p.expectedArrivalDate && p.expectedArrivalDate < today,
        ).length
  const repair = repairDays(claim)

  const body = (
    <>
      <div className="claim-card-head">
        <div className="claim-title" lang={lang}>
          {modelDisplay(claim.model, meta?.models, lang)}
          <span className="claim-model-en">
            {' · '}{itemDisplay(meta?.provinces, claim.province, lang)}
          </span>
        </div>
        <div className="claim-pills">
          <ClaimStatusPill claim={claim} />
          {claim.isHidden ? <HiddenPill /> : null}
        </div>
      </div>

      {/* Moderation status is the owner's to see (GLOSSARY "Hidden report"). */}
      {claim.isHidden ? <HiddenNotice /> : null}

      <div className="claim-meta">
        <span lang={lang}>{lang === 'th' ? 'อู่/ศูนย์' : 'Shop'}: <strong>{shopDisplay(meta?.shops, claim.shopId, claim.shopOther, lang)}</strong></span>
        <span lang={lang}>{lang === 'th' ? 'สาเหตุ' : 'Reason'}: <strong>{itemDisplay(meta?.categories, claim.reasonId, lang)}{claim.reasonOther ? ` (${claim.reasonOther})` : ''}</strong></span>
        <span lang={lang}>{lang === 'th' ? 'เปิดเคลม' : 'Opened'}: <strong>{formatDate(claim.submittedDate, lang)}</strong></span>
        {completed ? (
          <span lang={lang}>{lang === 'th' ? 'ระยะเวลาซ่อม' : 'Repair took'}: <strong>{formatDays(repair, lang)}</strong></span>
        ) : claim.submittedDate ? (
          <span lang={lang}>{formatWaiting(repairDays(claim) ?? daysSinceFallback(claim.submittedDate), lang)}</span>
        ) : null}
      </div>

      {claim.parts.length > 0 ? (
        <div className="claim-foot">
          <span className="faint mono">{claim.parts.length} {lang === "th" ? "อะไหล่" : claim.parts.length === 1 ? "part" : "parts"}</span>
          <span className="claim-foot-parts">
            {claim.parts.map((p, i) => (
              <PartStatusPill key={i} part={p} repairFinished={completed} />
            ))}
          </span>
          {waitingCount > 0 ? <span className="faint">{lang === "th" ? `รอ ${waitingCount}` : `${waitingCount} waiting`}</span> : null}
          {overdueCount > 0 ? <span className="faint">{lang === 'th' ? `เลยกำหนด ${overdueCount}` : `${overdueCount} past due`}</span> : null}
          {longestWait !== null ? (
            <span className="faint">{lang === "th" ? `รอนานสุด ${formatDays(longestWait, lang)}` : `longest ${formatDays(longestWait, lang)}`}</span>
          ) : null}
        </div>
      ) : null}

      {footer ? <div className="claim-foot">{footer}</div> : null}
    </>
  )

  return href
    ? <a className="claim-card" href={href}>{body}</a>
    : <div className="claim-card">{body}</div>
}

// Calendar days (dates.ts), never a rounded elapsed-time span: that read
// "waiting 1 day" on the opening afternoon while the claim page said 0.
const daysSinceFallback = (submittedDate: string): number => daysSince(submittedDate) ?? 0
