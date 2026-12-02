/**
 * Admin-only content inspection ("Review content", ModerationContent.tsx) and
 * the instant formatter behind the moderation log's timestamps.
 *
 * Rendered with react-dom/server in the node env, like
 * moderationCopy.test.tsx (useApp mocked). The disclosure is closed by
 * default and opens on click, so the static renderer can show two states:
 * the non-admin page (no admin UI at all) and the open content itself —
 * every private field, in both languages.
 *
 * Tags: tests, client, i18n, moderation, privacy, dates
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ModerationContent.tsx,
 *   src/client/pages/ModerationPage.tsx, src/client/dates.ts,
 *   tests/client/moderationCopy.test.tsx, tests/worker/admin.test.ts
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
let isAdmin = false
const meta = {
  models: [{ id: 'model3', th: 'Model 3', en: 'Model 3' }],
  categories: [{ id: 'accident-collision', th: 'อุบัติเหตุชน', en: 'Accident collision' }],
  provinces: [{ id: 'bangkok', th: 'กรุงเทพมหานคร', en: 'Bangkok' }],
  parts: [{ id: 'bumper', th: 'กันชนหน้า', en: 'Front bumper' }],
  shops: [{ id: 'shop-1', nameTh: 'อู่ A', nameEn: 'Shop A' }],
}
vi.mock('../../src/client/context', () => ({
  useApp: () => ({
    lang,
    setLang: () => {},
    session: { id: 'u1', identity: 'google', isAdmin, name: null, email: 'mod@example.com' },
    sessionLoading: false,
    meta,
    metaLoading: false,
  }),
}))
vi.mock('../../src/client/api', () => ({
  api: { adminListClaims: vi.fn(async () => []), adminClaimLog: vi.fn(), adminHideClaim: vi.fn(), adminRestoreClaim: vi.fn() },
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import { ModerationContent, moderationContentCopy } from '../../src/client/components/ModerationContent'
import { ModerationLogList } from '../../src/client/components/ModerationNote'
import { formatDate, formatDateTimeInstant } from '../../src/client/dates'
import { ModerationPage } from '../../src/client/pages/ModerationPage'
import type { ClaimAdminDTO, ModerationLogEntryDTO } from '../../src/client/types'

const THAI = /[\u0E00-\u0E7F]/

/** The labels the open disclosure always renders (see the copy object). */
const LABELS = [
  'confidential', 'model', 'province', 'shop', 'reason', 'opened', 'completed', 'loaner', 'carUsable',
  'notes', 'parts', 'partNumber', 'category', 'description', 'sku', 'ordered', 'arrived', 'expected',
] as const
const COPY = moderationContentCopy as Record<(typeof LABELS)[number], { th: string; en: string }>

function renderIn(mode: 'th' | 'en', element: React.ReactElement): string {
  lang = mode
  try {
    return renderToStaticMarkup(element)
  } finally {
    lang = 'th'
  }
}

/** One claim with every private field filled in. */
const claim: ClaimAdminDTO = {
  id: 'claim-1',
  userId: 'user-owner-1',
  model: 'model3',
  province: 'bangkok',
  shopId: null,
  shopOther: 'Tesla ราชมาร์ก (ลาดพร้าว)', // typed "other" shop text
  reasonId: 'accident-collision',
  reasonOther: 'ชนเสาในที่จอดรถ',
  incidentDate: '2026-01-10',
  submittedDate: '2026-01-12',
  completedDate: '2026-02-03',
  loanerCar: false,
  carUsable: 'parked_at_service',
  parts: [
    {
      id: 'a1b2c3d4',
      partId: 'bumper',
      partOther: null,
      orderedDate: '2026-01-15',
      arrivedDate: '2026-01-28',
      expectedArrivalDate: '2026-01-26',
      partDescription: 'กันชนหน้ามีรอยบุบ สีขาว',
      partSku: '1044321-00-A',
    },
    {
      id: 'e5f6a7b8',
      partId: 'other',
      partOther: 'หลังคาซันรูฟ',
      orderedDate: null,
      arrivedDate: null,
      expectedArrivalDate: null,
      partDescription: null,
      partSku: null,
    },
  ],
  notes: 'โทร 081-234-5678 ทะเบียน กก 1234',
  status: 'completed',
  isHidden: false,
  createdAt: '2026-01-12T00:00:00.000Z',
  updatedAt: '2026-01-12T00:00:00.000Z',
}

