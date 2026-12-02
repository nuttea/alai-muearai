/**
 * Bridge from the review UI to the OCR pipeline's engine
 * (src/client/ocr — owned by the pipeline agent; index.ts is its only
 * import surface for UI code).
 *
 * Integration shape (per coordination):
 *   const engine = createOcrEngine();          // spawned lazily, ON-DEVICE
 *   const page = await engine.recognize(file); // OcrPageResult, 100% local
 *
 * - The engine (Web Worker + ONNX models from this app's own origin) is
 *   created ON FIRST USE and cached as a singleton for the SPA session —
 *   by default available, not a hidden optional; nothing OCR-related is
 *   fetched until the user picks a document.
 * - OcrPageResult payloads are still passed through strict normalizers
 *   (normalizePage/normalizeLine/normalizeBox) before parsing, so a
 *   pipeline shape drift surfaces as a neutral error, never a misparse.
 *   Quad boxes ([TL,TR,BR,BL] corners) are converted to a simple rect for
 *   row grouping.
 * - PRIVACY: recognition never touches the network beyond fetching the
 *   app's own static model assets; the document Blob goes nowhere else and
 *   nothing is persisted — only user-approved parsed rows reach the claim.
 *
 * Tags: ocr-review, engine, bridge, privacy
 * Model: glm-5.3-flash
 * Related: src/client/ocr/index.ts, src/client/ocr/contract.ts,
 *          src/client/components/OcrImportPanel.tsx
 */

import { createOcrEngine, type OcrEngine, type OcrProgress } from '../ocr'
import type { EngineLine, EnginePage, EngineRect } from './types'

/** Raised when the engine cannot be created in this environment. */
export class EngineUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineUnavailableError'
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Normalize a `box` into a simple rect. Accepts the pipeline's quad
 * ([TL,TR,BR,BL] as [x,y] pairs — bounding box of the corners), flat
 * [x0,y0,x1,y1], or any of the common object shapes. null when unusable.
 */
export function normalizeBox(raw: unknown): EngineRect | null {
  if (typeof raw !== 'object' || raw === null) return null
  const b = raw as Record<string, unknown>

  // Pipeline quad: [[x,y] × 4 corners]
  if (
    Array.isArray(raw) &&
    raw.length === 4 &&
    raw.every((p) => Array.isArray(p) && p.length === 2 && p.every(isFiniteNumber))
  ) {
    const xs = (raw as number[][]).map((p) => p[0])
    const ys = (raw as number[][]).map((p) => p[1])
    return {
      left: Math.min(...xs),
      top: Math.min(...ys),
      right: Math.max(...xs),
      bottom: Math.max(...ys),
    }
  }

  if (
    isFiniteNumber(b.x0) && isFiniteNumber(b.y0) &&
    isFiniteNumber(b.x1) && isFiniteNumber(b.y1)
  ) {
    return { left: Math.min(b.x0, b.x1), top: Math.min(b.y0, b.y1), right: Math.max(b.x0, b.x1), bottom: Math.max(b.y0, b.y1) }
  }
  if (
    isFiniteNumber(b.left) && isFiniteNumber(b.top) &&
    isFiniteNumber(b.right) && isFiniteNumber(b.bottom)
  ) {
    return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
  }
  if (isFiniteNumber(b.x) && isFiniteNumber(b.y) && isFiniteNumber(b.width) && isFiniteNumber(b.height)) {
    return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height }
  }
  if (Array.isArray(raw) && raw.length === 4 && raw.every(isFiniteNumber)) {
    // Flat [x0, y0, x1, y1]
    const [x0, y0, x1, y1] = raw as number[]
    return { left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) }
  }
  return null
}

function normalizeConfidence(raw: unknown): number {
  if (!isFiniteNumber(raw)) return 0
  // Defensive: 0..100 scales (tesseract-style) are normalized to 0..1.
  const value = raw > 1 ? raw / 100 : raw
  return Math.max(0, Math.min(1, value))
}

function normalizeRowHint(raw: unknown): number | null {
  return isFiniteNumber(raw) && Number.isInteger(raw) && raw >= 0 ? raw : null
}

/** Normalize one raw pipeline line; null when the text itself is unusable. */
export function normalizeLine(raw: unknown): EngineLine | null {
  if (typeof raw !== 'object' || raw === null) return null
  const l = raw as Record<string, unknown>
  if (typeof l.text !== 'string' || l.text.trim() === '') return null
  return {
    text: l.text.trim(),
    confidence: normalizeConfidence(l.confidence),
    box: normalizeBox(l.box),
    row: normalizeRowHint(l.row),
  }
}

/** Normalize a page result; null when the payload is not a page shape. */
export function normalizePage(raw: unknown): EnginePage | null {
  if (typeof raw !== 'object' || raw === null) return null
  const p = raw as Record<string, unknown>
  if (!Array.isArray(p.lines)) return null
  const lines: EngineLine[] = []
  for (const rawLine of p.lines) {
    const line = normalizeLine(rawLine)
    if (line) lines.push(line)
  }
  return {
    lines,
    width: isFiniteNumber(p.width) ? p.width : null,
    height: isFiniteNumber(p.height) ? p.height : null,
  }
}

let cachedEngine: OcrEngine | null = null

/**
 * The app's OCR engine, created on first use and cached. Worker + models
 * load only when the user actually imports a document; recognize() then
 * runs fully on-device (pipeline guarantee — no upload, ever).
 */
export function loadOcrEngine(): OcrEngine {
  if (cachedEngine === null) {
    try {
      cachedEngine = createOcrEngine()
    } catch (err) {
      throw new EngineUnavailableError(
        err instanceof Error && err.message !== '' ? err.message : 'OCR engine unavailable',
      )
    }
  }
  return cachedEngine
}

/** Terminate the cached engine (tests / explicit teardown only). */
export function disposeEngine(): void {
  cachedEngine?.dispose()
  cachedEngine = null
}

/** Human-readable one-line progress for the panel status. */
export function describeProgress(p: OcrProgress): { th: string; en: string } {
  if (p.stage === 'models') {
    const total = Math.max(0, p.total)
    const loaded = Math.min(total, Math.max(0, p.loaded))
    const percent = total > 0 ? Math.round((loaded / total) * 100) : 0
    const size = `${(loaded / 1_000_000).toFixed(1)}/${(total / 1_000_000).toFixed(1)} MB (${percent}%)`
    return {
      th: `กำลังดาวน์โหลดไฟล์ OCR ${size}…`,
      en: `Downloading OCR files ${size}…`,
    }
  }
  if (p.stage === 'working') return { th: 'กำลังอ่านเอกสาร…', en: 'Reading document…' }
  return { th: 'พร้อมใช้', en: 'Ready' }
}
