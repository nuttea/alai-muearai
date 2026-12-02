/**
 * Real-sample regression: feeds the EXACT lines the live pipeline recognized
 * from the supplied 1080x326 Tesla parts-shipping table screenshot (Thai +
 * English, 7 part rows — see docs/ocr.md "Validation") through parseOcrPage.
 * Texts AND the per-cell x-ranges are verbatim from the live run (rounded);
 * tops are a uniform 30px row band — the real run's relative geometry. No
 * models, deterministic. Locks in the review findings on REAL OCR output:
 * - all 7 part SKUs survive (incl. the ตัวอักษร-named badge row 1694512-00-E
 *   that a bare "ตัวอักษร" noise entry used to drop);
 * - price ("TH81,497.80"), quantity ("0/1") and status ("Processing") cells
 *   NEVER leak into saved partSku/partDescription — the header column map
 *   classifies every cell by box position (approved: prices/tracking are not
 *   collected);
 * - "(Estimated)" labels — inline OR wrapped onto their own reading row —
 *   never pollute descriptions, never create phantom rows, and CONSERVATIVELY
 *   flag their row's date suggestion (all 7 sample rows end up flagged);
 * - no recognized date ever lands in an actual order/arrival field;
 * - no VIN/tracking-shaped token persists in any SKU or description.
 *
 * Tags: tests, ocr-review, parser, real-sample, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: docs/ocr.md, src/client/ocr-review/parse.ts,
 *          src/client/ocr-review/columns.ts,
 *          tests/client/ocr.sample.test.ts (live pipeline run)
 */

import { describe, expect, it } from 'vitest'
import { parseOcrPage } from '../../../src/client/ocr-review/parse'
import { isPriceOrQtyToken } from '../../../src/client/ocr-review/columns'
import { looksSensitiveSku } from '../../../src/client/ocr-review/skuGuard'
import type { EngineLine } from '../../../src/client/ocr-review/types'
import type { MetaItem } from '../../../src/client/types'

/** Verbatim [row, text, left, right] from the live sample run (docs/ocr.md).
 *  Wrapped "(Estiated)" is the model's own misread of "(Estimated)". */
const SAMPLE_LINES: Array<[number, string, number, number]> = [
  [0, 'Part i', 0, 37],
  [0, 'Part Desoription', 101, 183],
  [0, 'Shipped / Requested', 401, 505],
  [0, 'Shipment Status', 541, 624],
  [0, 'Price', 678, 714],
  [0, 'Tracking Number', 822, 908],
  [0, 'Shipment Number', 822, 911],
  [0, 'Shipped Date', 921, 996],
  [0, 'Delivery Date', 999, 1070],
  [1, '1111787-01-B', 0, 68],
  [1, 'BACKLIGHT, UPPER PERIMETER SEAL, RC', 101, 303],
  [1, '0/1', 398, 429],
  [1, 'Processing', 540, 599],
  [1, 'TH81,497.80', 682, 746],
  [1, '(Estimated)', 1002, 1059],
  [1, '24 Nov 2026', 1001, 1067],
  [2, '1582571-SC-D', 1, 77],
  [2, 'ฝาดรอบกันชนหลังส่วนบน ไม่ทาสี', 101, 242],
  [2, '0/1', 398, 429],
  [2, 'Processing', 540, 599],
  [2, 'TH820,000.00', 681, 756],
  [2, '17 Nov 2026', 1001, 1065],
  [3, '(Estiated)', 1002, 1059],
  [4, '1582581-00-C', 1, 77],
  [4, 'ชุดกันชนหลังตอนล่าง, ฐาน', 102, 217],
  [4, '0/1', 398, 429],
  [4, 'Processing', 540, 599],
  [4, 'TH86,722.90', 682, 749],
  [4, '17 Nov 2026', 1002, 1065],
  [5, '(Estimated)', 1002, 1059],
  [6, '1694512-00-E', 1, 75],
  [6, 'ตราตัวอักษรเทสลาดานหลัง – คาร์บอน แบล็ด', 102, 287],
  [6, '0/1', 398, 429],
  [6, 'Processing', 540, 599],
  [6, 'THB1,066.00', 681, 748],
  [6, '(Estimated)', 1002, 1058],
  [6, '17 Nov 2026', 1002, 1065],
  [7, '1713282-00-B', 2, 75],
  [7, 'ชุดโคมไฟ, ป้ายทะเบียนด้ำนหลัง', 102, 237],
  [7, '0/2', 398, 430],
  [7, 'Processing', 540, 599],
  [7, 'TH8445.79', 681, 738],
  [7, '17 Nov 2026', 1002, 1064],
  [8, '(Estimated)', 1002, 1058],
  [9, '1714928-EC-B', 1, 75],
  [9, 'ชุดกระโปรงท้าย', 101, 172],
  [9, '0/1', 398, 429],
  [9, 'Processing', 540, 599],
  [9, 'TH830,029.78', 681, 754],
  [9, '17 Nov 2026', 1001, 1065],
  [10, '(Estimated)', 1002, 1058],
  [11, '1761508-00-E', 2, 75],
  [11, 'ชุดมือจับประดุทำย', 102, 182],
  [11, '0/1', 398, 428],
  [11, 'Processing', 540, 599],
  [11, 'TH82,882.00', 681, 750],
  [11, '17 Nov 2026', 1001, 1065],
  [12, '(Estimated)', 1002, 1058],
]

