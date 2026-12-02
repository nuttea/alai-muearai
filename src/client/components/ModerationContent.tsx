/**
 * Admin-only content inspection for moderation: the FULL claim as the
 * already-authorized admin DTO carries it, so a moderator never has to open
 * the owner's view (which rightly refuses another account).
 *
 * What it shows — and ONLY here (never in an owner or public DTO change):
 * model, province, shop (verified name or the typed "other" text), reason
 * (+ typed text), incident / claim start / finish dates, every part
 * (category, part number, description, ordered / arrived / expected dates),
 * the loaner / car-usable answers and the private notes.
 *
 * Labels and date formatting are the owner's view's (ClaimDetailPage.tsx,
 * formatDate = Bangkok calendar dates). Copy lives as { th, en } pairs so a
 * node-env test can check both languages without a browser.
 *
 * Tags: ui, moderation, admin, i18n, privacy, mobile
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/ModerationPage.tsx, src/client/pages/ClaimDetailPage.tsx,
 *   src/client/dates.ts, src/client/meta.ts, src/shared/api.ts (ClaimAdminDTO),
 *   docs/runbook.md (section 6), tests/client/moderationContent.test.tsx
 */

import { useApp } from '../context'
import { formatDate, type DateLang } from '../dates'
import { itemDisplay, modelDisplay, partDisplay, shopDisplay } from '../meta'
import type { ClaimAdminDTO } from '../types'

type Copy = { th: string; en: string }

/** Disclosure, confidentiality line and field labels, keyed for the bilingual test. */
export const moderationContentCopy = {
  show: { th: 'ตรวจเนื้อหา', en: 'Review content' },
  hide: { th: 'ซ่อนเนื้อหา', en: 'Hide content' },
  confidential: {
    th: 'ข้อมูลด้านล่างเห็นได้เฉพาะผู้ดูแล — ห้ามคัดลอกไปที่อื่น',
    en: 'Everything below is admin-only — do not copy it anywhere',
  },
  model: { th: 'รุ่นรถ', en: 'Model' },
  province: { th: 'จังหวัด', en: 'Province' },
  shop: { th: 'อู่ / ศูนย์บริการ', en: 'Shop' },
  reason: { th: 'สาเหตุที่เข้าซ่อม', en: 'Reason' },
  incident: { th: 'วันเกิดเหตุ', en: 'Incident' },
  opened: { th: 'วันเปิดเคลม', en: 'Claim opened' },
  completed: { th: 'วันซ่อมเสร็จ', en: 'Completed' },
  ongoing: { th: 'ยังไม่เสร็จ · กำลังซ่อม', en: 'Ongoing' },
  loaner: { th: 'มีรถสำรอง', en: 'Loaner car' },
  yes: { th: 'มี', en: 'Yes' },
  no: { th: 'ไม่มี', en: 'No' },
  carUsable: { th: 'รถระหว่างรอซ่อม', en: 'Car during the wait' },
  drivable: { th: 'ยังขับได้ / ใช้ได้', en: 'Still drivable' },
  notDrivable: { th: 'ใช้ไม่ได้ — จอดเก็บ', en: 'Not drivable — parked' },
  parkedAtService: { th: 'ส่งจอดที่ศูนย์ Tesla', en: 'Parked at Tesla Service' },
  notes: { th: 'โน้ตส่วนตัว', en: 'Private notes' },
  parts: { th: 'อะไหล่', en: 'Parts' },
  partNumber: { th: 'อะไหล่ชิ้นที่', en: 'Part' },
  category: { th: 'ประเภทอะไหล่', en: 'Category' },
  description: { th: 'รายละเอียดอะไหล่', en: 'Part description' },
  sku: { th: 'เลขพาร์ท', en: 'Part number' },
  ordered: { th: 'วันสั่ง', en: 'Ordered' },
  arrived: { th: 'วันมาถึง', en: 'Arrived' },
  expected: { th: 'คาดว่าจะมาถึง', en: 'Expected' },
} satisfies Record<string, Copy>

const EMPTY = '—'

/** The moderator's full read of one claim. Renders inside the admin row only. */
export function ModerationContent({ claim }: { claim: ClaimAdminDTO }) {
  const { lang, meta } = useApp()
  const l: DateLang = lang
  const t = (c: Copy) => (lang === 'th' ? c.th : c.en)

  const row = (label: Copy, value: React.ReactNode, mono = false, cls = '') => (
    <div className="dl-row">
      <div className="dl-label" lang={lang}>{t(label)}</div>
      <div className={mono ? `dl-value mono ${cls}` : `dl-value ${cls}`} lang={lang}>{value}</div>
    </div>
  )

  const carUsable =
    claim.carUsable === 'drivable'
      ? t(moderationContentCopy.drivable)
      : claim.carUsable === 'not_drivable'
        ? t(moderationContentCopy.notDrivable)
        : claim.carUsable === 'parked_at_service'
          ? t(moderationContentCopy.parkedAtService)
          : EMPTY

  return (
    <div className="moderation-content" lang={lang}>
      <span className="field-hint moderation-confidential" lang={lang}>{t(moderationContentCopy.confidential)}</span>
      <div className="dl">
        {row(moderationContentCopy.model, modelDisplay(claim.model, meta?.models, lang))}
        {row(moderationContentCopy.province, itemDisplay(meta?.provinces, claim.province, lang))}
        {row(moderationContentCopy.shop, shopDisplay(meta?.shops, claim.shopId, claim.shopOther, lang))}
        {row(
          moderationContentCopy.reason,
          <>
            {itemDisplay(meta?.categories, claim.reasonId, lang)}
            {claim.reasonOther ? ` — ${claim.reasonOther}` : ''}
          </>,
        )}
        {claim.incidentDate ? row(moderationContentCopy.incident, formatDate(claim.incidentDate, l), true) : null}
        {row(moderationContentCopy.opened, formatDate(claim.submittedDate, l), true)}
        {row(
          moderationContentCopy.completed,
          claim.completedDate ? formatDate(claim.completedDate, l) : t(moderationContentCopy.ongoing),
          claim.completedDate !== null,
        )}
        {row(
          moderationContentCopy.loaner,
          claim.loanerCar === true ? t(moderationContentCopy.yes) : claim.loanerCar === false ? t(moderationContentCopy.no) : EMPTY,
        )}
        {row(moderationContentCopy.carUsable, carUsable)}
        {row(moderationContentCopy.notes, claim.notes ?? EMPTY, false, 'notes')}
      </div>
      <span className="note-title" lang={lang}>{t(moderationContentCopy.parts)}</span>
      <ol className="moderation-parts">
        {claim.parts.map((part, i) => (
          <li className="moderation-part" key={part.id ?? i}>
            <span className="moderation-part-title" lang={lang}>
              {t(moderationContentCopy.partNumber)} {i + 1}
            </span>
            <div className="dl">
              {row(moderationContentCopy.category, partDisplay(part, meta?.parts, lang))}
              {row(moderationContentCopy.description, part.partDescription ?? EMPTY, false, 'notes')}
              {row(moderationContentCopy.sku, part.partSku ?? EMPTY, true)}
              {row(moderationContentCopy.ordered, formatDate(part.orderedDate, l), true)}
              {row(moderationContentCopy.arrived, formatDate(part.arrivedDate, l), true)}
              {row(moderationContentCopy.expected, formatDate(part.expectedArrivalDate, l), true)}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}
