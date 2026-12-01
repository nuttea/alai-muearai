/**
 * Parser tests — grouping raw positioned OCR lines into review rows.
 *
 * Covers: row-hint and geometric grouping, noise skipping, SKU detection
 * (with VIN/tracking tokens dropped entirely), meta-part matching (th + en),
 * the actual-date rule (only keyword-classified non-estimated dates apply;
 * everything else becomes a transient suggestion), dedupe, and the 20-row
 * cap.
 *
 * Tags: tests, ocr-review, parser, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/dateHits.ts
 */

import { describe, expect, it } from 'vitest'
import {
  MAX_IMPORT_ROWS,
  groupLinesIntoRows,
  matchPartId,
  parseOcrPage,
} from '../../../src/client/ocr-review/parse'
import { isPriceOrQtyToken } from '../../../src/client/ocr-review/columns'
import type { EngineLine } from '../../../src/client/ocr-review/types'
import type { MetaItem } from '../../../src/client/types'

function line(text: string, row: number | null = 0, conf = 0.9): EngineLine {
  return {
    text,
    confidence: conf,
    row,
    box: row === null ? null : { left: 10, top: row * 30, right: 400, bottom: row * 30 + 20 },
  }
}

function lineAt(text: string, left: number, top: number, row: number | null = null): EngineLine {
  return { text, confidence: 0.9, row, box: { left, top, right: left + 120, bottom: top + 16 } }
}

const PARTS: MetaItem[] = [
  { id: 'bumper', th: 'กันชน', en: 'Bumper' },
  { id: 'battery', th: 'แบตเตอรี่', en: 'Battery pack' },
  { id: 'windshield', th: 'กระจกหน้า', en: 'Windshield' },
  { id: 'other', th: 'อะไหล่อื่น ๆ', en: 'Other part' },
]

describe('groupLinesIntoRows', () => {
  it('groups lines sharing a row hint, ordered left to right', () => {
    const groups = groupLinesIntoRows([
      { ...line('B', 0), box: { left: 200, top: 0, right: 300, bottom: 20 } },
      { ...line('A', 0), box: { left: 10, top: 0, right: 100, bottom: 20 } },
      line('C', 1),
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0].lines.map((l) => l.text)).toEqual(['A', 'B'])
    expect(groups[1].lines.map((l) => l.text)).toEqual(['C'])
  })

  it('clusters un-hinted lines by vertical overlap', () => {
    const groups = groupLinesIntoRows([
      lineAt('same top A', 10, 100),
      lineAt('same top B', 200, 104),
      lineAt('next row', 10, 200),
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0].lines.map((l) => l.text)).toEqual(['same top A', 'same top B'])
    expect(groups[1].lines.map((l) => l.text)).toEqual(['next row'])
  })

  it('keeps boxed lines without hints as singletons at the end', () => {
    const groups = groupLinesIntoRows([
      { text: 'hinted', confidence: 1, row: 0, box: { left: 0, top: 0, right: 100, bottom: 20 } },
      { text: 'free', confidence: 1, row: null, box: { left: 0, top: 400, right: 100, bottom: 420 } },
    ])
    expect(groups).toHaveLength(2)
    expect(groups[1].lines[0].text).toBe('free')
  })
})

describe('matchPartId', () => {
  it('matches English and Thai labels', () => {
    expect(matchPartId('front Bumper replac', PARTS)).toBe('bumper')
    expect(matchPartId('เปลี่ยนกันชนหน้า', PARTS)).toBe('bumper')
    expect(matchPartId('battery pack 12v', PARTS)).toBe('battery')
  })

  it('never matches the "other" id and returns null on no match', () => {
    expect(matchPartId('สายไฟฟ้าเครื่องยนต์', PARTS)).toBeNull()
  })
})

