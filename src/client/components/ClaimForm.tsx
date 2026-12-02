/**
 * Claim form with inline parts editor — mirrors the worker's validation
 * (src/worker/claims/schema.ts) exactly on the client side.
 *
 * UX design (reviewed 2026-11-29, "minimal, easiest input"): the form mirrors
 * the Tesla Repair Order screen its users already have open, so every answer
 * can be copied straight off it.
 *
 * CORE — what a waiting part needs:
 * - Model, reason (the "other" detail text is optional), and the claim start
 *   date as an EXPLICIT choice (starts empty + an "opened today" button;
 *   never a silent default, which corrupted repair medians for historical
 *   claims).
 * - Per part: its name (the canonical dropdown — that is what makes "which
 *   part" countable), the part number (optional), and Tesla's expected
 *   arrival date (optional; a past date simply means the part is overdue).
 *   Every part is WAITING unless the owner flips it to "arrived", which
 *   reveals the actual arrival date.
 * - In-stock parts are not reported at all (by design), so the wait clock
 *   starts at the claim start date; a per-part order date is an optional
 *   override under the part's "more" disclosure.
 * - "Repair finished" is NOT a form field: a new claim is in progress by
 *   definition, and finishing is a one-tap action on the claim page. The
 *   form never sends completedDate, so an edit keeps the stored value (the
 *   worker merges patch fields server-side).
 * - The shop picker lists exactly /api/meta.shops, and every option says how
 *   the shop was verified by a suffix on its name ("listed by Tesla" /
 *   "operator-stated", src/client/shopLabels.ts) — no extra field.
 * - Everything else (loaner, car usable, province, shop, incident date,
 *   notes) lives in ONE collapsed optional section. It starts CLOSED on
 *   every mount (edits included, #16) and its summary line says what is
 *   already answered (optionalSummary.ts); it opens on tap or to reveal a
 *   hidden error.
 *
 * Minimum to save: four answers (model, reason, claim start, one waited-for
 * part), then save.
 *
 * OCR import (review-first): the OcrImportPanel reads rows from a claim
 * screenshot ON-DEVICE. The only date it can put in a field is the EXPECTED
 * arrival, and only through an explicit per-row tap — that field is itself
 * Tesla's estimate. Actual arrival dates are always typed by the owner.
 *
 * Errors: full validation on submit (every disclosure hiding an error is
 * opened, then the first error is focused), then live re-validation clears
 * errors as they are fixed. Capped text fields show length counters; every
 * actual date input carries min/max.
 *
 * Draft guard: leaving with unsaved edits asks for confirmation (both
 * beforeunload and same-document hash navigation). The router consults the
 * guard BEFORE it changes the route, so "stay" really keeps this form and
 * its contents on screen.

 * Draft persistence (#14): every change of a dirty form is snapshotted to
 * per-tab storage through claimDraft.ts (owner-scoped, versioned, expiring).
 * On mount, before the first paint, the owner's intact draft for exactly
 * this target (new, or an edit of this claim) is restored, and a restored
 * EDIT submits with the ORIGINAL claim version it began against. Storage is
 * only a safety net: without it the same in-memory draft is used and
 * editing is unaffected. Nothing but the allowlisted fields is written.
 *
 * Rules enforced here (same as the API):
 * - model/reason are required ids from /api/meta; province optional id;
 *   reasonId "other" may carry an optional reasonOther, otherwise it is null
 * - shop optional: shopId (verified list) XOR shopOther free text
 * - submittedDate required, not future
 * - parts 1..20; partId "other" → partOther required; orderedDate <= arrivedDate
 * - expectedArrivalDate is any valid date (past = overdue, never an error)
 * - partSku/partDescription are private generic fields; a SKU that looks like
 *   a VIN / shipment tracking number is rejected client-side (mirrors the
 *   worker's conservative rejectSensitiveSku)
 *
 * Tags: forms, claims, parts-crud, validation, i18n, ocr-review, draft-guard
 * Language (issue #19): every string the form itself owns — validation
 * errors, the leave confirmation, hints, accessible names — follows the UI
 * language, and switching text is tagged `lang={lang}`. Field labels stay
 * the deliberate Thai + English pair (Field.tsx).
 *
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts, src/client/meta.ts, src/worker/claims/schema.ts,
 *          src/client/claimDraft.ts, src/client/useUnsavedChangesGuard.ts,
 *          src/client/components/OcrImportPanel.tsx, src/client/ocr-review/,
 *          src/client/pages/ClaimDetailPage.tsx (the finish action),
 *          docs/adr/0001-approximate-completion-dates.md
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { todayISO } from '../dates'
import { shopOptionLabel } from '../shopLabels'
import type { Claim, ClaimInput, ClientMeta, Part } from '../types'
import { useApp } from '../context'
import { Field } from './Field'
import { OcrImportPanel } from './OcrImportPanel'
import { useUnsavedChangesGuard } from '../useUnsavedChangesGuard'
import {
  getDefaultClaimDraftStore,
  type ClaimDraft,
  type ClaimDraftFields,
  type ClaimDraftPart,
  type ClaimDraftTarget,
} from '../claimDraft'
import { mergeParts } from '../ocr-review/import'
import { optionalSummary } from './optionalSummary'
import { looksSensitiveSku } from '../ocr-review/skuGuard'
import type { ImportRowDraft, MergeOutcome, PartLike } from '../ocr-review/types'

const OTHER = 'other'
/** Worker caps for bounded text fields. */
const SKU_MAX = 40
const DESCRIPTION_MAX = 200
const PART_OTHER_MAX = 120
const SHOP_MAX = 120
const REASON_OTHER_MAX = 120
const NOTES_MAX = 2000
/** Server floor: isValidIsoDate rejects years before 2008. */
const DATE_MIN = '2008-01-01'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Asked before leaving a dirty form (header link, Back, refresh, Cancel). */
const LEAVE_MESSAGE = {
  th: 'มีข้อมูลที่ยังไม่ได้บันทึก — ออกจากหน้านี้จะเสียข้อมูลที่กรอกไว้\nยกเลิก = อยู่หน้านี้ต่อ · ตกลง = ออกโดยไม่บันทึก',
  en: 'You have unsaved entries. Cancel = stay on this page. OK = leave without saving.',
} as const

