/**
 * Fail-soft buffered logger that ships NDJSON lines to the Datadog HTTP log
 * intake (server side, complementing the browser SDKs in src/client).
 *
 * Contract:
 *  - BATCHED: lines accumulate in a per-isolate buffer and POST as NDJSON when
 *    the batch reaches LOG_BATCH_SIZE (20), when a request completes
 *    (flushOnRequestCompletion, called from the fetch handler's finish path),
 *    or when the LOG_FLUSH_DELAY_MS (5s) interval fires — the interval is the
 *    registered "alarm-like" timer (waitUntil-scheduled, cancelled by any
 *    real flush) that guarantees a quiet buffer cannot sit forever.
 *  - NON-BLOCKING: every POST rides `ctx.waitUntil` (tracked so tests can
 *    drain it), so logging never delays a response.
 *  - FAIL-SOFT: a missing DD_API_KEY disables the logger entirely; intake
 *    network errors and non-2xx responses drop the batch silently. A logging
 *    failure NEVER throws into a response.
 *  - PRIVATE (static denylist, see sanitizeValue/stripQuery/maskEmails):
 *    request bodies are structurally unloggable (the API has no field for
 *    them), denylisted keys (authorization/cookie/csrf headers, emails,
 *    recovery keys, tokens, secrets, session ids) are replaced with
 *    REDACTED, email-shaped substrings are masked, and query strings are
 *    stripped from paths — URLs may carry keys/tokens/PII as parameters.
 *    The DD_API_KEY itself is never written to any log line; it travels only
 *    in the intake request's DD-API-KEY header.
 *
 * Tags: logging, observability, datadog, privacy, fail-soft
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/index.ts, src/worker/env.ts, src/worker/http.ts, tests/worker/logging.test.ts
 */

/** Datadog Logs HTTP intake (NDJSON batch — content type application/json). */
export const DATADOG_INTAKE_URL = "https://http-intake.logs.datadoghq.com/api/v2/logs";

/** Flush as soon as this many lines are buffered. */
export const LOG_BATCH_SIZE = 20;

/** Interval for the registered waitUntil-scheduled flush ("alarm-like"). */
export const LOG_FLUSH_DELAY_MS = 5000;

/**
 * Fraction of requests that emit the summary request log line (one line per
 * request maximum). 1.0 = every request logs (product decision 2026-11-21):
 * volume control happens in Datadog via index-level sampling filters, not at
 * the application. Errors are subject to the same unsampled forwarding; the
 * Cloudflare Workers observability stream (wrangler.jsonc `observability`)
 * retains unsampled console output as a second copy.
 */
export const REQUEST_LOG_SAMPLE_RATE = 1.0;

/** Replacement written for denylisted keys and email-shaped substrings. */
export const REDACTED = "[redacted]";

/**
 * Static denylist for context keys. Deliberately broad: anything that smells
 * like a credential, a session, or an identity (emails, recovery keys,
 * Turnstile/CSRF tokens, cookies, authorization headers) is suppressed —
 * key names that should NEVER carry values in logs are easier to deny by
 * substring than to allowlist one by one.
 */
const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|csrf|token|secret|password|passwd|credential|recovery|email|bearer|api_?key|session|body)/i;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** Recursion cap for context objects (deeper nesting is dropped wholesale). */
const MAX_SANITIZER_DEPTH = 4;

/**
 * Strip query string (and fragment) from a path or URL. Applied to every
 * logged path: query strings are where recovery keys, emails, tokens and
 * CSRF values end up, so they never reach a log line.
 */
export function stripQuery(value: string): string {
  const query = value.indexOf("?");
  const base = query === -1 ? value : value.slice(0, query);
  const fragment = base.indexOf("#");
  return fragment === -1 ? base : base.slice(0, fragment);
}

/**
 * Replace record ids in a path with route placeholders. A claim id is a
 * random 24-hex string that ties a log line to one owner's repair, so the
 * literal path is a per-person identifier in the logs; the TEMPLATE keeps
 * every operational signal (which route, how often, how slow, which status)
 * and drops the identifier. Ids are only ever path segments on these two
 * route families, so the patterns are deliberately narrow.
 */
