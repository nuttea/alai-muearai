/**
 * The draft guard and the remembered destination — the two halves of "you
 * cannot lose what you typed, and you come back to where you were".
 *
 * The guard is the same engine the recovery-key screen uses (navigationGuard)
 * armed by a live predicate. What matters for a form:
 *  - clean form → navigation is not touched at all, nobody is asked;
 *  - dirty form → every same-document exit asks first, and declining leaves
 *    the user where they were (including browser Back);
 *  - ONE long-lived guard follows the form as it goes clean → dirty → clean
 *    (a save confirmed) → dirty again — the flag is read at navigation
 *    time, never captured once.
 *
 * Tags: tests, draft-guard, unsaved-changes, return-journey, navigation, add-claim-intent
 * Model: glm-5.4 (ZCode)
 * Related: src/client/navigationGuard.ts, src/client/useUnsavedChangesGuard.ts,
 *          src/client/returnTo.ts, src/client/components/SessionGate.tsx,
 *          src/client/pages/SignInPage.tsx, src/client/App.tsx, e2e/guest-journey.spec.ts
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attachSameDocNavGuard,
  resetRouteLeaveGuardsForTests,
  type NavGuardClickEvent,
  type SameDocNavGuardHost,
} from '../../src/client/navigationGuard'
import {
  abandonClaimIntentIfLeftSignIn,
  CLAIM_INTENT_KEY,
  clearClaimIntent,
  isSafeReturnTarget,
  isSignInRoute,
  leavesSignInJourney,
  NEW_CLAIM_HASH,
  rememberClaimIntent,
  rememberReturnTo,
  resolveDestination,
  RETURN_TO_KEY,
  takeClaimIntent,
  takeReturnTo,
  type KeyValueStorage,
} from '../../src/client/returnTo'

const CLAIM_HASH = '#/claims/0123456789abcdef01234567'

// Attached guards also register with the router's leave consult (a module
// singleton). These harnesses detach listeners by hand; forget the registry
// too so one test's guard never answers for the next.
afterEach(() => resetRouteLeaveGuardsForTests())

function fakeHost(initialHash: string) {
  const location = {
    href: `https://alai.example/${initialHash}`,
    hash: initialHash,
    pathname: '/',
    search: '',
    host: 'alai.example',
  }
  let length = 4
  const clicks: Array<(event: NavGuardClickEvent) => void> = []
  const hashes: Array<() => void> = []
  const back = vi.fn()
  const forward = vi.fn()
  const navigations: string[] = []
  const host: SameDocNavGuardHost = {
    location: () => location,
    historyLength: () => length,
    goBack: () => back(),
    goForward: () => forward(),
    navigateToHash: (hash) => {
      navigations.push(hash)
      location.hash = hash
    },
    onAnchorClick: (handler) => {
      clicks.push(handler)
      return () => {
        clicks.splice(clicks.indexOf(handler), 1)
      }
    },
    onHashChange: (handler) => {
      hashes.push(handler)
      return () => {
        hashes.splice(hashes.indexOf(handler), 1)
      }
    },
  }
  return {
    host,
    /** A plain left-click on an in-page link. Returns whether it was vetoed. */
    click(href: string): boolean {
      let prevented = false
      const event = {
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: { closest: () => ({ href, target: '', hasAttribute: () => false }) },
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {},
      } as unknown as NavGuardClickEvent
      for (const handler of [...clicks]) handler(event)
      return prevented
    },
    /** The hash moved (Back/Forward/programmatic) and the event fired. */
    changeHash(next: string): void {
      location.hash = next
      location.href = `https://alai.example/${next}`
      for (const handler of [...hashes]) handler()
    },
    back,
    forward,
    navigations,
    detach: () => {
      clicks.length = 0
      hashes.length = 0
    },
  }
}

