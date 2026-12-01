/**
 * E2E (#14): a half-written claim survives a declined browser Back and an
 * accidental reload, for its owner only.
 *
 *   1. type → browser Back → "stay" on the native confirm → the form is STILL
 *      on screen with the typed value (the route never changed first);
 *   2. type → reload → the value is restored, with a notice and a discard;
 *   3. type → deliberate sign-out → sign back in with the recovery key →
 *      nothing is restored (the draft was discarded);
 *   4. the tab is signed in as one owner but holds a draft that names
 *      ANOTHER owner → reload → that draft is not handed over.
 *
 * Desktop projects only — `chromium` (Thai) and `chromium-en` (English); the
 * journeys are not size-dependent and none creates an account. The first
 * three run in both languages. The sign-out journey is `chromium` ONLY: it is
 * a recovery SIGN-IN (POST /api/auth/guest/recover, 10 per minute per address
 * globally), and the English project would otherwise double the suite's
 * recovery budget (with retries) past that limit.
 *
 * The native
 * confirm is answered through page.on('dialog'); a beforeunload prompt (the
 * reload in journey 2) is accepted — the draft is what makes that safe.
 *
 * Accounts: every journey is the run's shared throwaway guest, and NO journey
 * creates an account (the per-IP creation budget is already spent by global
 * setup and the two UI sign-in journeys). The sign-out journey runs on a
 * SECOND session of that guest, opened here through the recovery API, so the
 * session the other tests share is never revoked. The other-owner journey is
 * the same signed-in owner with a draft that names a different owner — the
 * state a shared browser's tab is in after its cookie changed elsewhere.
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/global-setup.ts).
 *
 * Tags: e2e, playwright, claim-draft, navigation-guard, reload, owner-scoped
 * Model: glm-5.4 (ZCode)
 * Related: e2e/global-setup.ts, e2e/claims.spec.ts, e2e/guest-journey.spec.ts,
 *          src/client/claimDraft.ts, src/client/components/ClaimForm.tsx,
 *          src/client/navigationGuard.ts, src/client/useHashRoute.ts
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 */

import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { request, type Dialog, type Page } from '@playwright/test'

import { EN_PROJECT, expect, test } from './fixtures'

/** The two desktop projects (Thai and English). */
const DESKTOP_PROJECTS = ['chromium', EN_PROJECT]

import {
  CLAIM_DRAFT_KEY,
  CLAIM_DRAFT_VERSION,
} from '../src/client/claimDraft'
import { AUTH_DIR, sharedKeyPath, STATE_PATH } from './global-setup'


/** Something typed that no other journey would ever produce. */
const TYPED = 'DRAFT-T12-KEEP'
/** The starter part row's free-text part number. */
const PART_NUMBER = /^(หมายเลขอะไหล่|Part number) (รายการ )?1$/
const NEW_CLAIM = /#\/claims\/new$/

/**
 * Answer the native dialogs this app raises. `confirm` = the app's own
 * leave question (Cancel = stay, OK = leave); `beforeunload` = the browser's
 * reload/close prompt, which the stored draft makes safe to accept.
 */
function answerDialogs(page: Page, onConfirm: 'stay' | 'leave'): Dialog[] {
  const seen: Dialog[] = []
  page.on('dialog', (dialog) => {
    seen.push(dialog)
    if (dialog.type() === 'confirm') {
      void (onConfirm === 'stay' ? dialog.dismiss() : dialog.accept())
    } else {
      void dialog.accept()
    }
  })
  return seen
}

async function openFormThroughHistory(page: Page): Promise<void> {
  // Enter the form from the claims home so browser Back has somewhere to go.
  await page.goto('#/claims')
  await expect(page.locator('.whoami')).toBeVisible()
  await page.goto('#/claims/new')
  await expect(page.getByLabel(PART_NUMBER)).toBeVisible()
}

async function typeDraft(page: Page): Promise<void> {
  await page.getByLabel(/รุ่นรถ|Model/).selectOption('model3')
  await page.getByLabel(PART_NUMBER).fill(TYPED)
}

/**
 * Open a SECOND session of the shared guest through the recovery API — the
 * request the recovery-key form makes — and save it as a storageState.
 * Signing this session out (the journey below) revokes only it. No account
 * is created. Local worker only: its handler accepts the Turnstile test
 * secret, exactly as global setup's guest creation does.
 */
