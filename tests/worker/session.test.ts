/**
 * Unit tests: session token HMAC lifecycle (typed identities) and the
 * SIGNED, session-bound CSRF token rules (mint/verify/ensure/require,
 * __Host- cookie attributes, binding semantics).
 *
 * Tags: tests, session, csrf, guest
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/session.ts, src/worker/auth/csrf.ts
 */

import { describe, expect, it } from "vitest";
import { getConfig } from "../../src/worker/env";
import {
  SESSION_COOKIE,
  createSessionToken,
  sessionCookie,
  verifySessionToken,
  type SessionUser,
} from "../../src/worker/auth/session";
import {
  CSRF_COOKIE,
  ensureCsrf,
  mintCsrfToken,
  requireCsrf,
  verifyCsrfToken,
} from "../../src/worker/auth/csrf";
import { HttpError } from "../../src/worker/http";
import { base64urlEncode } from "../../src/worker/base64";
import { CSRF_TOKEN_PATTERN, TEST_SESSION_SECRET, makeEnv } from "./helpers";

function requestWith(headers: Record<string, string>): Request {
  return new Request("http://worker.test/api/x", { method: "POST", headers });
}

const googleUser: SessionUser = {
  userId: "sub-1",
  type: "google",
  email: "u@example.com",
  name: "U",
  jti: "jti-1",
  accountVersion: null,
};
const guestUser: SessionUser = {
  userId: "guest-aabbccddeeff",
  type: "guest",
  email: null,
  name: null,
  jti: "jti-2",
  accountVersion: 3,
};

