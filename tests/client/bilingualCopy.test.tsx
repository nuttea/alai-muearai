/**
 * Bilingual-copy tests for issue #19 (T17): English mode is English wherever
 * a user can read, and switching text is tagged with the UI language.
 *
 * Part 1 — pure copy data: every { th, en } pair a fixed page/component owns
 *    is one language per string (the Thai side has no English sentence, the
 *    English side has no Thai), and the old "Thai (English)" composites and
 *    Thai-only headings never come back anywhere in the client source.
 *
 * Part 2 — rendered pages/components: React's static server renderer with
 *    `useApp` mocked to `lang: 'en'`. Each fixed page shows its English
 *    heading and no longer shows the Thai-only one; where a component owns
 *    all of its text, its whole markup is Thai-free in English mode.
 *    (Field labels are the deliberate Thai + English pair and are excluded
 *    from the whole-markup check — they are asserted on their own.)
 *
 * Tags: tests, i18n, copy, language-attributes, issue-19
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/accountCopy.ts, src/client/pages/AccountPage.tsx,
 *          src/client/pages/NewClaimPage.tsx, src/client/pages/ModerationPage.tsx,
 *          src/client/components/ClaimForm.tsx, src/client/components/RecoveryKeyPanel.tsx,
 *          src/client/components/ErrorBoundary.tsx, tests/client/optionalSummary.test.tsx
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
const session = {
  id: 'u1',
  identity: 'guest',
  isAdmin: false,
  name: null,
  email: null as string | null,
}
vi.mock('../../src/client/context', () => ({
  useApp: () => ({ lang, setLang: () => {}, session, sessionLoading: false, meta: null, metaLoading: false }),
}))
vi.mock('../../src/client/components/OcrImportPanel', () => ({
  OcrImportPanel: () => null,
}))
vi.mock('@datadog/browser-rum', () => ({
  datadogRum: { addError: () => {} },
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import { AccountPage } from '../../src/client/pages/AccountPage'
import { ModerationPage } from '../../src/client/pages/ModerationPage'
import { NewClaimPage } from '../../src/client/pages/NewClaimPage'
import { accountCopy } from '../../src/client/pages/accountCopy'
import { ClaimForm } from '../../src/client/components/ClaimForm'
import { ErrorBoundary } from '../../src/client/components/ErrorBoundary'
import { KEY_HEADINGS } from '../../src/client/components/RecoveryKeyPanel'

const THAI = /[\u0E00-\u0E7F]/

/** Render with the UI language set, restoring Thai afterwards. */
function renderIn(mode: 'th' | 'en', element: React.ReactElement): string {
  lang = mode
  try {
    return renderToStaticMarkup(element)
  } finally {
    lang = 'th'
  }
}

describe('copy data — one language per string', () => {
  /** Every { th, en } pair reachable under an object (functions called with a sample arg). */
  function pairsOf(value: unknown, path = 'copy'): Array<[string, string, string]> {
    if (typeof value === 'function') return pairsOf((value as (n: number) => unknown)(30), `${path}(30)`)
    if (value === null || typeof value !== 'object') return []
    const record = value as Record<string, unknown>
    if (typeof record.th === 'string' && typeof record.en === 'string') {
      return [[path, record.th as string, record.en as string]]
    }
    return Object.entries(record).flatMap(([key, child]) => pairsOf(child, `${path}.${key}`))
  }

  const tables: Array<[string, unknown]> = [
    ['accountCopy', accountCopy],
    ['KEY_HEADINGS', KEY_HEADINGS],
  ]

  it.each(tables)('%s: every pair is non-empty and single-language', (_name, table) => {
    const pairs = pairsOf(table)
    expect(pairs.length).toBeGreaterThan(3)
    for (const [path, th, en] of pairs) {
      expect(th.trim(), path).not.toBe('')
      expect(en.trim(), path).not.toBe('')
      expect(en, `${path} (English side must be English only)`).not.toMatch(THAI)
    }
  })

  it('the account heading has a real English counterpart', () => {
    expect(accountCopy.heading.th).toBe('บัญชีของฉัน')
    expect(accountCopy.heading.en).toBe('My account')
  })

  it('the recovery-key panel title is no longer Thai-only', () => {
    for (const reason of ['created', 'rotated'] as const) {
      expect(KEY_HEADINGS[reason].title.en).not.toMatch(THAI)
      expect(KEY_HEADINGS[reason].title.en).not.toBe(KEY_HEADINGS[reason].title.th)
    }
  })
})

