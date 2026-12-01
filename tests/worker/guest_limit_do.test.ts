/**
 * GuestRateLimitDO unit tests: exact fixed-window semantics over REAL SQLite
 * (node:sqlite stand-in for DO storage.sql) with an injected clock.
 *
 * Pins the strict-global contract: per-key budget holds across keys' colos
 * (single DO), denied attempts consume budget, the global ceiling caps many
 * distinct IPs, scopes are isolated, counts survive a restart (storage, not
 * memory), unknown scopes / bad keys / storage anomalies THROW (the caller
 * fail-closes 503 on any throw), and old windows are pruned (checks + alarm).
 *
 * Tags: tests, durable-objects, ratelimit, fail-closed
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/guest_limit_do.ts, src/worker/auth/global_ratelimit.ts, tests/worker/guest_limit_helpers.ts
 */

import { describe, expect, it } from "vitest";
import { GuestRateLimitDO } from "../../src/worker/auth/guest_limit_do";
import { fakeGuestLimitState } from "./guest_limit_helpers";

const T0 = 1_700_000_000_000; // fixed epoch for deterministic windows
const WINDOW_MS = 60_000;

/** A DO bound to a controllable clock and its (inspectable) SQLite state. */
function makeDo() {
  let now = T0;
  const state = fakeGuestLimitState();
  const limiter = new GuestRateLimitDO(state, undefined, () => now);
  return {
    limiter,
    state,
    advance(ms: number) {
      now += ms;
    },
    rows: () =>
      state.database
        .prepare(`SELECT scope, key, window_start, count FROM guest_limit_buckets`)
        .all() as Array<{ scope: string; key: string; window_start: number; count: number }>,
  };
}

