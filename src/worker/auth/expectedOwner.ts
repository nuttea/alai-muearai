/**
 * Expected-owner precondition — the server half of the "two tabs, two
 * accounts" guard.
 *
 * THE PROBLEM. A page shows account A. In another tab the visitor signs in
 * as account B; the browser's session cookie now belongs to B while the
 * first page still shows A. Without more, a save from that page would write
 * A's entries under B, and a confirmed account deletion would erase B while
 * the screen describes A — because the router picks the account from the
 * session cookie alone.
 *
 * THE CONTRACT. A client that acts for a known account sends the internal
 * user id it believes it is acting for in `X-Account-Id`. On every route
 * that needs a session AND mutates:
 *   - header present and equal to the session's user id → the request goes on;
 *   - header present and DIFFERENT → 409 `account_mismatch`, no write;
 *   - header absent → accepted (an older client, or a request not tied to a
 *     page: scripts, tests, direct API use).
 * It SUPPLEMENTS authorization — the owner scoping of every query is
 * unchanged and still decides whose rows may be touched. It never replaces
 * it, and on mutations it is checked only AFTER the CSRF proof, so a forged
 * cross-site request learns nothing from it.
 *
 * PRIVATE READS (GET /api/claims, /api/claims/:id) carry it too: a page that
 * still shows account A must not be handed account B's claims when the
 * browser's cookie changed in another tab. Login routes (which change the
 * account on purpose), public reads and /health never look at the header.
 *
 * Privacy: the answer carries no id, and the request log line never carries
 * a header (see logging.ts) — so nothing is logged with an account id here.
 *
 * Tags: security, session, expected-owner, account-mismatch, two-tabs
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts (the guarded routes), src/worker/auth/csrf.ts,
 *          src/client/expectedOwner.ts (the client half),
 *          src/client/useReauth.ts (what the page does with the 409),
 *          tests/worker/expectedOwner.test.ts, docs/api.md
 */

import type { SessionUser } from "./session";
import { errorResponse } from "../http";

/** Request header carrying the internal user id the page believes it acts for. */
export const EXPECTED_OWNER_HEADER = "X-Account-Id";

/** Error code of the refusal (409, shaped like every other error). */
export const ACCOUNT_MISMATCH_CODE = "account_mismatch";

/**
 * 409 when the request names an expected owner that is not the session's
 * account; null when the header matches or is absent. Call it on the
 * mutating session routes only, after requireCsrf and before any write.
 */
export function accountMismatch(
  req: Request,
  session: SessionUser,
): Response | null {
  const expected = req.headers.get(EXPECTED_OWNER_HEADER);
  if (expected === null || expected === session.userId) return null;
  return errorResponse(
    409,
    ACCOUNT_MISMATCH_CODE,
    "The signed-in account is not the one this page acts for. Reload the page and try again.",
  );
}
