/**
 * Same-document navigation guard for the show-once recovery key screen.
 *
 * `beforeunload` covers refresh, close, and cross-document navigation — but
 * this app is hash-routed, so header links, in-page anchors, programmatic
 * `location.hash` writes, and the browser Back/Forward buttons all change
 * the route WITHOUT unloading the document and WITHOUT firing beforeunload.
 * The guard closes those gaps with two listeners:
 *
 *   1. Capture-phase click listener — intercepts same-document anchor
 *      navigation BEFORE the URL changes, so declining leaves no history
 *      entry, no route change, and no re-render. This covers every header /
 *      nav / whoami / footer link in one place.
 *   2. hashchange listener — covers browser Back/Forward and programmatic
 *      hash writes. Confirm first; on decline, undo the move with a single
 *      history step (back for a pushed entry, forward for a Back
 *      traversal). Even if the heuristic revert picks the wrong direction,
 *      the pending-key store re-shows the panel — the key itself is never
 *      lost by this path.
 *
 * ROUTE-AWARE (review amendment 2 / #14): the guard used to react AFTER
 * `hashchange`, and the hash router processed the same event and could
 * unmount a dirty form before the guard's opposite history step landed — so
 * "stay" could still lose the screen. Now every attached guard also
 * registers in `routeLeaveGuards`, and the router calls `consultRouteLeave`
 * BEFORE committing a route change. A declined navigation is decided once per
 * hashchange event (both listeners share the verdict, so the user is asked
 * once) and the router then does not change the rendered route at all; the
 * guard performs the single opposite history step as before. An APPROVED
 * navigation runs `onLeave`, so a form can discard its stored draft and
 * "leave without saving" is literally true.
 *
 * The DOM surface is injected through `SameDocNavGuardHost` so the whole
 * decision logic runs in tests without a browser.
 *
 * Tags: recovery-key, security, navigation-guard, hash-router, beforeunload
 * Model: glm-5.3-flash (ZCode); route-aware leave consult glm-5.4 (ZCode)
 * Related: src/client/components/RecoveryKeyPanel.tsx (arms this guard),
 *          src/client/useUnsavedChangesGuard.ts (the form's guard),
 *          src/client/recoveryKeyStore.ts, src/client/useHashRoute.ts,
 *          src/client/claimDraft.ts (cleared on a confirmed leave),
 *          src/client/context.tsx (programmatic sign-out hash write),
 *          tests/client/navigationGuard.test.ts, tests/client/draftGuard.test.ts
 */

/** URL parts the guard needs to classify a navigation as same-document. */
export interface NavGuardLocation {
  readonly href: string
  readonly hash: string
  readonly pathname: string
  readonly search: string
  readonly host: string
}

/** The subset of an HTMLAnchorElement the guard inspects. */
export interface NavGuardAnchor {
  href: string
  target: string
  hasAttribute(qualifiedName: string): boolean
}

/** Minimal shape the guard walks from event.target up to its anchor. */
export interface NavGuardNode {
  closest?: (selectors: string) => NavGuardAnchor | null
  parentElement?: NavGuardNode | null
}

/** The subset of a MouseEvent the guard reads. */
export interface NavGuardClickEvent {
  defaultPrevented: boolean
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  target: NavGuardNode | null
  preventDefault(): void
  stopPropagation(): void
}

export interface SameDocNavGuardHost {
  location(): NavGuardLocation
  historyLength(): number
  goBack(): void
  goForward(): void
  /** Perform an approved navigation (equivalent to the anchor click). */
  navigateToHash(hash: string): void
  /** Register the capture-phase click listener; return its detacher. */
  onAnchorClick(handler: (event: NavGuardClickEvent) => void): () => void
  /**
   * Register the hashchange listener; return its detacher. The handler is
   * handed the event's identity when the host has one (see NavGuardHashEvent).
   */
  onHashChange(handler: (event?: NavGuardHashEvent) => void): () => void
}

/**
 * The identity of one hashchange event. Every listener of the SAME event
 * sees the same `timeStamp`, which is what lets the router and the guard
 * share one verdict: microtasks run between listener callbacks, so a
 * time-based cache would expire before the second listener runs.
 */
export interface NavGuardHashEvent {
  readonly timeStamp: number
}

