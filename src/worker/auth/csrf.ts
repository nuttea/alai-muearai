/**
 * CSRF protection: SIGNED, SESSION-BOUND double submit behind a __Host-
 * prefixed cookie, with Origin enforcement as an independent wall.
 *
 * Three defenses, layered (the old plain double submit had none of them):
 *
 *  1. __Host- cookie prefix — the browser itself refuses to accept
 *     `__Host-csrf` from anything but an exact-host, Secure, Path=/,
 *     Domain-less Set-Cookie, so a sibling subdomain cannot inject or
 *     fixate the cookie.
 *  2. Signed + session-bound token — the token is `nonce.signature` where
 *     the signature is HMAC-SHA256 over `nonce|binding`, keyed by an HKDF
 *     subkey of SESSION_SECRET (deliberately NOT the raw session key) and
 *     `binding` is the presented session's jti (or "anon"). An attacker who
 *     somehow plants a cookie value they KNOW (e.g. their own anon token)
 *     still fails: it does not verify against the victim's session binding,
 *     and they cannot compute a signature for a jti they do not know.
 *  3. Origin enforcement — every mutating request must carry an Origin (or
 *     Referer) equal to the site's own origin or a PUBLIC_ORIGINS entry.
 *     Browsers always attach Origin to cross-origin POSTs and cannot be
 *     talked into forging someone else's. See requireTrustedOrigin in
 *     http.ts (wired in index.ts before any other check).
 *
 * Login/session transitions (the subtle part):
 *   - The token's binding is read from the request's PRESENTED session, so
 *     pre-login anonymous tokens validate login POSTs, and a logged-in
 *     session's token validates its own mutating calls.
 *   - Every PRIVILEGE TRANSITION rotates the token: login (google / guest
 *     create / guest recover) and key rotation mint a token bound to the NEW
 *     session's jti and Set-Cookie it (session fixation via a stale token
 *     dies here); logout mints a fresh anon-bound token. Clients pick the
 *     new value up from the Set-Cookie / response `csrfToken`.
 *   - A session-bound token presented with no session (expiry, logout
 *     elsewhere, rotation) fails verification → the next GET re-mints an
 *     anon token. Fail-closed by construction.
 *
 * The legacy unsigned `csrf` cookie is no longer read; minting additionally
 * clears it so old browsers shed the dead value.
 *
 * Tags: csrf, security, cookie, hmac, origin
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/http.ts (requireTrustedOrigin), src/worker/index.ts,
 *          src/worker/base64.ts, src/worker/auth/session.ts
 */

import { HttpError, ConfigurationError, serializeCookie } from "../http";
import { base64urlEncode, randomHex } from "../base64";

export const CSRF_COOKIE = "__Host-csrf";
export const CSRF_HEADER = "X-CSRF-Token";
/** Cookie name of the pre-hardening unsigned cookie; cleared on next mint. */
export const LEGACY_CSRF_COOKIE = "csrf";
/** Binding used when no session is presented (pre-login, post-logout). */
const ANON_BINDING = "anon";
const CSRF_MAX_AGE = 30 * 86400;
const NONCE_HEX = 64; // 32 random bytes

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export function isMutating(method: string): boolean {
  return MUTATING.has(method);
}

// --- signing key ------------------------------------------------------------

/**
 * HKDF-SHA256 subkey of SESSION_SECRET for CSRF signing. Domain-separated
 * from session-cookie signing and recovery-key hashing so no two features
 * ever HMAC under the same raw key material. Memoized per secret (module
 * state lives for the isolate; correctness is unaffected by eviction).
 */
let csrfKeyCache: { secret: string; key: CryptoKey } | null = null;
async function csrfSigningKey(sessionSecret: string): Promise<CryptoKey> {
  if (csrfKeyCache !== null && csrfKeyCache.secret === sessionSecret) {
    return csrfKeyCache.key;
  }
  if (sessionSecret === "") {
    throw new ConfigurationError(
      "session_secret_missing",
      "SESSION_SECRET is not configured; refusing to sign CSRF tokens.",
    );
  }
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode("alai-muearai:csrf:v1"),
      info: new TextEncoder().encode("hmac-sha256"),
    },
    baseKey,
    256,
  );
  const key = await crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  csrfKeyCache = { secret: sessionSecret, key };
  return key;
}