export function routeTemplate(path: string): string {
  return path
    .replace(/^(\/api\/(?:admin\/)?claims\/)[^/]+(?=\/|$)/, "$1:id")
    .replace(/^(\/api\/claims\/:id\/parts\/)[^/]+(?=\/|$)/, "$1:index");
}

/** Mask email-shaped substrings (PII) anywhere in a free-text value. */
export function maskEmails(value: string): string {
  return value.replace(EMAIL_PATTERN, REDACTED);
}

// Same denylist as the browser boundary (src/client/telemetry.ts): recovery
// keys (dashed 8-8-8-8 or any 32+ key-character run), Thai phone numbers.
const KEY_PATTERN = /(^|[^A-Za-z0-9])(?:[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}|[A-Za-z0-9]{32,})(?![A-Za-z0-9])/g;
const PHONE_PATTERN = /(^|[^0-9])(?:\+66|0)[ -]?[2-9][0-9](?:[ -]?[0-9]{3}[ -]?[0-9]{4}|[0-9]{6})(?![0-9])/g;

/** Emails, recovery keys and phone numbers → REDACTED. */
export function maskSensitive(value: string): string {
  return maskEmails(value).replace(KEY_PATTERN, "$1" + REDACTED).replace(PHONE_PATTERN, "$1" + REDACTED);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return maskEmails(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (depth >= MAX_SANITIZER_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : sanitizeValue(raw, depth + 1);
    }
    return out;
  }
  // Symbols/functions/bigints/undefined are never loggable.
  return REDACTED;
}

/**
 * Static-denylist scrub for caller-supplied context objects: denylisted keys
 * are replaced with REDACTED (the key name survives, the value never does),
 * strings are email-masked, and nesting is depth-capped.
 */
export function sanitizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  return sanitizeValue(record, 0) as Record<string, unknown>;
}

/** Structural subset of the Workers ExecutionContext we rely on. */
export interface WaitUntilHost {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * Background-promise registry. In production promises additionally go to
 * ctx.waitUntil (the runtime keeps the isolate alive for them); the registry
 * lets tests await flushes deterministically via drainTrackedPromises when
 * no runtime context exists (vitest calls app.fetch without a ctx).
 */
const background = new Set<Promise<void>>();

export function trackWaitUntil(ctx: WaitUntilHost | undefined, promise: Promise<unknown>): void {
  // The tracked twin never rejects: background bookkeeping must not create
  // unhandled-rejection noise even for a caller-supplied rejecting promise.
  const settled = promise.then(
    () => {},
    () => {},
  );
  background.add(settled);
  void settled.then(() => {
    background.delete(settled);
  });
  ctx?.waitUntil(promise);
}

/** Await every tracked background promise (test helper; bounded passes). */
export async function drainTrackedPromises(): Promise<void> {
  for (let pass = 0; pass < 100 && background.size > 0; pass += 1) {
    await Promise.all([...background]);
  }
}

export interface LogFields {
  message: string;
  method?: string;
  /** Stored query-stripped (see stripQuery). */
  path?: string;
  status?: number;
  durationMs?: number;
  requestId?: string;
  /** Extra attributes; denylist-scrubbed via sanitizeRecord. */
  context?: Record<string, unknown>;
  /**
   * An error behind a non-HttpError 500. Logged as its name plus an
   * email-masked, length-capped message — never the raw Error object, whose
   * message/stack can echo request-derived values.
   */
  error?: unknown;
}

export interface BufferedLoggerOptions {
  /** Datadog intake key. Empty/undefined disables the logger entirely. */
  apiKey: string | undefined;
  /** Where flush promises are registered (ctx.waitUntil + tracking). */
  waitUntil: (promise: Promise<unknown>) => void;
  intakeUrl?: string;
  batchSize?: number;
  flushDelayMs?: number;
  /** Fraction of request() calls that produce a line (default 10%). */
  sampleRate?: number;
  envTag?: string;
  /**
   * Service version (DD_VERSION config) — Datadog unified service tagging.
   * Empty/undefined omits the version attribute from lines entirely.
   */
  version?: string;
  /**
   * Datadog git unified tags (DD_GIT_COMMIT_SHA / DD_GIT_REPOSITORY_URL,
   * deploy-time injected). Empty/undefined omits the attributes entirely.
   */
  gitCommitSha?: string;
  gitRepositoryUrl?: string;
  service?: string;
  /** Injectable sampling source for deterministic tests (default Math.random). */
  random?: () => number;
  /** Injectable for deterministic tests (default globalThis.fetch). */
  fetchFn?: typeof fetch;
}

/** Loggable description of an unknown error: name + masked, capped message. */
export function describeError(err: unknown): Record<string, unknown> {
  const name = err instanceof Error ? err.name : typeof err;
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null
        ? (() => {
            try {
              return JSON.stringify(err);
            } catch {
              return "[unserializable]";
            }
          })()
        : String(err);
  return { name, message: maskSensitive(raw).slice(0, 300) };
}

export class BufferedLogger {
  private buffer: string[] = [];
  private readonly apiKey: string;
  private readonly enabled: boolean;
  private readonly intakeUrl: string;
  private readonly batchSize: number;
  private readonly flushDelayMs: number;
  private readonly sampleRate: number;
  private readonly envTag: string;
  private readonly version: string;
  private readonly gitCommitSha: string;
  private readonly gitRepositoryUrl: string;
  private readonly service: string;
  private readonly random: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly waitUntil: (promise: Promise<unknown>) => void;
  private intervalCancel: (() => void) | null = null;

