/**
 * Tests for ParallelByteProgress (src/client/ocr/progress.ts) — the pure
 * helper that sums per-file fetch progress from the OCR worker's PARALLEL
 * model downloads into one truthful, monotonic {loaded, total} pair.
 *
 * Contract under test:
 * - total starts at the sum of size hints and never shrinks (Content-Length
 *   may refine a hint upward only);
 * - loaded is monotonic non-decreasing and never exceeds total, no matter
 *   how the parallel chunk events interleave (per-file counts are CUMULATIVE,
 *   mirroring fetchWithProgress's onChunk(loaded, total));
 * - non-finite/negative inputs clamp to 0; unknown files are ignored;
 * - when every file reports its full size, loaded === total.
 *
 * Tags: tests, ocr, progress, pure-helper
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr/progress.ts, src/client/ocr/worker.ts
 */

import { describe, expect, it } from 'vitest';
import { ParallelByteProgress } from '../../../src/client/ocr/progress';

const FILES = [
  { name: 'wasm', bytes: 11905541 },
  { name: 'det', bytes: 1780590 },
  { name: 'rec', bytes: 2392837 },
  { name: 'dict', bytes: 1200 },
  { name: 'config', bytes: 160 },
] as const;

const SUM = FILES.reduce((s, f) => s + f.bytes, 0);

describe('ParallelByteProgress', () => {
  it('starts at loaded=0, total=sum of hints', () => {
    const p = new ParallelByteProgress(FILES);
    expect(p.value).toEqual({ loaded: 0, total: SUM });
  });

  it('sums interleaved cumulative progress from parallel files', () => {
    const p = new ParallelByteProgress(FILES);
    // wasm chunk, then det chunk, then wasm again — parallel arrival order;
    // per-file values are cumulative, exactly like fetchWithProgress reports.
    expect(p.update('wasm', 1_000_000, 11_905_541)).toEqual({ loaded: 1_000_000, total: SUM });
    expect(p.update('det', 500_000, 1_780_590)).toEqual({ loaded: 1_500_000, total: SUM });
    expect(p.update('wasm', 2_500_000, 11_905_541)).toEqual({ loaded: 3_000_000, total: SUM });
  });

  it('keeps loaded monotonic and <= total under deterministic random interleaving', () => {
    // Seeded LCG so the interleaving is deterministic yet adversarial.
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let trial = 0; trial < 50; trial++) {
      const p = new ParallelByteProgress(FILES);
      let prevLoaded = 0;
      let prevTotal = SUM;
      const received = new Map<string, number>(FILES.map((f) => [f.name, 0]));
      let steps = 0;
      while (received.size > 0 && steps < 1000) {
        steps++;
        const names = [...received.keys()];
        const name = names[Math.floor(rnd() * names.length)]!;
        const got = received.get(name)!;
        const chunk = Math.min(FILES.find((f) => f.name === name)!.bytes - got, 1 + Math.floor(rnd() * 1_000_000));
        const now = got + chunk;
        if (now >= FILES.find((f) => f.name === name)!.bytes) received.delete(name);
        else received.set(name, now);
        const { loaded, total } = p.update(name, now, 0);
        expect(total).toBeGreaterThanOrEqual(prevTotal);
        expect(loaded).toBeGreaterThanOrEqual(prevLoaded);
        expect(loaded).toBeLessThanOrEqual(total);
        prevLoaded = loaded;
        prevTotal = total;
      }
      expect(p.value).toEqual({ loaded: SUM, total: SUM });
    }
  });

  it('never regresses per-file loaded when a later report is smaller', () => {
    const p = new ParallelByteProgress(FILES);
    p.update('dict', 1000, 1200);
    // A smaller (out-of-order/stale) report must not reduce the summed count.
    expect(p.update('dict', 200, 1200).loaded).toBe(1000);
  });

  it('lets a Content-Length raise a hint upward but never shrinks total', () => {
    const p = new ParallelByteProgress(FILES);
    const before = p.value.total;
    // Larger Content-Length raises the file's total (and the sum).
    const after = p.update('config', 100, 400);
    expect(after.total).toBe(before + 240);
    // Smaller Content-Length than the current total is ignored.
    expect(p.update('config', 150, 50).total).toBe(before + 240);
  });

  it('clamps loaded to the file total (no >100% progress)', () => {
    const p = new ParallelByteProgress(FILES);
    const snap = p.update('config', 99_999, 0);
    expect(snap.loaded).toBe(160); // config contributes exactly its 160 bytes
    expect(snap.loaded).toBeLessThanOrEqual(snap.total);
  });

  it('treats negative and non-finite loaded inputs as 0', () => {
    const p = new ParallelByteProgress(FILES);
    expect(p.update('dict', -5, 0).loaded).toBe(0);
    expect(p.update('dict', Number.NaN, 0).loaded).toBe(0);
    expect(p.update('dict', Number.POSITIVE_INFINITY, 0).loaded).toBe(0);
  });

  it('ignores unknown file names', () => {
    const p = new ParallelByteProgress(FILES);
    expect(p.update('mystery.bin', 500, 500)).toEqual({ loaded: 0, total: SUM });
  });

  it('handles a zero-byte file', () => {
    const p = new ParallelByteProgress([{ name: 'empty', bytes: 0 }, { name: 'tiny', bytes: 10 }]);
    expect(p.value).toEqual({ loaded: 0, total: 10 });
    expect(p.update('empty', 0, 0)).toEqual({ loaded: 0, total: 10 });
    expect(p.update('tiny', 10, 10)).toEqual({ loaded: 10, total: 10 });
  });

  it('reaches loaded === total when every file reports its full size', () => {
    const p = new ParallelByteProgress(FILES);
    for (const f of FILES) p.update(f.name, f.bytes, f.bytes);
    expect(p.value).toEqual({ loaded: SUM, total: SUM });
  });
});