/** Binding string for a presented session id (null session ⇒ anon). */
function bindingFor(sessionJti: string | null): string {
  return sessionJti === null ? ANON_BINDING : sessionJti;
}

async function signToken(tokenNonce: string, sessionJti: string | null, secret: string) {
  const message = `alai-muearai:csrf:v1|${tokenNonce}|${bindingFor(sessionJti)}`;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await csrfSigningKey(secret),
    new TextEncoder().encode(message),
  );
  return base64urlEncode(new Uint8Array(signature));
}

/** True iff `token` is exactly `nonce.sig` and the signature verifies. */
export async function verifyCsrfToken(
  token: string,
  sessionJti: string | null,
  sessionSecret: string,
): Promise<boolean> {
  const match = /^([0-9a-f]{64})\.([A-Za-z0-9_-]+)$/.exec(token);
  if (match === null) return false;
  const [, nonce, signature] = match as unknown as [string, string, string];
  const expected = await signToken(nonce, sessionJti, sessionSecret);
  return timingSafeEqual(expected, signature);
}

/** Mint a fresh token bound to the given session (or anon). */
export async function mintCsrfToken(
  sessionJti: string | null,
  sessionSecret: string,
): Promise<{ token: string; cookie: string }> {
  const nonce = randomHex(32); // the nonce SIGNED must be the nonce emitted
  const token = `${nonce}.${await signToken(nonce, sessionJti, sessionSecret)}`;
  // No HttpOnly — the client must echo the value in the header. __Host-
  // prefix forces Secure + Path=/ + no Domain at the browser.
  const cookie = serializeCookie(CSRF_COOKIE, token, {
    maxAge: CSRF_MAX_AGE,
    httpOnly: false,
  });
  return { token, cookie };
}

/**
 * Mint plus the one-time legacy-cookie cleanup (`csrf=; Max-Age=0`) so
 * browsers that still carry the pre-hardening cookie shed it.
 */
export async function mintCsrfWithCleanup(
  sessionJti: string | null,
  sessionSecret: string,
): Promise<{ token: string; cookies: string[] }> {
  const { token, cookie } = await mintCsrfToken(sessionJti, sessionSecret);
  return {
    token,
    cookies: [
      cookie,
      `${LEGACY_CSRF_COOKIE}=; Path=/; Secure; SameSite=Lax; Max-Age=0`,
    ],
  };
}

/**
 * Value of the current csrf token, reusing a VALID one (right format AND
 * signature for this binding) and minting otherwise. Minting also rotates:
 * a token minted under a previous binding, a tampered value, or a legacy
 * unsigned cookie all trigger a fresh issue.
 */
export async function ensureCsrf(
  req: Request,
  sessionJti: string | null,
  sessionSecret: string,
): Promise<{ token: string; cookies: string[] }> {
  const cookieHeader = req.headers.get("Cookie");
  const existing = extractCookie(cookieHeader, CSRF_COOKIE);
  if (existing !== null && (await verifyCsrfToken(existing, sessionJti, sessionSecret))) {
    return { token: existing, cookies: [] };
  }
  return mintCsrfWithCleanup(sessionJti, sessionSecret);
}

/** Throws 403 unless the header echoes the cookie AND the signature holds. */
export async function requireCsrf(
  req: Request,
  sessionJti: string | null,
  sessionSecret: string,
): Promise<void> {
  const cookieToken = extractCookie(req.headers.get("Cookie"), CSRF_COOKIE);
  const headerToken = req.headers.get(CSRF_HEADER);
  if (
    cookieToken === null ||
    headerToken === null ||
    !timingSafeEqual(cookieToken, headerToken) ||
    !(await verifyCsrfToken(cookieToken, sessionJti, sessionSecret))
  ) {
    throw new HttpError(403, "csrf_failed", "Missing or invalid CSRF token.");
  }
}

/** Single named-cookie extraction without a full parse (values are safe chars). */
function extractCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Length-then-content comparison; equal-length strings compared in O(n). */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
