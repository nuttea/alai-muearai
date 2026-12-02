/**
 * OCR pipeline validation on the supplied sample image: runs the exact same
 * TypeScript pipeline the browser worker runs (LineOcr from src/client/ocr/
 * pipeline.ts) over ONNX Runtime Web's wasm CPU backend in Node. Asserts the
 * sample produces recognized lines with boxes/confidence, and logs the full
 * result as evidence. No network, no model upload — models are read from
 * public/ocr/models, the sample image from the committed fixture
 * tests/fixtures/ocr/sample-shipping-table.jpg (override: ALAI_OCR_SAMPLE).
 *
 * Tags: tests, ocr, thai, validation
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0), onnxruntime-web 1.23.2
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts, src/client/ocr/worker.ts
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import * as ort from 'onnxruntime-web';
import { LineOcr, type OcrSession } from '../../src/client/ocr/pipeline';
import { parseOcrPage } from '../../src/client/ocr-review/parse';
import { isPriceOrQtyToken } from '../../src/client/ocr-review/columns';
import { looksSensitiveSku } from '../../src/client/ocr-review/skuGuard';
import type { MetaItem } from '../../src/client/types';

const ROOT = resolve(__dirname, '..', '..');
const MODELS = resolve(ROOT, 'public', 'ocr', 'models');
// Committed fixture (tests/fixtures/ocr/): the sample used to point at a
// session-scoped editor image cache on ONE machine, which silently disabled
// this test everywhere else. The fixture makes the run reproducible on any
// machine; ALAI_OCR_SAMPLE=<path> overrides it for a different sample, and
// the test still skips cleanly when no file exists at the resolved path.
const SAMPLE =
  process.env.ALAI_OCR_SAMPLE ??
  resolve(ROOT, 'tests', 'fixtures', 'ocr', 'sample-shipping-table.jpg');
const SAMPLE_EXISTS = existsSync(SAMPLE);

async function makeSession(path: string): Promise<OcrSession> {
  const buf = readFileSync(path);
  // Copy into a plain ArrayBuffer (Buffer is fine for ORT but keep it explicit).
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const sess = await ort.InferenceSession.create(ab, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const inputName = sess.inputNames[0]!;
  return {
    async run(data: Float32Array, dims: number[]) {
      const results = await sess.run({ [inputName]: new ort.Tensor('float32', data, dims) });
      return results[sess.outputNames[0]!]!.data as Float32Array;
    },
  };
}

function decodeJpegRgb(path: string): { data: Uint8Array; width: number; height: number } {
  const raw = jpeg.decode(readFileSync(path), { useTArray: true, formatAsRGBA: true });
  const { width, height } = raw;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, p = 0, q = 0; i < raw.data.length; i += 4, p += 3, q++) {
    rgb[p] = raw.data[i]!;
    rgb[p + 1] = raw.data[i + 1]!;
    rgb[p + 2] = raw.data[i + 2]!;
  }
  return { data: rgb, width, height };
}

describe('OpenThai2.0-OCR-Text pipeline (browser parity harness)', () => {
  it(
    'recognizes the supplied sample image locally',
    { timeout: 120_000, skip: !SAMPLE_EXISTS },
    async () => {
    const dict = readFileSync(resolve(MODELS, 'rec_dict.txt'), 'utf-8')
      .split('\n')
      .filter((c) => c.length > 0);
    expect(dict.length).toBe(528);

    const det = await makeSession(resolve(MODELS, 'det.onnx'));
    const rec = await makeSession(resolve(MODELS, 'rec.onnx'));
    const ocr = new LineOcr(det, rec, dict);

    const img = decodeJpegRgb(SAMPLE);
    expect(img.width).toBe(1080);
    expect(img.height).toBe(326);

    const result = await ocr.read(img);
    // Shape only, never the text: `ALAI_OCR_SAMPLE` may point at a private
    // image, and CI logs are kept for years. The recognised text is asserted
    // below, where a failure prints only the expected value and a boolean.
    console.log(
      `--- OCR sample: status=${result.status} confidence=${result.confidence.toFixed(3)} lines=${result.lines.length} ---`,
    );

    expect(result.status).toBe('ok');
    expect(result.lines.length).toBeGreaterThan(0);
    expect(result.text.trim().length).toBeGreaterThan(0);
    expect(result.lines[0]!.box.length).toBe(4);
    expect(result.lines[0]!.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeGreaterThan(0.5);

    // Review-layer regression on the REAL recognized lines (not fixtures):
    // the full pipeline output must survive parseOcrPage with the privacy
    // and review-first invariants intact.
    const PARTS: MetaItem[] = [
      { id: 'bumper', th: 'กันชน', en: 'Bumper' },
      { id: 'rear-trim', th: 'ตราตัวอักษร', en: 'Lettering badge' },
      { id: 'other', th: 'อะไหล่อื่น ๆ', en: 'Other part' },
    ];
    const outcome = parseOcrPage(
      {
        lines: result.lines.map((l) => ({
          text: l.text,
          confidence: l.confidence,
          row: l.row,
          box: {
            left: Math.min(...l.box.map((p) => p[0])),
            top: Math.min(...l.box.map((p) => p[1])),
            right: Math.max(...l.box.map((p) => p[0])),
            bottom: Math.max(...l.box.map((p) => p[1])),
          },
        })),
      },
      PARTS,
    );
    // The ตัวอักษร-named badge row must survive (noise lookalike — was
    // silently dropped before the fix).
    const skus = outcome.rows.map((r) => r.sku);
    expect(skus.some((s) => /^1694512-00-./.test(s))).toBe(true);
    // All 7 part SKUs survive the table's price/status/quantity columns.
    expect(
      outcome.rows.filter((r) => r.include && r.sku !== '').length,
    ).toBeGreaterThanOrEqual(7);
    // No OCR-derived date ever lands in an actual date field; estimate
    // labels never pollute descriptions; no VIN/tracking token persists;
    // and no price/quantity/status cell leaks into a saved field (approved:
    // prices/tracking are not collected).
    for (const row of outcome.rows) {
      expect(row.orderedDate).toBe('');
      expect(row.arrivedDate).toBe('');
      // The parser never pre-fills Tesla's estimate either: it is offered as a
      // chip and copied only by an explicit tap in the review panel.
      expect(row.expectedArrivalDate ?? '').toBe('');
      expect(row.description).not.toMatch(/estimated|processing/i);
      expect(/\d\s*\/\s*\d/.test(row.description)).toBe(false);
      expect(isPriceOrQtyToken(row.sku)).toBe(false);
      expect(looksSensitiveSku(row.sku)).toBe(false);
      for (const token of row.description.split(/\s+/)) {
        expect(token).not.toMatch(/\b[A-Z0-9]{17}\b/i);
        expect(looksSensitiveSku(token)).toBe(false);
        expect(isPriceOrQtyToken(token)).toBe(false);
      }
    }
    // Dates from the shipping table are carried as review suggestions.
    expect(outcome.rows.some((r) => r.suggestions.some((s) => s.iso?.startsWith('2026-11')))).toBe(true);
  },
  );
});
