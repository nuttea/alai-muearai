/**
 * Log-privacy tests: what the worker writes about a request must describe
 * the ROUTE and the error KIND, never the person. A claim id in a path ties
 * a log line to one owner's repair, and a raw Error object can echo
 * request-derived values, so both are reduced before any log sink sees them.
 *
 * Tags: tests, logging, privacy, route-template, error-redaction
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/logging.ts (routeTemplate, describeError, BufferedLogger),
 *          src/worker/http.ts (errorResponseFrom, requestLogContext)
 */

import { describe, expect, it, vi } from "vitest";
import {
  BufferedLogger,
  describeError,
  drainTrackedPromises,
  routeTemplate,
  sanitizeRecord,
  trackWaitUntil,
} from "../../src/worker/logging";
import { errorResponseFrom, requestLogContext } from "../../src/worker/http";

const CLAIM = "0123456789abcdef01234567";

describe("routeTemplate", () => {
  it("replaces a claim id with a placeholder and keeps the route", () => {
    expect(routeTemplate(`/api/claims/${CLAIM}`)).toBe("/api/claims/:id");
    expect(routeTemplate(`/api/claims/${CLAIM}/parts/2`)).toBe("/api/claims/:id/parts/:index");
    expect(routeTemplate(`/api/admin/claims/${CLAIM}/hide`)).toBe("/api/admin/claims/:id/hide");
    expect(routeTemplate(`/api/admin/claims/${CLAIM}/restore`)).toBe(
      "/api/admin/claims/:id/restore",
    );
  });

  it("leaves every other route exactly as written", () => {
    for (const path of [
      "/api/claims",
      "/api/admin/claims",
      "/api/auth/me",
      "/api/auth/guest/recover",
      "/api/stats",
    ]) {
      expect(routeTemplate(path)).toBe(path);
    }
  });
});

describe("request log lines carry the route, not the record id", () => {
  it("the summary request line is templated in both the path and the message", async () => {
    const bodies: string[] = [];
    const pending: Promise<unknown>[] = [];
    const logger = new BufferedLogger({
      apiKey: "test-key",
      intakeUrl: "https://logs.test/intake",
      waitUntil: (promise) => pending.push(promise),
      fetchFn: async (_url, init) => {
        bodies.push(String(init?.body ?? ""));
        return new Response(null, { status: 202 });
      },
    });
    logger.request("GET", `/api/claims/${CLAIM}?token=secret`, 200, 7, "req-1");
    logger.request("PATCH", `/api/claims/${CLAIM}/parts/1`, 200, 9, "req-2");
    logger.flushOnRequestCompletion();
    await Promise.all(pending);
    const lines = bodies.join("\n").split("\n").map((line) => JSON.parse(line));
    expect(lines.map((l) => l.path)).toEqual([
      "/api/claims/:id",
      "/api/claims/:id/parts/:index",
    ]);
    expect(lines[0].message).toBe("GET /api/claims/:id 200");
    expect(bodies.join("\n")).not.toContain(CLAIM);
    expect(bodies.join("\n")).not.toContain("secret"); // query string never logged
  });

  it("requestLogContext gives the operator console the same template", () => {
    const req = new Request(`http://worker.test/api/claims/${CLAIM}?email=a@b.c`, {
      method: "GET",
    });
    expect(requestLogContext(req)).toEqual({ method: "GET", path: "/api/claims/:id" });
  });
});

describe("unhandled errors are described, never dumped", () => {
  it("describeError keeps the name and masks emails in a capped message", () => {
    const err = new Error("failed for someone@example.com: " + "x".repeat(500));
    const described = describeError(err);
    expect(described.name).toBe("Error");
    expect(described.message).not.toContain("someone@example.com");
    expect(described.message).toContain("[redacted]");
    expect((described.message as string).length).toBeLessThanOrEqual(300);
    expect(described).not.toHaveProperty("stack");
    expect(describeError("plain string")).toEqual({ name: "string", message: "plain string" });
    expect(describeError({ code: "E_D1", detail: "x" })).toEqual({
      name: "object",
      message: '{"code":"E_D1","detail":"x"}',
    });
  });

  it("errorResponseFrom reports a sanitized description with a templated path", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const reported: Array<Record<string, unknown>> = [];
    const err = new Error("D1 failed for owner@example.com");
    const res = errorResponseFrom(
      err,
      new Request(`http://worker.test/api/claims/${CLAIM}`, { method: "PATCH" }),
      (fields) => reported.push({ ...fields }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: "internal_error", message: "Something went wrong." } });
    expect(reported).toHaveLength(1);
    expect(reported[0]?.message).toBe("Unhandled worker error");
    expect(reported[0]?.error).toBe(err); // the caller decides how to describe it
    expect(reported[0]?.context).toEqual({ method: "PATCH", path: "/api/claims/:id" });
    // Nothing the console saw contains the email or the record id.
    const printed = JSON.stringify(errorSpy.mock.calls);
    expect(printed).not.toContain("owner@example.com");
    expect(printed).not.toContain(CLAIM);
    errorSpy.mockRestore();
  });

  it("an error reaches the Datadog intake only as name + masked message", async () => {
    const bodies: string[] = [];
    const logger = new BufferedLogger({
      apiKey: "test-key",
      intakeUrl: "https://logs.test/intake",
      waitUntil: (promise) => trackWaitUntil(undefined, promise),
      fetchFn: async (_url, init) => {
        bodies.push(String(init?.body ?? ""));
        return new Response(null, { status: 202 });
      },
    });
    const err = new Error("boom for owner@example.com");
    errorResponseFrom(err, new Request("http://worker.test/api/claims/abc", { method: "POST" }), (f) =>
      logger.log({ message: f.message, error: f.error, context: f.context }),
    );
    logger.flushOnRequestCompletion();
    await drainTrackedPromises();
    const line = JSON.parse(bodies[0] ?? "{}");
    // The whole address (local part included) is one redaction.
    expect(line.error).toEqual({ name: "Error", message: "boom for [redacted]" });
    // The route is there for the operator; the record id ("abc") is not.
    expect(line.path).toBe("/api/claims/:id");
    expect(line.method).toBe("POST");
    expect(bodies[0]).not.toContain("/api/claims/abc");
    expect(bodies[0]).not.toContain("owner@example.com");
  });

  it("sanitizeRecord still redacts credential-shaped context keys", () => {
    expect(sanitizeRecord({ recoveryKey: "X", nested: { authorization: "Bearer y", ok: 1 } })).toEqual({
      recoveryKey: "[redacted]",
      nested: { authorization: "[redacted]", ok: 1 },
    });
  });
});
