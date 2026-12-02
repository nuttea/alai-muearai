/**
 * OCR review layer — client-side types for the review-first part import.
 *
 * OWNERSHIP: this file is the review UI's consumer-side view of the OCR
 * pipeline. `src/client/ocr/` (engine + its own types) is owned by the OCR
 * pipeline agent; NOTHING here imports from there at module scope. The
 * engine bridge (engine.ts) binds structurally at runtime, so the two
 * agents' files never collide and either can evolve independently.
 *
 * PRIVACY RULES encoded in these types:
 * - Actual claim date fields (`orderedDate`/`arrivedDate`) hold ONLY dates
 *   the user typed/confirmed; nothing from the document ever fills them.
 * - The ONE exception is `expectedArrivalDate` — Tesla's own estimated
 *   delivery date, which is itself an estimate by definition. A PARSEABLE
 *   suggestion may be copied into it, but only through an explicit per-row
 *   tap in the review panel. The parser never pre-fills it, unparseable
 *   suggestions can never be applied, and the actual arrival stays
 *   hand-typed. All recognized dates are still carried in `suggestions`,
 *   which is DISPLAY-ONLY and transient: never persisted, cleared after
 *   import.
 * - `sku`/`description` become the claim's private partSku/partDescription.
 *   A recognized token that looks like a VIN or shipment tracking number is
 *   dropped parser-side (see skuGuard.ts) — never stored, never suggested.
 *
 * Tags: ocr-review, types, privacy, review-first
 * Model: glm-5.3-flash
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/import.ts,
 *          src/client/ocr-review/engine.ts, src/shared/api.ts (PartInput),
 *          src/client/components/OcrImportPanel.tsx
 */

import type { OcrDateKind } from './dateHits'

/* ---------------------------------------------------------------------------
 * Structural view of the OCR pipeline's output (src/client/ocr). Field names
 * mirror the pipeline contract: { text, confidence, box, row } on a page
 * result { lines, width, height }. Structural only — if the pipeline's real
 * types drift, engine.ts normalizers surface the mismatch instead of
 * silently misparsing.
 * ------------------------------------------------------------------------- */

/** Normalized bounding box, pixel coordinates in the source image. */
export interface EngineRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** One raw recognized text line with its position (pipeline OcrLine). */
export interface EngineLine {
  text: string
  /** Pipeline confidence normalized to 0..1. */
  confidence: number
  /** null when the pipeline gave no usable box. */
  box: EngineRect | null
  /** Pipeline row hint (table row index); null when absent. */
  row: number | null
}

/** One recognized page (pipeline OcrPageResult). */
export interface EnginePage {
  lines: EngineLine[]
  width: number | null
  height: number | null
}

/** Minimal engine surface the review UI depends on (createOcrEngine result). */
export interface OcrEngineLike {
  recognize(file: Blob): Promise<unknown>
}

/* ---------------------------------------------------------------------------
 * Date suggestions — transient, display-only. NEVER applied to actuals.
 * ------------------------------------------------------------------------- */

/** A date occurrence recognized in the document (never an actual date). */
export interface DateSuggestion {
  /** Best-effort role, or 'invalid' when the text is not a usable date. */
  kind: OcrDateKind | 'invalid'
  /** Parsed `yyyy-mm-dd` when parseable, else null. */
  iso: string | null
  /** The date text exactly as recognized, for the user to read. */
  rawText: string
  /** True when the document marks this date as an estimate. */
  estimated: boolean
}

/* ---------------------------------------------------------------------------
 * Review rows
 * ------------------------------------------------------------------------- */

/** Why a row is flagged during review (codes; the panel translates). */
export type RowIssueCode =
  | 'missing_part' // no part chosen and no usable name text
  | 'sensitive_sku' // SKU looks like a VIN / shipment tracking number
  | 'arrival_before_order'
  | 'future_date'
  | 'duplicate' // duplicates another included row

/**
 * One reviewable row. Every text field is editable in the panel; '' = empty.
 * `orderedDate`/`arrivedDate` are ACTUAL dates and are NEVER auto-filled
 * from OCR — the parser leaves them empty and the user transcribes every
 * confirmed date by hand. All recognized dates stay in `suggestions`
 * (estimates, unclear role, unparseable) as display-only evidence.
 */
export interface ImportRowDraft {
  /** Stable key for React lists (never persisted). */
  rowId: string
  include: boolean
  /** Generic part number (editable) → claim partSku. */
  sku: string
  /** Free-text description (editable) → claim partDescription. */
  description: string
  /** Meta part id, or 'other' (ids must match /api/meta, never invented). */
  partId: string
  /** Required when partId === 'other' (worker: partOther else null). */
  partOther: string
  /** Actual order date `yyyy-mm-dd` — typed by the user, never OCR. */
  orderedDate: string
  /** Actual arrival date `yyyy-mm-dd` — typed by the user, never OCR. */
  arrivedDate: string
  /**
   * Tesla's estimated delivery date `yyyy-mm-dd`; '' = none. The parser
   * leaves it empty; the review panel sets it ONLY when the user taps a
   * parseable suggestion's "use this date" chip (see the header).
   */
  expectedArrivalDate?: string
  /** Dates recognized in the document — display-only evidence. */
  suggestions: DateSuggestion[]
  /** Min line confidence of the source row, 0..1 (0 for manual rows). */
  confidence: number
}

/** Outcome of parsing a page into review rows. */
export interface ParseOutcome {
  rows: ImportRowDraft[]
  /** Candidate rows dropped because the 20-part cap was reached. */
  truncated: number
  /** Lines/rows skipped as noise (totals, headers, exact duplicates…). */
  skipped: number
}

/**
 * Structural part value compatible with BOTH ClaimForm's PartDraft (''
 * = empty strings) and, after null-conversion, shared PartInput.
 */
export interface PartLike {
  /** Stable part id once the worker has assigned one; absent for a new part. */
  id?: string | null
  partId: string
  partOther: string
  partSku: string
  partDescription: string
  orderedDate: string
  arrivedDate: string
  /** Tesla's estimated delivery date; '' or absent = none. */
  expectedArrivalDate?: string
}

/** Result of merging approved rows into the form's parts. */
export interface MergeOutcome {
  /** Rows actually added to the form (already capped/deduped). */
  added: PartLike[]
  /** Approved rows dropped as duplicates of existing parts or over the cap. */
  rejected: number
  /** rowIds of rows that WERE imported — lets the panel retain the rows the
   *  user included but that still have blocking issues, instead of silently
   *  clearing them (they stay reviewable and fixable on screen). */
  acceptedRowIds: string[]
}
