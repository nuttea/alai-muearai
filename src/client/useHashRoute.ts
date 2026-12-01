/**
 * Hash-based routing — survives static hosting without server rewrites.
 *
 * Route-aware (#14): before committing a route change the router asks the
 * navigation guards (`consultRouteLeave`). A declined Back/Forward or
 * programmatic hash write leaves the ROUTE AS RENDERED — a dirty claim form
 * is never unmounted first — and the guard itself undoes the history step.
 * Landing back on the route that is already shown is a settle, not a move:
 * no scroll jump and no focus steal.
 *
 * PUBLIC BROWSING (issue #6): #/shops, #/shops/:id (verified shops only) and
 * #/parts/:id (part categories) are plain public views; the id rides in
 * `browseId` and is only matched against server-published lists by the page.
 *
 * Tags: routing, hash-router, react-hook, navigation-guard, shops, parts
 * Model: glm-5.3-flash (ZCode); route-aware consult + browsing glm-5.4 (ZCode)
 * Related: src/client/App.tsx, src/client/navigationGuard.ts,
 *          src/client/pages/BrowsePages.tsx,
 *          src/client/useUnsavedChangesGuard.ts, src/client/claimDraft.ts,
 *          tests/client/navigationGuard.test.ts
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { consultRouteLeave } from './navigationGuard'

export type View =
  | 'stats'
  | 'stats-demo'
  | 'signin'
  | 'privacy'
  | 'account'
  | 'claims'
  | 'claim-new'
  | 'claim-detail'
  | 'moderation'
  | 'shops'
  | 'shop-detail'
  | 'part-detail'
  | 'not-found'

export interface Route {
  view: View
  claimId: string | null
  /** True for #/signin/recover — open straight onto the recovery-key form. */
  recover: boolean
  /**
   * Canonical id of the browsed entity for the public browsing pages (issue
   * #6): a verified shop id for #/shops/:id, a part-category id for
   * #/parts/:id. Null on every other view. It is only ever MATCHED against
   * the server's published lists — an unknown id renders not-found, never a
   * page — so no free text can reach a page through the URL.
   */
  browseId: string | null
}

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)

  switch (parts[0]) {
    case undefined:
      return { view: 'stats', claimId: null, recover: false, browseId: null }
    case 'stats-demo':
      // Dev-only synthetic demo; App renders NotFound for it in production.
      return { view: 'stats-demo', claimId: null, recover: false, browseId: null }
    case 'signin':
      // #/signin/recover lands straight on the recovery-key form (the
      // sign-in gate sends returning owners here).
      return {
        view: 'signin',
        claimId: null,
        recover: parts[1] === 'recover',
        browseId: null,
      }
    case 'privacy':
      return { view: 'privacy', claimId: null, recover: false, browseId: null }
    case 'account':
      return { view: 'account', claimId: null, recover: false, browseId: null }
    case 'claims':
      if (parts[1] === 'new') return { view: 'claim-new', claimId: null, recover: false, browseId: null }
      if (parts[1]) return { view: 'claim-detail', claimId: parts[1], recover: false, browseId: null }
      return { view: 'claims', claimId: null, recover: false, browseId: null }
    case 'moderation':
      return { view: 'moderation', claimId: null, recover: false, browseId: null }
    // Public browsing (issue #6): the verified-shop list, one verified shop,
    // one part category. An id with further segments (#/shops/a/b) is not a
    // page — it falls to not-found like any other unknown path.
    case 'shops':
      if (parts.length > 2) break
      return { view: parts[1] ? 'shop-detail' : 'shops', claimId: null, recover: false, browseId: parts[1] ?? null }
    case 'parts':
      if (parts.length !== 2) break
      return { view: 'part-detail', claimId: null, recover: false, browseId: parts[1] }
    default:
      return { view: 'not-found', claimId: null, recover: false, browseId: null }
  }
  return { view: 'not-found', claimId: null, recover: false, browseId: null }
}

function sameRoute(a: Route, b: Route): boolean {
  return a.view === b.view && a.claimId === b.claimId && a.recover === b.recover && a.browseId === b.browseId
}

/**
 * Route decision for one hashchange event, free of React so it is unit
 * tested without a DOM: the route to render after `hash` was pushed, and
 * whether it differs from the one on screen. `allowed: false` = a guard
 * declined and the current route must stay rendered.
 */
export function nextRoute(
  current: Route,
  hash: string,
  eventId?: number,
): { route: Route; changed: boolean; allowed: boolean } {
  const route = parse(hash)
  if (sameRoute(current, route)) {
    // Not a route change (a declined navigation landing back on the route
    // already shown): nothing to guard, and nobody is asked a second time.
    return { route: current, changed: false, allowed: true }
  }
  if (!consultRouteLeave(hash, eventId)) return { route: current, changed: false, allowed: false }
  return { route, changed: true, allowed: true }
}

export function useHashRoute(): { route: Route; navigate: (path: string) => void } {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash))
  const routeRef = useRef(route)
  routeRef.current = route

  useEffect(() => {
    const onHashChange = (event: HashChangeEvent) => {
      const next = nextRoute(routeRef.current, window.location.hash, event.timeStamp)
      if (!next.allowed) return // a guard declined; it reverts the URL itself
      if (!next.changed) return // settled back on the route already shown
      setRoute(next.route)
      window.scrollTo(0, 0)
      // Move focus with the route. A hash change does not reload the
      // document, so without this keyboard and screen-reader users stay on
      // the link they just activated, which now belongs to the previous page.
      document.querySelector<HTMLElement>('.shell-main')?.focus({ preventScroll: true })
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const navigate = useCallback((path: string) => {
    window.location.hash = path.startsWith('#') ? path : `#${path}`
  }, [])

  return { route, navigate }
}
