/**
 * Ambient types for node:sqlite + node:fs (used by the test-only D1 stub).
 * The project has no @types/node; we declare the minimal surface we use.
 */

declare module "node:sqlite" {
  export interface StatementSyncRunResult {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }
  export interface StatementSync {
    run(...params: unknown[]): StatementSyncRunResult;
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  }
  export class DatabaseSync {
    constructor(path?: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}

declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
  export function readdirSync(path: URL): string[];
}
