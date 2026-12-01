/**
 * Where to send someone after they sign back in.
 *
 * The return journey: an owner opens their claim link weeks later, the
 * sign-in has expired, the gate sends them to the recovery-key form — and
 * when the key works they should land on THAT CLAIM, not on a generic page
 * where they have to find it again. So the gate remembers the route it
 * interrupted and sign-in takes it back.
 *
 * What may be remembered is deliberately narrow: only this app's own
 * protected routes. Anything else (another site, a non-protected page, a
 * malformed hash) is never stored, so the stored value can never be used to
 * bounce a user somewhere unexpected. It is a route, not a credential: the
 * claim itself still requires the session the key just created.
 *
 * THE ADD-CLAIM INTENTION. The signed-out "Add my claim" call to action
 * does not go to a protected route, so there is nothing for the gate to
 * remember; it would end on the empty list like any other sign-in. So that
 * one action records a fixed, non-secret marker ("this visitor meant to
 * write a claim"), under the same rules: a constant, never a URL, consumed
 * once, dropped on sign-out. resolveDestination() is the ONE place that
 * turns what was remembered into a destination, for sign-in into an existing
 * account, for a freshly created one and for the recovery-key takeover.
 *
 * The intention is SCOPED TO THE SIGN-IN JOURNEY. It used to survive until
 * the visitor came back to the landing page or signed out, so a click on
 * "Add my claim" followed by a wander elsewhere fired the new-claim form on
 * some later, unrelated sign-in. It now ends as soon as the visitor leaves
 * the sign-in routes (#/signin, #/signin/recover) for any other route
 * without signing in (leavesSignInJourney). The normal path is untouched:
 * Add my claim → sign-in → create / recover → the form, because sign-in
 * consumes the intention BEFORE it navigates away. The remembered claim
 * destination (return-to) is a different slot and is never touched by this.
 *
 * Storage is sessionStorage — it survives the reloads of a sign-in and dies
 * with the tab. When storage is unavailable (private mode, blocked) an
 * in-memory slot is used for the same tab.
 *
 * Tags: return-journey, routing, session, privacy, add-claim-intent
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/SessionGate.tsx, src/client/pages/SignInPage.tsx,
 *          src/client/App.tsx, src/client/context.tsx, src/client/useHashRoute.ts,
 *          tests/client/draftGuard.test.ts
 */

export const RETURN_TO_KEY = 'am.return-to'

/**
 * This app's protected routes only: the list, the new-claim form (exact
 * string), one claim, the account, moderation. Nothing else is accepted —
 * not a query, a trailing slash or anything after "new".
 */
const SAFE_RETURN_TARGET = /^#\/(?:claims(?:\/new|\/[0-9a-f]{24})?|account|moderation)$/

/** Where the add-claim intention leads. */
export const NEW_CLAIM_HASH = '#/claims/new'

/** sessionStorage key of the add-claim intention; its value is a fixed marker. */
export const CLAIM_INTENT_KEY = 'am.claim-intent'
const CLAIM_INTENT_MARKER = 'new'

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** In-memory stand-ins when sessionStorage cannot be used (one per slot). */
let memorySlot: string | null = null
let memoryIntent: string | null = null

function defaultStorage(): KeyValueStorage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/** True when `hash` is one of this app's protected routes (safe to return to). */
export function isSafeReturnTarget(hash: string): boolean {
  return SAFE_RETURN_TARGET.test(hash)
}

/**
 * Record that the signed-out visitor meant to write a claim. Stores a
 * constant — nothing about the visitor, and nothing that came from a URL.
 */
export function rememberClaimIntent(storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(CLAIM_INTENT_KEY, CLAIM_INTENT_MARKER)
  } catch {
    // Quota/private mode: the in-memory slot still serves this tab.
  }
  memoryIntent = CLAIM_INTENT_MARKER
}

/** Drop the intention (sign-out, or the visitor went elsewhere). Idempotent. */
export function clearClaimIntent(storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(CLAIM_INTENT_KEY)
  } catch {
    // Nothing usable to remove.
  }
  memoryIntent = null
}

