/**
 * Review-first OCR import
import panel — embedded at the top of ClaimForm's parts
 * flow (create AND edit flows).
 *
 * Flow: user picks a document image → the OCR pipeline's engine
 * (src/client/ocr, loaded lazily via ocr-review/engine.ts) recognizes it
 * ON-DEVICE → parse.ts groups raw lines into candidate rows → the user
 * makes THREE decisions per review card (keep the row?, which part is it?,
 * Tesla's expected arrival date) → only approved, valid rows are merged
 * into the form's parts as WAITING parts.
 *
 * UI contract (review cards):
 * - One card per row (`.ocr-review-card`), a responsive 2-column field grid
 *   that collapses to a single column on narrow screens — no horizontal
 *   scrolling table on phones.
 * - The file chooser is keyboard accessible: the file input is visually
 *   hidden (`.visually-hidden`, still focusable) inside the styled label, so
 *   Tab reaches it and Enter/Space opens the native picker; the label draws
 *   its focus ring via `:focus-within`.
 * - Recognition progress is a LIVE region (`role="status"` + `aria-live`),
 *   driven by the engine's existing progress events through the panel's
 *   `status` string, plus a determinate bar while models download
 *   (progressPercent) and an indeterminate shimmer while reading.
 * - Every error is shown in the SELECTED language (describeOcrError /
 *   ISSUE_STRINGS); raw technical text only ever appears as a muted detail.
 *
 * Hard rules:
 * - ACTUAL dates (order, arrival) are not on this panel at all: imported
 *   rows arrive as waiting parts and the owner records the real arrival
 *   later, by hand, on the form or the claim page.
 * - The ONE date a document can place in a field is the EXPECTED arrival —
 *   Tesla's own estimate, which is exactly what that field means. Each
 *   PARSEABLE suggestion is offered as a "use this date" chip and applied
 *   ONLY by an explicit tap; unparseable text is shown but can never be
 *   applied.
 * - The recognized description is shown read-only (it helps pick the part);
 *   it is still saved as the part's private description.
 * - A partial import never silently discards rows the user included: rows
 *   with blocking issues are retained as cards (with their issues) so they
 *   can be fixed and re-imported.
 * - Maximum 20 parts per claim (the worker's cap): the panel shows the
 *   remaining budget (form parts + approved rows) and import caps overflow
 *   via mergeParts, reporting rejected rows.
 * - Privacy: the document never leaves the device, is never uploaded,
 *   stored, or attached to the claim; suggestions and raw lines live only
 *   in this component's state and are cleared after full import/cancel.
 *   Only the user-approved sku/description/part fields (and a chip date the
 *   user tapped) of imported rows cross the server boundary — other
 *   suggestion text never does.
 *
 * Tags: ocr-review, ui, review-first, cards, a11y, privacy, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/import.ts,
 *          src/client/ocr-review/engine.ts, src/client/ocr-review/reviewStrings.ts,
 *          src/client/components/ClaimForm.tsx, src/client/styles.css
 */

import { useCallback, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useApp } from '../context'
import { itemDisplay } from '../meta'
import { todayISO } from '../dates'
import { MAX_IMPORT_ROWS, parseOcrPage } from '../ocr-review/parse'
import { remainingRows, validateRow } from '../ocr-review/import'
import { describeProgress, loadOcrEngine, normalizePage } from '../ocr-review/engine'
import { describeOcrError, ISSUE_STRINGS, noRowsNotice, progressPercent } from '../ocr-review/reviewStrings'
import type { ImportRowDraft, MergeOutcome, RowIssueCode } from '../ocr-review/types'
import type { ClientMeta } from '../types'

const OTHER = 'other'
/** Worker field caps, mirrored for maxLength on inputs. */
const SKU_MAX = 40
const PART_OTHER_MAX = 120
/** Server floor for dates (isValidIsoDate rejects years before 2008). */
const DATE_MIN = '2008-01-01'

type Phase = 'idle' | 'working' | 'review'

/**
 * Which row inputs an issue makes visually invalid (precise, not blanket).
 * The two date codes can no longer be raised from this panel (it has no
 * actual-date inputs); they map to nothing so the union stays exhaustive.
 */