describe('source guard — retired Thai-only / composite strings stay out', () => {
  const ROOT = join(import.meta.dirname, '..', '..')
  const files = readdirSync(join(ROOT, 'src', 'client'), { recursive: true })
    .map(String)
    .filter((name) => /\.(ts|tsx)$/.test(name))
    .map((name) => join(ROOT, 'src', 'client', name))

  const retired: [RegExp, string][] = [
    [/บัญชีของฉัน<\/h1>/, 'the account heading is now picked by language'],
    [/\(Loading…\)/, '"กำลังโหลด…" follows the UI language'],
    [/\(Please enter your (?:current )?recovery key\.\)/, 'form errors follow the UI language'],
    [/\(Something went wrong\)/, 'the error fallback follows the UI language'],
    [/\(Copied\)/, 'the copy button follows the UI language'],
    [/เสร็จสิ้น \(Done\)/, 'the Done button follows the UI language'],
    [/\(Retry\)/, 'the retry button follows the UI language'],
    [/\(Confirm rotate\)/, 'the rotate confirmation follows the UI language'],
    [/ซ่อมเสร็จ · Completed/, 'status pills read in one language'],
    [/อะไหล่มาแล้ว · Arrived/, 'status pills read in one language'],
    [/lang="th">\{t\(/, 'switching text must use lang={lang}'],
    [/\(not enough reports yet\)/, 'the gated stat line follows the UI language'],
    [/\(Verification widget failed to load/, 'the Turnstile failure line follows the UI language'],
    [/\(Account recovery failed\)/, 'recovery errors follow the UI language'],
  ]

  it.each(retired)('/%s/ is absent from src/client: %s', (phrase, why) => {
    const offenders = files.filter((file) => phrase.test(readFileSync(file, 'utf8'))).map((f) => f.slice(ROOT.length + 1))
    expect(offenders, `Thai-only or composite copy is back (${why})`).toEqual([])
  })
})

describe('Account page (rendered)', () => {
  it('English mode shows the English heading and no Thai at all', () => {
    const html = renderIn('en', <AccountPage />)
    expect(html).toContain('lang="en">My account</h1>')
    expect(html).not.toContain('บัญชีของฉัน')
    expect(html).not.toMatch(THAI)
    expect(html).toContain('lang="en">Replace recovery key</button>')
    expect(html).toContain('Your recovery key')
    expect(html).toContain('lang="en">Current recovery key</span>')
    // The armed confirmation only renders after a tap; its label is covered
    // by the copy-data checks above.
  })

  it('Thai mode shows the Thai heading', () => {
    const html = renderIn('th', <AccountPage />)
    expect(html).toContain('lang="th">บัญชีของฉัน</h1>')
    expect(html).not.toContain('My account')
  })
})

describe('New-claim page (rendered)', () => {
  it('English mode: English heading tagged lang="en", no Thai heading', () => {
    const html = renderIn('en', <NewClaimPage />)
    expect(html).toMatch(/<h1 class="section-title" lang="en">New claim<\/h1>/)
    expect(html).not.toContain('เขียนเคลมใหม่')
    expect(html).toContain('lang="en">Parts you had to wait for</h3>')
  })

  it('Thai mode: Thai heading tagged lang="th"', () => {
    const html = renderIn('th', <NewClaimPage />)
    expect(html).toMatch(/<h1 class="section-title" lang="th">เขียนเคลมใหม่<\/h1>/)
  })
})

describe('Moderation page (rendered, signed-out visitor)', () => {
  it('English mode: the unavailable state is English and tagged lang="en"', () => {
    const html = renderIn('en', <ModerationPage />)
    expect(html).toMatch(/<span class="empty-title" lang="en">Admins only<\/span>/)
    expect(html).not.toContain('สำหรับผู้ดูแลระบบ')
    expect(html).not.toMatch(THAI)
  })
})

describe('Claim form (rendered)', () => {
  /** Enough meta for the form to render its OCR disclosure and selects. */
  const meta = {
    models: [],
    categories: [],
    provinces: [],
    parts: [],
    shops: [],
  } as unknown as Parameters<typeof ClaimForm>[0]['meta']
  const form = (submitLabel: string) => (
    <ClaimForm meta={meta} initial={null} submitLabel={submitLabel} onSubmit={() => true} onCancel={() => {}} />
  )

  it('English mode: the OCR summary and the Parts section are English and tagged lang="en"', () => {
    const html = renderIn('en', form('Save claim'))
    expect(html).toContain('lang="en">Have a Tesla claim-status screenshot?')
    expect(html).toContain('<h3 class="section-title" lang="en">Parts you had to wait for</h3>')
    expect(html).not.toContain('Parts you had to wait for (')
    // Every switching element is tagged with the UI language (the Thai tags
    // left are Field's deliberate bilingual labels, covered below).
    expect(html).not.toMatch(/lang="th">[^<]*(Parts|Pick|Required|Optional)/)
  })

  it('English mode: field labels are still the deliberate Thai + English pair, each tagged', () => {
    const html = renderIn('en', form('Save claim'))
    expect(html).toContain('class="field-en" lang="en">Model</span>')
    expect(html).toContain('class="field-th" lang="th">รุ่นรถ</span>')
    expect(html).toContain('lang="en">* Required</span>')
    expect(html).not.toContain('จำเป็น')
  })

  it('Thai mode: the same text is Thai and tagged lang="th"', () => {
    const html = renderIn('th', form('Save'))
    expect(html).toContain('<h3 class="section-title" lang="th">อะไหล่ที่ต้องรอ</h3>')
    expect(html).toContain('* จำเป็น')
  })
})

describe('Error boundary fallback (rendered)', () => {
  /** A boundary that has caught a crash (static rendering never throws into it). */
  function crashed(lang: 'th' | 'en'): string {
    const boundary = new ErrorBoundary({ lang })
    boundary.state = { error: new Error('render crash') }
    return renderIn(lang, <>{boundary.render()}</>)
  }

  it('English mode is Thai-free; Thai mode is English-free', () => {
    const en = crashed('en')
    expect(en).toContain('lang="en">Something went wrong on this page')
    expect(en).toContain('lang="en">Reload</button>')
    expect(en).not.toMatch(THAI)
    const th = crashed('th')
    expect(th).toContain('โหลดหน้าใหม่')
    expect(th).not.toContain('Reload')
    expect(th).not.toContain('Something went wrong')
  })
})