/** The sign-in journey: both sign-in routes, and nothing else. */
const SIGN_IN_ROUTE = /^#\/signin(?:\/recover)?$/

/** True for #/signin or #/signin/recover. */
export function isSignInRoute(hash: string): boolean {
  return SIGN_IN_ROUTE.test(hash)
}

/**
 * True when a route change takes the visitor OUT of the sign-in journey
 * without signing in — the intention recorded there is abandoned then.
 * Staying inside it (#/signin ↔ #/signin/recover), arriving at it from
 * anywhere, the first hash of a freshly loaded page (no "from") and any
 * change between two non-sign-in routes all leave the intention alone.
 */
export function leavesSignInJourney(fromHash: string | null, toHash: string): boolean {
  if (fromHash === null || fromHash === toHash) return false
  return isSignInRoute(fromHash) && !isSignInRoute(toHash)
}

/** Abandon the add-claim intention when the route change leaves sign-in. */
export function abandonClaimIntentIfLeftSignIn(
  fromHash: string | null,
  toHash: string,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  if (leavesSignInJourney(fromHash, toHash)) clearClaimIntent(storage)
}

/**
 * The add-claim intention, then ALWAYS cleared (consumed by the sign-in that
 * follows, so it can never replay). Only the exact marker counts; anything
 * else stored under the key is dropped rather than trusted.
 */
export function takeClaimIntent(storage: KeyValueStorage | null = defaultStorage()): boolean {
  let stored: string | null = null
  try {
    stored = storage?.getItem(CLAIM_INTENT_KEY) ?? null
    storage?.removeItem(CLAIM_INTENT_KEY)
  } catch {
    stored = null
  }
  const candidate = stored ?? memoryIntent
  memoryIntent = null
  return candidate === CLAIM_INTENT_MARKER
}

export type SignInKind =
  /** Signing into an account that already exists (recovery key, Google). */
  | 'existing'
  /** A freshly created account, AFTER its recovery key was acknowledged. */
  | 'new'

/**
 * Where a completed sign-in goes. The only destination resolver; both the
 * sign-in page and the recovery-key takeover call it. It consumes BOTH
 * remembered slots every time, so neither can replay on a later sign-in.
 *
 *  existing  → the remembered route if there is one (the gate interrupted
 *              the owner on the way there, so it is the most recent wish);
 *              else the new-claim form when that was the intention; else
 *              the claims list.
 *  new       → the new-claim form if the intention was recorded, else the
 *              claims list. A remembered route is never honoured: a new
 *              account is empty, so the remembered claim cannot be its own.
 */
export function resolveDestination(kind: SignInKind, storage: KeyValueStorage | null = defaultStorage()): string {
  const wantsClaim = takeClaimIntent(storage)
  const remembered = takeReturnTo(storage)
  if (kind === 'new') return wantsClaim ? NEW_CLAIM_HASH : '#/claims'
  return remembered ?? (wantsClaim ? NEW_CLAIM_HASH : '#/claims')
}

/** Remember where a signed-out visitor was trying to go. Unsafe values are ignored. */
export function rememberReturnTo(hash: string, storage: KeyValueStorage | null = defaultStorage()): void {
  if (!isSafeReturnTarget(hash)) return
  try {
    storage?.setItem(RETURN_TO_KEY, hash)
  } catch {
    // Quota/private mode: fall back to the in-memory slot (same tab only).
  }
  memorySlot = hash
}

/**
 * The remembered destination, or null. ALWAYS clears it: it is consumed by
 * the sign-in that follows, so it can never replay on a later visit. A
 * corrupted or unsafe stored value is dropped rather than trusted.
 */
export function takeReturnTo(storage: KeyValueStorage | null = defaultStorage()): string | null {
  let stored: string | null = null
  try {
    stored = storage?.getItem(RETURN_TO_KEY) ?? null
    storage?.removeItem(RETURN_TO_KEY)
  } catch {
    stored = null
  }
  const candidate = stored ?? memorySlot
  memorySlot = null
  return candidate !== null && isSafeReturnTarget(candidate) ? candidate : null
}