describe('ModerationContent (the open "Review content" disclosure)', () => {
  it('English: every field and value, labelled in English, no Thai copy', () => {
    const html = renderIn('en', <ModerationContent claim={claim} />)
    // Every always-rendered label. The toggle (show/hide) is the page's;
    // ongoing and the tri-state answers (yes/no, drivable/…) render one
    // value per claim and are asserted on their own.
    for (const key of LABELS) expect(html).toContain(COPY[key].en)
    // Values: model, province, typed shop, reason + typed text, dates.
    expect(html).toContain('Model 3')
    expect(html).toContain('Bangkok')
    expect(html).toContain('Tesla ราชมาร์ก (ลาดพร้าว)')
    expect(html).toContain('Accident collision — ชนเสาในที่จอดรถ')
    expect(html).toContain('>10 Jan 2026<')
    expect(html).toContain('>12 Jan 2026<')
    expect(html).toContain('>3 Feb 2026<')
    expect(html).toContain('>No<')
    expect(html).toContain('>Parked at Tesla Service<')
    // Parts, in order: category, description, part number, dates.
    expect(html).toContain('Part 1')
    expect(html).toContain('Part 2')
    expect(html).toContain('>Front bumper<')
    expect(html).toContain('กันชนหน้ามีรอยบุบ สีขาว')
    expect(html).toContain('>1044321-00-A<')
    expect(html).toContain('>15 Jan 2026<')
    expect(html).toContain('>28 Jan 2026<')
    expect(html).toContain('>26 Jan 2026<')
    expect(html).toContain('หลังคาซันรูฟ')
    // Notes.
    expect(html).toContain('โทร 081-234-5678 ทะเบียน กก 1234')
    // The copy itself is English (values are the owner's text, so Thai in
    // them is expected; the labels and hints are not).
    expect(html).not.toContain('โน้ตส่วนตัว')
    expect(html).not.toContain('ตรวจเนื้อหา')
    expect(html).toContain('lang="en"')
  })

  it('Thai: the same fields, labelled in Thai', () => {
    const html = renderIn('th', <ModerationContent claim={claim} />)
    for (const key of LABELS) expect(html).toContain(COPY[key].th)
    expect(html).toContain('Model 3')
    expect(html).toContain('กรุงเทพมหานคร')
    expect(html).toContain('อุบัติเหตุชน — ชนเสาในที่จอดรถ')
    expect(html).toContain('>10 ม.ค. 2569<')
    expect(html).toContain('>12 ม.ค. 2569<')
    expect(html).toContain('>3 ก.พ. 2569<')
    expect(html).toContain('>ไม่มี<')
    expect(html).toContain('>ส่งจอดที่ศูนย์ Tesla<')
    expect(html).toContain('อะไหล่ชิ้นที่ 1')
    expect(html).toContain('อะไหล่ชิ้นที่ 2')
    expect(html).toContain('>กันชนหน้า<')
    expect(html).toContain('>15 ม.ค. 2569<')
    expect(html).toContain('โทร 081-234-5678 ทะเบียน กก 1234')
    expect(html).not.toContain('Private notes')
    expect(html).toContain('lang="th"')
  })

  it('a verified shop shows its name; empty answers show an em dash, never a guess', () => {
    const sparse: ClaimAdminDTO = {
      ...claim,
      shopId: 'shop-1',
      shopOther: null,
      reasonOther: null,
      incidentDate: null,
      completedDate: null,
      loanerCar: null,
      carUsable: null,
      parts: [{ id: null, partId: 'other', partOther: null, orderedDate: null, arrivedDate: null }],
      notes: null,
    }
    const en = renderIn('en', <ModerationContent claim={sparse} />)
    expect(en).toContain('>Shop A<')
    expect(en).toContain('>Accident collision<')
    expect(en).toContain('>Ongoing<')
    expect(en).toContain('>—<')
    expect(en).not.toContain('>Yes<')
    expect(en).not.toContain('>No<')
    expect(en).not.toContain('>Not drivable')
    expect(en).not.toContain('10 Jan 2026')
  })
})

