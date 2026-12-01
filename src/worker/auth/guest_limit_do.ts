/**
 * `GuestRateLimitDO` — the strict GLOBAL guest abuse limiter Durable Object.
 *
 * Why a DO: Workers Rate Limiting bindings are approximate and per-colo, so a
 * multi-location attacker multiplies every binding budget by the number of
 * locations they reach. ALL colos route to ONE instance of this class
 * (idFromName, see GUEST_LIMIT_DO_IDENTITY in global_ratelimit.ts), and DO
 * execution is single-threaded, so fixed-window counts here are exact — and
 * they live in this object's FREE-PLAN SQLite storage (`storage.sql`), so
 * they survive eviction and restart instead of resetting with an isolate.
 *
 * Semantics (see global_ratelimit.ts for the budgets):
 *  - Fixed windows: window_start = floor(now / windowMs) * windowMs.
 *  - Two buckets per check: (scope, key) and (scope, "__total__"), the latter
 *    capping distributed multi-IP attacks.
 *  - EVERY attempt counts, denied ones included — probing the boundary costs
 *    budget. Denied callers receive retryAfterSeconds until the window rolls.
 *  - The increment + decision run as ONE synchronous block (sql.exec is
 *    synchronous and nothing awaits between the statements), so concurrent
 *    requests from every colo serialize on the DO's input gates and no two
 *    requests can both observe the "last allowed slot".
 *
 * Fail-closed contract with the caller: `check` either returns an explicit
 * decision or THROWS (unknown scope, bad key, storage failure) — the caller
 * turns any throw into 503 rate_limit_unavailable. An absent RETURNING row is
 * a throw, never an implicit allow.
 *
 * Storage hygiene: rows older than one hour are dead weight (windows are
 * 60s); they are pruned opportunistically every CLEANUP_EVERY checks and by
 * the storage alarm every ALARM_PERIOD_MS as the backstop (alarms fire even
 * when the object is evicted).
 *
 * The class EXTENDS DurableObject from "cloudflare:workers": workerd refuses
 * RPC calls (stub.check) on classes that don't derive the RPC-capable base
 * ("The receiving Durable Object does not support RPC" — reproduced against
 * the real runtime). The storage surface stays structural (GuestLimitState)
 * so the unit tests still drive the class with a hand-rolled state over
 * node:sqlite in plain vitest.
 *
 * Tags: durable-objects, ratelimit, abuse, security, fail-closed, sqlite
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/auth/global_ratelimit.ts, wrangler.jsonc, tests/worker/guest_limit_do.test.ts
 */

import { DurableObject } from "cloudflare:workers";
import {
  GUEST_LIMITS,
  TOTAL_BUCKET_KEY,
  isGuestScope,
  type GuestLimitDecision,
  type GuestScope,
} from "./global_ratelimit";

/** Rows older than this are pruned; far above the longest window (60s). */
const RETENTION_MS = 60 * 60 * 1000;
/** Opportunistic sweep cadence (checks between sweeps, per incarnation). */
const CLEANUP_EVERY = 128;
/** Alarm backstop period; alarms fire even for evicted objects. */
const ALARM_PERIOD_MS = 10 * 60 * 1000;
/** Regular keys are never longer than this (IPs / account ids are small). */
const MAX_KEY_LENGTH = 256;

/**
 * The only surface of `DurableObjectState` this object uses, declared
 * structurally so tests can drive the class with a hand-rolled state over
 * node:sqlite without workers-types RPC generics. The real runtime state
 * satisfies this shape.
 */
export interface GuestLimitState {
  readonly storage: {
    readonly sql: {
      exec<T extends Record<string, unknown>>(
        query: string,
        ...bindings: unknown[]
      ): { toArray(): T[] };
    };
    getAlarm(): Promise<number | null>;
    setAlarm(scheduledTime: number): Promise<void>;
  };
}

interface CountRow extends Record<string, unknown> {
  count: number;
}