describe("GuestRateLimitDO per-key windows", () => {
  it("allows exactly the per-key budget, then denies the next attempt", async () => {
    const { limiter } = makeDo();
    for (let i = 0; i < 5; i++) {
      const decision = await limiter.check("create", "203.0.113.7");
      expect(decision.allowed).toBe(true);
    }
    const denied = await limiter.check("create", "203.0.113.7");
    expect(denied.allowed).toBe(false);
  });

  it("reports a retry window inside (0, windowSeconds] on denial", async () => {
    const { limiter } = makeDo();
    for (let i = 0; i < 5; i++) await limiter.check("create", "203.0.113.7");
    const denied = await limiter.check("create", "203.0.113.7");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBeGreaterThan(0);
    expect(denied.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("keys are independent: a second IP gets its own budget", async () => {
    const { limiter } = makeDo();
    for (let i = 0; i < 5; i++) await limiter.check("create", "203.0.113.7");
    expect((await limiter.check("create", "203.0.113.7")).allowed).toBe(false);
    // A different source is untouched...
    expect((await limiter.check("create", "198.51.100.9")).allowed).toBe(true);
    // ...even though the first key is exhausted (global ceiling 100 far away).
    for (let i = 0; i < 4; i++) {
      expect((await limiter.check("create", "198.51.100.9")).allowed).toBe(true);
    }
    expect((await limiter.check("create", "198.51.100.9")).allowed).toBe(false);
  });

  it("resets when the fixed window rolls over", async () => {
    const { limiter, advance } = makeDo();
    for (let i = 0; i < 10; i++) await limiter.check("recover", "203.0.113.7");
    expect((await limiter.check("recover", "203.0.113.7")).allowed).toBe(false);
    advance(WINDOW_MS + 1);
    expect((await limiter.check("recover", "203.0.113.7")).allowed).toBe(true);
  });

  it("counts DENIED attempts too: hammering cannot outpace the window", async () => {
    const { limiter, rows } = makeDo();
    for (let i = 0; i < 5; i++) await limiter.check("create", "203.0.113.7");
    for (let i = 0; i < 3; i++) {
      expect((await limiter.check("create", "203.0.113.7")).allowed).toBe(false);
    }
    // 8 attempts recorded, so the budget is genuinely consumed, not probed.
    const perKey = rows().find((r) => r.key === "203.0.113.7");
    expect(perKey?.count).toBe(8);
  });

  it("gives a rolled-over window its own fresh budget", async () => {
    // Start exactly ON a window boundary so "advance 55s stays inside window
    // one" is arithmetic, not offset-dependent (T0 itself sits 20s into a window).
    let now = Math.ceil(T0 / WINDOW_MS) * WINDOW_MS;
    const state = fakeGuestLimitState();
    const limiter = new GuestRateLimitDO(state, undefined, () => now);
    // Window one: exactly 5 allowed, 6th denied.
    for (let i = 0; i < 5; i++) await limiter.check("rotate", "acct-1");
    expect((await limiter.check("rotate", "acct-1")).allowed).toBe(false);
    now += 55_000; // still inside window one (5s left): still denied
    expect((await limiter.check("rotate", "acct-1")).allowed).toBe(false);
    now += 10_000; // cross the boundary into window two
    // Window two starts fresh: 5 more allowed before its own cap.
    for (let i = 0; i < 5; i++) {
      expect((await limiter.check("rotate", "acct-1")).allowed).toBe(true);
    }
    expect((await limiter.check("rotate", "acct-1")).allowed).toBe(false); // 6th in window two
  });
});

describe("GuestRateLimitDO global ceiling and scope isolation", () => {
  it("caps attempts across MANY distinct keys (multi-IP attacker)", async () => {
    const { limiter } = makeDo();
    // create: total ceiling 100/min across all keys.
    for (let i = 0; i < 100; i++) {
      const decision = await limiter.check("create", `203.0.113.${i}`);
      expect(decision.allowed).toBe(true);
    }
    const over = await limiter.check("create", "203.0.113.1000");
    expect(over.allowed).toBe(false);
    // A key that never made a single request is still denied: the ceiling is global.
    expect((await limiter.check("create", "198.51.100.1")).allowed).toBe(false);
  });

  it("isolates scopes: a create flood does not limit recover or rotate", async () => {
    const { limiter } = makeDo();
    for (let i = 0; i < 100; i++) await limiter.check("create", `203.0.113.${i}`);
    expect((await limiter.check("create", "203.0.113.x")).allowed).toBe(false);
    expect((await limiter.check("recover", "203.0.113.x")).allowed).toBe(true);
    expect((await limiter.check("rotate", "acct-9")).allowed).toBe(true);
  });

  it("keeps per-scope totals in separate buckets", async () => {
    const { limiter, rows } = makeDo();
    for (let i = 0; i < 10; i++) await limiter.check("recover", `203.0.113.${i}`);
    const totals = rows().filter((r) => r.key === "__total__");
    expect(totals).toHaveLength(1);
    expect(totals[0]?.scope).toBe("recover");
    expect(totals[0]?.count).toBe(10);
  });
});

describe("GuestRateLimitDO fail-closed inputs", () => {
  it("throws on an unknown scope instead of inventing a limit", async () => {
    const { limiter } = makeDo();
    await expect(limiter.check("admin", "203.0.113.7")).rejects.toThrow(/unknown scope/);
    await expect(limiter.check("", "203.0.113.7")).rejects.toThrow(/unknown scope/);
  });

  it("throws on empty, oversized, or reserved keys", async () => {
    const { limiter } = makeDo();
    await expect(limiter.check("create", "")).rejects.toThrow(/invalid key/);
    await expect(limiter.check("create", "   ")).rejects.toThrow(/invalid key/);
    await expect(limiter.check("create", "x".repeat(257))).rejects.toThrow(/invalid key/);
    await expect(limiter.check("create", "__total__")).rejects.toThrow(/invalid key/);
  });

  it("throws (refuses) when storage breaks, never silently allows", async () => {
    const { limiter, state } = makeDo();
    await limiter.check("create", "203.0.113.7"); // schema memoized now
    state.database.exec(`DROP TABLE guest_limit_buckets`);
    await expect(limiter.check("create", "203.0.113.7")).rejects.toThrow();
  });
});

describe("GuestRateLimitDO durability and hygiene", () => {
  it("counts survive a restart: a NEW instance over the same storage inherits the window", async () => {
    const database = fakeGuestLimitState().database;
    let now = T0;
    const stateOne = fakeGuestLimitState(database);
    const first = new GuestRateLimitDO(stateOne, undefined, () => now);
    for (let i = 0; i < 5; i++) await first.check("create", "203.0.113.7");

    // Simulate eviction + rehydration: fresh object, same SQLite storage.
    const stateTwo = fakeGuestLimitState(database);
    const second = new GuestRateLimitDO(stateTwo, undefined, () => now);
    const decision = await second.check("create", "203.0.113.7");
    expect(decision.allowed).toBe(false); // an in-memory limiter would "forget" and allow
  });

  it("schedules the backstop alarm once per incarnation, then keeps it alive via alarm()", async () => {
    const { limiter, state, advance } = makeDo();
    await limiter.check("create", "203.0.113.7");
    expect(state.alarms).toHaveLength(1);
    await limiter.check("create", "203.0.113.8");
    await limiter.check("create", "203.0.113.9");
    expect(state.alarms).toHaveLength(1); // not re-armed while pending
    expect(state.alarms[0]).toBe(T0 + 10 * 60 * 1000);

    advance(10 * 60 * 1000);
    await limiter.alarm(); // runtime fires the alarm; handler must reschedule
    expect(state.alarms).toHaveLength(2);
    expect(state.alarms[1]).toBe(T0 + 20 * 60 * 1000);
  });

  it("alarm() prunes windows past the retention horizon", async () => {
    const { limiter, state, advance, rows } = makeDo();
    await limiter.check("create", "203.0.113.7");
    expect(rows()).toHaveLength(2); // per-key + __total__
    advance(2 * 60 * 60 * 1000); // way past RETENTION_MS (1h)
    await limiter.alarm();
    expect(rows()).toHaveLength(0);
    expect(state.alarms).toHaveLength(2);
  });

  it("opportunistic sweep during checks also prunes old rows", async () => {
    const { limiter, advance, rows } = makeDo();
    await limiter.check("create", "192.0.2.42"); // unique key, avoids loop collisions
    advance(2 * 60 * 60 * 1000);
    // CLEANUP_EVERY is 128; drive 128 checks so the sweep fires.
    for (let i = 0; i < 64; i++) {
      await limiter.check("recover", `203.0.113.${i}`);
      await limiter.check("recover", `198.51.100.${i}`);
    }
    const survivingOld = rows().filter((r) => r.key === "192.0.2.42");
    expect(survivingOld).toHaveLength(0);
    expect(rows().length).toBeGreaterThan(0); // current windows kept
  });
});
