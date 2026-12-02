/**
 * Optional-section tests (node env, no jsdom) for issue #16.
 *
 * Part 1 — the pure summary seam (optionalSummary.ts): the distinct loaner
 * and car states, the compact indication for the other optional fields, the
 * "nothing added" state, notes never leaking their text, both languages.
 *
 * Part 2 — the rendered form: ClaimForm is rendered with React's static
 * server renderer, so the <details> element can be inspected as markup for
 * its `open` attribute and summary text. Edits of claims that already
 * answered start CLOSED, and the summary still reports those answers.
 *
 * Tags: tests, claim-form, optional-section, i18n, privacy
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/optionalSummary.tsx,
 *          src/client/components/ClaimForm.tsx, tests/client/ErrorBoundary.test.tsx
 *
 * (Named .test.tsx because the rendered part uses JSX; vitest picks it up
 * like any other test file.)
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
vi.mock('../../src/client/context', () => ({
  useApp: () => ({ lang, setLang: () => {} }),
}))
// The OCR panel is irrelevant here and drags in onnxruntime-web.
vi.mock('../../src/client/components/OcrImportPanel', () => ({
  OcrImportPanel: () => null,
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import { ClaimForm } from '../../src/client/components/ClaimForm'
import { OPTIONAL_EMPTY, optionalSummary, type OptionalSummaryInput } from '../../src/client/components/optionalSummary'

const blank: OptionalSummaryInput = {
  loanerCar: null,
  carUsable: null,
  provinceId: '',
  shopId: '',
  shopOther: '',
  incidentDate: '',
  notes: '',
}

const pick = (patch: Partial<OptionalSummaryInput>) => ({ ...blank, ...patch })

describe('optionalSummary — loaner (yes / no / unanswered stay distinct)', () => {
  it('yes', () => {
    const s = optionalSummary(pick({ loanerCar: true })).th
    expect(s.startsWith('มีรถสำรอง ·')).toBe(true)
    expect(s).not.toContain('ไม่มีรถสำรอง')
    expect(s).not.toContain('ยังไม่ตอบ')
  })
  it('no', () => {
    const s = optionalSummary(pick({ loanerCar: false })).th
    expect(s.startsWith('ไม่มีรถสำรอง ·')).toBe(true)
    expect(s).not.toContain('ยังไม่ตอบ')
  })
  it('unanswered', () => {
    expect(optionalSummary(pick({})).en).toBe(OPTIONAL_EMPTY.en)
    expect(optionalSummary(pick({ provinceId: 'BKK' })).en).toContain('Loaner: not answered')
  })
  it('the three states read differently in both languages', () => {
    const th = [true, false, null].map((v) => optionalSummary(pick({ loanerCar: v, provinceId: 'x' })).th)
    const en = [true, false, null].map((v) => optionalSummary(pick({ loanerCar: v, provinceId: 'x' })).en)
    expect(new Set(th).size).toBe(3)
    expect(new Set(en).size).toBe(3)
  })
})

describe('optionalSummary — car (four states stay distinct)', () => {
  const cases: Array<[OptionalSummaryInput['carUsable'], string, string]> = [
    ['drivable', 'รถยังขับได้', 'Car: drivable'],
    ['not_drivable', 'รถใช้ไม่ได้', 'Car: not drivable'],
    ['parked_at_service', 'จอดอยู่ที่ศูนย์บริการ', 'Car: parked at service'],
    [null, 'รถ: ยังไม่ได้ตั้งค่า', 'Car: not set'],
  ]
  for (const [value, th, en] of cases) {
    it(`${en}`, () => {
      const s = optionalSummary(pick({ carUsable: value, loanerCar: false }))
      expect(s.th).toContain(th)
      expect(s.en).toContain(en)
    })
  }
  it('all four read differently', () => {
    const th = cases.map(([v]) => optionalSummary(pick({ carUsable: v, loanerCar: true })).th)
    const en = cases.map(([v]) => optionalSummary(pick({ carUsable: v, loanerCar: true })).en)
    expect(new Set(th).size).toBe(4)
    expect(new Set(en).size).toBe(4)
  })
  it('an unknown stored value is reported as not set rather than guessed', () => {
    expect(optionalSummary(pick({ carUsable: 'fly', loanerCar: true })).en).toContain('Car: not set')
  })
})

describe('optionalSummary — other optional fields, compactly', () => {
  it('nothing answered reads as nothing added yet', () => {
    expect(optionalSummary(blank)).toEqual(OPTIONAL_EMPTY)
    // Whitespace-only text is not an answer.
    expect(optionalSummary(pick({ notes: '   ', shopOther: ' ' }))).toEqual(OPTIONAL_EMPTY)
  })

  it('lists province, shop, incident date and notes as labels only', () => {
    const s = optionalSummary(pick({
      loanerCar: true,
      carUsable: 'drivable',
      provinceId: 'BKK',
      shopId: 's1',
      incidentDate: '2026-11-02',
      notes: 'odometer 12345, call Bob 081-222-3333',
    }))
    expect(s.th).toBe('มีรถสำรอง · รถยังขับได้ · จังหวัด · อู่ · วันเกิดเหตุ · โน้ต')
    expect(s.en).toBe('Loaner: yes · Car: drivable · Province · Shop · Incident date · Notes')
  })

  it('notes present shows an indicator and NEVER the note text', () => {
    const secret = 'odometer 12345, call Bob 081-222-3333'
    const s = optionalSummary(pick({ notes: secret }))
    for (const text of [s.th, s.en]) {
      expect(text).toMatch(/โน้ต|Notes/)
      expect(text).not.toContain('odometer')
      expect(text).not.toContain('Bob')
      expect(text).not.toContain('081')
    }
  })

  it('a typed shop name counts with or without the verified list', () => {
    expect(optionalSummary(pick({ shopOther: 'My Shop' })).en).toContain('Shop')
    expect(optionalSummary(pick({ shopId: 's1' })).en).toContain('Shop')
    expect(optionalSummary(blank).en).not.toContain('Shop')
  })

  it('only the fields that are set appear', () => {
    expect(optionalSummary(pick({ incidentDate: '2026-01-01', loanerCar: false })).en)
      .toBe('Loaner: no · Car: not set · Incident date')
  })
})

describe('optionalSummary — languages', () => {
  it('returns a non-empty Thai and English line for every state', () => {
    for (const patch of [{}, { loanerCar: true }, { loanerCar: false }, { carUsable: 'not_drivable' }, { notes: 'x' }]) {
      const s = optionalSummary(pick(patch))
      expect(s.th.trim().length).toBeGreaterThan(0)
      expect(s.en.trim().length).toBeGreaterThan(0)
      expect(s.en).not.toMatch(/[\u0E00-\u0E7F]/)
    }
    expect(OPTIONAL_EMPTY.th).toBe('ยังไม่ได้เพิ่มอะไร')
    expect(OPTIONAL_EMPTY.en).toBe('Nothing added yet')
  })
})

/** A saved claim; only the optional fields matter for these assertions. */
function savedClaim(patch: Record<string, unknown>) {
  return {
    id: 'c1',
    model: 'm1',
    reasonId: 'r1',
    submittedDate: '2026-11-01',
    parts: [],
    status: 'ongoing',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    version: 1,
    public: true,
    hidden: false,
    ...patch,
  } as unknown as Parameters<typeof ClaimForm>[0]['initial']
}

