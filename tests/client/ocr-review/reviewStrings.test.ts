/**
 * OCR review UI strings tests — the bilingual prose layer extracted from
 * OcrImportPanel (reviewStrings.ts): row issue reasons, error
 * classification (primary message ALWAYS in the selected language, raw
 * engine text demoted to detail), and the determinate progress percent.
 *
 * Tags: tests, ocr-review, i18n, errors, progress
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/reviewStrings.ts,
 *          src/client/components/OcrImportPanel.tsx,
 *          src/client/ocr-review/types.ts (RowIssueCode)
 */

import { describe, expect, it } from 'vitest'
import {
  describeOcrError,
  ISSUE_STRINGS,
  noRowsNotice,
  progressPercent,
} from '../../../src/client/ocr-review/reviewStrings'
import { EngineUnavailableError } from '../../../src/client/ocr-review/engine'
import type { RowIssueCode } from '../../../src/client/ocr-review/types'

const ALL_CODES: RowIssueCode[] = [
  'missing_part',
  'sensitive_sku',
  'arrival_before_order',
  'future_date',
  'duplicate',
]

describe('ISSUE_STRINGS', () => {
  it('covers every RowIssueCode in both languages', () => {
    expect(Object.keys(ISSUE_STRINGS).sort()).toEqual([...ALL_CODES].sort())
    for (const code of ALL_CODES) {
      expect(ISSUE_STRINGS[code].th.trim()).not.toBe('')
      expect(ISSUE_STRINGS[code].en.trim()).not.toBe('')
    }
  })

  it('keeps Thai and English distinct (not one language duplicated)', () => {
    for (const code of ALL_CODES) {
      expect(ISSUE_STRINGS[code].th).not.toBe(ISSUE_STRINGS[code].en)
    }
  })
})

describe('describeOcrError', () => {
  it('maps EngineUnavailableError to the engine-not-installed notice, no detail', () => {
    const d = describeOcrError(new EngineUnavailableError('createOcrEngine threw'))
    expect(d.en).toMatch(/OCR engine module is not installed/)
    expect(d.th).toMatch(/โมดูล OCR/)
    expect(d.detail).toBeNull()
  })

  it('classifies model/asset failures with the raw message as muted detail', () => {
    const d = describeOcrError(new Error('Failed to fetch rec.onnx model'))
    expect(d.en).toMatch(/Could not load the OCR files/)
    expect(d.th).toMatch(/โหลดไฟล์ OCR ไม่สำเร็จ/)
    expect(d.detail).toBe('Failed to fetch rec.onnx model')
  })

  it('classifies wasm/runtime failures as model-load failures too', () => {
    const d = describeOcrError(new Error('wasm runtime aborted'))
    expect(d.en).toMatch(/Could not load the OCR files/)
  })

  it('classifies worker failures', () => {
    const d = describeOcrError(new Error('OCR worker script failed to start'))
    expect(d.en).toMatch(/OCR engine hit an error/)
    expect(d.detail).toBe('OCR worker script failed to start')
  })

  it('classifies unexpected-output-shape errors (normalizePage null path)', () => {
    const d = describeOcrError(new Error('unexpected OCR output shape'))
    expect(d.en).toMatch(/not in the expected shape/)
    expect(d.th).toMatch(/ไม่อยู่ในรูปแบบที่คาดไว้/)
  })

  it('falls back to the generic read-failure message for anything else', () => {
    const generic = describeOcrError(new Error('weird'))
    expect(generic.en).toMatch(/Could not read the document/)
    expect(generic.th).toMatch(/อ่านเอกสารไม่สำเร็จ/)

    // Empty/blank messages carry no detail line.
    expect(describeOcrError(new Error('')).detail).toBeNull()
    expect(describeOcrError(new Error('   ')).detail).toBeNull()
    expect(describeOcrError(undefined).detail).toBeNull()
  })

  it('stringifies non-Error throws into the detail line', () => {
    const d = describeOcrError('plain string failure')
    expect(d.en).toMatch(/Could not read the document/)
    expect(d.detail).toBe('plain string failure')
  })

  it('never surfaces the raw technical text as the primary message', () => {
    const d = describeOcrError(new Error('onnxruntimeValidationError: input dims'))
    expect(d.th).not.toContain('onnxruntime')
    expect(d.en).not.toContain('onnxruntime')
    expect(d.detail).toContain('onnxruntime')
  })
})

describe('noRowsNotice', () => {
  it('is a bilingual outcome notice, not an error', () => {
    expect(noRowsNotice().th).toMatch(/ไม่พบรายการอะไหล่/)
    expect(noRowsNotice().en).toMatch(/No part rows found/)
  })
})

describe('progressPercent', () => {
  it('rounds the models-download fraction to 0..100', () => {
    expect(progressPercent({ stage: 'models', loaded: 5_000_000, total: 15_700_000 })).toBe(32)
    expect(progressPercent({ stage: 'models', loaded: 0, total: 15_700_000 })).toBe(0)
    expect(progressPercent({ stage: 'models', loaded: 15_700_000, total: 15_700_000 })).toBe(100)
  })

  it('clamps worker-supplied numbers defensively', () => {
    expect(progressPercent({ stage: 'models', loaded: 99_999_999, total: 100 })).toBe(100)
    expect(progressPercent({ stage: 'models', loaded: -5, total: 100 })).toBe(0)
    expect(progressPercent({ stage: 'models', loaded: 0, total: 0 })).toBeNull()
  })

  it('returns null for stages without a measurable fraction', () => {
    expect(progressPercent({ stage: 'working' })).toBeNull()
    expect(progressPercent({ stage: 'ready' })).toBeNull()
  })
})