let secondSessionPath: string | null = null
async function openSecondSession(): Promise<string> {
  if (secondSessionPath !== null) return secondSessionPath
  const path = join(AUTH_DIR, 'second-session.json')
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:8797'
  // Mutating requests must carry an Origin, as the browser sends it.
  const context = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } })
  try {
    const meta = (await (await context.get('/api/meta')).json()) as { csrfToken?: unknown }
    if (typeof meta.csrfToken !== 'string') throw new Error('claim-draft: /api/meta returned no csrfToken')
    const response = await context.post('/api/auth/guest/recover', {
      headers: { 'x-csrf-token': meta.csrfToken },
      data: {
        recoveryKey: readFileSync(sharedKeyPath(), 'utf8').trim(),
        turnstileToken: 'e2e-claim-draft-second-session',
      },
    })
    if (!response.ok()) {
      throw new Error(`claim-draft: recover answered ${response.status()} ${await response.text()}`)
    }
    mkdirSync(AUTH_DIR, { recursive: true })
    await context.storageState({ path })
  } finally {
    await context.dispose()
  }
  secondSessionPath = path
  return path
}

/** What the tab holds for the draft slot, as a summary (never printed whole). */
function draftSummary(page: Page): Promise<{ present: boolean; owner: string | null; v: unknown }> {
  return page.evaluate(
    ([key]) => {
      const raw = window.sessionStorage.getItem(key)
      if (raw === null) return { present: false, owner: null, v: null }
      const snap = JSON.parse(raw) as { ownerId?: string; v?: unknown }
      return { present: true, owner: snap.ownerId ?? null, v: snap.v ?? null }
    },
    [CLAIM_DRAFT_KEY] as const,
  )
}

test.describe('declined Back and reload keep the draft', () => {
  // Signed in as the run's shared throwaway guest.
  test.use({ storageState: STATE_PATH })

  test('browser Back, then "stay": the form is still shown with the typed value', async ({ page }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    await openFormThroughHistory(page)
    const dialogs = answerDialogs(page, 'stay')
    await typeDraft(page)

    await page.goBack()

    // Asked exactly once, and "stay" was honoured all the way: the URL came
    // back, the SAME form is rendered (not the list, not a remount) and the
    // typed value is intact.
    await expect(page).toHaveURL(NEW_CLAIM)
    expect(dialogs.filter((d) => d.type() === 'confirm')).toHaveLength(1)
    await expect(page.getByRole('heading', { name: /^(เขียนเคลมใหม่|New claim)$/ })).toBeVisible()
    await expect(page.getByLabel(PART_NUMBER)).toHaveValue(TYPED)
    await expect(page.getByLabel(/รุ่นรถ|Model/)).toHaveValue('model3')
    // No "restored" notice: this form never went away.
    await expect(page.getByRole('button', { name: /ทิ้งฉบับร่าง|Discard draft/ })).toHaveCount(0)
  })

  test('an accidental reload restores the draft for the same owner', async ({ page }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    await openFormThroughHistory(page)
    answerDialogs(page, 'stay')
    await typeDraft(page)
    expect(await draftSummary(page)).toMatchObject({ present: true, v: CLAIM_DRAFT_VERSION })

    await page.reload()

    await expect(page).toHaveURL(NEW_CLAIM)
    await expect(page.getByLabel(PART_NUMBER)).toHaveValue(TYPED)
    await expect(page.getByLabel(/รุ่นรถ|Model/)).toHaveValue('model3')
    await expect(page.getByRole('status').filter({ hasText: /นำเนื้อหาที่ยังไม่ได้บันทึก|brought back/ })).toBeVisible()

    // "Discard draft" is the explicit way out: back to the empty form.
    await page.getByRole('button', { name: /ทิ้งฉบับร่าง|Discard draft/ }).click()
    await expect(page.getByLabel(PART_NUMBER)).toHaveValue('')
    expect(await draftSummary(page)).toMatchObject({ present: false })
  })
})