export class GuestRateLimitDO extends DurableObject {
  protected readonly state: GuestLimitState;
  private readonly now: () => number;
  private schemaReady = false;
  private checks = 0;
  private alarmEnsured = false;

  constructor(
    state: GuestLimitState,
    // The runtime passes its env; the limiter needs nothing from it (budgets
    // are the code constants in global_ratelimit.ts — env cannot loosen them).
    env: unknown = undefined,
    // Injectable clock for deterministic tests; production default is Date.now.
    now: () => number = Date.now,
  ) {
    // workerd requires the RPC-capable base class to receive the real state.
    // Tests pass a structural fake; it satisfies only the storage surface the
    // limiter touches, so the base gets an opaque stand-in rather than the fake
    // itself (the base stores ctx but this class never reads it — all state
    // access goes through the structural GuestLimitState below).
    super(state as unknown as DurableObjectState, env as never);
    this.state = state;
    this.now = now;
  }

  /**
   * Count one attempt and decide. Throws on any condition where a decision
   * cannot be produced honestly (unknown scope, invalid key, storage anomaly)
   * — the caller fail-closes those with 503.
   */
  async check(scope: string, key: string): Promise<GuestLimitDecision> {
    this.ensureSchema();
    if (!isGuestScope(scope)) {
      throw new Error(`guest limiter: unknown scope "${scope}"`);
    }
    const normalizedKey = typeof key === "string" ? key.trim() : "";
    if (
      normalizedKey === "" ||
      normalizedKey.length > MAX_KEY_LENGTH ||
      normalizedKey === TOTAL_BUCKET_KEY
    ) {
      throw new Error("guest limiter: invalid key");
    }
    const limits = GUEST_LIMITS[scope];
    const now = this.now();
    const windowMs = limits.windowSeconds * 1000;
    const windowStart = Math.floor(now / windowMs) * windowMs;

    // --- synchronous atomic section (no await until the decision is made) ---
    const perKeyCount = this.increment(scope, normalizedKey, windowStart);
    const totalCount = this.increment(scope, TOTAL_BUCKET_KEY, windowStart);
    const allowed = perKeyCount <= limits.perKey && totalCount <= limits.total;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
    // -----------------------------------------------------------------------

    this.checks += 1;
    if (this.checks % CLEANUP_EVERY === 0) this.sweep(now);
    if (!this.alarmEnsured) {
      this.alarmEnsured = true;
      const existing = await this.state.storage.getAlarm();
      if (existing === null || existing < now) {
        await this.state.storage.setAlarm(now + ALARM_PERIOD_MS);
      }
    }
    return { allowed, retryAfterSeconds };
  }

  /** Alarm backstop: prune dead rows and keep the alarm alive. */
  async alarm(): Promise<void> {
    this.ensureSchema();
    const now = this.now();
    this.sweep(now);
    await this.state.storage.setAlarm(now + ALARM_PERIOD_MS);
  }

  /**
   * One upsert-and-return. The missing-row case is a THROW (fail-closed), not
   * a zero: an implicit count of 0 would read as "nothing used" and allow.
   */
  private increment(scope: GuestScope, key: string, windowStart: number): number {
    const rows = this.state.storage.sql
      .exec<CountRow>(
        `INSERT INTO guest_limit_buckets (scope, key, window_start, count)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(scope, key, window_start) DO UPDATE SET count = count + 1
         RETURNING count`,
        scope,
        key,
        windowStart,
      )
      .toArray();
    const row = rows[0];
    if (rows.length !== 1 || row === undefined || typeof row.count !== "number") {
      throw new Error("guest limiter: increment returned no count");
    }
    return row.count;
  }

  private sweep(now: number): void {
    this.state.storage.sql.exec(
      `DELETE FROM guest_limit_buckets WHERE window_start < ?`,
      now - RETENTION_MS,
    );
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    this.state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS guest_limit_buckets (
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      window_start INTEGER NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (scope, key, window_start)
    )`);
    this.schemaReady = true;
  }
}