/** Hand-sign a raw payload JSON (for legacy-shape compat tests). */
async function signLegacyPayload(payload: Record<string, unknown>): Promise<string> {
  const body = base64urlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(TEST_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return `${body}.${base64urlEncode(new Uint8Array(sig))}`;
}

describe("session token", () => {
  const config = getConfig(makeEnv());

  it("round-trips a google session", async () => {
    const token = await createSessionToken(googleUser, config);
    const verified = await verifySessionToken(token, config);
    expect(verified).not.toBeNull();
    expect(verified?.userId).toBe("sub-1");
    expect(verified?.type).toBe("google");
    expect(verified?.email).toBe("u@example.com");
    expect(verified?.name).toBe("U");
    expect(verified?.accountVersion).toBeNull();
  });

  it("round-trips a guest session carrying its account version", async () => {
    const token = await createSessionToken(guestUser, config);
    const verified = await verifySessionToken(token, config);
    expect(verified).not.toBeNull();
    expect(verified?.userId).toBe("guest-aabbccddeeff");
    expect(verified?.type).toBe("guest");
    expect(verified?.email).toBeNull(); // guests have no email — ever
    expect(verified?.accountVersion).toBe(3);
  });

  it("rejects a guest payload without an account version", async () => {
    const token = await signLegacyPayload({
      typ: "guest",
      sub: "guest-aabbccddeeff",
      jti: "jti-3",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
      // note: no av
    });
    expect(await verifySessionToken(token, config)).toBeNull();
  });

  it("rejects a guest payload with a non-positive version", async () => {
    const token = await signLegacyPayload({
      typ: "guest",
      sub: "guest-aabbccddeeff",
      jti: "jti-4",
      av: 0,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    expect(await verifySessionToken(token, config)).toBeNull();
  });

  it("accepts legacy google cookies (no typ) so deploys keep users signed in", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await signLegacyPayload({
      sub: "legacy-sub",
      email: "legacy@example.com",
      name: "Legacy",
      jti: "jti-5",
      iat: now,
      exp: now + 600,
    });
    const verified = await verifySessionToken(token, config);
    expect(verified).not.toBeNull();
    expect(verified?.type).toBe("google");
    expect(verified?.userId).toBe("legacy-sub");
    expect(verified?.email).toBe("legacy@example.com");
  });

  it("rejects a tampered payload", async () => {
    const token = await createSessionToken(googleUser, config);
    const [body, sig] = token.split(".");
    const forged = `${body!.slice(0, -2)}XX.${sig}`;
    expect(await verifySessionToken(forged, config)).toBeNull();
  });

  it("rejects a forged signature with another secret", async () => {
    const token = await createSessionToken(googleUser, config);
    const otherConfig = { ...config, sessionSecret: "different-secret" };
    expect(await verifySessionToken(token, otherConfig)).toBeNull();
  });

  it("rejects expired tokens", async () => {
    const expiredConfig = { ...config, sessionTtlSeconds: -10 };
    const token = await createSessionToken(googleUser, expiredConfig);
    expect(await verifySessionToken(token, config)).toBeNull();
  });

  it("rejects malformed tokens and empty secrets", async () => {
    expect(await verifySessionToken(undefined, config)).toBeNull();
    expect(await verifySessionToken("garbage", config)).toBeNull();
    expect(await verifySessionToken("a.b", config)).toBeNull();
    await expect(createSessionToken(googleUser, { ...config, sessionSecret: "" })).rejects.toThrow();
    await expect(createSessionToken(guestUser, { ...config, sessionSecret: "" })).rejects.toThrow();
  });

  it("refuses to mint a guest session without an account version", async () => {
    const broken: SessionUser = { ...guestUser, accountVersion: null };
    await expect(createSessionToken(broken, config)).rejects.toThrow();
  });

  it("names the session cookie correctly", async () => {
    const token = await createSessionToken(googleUser, config);
    const cookie: string = sessionCookie(token, config);
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
  });
});


describe("signed csrf tokens", () => {
  const config = getConfig(makeEnv());
  const SECRET = config.sessionSecret;

  it("mints nonce.signature bound to a session and verifies round-trip", async () => {
    const { token, cookie } = await mintCsrfToken("jti-1", SECRET);
    expect(token).toMatch(CSRF_TOKEN_PATTERN);
    expect(cookie).toContain(`${CSRF_COOKIE}=`);

    expect(await verifyCsrfToken(token, "jti-1", SECRET)).toBe(true);
    // Binding matters: the same token is invalid for another session…
    expect(await verifyCsrfToken(token, "jti-2", SECRET)).toBe(false);
    // …and for the anonymous binding.
    expect(await verifyCsrfToken(token, null, SECRET)).toBe(false);
  });

  it("uses a __Host- prefixed, Secure, host-only, JS-readable cookie", async () => {
    const { cookie } = await mintCsrfToken(null, SECRET);
    expect(cookie.startsWith("__Host-csrf=")).toBe(true);
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Domain="); // host-only by construction
    expect(cookie).not.toContain("HttpOnly"); // JS must echo the value
    expect(cookie).not.toContain("SameSite=None");
  });

  it("refuses tokens signed under another secret or tampered", async () => {
    const { token } = await mintCsrfToken(null, SECRET);
    expect(await verifyCsrfToken(token, null, "different-secret")).toBe(false);

    const [nonce, sig] = token.split(".");
    expect(await verifyCsrfToken(`${nonce!}00.${sig}`, null, SECRET)).toBe(false);
    expect(await verifyCsrfToken(`${nonce!}.${sig!.slice(0, -2)}AA`, null, SECRET)).toBe(false);
    expect(await verifyCsrfToken("garbage", null, SECRET)).toBe(false);
    expect(await verifyCsrfToken("no-signature-part", null, SECRET)).toBe(false);
    // The legacy UNSIGNED 64-hex cookie value must never verify.
    expect(await verifyCsrfToken("c".repeat(64), null, SECRET)).toBe(false);
  });

  it("ensureCsrf reuses a valid token and re-mints on binding mismatch", async () => {
    const { token } = await mintCsrfToken(null, SECRET);
    // Same binding: stable, nothing re-set.
    const stable = await ensureCsrf(
      requestWith({ Cookie: `${CSRF_COOKIE}=${token}` }),
      null,
      SECRET,
    );
    expect(stable.token).toBe(token);
    expect(stable.cookies).toEqual([]);

    // Presenting a session invalidates the anon-bound token: a fresh,
    // session-bound one is issued (plus the legacy-cookie cleanup).
    const rotated = await ensureCsrf(
      requestWith({ Cookie: `${CSRF_COOKIE}=${token}` }),
      "jti-9",
      SECRET,
    );
    expect(rotated.token).not.toBe(token);
    expect(await verifyCsrfToken(rotated.token, "jti-9", SECRET)).toBe(true);
    expect(rotated.cookies.some((c) => c.startsWith(`${CSRF_COOKIE}=`))).toBe(true);
    expect(rotated.cookies.some((c) => c.startsWith("csrf=;"))).toBe(true);
  });

  it("requireCsrf: header must echo the cookie AND the signature must hold", async () => {
    const { token } = await mintCsrfToken("jti-1", SECRET);

    const ok = requestWith({
      Cookie: `${CSRF_COOKIE}=${token}`,
      "X-CSRF-Token": token,
    });
    await expect(requireCsrf(ok, "jti-1", SECRET)).resolves.toBeUndefined();

    // Correct cookie+header pair, but bound to another session → 403.
    const wrongBinding = requestWith({
      Cookie: `${CSRF_COOKIE}=${token}`,
      "X-CSRF-Token": token,
    });
    await expect(requireCsrf(wrongBinding, "jti-2", SECRET)).rejects.toMatchObject({
      status: 403,
      code: "csrf_failed",
    });

    // Header != cookie → 403 even if both are individually well-formed.
    const other = await mintCsrfToken("jti-1", SECRET);
    const mismatch = requestWith({
      Cookie: `${CSRF_COOKIE}=${token}`,
      "X-CSRF-Token": other.token,
    });
    await expect(requireCsrf(mismatch, "jti-1", SECRET)).rejects.toBeInstanceOf(HttpError);

    // A forged token minted under a different secret is not verifiable.
    const forged = await mintCsrfToken("jti-1", "attacker-secret");
    const forgedReq = requestWith({
      Cookie: `${CSRF_COOKIE}=${forged.token}`,
      "X-CSRF-Token": forged.token,
    });
    await expect(requireCsrf(forgedReq, "jti-1", SECRET)).rejects.toMatchObject({
      status: 403,
      code: "csrf_failed",
    });

    // Missing header or cookie → 403.
    const missingHeader = requestWith({ Cookie: `${CSRF_COOKIE}=${token}` });
    await expect(requireCsrf(missingHeader, "jti-1", SECRET)).rejects.toBeInstanceOf(HttpError);
    const missingCookie = requestWith({ "X-CSRF-Token": token });
    await expect(requireCsrf(missingCookie, "jti-1", SECRET)).rejects.toBeInstanceOf(HttpError);
  });

  it("uses the shared test secret", () => {
    expect(TEST_SESSION_SECRET.length).toBeGreaterThan(16);
  });
});
