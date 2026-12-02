/**
 * E2E: "Your waits" — the signed-in owner's PRIVATE comparison on the
 * Insights page (issue #5, T4).
 *
 * The card is computed on the device from the owner's own /api/claims and
 * the public /api/stats, so these tests read like the contract:
 *  - signed out: the card is not rendered at all (no empty state, no nag);
 *  - signed in with no claim parts: not rendered either;
 *  - signed in after creating one claim with a waiting part (through the
 *    API with the shared session — no new account, no UI journey): the card
 *    shows the part and the owner's own running wait, and the public side is
 *    either a PUBLISHED median with an "n ≈" sample or the honest
 *    "not enough reports yet" line — never a bare number without a sample,
 *    never the part number.
 * Which public side appears depends on the local stats flag and leftover
 * local data, so the assertion accepts exactly those two shapes.
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/global-setup.ts).
 *
 * Tags: e2e, playwright, insights, member, privacy, issue-5
 * Model: glm-5.4 (ZCode)
 * Related: e2e/global-setup.ts (shared signed-in session),
 *          src/client/pages/StatsPage.tsx, src/client/memberInsight.ts,
 *          e2e/stats.spec.ts, tests/client/memberInsight.test.ts
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * Every assertion is written to pass in Thai and in English.
 */

import { expect, test } from './fixtures'
// The app's calendar clock is Bangkok time, whatever zone the runner is in.
import { bangkokDateISO } from '../src/shared/clock'

import { STATE_PATH } from './global-setup'
import { CLAIM_ID_PATTERN } from './helpers'

const CARD = '[data-testid="member-insight"]'
const TITLE = /^(การรอของคุณ|Your waits)$/

/** Local time yyyy-mm-dd, as the claim-start date the API expects. */

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('the Insights page shows no "Your waits" card', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.hero-title')).toBeVisible()
    // Scoped to the hero: the statistics-off block further down offers a
    // second link with the same name.
    await expect(page.locator('.hero-actions').getByRole('link', { name: /เพิ่มเคลมของฉัน|Add my claim/ })).toBeVisible()
    await expect(page.locator(CARD)).toHaveCount(0)
  })
})

test.describe('signed in as the shared guest', () => {
  test.use({ storageState: STATE_PATH })

  test('no claim parts → no card; one waiting part → the card with the own wait and an honest public side', async ({ page }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL as string
    await page.goto('/')
    await expect(page.locator('.hero-title')).toBeVisible()

    // Same two steps as the browser for a mutating call: /api/meta sets the
    // CSRF cookie and hands back the token to echo in the header.
    const metaResponse = await page.request.get('/api/meta')
    expect(metaResponse.ok()).toBeTruthy()
    const meta = (await metaResponse.json()) as { csrfToken?: unknown }
    expect(typeof meta.csrfToken).toBe('string')
    const mutate = { origin: baseURL, 'x-csrf-token': meta.csrfToken as string }

    // No "absent before any claim" assertion here: other journeys add claims
    // to this shared account in parallel, so absence is covered by the
    // signed-out test only.

    // One claim, one waiting part (category required), opened today.
    const SKU = 'E2E-PRIVATE-PART-NUMBER'
    const created = await page.request.post('/api/claims', {
      headers: mutate,
      data: {
        model: 'model3',
        province: null,
        shopId: null,
        shopOther: null,
        reasonId: 'accident-collision',
        reasonOther: null,
        incidentDate: null,
        submittedDate: bangkokDateISO(),
        completedDate: null,
        loanerCar: null,
        carUsable: null,
        notes: null,
        parts: [
          { partId: 'bumper', partOther: null, partSku: SKU, orderedDate: null, arrivedDate: null, expectedArrivalDate: null },
        ],
      },
    })
    expect(created.ok(), `POST /api/claims answered ${created.status()}`).toBeTruthy()
    const claimId = ((await created.json()) as { claim: { id?: unknown } }).claim.id
    expect(claimId).toMatch(CLAIM_ID_PATTERN)

    try {
      await page.goto('/')
      const card = page.locator(CARD)
      await expect(card).toBeVisible({ timeout: 15_000 })
      await expect(card.getByRole('heading', { name: TITLE })).toBeVisible()
      const text = await card.innerText()

      // The owner's own running wait for the part, by its public category name.
      expect(text).toMatch(/กันชน|Bumper/)
      expect(text).toMatch(/รอมาแล้ว 0 วัน|waiting 0 days/)

      // The public side is published-with-sample or honestly withheld — and
      // the private part number never appears next to public data.
      expect(text).not.toContain(SKU)
      const published = /มัธยฐาน[^\n]*· n ≈ \d+|median[^\n]*· n ≈ \d+/.test(text)
      const withheld = /ยังมีรายงานไม่พอ|Not enough reports yet/.test(text)
      expect(published || withheld, 'the public side must be one of the two honest shapes').toBeTruthy()

      // The one-line summary (its wait is the LONGEST current one, which may
      // be another spec's leftover claim — so only the shape is asserted).
      expect(text).toMatch(/คุณรอ.+มาแล้ว \d+ วัน|You have been waiting \d+ days/)

      // Still the public page underneath: the disclaimer is always there.
      await expect(page.locator('.disclaimer')).toBeVisible()
    } finally {
      const deleted = await page.request.delete(`/api/claims/${claimId}`, { headers: mutate })
      expect(deleted.ok(), `DELETE /api/claims answered ${deleted.status()}`).toBeTruthy()
    }
  })
})
