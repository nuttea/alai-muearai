/**
 * Shared E2E labels, matched in BOTH languages so a spec survives a lang
 * toggle. The UI default is Thai.
 *
 * LOCAL ONLY: the Playwright webServer runs `wrangler dev` on the local-test
 * entry point (src/worker/index.local-test.ts) with `--env dev` and
 * `.dev.vars.e2e`, which holds Cloudflare's official always-pass Turnstile
 * TEST keys. The widget renders and auto-solves anywhere, and that one
 * handler accepts the test secret without the action/hostname binding it
 * requires of real keys (src/worker/auth/turnstile.ts). The deployable entry
 * point refuses the test secret with 503, so a DEPLOYED environment needs
 * its own real keys and hostnames — never point these tests at a deploy.
 *
 * Tags: e2e, playwright, guest, recovery-key, turnstile
 * Model: glm-5.4 (ZCode)
 * Related: playwright.config.ts, .dev.vars.e2e, e2e/global-setup.ts,
 *          src/worker/index.local-test.ts, src/client/pages/SignInPage.tsx,
 *          src/client/components/RecoveryKeyPanel.tsx
 */

import { expect, type Page } from '@playwright/test'

/** The guest-create button on the sign-in page. */
/** A claim id as it appears in the page URL `#/claims/<id>`. */
export const CLAIM_ID_PATTERN = /^[0-9a-f]{24}$/
/** The guest-create button on the sign-in page. */
export const GUEST_BUTTON = /^(เริ่มใช้งาน|Continue)$/
// Single-language since the bilingual pass: Thai 'เสร็จสิ้น' or English 'Done'.
export const DONE_BUTTON = /^(เสร็จสิ้น|Done)$/

/**
 * Acknowledge the show-once recovery key: Done stays disabled until the save
 * checkbox is ticked. Call it while the key panel is on screen; it ends on
 * #/claims.
 */
export async function acknowledgeKey(page: Page): Promise<void> {
  const done = page.getByRole('button', { name: DONE_BUTTON })
  await expect(done).toBeDisabled()
  await page.locator('.save-check input[type=checkbox]').check()
  await expect(done).toBeEnabled()
  await done.click()
  await expect(page).toHaveURL(/#\/claims$/)
  await expect(page.getByRole('heading', { name: /^(เคลมของฉัน|My claims)$/ })).toBeVisible()
}
