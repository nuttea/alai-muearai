/**
 * Honest labels for the verified shop list, in both languages.
 *
 * The list (src/worker/shops.ts, carried by /api/meta) mixes two very
 * different kinds of entry: Tesla's own service locations, read off Tesla's
 * Find Us page, and body shops that only STATE they are Tesla Approved Body
 * Shops — corroborated, but not confirmed on Tesla's list. The browsing pages
 * used to say the whole list came from Tesla, which was false for the second
 * kind. These labels say, per entry, which one it is.
 *
 * Two entries have a province that is only a best-effort guess; they carry
 * `province: null` and get the "not confirmed" line instead of a name.
 *
 * Tags: shops, i18n, honest-copy, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/shops.ts, src/client/meta.ts (normalizeShops),
 *   src/client/pages/BrowsePages.tsx, src/client/components/ClaimForm.tsx
 */

import type { Lang, MetaShop, ShopKind, ShopVerification } from './types'

export function shopVerificationLabel(verification: ShopVerification, lang: Lang): string {
  switch (verification) {
    case 'tesla':
    case 'tesla-extract':
      return lang === 'th' ? 'รายชื่อจาก Tesla' : 'Listed by Tesla'
    case 'operator-declared':
      return lang === 'th'
        ? 'ศูนย์ซ่อมตัวถังที่ผู้ดำเนินการแจ้งว่า Tesla รับรอง — ยังไม่ยืนยันในรายการของ Tesla'
        : 'Tesla Approved Body Shop — stated by the operator, not confirmed on Tesla’s list'
  }
}

/** Short form for tight spaces: the claim-form picker's option suffix. */
export function shopVerificationShort(verification: ShopVerification, lang: Lang): string {
  switch (verification) {
    case 'tesla':
    case 'tesla-extract':
      return lang === 'th' ? 'รายชื่อจาก Tesla' : 'listed by Tesla'
    case 'operator-declared':
      return lang === 'th' ? 'ผู้ดำเนินการแจ้งเอง' : 'operator-stated'
  }
}

export function shopKindLabel(kind: ShopKind, lang: Lang): string {
  switch (kind) {
    case 'service':
      return lang === 'th' ? 'ศูนย์บริการ' : 'Service center'
    case 'body':
      return lang === 'th' ? 'อู่ซ่อมตัวถัง' : 'Body shop'
    case 'service+body':
      return lang === 'th' ? 'ศูนย์บริการ + อู่ซ่อมตัวถัง' : 'Service center + body shop'
  }
}

/** Shown in place of a province name for an entry whose province is unconfirmed. */
export const PROVINCE_UNCONFIRMED: Record<Lang, string> = {
  th: 'จังหวัดยังไม่ยืนยัน',
  en: 'Province not confirmed',
}

/** The picker's option text: the shop's own name plus how it was verified. */
export function shopOptionLabel(shop: MetaShop, lang: Lang): string {
  const name = lang === 'th' ? shop.nameTh : shop.nameEn
  return `${name} (${shopVerificationShort(shop.verification, lang)})`
}
