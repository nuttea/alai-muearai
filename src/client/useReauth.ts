/**
 * In-place re-authentication hook (#15): run a mutation, and when the worker
 * answers "not signed in", keep everything mounted and hold the action until
 * the owner signs back in — as the SAME account.
 *
 * THE RETRY POLICY, as implemented:
 *  - Only a definitive not-signed-in answer (401 unauthorized, see
 *    reauth.isSignedOutAnswer) interrupts into the panel. Any other failure —
 *    a conflict (409), another 401 such as a wrong recovery key, a network
 *    failure or a server error — goes straight to the page's error handling
 *    and is NEVER replayed: an ambiguous failure may already have been
 *    applied, so the owner presses Save again.
 *  - The promise returned by `run` stays unresolved while the panel is open,
 *    so the form stays in its saving state: one action at a time, no double
 *    submission.
 *  - Before any sign-in attempt the session binding is refreshed
 *    (refreshBinding: no gate transition), so the CSRF cookie matches the
 *    session the worker really sees.
 *  - After a sign-in, the returned account must equal the one the action was
 *    captured for. Another account performs nothing: the page is not handed
 *    over, and that account is signed out again so a later press of Save
 *    cannot go out under it.
 *  - Same account: the request is rebuilt through the API client (which reads
 *    the NEW CSRF cookie; no captured header is reused) with the SAME frozen
 *    payload — target and original version precondition included — and sent
 *    exactly once more. Whatever it answers is final: a 409 stays a conflict
 *    (shown by the page's own banner; expectedUpdatedAt is never replaced and
 *    nothing is resent), another not-signed-in answer or any other failure is
 *    shown and ends the flow.
 *  - Destructive actions (claim deletion, account deletion, key rotation) are
 *    never replayed on their own: after a same-account sign-in the owner is
 *    asked to confirm the action again, and only that confirmation sends it.
 *  - EXPECTED OWNER (the two-tabs guard, src/worker/auth/expectedOwner.ts):
 *    every request names the account the page acts for in X-Account-Id. A
 *    replay is pinned to the ORIGINAL owner (actingAsOwner), never to
 *    whichever account the sign-in left in the browser — so the worker
 *    refuses (409 account_mismatch) a cookie that belongs to someone else.
 *    When the FIRST attempt already answers 409 account_mismatch — the page
 *    shows account A, the cookie became B in another tab — nothing more is
 *    sent: the panel shows the account-changed state in place (the typed
 *    entries stay), nobody is signed out, and no action runs. Mutations on
 *    this page stay suspended until the right owner is back; a later press
 *    of Save goes through the usual owner check below.
 *
 * Nothing is persisted: the captured action lives in memory for the life of
 * the page. The claim draft store is not touched here — the form keeps its
 * draft through the whole flow and clears it only on a confirmed save.
 *
 * Tags: react-hook, auth, session, reauth, replay, i18n, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/reauth.ts (the pure pieces), src/client/components/ReauthPanel.tsx,
 *          src/client/context.tsx (refreshBinding, setSession), src/client/api.ts,
 *          src/client/expectedOwner.ts (X-Account-Id, actingAsOwner),
 *          src/worker/auth/expectedOwner.ts, tests/client/reauth.test.ts
 */

import { useCallback, useRef, useState } from 'react'
import { api } from './api'
import { useApp } from './context'
import { actingAsOwner } from './expectedOwner'
import {
  captureAction,
  isAccountMismatch,
  isSignedOutAnswer,
  sameOwner,
  PendingActionSlot,
  type ActionSpec,
  type AnyCapturedAction,
} from './reauth'
import type { SessionUser } from './types'

/** Where the held action is. */
export type ReauthPhase =
  /** The session binding is being refreshed. */
  | 'binding'
  /** Waiting for a sign-in. */
  | 'ready'
  /** A different account signed in; nothing was done. */
  | 'wrong-owner'
  /**
   * The worker refused the action because the signed-in account changed in
   * another tab (409 account_mismatch); nothing was done, nobody signed out.
   */
  | 'account-changed'
  /** Same account signed in; a destructive action waits for a confirmation. */
  | 'confirm'
  /** The one replay (or the confirmed destructive action) is in flight. */
  | 'working'

