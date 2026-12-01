/**
 * Merge approved review rows into the claim form's parts — pure functions,
 * unit-tested without DOM.
 *
 * Invariants (mirroring the worker validator, src/worker/claims/schema.ts):
 * - Only rows the user included AND that pass `validateRow` (part chosen,
 *   chronology, no future dates) are converted. OCR never fills the actual
 *   date fields — rows arrive with orderedDate/arrivedDate empty and the
 *   user types every date by hand before a row can import. The expected
 *   arrival (Tesla's estimate) rides along only if the user tapped its chip
 *   in the review panel.
 * - `partOther` is set ONLY when partId is 'other' (worker rejects it
 *   otherwise); `partSku`/`partDescription` ride along as private fields.
 * - Exact duplicates of parts already in the form are rejected, so import
 *   is idempotent across repeated runs and safe on the edit path.
 * - Combined total never exceeds 20 parts.
 * - `acceptedRowIds` reports what actually imported so included-but-invalid
 *   rows are RETAINED in the review table, never silently cleared.
 *
 * Tags: ocr-review, import, validation, parts
 * Model: glm-5.3-flash
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/types.ts,
 *          src/client/components/ClaimForm.tsx
 */

import { todayISO } from '../dates'
import { looksSensitiveSku } from './skuGuard'
import type { ImportRowDraft, MergeOutcome, PartLike, RowIssueCode } from './types'

/** Max parts per claim — the worker's hard cap. */
export const MAX_PARTS = 20

/** Issues blocking a row from import, recomputed on demand. */
export function rowIssues(row: ImportRowDraft, included: ImportRowDraft[], today: string): RowIssueCode[] {
  const issues: RowIssueCode[] = []
  const other = row.partId === 'other'
  if (row.partId === '' || (other && row.partOther.trim() === '')) {
    issues.push('missing_part')
  }
  if (looksSensitiveSku(row.sku)) {
    // A user-pasted tracking number must not reach the API either.
    issues.push('sensitive_sku')
  }
  if (row.orderedDate !== '' && row.orderedDate > today) issues.push('future_date')
  if (row.arrivedDate !== '') {
    if (row.arrivedDate > today) issues.push('future_date')
    else if (row.orderedDate !== '' && row.arrivedDate < row.orderedDate) {
      issues.push('arrival_before_order')
    }
  }
  const key = partKey(rowToPart(row))
  if (included.filter((r) => r.include && r !== row).some((r) => partKey(rowToPart(r)) === key)) {
    issues.push('duplicate')
  }
  return issues
}

function emptyToNull(value: string): string | null {
  const t = value.trim()
  return t === '' ? null : t
}

/** Convert a review row to a PartLike ('' = empty strings form). */
export function rowToPart(row: ImportRowDraft): PartLike {
  const other = row.partId === 'other'
  return {
    partId: row.partId,
    partOther: other ? row.partOther.trim() : '',
    partSku: row.sku.trim().slice(0, 40),
    partDescription: row.description.trim().slice(0, 200),
    orderedDate: row.orderedDate,
    arrivedDate: row.arrivedDate,
    expectedArrivalDate: row.expectedArrivalDate ?? '',
  }
}

function partKey(part: PartLike): string {
  return [
    part.partId,
    part.partOther,
    emptyToNull(part.partSku) ?? '',
    emptyToNull(part.partDescription) ?? '',
    part.orderedDate,
    part.arrivedDate,
    part.expectedArrivalDate ?? '',
  ]
    .join('|')
    .toLowerCase()
}

function samePart(a: PartLike, b: PartLike): boolean {
  return partKey(a) === partKey(b)
}

/**
 * Merge valid, included rows into `existing` (ClaimForm PartDraft values).
 * Returns the added parts (capped so existing + added <= MAX_PARTS), how
 * many approved rows were rejected as duplicates or over the cap, and the
 * rowIds actually imported (`acceptedRowIds`) so the panel can retain rows
 * the user included that still have blocking issues. Rows with blocking
 * issues are NOT counted as rejected — the panel surfaces them inline; it
 * only passes rows it offers for import.
 */
export function mergeParts(existing: PartLike[], rows: ImportRowDraft[]): MergeOutcome {
  const today = todayISO()
  const result: PartLike[] = [...existing]
  let rejected = 0
  const acceptedRowIds: string[] = []
  for (const row of rows) {
    if (!row.include) continue
    if (rowIssues(row, rows, today).length > 0) continue
    const part = rowToPart(row)
    if (result.some((p) => samePart(p, part))) {
      rejected += 1
      continue
    }
    if (result.length >= MAX_PARTS) {
      rejected += 1
      continue
    }
    result.push(part)
    acceptedRowIds.push(row.rowId)
  }
  return { added: result.slice(existing.length), rejected, acceptedRowIds }
}

/**
 * Rows that must STAY in the review table after an import: rows the user
 * included that were not imported (still carrying blocking issues). Rows the
 * user unchecked are intentionally dropped, and imported rows leave the
 * table — nothing included ever disappears silently.
 */
export function remainingRows(rows: ImportRowDraft[], acceptedRowIds: string[]): ImportRowDraft[] {
  return rows.filter((r) => r.include && !acceptedRowIds.includes(r.rowId))
}

/**
 * Validate a row for the review UI. `allRows` supplies duplicate detection
 * among included rows; `today` is injected (yyyy-mm-dd) for determinism in
 * tests.
 */
export function validateRow(
  row: ImportRowDraft,
  allRows: ImportRowDraft[],
  today: string,
): RowIssueCode[] {
  return rowIssues(row, allRows, today)
}
