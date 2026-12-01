/**
 * Pure helper folding per-file fetch progress from several PARALLEL downloads
 * into one truthful, monotonic {loaded, total} byte pair — the 'models' stage
 * of OcrProgress (contract.ts).
 *
 * Contract (consumed by worker.ts loadModels; enforced by
 * tests/client/ocr/progress.test.ts):
 * - total starts as the sum of known size hints and only ever grows: a
 *   response Content-Length may refine a hint upward, never downward — the
 *   reported total never shrinks or jumps between per-file totals mid-load.
 * - loaded is the sum of per-file received bytes. Each file's count is
 *   monotonic non-decreasing and clamped to that file's (current) total, so
 *   the snapshot can never report more bytes than its total nor go backwards.
 * - Non-finite / negative inputs are treated as 0; updates for unknown file
 *   names are ignored (defensive against URL drift).
 *
 * Tags: ocr, progress, pure-helper
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr/worker.ts, src/client/ocr/contract.ts,
 *          tests/client/ocr/progress.test.ts
 */

/** Initial size hint for one of the model/wasm files fetched in parallel. */
export interface OcrModelFileHint {
  /** Stable file key (e.g. the basename of the fetched URL). */
  name: string;
  /** Known/approximate byte size seeding the initial total. */
  bytes: number;
}

/** Summed byte progress across all tracked files. */
export interface ByteProgress {
  loaded: number;
  total: number;
}

export class ParallelByteProgress {
  private readonly totals = new Map<string, number>();
  private readonly loadeds = new Map<string, number>();
  private cached: ByteProgress = { loaded: 0, total: 0 };

  constructor(files: readonly OcrModelFileHint[]) {
    let total = 0;
    for (const f of files) {
      const bytes = Number.isFinite(f.bytes) ? Math.max(0, Math.floor(f.bytes)) : 0;
      this.totals.set(f.name, bytes);
      this.loadeds.set(f.name, 0);
      total += bytes;
    }
    this.cached = { loaded: 0, total };
  }

  /** Current summed snapshot (fresh object, safe to hand to consumers). */
  get value(): ByteProgress {
    return this.cached;
  }

  /**
   * Record bytes received for ONE file and return the fresh summed snapshot.
   * `fileTotal` is the response's Content-Length when known (0 = unknown); it
   * may raise that file's total above its hint but never lower it.
   */
  update(name: string, fileLoaded: number, fileTotal = 0): ByteProgress {
    const hinted = this.totals.get(name);
    if (hinted === undefined) return this.cached; // unknown file: ignore
    if (Number.isFinite(fileTotal) && Math.floor(fileTotal) > hinted) {
      this.totals.set(name, Math.floor(fileTotal));
    }
    const cap = this.totals.get(name)!;
    const clamped = Number.isFinite(fileLoaded)
      ? Math.min(Math.max(0, Math.floor(fileLoaded)), cap)
      : 0;
    if (clamped > this.loadeds.get(name)!) this.loadeds.set(name, clamped);
    this.recompute();
    return this.cached;
  }

  /** Sum all per-file (loaded, total) pairs; clamping keeps loaded <= total. */
  private recompute(): void {
    let loaded = 0;
    let total = 0;
    for (const [name, t] of this.totals) {
      total += t;
      loaded += Math.min(this.loadeds.get(name)!, t);
    }
    this.cached = { loaded, total };
  }
}