describe('parseOcrPage — row building', () => {
  it('builds a row with sku, matched part, and NEVER auto-fills actual dates', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          { ...line('TP-4512 กันชนหน้า', 0), box: { left: 10, top: 0, right: 300, bottom: 20 } },
          { ...line('วันที่สั่ง 15/03/2568 ของมาถึง 20/03/2568', 0), box: { left: 310, top: 0, right: 620, bottom: 20 } },
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows[0]
    expect(row.sku).toBe('TP-4512')
    expect(row.partId).toBe('bumper')
    // Even keyword-classified non-estimated dates stay suggestions — actual
    // fields are user-transcribed only.
    expect(row.orderedDate).toBe('')
    expect(row.arrivedDate).toBe('')
    expect(row.suggestions.map((s) => s.iso)).toEqual(['2025-03-15', '2025-03-20'])
    expect(row.suggestions.map((s) => s.kind)).toEqual(['ordered', 'arrived'])
    expect(row.include).toBe(true)
  })

  it('defaults unmatched parts to "other" with the description as partOther', () => {
    const outcome = parseOcrPage({ lines: [line('สายไฟเครื่องยนต์ 1 ชิ้น', 0)] }, PARTS)
    const row = outcome.rows[0]
    expect(row.partId).toBe('other')
    expect(row.partOther).toContain('สายไฟเครื่องยนต์')
  })

  it('never applies estimated or unknown-role dates — they stay as suggestions', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          // 'ประมาณ' marks the first date estimated; the last has no role keyword.
          line('กันชน ประมาณ 20/03/2568', 0),
          line('กันชน 15/03/2025 25/03/2025', 1),
        ],
      },
      PARTS,
    )
    const [estimated, unclassified] = outcome.rows
    expect(estimated.orderedDate).toBe('')
    expect(estimated.arrivedDate).toBe('')
    expect(estimated.suggestions[0]).toMatchObject({ iso: '2025-03-20', estimated: true })
    expect(unclassified.orderedDate).toBe('')
    expect(unclassified.arrivedDate).toBe('')
    expect(unclassified.suggestions.map((s) => s.iso)).toEqual(['2025-03-15', '2025-03-25'])
    expect(unclassified.suggestions.every((s) => s.estimated === false)).toBe(true)
  })

  it('drops VIN-like and tracking-number tokens entirely (never stores, never suggests)', () => {
    const outcome = parseOcrPage(
      { lines: [line('5YJ3E1EA7KF317642 กันชน 1Z999AA10123456784', 0)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].sku).toBe('')
    expect(outcome.rows[0].description).not.toContain('5YJ3E1EA7KF317642')
    expect(outcome.rows[0].description).not.toContain('1Z999AA10123456784')
  })

  it('skips totals/VAT/signature noise rows', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line('ยอดรวมทั้งสิ้น 1,500 บาท', 0),
          line('VAT 7% 105', 1),
          line('ลงชื่อ ผู้รับเงิน', 2),
          line('TP-4512 กันชนหน้า', 3),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.skipped).toBe(3)
  })

  it('skips exact duplicate rows', () => {
    const outcome = parseOcrPage(
      { lines: [line('TP-4512 กันชน 15/03/2025', 0), line('TP-4512 กันชน 15/03/2025', 1)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.skipped).toBe(1)
  })

  it('respects the 20-row cap and reports truncated/skipped counts', () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS + 5 }, (_, i) =>
      line(`SKU-${1000 + i} อะไหล่ ${i}`, i),
    )
    const outcome = parseOcrPage({ lines }, PARTS)
    expect(outcome.rows).toHaveLength(MAX_IMPORT_ROWS)
    expect(outcome.truncated).toBe(5)
    expect(outcome.skipped).toBe(0)
  })

  it('carries the minimum line confidence of the source row', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          { ...line('TP-4512', 0), confidence: 0.95 },
          { ...line('กันชนหน้า', 0), confidence: 0.4 },
        ],
      },
      PARTS,
    )
    expect(outcome.rows[0].confidence).toBe(0.4)
  })

  it('sets include=false for description-only rows (review-first, unticked by default)', () => {
    const outcome = parseOcrPage({ lines: [line('อะไหล่รอเปิดคำสั่งซื้อจากผู้ขาย', 0)] }, PARTS)
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].include).toBe(false)
  })
})

