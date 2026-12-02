/**
 * One-line summary of the claim form's collapsed optional section (#16).
 *
 * The section starts closed on EVERY mount, edits included, so this line is
 * the only thing telling an owner what is already answered without opening
 * it. It is derived from the LIVE draft (never from the saved claim), so it
 * changes as the owner edits the fields inside.
 *
 * Domain states are kept distinct and never collapsed into each other:
 * loaner = yes / no / unanswered; car = drivable / not drivable / parked at
 * service / not set. Private notes contribute only "notes" — their text is
 * never placed in a summary that sits on a closed section.
 *
 * Tags: claim-form, optional-section, i18n, privacy
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ClaimForm.tsx, tests/client/optionalSummary.test.tsx
 */

export interface OptionalSummaryInput {
  loanerCar: boolean | null
  carUsable: string | null
  provinceId: string
  shopId: string
  shopOther: string
  incidentDate: string
  notes: string
}

/** A bilingual string in the component's `t(th, en)` shape. */
export interface Bi {
  th: string
  en: string
}

const LOANER: Record<'yes' | 'no' | 'none', Bi> = {
  yes: { th: 'มีรถสำรอง', en: 'Loaner: yes' },
  no: { th: 'ไม่มีรถสำรอง', en: 'Loaner: no' },
  none: { th: 'รถสำรอง: ยังไม่ตอบ', en: 'Loaner: not answered' },
}

const CAR: Record<string, Bi> = {
  drivable: { th: 'รถยังขับได้', en: 'Car: drivable' },
  not_drivable: { th: 'รถใช้ไม่ได้', en: 'Car: not drivable' },
  parked_at_service: { th: 'จอดอยู่ที่ศูนย์บริการ', en: 'Car: parked at service' },
}

const CAR_NONE: Bi = { th: 'รถ: ยังไม่ได้ตั้งค่า', en: 'Car: not set' }

export const OPTIONAL_EMPTY: Bi = { th: 'ยังไม่ได้เพิ่มอะไร', en: 'Nothing added yet' }

export function optionalSummary(
  s: OptionalSummaryInput,
): Bi {
  const extras: Bi[] = []
  if (s.provinceId !== '') extras.push({ th: 'จังหวัด', en: 'Province' })
  if (s.shopId !== '' || s.shopOther.trim() !== '') extras.push({ th: 'อู่', en: 'Shop' })
  if (s.incidentDate !== '') extras.push({ th: 'วันเกิดเหตุ', en: 'Incident date' })
  if (s.notes.trim() !== '') extras.push({ th: 'โน้ต', en: 'Notes' })

  const loaner = s.loanerCar === true ? LOANER.yes : s.loanerCar === false ? LOANER.no : LOANER.none
  const car = (s.carUsable !== null && CAR[s.carUsable]) || CAR_NONE

  // Both headline answers are named whenever anything optional is present,
  // so "no loaner" can never be misread as "not answered".
  if (extras.length === 0 && s.loanerCar === null && s.carUsable === null) return OPTIONAL_EMPTY
  return { th: [loaner.th, car.th, ...extras.map((x) => x.th)].join(' · '), en: [loaner.en, car.en, ...extras.map((x) => x.en)].join(' · ') }
}