test.describe('a draft is never handed to another owner', () => {
  // Signed in as the run's shared throwaway guest.
  test.use({ storageState: STATE_PATH })

  test('reload with a draft that names a different owner: the form is shown, empty', async ({ page }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    await openFormThroughHistory(page)
    answerDialogs(page, 'stay')
    await typeDraft(page)
    const typed = await page.evaluate((key) => window.sessionStorage.getItem(key), CLAIM_DRAFT_KEY)
    const mine = JSON.parse(typed ?? 'null') as { ownerId?: string } | null
    expect(mine?.ownerId).toBeTruthy()

    // On a shared browser the cookie can change behind this tab's back (it
    // is set for the whole browser, not per tab): the tab is then signed in
    // as someone else while its storage still holds the first owner's draft.
    // Reproduce that state from the snapshot that was just typed — only the
    // owner is replaced — then reload as the (different) signed-in owner.
    const foreign = { ...mine, ownerId: 'guest-someone-else-in-this-tab' }
    await page.evaluate(
      ([key, value]) => window.sessionStorage.setItem(key, value),
      [CLAIM_DRAFT_KEY, JSON.stringify(foreign)] as const,
    )

    await page.reload()

    // Signed in — provably not as the draft's owner — and shown an empty form.
    await expect(page.locator('.whoami')).toBeVisible()
    const me = await page.evaluate(async () => {
      const res = await fetch('/api/auth/me', { credentials: 'include' })
      const body = (await res.json()) as { user?: { id?: string } | null }
      return body.user?.id ?? null
    })
    expect(me).toBeTruthy()
    expect(me).not.toBe(foreign.ownerId)
    await expect(page.getByLabel(PART_NUMBER)).toBeVisible()
    await expect(page.getByLabel(PART_NUMBER)).toHaveValue('')
    await expect(page.getByLabel(/รุ่นรถ|Model/)).toHaveValue('')
    await expect(page.getByRole('button', { name: /ทิ้งฉบับร่าง|Discard draft/ })).toHaveCount(0)
  })
})

test.describe('deliberate sign-out discards the draft', () => {
  // A second session of the shared guest (see openSecondSession): signing it
  // out revokes exactly that session and no other test's.
  test.use({
    storageState: async ({}, use) => {
      await use(await openSecondSession())
    },
  })

  test('nothing is restored after signing back in as the same owner', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop project only (recovery-sign-in budget)')
    const recoveryKey = readFileSync(sharedKeyPath(), 'utf8').trim()
    await openFormThroughHistory(page)
    const dialogs = answerDialogs(page, 'stay')
    await typeDraft(page)
    expect(await draftSummary(page)).toMatchObject({ present: true })

    // Deliberate sign-out: the header button. Nothing can "stay" now, so the
    // leave question is not asked at all.
    await page.getByRole('button', { name: /ออกจากระบบ|Sign out/ }).click()
    await expect(page.locator('.whoami')).toHaveCount(0)
    expect(dialogs.filter((d) => d.type() === 'confirm')).toHaveLength(0)
    expect(await draftSummary(page)).toMatchObject({ present: false })

    // Back as the same owner, through the recovery key (as a returning guest would).
    await page.goto('#/claims/new')
    const gate = page.locator('.auth-card').filter({ hasText: /เข้าสู่ระบบเพื่อดูเคลม|Sign in to see your claims/ })
    await expect(gate).toBeVisible()
    await gate.getByRole('link', { name: /รหัสกู้คืน|recovery key/i }).first().click()
    await expect(page).toHaveURL(/#\/signin\/recover$/)
    await page.getByPlaceholder('XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX').fill(recoveryKey)
    await page.getByRole('button', { name: /เข้าสู่ระบบด้วยรหัสนี้|Sign in with this key/ }).click()
    await expect(page.locator('.whoami')).toBeVisible()

    // The same owner opens the form again — and it is EMPTY: the draft was
    // discarded on sign-out.
    await page.goto('#/claims/new')
    await expect(page.getByLabel(PART_NUMBER)).toBeVisible()
    await expect(page.getByLabel(PART_NUMBER)).toHaveValue('')
    await expect(page.getByLabel(/รุ่นรถ|Model/)).toHaveValue('')
    await expect(page.getByRole('button', { name: /ทิ้งฉบับร่าง|Discard draft/ })).toHaveCount(0)
  })
})