/** Free text is private and never published — and must never hold identifiers. */
const NO_IDENTIFIERS = {
  th: 'ไม่ใส่ทะเบียนรถ เลขตัวถัง (VIN) หรือข้อมูลส่วนตัว',
  en: 'No plates, VINs or personal details',
} as const

/**
 * What the form submits: a ClaimInput WITHOUT completedDate. The finish date
 * is owned by the claim page's "repair finished" action, so a create sends
 * none (the claim starts ongoing) and an edit leaves the stored value alone.
 */
export type ClaimFormInput = Omit<ClaimInput, 'completedDate'>

/**
 * The form's editable state IS the draft's allowlisted field set, by type:
 * nothing outside it can be typed into the form, and nothing of it is left
 * out of the snapshot. loanerCar null = "not sure", a real answer that is
 * submitted as null and NEVER coerced to "no". carUsable null = not answered.
 */
type PartDraft = ClaimDraftPart
type FormState = ClaimDraftFields

function emptyPart(): PartDraft {
  return {
    id: '',
    partId: '',
    partOther: '',
    partSku: '',
    partDescription: '',
    orderedDate: '',
    arrivedDate: '',
    expectedArrivalDate: '',
    arrived: false,
  }
}

function partFromLike(p: PartLike): PartDraft {
  return {
    id: p.id ?? '',
    partId: p.partId,
    partOther: p.partOther,
    partSku: p.partSku,
    partDescription: p.partDescription,
    orderedDate: p.orderedDate,
    arrivedDate: p.arrivedDate,
    expectedArrivalDate: p.expectedArrivalDate ?? '',
    arrived: p.arrivedDate !== '',
  }
}

/** A row the owner has not touched: a placeholder, never submitted. */
function isBlankPart(p: PartDraft): boolean {
  return (
    p.partId === '' &&
    p.partOther.trim() === '' &&
    p.partSku.trim() === '' &&
    p.partDescription.trim() === '' &&
    p.orderedDate === '' &&
    p.arrivedDate === '' &&
    p.expectedArrivalDate === ''
  )
}

function initialState(claim: Claim | null): FormState {
  return {
    model: claim?.model ?? '',
    provinceId: claim?.province ?? '',
    reasonId: claim?.reasonId ?? '',
    reasonOther: claim?.reasonOther ?? '',
    shopId: claim?.shopId ?? '',
    shopOther: claim?.shopOther ?? '',
    incidentDate: claim?.incidentDate ?? '',
    // NO silent today default: the owner explicitly picks "opened today" or
    // another date. Blank is a validation error, so the choice is conscious.
    submittedDate: claim?.submittedDate ?? '',
    loanerCar: claim?.loanerCar ?? null,
    carUsable: claim?.carUsable ?? null,
    notes: claim?.notes ?? '',
    // One compact row from the start: at least one part is required anyway,
    // so the first input should not need a button press to exist.
    parts:
      claim?.parts != null && claim.parts.length > 0
        ? claim.parts.map((p) => ({
            id: p.id ?? '',
            partId: p.partId,
            partOther: p.partOther ?? '',
            partSku: p.partSku ?? '',
            partDescription: p.partDescription ?? '',
            orderedDate: p.orderedDate ?? '',
            arrivedDate: p.arrivedDate ?? '',
            expectedArrivalDate: p.expectedArrivalDate ?? '',
            arrived: (p.arrivedDate ?? '') !== '',
          }))
        : [emptyPart()],
  }
}

/**
 * Full-form validation, shared by submit and live re-validation. `t` picks
 * the UI language, so an error reads in one language, not "Thai (English)".
 */
