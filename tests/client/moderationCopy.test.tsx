/**
 * Bilingual copy for the moderation feature (issue #7 / T6): the owner's
 * "hidden from public statistics" notice and the admin's note form + log
 * read in the UI language only — nothing Thai-only, nothing English-only.
 *
 * Rendered with react-dom/server in the node env, like bilingualCopy.test.tsx.
 *
 * Tags: tests, client, i18n, moderation
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ModerationNote.tsx,
 *   src/client/components/ClaimCard.tsx, tests/client/bilingualCopy.test.tsx,
 *   tests/worker/moderationLog.test.ts
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
vi.mock('../../src/client/context', () => ({
  useApp: () => ({
    lang,
    setLang: () => {},
    session: { id: 'u1', identity: 'guest', isAdmin: false, name: null, email: null },
    sessionLoading: false,
    meta: null,
    metaLoading: false,
  }),
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import {
  HiddenNotice,
  ModerationLogList,
  ModerationNoteForm,
  isValidNote,
  moderationCopy,
} from '../../src/client/components/ModerationNote'
import { ClaimCard } from '../../src/client/components/ClaimCard'
import type { Claim, ModerationLogEntryDTO } from '../../src/client/types'

const THAI = /[\u0E00-\u0E7F]/

function renderIn(mode: 'th' | 'en', element: React.ReactElement): string {
  lang = mode
  try {
    return renderToStaticMarkup(element)
  } finally {
    lang = 'th'
  }
}

const hiddenClaim = {
  id: 'claim-1',
  model: 'model3',
  province: 'bangkok',
  shopId: null,
  shopOther: 'Tesla Service Center',
  reasonId: 'accident-collision',
  reasonOther: null,
  incidentDate: null,
  submittedDate: '2026-01-12',
  completedDate: null,
  loanerCar: null,
  carUsable: null,
  parts: [],
  notes: null,
  status: 'ongoing',
  isHidden: true,
  createdAt: '2026-01-12T00:00:00.000Z',
  updatedAt: '2026-01-12T00:00:00.000Z',
} as Claim

const entries: ModerationLogEntryDTO[] = [
  {
    id: 1,
    action: 'hide',
    actorEmail: 'mod@example.com',
    note: 'spam',
    createdAt: '2026-11-01T09:00:00.000Z',
  },
  {
    id: 2,
    action: 'unhide',
    actorEmail: 'mod@example.com',
    note: 'looked again',
    createdAt: '2026-11-02T09:00:00.000Z',
  },
]

describe('HiddenNotice (owner copy, rendered)', () => {
  it('English mode is English and tagged lang="en"', () => {
    const html = renderIn('en', <HiddenNotice />)
    expect(html).toContain('lang="en"')
    expect(html).toContain('hid this claim from public statistics')
    expect(html).toContain('still yours to edit or delete')
    expect(html).not.toMatch(THAI)
  })

  it('Thai mode is Thai and tagged lang="th"', () => {
    const html = renderIn('th', <HiddenNotice />)
    expect(html).toContain('lang="th"')
    expect(html).toContain('ผู้ดูแลซ่อนเคลมนี้จากสถิติสาธารณะ')
    expect(html).toContain('แก้ไขหรือลบได้ตามปกติ')
    expect(html).not.toContain('public statistics')
  })
})

describe('ClaimCard with a hidden claim', () => {
  it('shows the hidden notice + pill in the UI language, and nothing for a visible claim', () => {
    const en = renderIn('en', <ClaimCard claim={hiddenClaim} meta={null} />)
    expect(en).toContain('class="pill pill-hidden" lang="en">Hidden</span>')
    expect(en).toContain('A moderator hid this claim')
    expect(en).not.toMatch(THAI)

    const th = renderIn('th', <ClaimCard claim={hiddenClaim} meta={null} />)
    expect(th).toContain('class="pill pill-hidden" lang="th">ถูกซ่อน</span>')
    expect(th).toContain('ผู้ดูแลซ่อนเคลมนี้')
    expect(th).not.toContain('A moderator hid')

    const visible = renderIn('en', <ClaimCard claim={{ ...hiddenClaim, isHidden: false }} meta={null} />)
    expect(visible).not.toContain('hidden-notice')
    expect(visible).not.toContain('pill-hidden')
  })
})

describe('ModerationNoteForm (admin copy, rendered)', () => {
  const form = (action: 'hide' | 'restore') => (
    <ModerationNoteForm action={action} busy={false} onSubmit={() => {}} onCancel={() => {}} />
  )

  it('English mode: reason label, hint and confirm read English, tagged lang="en"', () => {
    const hide = renderIn('en', form('hide'))
    expect(hide).toContain('lang="en">Reason (required)</label>')
    expect(hide).toContain('State the reason')
    expect(hide).toContain('lang="en">Confirm hide</button>')
    expect(hide).toContain('lang="en">Cancel</button>')
    expect(hide).not.toMatch(THAI)
    const restore = renderIn('en', form('restore'))
    expect(restore).toContain('lang="en">Confirm restore</button>')
    expect(restore).not.toContain('Confirm hide')
  })

  it('Thai mode: the same form reads Thai, tagged lang="th"', () => {
    const restore = renderIn('th', form('restore'))
    expect(restore).toContain('lang="th">เหตุผล (จำเป็น)</label>')
    expect(restore).toContain('ยืนยันกู้คืน</button>')
    expect(restore).toContain('ยกเลิก</button>')
    expect(restore).not.toContain('Confirm restore')
    expect(renderIn('th', form('hide'))).toContain('ยืนยันซ่อน</button>')
  })

  it('the confirm button is disabled until a valid note exists', () => {
    // A fresh form has an empty note: it must render disabled.
    expect(renderIn('en', form('hide'))).toMatch(/<button[^>]*class="btn btn-danger btn-sm"[^>]*disabled/)
  })
})

describe('ModerationLogList (admin copy, rendered)', () => {
  it('lists each action with actor and note in the UI language', () => {
    const en = renderIn('en', <ModerationLogList entries={entries} />)
    expect(en).toContain('Hid from public stats')
    expect(en).toContain('Restored to public stats')
    expect(en).toContain('by mod@example.com')
    expect(en).toContain('“spam”')
    expect(en).toContain('“looked again”')
    expect(en).not.toMatch(THAI)

    const th = renderIn('th', <ModerationLogList entries={entries} />)
    expect(th).toContain('ซ่อนจากสาธารณะ')
    expect(th).toContain('กู้คืนเข้าสถิติ')
    expect(th).toContain('โดย mod@example.com')
    expect(th).not.toContain('Restored to public stats')
  })

  it('empty history has a bilingual empty state', () => {
    expect(renderIn('en', <ModerationLogList entries={[]} />)).toContain('No moderation actions yet')
    expect(renderIn('th', <ModerationLogList entries={[]} />)).toContain('ยังไม่มีการดำเนินการ')
  })
})

describe('isValidNote (mirrors the worker rule)', () => {
  it('accepts a trimmed 1-200 char note and refuses the rest', () => {
    expect(isValidNote('spam')).toBe(true)
    expect(isValidNote('  x  ')).toBe(true)
    expect(isValidNote('y'.repeat(200))).toBe(true)
    expect(isValidNote('')).toBe(false)
    expect(isValidNote('   ')).toBe(false)
    expect(isValidNote('y'.repeat(201))).toBe(false)
  })
})

describe('moderationCopy (data-level guard)', () => {
  it('every pair has non-empty Thai and English text, each in its own script', () => {
    const pairs: Array<{ th: string; en: string }> = []
    const walk = (value: unknown) => {
      if (typeof value === 'object' && value !== null) {
        if ('th' in value && 'en' in value) pairs.push(value as { th: string; en: string })
        else Object.values(value).forEach(walk)
      }
    }
    walk(moderationCopy)
    expect(pairs.length).toBeGreaterThan(10)
    for (const { th, en } of pairs) {
      expect(th).toMatch(THAI)
      expect(th.length).toBeGreaterThan(0)
      expect(en.length).toBeGreaterThan(0)
      expect(en).not.toMatch(THAI)
    }
  })
})