  constructor(options: BufferedLoggerOptions) {
    this.apiKey = options.apiKey ?? "";
    this.enabled = this.apiKey !== "";
    this.intakeUrl = options.intakeUrl ?? DATADOG_INTAKE_URL;
    this.batchSize = options.batchSize ?? LOG_BATCH_SIZE;
    this.flushDelayMs = options.flushDelayMs ?? LOG_FLUSH_DELAY_MS;
    this.sampleRate = options.sampleRate ?? REQUEST_LOG_SAMPLE_RATE;
    this.envTag = options.envTag ?? "dev";
    this.version = options.version ?? "";
    this.gitCommitSha = options.gitCommitSha ?? "";
    this.gitRepositoryUrl = options.gitRepositoryUrl ?? "";
    this.service = options.service ?? "alai-muearai-api";
    this.random = options.random ?? Math.random;
    this.fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
    this.waitUntil = options.waitUntil;
  }

  /** Buffer one sanitized line; flush at the batch threshold. */
  log(fields: LogFields): void {
    if (!this.enabled) return;
    this.enqueue(this.buildLine(fields));
  }

  /**
   * The one summary line per request (unsampled at rate 1.0; method, query-stripped path,
   * status, duration, requestId). Sampled uniformly; below the rate nothing
   * is buffered at all.
   */
  request(
    method: string,
    path: string,
    status: number,
    durationMs: number,
    requestId: string,
  ): void {
    if (!this.enabled) return;
    if (this.random() >= this.sampleRate) return;
    const stripped = routeTemplate(stripQuery(path));
    this.log({
      message: `${method} ${stripped} ${status}`,
      method,
      path: stripped,
      status,
      durationMs,
      requestId,
    });
  }

  /**
   * End-of-request flush hook (called from the fetch handler's finish path):
   * pushes any remaining buffered lines out via waitUntil. The registered
   * interval flush covers logs emitted outside a request lifecycle; this is
   * the guarantee that a completed request's lines leave the isolate.
   */
  flushOnRequestCompletion(): void {
    if (!this.enabled || this.buffer.length === 0) return;
    void this.flush();
  }

  private enqueue(line: Record<string, unknown>): void {
    this.buffer.push(JSON.stringify(line));
    this.ensureIntervalFlush();
    if (this.buffer.length >= this.batchSize) {
      void this.flush();
    }
  }

