/**
 * Same-document navigation guard tests: every same-document escape route
 * from the recovery-key screen (header links, in-page anchors, programmatic
 * hash writes, browser Back) must consult confirmLeave, and declining must
 * leave the screen intact. Cross-document and new-tab clicks stay untouched
 * (beforeunload covers those).
 *
 * ROUTE-AWARE (#14): the hash router asks the guards BEFORE it commits a
 * route change (`nextRoute` -> `consultRouteLeave`). The router half is
 * exercised here against the same guard engine, in both listener orders,
 * because in a browser either listener can run first.
 *
 * Tags: tests, recovery-key, security, navigation-guard, hash-router, draft-guard
 * Model: glm-5.3-flash (ZCode); route-aware cases glm-5.4 (ZCode)
 * Related: src/client/navigationGuard.ts, src/client/useHashRoute.ts,
 *          src/client/useUnsavedChangesGuard.ts, src/client/claimDraft.ts,
 *          src/client/components/RecoveryKeyPanel.tsx, src/client/App.tsx
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachSameDocNavGuard,
  resetRouteLeaveGuardsForTests,
  type NavGuardAnchor,
  type NavGuardClickEvent,
  type SameDocNavGuardHost,
} from "../../src/client/navigationGuard";
import { nextRoute, type Route } from "../../src/client/useHashRoute";

const BASE = "https://alai.example/app/index.html";

interface Harness {
  host: SameDocNavGuardHost;
  detach: () => void;
  setLength: (n: number) => void;
  click(anchor: NavGuardAnchor | null, init?: Partial<NavGuardClickEvent>): {
    prevented: boolean;
    stopped: boolean;
  };
  hashChange(nextHash: string): void;
  /** Fire the registered hashchange listeners for the hash already set. */
  fireHashChange(): void;
  /** Mutate the URL only — no event, as between a history step and dispatch. */
  location: { hash: string };
  backCalls: ReturnType<typeof vi.fn>;
  forwardCalls: ReturnType<typeof vi.fn>;
  navigations: string[];
}

function makeHarness(initialHash: string, initialLength = 5): Harness {
  const location = {
    href: `${BASE}${initialHash}`,
    hash: initialHash,
    pathname: "/app/index.html",
    search: "",
    host: "alai.example",
  };
  let length = initialLength;
  const backCalls = vi.fn();
  const forwardCalls = vi.fn();
  const navigations: string[] = [];
  const clickHandlers: Array<(event: NavGuardClickEvent) => void> = [];
  const hashHandlers: Array<() => void> = [];

  const host: SameDocNavGuardHost = {
    location: () => location,
    historyLength: () => length,
    goBack: () => backCalls(),
    goForward: () => forwardCalls(),
    navigateToHash: (hash) => {
      navigations.push(hash);
      location.hash = hash;
    },
    onAnchorClick: (handler) => {
      clickHandlers.push(handler);
      return () => {
        const index = clickHandlers.indexOf(handler);
        if (index >= 0) clickHandlers.splice(index, 1);
      };
    },
    onHashChange: (handler) => {
      hashHandlers.push(handler);
      return () => {
        const index = hashHandlers.indexOf(handler);
        if (index >= 0) hashHandlers.splice(index, 1);
      };
    },
  };

  return {
    host,
    detach: () => {
      clickHandlers.length = 0;
      hashHandlers.length = 0;
    },
    setLength: (n) => {
      length = n;
    },
    click(anchor, init = {}) {
      let prevented = false;
      let stopped = false;
      const target = anchor ? { closest: () => anchor } : null;
      const event: NavGuardClickEvent = {
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
        ...init,
      };
      for (const handler of [...clickHandlers]) handler(event);
      return { prevented, stopped };
    },
    hashChange(nextHash) {
      location.hash = nextHash;
      for (const handler of [...hashHandlers]) handler();
    },
    fireHashChange() {
      for (const handler of [...hashHandlers]) handler();
    },
    location,
    backCalls,
    forwardCalls,
    navigations,
  };
}

