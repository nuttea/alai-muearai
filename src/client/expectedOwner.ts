/**
 * Expected-owner precondition — the CLIENT half (see
 * src/worker/auth/expectedOwner.ts for the server half and the problem).
 *
 * Two sources decide the `X-Account-Id` header the API client sends:
 *
 *  - the LIVE session owner: the account the app context currently shows.
 *    AppProvider publishes it on every render (context.tsx), so a request
 *    built before a sign-in and sent after it still carries the id the page
 *    shows NOW — never a captured stale one. Signed out → no header.
 *  - a PINNED owner: an in-place re-authentication replay (useReauth) acts
 *    for the account the interrupted action was captured for, which is the
 *    original owner — even though the sign-in that just happened may belong
 *    to somebody else. The pin makes that replay name the original owner, so
 *    the worker's check rejects a cookie that belongs to another account
 *    (409 account_mismatch) instead of letting the action run under it.
 *    A pin lives only inside `actingAsOwner` and is always removed again.
 *
 * PRIVACY: the id travels ONLY as a same-origin request header to our own
 * worker. Never in a URL, a body, a log line, telemetry or Datadog context.
 * Nothing here logs or stores anything.
 *
 * Tags: api, session, expected-owner, account-mismatch, privacy, two-tabs
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts (sends the header), src/client/context.tsx
 *          (publishes the live owner), src/client/useReauth.ts (pins the
 *          replay), src/worker/auth/expectedOwner.ts,
 *          tests/client/expectedOwner.test.ts
 */

/** Request header the worker reads the expected owner from. */
export const EXPECTED_OWNER_HEADER = 'X-Account-Id'

/** The account the app context shows right now; null when signed out. */
let liveOwnerId: string | null = null
/** The account a replay acts for, while `actingAsOwner` runs. */
let pinnedOwnerId: string | null = null

function nonEmpty(id: string | null | undefined): string | null {
  return typeof id === 'string' && id !== '' ? id : null
}

/** Called by AppProvider on every render with the session it shows. */
export function publishSessionOwner(id: string | null | undefined): void {
  liveOwnerId = nonEmpty(id)
}

/**
 * The id to name in `X-Account-Id`, or null to send no header: a pinned
 * owner while a replay runs, else the live one.
 */
export function expectedOwnerId(): string | null {
  return pinnedOwnerId ?? liveOwnerId
}

/** Run `task` as a replay that acts for `ownerId`; the pin never outlives it. */
export async function actingAsOwner<T>(ownerId: string, task: () => Promise<T>): Promise<T> {
  const previous = pinnedOwnerId
  pinnedOwnerId = nonEmpty(ownerId)
  try {
    return await task()
  } finally {
    pinnedOwnerId = previous
  }
}
