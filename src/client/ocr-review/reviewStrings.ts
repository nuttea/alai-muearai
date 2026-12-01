/**
 * Bilingual UI strings for the OCR review panel — pure functions/data, no
 * React, no DOM, unit-testable without a browser.
 *
 * Everything the review cards render as prose (row issue reasons, engine
 * failures) is classified HERE so the panel can always show the message in
 * the user's selected language. Raw technical error text is carried as a
 * secondary `detail` (rendered muted, lang="en") — never as the primary
 * message, which stays in the active language.
 *
 * Tags: ocr-review, i18n, strings, errors
 * Model: glm-5.3-flash
 * Related: src/client/components/OcrImportPanel.tsx,
 *          src/client/ocr-review/engine.ts (describeProgress/EngineUnavailableError),
 *          src/client/ocr-review/types.ts (RowIssueCode)
 */

import { EngineUnavailableError } from './engine'
import type { OcrProgress } from '../ocr'
import type { RowIssueCode } from './types'

/** Why a review row is blocked, in both languages. */
export const ISSUE_STRINGS: Record<RowIssueCode, { th: string; en: string }> = {
  missing_part: {
    th: 'ยังไม่ได้เลือกอะไหล่ / ระบุชื่อ',
    en: 'Pick a part or give it a name',
  },
  sensitive_sku: {
    th: 'รหัสนี้ดูเหมือนเลขตัวถัง (VIN) หรือเลขพัสดุ — ต้องลบออก',
    en: 'Looks like a VIN / tracking number — must be removed',
  },
  arrival_before_order: {
    th: 'วันมาถึงต้องไม่ก่อนวันสั่ง',
    en: 'Arrival date is before the order date',
  },
  future_date: {
    th: 'วันที่อยู่ในอนาคต',
    en: 'Date is in the future',
  },
  duplicate: {
    th: 'รายการซ้ำกับแถวอื่น',
    en: 'Duplicates another row',
  },
}

/** Engine/OCR failures, keyed by a coarse classification. */
const ERROR_STRINGS = {
  engineUnavailable: {
    th: 'ยังไม่พร้อมใช้: โมดูล OCR ยังไม่ถูกติดตั้งบนเครื่องนี้',
    en: 'Not ready yet: the OCR engine module is not installed on this device',
  },
  modelLoad: {
    th: 'โหลดไฟล์ OCR ไม่สำเร็จ — ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง',
    en: 'Could not load the OCR files — check your connection and try again',
  },
  workerFailed: {
    th: 'ตัวอ่านเอกสาร (OCR) เกิดข้อผิดพลาด — ลองอีกครั้ง',
    en: 'The OCR engine hit an error — try again',
  },
  badOutput: {
    th: 'ผลลัพธ์จาก OCR ไม่อยู่ในรูปแบบที่คาดไว้',
    en: 'OCR output was not in the expected shape',
  },
  noRows: {
    th: 'ไม่พบรายการอะไหล่ในเอกสาร — ลองภาพที่ชัดกว่านี้ หรือใส่ข้อมูลด้วยมือ',
    en: 'No part rows found — try a clearer image or enter parts manually',
  },
  readFailed: {
    th: 'อ่านเอกสารไม่สำเร็จ — ลองภาพอื่นหรือลองอีกครั้ง',
    en: 'Could not read the document — try another image or try again',
  },
} as const

function textOf(key: keyof typeof ERROR_STRINGS): { th: string; en: string } {
  return ERROR_STRINGS[key]
}

/**
 * Classify a recognition failure into a bilingual primary message plus an
 * optional technical detail (the raw error text — display-only, muted).
 * Never throws; unknown values degrade to the generic read-failure string.
 */
export function describeOcrError(err: unknown): {
  th: string
  en: string
  detail: string | null
} {
  if (err instanceof EngineUnavailableError) {
    return { ...textOf('engineUnavailable'), detail: null }
  }
  const raw = err instanceof Error ? err.message : err === undefined || err === null ? '' : String(err)
  const detail = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
  const lower = detail === null ? '' : detail.toLowerCase()
  if (
    lower.includes('model') ||
    lower.includes('onnx') ||
    lower.includes('wasm') ||
    lower.includes('fetch') ||
    lower.includes('network')
  ) {
    return { ...textOf('modelLoad'), detail }
  }
  if (lower.includes('worker') || lower.includes('script')) {
    return { ...textOf('workerFailed'), detail }
  }
  if (lower.includes('shape') || lower.includes('unexpected')) {
    return { ...textOf('badOutput'), detail }
  }
  return { ...textOf('readFailed'), detail }
}

/** The "nothing readable found" notice — an outcome, not an exception. */
export function noRowsNotice(): { th: string; en: string } {
  return { ...textOf('noRows') }
}

/**
 * Determinate percent (0..100) for the review panel's progress bar, or null
 * when the pipeline stage has no measurable fraction ('working'/'ready').
 * Clamped defensively — progress numbers come across the worker boundary.
 */
export function progressPercent(p: OcrProgress): number | null {
  if (p.stage !== 'models') return null
  const total = Math.max(0, p.total)
  if (total === 0) return null
  const loaded = Math.min(total, Math.max(0, p.loaded))
  return Math.min(100, Math.max(0, Math.round((loaded / total) * 100)))
}
