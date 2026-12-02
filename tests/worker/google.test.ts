/**
 * Unit tests: verifyGoogleIdToken claim checks with a local JWKS (no network).
 *
 * Tags: tests, google, jwt, jose
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/google.ts, tests/worker/helpers.ts
 */

import { describe, expect, it } from "vitest";
import { createLocalJWKSet } from "jose";
import { verifyGoogleIdToken, GoogleAuthError } from "../../src/worker/auth/google";
import { TEST_GOOGLE_CLIENT_ID, TEST_KID, signGoogleJwt, testKeyPair } from "./helpers";

async function localKey() {
  const { publicKey } = await testKeyPair();
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as Record<string, string>;
  return createLocalJWKSet({ keys: [{ ...jwk, kid: TEST_KID, use: "sig", alg: "RS256" }] });
}

describe("verifyGoogleIdToken", () => {
  it("accepts a valid token", async () => {
    const key = await localKey();
    const token = await signGoogleJwt({ sub: "s1", email: "ok@example.com", name: "Ok" });
    const identity = await verifyGoogleIdToken(token, TEST_GOOGLE_CLIENT_ID, key);
    expect(identity.sub).toBe("s1");
    expect(identity.email).toBe("ok@example.com");
    expect(identity.name).toBe("Ok");
  });

  it("rejects wrong audience, unverified email, and missing exp", async () => {
    const key = await localKey();
    await expect(
      verifyGoogleIdToken(
        await signGoogleJwt({ sub: "s2", email: "a@example.com" }, { aud: "other-app" }),
        TEST_GOOGLE_CLIENT_ID,
        key,
      ),
    ).rejects.toMatchObject({ code: "invalid_token" });

    await expect(
      verifyGoogleIdToken(
        await signGoogleJwt({ sub: "s3", email: "b@example.com" }, { emailVerified: false }),
        TEST_GOOGLE_CLIENT_ID,
        key,
      ),
    ).rejects.toMatchObject({ code: "email_not_verified" });

    await expect(
      verifyGoogleIdToken(
        await signGoogleJwt({ sub: "s4", email: "c@example.com" }, { noExp: true }),
        TEST_GOOGLE_CLIENT_ID,
        key,
      ),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("rejects an unconfigured client id before touching the token", async () => {
    const key = await localKey();
    await expect(
      verifyGoogleIdToken("whatever", "REPLACE_WITH_GOOGLE_OAUTH_CLIENT_ID", key),
    ).rejects.toMatchObject({ code: "google_not_configured" });
  });

  it("raises GoogleAuthError with stable codes", async () => {
    const key = await localKey();
    await expect(
      verifyGoogleIdToken("not-a-jwt", TEST_GOOGLE_CLIENT_ID, key),
    ).rejects.toBeInstanceOf(GoogleAuthError);
  });
});
