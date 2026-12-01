/**
 * Facade progress tests for createOcrEngine (src/client/ocr/index.ts),
 * exercising the real module against a stubbed Worker:
 *
 * - BUG REGRESSION: onProgress passed to recognize() must receive progress
 *   DURING inference (stage 'working'), not only during model loading —
 *   ensureReady's cleanup used to unregister the callback before the worker
 *   emitted 'working'.
 * - The same callback also receives init-phase 'models' progress when the
 *   recognize call triggers initialization.
 * - The callback is unregistered once recognize settles (no late deliveries).
 * - ensureReady(onProgress) still receives 'models' + 'ready' and is
 *   unregistered after it resolves.
 * - recognize still delivers 'working' when init completed earlier (existing
 *   initPromise branch).
 *
 * Tags: tests, ocr, facade, progress
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr/index.ts, src/client/ocr/contract.ts,
 *          tests/client/ocr-review/engine.test.ts (same stubbing pattern)
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OcrPageResult, OcrProgress } from '../../../src/client/ocr/contract';

/** Minimal Worker stand-in: records posts, lets tests inject messages. */
class StubWorker {
  static instances: StubWorker[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  posted: { msg: Record<string, unknown>; transfer: Transferable[] }[] = [];
  terminated = false;
  constructor(_url: URL, _opts?: unknown) {
    StubWorker.instances.push(this);
  }
  postMessage(msg: unknown, transfer?: Transferable[]): void {
    this.posted.push({ msg: msg as Record<string, unknown>, transfer: transfer ?? [] });
  }
  terminate(): void {
    this.terminated = true;
  }
  /** Test helper: deliver a message to the facade's onmessage handler. */
  receive(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  lastPosted(): Record<string, unknown> | undefined {
    return this.posted[this.posted.length - 1]?.msg;
  }
}
vi.stubGlobal('Worker', StubWorker);

// Value import must happen AFTER the Worker stub is registered.
const { createOcrEngine } = await import('../../../src/client/ocr/index');

/** Flush microtasks (init resolution → callback re-registration → post). */
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const FAKE_BITMAP = { width: 4, height: 4 } as unknown as ImageBitmap;

const FAKE_PAGE: OcrPageResult = {
  status: 'ok',
  text: 'hello',
  confidence: 0.99,
  lines: [],
  width: 4,
  height: 4,
  rotation: 0,
  ms: 1,
};

/** Drive the worker side through a full init sequence. */
function completeInit(w: StubWorker): void {
  w.receive({ type: 'progress', progress: { stage: 'models', loaded: 100, total: 1000 } });
  w.receive({ type: 'progress', progress: { stage: 'models', loaded: 1000, total: 1000 } });
  w.receive({ type: 'progress', progress: { stage: 'ready' } });
  w.receive({ type: 'ready' });
}

afterEach(() => {
  StubWorker.instances.length = 0;
});

describe('createOcrEngine progress delivery', () => {
  it('delivers models progress during init and working progress during inference', async () => {
    const engine = createOcrEngine();
    const w = StubWorker.instances.at(-1)!;
    const events: OcrProgress[] = [];
    const done = engine.recognize(FAKE_BITMAP, { onProgress: (p) => events.push(p) });

    expect(w.posted[0]?.msg).toMatchObject({ type: 'init' });
    completeInit(w);
    await tick();
    // ensureReady resolved and the recognize message went out.
    expect(w.lastPosted()).toMatchObject({ type: 'recognize' });

    // Inference-phase progress: the regression — this MUST reach the callback.
    w.receive({ type: 'progress', progress: { stage: 'working' } });

    w.receive({ type: 'result', requestId: w.lastPosted()!.requestId as number, result: FAKE_PAGE });
    await done;

    expect(events.some((e) => e.stage === 'models')).toBe(true);
    expect(events.some((e) => e.stage === 'working')).toBe(true);
    expect(events.at(-1)).toEqual({ stage: 'working' });
  });

  it('stops delivering to a recognize callback after it settles', async () => {
    const engine = createOcrEngine();
    const w = StubWorker.instances.at(-1)!;
    const events: OcrProgress[] = [];
    const done = engine.recognize(FAKE_BITMAP, { onProgress: (p) => events.push(p) });
    completeInit(w);
    await tick();
    w.receive({ type: 'result', requestId: w.lastPosted()!.requestId as number, result: FAKE_PAGE });
    await done;

    const calls = events.length;
    w.receive({ type: 'progress', progress: { stage: 'working' } });
    w.receive({ type: 'progress', progress: { stage: 'models', loaded: 5, total: 5 } });
    expect(events.length).toBe(calls);
  });

  it('ensureReady callback receives models+ready progress and is unregistered after', async () => {
    const engine = createOcrEngine();
    const w = StubWorker.instances.at(-1)!;
    const events: OcrProgress[] = [];
    const ready = engine.ensureReady((p) => events.push(p));

    completeInit(w);
    await ready;

    expect(events.some((e) => e.stage === 'models')).toBe(true);
    expect(events.some((e) => e.stage === 'ready')).toBe(true);

    const calls = events.length;
    w.receive({ type: 'progress', progress: { stage: 'models', loaded: 7, total: 7 } });
    expect(events.length).toBe(calls);
  });

  it('delivers working progress when init already completed earlier', async () => {
    const engine = createOcrEngine();
    const w = StubWorker.instances.at(-1)!;
    const init = engine.ensureReady();
    completeInit(w);
    await init;

    const events: OcrProgress[] = [];
    const done = engine.recognize(FAKE_BITMAP, { onProgress: (p) => events.push(p) });
    await tick();
    expect(w.lastPosted()).toMatchObject({ type: 'recognize' });
    w.receive({ type: 'progress', progress: { stage: 'working' } });
    w.receive({ type: 'result', requestId: w.lastPosted()!.requestId as number, result: FAKE_PAGE });
    await done;

    expect(events).toEqual([{ stage: 'working' }]);
  });

  it('broadcasts inference progress only to still-registered callbacks', async () => {
    const engine = createOcrEngine();
    const w = StubWorker.instances.at(-1)!;
    const initEvents: OcrProgress[] = [];
    const recEvents: OcrProgress[] = [];

    // recognize is called WHILE init is in flight: its callback is registered
    // immediately and receives the remaining init-phase models broadcasts.
    const ready = engine.ensureReady((p) => initEvents.push(p));
    const done = engine.recognize(FAKE_BITMAP, { onProgress: (p) => recEvents.push(p) });
    completeInit(w);
    await ready;
    await tick();

    w.receive({ type: 'progress', progress: { stage: 'working' } });
    w.receive({ type: 'result', requestId: w.lastPosted()!.requestId as number, result: FAKE_PAGE });
    await done;

    // The recognize callback saw init-phase models progress AND inference.
    expect(recEvents.some((e) => e.stage === 'models')).toBe(true);
    expect(recEvents.at(-1)).toEqual({ stage: 'working' });
    // The ensureReady-only callback was unregistered when init resolved, so
    // the inference-phase 'working' event never reached it.
    expect(initEvents.some((e) => e.stage === 'working')).toBe(false);
  });
});
