/**
 * E2E (issue #6): public browsing by verified shop and by part category.
 *
 * The spec reads /api/meta and /api/stats first and asserts the matching
 * contract, the way e2e/stats.spec.ts does:
 *  - stats DISABLED (production default): #/shops still lists the verified
 *    centers (names only — that list is public reference data) with the
 *    "not published" explanation, and NO figure is shown anywhere;
 *  - stats ENABLED (dev flag): a page shows figures ONLY for a shop / part
 *    the API published a row for; everything else reads
 *    "ข้อมูลไม่เพียงพอ / Not enough data".
 *  - always: a shop page exists only for a verified id — any other id is
 *    "not found", never a page.
 *
 * NOT RUN in the issue #6 session (unrun by instruction); listed by
 * `npx playwright test --list`. The picker itself (options == the server's
 * verified list) is covered by tests/client/browse.test.tsx.
 *
 * Tags: e2e, playwright, shops, parts, privacy, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: e2e/stats.spec.ts, src/client/pages/BrowsePages.tsx,
 *          src/client/useHashRoute.ts, src/worker/stats/aggregate.ts
 */

import { expect, test } from '@playwright/test'

const NOT_ENOUGH = /ข้อมูลไม่เพียงพอ|Not enough data/
const NOT_PUBLISHED = /สถิติสาธารณะยังไม่เปิดให้ดู|Public stats are not published yet/
/** The only shape a published figure takes: a number followed by a day unit. */
const DAY_FIGURE = /\d+\s*(วัน|days)/
/** Figure containers once loading has finished (the skeleton is aria-busy). */
const FIGURES = '.stat-grid:not([aria-busy="true"]), .barlist'

interface Meta {
  shops?: Array<{ id: string }>
  parts?: Array<{ id: string }>
}

interface Stats {
  status?: string
  breakdowns?: {
    shops?: Array<{ shopId: string; medianRepairDays: number | null; medianPartWaitDays: number | null }>
    partWait?: Array<{ partId: string }>
    waiting?: Array<{ partId: string }>
    partModels?: Array<{ partId: string }>
  } | null
}

async function readApis(page: import('@playwright/test').Page): Promise<{ meta: Meta; stats: Stats }> {
  const meta = (await (await page.request.get('/api/meta')).json()) as Meta
  const stats = (await (await page.request.get('/api/stats')).json()) as Stats
  return { meta, stats }
}

test('insights page links to every verified shop and part category, with stats on or off', async ({ page }) => {
  const { meta, stats } = await readApis(page)
  await page.goto('/')
  await expect(page.locator('.hero-title')).toBeVisible()
  // With figures unpublished the page carries the honest note — and still
  // the reference-data links (names, not figures), so the pages are not
  // deep-link-only in production.
  if (stats.status !== 'ok') {
    await expect(page.getByText(NOT_PUBLISHED)).toBeVisible({ timeout: 15_000 })
  }
  const block = page.locator('.card', { hasText: /เลือกดูรายละเอียด|Browse deeper/ })
  await expect(block).toBeVisible()
  await expect(block.locator('a[href="#/shops"]')).toBeVisible()
  for (const shop of meta.shops ?? []) {
    await expect(block.locator(`a[href="#/shops/${shop.id}"]`)).toHaveCount(1)
  }
  for (const part of meta.parts ?? []) {
    await expect(block.locator(`a[href="#/parts/${part.id}"]`)).toHaveCount(1)
  }
})

