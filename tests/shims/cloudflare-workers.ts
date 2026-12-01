/**
 * Vitest shim for the workerd-only "cloudflare:workers" module.
 *
 * The real module exists only inside workerd/wrangler builds; plain-Node
 * vitest cannot resolve it. Tests get an empty base class with the same
 * constructor shape so GuestRateLimitDO can extend it under Node.
 * Wrangler/vite never use this file — they resolve the real module.
 *
 * Tags: tests, shim, durable-objects
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest_limit_do.ts, vitest.config.ts
 */

export class DurableObject {
  constructor(_ctx: unknown, _env: unknown) {}
}