const ISSUE_FIELD: Record<RowIssueCode, ('sku' | 'part')[]> = {
  missing_part: ['part'],
  sensitive_sku: ['sku'],
  arrival_before_order: [],
  future_date: [],
  duplicate: [],
}

export function OcrImportPanel({
  meta,
  existingCount,
  onImport,
}: {
  meta: ClientMeta | null
  /** Real parts already in the form — counted against the 20-part budget. */
  existingCount: number
  /** Merge approved rows; returns what was actually added/rejected. */
  onImport: (rows: ImportRowDraft[]) => MergeOutcome
}) {
  const { lang } = useApp()
  const [phase, setPhase] = useState<Phase>('idle')
  const [rows, setRows] = useState<ImportRowDraft[] | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [percent, setPercent] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorDetail, setErrorDetail] = useState<string | null>(null)
  const [result, setResult] = useState<MergeOutcome | null>(null)
  const [truncated, setTruncated] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)

  const th = (thText: string, enText: string) => (lang === 'th' ? thText : enText)

  const reset = useCallback(() => {
    setPhase('idle')
    setRows(null)
    setStatus(null)
    setPercent(null)
    setError(null)
    setErrorDetail(null)
    setTruncated(0)
    if (fileRef.current) fileRef.current.value = ''
  }, [])

  const recognize = useCallback(
    async (file: File) => {
      setPhase('working')
      setError(null)
      setErrorDetail(null)
      setResult(null)
      setPercent(null)
      setStatus(th('กำลังอ่านเอกสารบนเครื่องนี้…', 'Reading the document on this device…'))
      try {
        // Created lazily on first use, cached for the session (worker + ONNX
        // models fetched from this app's own origin — fully on-device).
        const engine = loadOcrEngine()
        const page = normalizePage(
          await engine.recognize(file, {
            onProgress: (p) => {
              const d = describeProgress(p)
              setStatus(lang === 'th' ? d.th : d.en)
              setPercent(progressPercent(p))
            },
          }),
        )
        if (page === null) {
          throw new Error('unexpected OCR output shape')
        }
        const outcome = parseOcrPage(page, meta?.parts ?? [])
        setRows(outcome.rows)
        setTruncated(outcome.truncated)
        setPhase(outcome.rows.length > 0 ? 'review' : 'idle')
        if (outcome.rows.length === 0) {
          const d = noRowsNotice()
          setError(lang === 'th' ? d.th : d.en)
        }
      } catch (err) {
        setPhase('idle')
        // Primary message always in the selected language; any raw engine
        // text is demoted to a muted technical detail line.
        const d = describeOcrError(err)
        setError(lang === 'th' ? d.th : d.en)
        setErrorDetail(d.detail)
      } finally {
        setStatus(null)
        setPercent(null)
        if (fileRef.current) fileRef.current.value = ''
      }
    },
    [meta, lang, th],
  )

  const onFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      if (file) void recognize(file)
    },
    [recognize],
  )

  const updateRow = useCallback((rowId: string, patch: Partial<ImportRowDraft>) => {
    setRows((current) => current?.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)) ?? null)
  }, [])

  const removeRow = useCallback((rowId: string) => {
    setRows((current) => {
      const next = current?.filter((r) => r.rowId !== rowId) ?? null
      if (next !== null && next.length === 0) setPhase('idle')
      return next
    })
  }, [])

  // Bangkok's "today" (see src/shared/clock.ts).
  const today = useMemo(() => todayISO(), [])

  const issuesByRow = useMemo(() => {
    if (rows === null) return new Map<string, RowIssueCode[]>()
    return new Map(rows.map((r) => [r.rowId, validateRow(r, rows, today)]))
  }, [rows, today])

  const importable = useMemo(() => {
    if (rows === null) return []
    return rows.filter((r) => r.include && (issuesByRow.get(r.rowId)?.length ?? 0) === 0)
  }, [rows, issuesByRow])

  /** Remaining budget: form parts + approved rows must stay <= 20. */
  const budget = Math.max(0, MAX_IMPORT_ROWS - existingCount)
  const overBudget = importable.length > budget

  const doImport = useCallback(() => {
    if (rows === null) return
    const final: MergeOutcome = onImport(importable)
    setResult(final)
    const remaining = remainingRows(rows, final.acceptedRowIds)
    if (remaining.length === 0) {
      // Everything the user included imported cleanly — clear the review.
      setRows(null)
      setTruncated(0)
      setPhase('idle')
      if (fileRef.current) fileRef.current.value = ''
    } else {
      // Partial import: included rows with blocking issues are RETAINED (not
      // silently cleared) so the user can fix them and import again.
      setRows(remaining)
    }
  }, [rows, importable, onImport])

  const busy = phase === 'working'
  const chooserLabel = th('เลือกไฟล์เอกสาร (ภาพ)', 'Choose document image')

  return (
    <div className="card card-pad" style={{ marginTop: 10 }}>
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{th('นำเข้าด้วย OCR (บนเครื่อง)', 'OCR import (on-device)')}</span>
          <h3 className="section-title" lang={lang}>
            {th(
              'ภาพหน้าจอสถานะเคลม Tesla (รายการอะไหล่ + วันที่) — อ่านเป็นแถว ๆ ให้ตรวจทาน',
              'Tesla claim-status screenshot (parts + dates) — read into rows for your review',
            )}
          </h3>
          <p className="section-sub" lang={lang}>
            {th(
              'ประมวลผลบนเครื่องของคุณเท่านั้น — ไม่อัปโหลด ไม่บันทึก และไม่แนบเอกสารไปกับเคลม แต่ละแถวมี 3 อย่างให้ตรวจ: ใช้แถวนี้ไหม · เป็นอะไหล่อะไร · วันที่คาดว่าจะมาถึง',
              'Processed only on your device — the image is never uploaded, stored, or attached to your claim. Each row needs three checks: keep it?, which part is it?, and the expected arrival date.',
            )}
          </p>
        </div>
      </div>

      <div className="banner banner-info" role="note">
        <span className="banner-text" lang={lang}>
          {th(
            'วันที่ที่อ่านได้จากภาพจะแสดงเป็นปุ่ม "ใช้วันที่นี้" เฉพาะช่อง "คาดว่าจะมาถึง" เท่านั้น และจะใส่ให้ก็ต่อเมื่อคุณกดเท่านั้น — วันที่อะไหล่มาถึงจริงต้องใส่เองเสมอ',
            'Dates read from the image appear as "use this date" buttons for the EXPECTED arrival only, and fill it only when you tap — the actual arrival date is always entered by you.',
          )}
        </span>
      </div>

      {phase === 'idle' || busy ? (
        <div className="stack-sm">
          <label className="btn btn-ghost btn-sm ocr-file-btn">
            {chooserLabel}
            {/* Visually hidden but focusable: keyboard users Tab to it and
                press Enter/Space to open the native picker. */}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              disabled={busy || meta === null}
              onChange={onFile}
              className="visually-hidden"
              aria-label={chooserLabel}
            />
          </label>

          {busy ? (
            <div className="ocr-progress" role="status" aria-live="polite">
              <span className="ocr-spinner" aria-hidden="true" />
              <span className="ocr-progress-text" lang={lang}>
                {status ?? th('กำลังเตรียมใช้งาน…', 'Preparing…')}
              </span>
              {percent !== null ? (
                <div
                  className="ocr-progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-label={th('ความคืบหน้า', 'Progress')}
                >
                  <div className="ocr-progress-fill" style={{ width: `${percent}%` }} />
                </div>
              ) : (
                <div className="ocr-progress-track is-indeterminate" aria-hidden="true">
                  <div className="ocr-progress-fill" />
                </div>
              )}
            </div>
          ) : null}

          {error !== null ? (
            <div className="banner banner-error" role="alert">
              <span className="banner-text" lang={lang}>{error}</span>
              {errorDetail !== null ? (
                <span className="ocr-error-detail" lang="en">{errorDetail}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {phase === 'review' && rows !== null ? (
        <>
          <div className="muted" lang={lang} style={{ margin: '8px 0' }}>
            {th(
              `ตรวจทาน ${rows.length} แถว · เพิ่มได้อีก ${budget} รายการ (รวมกับอะไหล่ในฟอร์ม จำกัด 20)`,
              `Review ${rows.length} rows · ${budget} more can be added (20 max incl. form parts)`,
            )}
            {truncated > 0
              ? th(` · ตัดเกิน ${truncated} แถว (สูงสุด 20)`, ` · ${truncated} rows dropped (20 max)`)
              : null}
          </div>

          {overBudget ? (
            <div className="banner banner-error" role="alert">
              <span className="banner-text" lang={lang}>
                {th(
                  `เลือกได้สูงสุด ${budget} แถว — เกินจำกัด 20 รายการจะไม่ถูกเพิ่ม`,
                  `Select at most ${budget} rows — overflow beyond 20 parts is not added`,
                )}
              </span>
            </div>
          ) : null}

          <ol className="ocr-review-list">
            {rows.map((row, index) => {
              const issues = issuesByRow.get(row.rowId) ?? []
              const invalidFields = new Set(issues.flatMap((code) => ISSUE_FIELD[code]))
              const rowNumber = index + 1
              const expected = row.expectedArrivalDate ?? ''
              return (
                <li
                  key={row.rowId}
                  className={row.include ? 'ocr-review-card' : 'ocr-review-card is-excluded'}
                >
                  <div className="ocr-review-head">
                    <label className="ocr-review-include" htmlFor={`ocr-${row.rowId}-include`}>
                      <input
                        id={`ocr-${row.rowId}-include`}
                        type="checkbox"
                        checked={row.include}
                        onChange={(e) => updateRow(row.rowId, { include: e.target.checked })}
                      />
                      <span lang={lang}>{th('ใช้แถวนี้', 'Use this row')}</span>
                    </label>
                    <span className="ocr-review-num mono" lang={lang}>
                      {th(`แถว ${rowNumber}`, `Row ${rowNumber}`)}
                    </span>
                    <span
                      className="ocr-review-conf mono"
                      lang="en"
                      title={th('ความมั่นใจในการอ่าน', 'Recognition confidence')}
                    >
                      {Math.round(row.confidence * 100)}%
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm part-remove"
                      onClick={() => removeRow(row.rowId)}
                      aria-label={th(`ลบแถวที่ ${rowNumber}`, `Remove row ${rowNumber}`)}
                    >
                      ✕
                    </button>
                  </div>

                  <div className="ocr-review-grid">
                    <div className="ocr-review-field">
                      <label className="ocr-review-label" htmlFor={`ocr-${row.rowId}-part`}>
                        <span lang="th">ชื่ออะไหล่</span>
                        <span lang="en" className="ocr-review-label-en">Part name</span>
                      </label>
                      <div className="stack-sm">
                        <select
                          id={`ocr-${row.rowId}-part`}
                          value={row.partId}
                          aria-invalid={invalidFields.has('part')}
                          onChange={(e) =>
                            updateRow(row.rowId, {
                              partId: e.target.value,
                              partOther: e.target.value === OTHER ? row.description : row.partOther,
                            })
                          }
                        >
                          <option value="" disabled>{th('— เลือกอะไหล่ —', '— Pick a part —')}</option>
                          {(meta?.parts ?? []).map((o) => (
                            <option key={o.id} value={o.id}>{itemDisplay(meta?.parts, o.id, lang)}</option>
                          ))}
                          <option value={OTHER}>{th('อื่น ๆ (ระบุเอง)', 'Other (specify)')}</option>
                        </select>
                        {row.partId === OTHER ? (
                          <input
                            type="text"
                            value={row.partOther}
                            maxLength={PART_OTHER_MAX}
                            aria-invalid={invalidFields.has('part')}
                            onChange={(e) => updateRow(row.rowId, { partOther: e.target.value })}
                            placeholder={th('ชื่ออะไหล่', 'Part name')}
                            aria-label={th('ชื่ออะไหล่อื่น', 'Other part name')}
                          />
                        ) : null}
                        {/* Read-only: the recognized wording helps pick the
                            right part. It is still saved as the private
                            description and stays editable on the form. */}
                        {row.description !== '' ? (
                          <span className="ocr-review-read muted" lang="en">
                            {th('อ่านได้ว่า: ', 'Read as: ')}{row.description}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="ocr-review-field">
                      <label className="ocr-review-label" htmlFor={`ocr-${row.rowId}-sku`}>
                        <span lang="th">หมายเลขอะไหล่</span>
                        <span lang="en" className="ocr-review-label-en">Part number</span>
                      </label>
                      <input
                        id={`ocr-${row.rowId}-sku`}
                        type="text"
                        value={row.sku}
                        maxLength={SKU_MAX}
                        onChange={(e) => updateRow(row.rowId, { sku: e.target.value })}
                        aria-invalid={invalidFields.has('sku')}
                        autoComplete="off"
                      />
                    </div>

                    <div className="ocr-review-field" style={{ gridColumn: '1 / -1' }}>
                      <label className="ocr-review-label" htmlFor={`ocr-${row.rowId}-expected`}>
                        <span lang="th">คาดว่าจะมาถึง (ตามระบบ Tesla)</span>
                        <span lang="en" className="ocr-review-label-en">Expected arrival</span>
                      </label>
                      <div className="chip-row">
                        <input
                          id={`ocr-${row.rowId}-expected`}
                          type="date"
                          value={expected}
                          min={DATE_MIN}
                          onChange={(e) => updateRow(row.rowId, { expectedArrivalDate: e.target.value })}
                        />
                        {expected !== '' ? (
                          <button
                            type="button"
                            className="chip"
                            onClick={() => updateRow(row.rowId, { expectedArrivalDate: '' })}
                          >
                            {th('ล้างวันที่', 'Clear date')}
                          </button>
                        ) : null}
                      </div>
                      {row.suggestions.length === 0 ? (
                        <span className="muted" lang={lang}>
                          {th('ไม่พบวันที่ในแถวนี้ — พิมพ์เองได้ หรือเว้นไว้', 'No date found in this row — type it or leave blank')}
                        </span>
                      ) : (
                        <div className="chip-row">
                          <span className="ocr-review-label" lang={lang}>
                            {th('จากภาพ:', 'From the image:')}
                          </span>
                          {row.suggestions.map((sg, i) =>
                            sg.iso !== null ? (
                              <button
                                key={`${row.rowId}-${i}`}
                                type="button"
                                className="chip ocr-apply-chip"
                                lang={lang}
                                aria-pressed={expected === sg.iso}
                                onClick={() => updateRow(row.rowId, { expectedArrivalDate: sg.iso ?? '' })}
                              >
                                {th('ใช้ ', 'Use ')}
                                {sg.rawText}
                                {sg.estimated ? th(' (ประมาณ)', ' (estimated)') : ''}
                              </button>
                            ) : (
                              <span
                                key={`${row.rowId}-${i}`}
                                className="chip ocr-suggest-chip"
                                lang={lang}
                                title={th('อ่านวันที่นี้ไม่ได้ — พิมพ์เอง', 'This date could not be read — type it yourself')}
                              >
                                {sg.rawText} · {th('อ่านไม่ได้', 'unreadable')}
                              </span>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {issues.length > 0 ? (
                    <ul className="ocr-review-issues" aria-label={th('ปัญหาของแถวนี้', 'Row issues')}>
                      {issues.map((code) => (
                        <li key={code} lang={lang}>
                          {lang === 'th' ? ISSUE_STRINGS[code].th : ISSUE_STRINGS[code].en}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ol>

          <div className="form-actions" style={{ marginTop: 14 }}>
            <button type="button" className="btn btn-primary" disabled={importable.length === 0 || overBudget} onClick={doImport}>
              {th(`นำเข้า ${importable.length} รายการ`, `Import ${importable.length} rows`)}
            </button>
            <button type="button" className="btn btn-ghost" onClick={reset}>
              {th('ยกเลิก', 'Cancel')}
            </button>
          </div>
        </>
      ) : null}

      {result !== null ? (
        <div className="banner banner-info" role="status">
          <span className="banner-text" lang={lang}>
            {th(
              `นำเข้าแล้ว ${result.added.length} รายการ${result.rejected > 0 ? ` · ข้าม ${result.rejected} รายการ (ซ้ำหรือเกิน 20)` : ''}`,
              `Imported ${result.added.length} rows${result.rejected > 0 ? ` · skipped ${result.rejected} (duplicates or over the 20 cap)` : ''}`,
            )}
          </span>
        </div>
      ) : null}
    </div>
  )
}