describe('The private content is admin-only', () => {
  it('the moderation page for a non-admin renders no disclosure and none of the private fields', () => {
    isAdmin = false
    try {
      for (const mode of ['th', 'en'] as const) {
        const html = renderIn(mode, <ModerationPage />)
        expect(html).toContain(mode === 'th' ? 'สำหรับผู้ดูแลระบบ' : 'Admins only')
        expect(html).not.toContain('Review content')
        expect(html).not.toContain('ตรวจเนื้อหา')
        expect(html).not.toContain('moderation-content')
        expect(html).not.toContain('admin-row')
        expect(html).not.toContain('โน้ตส่วนตัว')
      }
    } finally {
      isAdmin = true
    }
  })

  it('the open disclosure is marked admin-only in copy (both languages)', () => {
    expect(renderIn('en', <ModerationContent claim={claim} />)).toContain('Everything below is admin-only')
    expect(renderIn('th', <ModerationContent claim={claim} />)).toContain('ข้อมูลด้านล่างเห็นได้เฉพาะผู้ดูแล')
  })
})

describe('moderationContentCopy (data-level guard)', () => {
  it('every pair has Thai and English text, each in its own script', () => {
    const pairs = Object.values(moderationContentCopy)
    expect(pairs.length).toBeGreaterThan(15)
    for (const { th, en } of pairs) {
      expect(th).toMatch(THAI)
      expect(en.length).toBeGreaterThan(0)
      expect(en).not.toMatch(THAI)
    }
  })
})

describe('formatDateTimeInstant (instants, Bangkok wall clock)', () => {
  it('2026-11-30T18:00:00Z is 1 Dec 2026, 01:00 in Bangkok (both languages)', () => {
    expect(formatDateTimeInstant('2026-11-30T18:00:00Z', 'en')).toBe('1 Dec 2026, 01:00')
    expect(formatDateTimeInstant('2026-11-30T18:00:00Z', 'th')).toBe('1 ธ.ค. 2569 01:00')
  })

  it('a few minutes after Bangkok midnight is the new day, where the UTC date is still yesterday', () => {
    expect(formatDateTimeInstant('2026-11-30T17:05:00Z', 'en')).toBe('1 Dec 2026, 00:05')
    // formatDate (a CALENDAR-date formatter) shows the UTC day for the same
    // string — which is exactly why the log must not use it.
    expect(formatDate('2026-11-30T17:05:00Z', 'en')).toBe('30 Nov 2026')
  })

  it('a Bangkok-offset instant and a same-day instant format the same way', () => {
    expect(formatDateTimeInstant('2026-12-01T00:30:00+07:00', 'en')).toBe('1 Dec 2026, 00:30')
    expect(formatDateTimeInstant('2026-12-01T10:30:00Z', 'en')).toBe('1 Dec 2026, 17:30')
  })

  it('defaults to Thai and shows an em dash for absent or unparseable input', () => {
    expect(formatDateTimeInstant('2026-11-30T18:00:00Z')).toBe('1 ธ.ค. 2569 01:00')
    expect(formatDateTimeInstant(null)).toBe('—')
    expect(formatDateTimeInstant(undefined, 'en')).toBe('—')
    expect(formatDateTimeInstant('', 'en')).toBe('—')
    expect(formatDateTimeInstant('not a date', 'en')).toBe('—')
  })

  it('formatDate keeps its calendar-date behaviour', () => {
    expect(formatDate('2026-11-30', 'en')).toBe('30 Nov 2026')
    expect(formatDate('2026-11-30')).toBe('30 พ.ย. 2569')
    expect(formatDate(null, 'en')).toBe('—')
  })
})

describe('ModerationLogList uses the instant formatter', () => {
  const entries: ModerationLogEntryDTO[] = [
    { id: 1, action: 'hide', actorEmail: 'mod@example.com', note: 'spam', createdAt: '2026-11-30T18:00:00Z' },
  ]
  it('shows the Bangkok day + time, not the UTC date', () => {
    const en = renderIn('en', <ModerationLogList entries={entries} />)
    expect(en).toContain('1 Dec 2026, 01:00</time>')
    expect(en).not.toContain('30 Nov 2026')
    const th = renderIn('th', <ModerationLogList entries={entries} />)
    expect(th).toContain('1 ธ.ค. 2569 01:00')
    expect(th).not.toContain('30 พ.ย. 2569')
  })
})
