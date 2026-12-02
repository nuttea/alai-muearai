/**
 * E2E: the public stats page follows whatever the API is configured to serve.
 *
 * The page has two honest states and nothing in between:
 *  - stats DISABLED (production default): the "not published yet" copy, and
 *    no numbers anywhere;
 *  - stats ENABLED (the dev flag, on a database that has enough claims): the
 *    shortage board, with every sample count rounded ("n ≈") — the
 *    anti-differencing promise — and still no free text.
 * Which one a local run sees depends on the dev vars and on leftover local
 * data, so the spec reads /api/stats and asserts the matching contract.
 *
 * Tags: e2e, playwright, stats, privacy, honest-copy
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/StatsPage.tsx, src/worker/stats/aggregate.ts,
 *          playwright.config.ts
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * Every assertion is written to pass in Thai and in English.
 */

import { expect, test } from './fixtures'

test('public stats page matches the API: honest disabled copy, or rounded numbers only', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.hero-title')).toBeVisible()

  const response = await page.request.get('/api/stats')
  expect(response.ok()).toBeTruthy()
  const body = (await response.json()) as {
    status?: string
    note?: unknown
    summary?: { totalClaims?: { n?: unknown; rounded?: unknown } | null }
  }

  if (body.status === 'ok') {
    // Numbers are published: the stat grid renders (not the skeleton) ...
    await expect(page.locator('.stat-grid[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('.stat-grid').first()).toBeVisible()
    // ... every sample size is shown as an approximation, never "n = 7"
    // (a small local database may publish none at all — also fine).
    const pageText = await page.locator('main').innerText()
    const sizes = pageText.match(/n\s*[≈=]\s*\d+/g) ?? []
    expect(sizes.filter((s) => !s.includes('≈'))).toEqual([])
  } else {
    // Disabled: explain why, and show no numbers at all.
    expect(body.status).toBeDefined()
    expect(body.status).not.toBe('ok')
    expect(body.note).toBeTruthy()
    // One language since the bilingual pass (the app defaults to Thai).
    await expect(page.getByText(/สถิติสาธารณะยังไม่เปิดให้ดู|Public stats are not published yet/)).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.locator('.stat-grid')).toHaveCount(0)
  }

  // Either way the hero offers the one action that needs no numbers (scoped
  // to the hero; the statistics-off block repeats the link lower down).
  await expect(page.locator('.hero-actions').getByRole('link', { name: /เพิ่มเคลมของฉัน|Add my claim/ })).toBeVisible()
})
