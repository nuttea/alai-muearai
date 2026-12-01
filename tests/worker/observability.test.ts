/**
 * The privacy defaults of the committed `wrangler.jsonc`, pinned so nobody
 * turns tracing on for the production-shaped Worker by accident:
 *
 *  - the top-level block (the production Worker) exports NO native traces
 *    (`observability.traces.enabled === false`, no `traces.destinations`) and
 *    keeps invocation logs OFF — both record things a destination cannot
 *    redact (full request URL with claim ids, client IP, GPS, headers);
 *  - it carries no `STATS_ENABLED` var (public figures stay off there);
 *  - `env.dev` is the ONLY place with a traces destination: tracing is a
 *    development aid, serving the owner's own test data.
 *
 * The file is JSONC. It is parsed (comments and trailing commas stripped
 * outside string literals, then `JSON.parse`) rather than regex-matched, so
 * a block that moves or gains a destination anywhere fails the test.
 *
 * Tags: tests, wrangler, observability, traces, privacy, production
 * Model: glm-5.4 (ZCode)
 * Related: wrangler.jsonc, README.md ("Datadog APM (traces)"),
 *   docs/runbook.md ("What the production Worker records"),
 *   tests/worker/turnstile.test.ts (the entry-point guard on the same file)
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Strip `//` and `/* *\/` comments and trailing commas outside strings. */
function jsonc(source: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  // Trailing commas: a comma followed only by whitespace and a closing brace.
  return out.replace(/,(?=\s*[}\]])/g, "");
}

const config: Record<string, Json> = JSON.parse(
  jsonc(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8")),
);

function isRecord(value: Json | undefined): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Dotted paths of every object that has a `traces.destinations` array. */
function traceDestinations(node: Json, path = ""): string[] {
  if (!isRecord(node)) return [];
  const own = isRecord(node.traces) && Array.isArray(node.traces.destinations) ? [`${path}traces`] : [];
  return Object.entries(node)
    .filter(([key]) => key !== "traces")
    .flatMap(([key, child]) => traceDestinations(child, `${path}${key}.`))
    .concat(own);
}

/** Dotted paths of every `vars` object that defines STATS_ENABLED. */
function statsEnabledPaths(node: Json, path = ""): string[] {
  if (!isRecord(node)) return [];
  const own = isRecord(node.vars) && "STATS_ENABLED" in node.vars ? [`${path}vars`] : [];
  return Object.entries(node)
    .filter(([key]) => key !== "vars")
    .flatMap(([key, child]) => statsEnabledPaths(child, `${path}${key}.`))
    .concat(own);
}

describe("production-shaped Worker keeps native traces and invocation logs off", () => {
  it("the top level exports no traces and keeps invocation logs off", () => {
    const observability = config.observability;
    expect(isRecord(observability)).toBe(true);
    if (!isRecord(observability)) return;
    expect(isRecord(observability.logs) && observability.logs.invocation_logs).toBe(false);
    const traces = observability.traces;
    expect(isRecord(traces)).toBe(true);
    if (!isRecord(traces)) return;
    expect(traces.enabled).toBe(false);
    expect("destinations" in traces).toBe(false);
  });

  it("the top level has no STATS_ENABLED (env.dev is the only place it is set)", () => {
    expect(isRecord(config.vars) && "STATS_ENABLED" in config.vars).toBe(false);
    expect(statsEnabledPaths(config, "top.")).toEqual(["top.env.dev.vars"]);
  });

  it("env.dev is the only place with a traces destination", () => {
    expect(traceDestinations(config)).toEqual(["env.dev.observability.traces"]);
    const env = config.env;
    const dev = isRecord(env) ? env.dev : undefined;
    if (!isRecord(dev) || !isRecord(dev.observability) || !isRecord(dev.observability.traces)) {
      throw new Error("env.dev.observability.traces is missing");
    }
    expect(dev.observability.traces.enabled).toBe(true);
  });

  it("dev is the only named environment (nothing else could inherit a destination)", () => {
    expect(Object.keys(config.env ?? {})).toEqual(["dev"]);
  });
});
