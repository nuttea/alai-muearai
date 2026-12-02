/**
 * E2E role matrix (issue #8, T7): a GUEST is never an administrator.
 *
 * The admin side of moderation is unit-tested (tests/worker/admin.test.ts)
 * and needs a real Google account, so no E2E journey signs in as an admin.
 * What the browser can prove is the other half of the matrix, for the
 * anonymous-first account everybody gets:
 *   1. the moderation page (#/moderation) shows its "Admins only" state to a
 *      signed-in guest — in Thai AND English, each asserted exactly in the
 *      language the page is in — and no part of the moderation UI renders;
 *   2. the header offers no Moderation link to a guest;
 *   3. the admin API agrees with the page: with the guest's real session
 *      cookie, GET /api/admin/claims answers 403 forbidden, and so do hide
 *      and restore attempts that carry a valid CSRF token — the refusal is
 *      about the ROLE, not about a missing token (that would be 403
 *      csrf_failed: the body's error code tells the two apart) — and no
 *      claim rows travel with the refusal;
 *   4. the refused hide changed nothing: the owner still reads its claim.
 *   5. signed out, the same route answers 401 and the page shows the gate.
 *
 * Desktop projects (`chromium` Thai, `chromium-en` English); the journeys
 * are not size-dependent. No account is created: the run's shared throwaway
 * guest (e2e/global-setup.ts).
 *
 * LOCAL ONLY (official always-pass Turnstile TEST keys — see e2e/helpers.ts).
 *
 * Tags: e2e, playwright, moderation, roles, guest, admin, bilingual
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/ModerationPage.tsx, src/client/App.tsx,
 *   src/worker/app.ts (admin moderation), tests/worker/admin.test.ts,
 *   e2e/global-setup.ts, e2e/fixtures.ts, docs/api.md ("Admin moderation")
 */

import type { Page } from '@playwright/test'

import { EN_PROJECT, expect, test } from './fixtures'
import { CLAIM_ID_PATTERN } from './helpers'
import { STATE_PATH } from './global-setup'

const DESKTOP_PROJECTS = ['chromium', EN_PROJECT]

/** The admin UI's own classes (ModerationPage.tsx) — never rendered for a guest. */
const ADMIN_ONLY_UI = '.toolbar, .admin-list, .admin-row-main, .admin-row-title, .moderation-content, .moderation-form'

/** A same-origin JSON helper inside the page: the session cookie rides along. */
async function api(page: Page, path: string, init: { method?: string; csrf?: boolean; body?: unknown } = {}) {
  return page.evaluate(
    async ([p, i]) => {
      const headers: Record<string, string> = {}
      if (i.body !== undefined) headers['content-type'] = 'application/json'
      if (i.csrf) {
        const meta = (await (await fetch('/api/meta', { credentials: 'same-origin' })).json()) as {
          csrfToken: string
        }
        headers['x-csrf-token'] = meta.csrfToken
      }
      const res = await fetch(p, {
        method: i.method ?? 'GET',
        credentials: 'same-origin',
        headers,
        body: i.body === undefined ? undefined : JSON.stringify(i.body),
      })
      const text = await res.text()
      let json: unknown = null
      try {
        json = JSON.parse(text)
      } catch {
        // Not JSON (e.g. a 204): the status is all the caller needs.
      }
      return { status: res.status, json }
    },
    [path, init] as const,
  )
}

/** Who the worker says we are — asserted to be a signed-in, non-admin guest. */
async function expectSignedInGuest(page: Page): Promise<void> {
  await expect(page.locator('.whoami')).toBeVisible()
  const me = await api(page, '/api/auth/me')
  const user = (me.json as { user?: { identity?: string; isAdmin?: boolean } | null }).user
  expect(user, 'signed in').not.toBeNull()
  expect(user!.identity).toBe('guest')
  expect(user!.isAdmin).toBe(false)
}

/** One claim of the signed-in guest (the shape tests/worker/helpers.ts validClaim uses). */
async function createOwnClaim(page: Page): Promise<string> {
  const res = await api(page, '/api/claims', {
    method: 'POST',
    csrf: true,
    body: {
      model: 'model3',
      province: 'bangkok',
      shopId: null,
      shopOther: null,
      reasonId: 'accident-collision',
      reasonOther: null,
      incidentDate: '2026-01-10',
      submittedDate: '2026-01-12',
      completedDate: null,
      parts: [{ partId: 'bumper', partOther: null, orderedDate: '2026-01-15', arrivedDate: null }],
      notes: null,
    },
  })
  expect(res.status, 'the guest creates its own claim').toBe(201)
  const id = (res.json as { claim?: { id?: string } }).claim?.id
  expect(id).toMatch(CLAIM_ID_PATTERN)
  return id!
}

