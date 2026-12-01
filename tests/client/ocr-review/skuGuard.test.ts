/**
 * SKU sensitivity guard tests — mirrors the worker's conservative rejection
 * (VIN-length strings, UPS 1Z… prefixes, 10+ digit tracking) so identity or
 * shipment numbers never reach the claim, client-side first.
 *
 * Tags: tests, ocr-review, sku, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/skuGuard.ts, src/worker/claims/schema.ts
 */

import { describe, expect, it } from 'vitest'
import { compactSku, looksSensitiveSku, sensitiveRunTokens } from '../../../src/client/ocr-review/skuGuard'

describe('looksSensitiveSku', () => {
  it('rejects 17-character VIN-like strings, even with I/O/Q', () => {
    expect(looksSensitiveSku('5YJ3E1EA7KF317642')).toBe(true)
    expect(looksSensitiveSku('5YJ3E1EA7IOQ17642')).toBe(true) // false-positive tolerated
  })

  it('rejects grouped VIN formats via separator stripping', () => {
    expect(looksSensitiveSku('5YJ 3E1 EA7 KF3 17642')).toBe(true)
    expect(looksSensitiveSku('5YJ-3E1-EA7-KF3-17642')).toBe(true)
  })

  it('rejects UPS 1Z tracking and long digit tracking numbers', () => {
    expect(looksSensitiveSku('1Z999AA10123456784')).toBe(true)
    expect(looksSensitiveSku('1234567890')).toBe(true)
    expect(looksSensitiveSku('1234 5678 90')).toBe(true)
  })

  it('sees through value labels ("VIN:…", "Tracking:…") — review regression', () => {
    expect(looksSensitiveSku('VIN:5YJ3E1EA7KF317642')).toBe(true)
    expect(looksSensitiveSku('vin 5YJ3E1EA7KF317642')).toBe(true)
    expect(looksSensitiveSku('Tracking:123456789012')).toBe(true)
    expect(looksSensitiveSku('track no. 1234567890')).toBe(true)
  })

  it('rejects embedded tracking digit runs inside longer tokens', () => {
    expect(looksSensitiveSku('REF:0012345678901')).toBe(true)
  })

  it('accepts ordinary generic part numbers', () => {
    expect(looksSensitiveSku('TP-4512')).toBe(false)
    expect(looksSensitiveSku('1495812-00-C')).toBe(false)
    expect(looksSensitiveSku('1694512-00-E')).toBe(false)
    expect(looksSensitiveSku('')).toBe(false)
  })

  it('accepts long single words (no digit content) — not VIN-shaped', () => {
    expect(looksSensitiveSku('Internationalization')).toBe(false)
  })
})

describe('compactSku', () => {
  it('uppercases and strips separators', () => {
    expect(compactSku('tp 4512-a')).toBe('TP4512A')
  })

  it('strips ALL punctuation so labelled values compact to the identifier (review regression)', () => {
    expect(compactSku('VIN:5YJ3E1EA7KF317642')).toBe('VIN5YJ3E1EA7KF317642')
    expect(compactSku('Tracking:123456789012')).toBe('TRACKING123456789012')
  })
})

describe('sensitiveRunTokens — VINs split across word boundaries', () => {
  it('flags every fragment of a word-split VIN run', () => {
    const tokens = ['5YJ', '3E1', 'EA7', 'KF3', '17642', 'กันชน', '15/03/2025']
    expect(sensitiveRunTokens(tokens)).toEqual(new Set([0, 1, 2, 3, 4]))
  })

  it('flags fragments of a word-split tracking run', () => {
    expect(sensitiveRunTokens(['1234', '5678', '9012'])).toEqual(new Set([0, 1, 2]))
  })

  it('does not flag ordinary words or the sample part numbers', () => {
    const tokens = ['BACKLIGHT', 'UPPER', 'PERIMETER', 'SEAL', '1694512-00-E', '0/1']
    expect(sensitiveRunTokens(tokens).size).toBe(0)
  })

  it('flags mixed letter+digit runs but not all-letter prose runs', () => {
    // 'BACKLIGHTUPPERPERIMETER' (letters only) is prose, not a VIN.
    expect(sensitiveRunTokens(['BACKLIGHT', 'UPPER', 'PERIMETER']).size).toBe(0)
    expect(sensitiveRunTokens(['A1B2', 'C3D4', 'E5F6', 'G7H8', 'I9J0']).size).toBe(5)
  })

  it('flags a SLASH-fragmented VIN run including its "VIN:" label (review regression)', () => {
    const tokens = ['VIN:', '5YJ/', '3E1/', 'EA7/', 'KF3/17642']
    expect(sensitiveRunTokens(tokens)).toEqual(new Set([0, 1, 2, 3, 4]))
  })

  it('flags a slash-fragmented VIN with interleaved prose broken by Thai/other separators', () => {
    // The กันชน token has no alnum core and must break the run, so the
    // legitimate "TP-4512" part number before it stays out of the blast radius.
    const tokens = ['TP-4512', 'กันชน', 'VIN:', '5YJ/', '3E1/', 'EA7/', 'KF3/17642']
    expect(sensitiveRunTokens(tokens)).toEqual(new Set([2, 3, 4, 5, 6]))
  })

  it('does NOT flag English prose after a part-number token (review regression)', () => {
    // "ABC123 Front bumper assembly" joins to a VIN-shaped 25-char string,
    // but its digits live in ONE token — prose must survive.
    expect(sensitiveRunTokens(['ABC123', 'Front', 'bumper', 'assembly'])).toEqual(new Set())
  })

  it('does not flag short prose whose join is below identifier length', () => {
    // "Model 3 bumper" compacts to 12 chars — under any identifier shape.
    expect(sensitiveRunTokens(['Model', '3', 'bumper'])).toEqual(new Set())
  })

  it('still flags prose if the compact join is EXACTLY a 17-char VIN', () => {
    // "WBA" + "5A7C51ED123456" is a whole VIN split at an arbitrary point;
    // all its digits sit in one fragment, yet the 17-char join is a VIN.
    expect(sensitiveRunTokens(['WBA', '5A7C51ED123456'])).toEqual(new Set([0, 1]))
  })

  it('does not flag long letter+digit sentences (length guard)', () => {
    // 32-char join with 3 digit-bearing words — prose inflated past any
    // identifier+label shape, so nothing may be flagged.
    expect(
      sensitiveRunTokens(['Model', '3', 'and', 'Model', 'Y', 'parts', 'ABC123', 'DEF456']).size,
    ).toBe(0)
  })

  it('does not flag a single full tracking token surrounded by prose (per-token guard handles it)', () => {
    // The number itself is dropped per-token downstream; the prose must stay.
    expect(sensitiveRunTokens(['Order', '1234567890', 'total'])).toEqual(new Set())
  })

  it('flags a tracking run fragmented across several digit tokens', () => {
    expect(sensitiveRunTokens(['7489', '9102', '8345'])).toEqual(new Set([0, 1, 2]))
    expect(sensitiveRunTokens(['EMS', '7489', '9102', '8345'])).toEqual(new Set([0, 1, 2, 3]))
  })
})
