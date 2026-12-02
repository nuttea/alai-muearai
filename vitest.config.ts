/**
 * Vitest configuration: alias workerd-only modules to Node-safe shims so the
 * worker sources import cleanly under plain-Node tests. Wrangler/vite builds
 * resolve the real modules; only vitest uses these aliases.
 *
 * Tags: tests, config
 * Model: glm-5.3-flash (ZCode)
 * Related: tests/shims/cloudflare-workers.ts, src/worker/auth/guest_limit_do.ts
 */

import { configDefaults, defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    // e2e/ is Playwright's domain (npx playwright test / npm run test:e2e):
    // exclude it so vitest's default *.spec.ts glob never picks those up.
    // NOTE: vitest options MUST live under `test` — a top-level `exclude`
    // is silently ignored.
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(
        new URL('./tests/shims/cloudflare-workers.ts', import.meta.url),
      ),
    },
  },
})