  /**
   * The "alarm-like" mechanism: when a line lands in an empty buffer,
   * register a waitUntil-scheduled flush LOG_FLUSH_DELAY_MS out. Any real
   * flush (batch or request completion) cancels the pending timer, so no
   * dangling timers linger between requests. The guard callback clears the
   * handle ONLY if it still owns it (identity check): a cancelled interval's
   * late microtask must never clobber a newer interval's handle, which would
   * leak an uncancelable timer.
   */
  private ensureIntervalFlush(): void {
    if (this.intervalCancel !== null) return;
    let firedNaturally = false;
    let cancel = (): void => {};
    const fired = new Promise<void>((resolve) => {
      const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
        firedNaturally = true;
        resolve();
      }, this.flushDelayMs);
      cancel = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    const handle = (): void => cancel();
    this.intervalCancel = handle;
    const guard = fired.then(() => {
      if (this.intervalCancel === handle) this.intervalCancel = null;
      // Flush only on a NATURAL fire: cancel() resolving the promise is just
      // bookkeeping — the flush that cancelled this timer already emptied
      // the buffer, and lines buffered since belong to the next interval.
      if (firedNaturally && this.buffer.length > 0) void this.flush();
    });
    this.waitUntil(guard);
  }

  private clearIntervalFlush(): void {
    this.intervalCancel?.();
    this.intervalCancel = null;
  }

  private flush(): Promise<void> {
    this.clearIntervalFlush();
    const batch = this.buffer;
    this.buffer = [];
    if (!this.enabled || batch.length === 0) return Promise.resolve();
    const post = this.postBatch(batch.join("\n"));
    this.waitUntil(post);
    return post;
  }

  /**
   * FAIL-SOFT by construction: every failure mode is swallowed here. A dead
   * intake, a 4xx/5xx response, or a throwing fetch must never break the
   * request whose logs triggered the flush — the batch is simply dropped.
   */
  private async postBatch(payload: string): Promise<void> {
    try {
      const response = await this.fetchFn(this.intakeUrl, {
        method: "POST",
        // NDJSON payload; Datadog's intake requires application/json (415 on
        // application/plain — reproduced live 2026-11-21, batches were being
        // silently dropped by the fail-soft handler).
        headers: { "Content-Type": "application/json", "DD-API-KEY": this.apiKey },
        body: payload,
      });
      if (!response.ok) {
        // Batch intentionally dropped (intake refused it); drain the body so
        // the connection is released.
        try {
          await response.arrayBuffer();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* drop silently */
    }
  }

  private buildLine(fields: LogFields): Record<string, unknown> {
    // Datadog unified service tagging: env always; version / git tags joined
    // when configured (DD_VERSION, deploy-time DD_GIT_COMMIT_SHA +
    // DD_GIT_REPOSITORY_URL).
    let ddtags = `env:${this.envTag}`;
    if (this.version !== "") ddtags += `,version:${this.version}`;
    if (this.gitCommitSha !== "") ddtags += `,git.commit.sha:${this.gitCommitSha}`;
    if (this.gitRepositoryUrl !== "") ddtags += `,git.repository_url:${this.gitRepositoryUrl}`;
    const line: Record<string, unknown> = {
      message: maskEmails(fields.message),
      service: this.service,
      env: this.envTag,
      ddtags,
      ddsource: "worker",
      timestamp: new Date().toISOString(),
    };
    if (this.version !== "") line.version = this.version;
    if (this.gitCommitSha !== "") line.git_commit_sha = this.gitCommitSha;
    if (this.gitRepositoryUrl !== "") line.git_repository_url = this.gitRepositoryUrl;
    if (fields.method !== undefined) line.method = fields.method;
    if (fields.path !== undefined) line.path = routeTemplate(stripQuery(fields.path));
    if (fields.status !== undefined) line.status = fields.status;
    if (fields.durationMs !== undefined) line.duration_ms = fields.durationMs;
    if (fields.requestId !== undefined) line.request_id = fields.requestId;
    if (fields.error !== undefined) line.error = describeError(fields.error);
    if (fields.context !== undefined) {
      for (const [key, value] of Object.entries(sanitizeRecord(fields.context))) {
        line[key] = value;
      }
    }
    return line;
  }
}
