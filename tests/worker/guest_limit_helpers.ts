/**
 * Test fixtures for the strict GLOBAL guest rate limiter (GUEST_LIMIT_DO).
 *
 * Kept in its own file (not shared helpers.ts) so the global-limiter work
 * never races other agents editing helpers.ts. The route patch for
 * index.ts adds exactly ONE line to helpers.makeEnv:
 *   `GUEST_LIMIT_DO: makeGuestLimitNamespace(),`
 * importing from this module.
 *
 * `fakeGuestLimitState` is a minimal DurableObjectState stand-in backed by
 * real node:sqlite, so GuestRateLimitDO semantics (fixed windows, persistence
 * across a "restart" over the same database, alarms) are exercised, not
 * faked. `makeGuestLimitNamespace` fabricates GUEST_LIMIT_DO bindings:
 * "ok" counts with a REAL DO instance; deny/throw/malformed drive the
 * fail-closed paths (429 / 503 / 503).
 *
 * Tags: tests, helpers, durable-objects, ratelimit
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest_limit_do.ts, src/worker/auth/global_ratelimit.ts, tests/worker/helpers.ts
 */

import { DatabaseSync } from "node:sqlite";
import { GuestRateLimitDO, type GuestLimitState } from "../../src/worker/auth/guest_limit_do";
import type {
  GuestLimitDecision,
  GuestLimitNamespace,
  GuestRateLimitStub,
} from "../../src/worker/auth/global_ratelimit";

export function fakeGuestLimitState(
  database: DatabaseSync = new DatabaseSync(":memory:"),
): GuestLimitState & { database: DatabaseSync; alarms: number[] } {
  const alarms: number[] = [];
  const storage = {
    sql: {
      exec<T extends Record<string, unknown>>(
        query: string,
        ...bindings: unknown[]
      ): { toArray(): T[] } {
        const statement = database.prepare(query);
        if (/\bRETURNING\b/i.test(query)) {
          return { toArray: () => statement.all(...bindings) as T[] };
        }
        statement.run(...bindings);
        return { toArray: () => [] };
      },
    },
    getAlarm: async (): Promise<number | null> =>
      alarms.length > 0 ? alarms[alarms.length - 1]! : null,
    setAlarm: async (scheduledTime: number): Promise<void> => {
      alarms.push(scheduledTime);
    },
  };
  return { database, alarms, storage } as GuestLimitState & {
    database: DatabaseSync;
    alarms: number[];
  };
}

export interface GuestLimitNamespaceOptions {
  behavior?: "ok" | "deny" | "throw" | "malformed";
}

/** Fabricate a GUEST_LIMIT_DO binding for tests. */
export function makeGuestLimitNamespace(
  options: GuestLimitNamespaceOptions = {},
): GuestLimitNamespace {
  const behavior = options.behavior ?? "ok";
  const idFromName = () => ({ toString: () => "guest-limit-test" });
  if (behavior !== "ok") {
    const stub: GuestRateLimitStub =
      behavior === "deny"
        ? { check: async () => ({ allowed: false, retryAfterSeconds: 30 }) }
        : behavior === "throw"
          ? {
              check: async () => {
                throw new Error("guest limit DO unreachable");
              },
            }
          : {
              check: async () =>
                ({ allowed: "yes", retryAfterSeconds: 1 }) as unknown as GuestLimitDecision,
            };
    return { idFromName, get: () => stub };
  }
  const instance = new GuestRateLimitDO(fakeGuestLimitState());
  return { idFromName, get: () => ({ check: (scope, key) => instance.check(scope, key) }) };
}
