/**
 * In-place re-authentication (#15) — the PURE pieces, no React, no DOM.
 *
 * When a claim or account mutation answers "not signed in", the page keeps
 * its form and draft mounted and asks the owner to sign in again in place.
 * What may happen afterwards is decided here, in testable units:
 *
 *  - isSignedOutAnswer: ONLY a definitive not-signed-in answer counts — an
 *    ApiError `401 unauthorized`. Every other 401 is an input error and must
 *    surface as itself (e.g. `401 invalid_recovery_key` from key rotation
 *    with a wrong current key is a wrong key, not an expired sign-in). A
 *    network failure (status 0) or a 5xx is ambiguous — the request may have
 *    been applied — and is never mistaken for expiry.
 *  - isAccountMismatch: the expected-owner refusal (409 account_mismatch,
 *    src/worker/auth/expectedOwner.ts). The page named one account in
 *    X-Account-Id and the cookie belongs to another; nothing was written.
 *  - PendingActionSlot: at most ONE interrupted action at a time. A captured
 *    action is frozen together with its (deep-frozen) payload, the owner it
 *    was captured for, its target and its original version precondition, so
 *    a replay can only ever resend exactly what was sent first. The request
 *    function is kept, not a captured request: the replay calls it again, so
 *    the API client reads the CSRF cookie as it is AFTER the sign-in (never a
 *    captured header).
 *  - sameOwner: the account that signed back in must be the one the action
 *    was captured for. Anything else performs nothing.
 *  - RetryOnce: a captured action is replayed at most once.
 *
 * Privacy: nothing here stores, logs or serialises a payload — it is held in
 * memory only, for the life of the page.
 *
 * Tags: auth, session, reauth, replay, concurrency, i18n, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/useReauth.ts (the hook), src/client/components/ReauthPanel.tsx,
 *          src/client/api.ts (ApiError), src/client/context.tsx (refreshBinding),
 *          src/client/expectedOwner.ts (X-Account-Id),
 *          tests/client/reauth.test.ts, tests/client/expectedOwner.test.ts
 */

import { ApiError } from './api'

/** Status and code of the worker's definitive "there is no session" answer. */
export const SIGNED_OUT_STATUS = 401
export const SIGNED_OUT_CODE = 'unauthorized'

/** True only for a definitive not-signed-in answer on a mutation. */
export function isSignedOutAnswer(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === SIGNED_OUT_STATUS &&
    error.code === SIGNED_OUT_CODE
  )
}

/** Status and code of the worker's "this page acts for another account" answer. */
export const ACCOUNT_MISMATCH_STATUS = 409
export const ACCOUNT_MISMATCH_CODE = 'account_mismatch'

/**
 * True only for the expected-owner refusal (409 account_mismatch, see
 * src/worker/auth/expectedOwner.ts): the page named one account, the cookie
 * belongs to another — nothing was written. Not a sign-out answer: a
 * conflict here is definitive, never ambiguous.
 */
export function isAccountMismatch(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === ACCOUNT_MISMATCH_STATUS &&
    error.code === ACCOUNT_MISMATCH_CODE
  )
}

/** What was interrupted. Destructive kinds are never replayed on their own. */
export type ReauthKind =
  | 'create'
  | 'update'
  | 'part-arrival'
  | 'finish'
  | 'reopen'
  | 'loaner'
  | 'delete-claim'
  | 'delete-account'
  | 'rotate-key'

const DESTRUCTIVE: ReadonlySet<ReauthKind> = new Set<ReauthKind>([
  'delete-claim',
  'delete-account',
  'rotate-key',
])

export function isDestructive(kind: ReauthKind): boolean {
  return DESTRUCTIVE.has(kind)
}

/** A JSON payload (or any plain record), frozen at every depth. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

/** What a page asks to run: a request over a payload, and what a result means. */
/** Plain-data copy of a payload (JSON types only — everything a form sends). */
function clonePlain<P>(value: P): P {
  return JSON.parse(JSON.stringify(value)) as P
}

export interface ActionSpec<T = unknown, P = unknown> {
  kind: ReauthKind
  /** The signed-in account the action belongs to (its internal id). */
  ownerId: string
  /** Exactly what is sent — including any `expectedUpdatedAt` precondition. */
  payload: P
  /** Called afresh on every attempt, with the SAME payload. */
  request: (payload: P) => Promise<T>
  /** Called once, after a confirmed result. */
  onDone: (result: T) => void | Promise<void>
}

/** The immutable record of one interrupted action. */
export interface CapturedAction<T = unknown, P = unknown> {
  readonly kind: ReauthKind
  readonly ownerId: string
  readonly destructive: boolean
  readonly payload: P
  /** Rebuilt through the API client on every call (new CSRF cookie). */
  readonly send: () => Promise<T>
  readonly onDone: (result: T) => void | Promise<void>
  /** Per action: a second claim() is refused. */
  readonly retries: RetryOnce
}

export function captureAction<T, P>(spec: ActionSpec<T, P>): CapturedAction<T, P> {
  // A COPY, then frozen: the caller's object is the form's live state and must
  // stay editable (freezing it in place would make the next keystroke throw).
  const payload = deepFreeze(clonePlain(spec.payload))
  return Object.freeze({
    kind: spec.kind,
    ownerId: spec.ownerId,
    destructive: isDestructive(spec.kind),
    payload,
    send: () => spec.request(payload),
    onDone: spec.onDone,
    retries: new RetryOnce(),
  })
}

/**
 * One pending action at a time. `capture` refuses while one is held, so a
 * second press of Save (or a second action elsewhere on the page) neither
 * replaces the first nor queues a duplicate behind it.
 */
/** Any captured action, whatever its payload/result types (the slot holds one). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCapturedAction = CapturedAction<any, any>

export class PendingActionSlot {
  private held: AnyCapturedAction | null = null

  /** The action currently held, or null. */
  peek(): AnyCapturedAction | null {
    return this.held
  }

  /** Hold `action`; false when another action is already pending. */
  capture(action: AnyCapturedAction): boolean {
    if (this.held !== null) return false
    this.held = action
    return true
  }

  /** Forget the held action (it was replayed, refused, or declined). */
  release(): void {
    this.held = null
  }
}

/**
 * True only when both are non-empty and equal: the account that signed back
 * in must be exactly the one the action was captured for.
 */
export function sameOwner(original: string | null | undefined, signedIn: string | null | undefined): boolean {
  return typeof original === 'string' && original !== '' && original === signedIn
}

/** Grants its first claim and refuses every later one. */
export class RetryOnce {
  private used = false

  /** True exactly once. */
  claim(): boolean {
    if (this.used) return false
    this.used = true
    return true
  }
}