/** What the router asks before committing a route change. */
export interface RouteLeaveGuard {
  /** Whether there is something to protect right now. */
  armed: () => boolean
  /** Ask the user; true = the navigation may proceed. */
  confirmLeave: () => boolean
}

/** Every attached guard, in attachment order. */
const routeLeaveGuards = new Set<RouteLeaveGuard>()

/**
 * The verdict of the last consulted hashchange event. Both the router and
 * the guard's own listener read it, so one event asks the user exactly once.
 * It is keyed by the event's identity (and hash, and guard set): a later
 * event never inherits it, even one with the same hash.
 */
let routeLeaveDecision: {
  hash: string
  eventId: number | undefined
  guards: number
  verdict: boolean
  reverted: boolean
} | null = null
/** Bumped on every attach/detach: a verdict belongs to one guard set. */
let routeGuardsVersion = 0

/**
 * May the router commit `hash`? Synchronous; called from the hashchange
 * listener BEFORE any state update. Returns false when a guard declined: the
 * router keeps the current route rendered and the declining guard undoes the
 * history step itself. `eventId` identifies the hashchange event for hosts
 * that provide one; every listener of that event then shares one verdict.
 */
export function consultRouteLeave(hash: string, eventId?: number): boolean {
  if (
    routeLeaveDecision !== null &&
    routeLeaveDecision.hash === hash &&
    routeLeaveDecision.eventId === eventId &&
    routeLeaveDecision.guards === routeGuardsVersion
  ) {
    return routeLeaveDecision.verdict
  }
  let verdict = true
  for (const guard of routeLeaveGuards) {
    if (!guard.armed()) continue
    if (!guard.confirmLeave()) {
      verdict = false
      break
    }
  }
  routeLeaveDecision = { hash, eventId, verdict, guards: routeGuardsVersion, reverted: false }
  return verdict
}

/**
 * May THIS guard undo the declined navigation in flight? True exactly once
 * per declined hashchange event, however many guards are attached, so the
 * opposite history step is issued a single time.
 */
export function claimRouteLeaveRevert(): boolean {
  if (routeLeaveDecision === null || routeLeaveDecision.verdict || routeLeaveDecision.reverted) return false
  routeLeaveDecision.reverted = true
  return true
}

/** For tests only: forget every verdict and guard (the module is a singleton). */
export function resetRouteLeaveGuardsForTests(): void {
  routeLeaveGuards.clear()
  routeLeaveDecision = null
  routeGuardsVersion += 1
}

export interface SameDocNavGuardCallbacks {
  /**
   * Return true to allow leaving the guarded screen. Called at most once
   * per navigation attempt; synchronous (window.confirm) so the dialog
   * blocks before React can re-render the route.
   */
  confirmLeave: () => boolean
  /**
   * Whether there is something to protect RIGHT NOW. Omitted = always (the
   * recovery-key panel is armed for its whole lifetime). A form passes a
   * predicate that reads its live dirty state, so one long-lived guard
   * covers a screen that becomes dirty and clean repeatedly, and a screen
   * with nothing unsaved navigates normally with no prompt.
   */
  shouldGuard?: () => boolean
  /**
   * The user APPROVED leaving (link click, Back/Forward, programmatic hash
   * write). Called once per approved navigation, after the verdict. A form
   * uses it to discard its stored draft, so "leave without saving" is true.
   * Refresh/close (beforeunload) never reaches it: the draft survives a
   * reload.
   */
  onLeave?: () => void
}

/** Real-browser wiring: window + document behind the DOM-free host shape. */
export function browserNavGuardHost(): SameDocNavGuardHost {
  return {
    location: () => window.location,
    historyLength: () => window.history.length,
    goBack: () => window.history.back(),
    goForward: () => window.history.forward(),
    navigateToHash: (hash) => {
      window.location.hash = hash
    },
    onAnchorClick: (handler) => {
      // Click targets are Elements/Text nodes in practice; the structural
      // NavGuardNode view is guaranteed for those, hence the narrowing cast.
      const listener = (event: Event) => handler(event as unknown as NavGuardClickEvent)
      document.addEventListener('click', listener, true)
      return () => document.removeEventListener('click', listener, true)
    },
    onHashChange: (handler) => {
      // Both listeners of one event receive its timeStamp — the shared key.
      const listener = (event: HashChangeEvent) => handler(event)
      window.addEventListener('hashchange', listener)
      return () => window.removeEventListener('hashchange', listener)
    },
  }
}

