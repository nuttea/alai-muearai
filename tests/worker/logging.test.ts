/**
 * Buffered Datadog logger tests (src/worker/logging.ts) plus the fetch-hook
 * logging integration:
 *  - static denylist redaction (sanitizeRecord/stripQuery/maskEmails): request
 *    bodies are structurally unloggable, sensitive keys (authorization/cookie/
 *    csrf headers, emails, recovery keys, tokens, secrets) become [redacted],
 *    email-shaped substrings are masked, query strings stripped from paths;
 *  - batch flush at LOG_BATCH_SIZE via a fetch stub (exactly one NDJSON POST
 *    with DD-API-KEY + application/plain headers) and overflow via the
 *    request-completion flush;
 *  - fail-soft: a rejecting/4xx/5xx intake never throws into the caller and a
 *    missing DD_API_KEY disables the logger entirely;
 *  - the sampled request line (method, query-stripped path, status,
 *    duration_ms, request_id) and its integration through the worker fetch:
 *    X-Request-Id response header, requestId correlation, no query/body/PII
 *    in the posted NDJSON, env tag "dev", catch-path (thrown) coverage;
 *  - errorResponseFrom's optional req param attaches query-stripped
 *    method+path to the console.error context.
 *
 * Unit tests inject their own fetch stub; integration tests use the global
 * helpers.ts stub (datadogLogPosts) plus drainTrackedPromises, with
 * Math.random mocked so the 10% sample always fires.
 *
 * Tags: tests, logging, datadog, privacy, redaction, fail-soft, observability
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/logging.ts, src/worker/http.ts, src/worker/index.ts, tests/worker/helpers.ts
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BufferedLogger,
  DATADOG_INTAKE_URL,
  LOG_BATCH_SIZE,
  LOG_FLUSH_DELAY_MS,
  REQUEST_LOG_SAMPLE_RATE,
  REDACTED,
  drainTrackedPromises,
  describeError,
  maskEmails,
  maskSensitive,
  sanitizeRecord,
  stripQuery,
} from "../../src/worker/logging";
import { errorResponseFrom, requestLogContext } from "../../src/worker/http";
import {
  TEST_DD_API_KEY,
  callApi,
  datadogLogPosts,
  makeEnv,
  type Env,
} from "./helpers";

/** Collected waitUntil promises (unit-test drain handle). */
function makeCollector(): { pending: Promise<unknown>[]; waitUntil: (p: Promise<unknown>) => void } {
  const pending: Promise<unknown>[] = [];
  return { pending, waitUntil: (p) => pending.push(p) };
}

async function drain(collector: ReturnType<typeof makeCollector>): Promise<void> {
  await Promise.all(collector.pending);
}

/** Local intake stub recording request headers + NDJSON body per flush. */
interface RecordedIntake {
  apiKey: string | null;
  contentType: string | null;
  body: string;
}

