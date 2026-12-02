/**
 * E2E: the sign-in page's surfaces — anonymous-first, with Google optional.
 *
 * The guest path is the default and needs no third-party identity script: the
 * Google section is a closed disclosure and accounts.google.com is NOT loaded
 * until it is opened. Opening it renders the official GIS button and iframe.
 *
 * Tags: e2e, playwright, signin, google-identity-services, guest, turnstile
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/SignInPage.tsx, e2e/helpers.ts, playwright.config.ts,
 *          .dev.vars.e2e
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * Every assertion is written to pass in Thai and in English.
 */

import { expect, test } from './fixtures'

import { GUEST_BUTTON } from './helpers'

test('signin page is anonymous-first; Google renders only when its section is opened', async ({ page }) => {
  await page.goto('#/signin')

  // Default surface: the guest button (Turnstile test keys solve client-side
  // and enable it; in automated Chromium the dummy widget issues its token
  // without inserting a widget iframe, so the enabled state is the signal).
  const guestButton = page.getByRole('button', { name: GUEST_BUTTON })
  await expect(guestButton).toBeVisible()
  await expect(guestButton).toBeEnabled({ timeout: 60_000 })
  await expect(page.locator('script[src*="accounts.google.com"]')).toHaveCount(0)
  await expect(page.locator('.gsi-slot')).toHaveCount(0)

  // Recovery-key toggle switches to the recovery form.
  await expect(page.getByRole('button', { name: /รหัสกู้คืนอยู่แล้ว|I already have a recovery key/ })).toBeVisible()

  // Opening the optional Google section is what loads Google's script and
  // renders the official button into .gsi-slot (cross-origin iframe alongside).
  const google = page.locator('details.auth-optional')
  await google.locator('summary').click()
  await expect(google).toHaveAttribute('open', '')
  await expect(page.locator('script[src*="accounts.google.com"]')).toHaveCount(1)
  await expect(page.locator('.gsi-slot iframe')).toBeAttached({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: /Google/ }).first()).toBeVisible({ timeout: 30_000 })
})