export function attachSameDocNavGuard(
  host: SameDocNavGuardHost,
  opts: SameDocNavGuardCallbacks,
): () => void {
  const { confirmLeave, shouldGuard } = opts
  const armed = shouldGuard ?? (() => true)
  const onLeave = opts.onLeave ?? (() => {})
  const guardHash = host.location().hash
  // History depth when the guard armed / last settled back on guardHash.
  // Used only to pick the revert direction for a declined navigation.
  let baselineLength = host.historyLength()
  // Set when the user approves a click navigation: the location.hash write
  // below produces a trailing hashchange that must not prompt again.
  let approved = false

  /** Same-document target hash, or null when the link leaves the document. */
  const sameDocumentTargetHash = (href: string): string | null => {
    const loc = host.location()
    let url: URL
    try {
      url = new URL(href, loc.href)
    } catch {
      return null
    }
    if (url.host !== loc.host) return null
    if (url.pathname !== loc.pathname || url.search !== loc.search) return null
    return url.hash
  }

  const onAnchorClick = (event: NavGuardClickEvent): void => {
    // Anything the app (or another guard) already handled is left alone.
    if (event.defaultPrevented) return
    // Modified or middle clicks open a NEW document (new tab/window): this
    // document never unloads, so there is nothing to guard.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    // Clicks can land on a text node inside the anchor — walk up.
    const anchor =
      event.target?.closest?.('a[href]') ?? event.target?.parentElement?.closest?.('a[href]') ?? null
    if (!anchor) return
    if (anchor.target !== '' && anchor.target !== '_self') return
    if (anchor.hasAttribute('download')) return
    const targetHash = sameDocumentTargetHash(anchor.href)
    // null = cross-document (beforeunload already covers it); equal hash =
    // fragment scroll at most, no route change.
    if (targetHash === null || targetHash === host.location().hash) return

    if (!armed()) return // nothing to protect: let the navigation proceed
    // Same-document navigation — veto it and re-run it only if approved.
    event.preventDefault()
    event.stopPropagation()
    if (confirmLeave()) {
      approved = true
      host.navigateToHash(targetHash)
      onLeave()
    }
  }

  const onHashChange = (event?: NavGuardHashEvent): void => {
    const hash = host.location().hash
    if (hash === guardHash) {
      // Settled back on the guarded route (our own revert landing, or a
      // harmless no-op) — re-baseline the history depth.
      baselineLength = host.historyLength()
      return
    }
    if (approved) {
      approved = false
      return
    }
    if (!armed()) return
    // Same verdict the router got for this very event (whichever listener
    // runs first, the user is asked once). false = declined: the router kept
    // the guarded route rendered, and the step below brings the URL back.
    if (consultRouteLeave(hash, event?.timeStamp)) {
      // Approved Back/Forward/programmatic navigation. Proceed; the route
      // change unmounts the panel, and the pending-key store keeps the key
      // visible until it is acknowledged.
      onLeave()
      return
    }
    if (!claimRouteLeaveRevert()) return // another guard already undid this move
    // Declined: undo with the single opposite history step. A pushed entry
    // (programmatic location.hash write) sits ABOVE the guard — go back;
    // a plain Back traversal has no new entry — go forward. If the guess is
    // wrong the route still moves, but the takeover renderer re-shows the
    // key, so nothing is lost.
    if (host.historyLength() > baselineLength) {
      host.goBack()
    } else {
      host.goForward()
    }
  }

  const detachClick = host.onAnchorClick(onAnchorClick)
  const detachHash = host.onHashChange(onHashChange)
  // The router consults this guard before committing a route change. While an
  // approved click's own hash write is in flight the guard reports itself
  // disarmed, so that trailing event is not asked twice.
  const routeGuard: RouteLeaveGuard = {
    armed: () => !approved && armed(),
    confirmLeave: () => confirmLeave(),
  }
  routeLeaveGuards.add(routeGuard)
  routeGuardsVersion += 1
  return () => {
    detachClick()
    detachHash()
    routeLeaveGuards.delete(routeGuard)
    routeGuardsVersion += 1
  }
}