function anchor(href: string, extra?: Partial<NavGuardAnchor>): NavGuardAnchor {
  return {
    href,
    target: "",
    hasAttribute: () => false,
    ...extra,
  };
}

const stay = () => false;
const leave = () => true;

// Attached guards also register with the router's leave consult (a module
// singleton). Forget it after every test so one guard never answers for the next.
afterEach(() => resetRouteLeaveGuardsForTests());

describe("anchor click interception (header / in-page links)", () => {
  it("blocks a same-document link when the user declines, with no history change", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });

    const result = h.click(anchor("#/claims"));

    expect(result.prevented).toBe(true);
    expect(result.stopped).toBe(true);
    expect(h.navigations).toEqual([]);
  });

  it("re-runs an approved same-document navigation as a hash write", () => {
    const h = makeHarness("#/signin");
    attachSameDocNavGuard(h.host, { confirmLeave: leave });

    const result = h.click(anchor("#/claims"));

    expect(result.prevented).toBe(true);
    expect(h.navigations).toEqual(["#/claims"]);
  });

  it("leaves cross-document links alone (beforeunload covers them)", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const otherPath = h.click(anchor("https://alai.example/other/page.html#/claims"));
    const otherHost = h.click(anchor("https://else.example/app/index.html#/claims"));
    const bareDoc = h.click(anchor("https://alai.example/other/page.html"));

    expect(otherPath.prevented).toBe(false);
    expect(otherHost.prevented).toBe(false);
    expect(bareDoc.prevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    expect(h.navigations).toEqual([]);
  });

  it("ignores a link whose hash equals the current one (scroll at most)", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const result = h.click(anchor("#/account"));

    expect(result.prevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("ignores modified clicks, middle clicks, and right clicks", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const modified = h.click(anchor("#/claims"), { ctrlKey: true });
    const meta = h.click(anchor("#/claims"), { metaKey: true });
    const middle = h.click(anchor("#/claims"), { button: 1 });
    const right = h.click(anchor("#/claims"), { button: 2 });

    for (const result of [modified, meta, middle, right]) {
      expect(result.prevented).toBe(false);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("ignores anchors opening new browsing contexts or downloads", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const newTab = h.click(anchor("#/claims", { target: "_blank" }));
    const download = h.click(
      anchor("#/claims", { target: "__download__", hasAttribute: () => true }),
    );
    const self = h.click(anchor("#/claims", { target: "_self" }));

    expect(newTab.prevented).toBe(false);
    expect(download.prevented).toBe(false);
    expect(self.prevented).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("ignores clicks the app already handled", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const result = h.click(anchor("#/claims"), { defaultPrevented: true });

    expect(result.prevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("resolves anchors reached through text-node parents", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });

    const textTarget = { closest: undefined, parentElement: { closest: () => anchor("#/claims") } };
    const result = h.click(null, { target: textTarget as NavGuardClickEvent["target"] });

    expect(result.prevented).toBe(true);
  });

  it("ignores clicks outside any anchor", () => {
    const h = makeHarness("#/account");
    const spy = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave: spy });

    const none = h.click(null);
    const noClosest = h.click(null, {
      target: { closest: undefined, parentElement: null } as NavGuardClickEvent["target"],
    });

    expect(none.prevented).toBe(false);
    expect(noClosest.prevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("hashchange guard (browser Back/Forward, programmatic writes)", () => {
  it("asks before a Back traversal and undoes it with forward() when declined", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });

    h.hashChange("#/claims");

    expect(h.forwardCalls).toHaveBeenCalledTimes(1);
    expect(h.backCalls).not.toHaveBeenCalled();
  });

  it("allows an approved traversal without reverting", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: leave });

    h.hashChange("#/claims");

    expect(h.forwardCalls).not.toHaveBeenCalled();
    expect(h.backCalls).not.toHaveBeenCalled();
  });

  it("undoes a declined programmatic push with back()", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });
    h.setLength(6); // the push added a history entry

    h.hashChange("#/"); // e.g. sign-out writes location.hash = '#/'

    expect(h.backCalls).toHaveBeenCalledTimes(1);
    expect(h.forwardCalls).not.toHaveBeenCalled();
  });

  it("re-baselines after settling so later declines pick the right direction", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });

    // 1) programmatic push, declined -> back()
    h.setLength(6);
    h.hashChange("#/stats");
    expect(h.backCalls).toHaveBeenCalledTimes(1);

    // 2) the revert lands back on the guarded route
    h.hashChange("#/account");

    // 3) a later plain Back traversal (no new entry) -> forward()
    h.hashChange("#/claims");
    expect(h.forwardCalls).toHaveBeenCalledTimes(1);
    expect(h.backCalls).toHaveBeenCalledTimes(1);
  });

  it("does not re-prompt for the trailing hashchange of an approved click", () => {
    const h = makeHarness("#/signin");
    const confirmLeave = vi.fn(leave);
    attachSameDocNavGuard(h.host, { confirmLeave });

    h.click(anchor("#/claims")); // approved -> navigateToHash("#/claims")
    h.hashChange("#/claims"); // trailing event of the approved write

    expect(confirmLeave).toHaveBeenCalledTimes(1);
  });

  it("treats a hashchange back to the guarded hash as a no-op settle", () => {
    const h = makeHarness("#/account");
    const confirmLeave = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave });

    h.hashChange("#/account");

    expect(confirmLeave).not.toHaveBeenCalled();
    expect(h.forwardCalls).not.toHaveBeenCalled();
    expect(h.backCalls).not.toHaveBeenCalled();
  });
});