function validate(
  state: FormState,
  hasShops: boolean,
  shopIsOther: boolean,
  today: string,
  t: (thMsg: string, enMsg: string) => string,
): Record<string, string> {
  const errs: Record<string, string> = {}

  if (state.model === '') errs.model = t('เลือกรุ่นรถ', 'Model required')
  if (state.reasonId === '') errs.reasonId = t('เลือกสาเหตุ', 'Reason required')

  // Province/shop are OPTIONAL — no required errors. Only the one real
  // conflict is flagged: a shop picked from the list AND a typed name.
  if (hasShops && !shopIsOther && state.shopId !== '' && state.shopOther.trim() !== '') {
    errs.shopOther = t('เลือกจากรายการ หรือพิมพ์ชื่อ — ไม่ต้องทั้งสอง', 'Pick from the list OR type a name, not both')
  }

  if (state.incidentDate !== '' && state.incidentDate > today) {
    errs.incidentDate = t('วันเกิดเหตุต้องไม่อยู่ในอนาคต', 'Incident date in the future')
  }
  if (state.submittedDate === '') {
    errs.submittedDate = t('เลือกวันเปิดเคลม — ใช้ปุ่ม "เปิดวันนี้" หรือเลือกวันเอง', 'Pick the claim-opened date — use "opened today" or the picker')
  } else if (state.submittedDate > today) {
    errs.submittedDate = t('วันเปิดเคลมต้องไม่อยู่ในอนาคต', 'Submitted date in the future')
  }

  let keptParts = 0
  state.parts.forEach((p, i) => {
    if (isBlankPart(p)) return // silently drop blank rows
    keptParts += 1
    if (p.partId === '') {
      errs[`part-${i}`] = t('เลือกอะไหล่', 'Pick a part')
    } else if (p.partId === OTHER && p.partOther.trim() === '') {
      errs[`part-${i}`] = t('ระบุชื่ออะไหล่อื่น', 'Part name required')
    }
    if (p.partSku.trim() !== '' && looksSensitiveSku(p.partSku)) {
      errs[`part-${i}-sku`] = t(
        'รหัสนี้ดูเหมือนเลขตัวถัง (VIN) หรือเลขพัสดุ — ระบบไม่รับ',
        'Looks like a VIN/tracking number — not accepted',
      )
    }
    if (p.expectedArrivalDate !== '' && !ISO_DATE_RE.test(p.expectedArrivalDate)) {
      errs[`part-${i}-expected`] = t('ใส่วันที่ให้ถูกต้อง', 'Enter a valid date')
    }
    if (p.orderedDate !== '' && p.orderedDate > today) {
      errs[`part-${i}-ordered`] = t('วันสั่งอยู่ในอนาคต', 'Order date in the future')
    }
    if (p.arrived) {
      if (p.arrivedDate === '') {
        errs[`part-${i}-arrived`] = t('ใส่วันที่อะไหล่มาถึงจริง', 'Enter the actual arrival date')
      } else if (p.arrivedDate > today) {
        errs[`part-${i}-arrived`] = t('วันที่มาถึงอยู่ในอนาคต', 'Arrival date in the future')
      } else if (p.orderedDate !== '' && p.arrivedDate < p.orderedDate) {
        errs[`part-${i}-arrived`] = t('วันที่มาถึงต้องไม่ก่อนวันสั่ง', 'Arrival before order')
      }
    }
  })
  if (keptParts < 1) errs.parts = t('เพิ่มอะไหล่ที่ต้องรออย่างน้อย 1 รายการ', 'Add at least one part you had to wait for')
  if (keptParts > 20) errs.parts = t('อะไหล่ได้สูงสุด 20 รายการ', 'At most 20 parts')
  return errs
}

/** Small "n/max" counter for capped text inputs. */
function Counter({ value, max }: { value: string; max: number }) {
  if (value.length === 0) return null
  return (
    <span className="field-counter" aria-live="polite">
      {value.length}/{max}
    </span>
  )
}

