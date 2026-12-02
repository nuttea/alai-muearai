/**
 * E2E (desktop project `chromium` only): TWO REAL ACCOUNTS, one browser —
 * the "signed-in account changed in another tab" guard.
 *
 * Account A = the run's shared guest (STATE_PATH, minted by global setup).
 * Account B = the return-journey account (returnStatePath/returnKeyPath,
 * also minted by global setup — this spec creates NO account).
 *
 * The journey, twice (once per dangerous action):
 *  1. the page is open as A, mid-action;
 *  2. IN THE SAME BROWSER CONTEXT the visitor signs in as B through the API
 *     (POST /api/auth/guest/recover — a sign-in, not a creation): the session
 *     cookie now belongs to B while the page still shows A;
 *  3. the page presses on as A;
 *  4. the worker must answer 409 account_mismatch, write NOTHING (for B, the
 *     cookie's account, nor for A), keep the typed entries on screen, and the
 *     page must show the in-place account-changed panel — nobody signed out.
 *
 * What this proves: the end-to-end contract (header from the live session,
 * server precondition, no write, panel) for a claim save and for the account
 * deletion, with two real guest accounts in one real browser context. What it
 * does NOT prove: a Google→Google or Google→guest account change, the
 * part-date quick action, key rotation, or the Insights "Your waits" card
 * after a silent account change — those are covered by the unit tests
 * (tests/worker/expectedOwner.test.ts, tests/client/expectedOwner.test.ts).
 *
 * Recovery budget: ONE recovery per test, two tests, desktop project only.
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — e2e/global-setup.ts).
 *
 * Tags: e2e, playwright, expected-owner, account-mismatch, two-accounts, privacy
 * Model: glm-5.4 (ZCode)
 * Related: e2e/global-setup.ts (both accounts), src/worker/auth/expectedOwner.ts,
 *          src/client/expectedOwner.ts, src/client/useReauth.ts,
 *          src/client/components/ReauthPanel.tsx, e2e/reauth.spec.ts,
 *          tests/worker/expectedOwner.test.ts, docs/api.md
 */

import { readFileSync } from 'node:fs'
import { APIRequestContext, request } from '@playwright/test'

import { expect, test, type Page } from './fixtures'

import { STATE_PATH, returnKeyPath, UI_PROJECT } from './global-setup'

const PANEL = '.reauth-panel[data-phase="account-changed"]'
const PANEL_TITLE = /บัญชีที่ลงชื่อเข้าใช้เปลี่ยนไป|The signed-in account changed/
const PART_LABEL = /หมายเลขอะไหล่ รายการ 1|Part number 1/

test.use({ storageState: STATE_PATH })

/** Random capital letters without I/O/Q (never hex- or VIN-shaped). */
function uniqueLetters(length: number): string {
  const alphabet = 'GHJKLMNPSTUVWXYZ'
  let out = ''
  for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)]
  return out
}

/** B's recovery key — the account global setup minted for the return journey. */
function returnKey(): string {
  return readFileSync(returnKeyPath(UI_PROJECT), 'utf8').trim()
}

/**
 * Sign the BROWSER CONTEXT in as another account through the API — the
 * "other tab". Returns the id the worker now answers for this browser.
 */
async function signInElsewhere(page: Page, recoveryKey: string): Promise<string> {
  return page.evaluate(
    async ({ key, token }) => {
      const meta = (await (await fetch('/api/meta', { credentials: 'same-origin' })).json()) as {
        csrfToken: string
      }
      const res = await fetch('/api/auth/guest/recover', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-csrf-token': meta.csrfToken },
        body: JSON.stringify({ recoveryKey: key, turnstileToken: token }),
      })
      if (!res.ok) throw new Error(`recover answered ${res.status} ${await res.text()}`)
      const body = (await res.json()) as { user: { id: string } | null }
      return body.user?.id ?? ''
    },
    { key: recoveryKey, token: 'e2e-account-mismatch' },
  )
}

/** Who an HTTP context is to the worker right now (null = signed out or gone). */
async function signedInAs(http: APIRequestContext): Promise<string | null> {
  const res = await http.get('/api/auth/me')
  return ((await res.json()) as { user: { id: string } | null }).user?.id ?? null
}

/** The ids of one account's own claims, plus the raw list (for a marker search). */
async function ownClaims(http: APIRequestContext): Promise<{ ids: string[]; raw: string }> {
  const res = await http.get('/api/claims')
  expect(res.status(), 'GET /api/claims must answer for a signed-in session').toBe(200)
  const raw = await res.text()
  const ids = ((JSON.parse(raw) as { claims: Array<{ id: string }> }).claims ?? []).map((c) => c.id).sort()
  return { ids, raw }
}

