/**
 * E2E: the anonymous-first sign-in journeys through the real UI.
 *  1. guest create → show-once recovery key with its checkbox gate → Done →
 *     My claims;
 *  2. the return journey: sign out, open a protected page, follow the gate
 *     to the recovery form, paste the key, land back where you were;
 *  3. the add-claim intention: the signed-out hero's "Add my claim" carries
 *     through guest creation and the key acknowledgment to the new-claim
 *     form (desktop project only — the path has no phone-specific branch).
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/helpers.ts).
 *
 * Tags: e2e, playwright, guest, recovery-key, show-once, return-journey, gate
 * Model: glm-5.4 (ZCode) (ZCode)
 * Related: e2e/helpers.ts, src/client/returnTo.ts, src/client/pages/StatsPage.tsx,
 *          src/client/pages/SignInPage.tsx,
 *          src/client/components/RecoveryKeyPanel.tsx,
 *          src/client/components/SessionGate.tsx
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * It still runs in the desktop `chromium` project only (size / account
 * budget), so it is SKIPPED in `chromium-en`.
 */

import { readFileSync } from 'node:fs'

import { expect, test } from './fixtures'

import { returnKeyPath, returnStatePath } from './global-setup'
import { DONE_BUTTON, GUEST_BUTTON } from './helpers'

// These journeys create accounts through the real UI. A retry of a test that
// already created one would create another, and a run must stay inside the
// five-creations-per-minute limit (setup mints two, these add two).
test.describe.configure({ retries: 0 })

// The three UI sign-up journeys run in the desktop project ONLY. Guest creation
// is limited to 5 per minute per address and every local test is one address:
// setup mints two accounts, the UI journeys two more — one retry of headroom.
test('guest create journey lands on My claims after acknowledging the key', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'desktop project only (creation budget)')
  await page.goto('#/signin')

  // Google is optional: its script is not loaded until the section opens.
  await expect(page.locator('script[src*="accounts.google.com"]')).toHaveCount(0)

  // Disabled until the Turnstile widget auto-solves and issues a single-use
  // token; the worker fail-closes without one.
  const guestButton = page.getByRole('button', { name: GUEST_BUTTON })
  await expect(guestButton).toBeDisabled()
  await expect(guestButton).toBeEnabled({ timeout: 45_000 })
  await guestButton.click()

  // Show-once recovery key panel takes over the page.
  const keyPanel = page.locator('.recovery-key')
  await expect(keyPanel).toBeVisible({ timeout: 15_000 })
  const key = ((await keyPanel.textContent()) ?? '').trim()
  expect(key.length).toBeGreaterThan(0)
  // The key must never travel in the URL.
  expect(page.url()).not.toContain(key)

  // Checkbox gate: Done stays disabled until the save-acknowledgment is ticked.
  const done = page.getByRole('button', { name: DONE_BUTTON })
  await expect(done).toBeDisabled()
  await page.locator('.save-check input[type=checkbox]').check()
  await expect(done).toBeEnabled()
  await done.click()

  await expect(page).toHaveURL(/#\/claims$/)
  await expect(page.locator('.whoami')).toBeVisible()
  // The key is gone from the page once acknowledged.
  await expect(page.locator('.recovery-key')).toHaveCount(0)
})

// Its OWN throwaway guest (minted once per run by global setup): signing out
// revokes a session, so this journey must not use the session other tests share.
test.describe('the return journey', () => {
  // The desktop project's own return account (global setup mints it for desktop).
  test.use({
    storageState: ({}, use, testInfo) =>
      // Other projects never run this journey (skipped below) and get no file.
      use(testInfo.project.name === 'chromium' ? returnStatePath('chromium') : { cookies: [], origins: [] }),
  })

  test('signed out → gate → recovery key → back on the same page', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'desktop project only (creation budget)')
    const recoveryKey = readFileSync(returnKeyPath(testInfo.project.name), 'utf8').trim()

    await page.goto('#/claims')
    await expect(page.locator('.whoami')).toBeVisible()
    await page.getByRole('button', { name: /ออกจากระบบ|Sign out/ }).click()
    await expect(page.locator('.whoami')).toHaveCount(0)

    // A protected page now shows the gate instead of the content.
    await page.goto('#/account')
    const gate = page.locator('.auth-card').filter({ hasText: /เข้าสู่ระบบเพื่อดูเคลม|Sign in to see your claims/ })
    await expect(gate).toBeVisible()

    // The gate's own link opens the recovery form.
    await gate.getByRole('link', { name: /รหัสกู้คืน|recovery key/i }).first().click()
    await expect(page).toHaveURL(/#\/signin\/recover$/)
    await page.getByPlaceholder('XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX').fill(recoveryKey)
    await page.getByRole('button', { name: /เข้าสู่ระบบด้วยรหัสนี้|Sign in with this key/ }).click()

    // Back exactly where the gate intercepted — signed in.
    // Recovery is a network sign-in with a captcha; under parallel load it
    // can take longer than the default 5s wait.
    await expect(page).toHaveURL(/#\/account$/, { timeout: 20_000 })
    await expect(page.locator('.whoami')).toBeVisible()
    await expect(gate).toHaveCount(0)
  })
})

// Desktop project only: the intention lives in sessionStorage and the route
// is identical at every viewport (the phone project would only spend another
// guest creation against the per-IP rate limit).
test('signed-out "Add my claim" → guest create → acknowledge key → the new-claim form', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'desktop project only')

  // Fresh context = signed out, and no intention left from any earlier test.
  await page.goto('#/')
  // Scoped to the hero: the statistics-off block further down offers a
  // second link with the same name.
  const addClaim = page.locator('.hero-actions').getByRole('link', { name: /เพิ่มเคลมของฉัน|Add my claim/ })
  await expect(addClaim).toBeVisible()
  await addClaim.click()
  await expect(page).toHaveURL(/#\/signin$/)

  // Create the guest through the real UI (Turnstile test key auto-solves).
  const guestButton = page.getByRole('button', { name: GUEST_BUTTON })
  await expect(guestButton).toBeEnabled({ timeout: 45_000 })
  await guestButton.click()
  await expect(page.locator('.recovery-key')).toBeVisible({ timeout: 15_000 })

  // The intention is honoured ONLY after the key is acknowledged: while the
  // panel holds the screen the route has not moved.
  await expect(page).toHaveURL(/#\/signin$/)
  const done = page.getByRole('button', { name: DONE_BUTTON })
  await expect(done).toBeDisabled()
  await page.locator('.save-check input[type=checkbox]').check()
  await expect(done).toBeEnabled()
  await done.click()

  await expect(page).toHaveURL(/#\/claims\/new$/)
  await expect(page.locator('.whoami')).toBeVisible()
  await expect(page.locator('.recovery-key')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: /^(เขียนเคลมใหม่|New claim)$/ })).toBeVisible()

  // Consumed once: leaving the form and coming back to the claims home must
  // not bounce the owner to the form again.
  await page.getByRole('link', { name: /^(เคลมของฉัน|My claims)$/ }).first().click()
  await expect(page).toHaveURL(/#\/claims$/)
})
