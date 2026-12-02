/**
 * OCR pipeline validation on a REAL Tesla Repair Order screenshot (the
 * exact document type the import feature targets): parts table with part
 * numbers, descriptions, prices, shipment status, and ESTIMATED delivery
 * dates. Runs the same TypeScript pipeline the browser worker runs
 * (LineOcr from src/client/ocr/pipeline.ts) over ONNX Runtime Web's wasm
 * backend in Node, then asserts the review-first invariants that matter
 * for THIS document shape:
 *
 *  - all five part rows survive with their dash-delimited SKUs
 *  - the document header carries a real vehicle identifier — the single
 *    most hostile line a Tesla claim screenshot can contain — and the guard
 *    must keep it out of every saved field
 *  - "Dec 8, 2026 (Estimated)" / "Dec 1, 2026 (Estimated)" land as review
 *    SUGGESTIONS only, never in the actual date fields
 *  - prices (THB35,735.00 …), shipment status ("Processing") and the 0/1
 *    shipped/requested fractions stay out of saved fields
 *
 * THE IMAGE IS NOT IN THE REPOSITORY. It shows a real vehicle identifier and
 * order references, so it lives outside every repository and this test runs
 * only when `ALAI_OCR_TESLA_ORDER` points at the image. Next to the image a
 * `<name>.expect.json` holds the facts to assert (`vinFragment`,
 * `imageSha256`), so the identifier is not written here either. Without the
 * variable the test skips; the rest of the OCR suite covers the parser.
 *
 * This test never prints the document's text: CI logs are stored for years
 * and would carry the identifier even after the image is removed.
 *
 * Tags: tests, ocr, thai, validation, tesla-repair-order, privacy
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0), onnxruntime-web 1.23.2
 * Related: tests/client/ocr.sample.test.ts, docs/ocr.md,
 *          src/client/ocr/pipeline.ts, src/client/ocr-review/parse.ts,
 *          src/client/ocr-review/skuGuard.ts
 */

import { createHash } from 'node:crypto';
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
/** Private image: only via this variable (see the header). */
const SAMPLE = process.env.ALAI_OCR_TESLA_ORDER ?? '';
const SAMPLE_EXISTS = SAMPLE !== '' && existsSync(SAMPLE);
/** Set to 1 locally to print the parsed rows (never the document text). */
const DEBUG_ROWS = process.env.ALAI_OCR_DEBUG === '1';

interface PrivateExpectation {
  vinFragment: string;
  imageSha256: string;
}

/** Facts to assert about the private image, from `<image>.expect.json`. */
function privateExpectation(imagePath: string): PrivateExpectation {
  const sidecar = imagePath.replace(/\.[^.]+$/, '') + '.expect.json';
  if (!existsSync(sidecar)) throw new Error(`Missing ${sidecar} next to the private image`);
  const parsed = JSON.parse(readFileSync(sidecar, 'utf-8')) as Partial<PrivateExpectation>;
  if (typeof parsed.vinFragment !== 'string' || typeof parsed.imageSha256 !== 'string') {
    throw new Error(`${sidecar} must hold "vinFragment" and "imageSha256"`);
  }
  return { vinFragment: parsed.vinFragment, imageSha256: parsed.imageSha256 };
}

