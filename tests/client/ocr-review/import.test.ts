/**
 * Import-merge tests — approved review rows → ClaimForm parts.
 *
 * Covers: row conversion (partOther XOR, private sku/description), blocking
 * issues (missing part, sensitive SKU, future dates, chronology, duplicates),
 * dedupe against existing form parts (edit-path idempotency) and the 20-part
 * cap. Estimated/unclear dates can never leak through here because they are
 * never placed on a row's actual date fields in the first place. The one
 * date a row may carry is the EXPECTED arrival (Tesla's estimate), set only
 * by the user's chip tap in the review panel — it rides along as data.
 *
 * Tags: tests, ocr-review, import, validation
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/import.ts, src/client/components/ClaimForm.tsx
 */

import { describe, expect, it } from 'vitest'
import {
  MAX_PARTS,
  mergeParts,
  remainingRows,
  rowIssues,
  rowToPart,
  validateRow,
} from '../../../src/client/ocr-review/import'
import type { ImportRowDraft, PartLike } from '../../../src/client/ocr-review/types'

const TODAY = '2025-04-01'

function row(overrides: Partial<ImportRowDraft> = {}): ImportRowDraft {
  return {
    rowId: 'r1',
    include: true,
    sku: 'TP-4512',
    description: 'กันชนหน้า',
    partId: 'bumper',
    partOther: '',
    orderedDate: '2025-03-15',
    arrivedDate: '2025-03-20',
    suggestions: [],
    confidence: 0.9,
    ...overrides,
  }
}

const existing: PartLike[] = [
  { partId: 'battery', partOther: '', partSku: 'BAT-9', partDescription: '', orderedDate: '2025-03-01', arrivedDate: '' },
]

describe('rowToPart', () => {
  it('converts a row, keeping partOther only for partId "other"', () => {
    expect(rowToPart(row())).toEqual({
      partId: 'bumper',
      partOther: '',
      partSku: 'TP-4512',
      partDescription: 'กันชนหน้า',
      orderedDate: '2025-03-15',
      arrivedDate: '2025-03-20',
      expectedArrivalDate: '',
    })
    const other = rowToPart(row({ partId: 'other', partOther: 'สายไฟเครื่องยนต์' }))
    expect(other.partOther).toBe('สายไฟเครื่องยนต์')
  })

  it("carries the row's expected arrival (Tesla's estimate) into the part", () => {
    const part = rowToPart(row({ expectedArrivalDate: '2026-12-08' }))
    expect(part.expectedArrivalDate).toBe('2026-12-08')
    // A row that never had the key reads as "no expected date", never undefined.
    const { expectedArrivalDate: _dropped, ...bare } = row()
    void _dropped
    expect(rowToPart(bare).expectedArrivalDate).toBe('')
  })
})

describe('mergeParts — expected arrival', () => {
  it('treats two otherwise-identical parts with different Tesla dates as distinct', () => {
    const a = row({ rowId: 'a', expectedArrivalDate: '2026-12-01' })
    const b = row({ rowId: 'b', expectedArrivalDate: '2026-12-15' })
    const outcome = mergeParts([], [a, b])
    expect(outcome.added).toHaveLength(2)
    expect(outcome.rejected).toBe(0)
  })

  it('flags two identical ticked rows as duplicates of each other — the user unticks one', () => {
    // Identical included rows are a BLOCKING issue shown on both cards, not
    // something the merge silently drops; nothing imports until one is off.
    const a = row({ rowId: 'a', expectedArrivalDate: '2026-12-01' })
    const b = row({ rowId: 'b', expectedArrivalDate: '2026-12-01' })
    expect(validateRow(a, [a, b], TODAY)).toContain('duplicate')
    expect(validateRow(b, [a, b], TODAY)).toContain('duplicate')
    expect(mergeParts([], [a, b]).added).toHaveLength(0)
  })

  it('rejects a row identical to a part already in the form, expected date included', () => {
    const inForm = rowToPart(row({ expectedArrivalDate: '2026-12-01' }))
    const same = mergeParts([inForm], [row({ expectedArrivalDate: '2026-12-01' })])
    expect(same.added).toHaveLength(0)
    expect(same.rejected).toBe(1)
    // A different Tesla date makes it a different part.
    const distinct = mergeParts([inForm], [row({ expectedArrivalDate: '2026-12-15' })])
    expect(distinct.added).toHaveLength(1)
    expect(distinct.rejected).toBe(0)
  })
})

describe('validateRow', () => {
  it('flags missing part selection', () => {
    expect(validateRow(row({ partId: '' }), [row({ partId: '' })], TODAY)).toContain('missing_part')
    expect(validateRow(row({ partId: 'other', partOther: '  ' }), [], TODAY)).toContain('missing_part')
  })

  it('flags VIN/tracking-looking SKUs as sensitive', () => {
    expect(validateRow(row({ sku: '5YJ3E1EA7KF317642' }), [], TODAY)).toContain('sensitive_sku')
    expect(validateRow(row({ sku: '1Z999AA10123456784' }), [], TODAY)).toContain('sensitive_sku')
    expect(validateRow(row({ sku: 'TP-4512' }), [], TODAY)).not.toContain('sensitive_sku')
  })

  it('flags future dates and arrival-before-order', () => {
    expect(validateRow(row({ orderedDate: '2025-05-01' }), [], TODAY)).toContain('future_date')
    expect(validateRow(row({ orderedDate: '2025-03-25', arrivedDate: '2025-03-20' }), [], TODAY)).toContain(
      'arrival_before_order',
    )
  })

  it('flags duplicates among included rows', () => {
    const a = row({ rowId: 'a' })
    const b = row({ rowId: 'b' })
    expect(validateRow(b, [a, b], TODAY)).toContain('duplicate')
  })
})

