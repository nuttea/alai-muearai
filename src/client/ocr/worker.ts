/**
 * OCR worker: ONNX Runtime Web (wasm, CPU) runs det.onnx + rec.onnx entirely
 * inside this worker. Image pixels arrive as a transferred ImageBitmap and are
 * drawn to an OffscreenCanvas only; NOTHING is ever fetched or sent to a
 * server — the only network traffic is loading this app's own static model
 * files on init.
 *
 * Tags: ocr, worker, onnxruntime-web
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/index.ts, src/client/ocr/pipeline.ts
 */

import * as ort from 'onnxruntime-web/wasm';
import type { OcrPageResult, OcrProgress } from './contract';
import { LineOcr, type OcrSession } from './pipeline';
import { ParallelByteProgress } from './progress';

interface InitMsg {
  type: 'init';
  modelBase: string;
  ortBase: string;
}
interface RecognizeMsg {
  type: 'recognize';
  requestId: number;
  bitmap: ImageBitmap;
}
type InMsg = InitMsg | RecognizeMsg;

interface WorkerScope {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<InMsg>) => void) | null;
}
const scope = self as unknown as WorkerScope;

type OutMsg =
  | { type: 'progress'; progress: OcrProgress }
  | { type: 'ready' }
  | { type: 'result'; requestId: number; result: OcrPageResult }
  | { type: 'error'; requestId: number | null; message: string };

function emit(msg: OutMsg, transfer?: Transferable[]): void {
  scope.postMessage(msg, transfer);
}

let ocr: LineOcr | null = null;
let queue: Promise<unknown> = Promise.resolve();

function fetchWithProgress(url: string, onChunk: (loaded: number, total: number) => void): Promise<Uint8Array> {
  return (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`OCR model fetch failed: ${url} -> ${res.status}`);
    const total = Number(res.headers.get('content-length') ?? 0);
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      onChunk(buf.length, total || buf.length);
      return buf;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.length;
        onChunk(loaded, total || loaded);
      }
    }
    const out = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  })();
}

async function loadModels(modelBase: string, ortBase: string): Promise<void> {
  if (ocr) return;
  // Static, same-origin wasm + js glue copied into public/ocr/ort — never a CDN.
  // Vite rewrites root-relative dynamic imports as ?import, which cannot load
  // modules from public/. An absolute same-origin URL avoids that rewrite.
  ort.env.wasm.wasmPaths = new URL(ortBase.endsWith('/') ? ortBase : `${ortBase}/`, self.location.origin).href;
  ort.env.wasm.numThreads = 1; // no COOP/COEP cross-origin isolation on static hosting
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';

  // Known byte sizes of the self-hosted OCR assets (public/ocr/) seeding the
  // progress total: ORT wasm + det.onnx + rec.onnx + dict + config. The five
  // fetches run in PARALLEL; ParallelByteProgress sums their per-file chunk
  // progress into one truthful, monotonic {loaded, total} pair (response
  // Content-Lengths may refine a hint upward, never downward). See progress.ts.
  const MODEL_FILES = [
    { name: 'ort-wasm-simd-threaded.wasm', bytes: 11905541 },
    { name: 'det.onnx', bytes: 1780590 },
    { name: 'rec.onnx', bytes: 2392837 },
    { name: 'rec_dict.txt', bytes: 1200 },
    { name: 'config.json', bytes: 160 },
  ] as const;
  const progress = new ParallelByteProgress(MODEL_FILES);
  const report = () => {
    const { loaded, total } = progress.value;
    emit({ type: 'progress', progress: { stage: 'models', loaded, total } });
  };
  const onChunkOf = (name: string) => (fileLoaded: number, fileTotal: number) => {
    progress.update(name, fileLoaded, fileTotal);
    report();
  };
  report();
  const [wasmBuf, detBuf, recBuf, dictText, configText] = await Promise.all([
    fetchWithProgress(`${ortBase}ort-wasm-simd-threaded.wasm`, onChunkOf('ort-wasm-simd-threaded.wasm')),
    fetchWithProgress(`${modelBase}det.onnx`, onChunkOf('det.onnx')),
    fetchWithProgress(`${modelBase}rec.onnx`, onChunkOf('rec.onnx')),
    fetchWithProgress(`${modelBase}rec_dict.txt`, onChunkOf('rec_dict.txt')),
    fetchWithProgress(`${modelBase}config.json`, onChunkOf('config.json')),
  ]);
  // Preloaded binary: ORT skips its own wasm fetch (which has no progress events).
  ort.env.wasm.wasmBinary = wasmBuf;

  const dictChars = new TextDecoder('utf-8')
    .decode(dictText)
    .split('\n')
    .filter((c) => c.length > 0);
  // config.json only tightens rec filters; the pipeline already defaults to the
  // repo's effective values (documented in pipeline.ts). Kept for provenance.
  void JSON.parse(new TextDecoder('utf-8').decode(configText));

  const makeSession = async (buf: Uint8Array): Promise<OcrSession> => {
    const sess = await ort.InferenceSession.create(buf, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    const inputName = sess.inputNames[0]!;
    return {
      async run(data: Float32Array, dims: number[]) {
        const feed = new ort.Tensor('float32', data, dims);
        const results = await sess.run({ [inputName]: feed });
        const first = results[sess.outputNames[0]!]!;
        return first.data as Float32Array;
      },
    };
  };
  const detSession = await makeSession(detBuf);
  const recSession = await makeSession(recBuf);
  ocr = new LineOcr(detSession, recSession, dictChars);
}

async function recognize(bitmap: ImageBitmap, requestId: number): Promise<void> {
  if (!ocr) throw new Error('OCR engine not initialized');
  emit({ type: 'progress', progress: { stage: 'working' } });
  const width = bitmap.width;
  const height = bitmap.height;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  bitmap.close();
  // RGBA -> RGB.
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, p = 0; p < rgb.length; i += 4, p += 3) {
    rgb[p] = rgba[i]!;
    rgb[p + 1] = rgba[i + 1]!;
    rgb[p + 2] = rgba[i + 2]!;
  }
  const result = await ocr.read({ data: rgb, width, height });
  emit({ type: 'result', requestId, result });
}

scope.onmessage = (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    queue = queue
      .then(() => loadModels(msg.modelBase, msg.ortBase))
      .then(() => {
        emit({ type: 'progress', progress: { stage: 'ready' } });
        emit({ type: 'ready' });
      })
      .catch((err: unknown) => {
        emit({ type: 'error', requestId: null, message: err instanceof Error ? err.message : String(err) });
      });
  } else if (msg.type === 'recognize') {
    const { requestId, bitmap } = msg;
    queue = queue
      .then(() => recognize(bitmap, requestId))
      .catch((err: unknown) => {
        emit({ type: 'error', requestId, message: err instanceof Error ? err.message : String(err) });
      });
  }
};