describe('draft guard — armed by a live dirty flag', () => {
  it('never touches navigation and never asks while the form is clean', () => {
    const h = fakeHost('#/claims/new')
    const confirmLeave = vi.fn(() => false) // would say "stay" if asked
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => false })
    expect(h.click('#/')).toBe(false) // not vetoed
    h.changeHash('#/')
    expect(confirmLeave).not.toHaveBeenCalled()
    expect(h.back).not.toHaveBeenCalled()
    h.detach()
  })

  it('vetoes a header link on a dirty form and asks; declining keeps the user on the page', () => {
    const h = fakeHost('#/claims/new')
    const confirmLeave = vi.fn(() => false)
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true })
    expect(h.click('#/')).toBe(true)
    expect(confirmLeave).toHaveBeenCalledTimes(1)
    expect(h.navigations).toEqual([]) // stayed
    h.detach()
  })

  it('approving continues the navigation exactly once', () => {
    const h = fakeHost('#/claims/new')
    attachSameDocNavGuard(h.host, { confirmLeave: () => true, shouldGuard: () => true })
    h.click('#/claims')
    expect(h.navigations).toEqual(['#/claims'])
    h.detach()
  })

  it('one long-lived guard follows the form: clean → dirty → saved → dirty', () => {
    const h = fakeHost(CLAIM_HASH)
    let dirty = false
    const confirmLeave = vi.fn(() => false)
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => dirty })

    // Clean: leaves without asking.
    expect(h.click('#/claims')).toBe(false)
    expect(confirmLeave).not.toHaveBeenCalled()

    // First edit: now every exit asks.
    dirty = true
    expect(h.click('#/claims')).toBe(true)
    expect(confirmLeave).toHaveBeenCalledTimes(1)

    // Save confirmed: clean again — no prompt, navigation proceeds.
    dirty = false
    expect(h.click('#/claims')).toBe(false)
    expect(confirmLeave).toHaveBeenCalledTimes(1)

    // Edited again: protected again.
    dirty = true
    h.changeHash('#/claims')
    expect(confirmLeave).toHaveBeenCalledTimes(2)
    h.detach()
  })

  it('a declined hash change on a dirty form is undone with one opposite history step', () => {
    const h = fakeHost(CLAIM_HASH)
    attachSameDocNavGuard(h.host, { confirmLeave: () => false, shouldGuard: () => true })
    // No new history entry (the length did not grow): the move was a plain
    // Back traversal, so the guard steps forward to come back.
    h.changeHash('#/claims')
    expect(h.forward).toHaveBeenCalledTimes(1)
    expect(h.back).not.toHaveBeenCalled()
    h.detach()
  })

  it('an approved Back is not reverted', () => {
    const h = fakeHost(CLAIM_HASH)
    attachSameDocNavGuard(h.host, { confirmLeave: () => true, shouldGuard: () => true })
    h.changeHash('#/claims')
    expect(h.back).not.toHaveBeenCalled()
    h.detach()
  })

  it('without a predicate the guard is always armed (recovery-key screen)', () => {
    const h = fakeHost('#/account')
    const confirmLeave = vi.fn(() => false)
    attachSameDocNavGuard(h.host, { confirmLeave })
    expect(h.click('#/')).toBe(true)
    expect(confirmLeave).toHaveBeenCalledTimes(1)
    h.detach()
  })
})

describe('remembered destination (return journey)', () => {
  function fakeStorage(seed: Record<string, string> = {}): KeyValueStorage & { dump(): string | null } {
    const map = new Map(Object.entries(seed))
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
      dump: () => map.get(RETURN_TO_KEY) ?? null,
    }
  }

  it('accepts only this app\'s protected routes', () => {
    for (const safe of [CLAIM_HASH, '#/claims', NEW_CLAIM_HASH, '#/account', '#/moderation']) {
      expect(isSafeReturnTarget(safe)).toBe(true)
    }
    for (const unsafe of [
      '#/',
      '#/signin',
      '#/signin/recover',
      '#/privacy',
      'https://evil.example/#/claims',
      '#/claims/not-a-real-id',
      // The new-claim form is accepted as the exact string only.
      '#/claims/new/',
      '#/claims/New',
      '#/claims/new/abc',
      '#/claims/new?x=1',
      '#/claims/new#frag',
      'https://evil.example/#/claims/new',
      'javascript:alert(1)',
      '',
    ]) {
      expect(isSafeReturnTarget(unsafe)).toBe(false)
    }
  })

  it('remembers a protected route and hands it back exactly once', () => {
    const store = fakeStorage()
    rememberReturnTo(CLAIM_HASH, store)
    expect(store.dump()).toBe(CLAIM_HASH)
    expect(takeReturnTo(store)).toBe(CLAIM_HASH)
    // Consumed: a later sign-in must not be bounced to the old claim.
    expect(takeReturnTo(store)).toBeNull()
    expect(store.dump()).toBeNull()
  })

  it('never stores a route that is not protected', () => {
    const store = fakeStorage()
    rememberReturnTo('#/signin', store)
    rememberReturnTo('https://evil.example/#/claims', store)
    expect(store.dump()).toBeNull()
    expect(takeReturnTo(store)).toBeNull()
  })

  it('drops a corrupted stored value instead of trusting it', () => {
    const store = fakeStorage({ [RETURN_TO_KEY]: 'https://evil.example/' })
    expect(takeReturnTo(store)).toBeNull()
    expect(store.dump()).toBeNull()
  })

  it('keeps working when storage is unavailable (private mode)', () => {
    takeReturnTo() // clear any leftover in-memory slot
    rememberReturnTo(CLAIM_HASH, null)
    expect(takeReturnTo(null)).toBe(CLAIM_HASH)
    expect(takeReturnTo(null)).toBeNull()
  })
})

