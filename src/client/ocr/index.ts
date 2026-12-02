/**
 * Browser OCR engine facade — the only import surface for UI code (see
 * contract.ts for the types). Spawns the OCR worker, serializes calls, and
 * converts Blobs to ImageBitmap on the main thread. 100% local: recognize()
 * never touches the network; models are fetched from this app's own static
 * assets on first use.
 *
 * Tags: ocr, facade, worker
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/contract.ts, src/client/ocr/worker.ts
 */

import type { OcrEngine, OcrPageResult, OcrProgress, OcrRecognizeOptions } from './contract';

export type {
  OcrEngine,
  OcrPageResult,
  OcrProgress,
  OcrBox,
  OcrLine,
  OcrWord,
  OcrRecognizeOptions,
} from './contract';

export interface CreateOcrEngineOptions {
  /** Base URL of the model files (default: /ocr/models/). */
  modelBase?: string;
  /** Base URL of the ONNX Runtime wasm assets (default: /ocr/ort/). */
  ortBase?: string;
}

type OutMsg =
  | { type: 'progress'; progress: OcrProgress }
  | { type: 'ready' }
  | { type: 'result'; requestId: number; result: OcrPageResult }
  | { type: 'error'; requestId: number | null; message: string };

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export function createOcrEngine(opts?: CreateOcrEngineOptions): OcrEngine {
  const modelBase = opts?.modelBase ?? '/ocr/models/';
  const ortBase = opts?.ortBase ?? '/ocr/ort/';
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'alai-ocr' });
  let nextRequestId = 1;
  let initPromise: Promise<void> | null = null;
  let disposed = false;
  const pending = new Map<number, Pending>(); // requestId 0 = init
  const progressCbs = new Set<(p: OcrProgress) => void>();

  worker.onmessage = (ev: MessageEvent<OutMsg>) => {
    const msg = ev.data;
    if (msg.type === 'progress') {
      for (const cb of progressCbs) cb(msg.progress);
      return;
    }
    const key: number = msg.type === 'ready' ? 0 : (msg.requestId ?? 0);
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    if (msg.type === 'error') p.reject(new Error(msg.message));
    else p.resolve(msg.type === 'ready' ? undefined : msg.result);
  };

  const send = (msg: unknown, transfer?: Transferable[]): void => {
    if (!disposed) worker.postMessage(msg, transfer ?? []);
  };

  const engine: OcrEngine = {
    ensureReady(onProgress?: (p: OcrProgress) => void): Promise<void> {
      if (disposed) return Promise.reject(new Error('OCR engine disposed'));
      if (initPromise) {
        if (onProgress) progressCbs.add(onProgress);
        return initPromise.finally(() => progressCbs.delete(onProgress!));
      }
      if (onProgress) progressCbs.add(onProgress);
      initPromise = new Promise<void>((resolve, reject) => {
        pending.set(0, { resolve: resolve as (v: unknown) => void, reject });
        send({ type: 'init', modelBase, ortBase });
      });
      const cleanup = () => progressCbs.delete(onProgress!);
      initPromise.then(cleanup, cleanup);
      return initPromise;
    },

    recognize(image: ImageBitmap | Blob, opts?: OcrRecognizeOptions): Promise<OcrPageResult> {
      if (disposed) return Promise.reject(new Error('OCR engine disposed'));
      const requestId = nextRequestId++;
      const onProgress = opts?.onProgress;
      const run = async (): Promise<OcrPageResult> => {
        // Init-phase progress (stage 'models') flows through ensureReady.
        await engine.ensureReady(onProgress);
        const bitmap = image instanceof Blob ? await createImageBitmap(image) : image;
        // Re-register for the inference phase: ensureReady's cleanup removed
        // the callback once init settled, and the worker emits stage 'working'
        // only AFTER it receives the recognize message posted just below —
        // synchronous re-registration here guarantees delivery.
        if (onProgress) progressCbs.add(onProgress);
        return new Promise<OcrPageResult>((resolve, reject) => {
          pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
          send({ type: 'recognize', requestId, bitmap }, [bitmap]);
        });
      };
      // Keep the callback registered for the WHOLE recognize call (init +
      // inference), not just init — otherwise 'working' is never delivered.
      return run().finally(() => {
        if (onProgress) progressCbs.delete(onProgress);
      });
    },

    dispose(): void {
      disposed = true;
      worker.terminate();
      for (const [, p] of pending) p.reject(new Error('OCR engine disposed'));
      pending.clear();
    },
  };

  return engine;
}