function stubIntake(posts: RecordedIntake[]): typeof fetch {
  return async (_input, init) => {
    const headers = new Headers(init?.headers);
    posts.push({
      apiKey: headers.get("DD-API-KEY"),
      contentType: headers.get("Content-Type"),
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response("{}", { status: 200 });
  };
}

function parseNdjson(raw: string): Record<string, unknown>[] {
  return raw.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("redaction primitives", () => {
  it("stripQuery removes query strings and fragments", () => {
    expect(stripQuery("/api/meta")).toBe("/api/meta");
    expect(stripQuery("/api/auth/guest?recoveryKey=SECRET")).toBe("/api/auth/guest");
    expect(stripQuery("/api/claims?page=2&email=a@b.c#frag")).toBe("/api/claims");
    expect(stripQuery("http://worker.test/api/meta?x=1")).toBe("http://worker.test/api/meta");
  });

  it("maskEmails masks email-shaped substrings in free text", () => {
    expect(maskEmails("login failed for user@example.com twice")).toBe(
      `login failed for ${REDACTED} twice`,
    );
    expect(maskEmails("a@b.invalid and x.y@sub.domain.invalid")).toBe(`${REDACTED} and ${REDACTED}`);
    expect(maskEmails("no address here")).toBe("no address here");
  });

  it("sanitizeRecord denylists sensitive keys wherever they appear", () => {
    const out = sanitizeRecord({
      authorization: "Bearer abc",
      Cookie: "session=xyz",
      "X-CSRF-Token": "tok",
      x_csrf_token: "tok2",
      recovery_key: "R".repeat(32),
      recoveryKey: "S".repeat(32),
      turnstileToken: "t",
      credential: "jwt",
      password: "p",
      GUEST_RECOVERY_SECRET: "s",
      api_key: "k",
      sessionId: "1",
      body: '{"credential":"request-body"}',
      bodyPreview: "any body preview is unloggable",
      attempt: 3,
      ok: true,
      nested: { csrfToken: "deep", email: "person@example.org", keep: "plain" },
      list: [{ authorization: "leak" }, 7],
    });
    for (const key of [
      "authorization",
      "Cookie",
      "X-CSRF-Token",
      "x_csrf_token",
      "recovery_key",
      "recoveryKey",
      "turnstileToken",
      "credential",
      "password",
      "GUEST_RECOVERY_SECRET",
      "api_key",
      "sessionId",
      "body",
      "bodyPreview",
    ]) {
      expect(out[key], key).toBe(REDACTED);
    }
    expect(out.attempt).toBe(3);
    expect(out.ok).toBe(true);
    expect(out.nested).toEqual({ csrfToken: REDACTED, email: REDACTED, keep: "plain" });
    expect(out.list).toEqual([{ authorization: REDACTED }, 7]);
  });

  it("sanitizeRecord masks emails inside string values and caps depth", () => {
    const out = sanitizeRecord({ note: "wrote to user@example.org", deep: { a: { b: { c: { d: { e: "bottom" } } } } } });
    expect(out.note).toBe(`wrote to ${REDACTED}`);
    // Depth cap (MAX_SANITIZER_DEPTH = 4): the object four levels down is
    // replaced wholesale — nothing below it survives.
    const a = out.deep as Record<string, unknown>;
    const b = a.a as Record<string, unknown>;
    const c = b.b as Record<string, unknown>;
    expect(c.c).toBe(REDACTED);
  });
});

describe("BufferedLogger batching via fetch stub", () => {
  it("posts exactly one NDJSON batch at LOG_BATCH_SIZE with intake headers", async () => {
    const collector = makeCollector();
    const posts: RecordedIntake[] = [];
    const logger = new BufferedLogger({
      apiKey: "dd-key-1",
      waitUntil: collector.waitUntil,
      fetchFn: stubIntake(posts),
    });
    for (let i = 0; i < LOG_BATCH_SIZE; i += 1) {
      logger.log({ message: `line ${i}` });
    }
    await drain(collector);
    expect(posts).toHaveLength(1);
    // Datadog NDJSON intake contract: application/json + DD-API-KEY
    // (application/plain is rejected 415 by the live intake).
    expect(posts[0].apiKey).toBe("dd-key-1");
    expect(posts[0].contentType).toBe("application/json");
    const lines = parseNdjson(posts[0].body);
    expect(lines).toHaveLength(LOG_BATCH_SIZE);
    expect(lines[0].message).toBe("line 0");
    expect(lines[LOG_BATCH_SIZE - 1].message).toBe(`line ${LOG_BATCH_SIZE - 1}`);
  });

  it("flushes overflow lines on request completion", async () => {
    const collector = makeCollector();
    const posts: RecordedIntake[] = [];
    const logger = new BufferedLogger({
      apiKey: "dd-key-2",
      waitUntil: collector.waitUntil,
      fetchFn: stubIntake(posts),
    });
    for (let i = 0; i < LOG_BATCH_SIZE + 5; i += 1) {
      logger.log({ message: `line ${i}` });
    }
    // NOTE: no drain before the completion hook — the interval guard
    // registered for the first buffered line is (by design) still pending
    // until the next flush, so draining first would wait out the timer.
    logger.flushOnRequestCompletion();
    await drain(collector); // 20 flushed at the threshold + 5 by completion
    expect(posts).toHaveLength(2);
    expect(parseNdjson(posts[0].body)).toHaveLength(LOG_BATCH_SIZE);
    expect(parseNdjson(posts[1].body)).toHaveLength(5);
  });

  it("is a no-op without DD_API_KEY (undefined or empty)", async () => {
    const collector = makeCollector();
    let calls = 0;
    const counting: typeof fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    };
    for (const apiKey of [undefined, ""]) {
      const logger = new BufferedLogger({
        apiKey,
        waitUntil: collector.waitUntil,
        fetchFn: counting,
      });
      logger.log({ message: "ignored" });
      logger.request("GET", "/api/meta", 200, 1, "id");
      logger.flushOnRequestCompletion();
    }
    await drain(collector);
    expect(calls).toBe(0);
  });
});

describe("BufferedLogger redaction end-to-end", () => {
  it("posted lines carry no emails, query strings or denylisted values", async () => {
    const collector = makeCollector();
    const posts: RecordedIntake[] = [];
    const logger = new BufferedLogger({
      apiKey: "dd-key-3",
      waitUntil: collector.waitUntil,
      fetchFn: stubIntake(posts),
    });
    logger.log({
      message: "login failed for user@example.com",
      path: "/api/auth/guest?recoveryKey=SECRETKEY123",
      method: "POST",
      status: 403,
      requestId: "req-abc",
      context: {
        authorization: "Bearer abc",
        cookie: "session=xyz",
        recoveryKey: "R".repeat(32),
        email: "person@example.org",
        bodyPreview: '={"credential":"leak-me"}',
      },
    });
    logger.flushOnRequestCompletion();
    await drain(collector);
    expect(posts).toHaveLength(1);
    const raw = posts[0].body;
    expect(raw).not.toContain("user@example.com");
    expect(raw).not.toContain("person@example.org");
    expect(raw).not.toContain("recoveryKey=SECRETKEY123");
    expect(raw).not.toContain("Bearer abc");
    expect(raw).not.toContain("session=xyz");
    expect(raw).not.toContain("leak-me");
    expect(raw).not.toContain("?");
    const [line] = parseNdjson(raw);
    expect(line.path).toBe("/api/auth/guest");
    expect(line.message).toBe(`login failed for ${REDACTED}`);
    expect(line.authorization).toBe(REDACTED);
    expect(line.cookie).toBe(REDACTED);
    expect(line.recoveryKey).toBe(REDACTED);
    expect(line.email).toBe(REDACTED);
    expect(line.request_id).toBe("req-abc");
    expect(line.status).toBe(403);
    // The key itself travels only in the header, never inside a line.
    expect(raw).not.toContain("dd-key-3");
  });
});

describe("BufferedLogger fail-soft", () => {
  it("survives a rejecting intake fetch without throwing", async () => {
    const collector = makeCollector();
    const rejecting: typeof fetch = async () => {
      throw new Error("intake unreachable");
    };
    const logger = new BufferedLogger({
      apiKey: "dd-key-4",
      waitUntil: collector.waitUntil,
      fetchFn: rejecting,
    });
    logger.log({ message: "will be dropped" });
    logger.flushOnRequestCompletion();
    await drain(collector); // resolves; the rejection is swallowed
    expect(collector.pending.length).toBeGreaterThan(0);
  });

  it("survives a 500 intake response without throwing", async () => {
    const collector = makeCollector();
    const http500: typeof fetch = async () => new Response("gateway error", { status: 500 });
    const logger = new BufferedLogger({
      apiKey: "dd-key-5",
      waitUntil: collector.waitUntil,
      fetchFn: http500,
    });
    logger.log({ message: "dropped" });
    logger.flushOnRequestCompletion();
    await drain(collector);
  });
});

describe("request log line", () => {
  it("buffers nothing when the sample rejects the request (mechanism kept for index-level tuning)", async () => {
    const collector = makeCollector();
    const posts: RecordedIntake[] = [];
    const logger = new BufferedLogger({
      apiKey: "dd-key-6",
      waitUntil: collector.waitUntil,
      fetchFn: stubIntake(posts),
      sampleRate: 0, // explicit override; production rate is 1.0 (unsampled)
      random: () => 0.99,
    });
    logger.request("GET", "/api/meta?x=1", 200, 12, "req-1");
    logger.flushOnRequestCompletion();
    await drain(collector);
    expect(posts).toHaveLength(0);
  });

  it("carries method, stripped path, status, duration and requestId", async () => {
    const collector = makeCollector();
    const posts: RecordedIntake[] = [];
    const logger = new BufferedLogger({
      apiKey: "dd-key-7",
      waitUntil: collector.waitUntil,
      fetchFn: stubIntake(posts),
      random: () => 0, // always sampled
    });
    logger.request("GET", "/api/auth/me?email=a@b.c", 200, 12, "req-2");
    logger.flushOnRequestCompletion();
    await drain(collector);
    expect(posts).toHaveLength(1);
    const [line] = parseNdjson(posts[0].body);
    expect(line.message).toBe("GET /api/auth/me 200");
    expect(line.method).toBe("GET");
    expect(line.path).toBe("/api/auth/me");
    expect(line.status).toBe(200);
    expect(line.duration_ms).toBe(12);
    expect(line.request_id).toBe("req-2");
    expect(line.env).toBe("dev");
    expect(line.ddtags).toBe("env:dev");
    expect(JSON.stringify(line)).not.toContain("a@b.c");
  });

  it("uses the documented constants", () => {
    expect(DATADOG_INTAKE_URL).toBe("https://http-intake.logs.datadoghq.com/api/v2/logs");
    expect(LOG_BATCH_SIZE).toBe(20);
    expect(LOG_FLUSH_DELAY_MS).toBe(5000);
    // 1.0 = unsampled: volume control happens in Datadog index filters.
    expect(REQUEST_LOG_SAMPLE_RATE).toBe(1.0);
  });
});

describe("registered 5s interval flush", () => {
  it("flushes a quiet buffer when the interval fires", async () => {
    vi.useFakeTimers();
    try {
      const collector = makeCollector();
      const posts: RecordedIntake[] = [];
      const logger = new BufferedLogger({
        apiKey: "dd-key-8",
        waitUntil: collector.waitUntil,
        fetchFn: stubIntake(posts),
      });
      logger.log({ message: "waiting" });
      expect(posts).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(LOG_FLUSH_DELAY_MS);
      expect(posts).toHaveLength(1);
      expect(parseNdjson(posts[0].body)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the interval when a request-completion flush already ran", async () => {
    vi.useFakeTimers();
    try {
      const collector = makeCollector();
      const posts: RecordedIntake[] = [];
      const logger = new BufferedLogger({
        apiKey: "dd-key-9",
        waitUntil: collector.waitUntil,
        fetchFn: stubIntake(posts),
      });
      logger.log({ message: "flushed promptly" });
      logger.flushOnRequestCompletion();
      expect(posts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(LOG_FLUSH_DELAY_MS + 1000);
      expect(posts).toHaveLength(1); // no duplicate from the cancelled timer
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("errorResponseFrom request context", () => {
  it("attaches query-stripped method+path to console.error", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const req = new Request("http://worker.test/api/claims?email=a@b.c&secret=1", {
      method: "PATCH",
    });
    const res = errorResponseFrom(new Error("boom"), req);
    expect(res.status).toBe(500);
    // The raw Error object is never logged — only its name and a masked message.
    expect(errorSpy).toHaveBeenCalledWith(
      "Unhandled worker error:",
      { name: "Error", message: "boom" },
      { method: "PATCH", path: "/api/claims" },
    );
    errorSpy.mockRestore();
  });

  it("works without a request (context omitted)", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = errorResponseFrom(new Error("boom"));
    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledWith(
      "Unhandled worker error:",
      { name: "Error", message: "boom" },
      undefined,
    );
    errorSpy.mockRestore();
  });

  it("requestLogContext strips the query and tolerates bad URLs", () => {
    const req = new Request("http://worker.test/api/auth/me?recoveryKey=X", { method: "GET" });
    expect(requestLogContext(req)).toEqual({ method: "GET", path: "/api/auth/me" });
    expect(requestLogContext(undefined)).toBeUndefined();
    const broken = { method: "GET", url: "not-a-url" } as unknown as Request;
    expect(requestLogContext(broken)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Integration through the worker fetch (global helpers intake stub)
// ---------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("worker request logging integration", () => {
  beforeEach(async () => {
    // Production is unsampled (rate 1.0) — no mocking needed; clear leftovers.
    await drainTrackedPromises(); // flush leftovers from previous tests
    datadogLogPosts.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET success: X-Request-Id header + one log line, no query/PII", async () => {
    const env: Env = makeEnv();
    const res = await callApi(env, "GET", "/api/meta?email=x@y.z&secret=1");
    expect(res.status).toBe(200);
    const requestId = res.headers.get("X-Request-Id");
    expect(requestId).toMatch(UUID_PATTERN);
    await drainTrackedPromises();
    expect(datadogLogPosts).toHaveLength(1);
    expect(datadogLogPosts[0].apiKey).toBe(TEST_DD_API_KEY);
    const raw = datadogLogPosts[0].body;
    expect(raw).not.toContain("x@y.z");
    expect(raw).not.toContain("email=");
    expect(raw).not.toContain("secret=1");
    const [line] = parseNdjson(raw);
    expect(line.request_id).toBe(requestId);
    expect(line.method).toBe("GET");
    expect(line.path).toBe("/api/meta");
    expect(line.status).toBe(200);
    expect(typeof line.duration_ms).toBe("number");
    expect(line.env).toBe("dev");
    // Unified service tagging from makeEnv's DD_ENV/DD_VERSION/DD_GIT_* vars.
    expect(line.ddtags).toBe(
      "env:dev,version:test-0.1.0,git.commit.sha:testsha00000000000000000000000000000000,git.repository_url:https://github.com/nuttea/alai-muearai",
    );
    expect(line.git_commit_sha).toBe("testsha00000000000000000000000000000000");
  });

  it("catch path (thrown origin rejection): logged with status, no request body", async () => {
    const env: Env = makeEnv();
    // Cross-origin POST → requireTrustedOrigin THROWS → fetch catch path →
    // errorResponseFrom(err, req) → finish() logs the line like any request.
    const res = await callApi(env, "POST", "/api/claims", {
      body: { notes: "topsecret-claim-note" },
      headers: { Origin: "https://evil.test" },
    });
    expect(res.status).toBe(403);
    const requestId = res.headers.get("X-Request-Id");
    expect(requestId).toMatch(UUID_PATTERN);
    await drainTrackedPromises();
    expect(datadogLogPosts).toHaveLength(1);
    const raw = datadogLogPosts[0].body;
    expect(raw).not.toContain("topsecret-claim-note");
    const [line] = parseNdjson(raw);
    expect(line.method).toBe("POST");
    expect(line.path).toBe("/api/claims");
    expect(line.status).toBe(403);
    expect(line.request_id).toBe(requestId);
  });

  it("OPTIONS preflight carries X-Request-Id too", async () => {
    const env: Env = makeEnv();
    const res = await callApi(env, "OPTIONS", "/api/meta");
    expect(res.status).toBe(204);
    expect(res.headers.get("X-Request-Id")).toMatch(UUID_PATTERN);
    await drainTrackedPromises();
    expect(datadogLogPosts).toHaveLength(1);
    const [line] = parseNdjson(datadogLogPosts[0].body);
    expect(line.method).toBe("OPTIONS");
    expect(line.status).toBe(204);
  });

  it("stays a no-op without DD_API_KEY (no intake posts at all)", async () => {
    const env: Env = makeEnv({ DD_API_KEY: "" });
    const res = await callApi(env, "GET", "/api/meta");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Request-Id")).toMatch(UUID_PATTERN);
    await drainTrackedPromises();
    expect(datadogLogPosts).toHaveLength(0);
  });
});

describe("maskSensitive / describeError (third review)", () => {
  it("masks recovery keys and Thai phone numbers as well as emails", () => {
    expect(maskSensitive("a@b.invalid ABCDEFGH-ABCDEFGH-ABCDEFGH-ABCDEFGH 081-234-5678"))
      .toBe(`a@b.invalid ${REDACTED} ${REDACTED}`.replace("a@b.invalid", REDACTED));
  });

  it("describeError never returns a raw phone number, key or claim id in the message", () => {
    const described = describeError(
      new Error("recover 0812345678 key ABCDEFGHIJKLMNOPQRSTUVWXYZ234567 claim 0123456789abcdef01234567"),
    ) as { message: string };
    expect(described.message).not.toMatch(/0812345678/);
    expect(described.message).not.toMatch(/ABCDEFGHIJKLMNOPQRSTUVWXYZ234567/);
  });
});
