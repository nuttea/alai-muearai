/**
 * E2E: the minimal claim lifecycle for the shared throwaway guest — create a claim with
 * ONE waiting part (model, reason, part, Tesla's expected date), see it on
 * the claim page with the running wait, mark it arrived, then delete it with
 * the two-step confirm and observe the empty list.
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/global-setup.ts).
 *
 * Also checks the claim page's section order: the parts list and its
 * "Arrived" action precede the optional sections and are in view on load
 * (issue #20; the same DOM serves desktop and the phone project).
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/global-setup.ts).
 *
 * Tags: e2e, playwright, claims, parts, waiting, arrival, delete, mobile, reading-order
 * Model: glm-5.4 (ZCode)
 * Related: e2e/global-setup.ts, src/client/components/ClaimForm.tsx,
 *          src/client/pages/ClaimDetailPage.tsx
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * Every assertion is written to pass in Thai and in English.
 */

import { readFileSync } from 'node:fs'

import { expect, test } from './fixtures'
// The app's calendar clock is Bangkok time, whatever zone the runner is in.
import { bangkokDateISO } from '../src/shared/clock'

import { STATE_PATH } from './global-setup'
import { CLAIM_ID_PATTERN } from './helpers'

// Signed in as the run's shared throwaway guest (see e2e/global-setup.ts).
test.use({ storageState: STATE_PATH })

const EXPECTED = '2026-12-15'
const ARRIVED = '2026-11-25'
/** Route of one claim's page; the capture group is the claim id. */
const CLAIM_ROUTE = /#\/claims\/([0-9a-f]{24})$/

test('minimal claim: four answers + one part → claim page → arrived → delete → that claim is gone', async ({ page }) => {
  await page.goto('#/claims/new')

  // The required answers.
  await page.getByLabel(/รุ่นรถ|Model/).selectOption('model3')
  await page.getByLabel(/สาเหตุที่เข้าซ่อม|Reason/).selectOption('mechanical-failure')
  // Claim start is a required date; the "Opened today" shortcut fills it in one tap.
  // The app fills the BANGKOK calendar date (never the runner's local or UTC
  // date: both have been a day off around midnight).
  const today = bangkokDateISO()
  const opened = page.locator('form.form > .form-grid input[type=date]').first()
  await page.getByRole('button', { name: /เปิดวันนี้|Opened today/ }).click()
  await expect(opened).toHaveValue(today)

  // One waiting part on the starter row: pick it, give Tesla's estimate.
  const partSelect = page.locator('#part-select-0')
  await partSelect.selectOption('bumper')
  const part = page.locator('.part-card').first()
  await expect(part.getByRole('button', { name: /กำลังรอ|Waiting/ })).toHaveAttribute('aria-pressed', 'true')
  await part.locator('input[type=date]').first().fill(EXPECTED)

  await page.locator('.form-actions .btn-primary').click()
  // Record the id of the claim this test created, from the URL save landed on.
  await expect(page).toHaveURL(CLAIM_ROUTE)
  const claimId = (page.url().match(CLAIM_ROUTE) ?? [])[1]
  expect(claimId, 'claim id captured from the claim page URL').toMatch(CLAIM_ID_PATTERN)
  const claimLink = page.locator(`a[href="#/claims/${claimId}"]`)

  // The claim page lists the part as a labelled card with the estimate and a
  // running wait (0 days today), plus a full-size "arrived" action.
  const line = page.locator('.part-line')
  await expect(line).toHaveCount(1)
  // The date renders in the UI language, formatted (Thai by default).
  await expect(line).toContainText(/15 ธ\.ค\. 2569|15 Dec 2026/)
  await expect(line).toContainText(/กันชน|Bumper/)
  await expect(line).toContainText(/รอมาแล้ว 0 วัน|waiting 0 days/)

  // The parts list and its "Arrived" action come FIRST: above the optional
  // sections (Details, and the missing-data / cost cards when they are
  // shown) in the document and on screen alike — one DOM at every width, so
  // no project is exempt. The optional cards are absent on this claim
  // (it has an expected date and no car answer), hence "where present".
  await page.evaluate(() => window.scrollTo(0, 0))
  const order = await page.evaluate(() => {
    const top = (el: Element) => Math.round(el.getBoundingClientRect().top)
    const all = [...document.querySelectorAll('.shell-main *')]
    const pos = (el: Element) => all.indexOf(el)
    const parts = document.querySelector('.parts-list-card')
    if (!parts) return null
    const optional = [...document.querySelectorAll('.details-card, .missing-card, .cost-card')]
    return {
      partsTop: top(parts),
      partsPos: pos(parts),
      optional: optional.map((el) => ({
        cls: [...el.classList].find((c) => c.endsWith('-card')),
        top: top(el),
        pos: pos(el),
      })),
    }
  })
  expect(order, 'the claim page shows its parts list').not.toBeNull()
  expect(order!.optional.map((o) => o.cls)).toContain('details-card')
  for (const o of order!.optional) {
    expect(o.pos, `${o.cls} comes after the parts list in the document`).toBeGreaterThan(order!.partsPos)
    expect(o.top, `${o.cls} sits below the parts list on screen`).toBeGreaterThan(order!.partsTop)
  }
  // ...and the action needs no scrolling when the page opens (390×844 in
  // the phone project, 1280×800 on desktop).
  const arrived = line.getByRole('button', { name: /มาแล้ว|Arrived/ })
  await expect(arrived).toBeInViewport()

  // Record the arrival.
  await line.getByRole('button', { name: /มาแล้ว|Arrived/ }).click()
  await line.locator('input[type=date]').fill(ARRIVED)
  await line.getByRole('group', { name: /บันทึกวันอะไหล่มาถึง|Record arrival date/ })
    .getByRole('button', { name: /^(บันทึก|Save)$/ }).click()
  await expect(line).toContainText(/25 พ\.ย\. 2569|25 Nov 2026/)
  await expect(line.locator('input[type=date]')).toHaveCount(0)

  // Delete: arm the ConfirmButton, then confirm.
  await page.getByRole('button', { name: /ลบเคลม|Delete claim/ }).click()
  const confirmDelete = page.getByRole('button', { name: /ยืนยันลบ|Confirm delete/ })
  await expect(confirmDelete).toBeVisible()
  await confirmDelete.click()

  await expect(page).toHaveURL(/#\/claims$/)
  // Exactly this claim is gone. A fresh load asks the list again instead of
  // trusting the page's post-delete state.
  await page.reload()
  await expect(claimLink).toHaveCount(0)
  // ...and the owner's own direct fetch of it answers not found (the session
  // cookie rides along; a GET needs no CSRF token).
  const gone = await page.evaluate(async (id) => {
    const res = await fetch(`/api/claims/${id}`, { credentials: 'include' })
    return { status: res.status }
  }, claimId)
  expect(gone.status, `GET /api/claims/${claimId} after delete`).toBe(404)
})