export interface ReauthView {
  action: AnyCapturedAction
  phase: ReauthPhase
}

export interface ReauthController {
  /** Null while nothing is interrupted. */
  view: ReauthView | null
  /**
   * Run an action. True only when it was confirmed (now, or after a
   * same-account sign-in and one replay). False for any other outcome —
   * `onError` receives the failure unless the panel explains it.
   */
  run: <T, P>(spec: ActionSpec<T, P>, onError?: (error: unknown) => void) => Promise<boolean>
  /** A sign-in finished with this account (recovery key or Google). */
  recovered: (user: SessionUser) => Promise<void>
  /** The owner declines: nothing is replayed, the page keeps everything. */
  decline: () => void
  /** The owner confirms a destructive action again: it is sent once. */
  confirmDestructive: () => void
}

export function useReauth(): ReauthController {
  const { session, setSession, refreshBinding } = useApp()
  const [slot] = useState(() => new PendingActionSlot())
  const [view, setView] = useState<ReauthView | null>(null)

  // Read live by the long-lived callbacks below.
  const sessionRef = useRef(session)
  sessionRef.current = session
  // True once a DIFFERENT account signed in during this flow: the browser then
  // held that account's cookie while this page still showed the original one.
  // Every mutation stays suspended until the original owner signs in — a
  // request must never leave under a cookie that may belong to someone else.
  const blockedRef = useRef(false)
  // Why mutations are suspended. 'changed': the browser's cookie was found
  // to belong to ANOTHER account without anyone signing in on this page (a
  // sign-in in another tab) — the other tab's session is not ours to end, so
  // nothing here ever signs it out. 'reauth': someone typed a different
  // account's key into THIS page's panel, which is the one case where that
  // account is signed out again. A retry after 'changed' must show the same
  // warning again; routing it through the sign-in flow made a passive probe
  // "find" the other account and end its session.
  const reasonRef = useRef<'changed' | 'reauth'>('changed')
  const resolveRef = useRef<((ok: boolean) => void) | null>(null)
  const onErrorRef = useRef<((error: unknown) => void) | null>(null)

  /** End the flow: the page's `run` promise settles and the page unlocks. */
  const finish = useCallback(
    (ok: boolean) => {
      resolveRef.current?.(ok)
      resolveRef.current = null
      onErrorRef.current = null
      slot.release()
      setView(null)
    },
    [slot],
  )

  /**
   * Send the held action once more, through the API client (it reads the
   * CSRF cookie as it is NOW). The outcome is final.
   */
  const resend = useCallback(async (): Promise<boolean> => {
    const action = slot.peek()
    if (action === null) return false
    // Re-checked at send time: the account may have changed between the
    // sign-in and a confirmation (another tab, a second sign-in).
    if (blockedRef.current || !sameOwner(action.ownerId, sessionRef.current?.id)) {
      finish(false)
      return false
    }
    if (!action.retries.claim()) {
      finish(false)
      return false
    }
    setView({ action, phase: 'working' })
    try {
      // Pinned to the ORIGINAL owner: the request names that account in
      // X-Account-Id, whatever cookie the sign-in left in the browser.
      const result = await actingAsOwner(action.ownerId, () => action.send())
      await action.onDone(result)
      finish(true)
      return true
    } catch (err) {
      // A conflict stays a conflict (the page shows its own banner); nothing
      // is replaced and nothing is sent again.
      onErrorRef.current?.(err)
      finish(false)
      return false
    }
  }, [slot, finish])

  const recovered = useCallback(
    async (user: SessionUser) => {
      const action = slot.peek()
      if (action === null) return
      if (!sameOwner(action.ownerId, user.id)) {
        // Not the account this action belongs to. Perform nothing, hand over
        // nothing — and sign that account out again right away: the browser
        // now holds ITS cookie, and a later press of Save must not go out
        // under it (the expected-owner header would make the worker refuse
        // it anyway — the sign-out keeps the browser honest on its own).
        blockedRef.current = true
        reasonRef.current = 'reauth'
        try {
          await api.signOut()
        } catch {
          // Best effort; mutations stay suspended regardless (blockedRef).
        }
        if (slot.peek() !== action) return
        setView({ action, phase: 'wrong-owner' })
        return
      }
      // The original owner is back: mutations may resume.
      blockedRef.current = false
      // The normal path, so the header reflects the signed-in state — without
      // `sessionLoading`, so this page is never swapped for the gate.
      setSession(user)
      if (action.destructive) {
        setView({ action, phase: 'confirm' })
        return
      }
      await resend()
    },
    [slot, setSession, resend],
  )

  const decline = useCallback(() => finish(false), [finish])
  const confirmDestructive = useCallback(() => void resend(), [resend])

  /**
   * The first attempt answered 409 account_mismatch: the page acts for one
   * account and the browser's cookie belongs to another (a sign-in in
   * another tab). Hold the action and show the account-changed state. No
   * probe, no sign-in input, no sign-out: the other tab's session is not
   * ours to end, and the worker refuses every request of this page under it.
   * The returned promise settles when the owner dismisses the panel.
   */
  const holdChanged = useCallback(
    async <T, P>(spec: ActionSpec<T, P>, onError: ((error: unknown) => void) | undefined): Promise<boolean> => {
      if (!slot.capture(captureAction(spec))) {
        onError?.(null)
        return false
      }
      onErrorRef.current = onError ?? null
      blockedRef.current = true
      reasonRef.current = 'changed'
      return await new Promise<boolean>((resolve) => {
        resolveRef.current = resolve
        setView({ action: slot.peek()!, phase: 'account-changed' })
      })
    },
    [slot],
  )

  /**
   * Hold `action` (captured now unless given), show the panel and refresh the
   * session binding first (no gate transition), so a recovery sign-in is not
   * refused on CSRF after an expiry. The returned promise settles when the
   * flow ends.
   */
  const hold = useCallback(
    async <T, P>(spec: ActionSpec<T, P>, onError: ((error: unknown) => void) | undefined, action = captureAction(spec)): Promise<boolean> => {
      if (!slot.capture(action)) {
        onError?.(null)
        return false
      }
      onErrorRef.current = onError ?? null
      return await new Promise<boolean>((resolve) => {
        resolveRef.current = resolve
        setView({ action, phase: 'binding' })
        void (async () => {
          const user = await refreshBinding()
          if (slot.peek() !== action) return
          if (user === null) {
            setView({ action, phase: 'ready' })
            return
          }
          if (!sameOwner(action.ownerId, user.id)) {
            // A PASSIVE probe found another account's cookie: nobody signed
            // in here, so nobody is signed out. Suspend with the account-
            // changed warning; the owner reloads to continue as that account.
            blockedRef.current = true
            reasonRef.current = 'changed'
            setView({ action, phase: 'account-changed' })
            return
          }
          // The worker still sees the original owner's session: treat it as
          // the sign-in (the browser may simply have reloaded the page).
          await recovered(user)
        })()
      })
    },
    [slot, refreshBinding, recovered],
  )

  const run = useCallback(
    async <T, P>(spec: ActionSpec<T, P>, onError?: (error: unknown) => void): Promise<boolean> => {
      // One action at a time: while one is held, a second press does nothing.
      if (slot.peek() !== null) return false
      // Suspended after an owner mismatch, or the signed-in account is not the
      // one this action is for: nothing is sent; ask for the right sign-in.
      if (blockedRef.current || !sameOwner(spec.ownerId, sessionRef.current?.id)) {
        if (sessionRef.current === null) return false
        // After a cross-tab account change, a retry is answered with the same
        // warning — never with a flow that could end the other session.
        if (blockedRef.current && reasonRef.current === 'changed') return await holdChanged(spec, onError)
        return await hold(spec, onError)
      }
      try {
        const result = await spec.request(spec.payload)
        await spec.onDone(result)
        return true
      } catch (err) {
        if (isAccountMismatch(err)) {
          // Definitive: the worker wrote nothing. Nothing is replayed.
          return await holdChanged(spec, onError)
        }
        if (!isSignedOutAnswer(err) || sessionRef.current === null) {
          onError?.(err)
          return false
        }
        // Freeze exactly what was sent — payload, target, version
        // precondition, owner — before anything else can change it.
        return await hold(spec, onError, captureAction(spec))
      }
    },
    [slot, hold, holdChanged],
  )

  return { view, run, recovered, decline, confirmDestructive }
}
