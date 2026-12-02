/**
 * Honest-copy guard (issue #17): the public words must match what the app
 * does. Sign-up DOES create an account (a guest account with a recovery key)
 * and the form needs four answers plus the save, so the old promises must
 * never come back — in either language.
 *
 * Also pins the two things visitors must read BEFORE they commit: the
 * waiting-parts-only scope sentence above the Continue button, and the
 * separate-account warning above the Google button.
 *
 * Tags: tests, copy, i18n, sign-in, scope
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/pages/SignInPage.tsx, src/client/pages/StatsPage.tsx,
 *          src/client/pages/ClaimsPage.tsx, src/client/pages/NewClaimPage.tsx,
 *          src/client/components/ClaimForm.tsx, index.html, GLOSSARY.md
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..')

function filesUnder(rel: string, exts: string[]): string[] {
  const dir = join(ROOT, rel)
  if (!statSync(dir).isDirectory()) return []
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((name) => exts.some((ext) => name.endsWith(ext)))
    .map((name) => join(dir, name))
}

/** Client source plus the public copy that ships with it. */
function publicCopy(): { file: string; text: string }[] {
  const files = [
    ...filesUnder('src/client', ['.ts', '.tsx', '.css']),
    ...filesUnder('public', ['.webmanifest', '.json', '.txt', '.html']),
    join(ROOT, 'index.html'),
  ]
  return files.map((file) => ({ file, text: readFileSync(file, 'utf8') }))
}

describe('honest copy', () => {
  const copy = publicCopy()

  // Each phrase in every language it was ever written in.
  const retired: [RegExp, string][] = [
    [/three taps/i, 'the form needs four answers and the save'],
    [/สามแตะ/, 'the form needs four answers and the save'],
    [/no account needed/i, 'sign-up creates an account (no email required)'],
    [/without an account/i, 'sign-up creates an account (no email required)'],
    [/ไม่ต้องมีบัญชี/, 'sign-up creates an account (no email required)'],
  ]

  it.each(retired)('retired claim /%s/ is absent: %s', (phrase, why) => {
    const offenders = copy
      .filter(({ text }) => phrase.test(text))
      .map(({ file }) => file.slice(ROOT.length + 1))
    expect(offenders, `Dishonest copy is back (${why})`).toEqual([])
  })

  it('the sign-in card states the waiting-parts-only scope before the Continue button', () => {
    const signIn = readFileSync(join(ROOT, 'src/client/pages/SignInPage.tsx'), 'utf8')
    const thScope = 'อะไหล่ที่ต้องรออย่างน้อย 1 ชิ้น'
    const enScope = 'at least one part you had to wait for'
    const thArrived = 'อะไหล่ที่มาถึงแล้วก็รายงานได้'
    const enArrived = 'Parts that have already arrived can still be reported.'
    const continueButton = "{busy ? t('กำลังสร้างบัญชี…', 'Creating…') : t('เริ่มใช้งาน', 'Continue')}"
    const widget = '<TurnstileWidget'

    for (const sentence of [thScope, enScope, thArrived, enArrived]) {
      expect(signIn).toContain(sentence)
      expect(signIn.indexOf(sentence)).toBeLessThan(signIn.indexOf(continueButton))
      expect(signIn.indexOf(sentence)).toBeLessThan(signIn.indexOf(widget))
    }
    // The two exclusions, both languages.
    expect(signIn).toContain('คิดแค่ค่าแรง')
    expect(signIn).toContain('อะไหล่ที่มีพร้อมส่ง')
    expect(signIn).toContain('Labour-only repairs and in-stock parts are outside it.')
  })

  it('the separate-account warning is read before the Google button and its name/email disclosure', () => {
    // The Google section is its own component since #15 (shared with the
    // in-place re-authentication panel); the page no longer holds its text.
    const signIn = readFileSync(join(ROOT, 'src/client/components/GoogleSignInSection.tsx'), 'utf8')
    const thWarning = 'Google จะเปิดบัญชีแยกอีกบัญชีหนึ่ง'
    const enWarning = 'Google opens a separate account.'
    const thDisclosure = 'เราจะได้รับชื่อและอีเมลของคุณ'
    const enDisclosure = 'we receive your name and email'
    const googleButton = '<div className="gsi-slot"'

    for (const warning of [thWarning, enWarning]) {
      expect(signIn).toContain(warning)
      expect(signIn.indexOf(warning)).toBeGreaterThan(signIn.indexOf('className="auth-optional-body"'))
      expect(signIn.indexOf(warning)).toBeLessThan(signIn.indexOf(googleButton))
    }
    for (const disclosure of [thDisclosure, enDisclosure]) {
      // "No email required" must not make Google look anonymous.
      expect(signIn).toContain(disclosure)
    }
  })

  it('the four-answers wording replaces the old count in both languages', () => {
    const all = copy.map(({ text }) => text).join('\n')
    expect(all).toContain('four quick answers')
    expect(all).toContain('ตอบ 4 ข้อ แล้วกดบันทึก')
    expect(all).toContain('No email required')
    expect(all).toContain('ไม่ต้องใช้อีเมล')
  })
})