test.describe('role matrix: a guest is not an administrator', () => {
  // Signed in as the run's shared throwaway guest — a non-admin by
  // construction (guests have no email to allowlist; admin is Google-only).
  test.use({ storageState: STATE_PATH })

  test('the moderation page shows "Admins only" to a guest, with no admin UI', async ({
    page,
  }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    const english = testInfo.project.name === EN_PROJECT

    await page.goto('#/moderation')
    await expect(page.locator('html')).toHaveAttribute('lang', english ? 'en' : 'th')
    await expectSignedInGuest(page)

    // The card, asserted exactly in the page's language (an alternation
    // would pass in the wrong one).
    const card = page.locator('.empty')
    const title = card.locator('.empty-title')
    await expect(title).toHaveAttribute('lang', english ? 'en' : 'th')
    await expect(title).toHaveText(english ? 'Admins only' : 'สำหรับผู้ดูแลระบบ')
    await expect(card.locator('.muted')).toHaveText(
      english ? 'This page requires an administrator account.' : 'หน้านี้ใช้ได้เฉพาะบัญชีผู้ดูแล',
    )
    await expect(card.getByRole('link')).toHaveAttribute('href', '#/')

    // Nothing of the moderation UI — no toolbar, no claim rows, no hide or
    // restore control — renders for a non-admin, although this account owns
    // claims.
    await expect(page.locator(ADMIN_ONLY_UI)).toHaveCount(0)
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(page.getByRole('searchbox')).toHaveCount(0)
    await expect(page.locator('.empty-title')).toHaveCount(1)
  })

  test('the header offers no Moderation link to a guest', async ({ page }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    await page.goto('#/claims')
    await expectSignedInGuest(page)
    // My claims is there for a signed-in owner; Moderation is admin-only.
    await expect(page.locator('.shell-header a[href="#/claims"]')).toBeVisible()
    await expect(page.locator('.shell-header a[href="#/moderation"]')).toHaveCount(0)
  })

  test('the admin API answers 403 to the guest session — reads and CSRF-valid hide/restore alike', async ({
    page,
  }, testInfo) => {
    test.skip(!DESKTOP_PROJECTS.includes(testInfo.project.name), 'desktop projects only')
    await page.goto('#/claims')
    await expectSignedInGuest(page)

    // A real target for the refused hide.
    const claimId = await createOwnClaim(page)
    try {
      const read = await api(page, '/api/admin/claims')
      expect(read.status).toBe(403)
      expect((read.json as { error?: { code?: string } }).error?.code).toBe('forbidden')
      expect(read.json, 'no claim rows reach a non-admin').not.toHaveProperty('claims')

      for (const action of ['hide', 'restore']) {
        const res = await api(page, `/api/admin/claims/${claimId}/${action}`, { method: 'POST', csrf: true })
        expect(res.status, `POST ${action} by a guest`).toBe(403)
        expect((res.json as { error?: { code?: string } }).error?.code, `${action}: refused by role`).toBe(
          'forbidden',
        )
      }

      // The refused hide changed nothing the owner can see.
      const own = await api(page, `/api/claims/${claimId}`)
      expect(own.status).toBe(200)
    } finally {
      // The shared account persists across runs: leave nothing behind.
      await api(page, `/api/claims/${claimId}`, { method: 'DELETE', csrf: true })
    }
  })
})

test.describe('role matrix: signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('signed out, the admin API answers 401 and the moderation page shows the sign-in gate', async ({
    page,
  }, testInfo) => {
    // One project is enough: the API answer has no language.
    test.skip(testInfo.project.name !== 'chromium', 'one project is enough (the API answer has no language)')

    const read = await page.request.get('/api/admin/claims')
    expect(read.status()).toBe(401)

    await page.goto('#/moderation')
    // A protected page shows the sign-in gate instead of any moderation UI.
    const gate = page.locator('.auth-card').filter({ hasText: /เข้าสู่ระบบเพื่อดูเคลม|Sign in to see your claims/ })
    await expect(gate).toBeVisible()
    await expect(page.locator(ADMIN_ONLY_UI)).toHaveCount(0)
    await expect(page.locator('.whoami')).toHaveCount(0)
  })
})