const SKU_ORDER = [
  '1111787-01-B',
  '1582571-SC-D',
  '1582581-00-C',
  '1694512-00-E',
  '1713282-00-B',
  '1714928-EC-B',
  '1761508-00-E',
]

/** The exact descriptions the table's part-description column carries — the
 *  quantity/status/price cells must not join them. */
const EXPECTED_DESCRIPTIONS: Record<string, string> = {
  '1111787-01-B': 'BACKLIGHT, UPPER PERIMETER SEAL, RC',
  '1582571-SC-D': 'ฝาดรอบกันชนหลังส่วนบน ไม่ทาสี',
  '1582581-00-C': 'ชุดกันชนหลังตอนล่าง, ฐาน',
  '1694512-00-E': 'ตราตัวอักษรเทสลาดานหลัง – คาร์บอน แบล็ด',
  '1713282-00-B': 'ชุดโคมไฟ, ป้ายทะเบียนด้ำนหลัง',
  '1714928-EC-B': 'ชุดกระโปรงท้าย',
  '1761508-00-E': 'ชุดมือจับประดุทำย',
}

function toEngineLines(rows: Array<[number, string, number, number]>): EngineLine[] {
  return rows.map(([row, text, left, right]) => ({
    text,
    confidence: 0.95,
    row,
    box: { left, top: row * 30, right, bottom: row * 30 + 20 },
  }))
}

const PARTS: MetaItem[] = [
  { id: 'bumper', th: 'กันชน', en: 'Bumper' },
  { id: 'rear-trim', th: 'ตราตัวอักษร', en: 'Lettering badge' },
  { id: 'other', th: 'อะไหล่อื่น ๆ', en: 'Other part' },
]

describe('parseOcrPage on the real sample OCR lines (Tesla parts table, 7 rows)', () => {
  const outcome = parseOcrPage({ lines: toEngineLines(SAMPLE_LINES) }, PARTS)
  const included = outcome.rows.filter((r) => r.include)

  it('keeps all seven part rows with their SKUs (incl. the ตัวอักษร-named badge row)', () => {
    expect(included.map((r) => r.sku)).toEqual(SKU_ORDER)
    // The badge row keeps its (noise-lookalike) name and maps to the
    // ตราตัวอักษร meta part.
    const badge = included.find((r) => r.sku === '1694512-00-E')
    expect(badge?.partId).toBe('rear-trim')
    expect(badge?.description).toContain('ตราตัวอักษรเทสลา')
  })

  it('keeps descriptions to the description column — no quantity/status/price cells', () => {
    for (const row of included) {
      expect(row.description).toBe(EXPECTED_DESCRIPTIONS[row.sku])
      expect(row.description).not.toMatch(/processing/i)
      expect(row.description).not.toMatch(/\d\s*\/\s*\d/) // 0/1 quantities
      expect(isPriceOrQtyToken(row.sku)).toBe(false)
      for (const token of row.description.split(/\s+/)) {
        expect(isPriceOrQtyToken(token)).toBe(false)
      }
    }
    // Thai descriptions survive verbatim.
    expect(included.find((r) => r.sku === '1582571-SC-D')?.description).toBe(
      'ฝาดรอบกันชนหลังส่วนบน ไม่ทาสี',
    )
  })

  it('never auto-fills actual dates from the shipping table', () => {
    for (const row of outcome.rows) {
      expect(row.orderedDate).toBe('')
      expect(row.arrivedDate).toBe('')
    }
    // Every ship-by date is carried as a suggestion instead (one per part row).
    const dated = outcome.rows.filter((r) => r.suggestions.length > 0)
    expect(dated).toHaveLength(7)
    expect(dated.flatMap((r) => r.suggestions.map((s) => s.iso)))
      .toEqual(expect.arrayContaining(['2026-11-24', '2026-11-17']))
  })

  it('carries estimate labels as flags, never as description text or phantom rows', () => {
    for (const row of outcome.rows) {
      expect(row.description).not.toMatch(/estimated/i)
    }
    // Wrapped estimate-only line groups produce no rows at all.
    expect(outcome.skipped).toBe(5)
    // CONSERVATIVE flagging: the 2 inline labels flag their own row, and the
    // 5 wrapped labels flag the nearest part row above them — every sample
    // date ends up flagged as an estimate.
    const flagged = outcome.rows.filter((r) => r.suggestions.some((s) => s.estimated))
    expect(flagged.map((r) => r.sku)).toEqual(SKU_ORDER)
    expect(flagged.every((r) => r.suggestions.every((s) => s.estimated))).toBe(true)
  })

  it('leaks no VIN/tracking-shaped token into any sku or description', () => {
    for (const row of outcome.rows) {
      expect(looksSensitiveSku(row.sku)).toBe(false)
      for (const token of row.description.split(/\s+/)) {
        expect(looksSensitiveSku(token)).toBe(false)
        expect(token).not.toMatch(/\b[A-Z0-9]{17}\b/i)
      }
    }
  })

  it('keeps the header line as an unticked chatter row (never auto-included)', () => {
    const header = outcome.rows.find((r) => r.description.startsWith('Part'))
    expect(header?.include).toBe(false)
    expect(header?.sku).toBe('')
    expect(outcome.rows.filter((r) => r.include)).toHaveLength(7)
  })
})