test('a claim saved as A after a sign-in as B in the same browser is refused: nothing is written, the entries stay', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== UI_PROJECT, 'desktop project only (recovery-sign-in budget)')
  const baseURL = testInfo.project.use.baseURL as string
  // A's own view of the data, from a SEPARATE HTTP context holding A's
  // session: the browser context is about to become B's.
  const asA = await request.newContext({ baseURL, storageState: STATE_PATH })
  try {
    const aId = await signedInAs(asA)
    expect(aId).toBeTruthy()

    await page.goto('#/claims/new')
    await page.getByLabel(/รุ่นรถ|Model/).selectOption('model3')
    await page.getByLabel(/สาเหตุที่เข้าซ่อม|Reason/).selectOption('mechanical-failure')
    await page.getByRole('button', { name: /เปิดวันนี้|Opened today/ }).click()
    await page.locator('#part-select-0').selectOption('bumper')
    // A unique, PRIVATE-looking part number the form accepts (short, not
    // VIN- or parcel-shaped — the client refuses those).
    const marker = `E2E MMX ${uniqueLetters(5)}`
    const partNumber = page.getByLabel(PART_LABEL)
    await partNumber.fill(marker)

    // The "other tab": the cookie now belongs to B; the page still shows A.
    const bId = await signInElsewhere(page, returnKey())
    expect(bId).not.toBe(aId)
    expect(await signedInAs(page.request)).toBe(bId)

    // Every create request this page sends: "<method> <status>".
    const creates: string[] = []
    page.on('response', (res) => {
      if (res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/claims') {
        creates.push(`POST ${res.status()}`)
      }
    })

    // Press Save as A.
    const refused = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/claims',
    )
    await page.locator('.form-actions .btn-primary').click()
    const response = await refused
    expect(response.status()).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('account_mismatch')
    // The request named A — the account the PAGE acts for, not the cookie's.
    expect(response.request().headers()['x-account-id']).toBe(aId)

    // The page explains in place; the form and the typed entries are still
    // on screen; nothing was swapped for a gate and nobody is signed out.
    await expect(page.locator(PANEL)).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(PANEL).getByRole('heading', { name: PANEL_TITLE })).toBeVisible()
    await expect(page.locator('form.form')).toBeVisible()
    await expect(partNumber).toHaveValue(marker)
    expect(await signedInAs(page.request)).toBe(bId)

    // Exactly one create request, refused — and no replay, no retry.
    expect(creates).toEqual(['POST 409'])
    // No claim was created — not for B (the cookie's account), not for A.
    // (The shared accounts receive claims from other journeys in parallel,
    // so the typed MARKER is what proves absence, not the list's size.)
    const claimsAfter = { a: await ownClaims(asA), b: await ownClaims(page.request) }
    expect(claimsAfter.a.raw).not.toContain(marker)
    expect(claimsAfter.b.raw).not.toContain(marker)

    // REGRESSION (bug review): a RETRY after dismissing must answer with the
    // same warning — it must not start a sign-in flow whose session probe
    // "finds" B and ends B's session in the other tab.
    await page.locator(PANEL).getByRole('button', { name: /ปิดข้อความนี้|Close this message/ }).click()
    await expect(page.locator('.reauth-panel')).toHaveCount(0)
    const signOuts: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/logout') signOuts.push(req.url())
    })
    await page.locator('.form-actions .btn-primary').click()
    await expect(page.locator(PANEL)).toBeVisible({ timeout: 15_000 })
    await expect(partNumber).toHaveValue(marker)
    await page.waitForTimeout(1500)
    // No second create attempt went out, and nobody was signed out.
    expect(creates).toEqual(['POST 409'])
    expect(signOuts).toEqual([])
    expect(await signedInAs(page.request)).toBe(bId)
    expect((await ownClaims(page.request)).raw).not.toContain(marker)
  } finally {
    await asA.dispose()
  }
})

test('deleting the account as A after a sign-in as B in the same browser is refused: B is not erased', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== UI_PROJECT, 'desktop project only (recovery-sign-in budget)')
  const baseURL = testInfo.project.use.baseURL as string
  const asA = await request.newContext({ baseURL, storageState: STATE_PATH })
  try {
    const aId = await signedInAs(asA)
    expect(aId).toBeTruthy()

    await page.goto('#/account')
    const erase = page.getByRole('button', { name: /ลบบัญชีของฉัน|Delete my account/ })
    await expect(erase).toBeVisible()

    const bId = await signInElsewhere(page, returnKey())
    expect(bId).not.toBe(aId)

    // Confirm the deletion as A: two-step button.
    await erase.click()
    const refused = page.waitForResponse(
      (res) => res.request().method() === 'DELETE' && new URL(res.url()).pathname === '/api/auth/account',
    )
    await page.getByRole('button', { name: /ใช่ ลบทุกอย่างถาวร|Yes, delete everything permanently/ }).click()
    const response = await refused
    expect(response.status()).toBe(409)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('account_mismatch')
    expect(response.request().headers()['x-account-id']).toBe(aId)

    // The page explains in place and does NOT perform the deletion.
    await expect(page.locator(PANEL)).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(PANEL).getByRole('heading', { name: PANEL_TITLE })).toBeVisible()
    expect(page.url()).toMatch(/#\/account$/)

    // B still exists and is still signed in; A still exists.
    expect(await signedInAs(page.request)).toBe(bId)
    expect(await signedInAs(asA)).toBe(aId)
  } finally {
    await asA.dispose()
  }
})
