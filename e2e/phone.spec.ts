/**
 * E2E (phone-size project only): the pages a phone owner actually uses must
 * fit the screen. Horizontal overflow is the classic mobile failure — the
 * header, a wide table or a long label pushes the page wider than the
 * viewport and every tap lands off by a scroll.
 *
 * Runs in the `phone` Playwright project (390×844, touch). In the desktop
 * project the file is skipped by name.
 *
 * Tags: e2e, playwright, mobile, responsive, overflow, touch-targets
 * Model: glm-5.4 (ZCode)
 * Related: playwright.config.ts, src/client/mobile.css, src/client/App.tsx
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * It still runs in the desktop `chromium` project only (size / account
 * budget), so it is SKIPPED in `chromium-en`.
 */

import { readFileSync } from 'node:fs'

import { expect, test } from './fixtures'

import { STATE_PATH } from './global-setup'

// Signed in as the run's shared throwaway guest (see e2e/global-setup.ts).
test.use({ storageState: STATE_PATH })


async function expectFits(page: import('@playwright/test').Page, label: string) {
  const fits = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const wide = [...document.querySelectorAll('body *')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        // Ignore anything the page itself clips (scrolling nav, code blocks).
        if (r.width === 0 || r.height === 0) return false
        for (let p = el.parentElement; p; p = p.parentElement) {
          const s = getComputedStyle(p)
          if (s.overflowX !== 'visible') return false
        }
        return r.right > vw + 1 || r.left < -1
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
    return { vw, scrollWidth: document.documentElement.scrollWidth, wide }
  })
  expect(fits.wide, `${label}: elements outside the ${fits.vw}px viewport`).toEqual([])
  expect(fits.scrollWidth, `${label}: page scrolls sideways`).toBeLessThanOrEqual(fits.vw)
}

// Signed OUT on purpose (the file default is the shared signed-in state):
// these are the pages a visitor sees before any account.
test.describe('anonymous', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

test('public and sign-in pages fit a 390px phone', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone-size project only')
  for (const route of ['#/', '#/privacy', '#/signin']) {
    await page.goto(route)
    await expect(page.locator('.shell-main h1')).toBeVisible()
    await expectFits(page, route)
  }
  // The anonymous path is the primary action and is a comfortable tap size.
  const primary = page.getByRole('button', { name: /^(เริ่มใช้งาน|Continue)$/ })
  await expect(primary).toBeVisible()
  const box = (await primary.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
})
})

test('signed-in pages fit a 390px phone', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'phone-size project only')
  for (const route of ['#/claims', '#/claims/new', '#/account']) {
    await page.goto(route)
    await expect(page.locator('.shell-main h1, .shell-main h2, .shell-main h3').first()).toBeVisible()
    await expectFits(page, route)
  }
  // Signed in, the header still ends inside the screen.
  const header = (await page.locator('.shell-header').boundingBox())!
  expect(header.width).toBeLessThanOrEqual(390)
  await expect(page.getByRole('button', { name: /ออกจากระบบ|Sign out/ })).toBeInViewport()
})
