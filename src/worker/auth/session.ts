/**
 * Stateless HMAC-signed session cookie carrying a TYPED identity.
 *
 * Payload is base64url JSON + "." + base64url(HMAC-SHA256). No server-side
 * session storage; rotating SESSION_SECRET invalidates every session at once.
 *
 * Payload shapes:
 *   google: { typ: "google", sub, email, name, iat, exp, jti }
 *   guest:  { typ: "guest",  sub, jti, av, iat, exp }   (no email — guests
 *           have none, by design; av = users.account_version)
 *   legacy: cookies minted before guest auth carried no typ — they are
 *           accepted as google sessions so existing users stay signed in.
 *
 * Guest session validity additionally requires session av === the account's
 * current users.account_version (checked in the router): key rotation bumps
 * the version and instantly invalidates every older session, while the
 * rotating client receives a fresh cookie. Google sessions keep the jti
 * denylist mechanism.
 *
 * Tags: auth, session, cookie, hmac, guest, typed-identities
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/http.ts, src/worker/index.ts, src/worker/auth/guest.ts
 */

import type { Config } from "../env";
import { base64urlDecode, base64urlEncode } from "../base64";
import { ConfigurationError } from "../http";

/**
 * Host-prefixed: a browser that receives it refuses any twin with a Domain
 * attribute, without Secure, or with a path other than "/" — the same
 * injection protection the CSRF cookie already has.
 */
export const SESSION_COOKIE = "__Host-session";
/** The name used before the prefix: still read so earlier sign-ins survive, and always cleared. */
export const LEGACY_SESSION_COOKIES: readonly string[] = ["session"];
export const ALL_SESSION_COOKIES: readonly string[] = [SESSION_COOKIE, ...LEGACY_SESSION_COOKIES];

export type IdentityType = "google" | "guest";

export interface SessionUser {
  /** Stable users.id — the Google sub, or a "guest-…" prefixed id. */
  userId: string;
  type: IdentityType;
  /** Google account email; ALWAYS null for guests (no fake emails). */
  email: string | null;
  name: string | null;
  /** Session id — checked against the revocation denylist on every request. */
  jti: string;
  /** Guest only: the account version this session was minted against. */
  accountVersion: number | null;
}

export function googleSessionUser(
  userId: string,
  email: string,
  name: string | null,
): SessionUser {
  return { userId, type: "google", email, name, jti: crypto.randomUUID(), accountVersion: null };
}

export function guestSessionUser(userId: string, accountVersion: number): SessionUser {
  return { userId, type: "guest", email: null, name: null, jti: crypto.randomUUID(), accountVersion };
}

interface SessionPayload {
  typ?: string;
  sub: string;
  email?: string;
  name?: string | null;
  jti: string;
  av?: number;
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createSessionToken(user: SessionUser, config: Config): Promise<string> {
  if (!config.sessionSecret) {
    // Typed so the router maps it to a CLEAR 503 (code session_secret_missing)
    // instead of a generic 500; the message names the env var, never a value.
    throw new ConfigurationError(
      "session_secret_missing",
      "SESSION_SECRET is not configured; refusing to mint sessions.",
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    typ: user.type,
    sub: user.userId,
    jti: user.jti,
    iat: now,
    exp: now + config.sessionTtlSeconds,
  };
  if (user.type === "google") {
    payload.email = user.email ?? "";
    payload.name = user.name;
  } else {
    if (user.accountVersion === null || !Number.isInteger(user.accountVersion)) {
      throw new Error("Guest sessions require an integer accountVersion.");
    }
    payload.av = user.accountVersion;
  }
  const body = base64urlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(config.sessionSecret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `${body}.${base64urlEncode(new Uint8Array(sig))}`;
}

/** Returns the session user, or null when missing/tampered/expired. */
export async function verifySessionToken(
  token: string | undefined,
  config: Config,
): Promise<SessionUser | null> {
  if (!token || !config.sessionSecret) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  try {
    const key = await hmacKey(config.sessionSecret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64urlDecode(sig),
      encoder.encode(body),
    );
    if (!valid) return null;
    const payload = JSON.parse(decoder.decode(base64urlDecode(body))) as SessionPayload;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < Date.now()) return null;
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    if (typeof payload.jti !== "string" || !payload.jti) return null;

    const type: IdentityType = payload.typ === "guest" ? "guest" : "google"; // legacy → google
    if (type === "guest") {
      // Guest sessions must carry a positive integer account version; a
      // guest payload without one is rejected (cannot be checked against
      // users.account_version).
      if (
        typeof payload.av !== "number" ||
        !Number.isInteger(payload.av) ||
        payload.av < 1
      ) {
        return null;
      }
      return {
        userId: payload.sub,
        type,
        email: null,
        name: null,
        jti: payload.jti,
        accountVersion: payload.av,
      };
    }
    const email = typeof payload.email === "string" ? payload.email : "";
    if (!email) return null;
    return {
      userId: payload.sub,
      type: "google",
      email,
      name: typeof payload.name === "string" && payload.name ? payload.name : null,
      jti: payload.jti,
      accountVersion: null,
    };
  } catch {
    return null;
  }
}

export function sessionCookie(token: string, config: Config): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${config.sessionTtlSeconds}`;
}

/** One clear instruction per name a session was ever issued under. */
export function clearSessionCookies(): string[] {
  return ALL_SESSION_COOKIES.map((name) => `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
}