test('#/shops lists exactly the verified centers, figures only where published', async ({ page }) => {
  const { meta, stats } = await readApis(page)
  await page.goto('/#/shops')
  await expect(page.locator('h1')).toContainText(
    /ศูนย์บริการและอู่ซ่อมตัวถัง Tesla ที่ตรวจสอบแหล่งที่มาแล้ว|Tesla service centers and body shops, sources checked/,
  )

  const cards = page.locator('a.browse-card')
  if (!meta.shops?.length) {
    await expect(page.getByText(/ยังไม่มีรายการศูนย์บริการที่ยืนยันแล้ว|No verified service centers yet/)).toBeVisible({
      timeout: 15_000,
    })
    return
  }
  await expect(cards).toHaveCount(meta.shops.length, { timeout: 15_000 })

  if (stats.status !== 'ok') {
    await expect(page.getByText(NOT_PUBLISHED)).toBeVisible()
    await expect(page.getByText(NOT_ENOUGH)).toHaveCount(meta.shops.length)
    expect(await page.locator('main').innerText()).not.toMatch(DAY_FIGURE)
    return
  }
  for (const shop of meta.shops) {
    const card = page.locator(`a.browse-card[href="#/shops/${shop.id}"]`)
    await expect(card).toBeVisible()
    const row = stats.breakdowns?.shops?.find((r) => r.shopId === shop.id)
    const hasMedian = row !== undefined && (row.medianRepairDays !== null || row.medianPartWaitDays !== null)
    if (hasMedian) await expect(card).toContainText(DAY_FIGURE)
    else await expect(card).toContainText(NOT_ENOUGH)
  }
})

test('a shop page shows figures only when the API published that shop', async ({ page }) => {
  const { meta, stats } = await readApis(page)
  test.skip(!meta.shops?.length, 'no verified shops in this deployment')
  for (const shop of meta.shops) {
    await page.goto(`/#/shops/${shop.id}`)
    // The page title is the shop's own name from the server list (not every
    // verified shop has "Tesla" in its name: body shops are independent
    // operators).
    await expect(page.locator('h1')).toHaveText(shop.nameEn)
    const row = stats.status === 'ok' ? stats.breakdowns?.shops?.find((r) => r.shopId === shop.id) : undefined
    if (row !== undefined) {
      // The API sends a row only when at least one figure cleared the gates.
      await expect(page.locator(FIGURES).first()).toBeVisible({ timeout: 15_000 })
    } else if (stats.status !== 'ok') {
      await expect(page.getByText(NOT_PUBLISHED)).toBeVisible({ timeout: 15_000 })
      await expect(page.locator(FIGURES)).toHaveCount(0)
    } else {
      await expect(page.getByText(NOT_ENOUGH).first()).toBeVisible({ timeout: 15_000 })
      await expect(page.locator(FIGURES)).toHaveCount(0)
    }
  }
})

test('an id that is not a verified shop is not a page', async ({ page }) => {
  await page.goto('/#/shops/not-a-verified-shop')
  await expect(page.getByText(/ไม่พบศูนย์บริการนี้|Service center not found/)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(FIGURES)).toHaveCount(0)
  // The unknown id is never echoed back as a page title (or anywhere).
  await expect(page.locator('main')).not.toContainText('not-a-verified-shop')
})

test('a part category page shows figures only when the API published that part', async ({ page }) => {
  const { meta, stats } = await readApis(page)
  for (const part of meta.parts ?? []) {
    await page.goto(`/#/parts/${part.id}`)
    await expect(page.locator('h1')).not.toBeEmpty()
    const b = stats.status === 'ok' ? stats.breakdowns : null
    const published =
      b?.partWait?.some((r) => r.partId === part.id) ||
      b?.waiting?.some((r) => r.partId === part.id) ||
      (b?.partModels?.some((r) => r.partId === part.id) ?? false)
    if (published) {
      await expect(page.locator(FIGURES).first()).toBeVisible({ timeout: 15_000 })
    } else if (stats.status !== 'ok') {
      await expect(page.getByText(NOT_PUBLISHED)).toBeVisible({ timeout: 15_000 })
      await expect(page.locator(FIGURES)).toHaveCount(0)
    } else {
      await expect(page.getByText(NOT_ENOUGH).first()).toBeVisible({ timeout: 15_000 })
      await expect(page.locator(FIGURES)).toHaveCount(0)
    }
  }
})

test('an id that is not a part category is not a page', async ({ page }) => {
  await page.goto('/#/parts/not-a-part')
  await expect(page.getByText(/ไม่พบหมวดอะไหล่นี้|Part category not found/)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(FIGURES)).toHaveCount(0)
})
