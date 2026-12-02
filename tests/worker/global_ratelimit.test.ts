/**
 * enforceGuestGlobalLimit caller tests: the fail-closed contract between the
 * guest routes and GuestRateLimitDO, plus the budget table contract with
 * wrangler.jsonc.
 *
 * Every failure mode refuses: missing namespace, idFromName/get/check
 * throwing, malformed decisions — 503 rate_limit_unavailable. ONLY an
 * explicit allowed:false yields 429 rate_limited; only allowed:true proceeds.
 * Also pins cross-layer agreement: the DO budgets must mirror the per-colo
 * `ratelimits` bindings (namespaces 1001-1003), and an end-to-end caller→DO
 * integration proves the sixth same-IP create is denied globally even with a
 * permissive per-colo binding.
 *
 * Tags: tests, ratelimit, abuse, fail-closed, durable-objects
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/global_ratelimit.ts, src/worker/auth/guest_limit_do.ts, wrangler.jsonc, tests/worker/guest_limit_helpers.ts
 */

import { describe, expect, it } from "vitest";
import { HttpError } from "../../src/worker/http";
import {
  GUEST_LIMIT_DO_IDENTITY,
  GUEST_LIMITS,
  GUEST_SCOPES,
  TOTAL_BUCKET_KEY,
  enforceGuestGlobalLimit,
  isGuestScope,
  type GuestLimitNamespace,
  type GuestRateLimitStub,
} from "../../src/worker/auth/global_ratelimit";
import { makeGuestLimitNamespace } from "./guest_limit_helpers";

function errOf(promise: Promise<void>): Promise<HttpError> {
  return promise.then(
    () => {
      throw new Error("expected the call to throw");
    },
    (err: unknown) => err as HttpError,
  );
}

function namespaceWith(stub: GuestRateLimitStub, opts?: { idFromNameThrows?: boolean; getThrows?: boolean }): GuestLimitNamespace {
  return {
    idFromName: opts?.idFromNameThrows
      ? () => {
          throw new Error("idFromName exploded");
        }
      : () => ({ toString: () => "test" }),
    get: opts?.getThrows
      ? () => {
          throw new Error("get exploded");
        }
      : () => stub,
  };
}

describe("enforceGuestGlobalLimit fail-closed paths", () => {
  const OK: GuestRateLimitStub = { check: async () => ({ allowed: true, retryAfterSeconds: 1 }) };

  it("allows an explicit allowed:true decision", async () => {
    await expect(enforceGuestGlobalLimit(namespaceWith(OK), "create", "203.0.113.7")).resolves.toBeUndefined();
  });

  it("refuses 503 when the namespace binding is missing", async () => {
    const err = await errOf(enforceGuestGlobalLimit(undefined, "create", "203.0.113.7"));
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(503);
    expect(err.code).toBe("rate_limit_unavailable");
  });

  it("refuses 503 when idFromName or get throws", async () => {
    for (const ns of [
      namespaceWith(OK, { idFromNameThrows: true }),
      namespaceWith(OK, { getThrows: true }),
    ]) {
      const err = await errOf(enforceGuestGlobalLimit(ns, "recover", "203.0.113.7"));
      expect(err.status).toBe(503);
      expect(err.code).toBe("rate_limit_unavailable");
    }
  });

  it("refuses 503 when the DO check throws", async () => {
    const err = await errOf(
      enforceGuestGlobalLimit(
        namespaceWith({
          check: async () => {
            throw new Error("DO unreachable");
          },
        }),
        "recover",
        "203.0.113.7",
      ),
    );
    expect(err.status).toBe(503);
    expect(err.code).toBe("rate_limit_unavailable");
  });

  it("refuses 503 on malformed decisions (the unknown must never allow)", async () => {
    for (const verdict of [null, undefined, {}, { allowed: "yes" }, { allowed: 1 }, "allowed"]) {
      const err = await errOf(
        enforceGuestGlobalLimit(
          namespaceWith({ check: async () => verdict as never }),
          "rotate",
          "acct-1",
        ),
      );
      expect(err.status).toBe(503);
      expect(err.code).toBe("rate_limit_unavailable");
    }
  });

  it("translates an explicit allowed:false into 429 rate_limited", async () => {
    const err = await errOf(
      enforceGuestGlobalLimit(
        namespaceWith({ check: async () => ({ allowed: false, retryAfterSeconds: 30 }) }),
        "create",
        "203.0.113.7",
      ),
    );
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(429);
    expect(err.code).toBe("rate_limited");
  });

  it("falls back to the scope window length when retryAfterSeconds is garbage", async () => {
    const err = await errOf(
      enforceGuestGlobalLimit(
        namespaceWith({ check: async () => ({ allowed: false, retryAfterSeconds: Number.NaN }) }),
        "rotate",
        "acct-1",
      ),
    );
    expect(err.status).toBe(429);
    expect(err.message).toContain("60");
  });

  it("refuses 503 on unknown scopes and unusable keys BEFORE touching the namespace", async () => {
    const stubCalls: string[] = [];
    const ns = namespaceWith({
      check: async (scope) => {
        stubCalls.push(scope);
        return { allowed: true, retryAfterSeconds: 1 };
      },
    });
    for (const [scope, key] of [
      ["admin", "203.0.113.7"],
      ["create", ""],
      ["create", "x".repeat(257)],
      ["create", TOTAL_BUCKET_KEY],
    ] as const) {
      const err = await errOf(enforceGuestGlobalLimit(ns, scope as never, key));
      expect(err.status).toBe(503);
    }
    expect(stubCalls).toHaveLength(0); // nothing reached the DO
  });
});

