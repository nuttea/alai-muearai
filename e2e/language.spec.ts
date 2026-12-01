/**
 * E2E: the language toggle switches the whole UI between Thai and English,
 * and the choice persists across a reload.
 *
 * Runs in every project (it creates no account): in `chromium` and `phone`
 * the page starts in Thai and the test clicks over to English through the
 * real toggle; in `chromium-en` the page already starts in English (the
 * fixture seeds `am.lang`), which proves the seed and the toggle agree on
 * the same key. The assertions are written so each one is checked in the
 * language the page is in at that moment — no alternation that would pass in
 * the wrong language.
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/helpers.ts).
 *
 * Tags: e2e, playwright, bilingual, language-toggle, i18n
 * Model: glm-5.4 (ZCode)
 * Related: e2e/fixtures.ts, src/client/App.tsx (LangToggle),
 *   src/client/context.tsx (LANG_KEY), e2e/signin.spec.ts
 */

import { EN_PROJECT, expect, test } from './fixtures'

/** Signed out: the sign-in page is what a visitor sees first, in both languages. */
test.use({ storageState: { cookies: [], origins: [] } })

const EN_BUTTON = '.lang-toggle button:has-text("EN")'
const TH_BUTTON = '.lang-toggle button:has-text("ไทย")'

test('the language toggle switches the UI to English and the choice survives a reload', async ({
  page,
}, testInfo) => {
  await page.goto('#/signin')
  const html = page.locator('html')

  if (testInfo.project.name !== EN_PROJECT) {
    // Default: Thai, with no stored choice yet.
    await expect(html).toHaveAttribute('lang', 'th')
    await expect(page.locator(TH_BUTTON)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0)
    await page.locator(EN_BUTTON).click()
  }

  // English, through the real toggle: <html lang>, the pressed chip and the
  // guest button's English name (an exact match, so the Thai label is gone).
  await expect(html).toHaveAttribute('lang', 'en')
  await expect(page.locator(EN_BUTTON)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator(TH_BUTTON)).toHaveAttribute('aria-pressed', 'false')
  const continueButton = page.getByRole('button', { name: 'Continue', exact: true })
  await expect(continueButton).toBeVisible()
  await expect(page.getByRole('button', { name: 'เริ่มใช้งาน', exact: true })).toHaveCount(0)

  // Persisted in the app's own key, and honoured by a fresh load.
  expect(await page.evaluate(() => window.localStorage.getItem('am.lang'))).toBe('en')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible()
})

// English project only: it is the one that starts in English.
test('switching back to Thai restores the Thai interface', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== EN_PROJECT, 'starts in English: chromium-en project only')
  await page.goto('#/signin')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await page.locator(TH_BUTTON).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'th')
  await expect(page.getByRole('button', { name: 'เริ่มใช้งาน', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0)
})