function renderForm(initial?: Parameters<typeof ClaimForm>[0]['initial']): string {
  return renderToStaticMarkup(
    <ClaimForm
      meta={null}
      initial={initial ?? null}
      submitLabel="Save"
      onSubmit={() => true}
    />,
  )
}

/** Text content of a markup snippet: everything between "<" and ">" is removed. */
function stripTags(markup: string): string {
  let out = ''
  let insideTag = false
  for (const ch of markup) {
    if (ch === '<') insideTag = true
    else if (ch === '>') insideTag = false
    else if (!insideTag) out += ch
  }
  return out
}

function detailsOf(html: string): { tag: string; summary: string } {
  const start = html.indexOf('<details class="card card-pad optional-details"')
  expect(start).toBeGreaterThanOrEqual(0)
  const openTagEnd = html.indexOf('>', start)
  const summaryStart = html.indexOf('<summary', openTagEnd)
  const summaryEnd = html.indexOf('</summary>', summaryStart)
  return {
    tag: html.slice(start, openTagEnd + 1),
    summary: stripTags(html.slice(summaryStart, summaryEnd)),
  }
}

describe('ClaimForm optional section (rendered)', () => {
  it('starts CLOSED for a new claim and says nothing is added', () => {
    const d = detailsOf(renderForm())
    expect(d.tag).not.toMatch(/\sopen(=|\s|>)/)
    expect(d.summary).toContain('เพิ่มเติม (ไม่บังคับ)')
    expect(d.summary).toContain('ยังไม่ได้เพิ่มอะไร')
  })

  it('starts CLOSED when editing a claim that already has a loaner answer, and summarises it', () => {
    const d = detailsOf(renderForm(savedClaim({ loanerCar: true, carUsable: 'not_drivable', province: 'BKK' })))
    expect(d.tag).not.toMatch(/\sopen(=|\s|>)/)
    expect(d.summary).toContain('มีรถสำรอง')
    expect(d.summary).toContain('รถใช้ไม่ได้')
    expect(d.summary).toContain('จังหวัด')
  })

  it('"no loaner" and notes on an edit: the summary is accurate and shows no note text', () => {
    const d = detailsOf(renderForm(savedClaim({ loanerCar: false, notes: 'private words' })))
    expect(d.tag).not.toMatch(/\sopen(=|\s|>)/)
    expect(d.summary).toContain('ไม่มีรถสำรอง')
    expect(d.summary).toContain('โน้ต')
    expect(d.summary).not.toContain('private words')
  })

  it('renders the summary in English in English mode', () => {
    lang = 'en'
    try {
      const d = detailsOf(renderForm(savedClaim({ loanerCar: true, carUsable: 'parked_at_service' })))
      expect(d.summary).toContain('Optional')
      expect(d.summary).toContain('Loaner: yes · Car: parked at service')
      expect(d.summary).not.toMatch(/[\u0E00-\u0E7F]/)
    } finally {
      lang = 'th'
    }
  })
})
