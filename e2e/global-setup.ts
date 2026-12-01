/**
 * E2E global setup — ONE throwaway guest account per run.
 *
 * Guest creation is rate-limited per IP (5/minute — an abuse control that
 * must stay as it is), and every local test comes from 127.0.0.1. Minting a
 * fresh account inside each test therefore trips the limiter and turns
 * unrelated failures into 429s. So the suite creates a single account here,
 * through the API (the local worker is the local-test entry point, which
 * accepts Cloudflare's official always-pass TEST secret), and saves:
 *   - its session (cookies + csrf) as a storageState for tests that only
 *     need to be signed in;
 *   - its recovery key for the return-journey test.
 * Both live under test-results/ (gitignored) and are disposable. The key's
 * path is exported for e2e/claim-draft.spec.ts, which opens a SECOND SESSION
 * of this account through the recovery API: signing that one out revokes
 * only that session, so the shared one keeps working. A recovery is a
 * sign-in, not an account creation, so the per-IP creation budget stays
 * where it was: three mints here plus the two UI journeys.
 *
 * The guest-create UI journey itself is still exercised through the real
 * widget in e2e/guest-journey.spec.ts.
 *
 * Tags: e2e, playwright, setup, guest, rate-limit
 * Model: glm-5.4 (ZCode)
 * Related: playwright.config.ts, e2e/helpers.ts, e2e/claim-draft.spec.ts,
 *          src/worker/auth/global_ratelimit.ts
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { request, type FullConfig } from '@playwright/test'

export const AUTH_DIR = join(process.cwd(), 'test-results', '.auth')
/** Session for tests that only need to be signed in. */
export const STATE_PATH = join(AUTH_DIR, 'state.json')
const KEY_PATH = join(AUTH_DIR, 'recovery-key.txt')
/**
 * A SECOND account for the one desktop test that signs out and recovers:
 * signing out revokes the session, so it must not use the session the other
 * tests share. The return journey runs in the desktop project only.
 */
export const UI_PROJECT = 'chromium'

export function returnStatePath(project: string): string {
  return join(AUTH_DIR, `return-state-${project}.json`)
}
export function returnKeyPath(project: string): string {
  return join(AUTH_DIR, `return-recovery-key-${project}.txt`)
}
/** The shared account's recovery key (for opening further sessions of it). */
export function sharedKeyPath(): string {
  return KEY_PATH
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8797'
  await mintGuest(baseURL, STATE_PATH, KEY_PATH, 'e2e-global-setup')
  await mintGuest(
    baseURL,
    returnStatePath(UI_PROJECT),
    returnKeyPath(UI_PROJECT),
    `e2e-global-setup-return-${UI_PROJECT}`,
  )
}

/** Create one guest through the API and save its session and recovery key. */
async function mintGuest(baseURL: string, statePath: string, keyPath: string, token: string): Promise<void> {
  // Mutating requests must carry an Origin (the worker refuses a missing one),
  // exactly as the browser sends it from the same origin.
  const context = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } })
  try {
    // Same two steps as the browser: /api/meta sets the CSRF cookie and hands
    // back the token to echo in the header of every mutating request.
    const metaResponse = await context.get('/api/meta')
    const meta = (await metaResponse.json()) as { csrfToken?: unknown }
    if (typeof meta.csrfToken !== 'string') {
      throw new Error('global setup: /api/meta returned no csrfToken')
    }
    const response = await context.post('/api/auth/guest', {
      headers: { 'x-csrf-token': meta.csrfToken },
      data: { turnstileToken: token },
    })
    if (!response.ok()) {
      throw new Error(`global setup: guest create answered ${response.status()} ${await response.text()}`)
    }
    const body = (await response.json()) as { recoveryKey?: unknown }
    if (typeof body.recoveryKey !== 'string' || body.recoveryKey.length === 0) {
      throw new Error('global setup: guest create returned no recovery key')
    }
    mkdirSync(dirname(statePath), { recursive: true })
    await context.storageState({ path: statePath })
    writeFileSync(keyPath, body.recoveryKey, 'utf8')
  } finally {
    await context.dispose()
  }
}