describe("detach", () => {
  it("stops guarding after detach", () => {
    const h = makeHarness("#/account");
    const confirmLeave = vi.fn(stay);
    const detach = attachSameDocNavGuard(h.host, { confirmLeave });

    detach();
    const result = h.click(anchor("#/claims"));
    h.hashChange("#/claims");

    expect(result.prevented).toBe(false);
    expect(confirmLeave).not.toHaveBeenCalled();
  });
});

describe("router-aware leave (#14): the route is decided BEFORE it is committed", () => {
  const FORM: Route = { view: "claim-new", claimId: null, recover: false, browseId: null };
  const LIST: Route = { view: "claims", claimId: null, recover: false, browseId: null };

  /** What the hash router does with one hashchange event. */
  function router(hash: string, current: Route = FORM) {
    return nextRoute(current, hash);
  }

  it("a declined Back changes NO route: the form route is what stays rendered", () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true });

    // Browser Back: both listeners see the same event, router first.
    h.location.hash = "#/claims";
    const decision = router("#/claims");
    h.fireHashChange();

    expect(decision.allowed).toBe(false);
    expect(decision.changed).toBe(false);
    expect(decision.route).toEqual(FORM); // still the claim form
    expect(confirmLeave).toHaveBeenCalledTimes(1); // asked exactly once
    expect(h.forwardCalls).toHaveBeenCalledTimes(1); // one opposite step
    expect(h.backCalls).not.toHaveBeenCalled();
  });

  it("guard listener first, router second: same outcome, still asked once", () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true });

    h.location.hash = "#/claims";
    h.fireHashChange();
    const decision = router("#/claims");

    expect(decision).toEqual({ route: FORM, changed: false, allowed: false });
    expect(confirmLeave).toHaveBeenCalledTimes(1);
    expect(h.forwardCalls).toHaveBeenCalledTimes(1);
  });

  it("the revert landing back on the guarded hash is a settle, not a move", async () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true });
    h.hashChange("#/claims"); // declined
    await Promise.resolve(); // (no state to clear: a verdict belongs to one event)

    // The guard's forward() lands: same route, no second question.
    h.location.hash = "#/claims/new";
    const landed = router("#/claims/new");
    h.fireHashChange();
    expect(landed).toEqual({ route: FORM, changed: false, allowed: true });
    expect(confirmLeave).toHaveBeenCalledTimes(1);
  });

  it("an approved Back is exactly one navigation: the route moves, nothing is reverted", () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(leave);
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true });

    h.location.hash = "#/claims";
    const decision = router("#/claims");
    h.fireHashChange();

    expect(decision.allowed).toBe(true);
    expect(decision.changed).toBe(true);
    expect(decision.route).toEqual(LIST);
    expect(confirmLeave).toHaveBeenCalledTimes(1);
    expect(h.forwardCalls).not.toHaveBeenCalled();
    expect(h.backCalls).not.toHaveBeenCalled();
  });

  it("a clean form is not asked and the route moves", () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => false });

    h.location.hash = "#/claims";
    const decision = router("#/claims");
    h.fireHashChange();

    expect(decision.route).toEqual(LIST);
    expect(confirmLeave).not.toHaveBeenCalled();
  });

  it("an approved navigation runs onLeave once; a declined one never does", () => {
    const leaving = makeHarness("#/claims/new");
    const onLeave = vi.fn();
    attachSameDocNavGuard(leaving.host, { confirmLeave: leave, shouldGuard: () => true, onLeave });
    leaving.location.hash = "#/claims";
    router("#/claims");
    leaving.fireHashChange();
    expect(onLeave).toHaveBeenCalledTimes(1);

    const staying = makeHarness("#/claims/new");
    const notLeaving = vi.fn();
    attachSameDocNavGuard(staying.host, { confirmLeave: stay, shouldGuard: () => true, onLeave: notLeaving });
    staying.location.hash = "#/claims";
    router("#/claims");
    staying.fireHashChange();
    expect(notLeaving).not.toHaveBeenCalled();
  });

  it("an approved link click does not ask again for its own trailing hashchange", () => {
    const h = makeHarness("#/claims/new");
    const confirmLeave = vi.fn(leave);
    const onLeave = vi.fn();
    attachSameDocNavGuard(h.host, { confirmLeave, shouldGuard: () => true, onLeave });

    h.click(anchor("#/claims")); // approved -> the guard re-runs it as a hash write
    const decision = router("#/claims"); // the router sees the trailing event
    h.fireHashChange();

    expect(decision.route).toEqual(LIST);
    expect(confirmLeave).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("two guards on one event are each asked at most once and one 'stay' wins", () => {
    const h = makeHarness("#/claims/new");
    const a = vi.fn(leave);
    const b = vi.fn(stay);
    attachSameDocNavGuard(h.host, { confirmLeave: a });
    attachSameDocNavGuard(h.host, { confirmLeave: b });

    h.location.hash = "#/claims";
    const decision = router("#/claims");
    h.fireHashChange();

    expect(decision.allowed).toBe(false);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(h.forwardCalls).toHaveBeenCalledTimes(1);
  });

  it("the recovery-key screen's always-armed guard keeps the route when declined", () => {
    const h = makeHarness("#/account");
    attachSameDocNavGuard(h.host, { confirmLeave: stay });

    h.location.hash = "#/";
    const decision = router("#/", { view: "account", claimId: null, recover: false, browseId: null });
    h.fireHashChange();

    expect(decision.allowed).toBe(false);
    expect(decision.route.view).toBe("account");
    expect(h.forwardCalls).toHaveBeenCalledTimes(1);
  });

  it("a detached guard no longer answers the router", () => {
    const h = makeHarness("#/claims/new");
    const detach = attachSameDocNavGuard(h.host, { confirmLeave: stay });
    detach();

    expect(router("#/claims").route).toEqual(LIST);
  });
});
