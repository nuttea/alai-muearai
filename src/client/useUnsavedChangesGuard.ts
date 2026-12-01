/**
 * Unsaved-changes guard for forms: one long-lived guard for a screen whose
 * dirty state comes and goes.
 *
 * Covers every way a person can leave without saving in a hash-routed SPA:
 * header links and in-page anchors (intercepted BEFORE the URL changes, so
 * declining leaves no history entry), browser Back/Forward and programmatic
 * hash writes, and refresh/close (beforeunload). The same-document part is
 * the tested engine in navigationGuard.ts; this hook only wires it to a
 * React component and to the real window.
 *
 * Arming is live: `isDirty` is read at the moment of each navigation, never
 * captured once — so the form is unprotected until the first edit, protected
 * through failed saves, and unprotected again the instant a save is
 * confirmed. There is deliberately no "disarm for the next navigation" flag:
 * a form that disarmed itself before knowing whether the save succeeded left
 * later edits unprotected after a server refusal.
 *
 * Route-aware (#14): the guard is consulted by the hash router BEFORE it
 * commits a route change, so a declined Back keeps the form mounted. What the
 * confirmation says is therefore true: "stay" leaves the form and its
 * contents on screen; "leave without saving" runs `onLeave`, which the form
 * uses to discard its stored draft. beforeunload (refresh, close, leaving
 * the document) is not a confirmed leave — the draft survives a reload.
 *
 * Tags: react-hook, draft-guard, navigation, unsaved-changes
 * Model: glm-5.3-flash (ZCode); onLeave glm-5.4 (ZCode)
 * Related: src/client/navigationGuard.ts, src/client/useHashRoute.ts,
 *          src/client/claimDraft.ts, src/client/components/ClaimForm.tsx,
 *          tests/client/navigationGuard.test.ts
 */

import { useEffect, useRef } from 'react'
import { attachSameDocNavGuard, browserNavGuardHost } from './navigationGuard'

export function useUnsavedChangesGuard(
  isDirty: () => boolean,
  message: string,
  onLeave?: () => void,
): void {
  // Latest values, read by long-lived listeners through refs.
  const dirtyRef = useRef(isDirty)
  dirtyRef.current = isDirty
  const messageRef = useRef(message)
  messageRef.current = message
  const onLeaveRef = useRef(onLeave)
  onLeaveRef.current = onLeave

  useEffect(() => {
    const detach = attachSameDocNavGuard(browserNavGuardHost(), {
      shouldGuard: () => dirtyRef.current(),
      confirmLeave: () => window.confirm(messageRef.current),
      onLeave: () => onLeaveRef.current?.(),
    })
    const warnBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!dirtyRef.current()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => {
      detach()
      window.removeEventListener('beforeunload', warnBeforeUnload)
    }
  }, [])
}
