/**
 * HTTP helpers: JSON envelopes, typed errors, CORS and security headers.
 *
 * Tags: http, security
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/index.ts, src/worker/env.ts
 */

import { getConfig, type Config, type Env } from "./env";
import { describeError, routeTemplate, stripQuery } from "./logging";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * A REQUIRED secret/binding is missing: the affected endpoints fail CLOSED
 * (503) instead of degrading. The message may name the env var (operators
 * read it via console.error) but must NEVER include the secret's value; the
 * client-facing body carries the generic text from errorResponseFrom plus
 * the machine-readable code.
 */
export class ConfigurationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

/**
 * Query-stripped {method, path} context for operator-side logs (console.error
 * in the error paths). The query string is ALWAYS removed: URLs can carry
 * recovery keys, emails or CSRF values as parameters and none of them may
 * reach a log line. No req (or an unparseable URL) ⇒ undefined — callers log
 * without context rather than risk leaking.
 */
export function requestLogContext(req?: Request): { method: string; path: string } | undefined {
  if (req === undefined) return undefined;
  try {
    return { method: req.method, path: routeTemplate(stripQuery(new URL(req.url).pathname)) };
  } catch {
    return undefined;
  }
}

export function errorResponseFrom(
  err: unknown,
  req?: Request,
  report: (fields: { message: string; error: unknown; context: Record<string, unknown> }) => void = () => {},
): Response {
  // Operator-log context: method + ROUTE TEMPLATE only (no query, no record
  // ids, no headers, no body — see logging.ts redaction rules). `report`
  // receives the same description for the Datadog intake.
  const where = requestLogContext(req);
  if (err instanceof HttpError) return errorResponse(err.status, err.code, err.message);
  if (err instanceof ConfigurationError) {
    // Clear for the operator (exact env var named, value NEVER printed),
    // generic for the client: error bodies are public and must not reveal
    // which secret is missing.
    const described = describeError(err);
    console.error("Worker misconfiguration:", described.message, where);
    report({ message: "Worker misconfiguration", error: err, context: { ...where } });
    return errorResponse(
      503,
      err.code,
      "This feature is temporarily unavailable (server configuration incomplete).",
    );
  }
  // Never leak internals to the client. The operator log carries the error's
  // NAME and a masked, capped message — never the raw Error object, whose
  // message/stack can echo request-derived values.
  const described = describeError(err);
  console.error("Unhandled worker error:", described, where);
  report({ message: "Unhandled worker error", error: err, context: { ...where } });
  return errorResponse(500, "internal_error", "Something went wrong.");
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  // One year, no includeSubDomains/preload: this host is a workers.dev
  // subdomain. The static assets carry the same value in public/_headers.
  "Strict-Transport-Security": "max-age=31536000",
};

/** Wrap a handler with security headers. Cache-Control may be overridden below. */
export function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!out.headers.has(k)) out.headers.set(k, v);
  }
  return out;
}

/**
 * CORS. Same-origin requests need nothing; cross-origin requests only get
 * headers when their Origin is in PUBLIC_ORIGINS. Public origins imply
 * credentials are allowed, which is why session cookies are SameSite=None
 * capable only when explicitly configured (see session.ts).
 */
export function applyCors(env: Env, req: Request, res: Response): Response {
  const origin = req.headers.get("Origin");
  if (!origin) return res;
  const allowed = getConfig(env).publicOrigins;
  if (!allowed.has(origin)) return res;
  const out = new Response(res.body, res);
  out.headers.set("Access-Control-Allow-Origin", origin);
  out.headers.set("Access-Control-Allow-Credentials", "true");
  out.headers.set("Vary", "Origin");
  out.headers.set("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  out.headers.set("Access-Control-Allow-Headers", "Content-Type,X-CSRF-Token");
  return out;
}

export function corsPreflight(env: Env, req: Request): Response {
  const res = new Response(null, { status: 204 });
  return applyCors(env, req, res);
}

/**
 * Origin enforcement for MUTATING requests (the independent CSRF wall that
 * does not depend on cookies at all). The Origin — with Referer as the
 * fallback older same-origin form posts rely on — must equal the request's
 * own origin or a PUBLIC_ORIGINS entry. Browsers attach Origin to every
 * cross-origin POST and to fetch/XHR POSTs (same-origin included) and never
 * let script forge it; a plain HTML-form CSRF from another site carries the
 * ATTACKER's origin and is rejected here before any handler runs.
 *
 * Non-browser clients that send neither header are rejected too: they are
 * not CSRF-relevant (they do not carry ambient cookies involuntarily), and
 * accepting header-less mutations would open a hole for stripped-header
 * proxies. Fail-closed by design.
 */
export function requireTrustedOrigin(req: Request, config: Config): void {
  const allowed = new Set<string>([new URL(req.url).origin.toLowerCase()]);
  for (const origin of config.publicOrigins) allowed.add(origin.toLowerCase());
  // An EMPTY Origin header counts as absent (some proxies strip it that way);
  // the Referer fallback then applies as usual.
  const rawOrigin = req.headers.get("Origin");
  const originHeader =
    rawOrigin !== null && rawOrigin !== ""
      ? rawOrigin
      : originFromReferer(req.headers.get("Referer"));
  if (originHeader === null) {
    throw new HttpError(403, "origin_failed", "Request origin is missing.");
  }
  if (!allowed.has(originHeader.toLowerCase())) {
    throw new HttpError(403, "origin_failed", "Request origin is not allowed.");
  }
}

/** Origin part of a Referer URL, or null when absent/unparseable. */
function originFromReferer(referer: string | null): string | null {
  if (referer === null) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/** Parse a JSON body with a hard size cap. */
export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<unknown> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "payload_too_large", "Body too large.");
  if (!text) throw new HttpError(400, "invalid_json", "A JSON body is required.");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "Body must be valid JSON.");
  }
}

/** Cookie parser. Does not decodeURIComponent; our cookie values are safe chars. */
export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("Cookie");
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

export function serializeCookie(
  name: string,
  value: string,
  opts: { maxAge?: number; httpOnly?: boolean; expires?: Date } = {},
): string {
  let out = `${name}=${value}; Path=/; Secure; SameSite=Lax`;
  if (opts.httpOnly !== false) out += "; HttpOnly";
  if (opts.maxAge !== undefined) out += `; Max-Age=${opts.maxAge}`;
  if (opts.expires) out += `; Expires=${opts.expires.toUTCString()}`;
  return out;
}

/** Collect Set-Cookie values onto a response. */
export function withCookies(res: Response, cookies: string[]): Response {
  if (cookies.length === 0) return res;
  const out = new Response(res.body, res);
  for (const c of cookies) out.headers.append("Set-Cookie", c);
  return out;
}