export function ClaimForm({
  meta,
  initial,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  meta: ClientMeta | null
  initial?: Claim | null
  submitLabel: string
  busy?: boolean
  error?: string | null
  onSubmit: (input: ClaimFormInput) => Promise<boolean> | boolean
  onCancel?: () => void
}) {
  const { lang, session } = useApp()
  const t = useCallback((thMsg: string, enMsg: string) => (lang === 'th' ? thMsg : enMsg), [lang])

  // ---- Draft persistence (#14) -------------------------------------------
  // One draft slot per tab, outside this component, so it outlives the
  // routed form. The owner is the signed-in user's INTERNAL id from the
  // session; without a session nothing is restored or written (the form is
  // only rendered for a signed-in visitor, the session never while loading).
  const store = getDefaultClaimDraftStore()
  const mode = initial ? 'edit' : 'new'
  const target: ClaimDraftTarget = {
    ownerId: session?.id ?? '',
    mode,
    claimId: initial?.id ?? null,
  }
  const serverUpdatedAt = initial?.updatedAt ?? null
  const sessionRef = useRef(session)
  sessionRef.current = session
  const boot = useRef<{ state: FormState; draft: ClaimDraft | null } | null>(null)
  if (boot.current === null) {
    // Restore only for the draft's owner AND for exactly this form.
    const draft = target.ownerId !== '' ? store.load(target) : null
    boot.current = { state: draft ? draft.fields : initialState(initial ?? null), draft }
  }
  const [state, setState] = useState<FormState>(boot.current.state)
  const [restoredDraft, setRestoredDraft] = useState<ClaimDraft | null>(boot.current.draft)
  // A restored edit began against THIS server version, not whatever the
  // claim looks like now: it is what the edit submits as its precondition.
  // State, not a constant: discarding the draft returns the form to the
  // freshly loaded claim, so the edit must then submit against THAT version —
  // otherwise a discarded draft's stale version keeps causing conflicts.
  const [originalUpdatedAt, setOriginalUpdatedAt] = useState<string | null>(
    boot.current.draft?.baseUpdatedAt ?? serverUpdatedAt,
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  /** Per-part "more" disclosure (order-date override, private description). */
  const [moreOpen, setMoreOpen] = useState<Record<number, boolean>>({})
  /**
   * The single collapsed optional section. Closed on EVERY mount, edits of
   * claims that already answered included (#16) — set once here, never
   * forced during render, so a tap keeps working. It opens on tap and when
   * submit finds an error hidden inside it.
   */
  const [extrasOpen, setExtrasOpen] = useState(false)

  const hasShops = (meta?.shops.length ?? 0) > 0
  const shopIsOther = hasShops ? state.shopId === OTHER : true
  const today = todayISO()
  const extras = optionalSummary(state)
  const atCap = state.parts.length >= 20

  /**
   * "Clean" means: the form as it was when it loaded, or as it was when the
   * last save was CONFIRMED. Dirty is derived from the state on every
   * render — there is no flag to get out of sync.
   */
  const snapshot = (value: FormState): string => JSON.stringify(value)
  // "Clean" is the form as the server has it (or as the last save left it),
  // so a RESTORED draft is dirty from the first paint and stays protected.
  const cleanSnapshot = useRef(snapshot(initialState(initial ?? null)))
  const dirty = snapshot(state) !== cleanSnapshot.current
  // The guard must not wait for a re-render: after a confirmed save the page
  // navigates away INSIDE onSubmit, and the form is marked clean right after —
  // still before the hashchange event is dispatched. Reading the latest state
  // and the clean snapshot live is what makes that navigation prompt-free.
  const stateRef = useRef(state)
  stateRef.current = state
  const isDirtyLive = useCallback(
    () => snapshot(stateRef.current) !== cleanSnapshot.current,
    [],
  )

  const set = (patch: Partial<FormState>) => setState((s) => ({ ...s, ...patch }))
  const updatePart = (index: number, patch: Partial<PartDraft>) =>
    setState((s) => ({
      ...s,
      parts: s.parts.map((p, i) => (i === index ? { ...p, ...patch } : p)),
    }))
  const removePart = (index: number) =>
    setState((s) => {
      const parts = s.parts.filter((_, i) => i !== index)
      const moreNext: Record<number, boolean> = {}
      for (const [k, v] of Object.entries(moreOpen)) {
        const idx = Number(k)
        if (idx < index) moreNext[idx] = v
        else if (idx > index) moreNext[idx - 1] = v
      }
      setMoreOpen(moreNext)
      return { ...s, parts }
    })
  const addPart = () => setState((s) => ({ ...s, parts: [...s.parts, emptyPart()] }))

  // Live re-validation after the first submit attempt: errors clear as the
  // user fixes fields (no stale errors lingering on a corrected input).
  useEffect(() => {
    if (!attempted) return
    setErrors(validate(state, hasShops, shopIsOther, today, t))
  }, [attempted, state, hasShops, shopIsOther, today, t])

  // Snapshot on EVERY change of a dirty form, never only on unmount. Back
  // to clean (every edit undone, or a save confirmed) removes the draft —
  // but only this form's own, and only when nothing newer was written since
  // the save began (clearIfRevision, in submit).
  const { ownerId, mode: draftMode, claimId: draftClaimId } = target
  useEffect(() => {
    if (ownerId === '') return
    if (dirty) {
      store.save({ ownerId, mode: draftMode, claimId: draftClaimId, baseUpdatedAt: originalUpdatedAt, fields: state })
    } else {
      store.clearForTarget(target)
    }
    setRestoredDraft((d) => (dirty ? d : null))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- store and target are stable for this mount
  }, [state, dirty, ownerId, draftMode, draftClaimId, originalUpdatedAt])

  // "Leave without saving" must be literally true: a confirmed leave discards
  // the stored draft. beforeunload never comes through here, so a reload
  // keeps it.
  // Not armed once the session is gone: a deliberate sign-out has already
  // discarded the draft, so there is nothing left to "stay" for.
  useUnsavedChangesGuard(() => sessionRef.current != null && isDirtyLive(), lang === 'th' ? LEAVE_MESSAGE.th : LEAVE_MESSAGE.en, () =>
    store.clearForTarget(target),
  )

  /**
   * Merge approved OCR review rows into the form's parts (create AND edit
   * paths). A completely blank starter row is a placeholder, not a part: it
   * is dropped first so imported parts neither sit below an empty row nor
   * spend one of the 20 slots. mergeParts dedupes against the real parts and
   * enforces the cap; the outcome is shown back in the panel. Computed from
   * the current render's state so the returned outcome is exact.
   */
  const handleOcrImport = useCallback(
    (rows: ImportRowDraft[]): MergeOutcome => {
      const base = state.parts.filter((p) => !isBlankPart(p))
      const outcome = mergeParts(base, rows)
      const added = outcome.added.map(partFromLike)
      setState((s) => ({ ...s, parts: [...s.parts.filter((p) => !isBlankPart(p)), ...added] }))
      return outcome
    },
    [state.parts],
  )
  const realPartCount = state.parts.filter((p) => !isBlankPart(p)).length

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setAttempted(true)
    const errs = validate(state, hasShops, shopIsOther, today, t)
    setErrors(errs)
    const keys = Object.keys(errs)
    if (keys.length > 0) {
      // An error hidden inside a closed disclosure is invisible on a phone
      // and reads as "save is broken": open everything that hides one first.
      const openMore: Record<number, boolean> = {}
      for (const key of keys) {
        const m = /^part-(\d+)-ordered$/.exec(key)
        if (m) openMore[Number(m[1])] = true
      }
      if (Object.keys(openMore).length > 0) setMoreOpen((s) => ({ ...s, ...openMore }))
      if (errs.shopOther !== undefined || errs.incidentDate !== undefined) setExtrasOpen(true)
      window.setTimeout(() => {
        const first = document.querySelector<HTMLElement>('.field-error')
        if (first) {
          first.scrollIntoView({ block: 'center', behavior: 'smooth' })
          first.parentElement?.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true })
          return
        }
        // Banner-only error (every row blank): focus the first part's name.
        document.querySelector<HTMLElement>('.parts-editor select')?.focus({ preventScroll: true })
      }, 0)
      return
    }

    const parts: Part[] = []
    state.parts.forEach((p) => {
      if (isBlankPart(p)) return
      parts.push({
        // Sent back so the worker keeps this part's identity.
        ...(p.id !== '' ? { id: p.id } : {}),
        partId: p.partId,
        partOther: p.partId === OTHER && p.partOther.trim() !== '' ? p.partOther.trim() : null,
        partSku: p.partSku.trim() !== '' && !looksSensitiveSku(p.partSku) ? p.partSku.trim() : null,
        partDescription: p.partDescription.trim() !== '' ? p.partDescription.trim() : null,
        orderedDate: p.orderedDate !== '' ? p.orderedDate : null,
        // "Waiting" is the part's default state: no arrival date is sent
        // unless the owner explicitly flipped the row to "arrived".
        arrivedDate: p.arrived && p.arrivedDate !== '' ? p.arrivedDate : null,
        expectedArrivalDate: p.expectedArrivalDate !== '' ? p.expectedArrivalDate : null,
      })
    })

    // The revision this save submits. Only that revision may be cleared by
    // its success; edits typed while the request is in flight write a newer
    // draft that must survive it.
    const submittedRevision = store.revision()
    setSaving(true)
    try {
      const saved = await onSubmit({
        model: state.model as ClaimInput['model'],
        province: state.provinceId !== '' ? state.provinceId : null,
        shopId: hasShops && !shopIsOther && state.shopId !== '' ? state.shopId : null,
        shopOther: shopIsOther && state.shopOther.trim() !== '' ? state.shopOther.trim() : null,
        reasonId: state.reasonId,
        reasonOther: state.reasonId === OTHER && state.reasonOther.trim() !== '' ? state.reasonOther.trim() : null,
        incidentDate: state.incidentDate !== '' ? state.incidentDate : null,
        submittedDate: state.submittedDate,
        // "Not sure" stays null — unknown is never coerced to "no".
        loanerCar: state.loanerCar,
        carUsable: (state.carUsable as ClaimInput['carUsable'] | null) ?? null,
        notes: state.notes.trim() !== '' ? state.notes.trim() : null,
        parts,
        // Optimistic concurrency on EDITS only: the worker refuses the save
        // if the claim changed since this form loaded it (409), instead of
        // letting this form silently overwrite that change.
        // A restored edit re-submits with the version it BEGAN against.
        ...(initial ? { expectedUpdatedAt: originalUpdatedAt } : {}),
      })
      // Only a CONFIRMED save makes the form clean. A refused save (the
      // parent reports false and shows why) leaves everything protected,
      // draft included: 401, 409, network and server failures keep it.
      if (saved) {
        store.clearIfRevision(submittedRevision)
        cleanSnapshot.current = snapshot(state)
      }
    } catch {
      // A thrown error is the parent's to surface; the draft stays protected.
    } finally {
      setSaving(false)
    }
  }

  /** Cancel never throws away typed entries without asking. */
  const requestCancel = () => {
    if (dirty && !window.confirm(lang === 'th' ? LEAVE_MESSAGE.th : LEAVE_MESSAGE.en)) return
    store.clearForTarget(target) // confirmed leave: the draft goes too
    setRestoredDraft(null)
    onCancel?.()
  }

  /** Explicit discard of a restored draft: back to the form as loaded. */
  const discardDraft = () => {
    store.clearForTarget(target)
    setRestoredDraft(null)
    setErrors({})
    setAttempted(false)
    setState(initialState(initial ?? null))
    setOriginalUpdatedAt(serverUpdatedAt)
  }

  const itemLabel = (item: { th: string; en: string }) => (lang === 'th' ? item.th : item.en)
  const noIdentifiers = lang === 'th' ? NO_IDENTIFIERS.th : NO_IDENTIFIERS.en

  return (
    <form className="form" onSubmit={(event) => void submit(event)} noValidate>
      <div className="form-grid">
        <Field label="รุ่นรถ" en="Model" required error={errors.model}>
          <select value={state.model} onChange={(e) => set({ model: e.target.value })}>
            <option value="" disabled>{lang === 'th' ? 'เลือกรุ่น…' : 'Pick a model…'}</option>
            {(meta?.models ?? []).map((m) => (
              <option key={m.id} value={m.id}>{itemLabel(m)}</option>
            ))}
          </select>
        </Field>

        <Field label="สาเหตุที่เข้าซ่อม" en="Reason" required error={errors.reasonId}>
          <select value={state.reasonId} onChange={(e) => set({ reasonId: e.target.value })}>
            <option value="" disabled>{lang === 'th' ? 'เลือกสาเหตุ…' : 'Pick a reason…'}</option>
            {(meta?.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>{itemLabel(c)}</option>
            ))}
          </select>
        </Field>

        {state.reasonId === OTHER ? (
          <Field
            label="ระบุสาเหตุอื่น (ไม่บังคับ)"
            en="Other reason (optional)"
            hint={t('ไม่ใส่ก็ได้ — สถิติใช้เพียงหมวด "อื่น ๆ"', 'Can be left blank — stats only use the "other" category')}
            error={errors.reasonOther}
          >
            <input
              type="text"
              value={state.reasonOther}
              maxLength={REASON_OTHER_MAX}
              onChange={(e) => set({ reasonOther: e.target.value })}
              placeholder={lang === 'th' ? 'เช่น ชนท้ายเสาจอด' : 'e.g. backed into a pillar'}
            />
            <Counter value={state.reasonOther} max={REASON_OTHER_MAX} />
          </Field>
        ) : null}

        <Field
          label="วันเปิดเคลม"
          en="Claim opened"
          required
          error={errors.submittedDate}
          hint={t('วันที่ยื่นเคลม — บนหน้าจอของ Tesla คือ "Placed On"', 'The date the claim was placed — "Placed On" in your Tesla screen')}
        >
          <div className="date-quick">
            <input
              type="date"
              value={state.submittedDate}
              min={DATE_MIN}
              max={today}
              onChange={(e) => set({ submittedDate: e.target.value })}
            />
            {state.submittedDate !== today ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ submittedDate: today })} lang={lang}>
                {t('เปิดวันนี้', 'Opened today')}
              </button>
            ) : null}
          </div>
        </Field>
      </div>

      <div className="section" style={{ marginTop: 4 }}>
        <div className="section-head">
          <div>
            <span className="kicker" lang={lang}>{t('อะไหล่', 'Parts')}</span>
            <h3 className="section-title" lang={lang}>{t('อะไหล่ที่ต้องรอ', 'Parts you had to wait for')}</h3>
            <p className="section-sub" lang={lang}>
              {t(
                'ใส่เฉพาะอะไหล่ที่ต้องรอ — อะไหล่ที่มีพร้อมส่งไม่ต้องใส่ ถ้าอะไหล่มาถึงแล้วก็รายงานได้ เวลารอจะนับจากวันเปิดเคลมให้อัตโนมัติ',
                'Add only the parts you had to wait for — in-stock parts are not reported here. Parts that have already arrived are fine to report. The wait is counted from the claim start date automatically.',
              )}
            </p>
          </div>
        </div>

        {errors.parts ? <div className="banner banner-error" role="alert"><span className="banner-text">{errors.parts}</span></div> : null}

        <div className="parts-editor" style={{ marginTop: 10 }}>
          {state.parts.map((p, i) => {
            const partErr = errors[`part-${i}`]
            return (
              <div className="part-card" key={i}>
                <div className="part-card-head">
                  <span className="part-card-num mono" lang="en">#{i + 1}</span>
                  {/* Waiting is the default; flipping to "arrived" is the
                      only way an actual arrival date is ever entered here. */}
                  <div className="seg" role="group" aria-label={t('สถานะอะไหล่', 'Part status')}>
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={!p.arrived}
                      onClick={() => {
                        if (p.arrived) updatePart(i, { arrived: false, arrivedDate: '' })
                      }}
                    >
                      {t('กำลังรอ', 'Waiting')}
                    </button>
                    <button
                      type="button"
                      className="seg-btn"
                      aria-pressed={p.arrived}
                      onClick={() => {
                        if (!p.arrived) updatePart(i, { arrived: true })
                      }}
                    >
                      {t('มาแล้ว', 'Arrived')}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm part-remove"
                    onClick={() => removePart(i)}
                    aria-label={t(`ลบอะไหล่รายการ ${i + 1}`, `Remove part ${i + 1}`)}
                  >
                    {lang === 'th' ? 'ลบ' : '✕'}
                  </button>
                </div>

                <div className="form-grid">
                  <div className="stack-sm">
                    <Field label="ชื่ออะไหล่" en="Part name" required error={partErr}>
                      <select
                        id={`part-select-${i}`}
                        value={p.partId}
                        onChange={(e) =>
                          updatePart(i, {
                            partId: e.target.value,
                            partOther: e.target.value === OTHER ? p.partOther : '',
                          })
                        }
                      >
                        <option value="" disabled>{lang === 'th' ? '— เลือกอะไหล่ —' : '— Pick a part —'}</option>
                        {(meta?.parts ?? []).map((o) => (
                          <option key={o.id} value={o.id}>{itemLabel(o)}</option>
                        ))}
                      </select>
                    </Field>
                    {p.partId === OTHER ? (
                      <input
                        type="text"
                        value={p.partOther}
                        maxLength={PART_OTHER_MAX}
                        onChange={(e) => updatePart(i, { partOther: e.target.value })}
                        placeholder={lang === 'th' ? 'ชื่ออะไหล่' : 'Part name'}
                        aria-label={t(`ชื่ออะไหล่อื่น รายการ ${i + 1}`, `Other part name ${i + 1}`)}
                      />
                    ) : null}
                  </div>

                  <Field
                    label="หมายเลขอะไหล่"
                    en="Part number"
                    hint={t('ไม่บังคับ — คือ "Part #" บนหน้าจอของ Tesla', 'Optional — the "Part #" on your Tesla screen')}
                    error={errors[`part-${i}-sku`]}
                  >
                    <input
                      type="text"
                      value={p.partSku}
                      maxLength={SKU_MAX}
                      onChange={(e) => updatePart(i, { partSku: e.target.value })}
                      placeholder={lang === 'th' ? 'เช่น 1932550-EC-C' : 'e.g. 1932550-EC-C'}
                      autoComplete="off"
                      aria-label={t(`หมายเลขอะไหล่ รายการ ${i + 1}`, `Part number ${i + 1}`)}
                    />
                    <Counter value={p.partSku} max={SKU_MAX} />
                  </Field>

                  {p.arrived ? (
                    <Field label="วันที่มาถึงจริง" en="Actual arrival" required error={errors[`part-${i}-arrived`]}>
                      <input
                        type="date"
                        value={p.arrivedDate}
                        min={p.orderedDate !== '' ? p.orderedDate : DATE_MIN}
                        max={today}
                        onChange={(e) => updatePart(i, { arrivedDate: e.target.value })}
                      />
                    </Field>
                  ) : null}

                  <Field
                    label={p.arrived ? 'คาดว่าจะมาถึง (ตามระบบ Tesla)' : 'คาดว่าจะมาถึง'}
                    en="Expected arrival"
                    hint={
                      p.arrived
                        ? t('วันที่ Tesla แจ้งไว้ตอนรอ — ใส่ได้ถ้ายังจำได้ เพื่อเทียบว่ามาตรงเวลาไหม', 'The date Tesla gave while you waited — add it if you remember, to compare with the actual arrival')
                        : t('วันจัดส่งโดยประมาณจากหน้าสถานะเคลม — ไม่ทราบก็เว้นได้', "Tesla's estimated delivery date on your claim status — leave blank if unknown")
                    }
                    error={errors[`part-${i}-expected`]}
                  >
                    <input
                      type="date"
                      value={p.expectedArrivalDate}
                      min={DATE_MIN}
                      onChange={(e) => updatePart(i, { expectedArrivalDate: e.target.value })}
                    />
                    {!p.arrived && p.expectedArrivalDate !== '' && p.expectedArrivalDate < today ? (
                      <span className="field-overdue" lang={lang}>
                        {t('เลยกำหนดที่ Tesla แจ้งแล้ว', 'Past the date Tesla gave')}
                      </span>
                    ) : null}
                  </Field>
                </div>

                <details
                  className="part-more"
                  open={moreOpen[i] === true}
                  onToggle={(e) => setMoreOpen((s) => ({ ...s, [i]: e.currentTarget.open }))}
                >
                  <summary lang={lang}>
                    {t('เพิ่มเติม: วันสั่งอะไหล่ · รายละเอียด (ไม่บังคับ)', 'More: order date · details (optional)')}
                  </summary>
                  <div className="form-grid" style={{ marginTop: 12 }}>
                    <Field
                      label="วันสั่งอะไหล่"
                      en="Order date"
                      hint={t('ปล่อยว่าง = นับเวลารอจากวันเปิดเคลม — ใส่เมื่ออะไหล่ถูกสั่งหลังวันเปิดเคลม', 'Leave blank to count the wait from the claim start — set it only if this part was ordered later')}
                      error={errors[`part-${i}-ordered`]}
                    >
                      <input
                        type="date"
                        value={p.orderedDate}
                        min={DATE_MIN}
                        max={today}
                        onChange={(e) => updatePart(i, { orderedDate: e.target.value })}
                      />
                    </Field>
                    <Field
                      label="รายละเอียด"
                      en="Description"
                      hint={`${t('ส่วนตัว — ไม่มีวันทำเป็นสถิติสาธารณะ', 'Private — never published')} · ${noIdentifiers}`}
                    >
                      <input
                        type="text"
                        value={p.partDescription}
                        maxLength={DESCRIPTION_MAX}
                        onChange={(e) => updatePart(i, { partDescription: e.target.value })}
                        placeholder={lang === 'th' ? 'รายละเอียด — ไม่บังคับ' : 'Description — optional'}
                        aria-label={t(`รายละเอียดอะไหล่ รายการ ${i + 1}`, `Part description ${i + 1}`)}
                      />
                      <Counter value={p.partDescription} max={DESCRIPTION_MAX} />
                    </Field>
                  </div>
                </details>
              </div>
            )
          })}
        </div>

        {/* Add-another sits BELOW the list — the natural next step after
            finishing a row; the 20 cap is surfaced inline, not at submit. */}
        {atCap ? (
          <p className="field-hint" role="status" lang={lang}>{t('ครบสูงสุด 20 อะไหล่แล้ว', 'Maximum of 20 parts reached')}</p>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" onClick={addPart} lang={lang} style={{ marginTop: 10 }}>
            {t('+ เพิ่มอะไหล่', '+ Add another part')}
          </button>
        )}
      </div>

      {/* OCR shortcut AFTER the four required answers: a helper, opt-in, honest
          about what it reads (Tesla claim-status screenshots) and where it
          runs (on-device). Collapsed so the core form stays first. */}
      {meta !== null ? (
        <details className="card card-pad ocr-shortcut">
          <summary lang={lang}>
            {t('มีภาพหน้าจอสถานะเคลม Tesla? นำเข้าอะไหล่ด้วย OCR (ประมวลผลบนเครื่อง)', 'Have a Tesla claim-status screenshot? Import parts with OCR (on-device)')}
          </summary>
          <div style={{ marginTop: 10 }}>
            <OcrImportPanel meta={meta} existingCount={realPartCount} onImport={handleOcrImport} />
          </div>
        </details>
      ) : null}


      {/* Everything optional, in ONE collapsed section: it costs effort but
          feeds no core insight, so it must never sit in the main path. It
          starts closed on every mount; the summary line (live draft) is
          what tells an owner what is already answered. */}
      <details
        className="card card-pad optional-details"
        open={extrasOpen}
        data-extras={extrasOpen ? 'open' : 'closed'}
        onToggle={(e) => setExtrasOpen(e.currentTarget.open)}
      >
        <summary lang={lang}>
          {t('เพิ่มเติม (ไม่บังคับ)', 'Optional')}
          <span className="optional-summary">{t(extras.th, extras.en)}</span>
        </summary>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <Field
            label="มีรถสำรองระหว่างซ่อม"
            en="Loaner car during repair"
            hint={t('เลือกได้ใหม่ทุกเมื่อ', 'Change your answer any time')}
            group
          >
            <div className="loaner-radios" role="radiogroup" aria-label={t('มีรถสำรองระหว่างซ่อม', 'Loaner car during repair')}>
              {(
                [
                  [true, 'มีรถสำรอง', 'Yes'],
                  [false, 'ไม่มีรถสำรอง', 'No'],
                  [null, 'ยังไม่ทราบ', 'Not sure yet'],
                ] as Array<[boolean | null, string, string]>
              ).map(([value, thLabel, enLabel]) => (
                <label key={String(value)} className="loaner-radio">
                  <input
                    type="radio"
                    name="loanerCar"
                    checked={state.loanerCar === value}
                    onChange={() => set({ loanerCar: value })}
                  />
                  <span lang={lang}>{lang === 'th' ? thLabel : enLabel}</span>
                </label>
              ))}
            </div>
          </Field>

          <Field
            label="รถยังใช้ได้ไหมระหว่างรอซ่อม"
            en="Car still usable during the wait?"
            hint={t('รถใช้ไม่ได้และไม่มีรถสำรอง = หน้าเคลมจะแสดงต้นทุนการไม่ได้ใช้รถโดยประมาณ', 'Not drivable + no loaner = the claim page shows a rough cost-of-no-car estimate')}
            group
          >
            <div className="loaner-radios" role="radiogroup" aria-label={t('รถยังใช้ได้ไหมระหว่างรอซ่อม', 'Car still usable during the wait?')}>
              {(
                [
                  ['drivable', 'ยังขับได้ / ใช้ได้', 'Still drivable'],
                  ['not_drivable', 'ใช้ไม่ได้ — จอดเก็บ', 'Not drivable — parked'],
                  ['parked_at_service', 'ส่งจอดที่ศูนย์ Tesla', 'Parked at Tesla Service'],
                  [null, 'ยังไม่ระบุ', 'Not set'],
                ] as Array<[string | null, string, string]>
              ).map(([value, thLabel, enLabel]) => (
                <label key={String(value)} className="loaner-radio">
                  <input
                    type="radio"
                    name="carUsable"
                    checked={state.carUsable === value}
                    onChange={() => set({ carUsable: value })}
                  />
                  <span lang={lang}>{lang === 'th' ? thLabel : enLabel}</span>
                </label>
              ))}
            </div>
          </Field>

          <Field label="จังหวัดที่ซ่อม" en="Province" hint={t('ไม่บังคับ', 'Optional')}>
            <select value={state.provinceId} onChange={(e) => set({ provinceId: e.target.value })}>
              <option value="">{lang === 'th' ? '— ไม่ระบุ —' : '— Not set —'}</option>
              {(meta?.provinces ?? []).map((p) => (
                <option key={p.id} value={p.id}>{itemLabel(p)}</option>
              ))}
            </select>
          </Field>

          {hasShops ? (
            <Field
              label="อู่ / ศูนย์บริการ"
              en="Shop"
              hint={t('ไม่บังคับ · ไม่มีในรายการ? เลือก "อื่น ๆ"', 'Optional · not listed? Pick "Other"')}
              error={errors.shopOther}
            >
              <select
                value={state.shopId}
                onChange={(e) =>
                  set({ shopId: e.target.value, shopOther: e.target.value === OTHER ? state.shopOther : '' })
                }
              >
                <option value="">{lang === 'th' ? '— ไม่ระบุ —' : '— Not set —'}</option>
                {(meta?.shops ?? []).map((s) => (
                  // The option says how the shop was verified: a name Tesla
                  // lists, or one the operator only states is approved.
                  <option key={s.id} value={s.id}>{shopOptionLabel(s, lang)}</option>
                ))}
                <option value={OTHER}>{lang === 'th' ? 'อื่น ๆ (ระบุเอง)' : 'Other (specify)'}</option>
              </select>
            </Field>
          ) : (
            <Field
              label="อู่ / ศูนย์บริการ (ชื่ออิสระ)"
              en="Shop name"
              hint={t('ไม่บังคับ · ยังไม่มีอู่ที่ยืนยันแล้วในระบบ', 'Optional · no verified shops yet')}
              error={errors.shopOther}
            >
              <input
                type="text"
                value={state.shopOther}
                maxLength={SHOP_MAX}
                onChange={(e) => set({ shopOther: e.target.value })}
                placeholder={lang === 'th' ? 'ชื่ออู่ / ศูนย์บริการ' : 'Shop / service center name'}
              />
              <Counter value={state.shopOther} max={SHOP_MAX} />
            </Field>
          )}

          {hasShops && shopIsOther ? (
            <Field
              label="ชื่ออู่ (อื่น ๆ)"
              en="Other shop"
              error={errors.shopOther}
              hint={t(
                'ส่วนตัว — ชื่อที่พิมพ์จะไม่ถูกเผยแพร่และไม่มีหน้าสถิติของศูนย์นี้ เคลมยังนับในสถิติตามหมวดอะไหล่และรุ่น',
                'Private — the name you type is never published and gets no shop page; your claim still counts in part and model stats',
              )}
            >
              <input
                type="text"
                value={state.shopOther}
                maxLength={SHOP_MAX}
                onChange={(e) => set({ shopOther: e.target.value })}
                placeholder={lang === 'th' ? 'ชื่ออู่ / ศูนย์บริการ' : 'Shop / service center name'}
              />
              <Counter value={state.shopOther} max={SHOP_MAX} />
            </Field>
          ) : null}

          <Field label="วันเกิดเหตุ" en="Incident date" error={errors.incidentDate} hint={t('ไม่ทราบก็เว้นได้', 'Optional')}>
            <input
              type="date"
              value={state.incidentDate}
              min={DATE_MIN}
              max={today}
              onChange={(e) => set({ incidentDate: e.target.value })}
            />
          </Field>

          <div className="span-2">
            <Field label="โน้ตเพิ่มเติม" en="Notes" hint={`${t('ส่วนตัว — ไม่มีวันทำเป็นสถิติสาธารณะ', 'Private — never published')} · ${noIdentifiers}`}>
              <textarea
                value={state.notes}
                maxLength={NOTES_MAX}
                onChange={(e) => set({ notes: e.target.value })}
                placeholder={lang === 'th' ? 'รายละเอียดที่อยากจดไว้ เช่น เลขไมล์ งานที่ทำเพิ่ม' : 'Mileage, extra work, anything you want to remember'}
              />
              <Counter value={state.notes} max={NOTES_MAX} />
            </Field>
          </div>
        </div>
      </details>

      {restoredDraft ? (
        <div className="banner banner-info" role="status">
          <span className="banner-text" lang={lang}>
            {t(
              'นำเนื้อหาที่ยังไม่ได้บันทึกกลับมาแล้ว — ตรวจสอบแล้วกดบันทึก หรือทิ้งฉบับร่าง',
              'Your unsaved entries were brought back — check them and save, or discard the draft',
            )}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={discardDraft}>
            {t('ทิ้งฉบับร่าง', 'Discard draft')}
          </button>
        </div>
      ) : null}

      {error ? <div className="banner banner-error" role="alert"><span className="banner-text">{error}</span></div> : null}

      <div className="form-actions">
        <button className="btn btn-primary" disabled={busy || saving} lang={lang}>
          {busy || saving ? (lang === 'th' ? 'กำลังบันทึก…' : 'Saving…') : submitLabel}
        </button>
        {onCancel ? (
          <button type="button" className="btn btn-ghost" onClick={requestCancel} lang={lang}>
            {lang === 'th' ? 'ยกเลิก' : 'Cancel'}
          </button>
        ) : null}
      </div>
    </form>
  )
}
