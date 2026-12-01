/**
 * Google ID token verification via jose.
 *
 * The browser runs Google Identity Services, receives a signed ID token, and
 * POSTs it to /api/auth/google. We verify locally against Google's JWKS
 * (remote key set cached in the isolate) — no tokeninfo round trip.
 *
 * Checks: RS256 signature, iss, aud == our client id, exp (60s skew), sub,
 * email present + email_verified.
 *
 * Tags: auth, google, jose, jwt
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/routes/auth.ts, tests/worker/google.test.ts
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const GOOGLE_JWKS: JWTVerifyGetKey = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);

/** Google accepts both spellings of the issuer. */
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
}

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

export async function verifyGoogleIdToken(
  idToken: string,
  clientId: string,
  getKey: JWTVerifyGetKey = GOOGLE_JWKS,
): Promise<GoogleIdentity> {
  if (!clientId || clientId.startsWith("REPLACE_WITH")) {
    throw new GoogleAuthError(
      "GOOGLE_CLIENT_ID is not configured on this Worker.",
      "google_not_configured",
    );
  }
  let payload: Record<string, unknown>;
  try {
    const { payload: verified } = await jwtVerify(idToken, getKey, {
      issuer: ISSUERS,
      audience: clientId,
      algorithms: ["RS256"],
      // exp and sub are mandatory; a token without them must not pass.
      requiredClaims: ["exp", "sub"],
      clockTolerance: 60,
    });
    payload = verified as Record<string, unknown>;
  } catch (err) {
    throw new GoogleAuthError("Google ID token verification failed.", "invalid_token");
  }
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) throw new GoogleAuthError("Token carried no subject.", "no_sub");
  const email = typeof payload.email === "string" ? payload.email : "";
  if (!email) throw new GoogleAuthError("Token carried no email.", "no_email");
  if (payload.email_verified !== true) {
    throw new GoogleAuthError("Google account email is not verified.", "email_not_verified");
  }
  const name = typeof payload.name === "string" && payload.name ? payload.name : null;
  return { sub, email, name };
}