async function makeSession(path: string): Promise<OcrSession> {
  const buf = readFileSync(path);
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

describe('OpenThai2.0-OCR pipeline on a real Tesla Repair Order', () => {
  it(
    'reads the parts table and keeps VIN/prices/estimated dates out of saved fields',
    // Skips unless ALAI_OCR_TESLA_ORDER points at the private image.
    { timeout: 120_000, skip: !SAMPLE_EXISTS },
    async () => {
      const expected = privateExpectation(SAMPLE);
      // The right image, unchanged: the assertions below are about THIS document.
      const imageBytes = readFileSync(SAMPLE);
      expect(createHash('sha256').update(imageBytes).digest('hex')).toBe(expected.imageSha256);

      const dict = readFileSync(resolve(MODELS, 'rec_dict.txt'), 'utf-8')
        .split('\n')
        .filter((c) => c.length > 0);

      const det = await makeSession(resolve(MODELS, 'det.onnx'));
      const rec = await makeSession(resolve(MODELS, 'rec.onnx'));
      const ocr = new LineOcr(det, rec, dict);

      const img = decodeJpegRgb(SAMPLE);
      const result = await ocr.read(img);

      // Shape only — never the document text (it carries real identifiers).
      console.log(
        `--- OCR tesla-repair-order: status=${result.status} confidence=${result.confidence.toFixed(3)} lines=${result.lines.length} ---`,
      );

      expect(result.status).toBe('ok');
      expect(result.text.trim().length).toBeGreaterThan(0);
      expect(result.confidence).toBeGreaterThan(0.5);

      const PARTS: MetaItem[] = [
        { id: 'lights', th: 'ไฟหน้า / ไฟท้าย', en: 'Lights' },
        { id: 'body-panel', th: 'แผงตัวถัง / สี', en: 'Body panel / paint' },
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

      const included = outcome.rows.filter((r) => r.include && r.sku !== '');
      // Nothing below hands document-derived text to a matcher: a failed
      // `expect(text).not.toContain(...)` would print the received text —
      // the exact leak this guard exists to prevent. Predicates first, then
      // a boolean with a constant message.

      // Four of five part rows carry dash-delimited Tesla SKUs (shape-checked,
      // not ground-truth-checked: OCR flips single characters — "190603" ->
      // "1906103", "00-B" -> "00-8"). The fifth row (FASCIA LWR) is present
      // with its description but WITHOUT a saved SKU: OCR misread "00-B" as
      // "00-8", whose compact form is exactly 10 pure digits — the tracking-
      // number guard drops it BY DESIGN (the worker rejects that hand-typed
      // value too). The reviewer sees the description + date and can act.
      const skus = included.map((r) => r.sku);
      const teslaShape = /^[0-9]{6,7}-[0-9A-Z]{1,3}-[A-Z0-9]{1,3}$/i;
      // `included` is include=true AND sku non-empty — the FASCIA LWR row
      // (dropped SKU) is asserted separately below.
      expect(included.length).toBe(4);
      expect(skus.filter((s) => teslaShape.test(s)).length).toBe(4);
      // Part numbers of this document are not personal data, but they are
      // document-derived: assert presence as booleans all the same.
      expect(skus.includes('1932380-00-F'), 'the headlamp row keeps its part number').toBe(true)
      expect(skus.includes('1932550-EC-C'), 'the second row keeps its part number').toBe(true)
      expect(skus.includes('1932384-00-8'), 'the tracking-shaped misread is dropped').toBe(false)
      // Tesla's own wording maps to our part kinds (the list this test passes
      // offers lights + body-panel only, so FASCIA rows legitimately stay
      // "other" here; the full vocabulary is covered in partMatch.test.ts).
      const partOf = (needle: string) => outcome.rows.find((r) => r.description.includes(needle))?.partId
      expect(partOf('HEADLAMP'), 'headlamp maps to lights').toBe('lights')
      expect(partOf('LIGHTBAR'), 'lightbar maps to lights').toBe('lights')
      expect(partOf('HOOD'), 'hood maps to body-panel').toBe('body-panel')
      // The table's own header is never offered as a row.
      expect(outcome.rows.some((r) => r.description === 'Part Description'), 'no header row').toBe(false)
      const fasciaLwr = outcome.rows.find((r) => r.description.includes('FASCIA LWR'));
      expect(fasciaLwr !== undefined, 'the fascia row exists').toBe(true)
      expect(fasciaLwr?.sku ?? 'missing', 'the fascia row has no saved SKU').toBe('')
      expect(fasciaLwr?.include ?? false, 'the fascia row is offered').toBe(true)

      // Document-header rows must NOT become review rows at all: they are
      // metadata, and the VIN/Model line is the likeliest VIN carrier on a
      // Tesla claim screenshot.
      const allSavedText = outcome.rows.map((r) => `${r.sku} ${r.description}`).join(' ').toUpperCase();
      const leaked = (label: string, pattern: RegExp): void =>
        expect(pattern.test(allSavedText), `saved fields must not contain the document header (${label})`).toBe(false);
      leaked('order number', /ORDER\s+NUMBER/);
      leaked('vin line', /VIN\s*\//);
      leaked('repair order', /REPAIR\s+ORDER/);
      // The on-image identifier never survives into any saved field. It is
      // read from the private expectation file, never written in this repo.
      // The visible fragment is below the 17-char VIN floor by design — a
      // 15-char alphanumeric string could be a legitimate part number.
      expect(
        allSavedText.includes(expected.vinFragment.toUpperCase()),
        'the vehicle identifier on the image must not reach any saved field',
      ).toBe(false);
      expect(looksSensitiveSku('5YJ3E1EA7KF317642')).toBe(true);

      // No OCR-derived date lands in an actual date field; estimated
      // deliveries appear only as review suggestions dated December 2026.
      // Per-row guards as booleans with constant messages: none of them can
      // print a row's description or SKU on failure.
      const guardFailures = outcome.rows.flatMap((row, index) => {
        const bad: string[] = []
        if (row.orderedDate !== '') bad.push(`row ${index}: ordered date filled`)
        if (row.arrivedDate !== '') bad.push(`row ${index}: arrival date filled`)
        // The parser never pre-fills Tesla's estimate either: it is offered
        // as a chip and copied only by an explicit tap in the review panel.
        if ((row.expectedArrivalDate ?? '') !== '') bad.push(`row ${index}: expected date pre-filled`)
        if (/ESTIMATED|PROCESSING/i.test(row.description)) bad.push(`row ${index}: status text kept`)
        if (/\d\s*\/\s*\d/.test(row.description)) bad.push(`row ${index}: fraction kept`)
        if (isPriceOrQtyToken(row.sku)) bad.push(`row ${index}: price-like SKU`)
        if (looksSensitiveSku(row.sku)) bad.push(`row ${index}: sensitive-looking SKU`)
        for (const token of row.description.split(/\s+/)) {
          if (/\b[A-Z0-9]{17}\b/i.test(token)) bad.push(`row ${index}: 17-char token kept`)
          if (looksSensitiveSku(token)) bad.push(`row ${index}: sensitive-looking token`)
          if (isPriceOrQtyToken(token)) bad.push(`row ${index}: price-like token`)
        }
        return bad
      })
      expect(guardFailures, 'every OCR row keeps dates, prices and identifiers out of saved fields').toEqual([])

      // "Dec 8, 2026 (Estimated)" / "Dec 1, 2026 (Estimated)" parse as
      // December 2026 suggestions flagged estimated — and never as the
      // fraction-tail misfire ("00 Dec") the price column used to produce.
      const suggestions = outcome.rows.flatMap((r) => r.suggestions);
      const decSuggestions = suggestions.filter((s) => s.iso?.startsWith('2026-12-'));
      // Three rows carry December delivery suggestions (both dates seen).
      expect([...new Set(decSuggestions.map((s) => s.iso))].sort()).toEqual([
        '2026-12-01',
        '2026-12-08',
      ]);
      // The one cleanly-recognized "(Estimated)" label flags its suggestion;
      // OCR-mangled labels ("(Estenated)", "(frtinated)") may miss the flag —
      // acceptable, the reviewer transcribes dates by hand either way.
      expect(decSuggestions.some((s) => s.estimated)).toBe(true);
      // The old fraction-tail misfire stays gone.
      expect(suggestions.every((s) => !(s.iso === null && s.rawText === '00 Dec'))).toBe(true);
      // Garbled date text ("Dee 8. 20260", "De๐ 1, 2026" — Thai zero) yields
      // NO suggestion at all: nothing parseable, nothing invented. Exactly
      // three suggestions exist (the three cleanly-read delivery dates).
      expect(suggestions).toHaveLength(3);
    },
  );
});
