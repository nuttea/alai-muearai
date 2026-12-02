# Browser OCR — OpenThai2.0-OCR-Text (local, client-side)

Thai + English printed-text OCR that runs **entirely in the browser**: a DB text-line
detector (`det.onnx`, 1.7 MB) + a CTC line recognizer (`rec.onnx`, 2.3 MB) from
[iapp/OpenThai2.0-OCR-Text](https://huggingface.co/iapp/OpenThai2.0-OCR-Text)
(Apache-2.0) executed by ONNX Runtime Web's wasm CPU backend inside a Web Worker.

**Privacy contract: user images never leave the browser.** The only network traffic
is the one-time fetch of this app's own static model assets. No upload endpoint
exists; the worker receives pixels as a transferred `ImageBitmap` and posts back
text. The worker never calls `/api`.

## Ownership / layout

| Path | Owner | What |
|------|-------|------|
| `src/client/ocr/` | OCR agent | pipeline, worker, facade, contract — **do not edit from UI code** |
| `src/client/ocr-review/` | UI agent | review/overlay UX; imports only `src/client/ocr` |
| `public/ocr/models/` | OCR agent | `det.onnx`, `rec.onnx`, `rec_dict.txt`, `config.json`, `NOTICE` |
| `public/ocr/ort/` | OCR agent | `ort-wasm-simd-threaded.mjs` + `.wasm` (onnxruntime-web 1.23.2, self-hosted — never a CDN) |

UI code imports **only** `src/client/ocr` (the facade) and its types:

```ts
import { createOcrEngine } from '../ocr';
// or, types only:
import type { OcrEngine, OcrPageResult, OcrLine } from '../ocr/contract';
```

## Public API (src/client/ocr/contract.ts)

```ts
export type OcrBox = [number, number][]; // 4 corners TL,TR,BR,BL in ORIGINAL image px

export interface OcrWord  { text: string; confidence: number; box: OcrBox }
export interface OcrLine  {
  text: string;          // canonicalized Thai/Latin (NFC, sara am composed)
  confidence: number;    // 0..1 mean char probability
  row: number;           // reading-order row (rows top->bottom, left->right inside)
  box: OcrBox;
  words?: OcrWord[];     // sub-token boxes (horizontal lines)
}

export interface OcrPageResult {
  status: 'ok' | 'empty'; // "empty" = nothing readable (handwriting/scene photo)
  text: string;           // rows joined with "\n"
  confidence: number;     // 0..1 char-count-weighted mean
  lines: OcrLine[];
  width: number;          // analyzed image size (px)
  height: number;
  rotation: 0 | 90 | 180 | 270; // auto page turn applied
  ms: number;
}

export type OcrProgress =
  | { stage: 'models'; loaded: number; total: number } // first-use asset download
  | { stage: 'working' }
  | { stage: 'ready' };

export interface OcrEngine {
  ensureReady(onProgress?: (p: OcrProgress) => void): Promise<void>; // idempotent warm-up
  recognize(image: ImageBitmap | Blob, opts?: { onProgress?: (p: OcrProgress) => void }): Promise<OcrPageResult>;
  dispose(): void;
}

export function createOcrEngine(opts?: { modelBase?: string; ortBase?: string }): OcrEngine;
```

## UI integration rules

1. Pass the picked file `Blob` to `recognize` directly. Do not canvas-resize or
   pre-upload it; the engine decodes and transfers it to the worker.
2. Boxes are in natural image pixels. Scale by `displayWidth / result.width` for overlays.
3. Highlight `confidence < 0.8` lines for human review (the engine's own junk
   filter already dropped lines below 0.8 or with broken Thai spelling).
4. Call `ensureReady()` on mount (or when the claim form opens) to pre-fetch
   assets while the user types. Safe to call repeatedly.
5. `recognize` calls are serialized; fire-and-forget is fine but results arrive
   in call order. Dispose the engine on page teardown.
6. Treat `status: 'empty'` as "nothing readable found", not an error.

## First-load size (measured, dist/ after `npm run build`)

Assets are lazy (fetched on first `ensureReady`, cacheable static files):

| File | Raw | Gzip |
|------|-----|------|
| `ocr/ort/ort-wasm-simd-threaded.wasm` | 11.6 MB | 3.0 MB |
| `ocr/models/rec.onnx` | 2.3 MB | 2.1 MB |
| `ocr/models/det.onnx` | 1.7 MB | 1.5 MB |
| glue `ort-wasm-simd-threaded.mjs` + dict + config | 22 KB | ~8 KB |
| **OCR total (first use)** | **~15.7 MB** | **~6.7 MB** |

Main app bundle is unchanged (index.js 325.8 KB / 97.4 KB gzip); the OCR worker
chunk adds 77.7 KB (26 KB gzip), loaded only when the engine is created.
`progress {loaded,total}` covers the full ~15.7 MB (the wasm is pre-fetched and
handed to ORT via `env.wasm.wasmBinary` so no phase is unaccounted).
Self-hosting only needs static file serving of `public/ocr/**` (same origin, no
headers required; wasm runs single-threaded, so no COOP/COEP is needed).
Cloudflare's 25 MB-per-static-file limit is not approached (largest file 11.6 MB).

## Pipeline (ported 1:1 from the model's official `runtime/line_engine.py`)

detect (white border pad → long-side ≤ 1280, /32 rounding → ImageNet normalize →
prob map → threshold 0.2 → min-area rects → box score ≥ 0.4 → unclip 1.4 →
scale back) → orientation check (sideways/180° from recognition confidence) →
deskew > 2.5° → blank-gap line splitting → recognize (flatten colour mode, H=48,
width-batched, greedy CTC over 530 classes: blank + 528 dict + space) → reading
order (skew-corrected rows; prose-column XY-cut) → junk filter (conf < 0.8,
< 2 chars, broken-Thai share > 0.05) → Thai canonicalization (`canonical()`:
NFC, mark ordering, sara am, look-alike fix-ups) → lines + word boxes.

Deviations from the Python runtime (all reviewed, none affect printed-page quality):

- `pyclipper` unclip is exact rectangle expansion (a rectangle's JT_ROUND offset
  has the expanded rectangle as its min-area rect — the only consumed result).
- `cv2.minAreaRect` is convex hull + rotating calipers over component/holes
  bitmaps (same output; contours come from connected-component labeling incl.
  holes, mirroring `cv2.findContours(RETR_LIST)`).
- Perspective crop is affine (min-area quads are parallelograms; sampling bilinear).
- Word boxes treat only Thai Mn marks as combining characters (the only
  combining glyphs this recognizer emits).

## Validation

`tests/client/ocr.sample.test.ts` runs this exact TypeScript pipeline on
onnxruntime-web's wasm backend in Node against the committed sample fixture
`tests/fixtures/ocr/sample-shipping-table.jpg`
(1080x326 Tesla parts-shipping table screenshot, Thai + English; override
with `ALAI_OCR_SAMPLE=<path>` to run a different image). The fixture makes
the run reproducible on any machine — the test previously pointed at a
session-scoped editor image cache on one machine and silently skipped
everywhere else. Result:
13 lines, reading order correct across table rows, mean confidence 0.9708,
~0.6 s (single-thread wasm CPU). Recognized text (abridged):

```
Part i Part Desoription Shipped / Requested Shipment Status Price Tracking Number ...
1111787-01-B BACKLIGHT, UPPER PERIMETER SEAL, RC 0/1 Processing THB1,497.80 (Estimated) 24 Nov 2026
1582571-SC-D ฝาดรอบกันชนหลังส่วนบน ไม่ทาสี 0/1 Processing THB20,000.00 17 Nov 2026
1582581-00-C ชุดกันชนหลังตอนล่าง, ฐาน 0/1 Processing THB6,722.90 17 Nov 2026
1694512-00-E ตราตัวอักษรเทสลาด้านหลัง – คาร์บอน แบล็ด 0/1 Processing THB1,066.00 (Estimated) 17 Nov 2026
...
```

(The test log prints the full JSON result; minor single-character OCR slips in
the tiny screenshot font — e.g. `Desoription` for `Description` — are model
accuracy, not pipeline defects, and land in low-confidence review anyway.)

Run: `npx vitest run tests/client/ocr.sample.test.ts` (skips cleanly if the
sample file is absent).

The review layer locks these real recognized lines in as deterministic
regressions (`tests/client/ocr-review/sampleLines.test.ts`): the
`1694512-00-E` row named "ตราตัวอักษรเทสลา…" survives (a noise-lookalike —
bare `ตัวอักษร` is NOT a noise marker), "(Estimated)" labels are carried as
suggestion flags instead of description text, no recognized date ever fills
an actual order/arrival field, and no VIN/tracking-shaped token persists in
any SKU or description. Table scaffold never leaks into saved fields: a
header column map (`src/client/ocr-review/columns.ts`) classifies every cell
by box position against the header boxes, keeping price ("TH81,497.80"),
quantity ("0/1"), status ("Processing") and tracking/date columns out of
partSku/partDescription — and when no header is detectable, price/quantity/
status-shaped tokens are still rejected (fail-safe: prices and tracking
numbers are never collected). Estimate labels wrapped onto their own reading
row flag the nearest part row above conservatively. The live pipeline test
asserts the same invariants directly on its real output.

**The one exception — the expected arrival (2026-11).** Tesla's claim status
shows a "Delivery Date (Estimated)" per part, and the claim form has a field
with exactly that meaning (`expectedArrivalDate`). The parser still leaves it
empty on every row; the review panel offers each PARSEABLE suggestion as a
"ใช้ / Use this date" chip, and the value is copied into the field only when
the owner taps it (one explicit tap per row). Unparseable text (e.g. the
reader's "Dee 8. 20260") is shown as unreadable and can never be applied. No
other date is affected: actual order and arrival dates never appear on the
review panel at all, and the parser's `orderedDate`/`arrivedDate` stay empty
for every OCR row. Each review card therefore carries three decisions — keep
the row, which part it is, and the expected date — instead of the earlier
seven controls (`tests/client/ocr.tesla-order.test.ts` covers this on a real
Tesla Repair Order).

## Reference provenance

- Official source, downloaded and SHA256SUMS-verified into
  `external/openthai-ocr-hf/` (outside the app): `det.onnx`, `rec.onnx`,
  `rec_dict.txt`, `config.json`, `det.yml`, `runtime/*.py` (reference read-only,
  never executed), `NOTICE` (PP-OCRv6 © PaddlePaddle, Apache-2.0).
- Effective thresholds folded into `DEFAULT_CONFIG` in
  `src/client/ocr/pipeline.ts`: `det.yml` PostProcess (thresh 0.2, box_thresh
  0.4, unclip 1.4) + repo `config.json` (drop_below 0.8, junk_below 0.9,
  junk_invalid 0.05, min_chars 2, color flatten).