// The add-claim intention and the ONE destination resolver behind sign-in and
// the recovery-key takeover (issue #18). `dump` reads either remembered slot.
describe('add-claim intention → destination resolver', () => {
  function slots(seed: Record<string, string> = {}): KeyValueStorage & { dump(key: string): string | null } {
    const map = new Map(Object.entries(seed))
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
      dump: (key) => map.get(key) ?? null,
    }
  }

  it('stores a fixed marker, not a URL, and reports it exactly once', () => {
    const store = slots()
    rememberClaimIntent(store)
    expect(store.dump(CLAIM_INTENT_KEY)).toBe('new')
    expect(takeClaimIntent(store)).toBe(true)
    expect(takeClaimIntent(store)).toBe(false)
    expect(store.dump(CLAIM_INTENT_KEY)).toBeNull()
  })

  it('add → create → acknowledge → the new-claim form', () => {
    const store = slots()
    rememberClaimIntent(store)
    expect(resolveDestination('new', store)).toBe(NEW_CLAIM_HASH)
  })

  it('add → recover (sign in to an existing account) → the new-claim form', () => {
    const store = slots()
    rememberClaimIntent(store)
    expect(resolveDestination('existing', store)).toBe(NEW_CLAIM_HASH)
  })

  it('generic sign-in (no intention) → the claims list, in both kinds', () => {
    expect(resolveDestination('existing', slots())).toBe('#/claims')
    expect(resolveDestination('new', slots())).toBe('#/claims')
  })

  it('recovery honours an existing valid claim-detail destination', () => {
    const store = slots()
    rememberReturnTo(CLAIM_HASH, store)
    expect(resolveDestination('existing', store)).toBe(CLAIM_HASH)
    // ... and nothing is left behind for the next sign-in.
    expect(store.dump(RETURN_TO_KEY)).toBeNull()
    expect(resolveDestination('existing', store)).toBe('#/claims')
  })

  it('a remembered route outranks the intention for a returning owner', () => {
    const store = slots()
    rememberClaimIntent(store)
    rememberReturnTo(CLAIM_HASH, store)
    expect(resolveDestination('existing', store)).toBe(CLAIM_HASH)
    expect(resolveDestination('existing', store)).toBe('#/claims')
  })

  it('a new account never lands on a remembered claim-detail destination', () => {
    const store = slots()
    rememberReturnTo(CLAIM_HASH, store)
    expect(resolveDestination('new', store)).toBe('#/claims')
    expect(store.dump(RETURN_TO_KEY)).toBeNull()
  })

  it('for a new account only the intention counts, never the remembered route', () => {
    const store = slots()
    rememberReturnTo(CLAIM_HASH, store)
    rememberClaimIntent(store)
    expect(resolveDestination('new', store)).toBe(NEW_CLAIM_HASH)
    expect(store.dump(RETURN_TO_KEY)).toBeNull()
    expect(store.dump(CLAIM_INTENT_KEY)).toBeNull()
  })

  it('is consumed once: the second sign-in goes to the claims list', () => {
    const store = slots()
    rememberClaimIntent(store)
    expect(resolveDestination('new', store)).toBe(NEW_CLAIM_HASH)
    expect(resolveDestination('new', store)).toBe('#/claims')
    expect(resolveDestination('existing', store)).toBe('#/claims')
  })

  it('a stale intention never replays: sign-out clears it', () => {
    const store = slots()
    rememberClaimIntent(store)
    clearClaimIntent(store)
    expect(resolveDestination('new', store)).toBe('#/claims')
    clearClaimIntent(store) // idempotent
  })

  it('every resolution consumes both slots', () => {
    const store = slots()
    rememberReturnTo('#/account', store)
    rememberClaimIntent(store)
    expect(resolveDestination('existing', store)).toBe('#/account')
    expect(resolveDestination('new', store)).toBe('#/claims')
  })

  it('a corrupted intention is dropped rather than trusted', () => {
    const store = slots({ [CLAIM_INTENT_KEY]: 'https://evil.example/' })
    expect(takeClaimIntent(store)).toBe(false)
    expect(store.dump(CLAIM_INTENT_KEY)).toBeNull()
  })

  it('keeps working when storage is unavailable (private mode)', () => {
    clearClaimIntent(null)
    takeReturnTo(null) // clear any leftover in-memory slots
    rememberClaimIntent(null)
    expect(resolveDestination('new', null)).toBe(NEW_CLAIM_HASH)
    rememberClaimIntent(null)
    expect(resolveDestination('existing', null)).toBe(NEW_CLAIM_HASH)
  })
})