describe('mergeParts', () => {
  it('appends valid included rows to existing parts', () => {
    const outcome = mergeParts(existing, [
      row({ rowId: 'a' }),
      row({ rowId: 'b', include: false }),
    ])
    expect(outcome.added).toHaveLength(1)
    expect(outcome.added[0].partSku).toBe('TP-4512')
    expect(outcome.rejected).toBe(0)
  })

  it('rejects rows that duplicate existing form parts (edit-path idempotency)', () => {
    const twice = mergeParts(existing, [row()])
    const again = mergeParts([...existing, ...twice.added], [row()])
    expect(again.added).toHaveLength(0)
    expect(again.rejected).toBe(1)
  })

  it('skips rows with blocking issues (never imported)', () => {
    const outcome = mergeParts([], [
      row({ rowId: 'bad-date', arrivedDate: '2025-03-10', orderedDate: '2025-03-20' }),
      row({ rowId: 'bad-sku', sku: '5YJ3E1EA7KF317642' }),
      row({ rowId: 'ok' }),
    ])
    expect(outcome.added).toHaveLength(1)
    expect(outcome.added[0].partSku).toBe('TP-4512')
  })

  it('enforces the combined 20-part cap and reports rejects', () => {
    const full: PartLike[] = Array.from({ length: MAX_PARTS }, (_, i) => ({
      partId: 'other',
      partOther: `part ${i}`,
      partSku: '',
      partDescription: '',
      orderedDate: '',
      arrivedDate: '',
    }))
    const outcome = mergeParts(full, [row()])
    expect(outcome.added).toHaveLength(0)
    expect(outcome.rejected).toBe(1)
  })

  it('round-trips partSku and partDescription on edit (preserve)', () => {
    const stored: PartLike[] = [
      { partId: 'other', partOther: 'สายไฟ', partSku: 'W-77', partDescription: 'สายไฟชุดแรงสูง', orderedDate: '', arrivedDate: '' },
    ]
    const outcome = mergeParts(stored, [row()])
    expect(outcome.added).toHaveLength(1)
    expect(stored[0].partSku).toBe('W-77')
    expect(stored[0].partDescription).toBe('สายไฟชุดแรงสูง')
  })
})

describe('rowIssues — date invariants', () => {
  it('accepts a fully valid row with no issues', () => {
    const r = row()
    expect(rowIssues(r, [r], TODAY)).toEqual([])
  })
})

describe('partial import — acceptedRowIds / remainingRows (review regression)', () => {
  it('reports the rowIds that actually imported', () => {
    const outcome = mergeParts([], [
      row({ rowId: 'ok-1' }),
      row({ rowId: 'excluded', include: false }),
      row({ rowId: 'ok-2', sku: 'W-77', partId: 'other', partOther: 'สายไฟ' }),
    ])
    expect(outcome.acceptedRowIds).toEqual(['ok-1', 'ok-2'])
  })

  it('rows with blocking issues never appear in acceptedRowIds', () => {
    const outcome = mergeParts([], [
      row({ rowId: 'bad-sku', sku: '5YJ3E1EA7KF317642' }),
      row({ rowId: 'ok' }),
    ])
    expect(outcome.acceptedRowIds).toEqual(['ok'])
  })

  it('duplicate-of-form rows are rejected AND absent from acceptedRowIds', () => {
    const first = mergeParts(existing, [row()])
    expect(first.acceptedRowIds).toEqual(['r1'])
    const again = mergeParts([...existing, ...first.added], [row()])
    expect(again.added).toHaveLength(0)
    expect(again.rejected).toBe(1)
    expect(again.acceptedRowIds).toEqual([])
  })

  it('remainingRows keeps included-but-invalid rows so partial imports never clear them', () => {
    const rows = [
      row({ rowId: 'imported' }),
      row({ rowId: 'invalid', partId: '' }), // included, but missing part
      row({ rowId: 'unchecked', include: false }),
    ]
    const outcome = mergeParts([], rows.filter((r) => r.rowId !== 'invalid'))
    expect(outcome.acceptedRowIds).toEqual(['imported'])
    const remaining = remainingRows(rows, outcome.acceptedRowIds)
    expect(remaining.map((r) => r.rowId)).toEqual(['invalid'])
  })

  it('remainingRows is empty when every included row imported', () => {
    const rows = [row({ rowId: 'a' }), row({ rowId: 'b', include: false })]
    const outcome = mergeParts([], rows)
    expect(outcome.acceptedRowIds).toEqual(['a'])
    expect(remainingRows(rows, outcome.acceptedRowIds)).toEqual([])
  })

  it('imported rows carry empty OCR dates until the user types them (no auto actuals)', () => {
    // Rows parsed from OCR always arrive with empty actuals; even a "valid"
    // row cannot smuggle a date the user never entered.
    const r = row({ rowId: 'typed', orderedDate: '2025-03-15', arrivedDate: '2025-03-20' })
    const outcome = mergeParts([], [r])
    expect(outcome.added[0]).toMatchObject({ orderedDate: '2025-03-15', arrivedDate: '2025-03-20' })
    const untouched = mergeParts([], [row({ rowId: 'ocr', orderedDate: '', arrivedDate: '' })])
    expect(untouched.added[0]).toMatchObject({ orderedDate: '', arrivedDate: '' })
  })
})
