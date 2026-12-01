/**
 * E2E (desktop project only — see the recovery budget note below): the sign-in runs out while a claim form is
 * open. The save is refused, the page asks for a sign-in IN PLACE with the
 * form and its typed entries still on screen, and after a same-account
 * sign-in the interrupted save completes exactly once.
 *
 * The expiry is simulated by removing the session cookie while the page is
 * open — exactly what a tab left for weeks looks like to the Worker.
 *
 * Tags: e2e, playwright, reauth, expired-session, return-journey
 * Model: glm-5.4 (ZCode)
 * Related: src/client/useReauth.ts, src/client/components/ReauthPanel.tsx,
 *          e2e/global-setup.ts, e2e/claims.spec.ts
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project could run this file in English too, but it is
 * SKIPPED there on purpose: every run of this journey is a recovery SIGN-IN
 * (POST /api/auth/guest/recover), limited to 10 per minute per address by
 * the global limiter. One desktop run plus retries already uses most of it,
 * and the same in-place recovery path runs in English through
 * e2e/claim-draft.spec.ts ("deliberate sign-out").
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from './fixtures'

import { AUTH_DIR, STATE_PATH } from './global-setup'

// The run's shared guest (see e2e/global-setup.ts). Recovering is a sign-in,
// not an account creation, so it costs nothing against the creation limit.
test.use({ storageState: STATE_PATH })

test('an expired sign-in mid-edit asks to sign in again in place and completes the save once', async ({
  page,
  context,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'desktop project only (recovery-sign-in budget)')

  await page.goto('#/claims/new')
  await page.getByLabel(/รุ่นรถ|Model/).selectOption('model3')
  await page.getByLabel(/สาเหตุที่เข้าซ่อม|Reason/).selectOption('mechanical-failure')
  await page.getByRole('button', { name: /เปิดวันนี้|Opened today/ }).click()
  await page.locator('#part-select-0').selectOption('bumper')
  const partNumber = page.getByLabel(/หมายเลขอะไหล่ รายการ 1|Part number 1/)
  await partNumber.fill('1932550-EC-C')

  // Every create request this page sends (the interrupted one and any replay).
  // Each entry is "<method> <status>".
  const creates: string[] = []
  page.on('response', (res) => {
    if (res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/claims') {
      creates.push(`POST ${res.status()}`)
    }
  })

  // The sign-in runs out: the Worker now sees an anonymous visitor, while the
  // page still believes it is signed in.
  await context.clearCookies({ name: '__Host-session' })

  const save = page.locator('.form-actions .btn-primary')
  await save.click()

  // The panel appears IN PLACE: the form was not swapped for a gate and the
  // typed entries are still on screen.
  const panel = page.locator('.reauth-panel')
  await expect(panel).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('form.form')).toBeVisible()
  await expect(partNumber).toHaveValue('1932550-EC-C')

  // Sign in again with the same account's recovery key.
  const recoveryKey = readFileSync(join(AUTH_DIR, 'recovery-key.txt'), 'utf8').trim()
  await panel.getByPlaceholder('XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX').fill(recoveryKey)
  await panel.getByRole('button', { name: /เข้าสู่ระบบด้วยรหัสนี้|Sign in with this key/ }).click()

  // The interrupted save completed once: the new claim's page, with the
  // typed part on it.
  await expect(page).toHaveURL(/#\/claims\/[0-9a-f]{24}$/, { timeout: 20_000 })
  await expect(page.locator('.part-line')).toHaveCount(1)
  await expect(page.locator('.part-line')).toContainText(/กันชน|Bumper/)
  await expect(panel).toHaveCount(0)

  const claimId = (await page.evaluate(() => location.hash)).slice('#/claims/'.length)
  // "Exactly once" is proved by counting the create REQUESTS this page made,
  // not by the size of the shared account's list: other journeys add claims
  // to the same account in parallel, and a duplicate would have another id.
  // Exactly one refused attempt and exactly one successful replay — and no
  // second creation.
  expect(creates).toEqual(['POST 401', 'POST 201'])

  // Clean up so later runs are not affected (the shared account persists).
  await page.evaluate(async (id) => {
    const meta = (await (await fetch('/api/meta', { credentials: 'same-origin' })).json()) as {
      csrfToken: string
    }
    await fetch(`/api/claims/${id}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { 'x-csrf-token': meta.csrfToken },
    })
  }, claimId)
})
