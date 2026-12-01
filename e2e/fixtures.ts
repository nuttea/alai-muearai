/**
 * Shared Playwright fixtures: the stock `test`, plus a `page` override that
 * starts every page of the `chromium-en` project in ENGLISH.
 *
 * Why a fixture and not `storageState`: language choice persists in
 * localStorage under `am.lang` (src/client/context.tsx initialLang) and the
 * app falls back to Thai when the key is absent. Several specs select their
 * own storageState per describe (the shared signed-in session, the return
 * account, an anonymous context), so a project-level storageState carrying
 * the key would be silently replaced by theirs. The override instead runs for
 * every page of the project, whatever storageState the test chose: before
 * any app script runs it sets `am.lang` = `en` — but only when the key is
 * absent, so it is a starting language, not a lock: a test that clicks the
 * real language toggle (e2e/language.spec.ts) still switches, and the app's
 * own persistence wins on the next load.
 *
 * Account budget: `chromium-en` re-runs the SAME specs, so every journey that
 * creates a guest through the UI guards itself on the project name
 * (`chromium` only) and is skipped here. Setup mints two accounts, the UI
 * journeys two more, the limit is five per minute per address — this project
 * adds none.
 *
 * Specs import `test` from here instead of '@playwright/test' (expect, and
 * the non-page fixtures such as `request`, keep their stock meaning).
 *
 * Tags: e2e, playwright, fixtures, bilingual
 * Model: glm-5.4 (ZCode)
 * Related: playwright.config.ts, src/client/context.tsx (LANG_KEY),
 *   e2e/language.spec.ts, e2e/moderation.spec.ts
 */

import { test as base, type Page } from '@playwright/test'

/** Project that runs the suite in English (playwright.config.ts). */
export const EN_PROJECT = 'chromium-en'

/** The app's language key and value (src/client/context.tsx). */
const LANG_KEY = 'am.lang'
const LANG_EN = 'en'

export const test = base.extend<{
  /** The page under test, opened in English for the `chromium-en` project. */
  page: Page
}>({
  page: async ({ context }, use, testInfo) => {
    if (testInfo.project.name === EN_PROJECT) {
      await context.addInitScript(
        ([key, value]) => {
          try {
            if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, value)
          } catch {
            // Storage unavailable (private mode): the app falls back to Thai.
          }
        },
        [LANG_KEY, LANG_EN] as const,
      )
    }
    const page = context.pages()[0] ?? (await context.newPage())
    await use(page)
  },
})

export { expect } from '@playwright/test'
