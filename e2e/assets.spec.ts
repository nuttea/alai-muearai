/**
 * E2E: static-asset sanity — the OCR model config (committed under public/,
 * copied verbatim into dist/ and served by the asset layer without invoking
 * the Worker) must be reachable on the single-origin worker.
 *
 * Tags: e2e, playwright, assets, ocr
 * Model: glm-5.3-flash (ZCode)
 * Related: public/ocr/models/config.json, wrangler.jsonc (assets), playwright.config.ts
 * Bilingual (issue #8, T7): `test` comes from e2e/fixtures.ts so the
 * `chromium-en` project runs this file in English too.
 * Every assertion is written to pass in Thai and in English.
 */

import { expect, test } from './fixtures'

test('/ocr/models/config.json is reachable and well-formed', async ({ request }) => {
  const response = await request.get('/ocr/models/config.json')
  expect(response.ok()).toBeTruthy()
  const config = (await response.json()) as { rec?: unknown }
  expect(config.rec).toBeTruthy()
})