describe('parseOcrPage — regressions (independent review findings)', () => {
  it('scrubs labelled VIN/tracking ("VIN:…", "Tracking:…") out of descriptions', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line('AB-123 กันชน VIN:5YJ3E1EA7KF317642', 0),
          line('XY-9 กันชน Tracking:123456789012', 1),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(2)
    for (const row of outcome.rows) {
      expect(row.description).not.toMatch(/5YJ3E1|123456789012/i)
      expect(row.sku).not.toMatch(/5YJ3E1|123456789012/i)
    }
    expect(outcome.rows[0].sku).toBe('AB-123')
  })

  it('drops VIN fragments split across word boundaries (grouped run)', () => {
    const outcome = parseOcrPage(
      { lines: [line('5YJ 3E1 EA7 KF3 17642 กันชน 15/03/2025', 0)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows[0]
    // No fragment may become the SKU or survive in the description.
    expect(row.sku).toBe('')
    expect(row.description).toBe('กันชน')
    // The date is still recognized — as a suggestion, never an actual.
    expect(row.suggestions.map((s) => s.iso)).toEqual(['2025-03-15'])
  })

  it('marks suffix/wrapped estimate labels estimated and keeps them out of descriptions', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line('arrived 15/03/2025 (Estimated)', 0),
          line('delivery scheduled for 20/04/2025', 1),
          line('กันชน 17/03/2025 Estimated', 2),
        ],
      },
      PARTS,
    )
    const [suffix, scheduled, wrapped] = outcome.rows
    for (const row of [suffix, scheduled, wrapped]) {
      expect(row.orderedDate).toBe('')
      expect(row.arrivedDate).toBe('')
      expect(row.suggestions).toHaveLength(1)
      expect(row.suggestions[0].estimated).toBe(true)
      expect(row.description).not.toMatch(/estimated|scheduled/i)
    }
    expect(suffix.suggestions[0].kind).toBe('arrived')
    expect(scheduled.suggestions[0].kind).toBe('arrived')
  })

  it('parses EN month dates after a label word (no bogus "ordered 15" hit)', () => {
    const outcome = parseOcrPage({ lines: [line('ordered 15 Mar 2025 กันชน', 0)] }, PARTS)
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows[0]
    expect(row.suggestions).toHaveLength(1)
    expect(row.suggestions[0]).toMatchObject({
      iso: '2025-03-15',
      rawText: '15 Mar 2025',
      kind: 'ordered',
    })
    expect(row.suggestions.every((s) => s.iso !== null)).toBe(true)
  })

  it('keeps the real sample row whose name contains ตัวอักษร (Tesla lettering badge)', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line(
            '1694512-00-E ตราตัวอักษรเทสลาด้านหลัง – คาร์บอน แบล็ด 0/1 Processing THB1,066.00 (Estimated) 17 Nov 2026',
            0,
          ),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.skipped).toBe(0)
    const row = outcome.rows[0]
    expect(row.sku).toBe('1694512-00-E')
    expect(row.partOther).toContain('ตราตัวอักษรเทสลา')
    // Estimate label scrubbed from the description; date stays a suggestion.
    expect(row.description).not.toMatch(/estimated/i)
    expect(row.suggestions).toEqual([
      { kind: 'unknown', iso: '2026-11-17', rawText: '17 Nov 2026', estimated: true },
    ])
    expect(row.orderedDate).toBe('')
    expect(row.arrivedDate).toBe('')
  })

  it('never lets date text become the SKU', () => {
    const outcome = parseOcrPage(
      { lines: [line('กันชน สั่ง 15/03/2025 มาถึง 20/03/2025', 0)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows[0]
    expect(row.sku).toBe('')
    expect(row.partId).toBe('bumper')
    expect(row.description).toContain('กันชน')
    expect(row.description).not.toMatch(/\d/)
    expect(row.suggestions.map((s) => s.iso)).toEqual(['2025-03-15', '2025-03-20'])
    expect(row.suggestions.map((s) => s.kind)).toEqual(['ordered', 'arrived'])
  })

  it('keeps rows that differ only in their date suggestions (no evidence-destroying dedupe)', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line('TP-4512 กันชน (Estimated) 24 Nov 2026', 0),
          line('TP-4512 กันชน (Estimated) 17 Nov 2026', 1),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(2)
    expect(outcome.rows[0].suggestions[0].rawText).toBe('24 Nov 2026')
    expect(outcome.rows[1].suggestions[0].rawText).toBe('17 Nov 2026')
  })

  it('prioritizes include-worthy rows over chatter rows when the cap fills (overflow preserved)', () => {
    // 2 description-only chatter rows FIRST in reading order, then
    // MAX_IMPORT_ROWS valid SKU rows — the valid rows must all survive.
    const lines = [
      line('อะไหล่รอเปิดคำสั่งซื้อจากผู้ขาย', 0),
      line('รอตรวจสอบสถานะการส่งของ', 1),
      ...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => line(`SKU-${1000 + i} อะไหล่ ${i}`, i + 2)),
    ]
    const outcome = parseOcrPage({ lines }, PARTS)
    expect(outcome.rows).toHaveLength(MAX_IMPORT_ROWS)
    expect(outcome.rows.every((r) => r.sku.startsWith('SKU-'))).toBe(true)
    expect(outcome.truncated).toBe(2)
  })

  it('never auto-places prices/quantities/status into saved fields without a header (fail-safe)', () => {
    // No recognizable header anywhere — the token guards must still keep the
    // table scaffold out of partSku/partDescription.
    const outcome = parseOcrPage(
      {
        lines: [
          line('TP-7710 ชุดท่อไอเสีย 0/2', 0),
          line('Processing', 1),
          line('THB12,345.67', 2),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].sku).toBe('TP-7710')
    expect(outcome.rows[0].description).toBe('ชุดท่อไอเสีย')
    expect(outcome.rows[0].include).toBe(true)
    // The bare price/status lines produce no rows at all.
    expect(outcome.skipped).toBe(2)
  })

  it('keeps price-shaped tokens out of the SKU when a headerless cell could look like one', () => {
    const outcome = parseOcrPage({ lines: [line('THB8200000 กันชน', 0)] }, PARTS)
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].sku).toBe('')
    expect(outcome.rows[0].description).toBe('กันชน')
  })

  it('rejects the SPLIT currency cell "THB 2000000 กันชน" as a SKU (review regression)', () => {
    // OCR splits the currency prefix from the digits into two tokens; the
    // bare digit run must not become a numeric partSku, and the bare "THB"
    // label must not survive in the description either.
    const outcome = parseOcrPage({ lines: [line('THB 2000000 กันชน', 0)] }, PARTS)
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].sku).toBe('')
    expect(outcome.rows[0].description).toBe('กันชน')
    expect(outcome.rows[0].partId).toBe('bumper')
  })

  it('scrubs a SLASH-fragmented labelled VIN out of the description (review regression)', () => {
    // Exact review finding: 'TP-4512 กันชน VIN: 5YJ/ 3E1/ EA7/ KF3/17642' —
    // every VIN fragment (and the VIN: label) must be dropped while the
    // legitimate part number and Thai name survive.
    const outcome = parseOcrPage(
      { lines: [line('TP-4512 กันชน VIN: 5YJ/ 3E1/ EA7/ KF3/17642', 0)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows[0]
    expect(row.sku).toBe('TP-4512')
    expect(row.description).toBe('กันชน')
    expect(row.partId).toBe('bumper')
    expect(row.include).toBe(true)
  })

  it('preserves legitimate English prose and its SKU ("ABC123 Front bumper assembly")', () => {
    // Review regression: sensitiveRunTokens used to join the whole line into
    // a VIN-shaped string and drop every token.
    const outcome = parseOcrPage(
      { lines: [line('ABC123 Front bumper assembly', 0)] },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].sku).toBe('ABC123')
    expect(outcome.rows[0].description).toBe('Front bumper assembly')
  })

  it('merges the estimated flag when identical duplicate rows disagree on it (no lost evidence)', () => {
    // Same SKU/description/date text; only one occurrence carries the
    // "(Estimated)" marker. Dedupe collapses them but the kept row must end
    // up estimated=true — dropping the flag would invite transcribing a
    // guess as a fact.
    const outcome = parseOcrPage(
      {
        lines: [
          line('TP-4512 กันชน 24 Nov 2026', 0),
          line('TP-4512 กันชน (Estimated) 24 Nov 2026', 1),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.skipped).toBe(1)
    expect(outcome.rows[0].suggestions).toEqual([
      { kind: 'unknown', iso: '2026-11-24', rawText: '24 Nov 2026', estimated: true },
    ])
  })

  it('keeps estimated=false when neither duplicate carries an estimate marker', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          line('TP-4512 กันชน 24 Nov 2026', 0),
          line('TP-4512 กันชน 24 Nov 2026', 1),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    expect(outcome.rows[0].suggestions[0].estimated).toBe(false)
  })

  it('end-to-end: parsed row from the slash-VIN sample would pass the worker scan', () => {
    // The parser's output for the issue's line must contain no identifier
    // material the server would reject — assert the exact saved fields.
    const outcome = parseOcrPage(
      { lines: [line('TP-4512 กันชน VIN: 5YJ/ 3E1/ EA7/ KF3/17642', 0)] },
      PARTS,
    )
    const row = outcome.rows[0]
    expect(row.sku).toBe('TP-4512')
    expect(row.description).not.toMatch(/5YJ|3E1|EA7|KF3|17642/i)
    expect(row.partOther).not.toMatch(/5YJ|3E1|EA7|KF3|17642/i)
  })

  it('maps header columns and keeps qty/status/price/date cells out of saved fields by position', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          lineAt('Part No', 10, 0),
          lineAt('Part Description', 110, 0),
          lineAt('Shipment Status', 540, 0),
          lineAt('Price', 680, 0),
          lineAt('Delivery Date', 1000, 0),
          lineAt('TP-9001', 10, 30),
          lineAt('กันชนหน้าหลัง', 110, 30),
          lineAt('Processing', 540, 30),
          lineAt('THB4,500.00', 680, 30),
          lineAt('17 Nov 2026', 1000, 30),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows.find((r) => r.sku === 'TP-9001')!
    expect(row).toBeDefined()
    expect(row.description).toBe('กันชนหน้าหลัง')
    expect(row.partId).toBe('bumper')
    expect(row.orderedDate).toBe('')
    expect(row.arrivedDate).toBe('')
    // The date cell stays display-only evidence, unflagged without a marker.
    expect(row.suggestions).toEqual([
      { kind: 'unknown', iso: '2026-11-17', rawText: '17 Nov 2026', estimated: false },
    ])
    // The table header feeds the column map (see the by-position assertions
    // above) and is then dropped as noise — it is never offered as a row.
    expect(outcome.rows.some((r) => r.description.startsWith('Part'))).toBe(false)
    expect(outcome.skipped).toBeGreaterThan(0)
  })

  it('flags a wrapped estimate-only line onto the nearest row above (conservative)', () => {
    const outcome = parseOcrPage(
      {
        lines: [
          lineAt('TP-9001 กันชน 17 Nov 2026', 10, 0),
          lineAt('(Estimated)', 10, 40),
          // A second, distant row must NOT be flagged by the same marker.
          lineAt('TP-9002 แบตเตอรี่ 20 Dec 2026', 10, 400),
        ],
      },
      PARTS,
    )
    expect(outcome.rows).toHaveLength(2)
    expect(outcome.rows[0].suggestions[0]).toMatchObject({ iso: '2026-11-17', estimated: true })
    expect(outcome.rows[1].suggestions[0]).toMatchObject({ iso: '2026-12-20', estimated: false })
    // The wrapped marker itself is no phantom row.
    expect(outcome.skipped).toBe(1)
  })

  it('fails safe when a description cell sits under an excluded column position', () => {
    // Header present, but OCR put the description text at the price column's
    // x-position: the cell is dropped from saved fields (position wins), the
    // row still goes to review with its SKU — never a price in a saved field.
    const outcome = parseOcrPage(
      {
        lines: [
          lineAt('Part No', 10, 0),
          lineAt('Part Description', 110, 0),
          lineAt('Price', 680, 0),
          lineAt('TP-9001', 10, 30),
          lineAt('กันชนหน้า', 690, 30),
        ],
      },
      PARTS,
    )
    // One data row; the header is noise, not a review row.
    expect(outcome.rows).toHaveLength(1)
    const row = outcome.rows.find((r) => r.sku === 'TP-9001')!
    expect(row).toBeDefined()
    expect(row.description).not.toContain('กันชนหน้า')
    for (const token of row.description.split(/\s+/)) {
      expect(isPriceOrQtyToken(token)).toBe(false)
    }
    // The misplaced cell survives nowhere else either — no price/qty/status
    // value ever reached any saved field.
    for (const r of outcome.rows) {
      expect(isPriceOrQtyToken(r.sku)).toBe(false)
    }
  })
})