describe("global budget table contract", () => {
  it("covers exactly the three guest endpoints", () => {
    expect(GUEST_SCOPES).toEqual(["create", "recover", "rotate"]);
    expect(isGuestScope("create")).toBe(true);
    expect(isGuestScope("admin")).toBe(false);
  });

  it("mirrors the per-colo bindings in wrangler.jsonc (namespaces 1001-1003)", () => {
    // If the per-colo budget changes there, change the DO budget here so the
    // strict-global layer is never looser than the per-colo layer.
    expect(GUEST_LIMITS.create.perKey).toBe(5);
    expect(GUEST_LIMITS.recover.perKey).toBe(10);
    expect(GUEST_LIMITS.rotate.perKey).toBe(5);
    for (const scope of GUEST_SCOPES) {
      expect(GUEST_LIMITS[scope].windowSeconds).toBe(60);
      expect(GUEST_LIMITS[scope].total).toBeGreaterThan(GUEST_LIMITS[scope].perKey * 10);
    }
  });

  it("uses a stable, versioned DO identity", () => {
    expect(GUEST_LIMIT_DO_IDENTITY).toMatch(/^guest-abuse-global-v\d+$/);
  });
});

describe("caller → DO integration", () => {
  it("denies the sixth same-IP create globally even when the per-colo binding allows everything", async () => {
    const ns = makeGuestLimitNamespace(); // REAL counting DO instance
    for (let i = 0; i < 5; i++) {
      await expect(enforceGuestGlobalLimit(ns, "create", "203.0.113.7")).resolves.toBeUndefined();
    }
    const err = await errOf(enforceGuestGlobalLimit(ns, "create", "203.0.113.7"));
    expect(err.status).toBe(429);
    expect(err.code).toBe("rate_limited");
  });

  it("keys by account id for rotate: a different account is unaffected", async () => {
    const ns = makeGuestLimitNamespace();
    for (let i = 0; i < 5; i++) {
      await expect(enforceGuestGlobalLimit(ns, "rotate", "acct-A")).resolves.toBeUndefined();
    }
    await expect(errOf(enforceGuestGlobalLimit(ns, "rotate", "acct-A"))).resolves.toMatchObject({
      status: 429,
    });
    await expect(enforceGuestGlobalLimit(ns, "rotate", "acct-B")).resolves.toBeUndefined();
  });
});