// The intention is scoped to the sign-in journey (App.tsx calls this on
// every route change): leaving #/signin / #/signin/recover for any other
// route without signing in abandons it.
describe('add-claim intention is scoped to the sign-in journey', () => {
  function slots(): KeyValueStorage & { dump(key: string): string | null } {
    const map = new Map<string, string>()
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
      dump: (key) => map.get(key) ?? null,
    }
  }

  it('the sign-in routes are exactly #/signin and #/signin/recover', () => {
    expect(isSignInRoute('#/signin')).toBe(true)
    expect(isSignInRoute('#/signin/recover')).toBe(true)
    for (const hash of ['#/', '#/claims/new', '#/signin/x', '#/privacy', '', '#/signin?x=1']) {
      expect(isSignInRoute(hash), hash).toBe(false)
    }
  })

  it('a route change is "leaving" only from a sign-in route to a non-sign-in one', () => {
    expect(leavesSignInJourney('#/signin', '#/')).toBe(true)
    expect(leavesSignInJourney('#/signin', '#/privacy')).toBe(true)
    expect(leavesSignInJourney('#/signin/recover', '#/shops')).toBe(true)
    expect(leavesSignInJourney('#/signin', '')).toBe(true)
    // Staying inside the journey (the gate's own link between the two).
    expect(leavesSignInJourney('#/signin', '#/signin/recover')).toBe(false)
    expect(leavesSignInJourney('#/signin/recover', '#/signin')).toBe(false)
    // Arriving at the journey — the "Add my claim" click itself.
    expect(leavesSignInJourney('#/', '#/signin')).toBe(false)
    expect(leavesSignInJourney('#/claims/new', '#/signin/recover')).toBe(false)
    // Anywhere else, and a freshly loaded page (no "from").
    expect(leavesSignInJourney('#/', '#/shops')).toBe(false)
    expect(leavesSignInJourney(null, '#/')).toBe(false)
    expect(leavesSignInJourney(null, '#/claims')).toBe(false)
    // No change at all.
    expect(leavesSignInJourney('#/signin', '#/signin')).toBe(false)
  })

  it('abandoned: Add my claim → sign-in → leaves for a public route → a later sign-in goes to the list', () => {
    const store = slots()
    rememberClaimIntent(store)
    abandonClaimIntentIfLeftSignIn('#/', '#/signin', store) // the click: kept
    abandonClaimIntentIfLeftSignIn('#/signin', '#/signin/recover', store) // looked at recovery: kept
    expect(store.dump(CLAIM_INTENT_KEY)).toBe('new')
    abandonClaimIntentIfLeftSignIn('#/signin/recover', '#/privacy', store) // wandered off
    expect(store.dump(CLAIM_INTENT_KEY)).toBeNull()
    expect(resolveDestination('new', store)).toBe('#/claims')
  })

  it('kept: the normal path — Add my claim → sign-in → create / recover → the new-claim form', () => {
    for (const kind of ['new', 'existing'] as const) {
      const store = slots()
      rememberClaimIntent(store)
      abandonClaimIntentIfLeftSignIn('#/', '#/signin', store)
      // Sign-in consumes the intention BEFORE it navigates away; the route
      // change that follows (to the form) therefore finds nothing to abandon.
      const destination = resolveDestination(kind, store)
      abandonClaimIntentIfLeftSignIn('#/signin', destination, store)
      expect(destination).toBe(NEW_CLAIM_HASH)
    }
  })

  it('never touches the remembered claim-detail destination for a returning owner', () => {
    const store = slots()
    rememberReturnTo(CLAIM_HASH, store)
    rememberClaimIntent(store)
    // The gate sends a signed-out owner from the claim to sign-in; while
    // there the intention is dropped by a detour — the claim route survives.
    abandonClaimIntentIfLeftSignIn('#/signin', '#/', store)
    expect(store.dump(RETURN_TO_KEY)).toBe(CLAIM_HASH)
    expect(store.dump(CLAIM_INTENT_KEY)).toBeNull()
    expect(resolveDestination('existing', store)).toBe(CLAIM_HASH)
  })

  it('works without storage (private mode)', () => {
    clearClaimIntent(null)
    rememberClaimIntent(null)
    abandonClaimIntentIfLeftSignIn('#/signin', '#/', null)
    expect(resolveDestination('new', null)).toBe('#/claims')
  })
})
