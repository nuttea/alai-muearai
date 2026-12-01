/**
 * Date extraction tests — formats Thai repair documents use, Buddhist Era
 * conversion, estimate detection and ordered/arrived role classification.
 *
 * The critical invariant: estimated, unparseable and unknown-role hits never
 * auto-apply to actual claim dates (the parser and review UI enforce it).
 *
 * Tags: tests, ocr-review, dates, thai-locale
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/dateHits.ts, src/client/ocr-review/parse.ts
 */

import { describe, expect, it } from 'vitest'
import { extractDateHits } from '../../../src/client/ocr-review/dateHits'

describe('extractDateHits — formats', () => {
  it('parses ISO yyyy-mm-dd', () => {
    expect(extractDateHits('ordered 2025-03-15')).toEqual([
      { iso: '2025-03-15', rawText: '2025-03-15', kind: 'ordered', estimated: false },
    ])
  })

  it('parses day-first dd/mm/yyyy and dd.mm.yy', () => {
    expect(extractDateHits('15/03/2025')[0].iso).toBe('2025-03-15')
    expect(extractDateHits('15.03.25')[0].iso).toBe('2025-03-15')
    expect(extractDateHits('สั่ง 15-03-2568')[0].iso).toBe('2025-03-15')
  })

  it('converts Buddhist Era years (2568 → 2025)', () => {
    expect(extractDateHits('20/03/2568')[0].iso).toBe('2025-03-20')
    expect(extractDateHits('20 มี.ค. 2568')[0].iso).toBe('2025-03-20')
  })

  it('parses Thai month names (abbreviated and full)', () => {
    expect(extractDateHits('15 มี.ค. 2568')[0].iso).toBe('2025-03-15')
    expect(extractDateHits('15 มีนาคม 2568')[0].iso).toBe('2025-03-15')
  })

  it('parses English months in both orders', () => {
    expect(extractDateHits('15 Mar 2025')[0].iso).toBe('2025-03-15')
    expect(extractDateHits('March 15, 2025')[0].iso).toBe('2025-03-15')
  })

  it('parses EN month dates AFTER a label word without a bogus "ordered 15" hit (review regression)', () => {
    const hits = extractDateHits('ordered 15 Mar 2025')
    expect(hits).toEqual([
      { iso: '2025-03-15', rawText: '15 Mar 2025', kind: 'ordered', estimated: false },
    ])
  })

  it('ignores non-month words between a number and a date-like tail', () => {
    // "shipped 5 boxes" must not produce a hit; label words are never months.
    expect(extractDateHits('shipped 5 boxes yesterday')).toEqual([])
  })

  it('marks date text without a year as unparseable (iso null)', () => {
    const hits = extractDateHits('ส่งของ 15 มี.ค.')
    expect(hits).toHaveLength(1)
    expect(hits[0].iso).toBeNull()
  })

  it('rejects impossible dates as unparseable', () => {
    expect(extractDateHits('2025-02-30')[0].iso).toBeNull()
    expect(extractDateHits('32/13/2025')[0].iso).toBeNull()
  })

  it('returns nothing for text without dates', () => {
    expect(extractDateHits('กันชนหน้า หนึ่งชิ้น')).toEqual([])
  })
})

describe('extractDateHits — estimation markers', () => {
  it('flags Thai estimate markers', () => {
    expect(extractDateHits('ประมาณ 20/03/2568')[0].estimated).toBe(true)
    expect(extractDateHits('คาดว่าจะได้ของ 20/03/2568')[0].estimated).toBe(true)
  })

  it('flags latin markers and tildes', () => {
    expect(extractDateHits('est. 20/03/2025')[0].estimated).toBe(true)
    expect(extractDateHits('expected 20 Mar 2025')[0].estimated).toBe(true)
    expect(extractDateHits('~20/03/2025')[0].estimated).toBe(true)
  })

  it('flags estimate labels AFTER the date — suffix and wrapped (review regression)', () => {
    expect(extractDateHits('arrived 15/03/2025 (Estimated)')[0].estimated).toBe(true)
    expect(extractDateHits('มาถึง 20/03/2025 Estimated')[0].estimated).toBe(true)
    expect(extractDateHits('17 Nov 2026 (Estimated)')[0].estimated).toBe(true)
  })

  it('flags scheduled/due-style estimates ("delivery scheduled for …") (review regression)', () => {
    const hit = extractDateHits('delivery scheduled for 20/04/2025')[0]
    expect(hit.estimated).toBe(true)
    expect(hit.kind).toBe('arrived')
    expect(extractDateHits('กำหนดส่ง 20/03/2568')[0].estimated).toBe(true)
  })

  it('does not flag plain actual dates', () => {
    expect(extractDateHits('15/03/2025')[0].estimated).toBe(false)
    expect(extractDateHits('ของมาถึง 20/03/2568 แล้ว')[0].estimated).toBe(false)
  })

  it('does not let subwords fire latin markers (eta in "retail", est in "latest")', () => {
    expect(extractDateHits('retail price 15/03/2025')[0].estimated).toBe(false)
    expect(extractDateHits('latest update 15/03/2025')[0].estimated).toBe(false)
  })
})

describe('extractDateHits — role classification (before-context only)', () => {
  it('classifies ordered from a preceding สั่ง keyword', () => {
    expect(extractDateHits('วันที่สั่ง 15/03/2025')[0].kind).toBe('ordered')
    expect(extractDateHits('order date 15/03/2025')[0].kind).toBe('ordered')
  })

  it('classifies arrived from a preceding มาถึง keyword', () => {
    expect(extractDateHits('ของมาถึง 20/03/2568')[0].kind).toBe('arrived')
    expect(extractDateHits('ได้ของ 20/03/2568')[0].kind).toBe('arrived')
    expect(extractDateHits('received 20/03/2025')[0].kind).toBe('arrived')
  })

  it('never lets the NEXT date label leak backwards', () => {
    // First date is followed by "มาถึง" — it must stay 'ordered', not 'arrived'.
    const hits = extractDateHits('สั่ง 15/03/2025 มาถึง 20/03/2025')
    expect(hits[0].kind).toBe('ordered')
    expect(hits[1].kind).toBe('arrived')
  })

  it('returns unknown when no keyword is present (never guesses)', () => {
    expect(extractDateHits('15/03/2025 20/03/2025').every((h) => h.kind === 'unknown')).toBe(true)
  })
})

describe('extractDateHits - separator slips on real Tesla claim rows', () => {
  it('accepts a period where a comma belongs ("Dec 8. 2026" from a repair order)', () => {
    // The browser reads the delivery cell of a real Tesla Repair Order as
    // "Dec 8. 2026 (Estimstd)": the day is right, only the comma slipped.
    expect(extractDateHits('THB35,735.00 Dec 8. 2026 (Estimstd)')).toEqual([
      { iso: '2026-12-08', rawText: 'Dec 8. 2026', kind: 'unknown', estimated: true },
    ])
  })

  it('still refuses a misread day rather than offering a wrong date', () => {
    // "Dec.6, 2026" is that cell with the DAY misread (8 -> 6): no whitespace
    // after the month, so the strict rule yields nothing to tap.
    expect(extractDateHits('Dec.6, 2026 (Estimated)')).toEqual([])
    // A garbled month ("De\u0E50", a Thai digit standing in for "c") is never a date.
    expect(extractDateHits('De\u0E50 1, 2026 (Estmated)')).toEqual([])
  })
})
