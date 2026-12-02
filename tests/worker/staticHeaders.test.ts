/**
 * The SPA's own HTML carries the sign-in and account controls, so it needs
 * the same protection as the API. Static answers are served by Workers
 * Assets and take their headers from `public/_headers` (copied to `dist/`
 * by the build), not from the Worker. The final live review found the HTML
 * without anti-framing, referrer or content-type headers while the API had
 * them — this pins the file so that cannot regress unnoticed.
 *
 * Tags: tests, security, headers, static-assets, clickjacking
 * Model: glm-5.4 (ZCode)
 * Related: public/_headers, src/worker/http.ts (SECURITY_HEADERS),
 *          tests/worker/observability.test.ts
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");

/** `name: value` pairs of the `/*` block in public/_headers. */
function staticHeaders(): Record<string, string> {
  const text = readFileSync(join(ROOT, "public", "_headers"), "utf8");
  const lines = text.split(/\r?\n/).filter((l) => !l.startsWith("#"));
  const start = lines.findIndex((l) => l.trim() === "/*");
  expect(start).toBeGreaterThanOrEqual(0);
  const out: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  ")) break;
    const eq = line.indexOf(":");
    expect(eq).toBeGreaterThan(0);
    out[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
  }
  return out;
}

describe("static answers (the SPA itself) carry the security headers", () => {
  it("refuses to be framed, by both mechanisms", () => {
    const h = staticHeaders();
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("sets content-type sniffing, referrer policy and HSTS", () => {
    const h = staticHeaders();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("same-origin");
    expect(h["strict-transport-security"]).toContain("max-age=31536000");
  });

  it("does not over-restrict: no script-src directive that would break Turnstile or Google", () => {
    const csp = staticHeaders()["content-security-policy"] ?? "";
    expect(csp).not.toMatch(/script-src|connect-src|frame-src/);
  });

  it("build copies the file into the served directory", () => {
    const vite = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
    // Vite copies everything under public/ to dist/ by default; make sure
    // nobody excludes it.
    expect(vite).not.toMatch(/_headers/);
  });
});
