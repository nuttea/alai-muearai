/**
 * Claim detail — view, edit (PATCH; provided parts replace the whole array),
 * delete, plus the quick actions for the data that arrives later:
 * - "อะไหล่มาแล้ว" on each part without an arrival date: an inline,
 *   today-prefilled (editable) date committed via the TARGETED endpoint
 *   PATCH /api/claims/:id/parts/:key — the rest of the parts array is never
 *   sent, so a stale tab can't wipe sibling parts. The part is addressed by
 *   its stable id, so the date lands on the right part even if another tab
 *   reordered them. Focus moves to the date input when it opens.
 * - "ซ่อมเสร็จแล้ว" in the header while ongoing: the same today-editable
 *   pattern, committed via claim PATCH with ONLY completedDate. An
 *   approximate close date is fine (docs/adr/0001-approximate-completion-dates.md).
 *   The form carries NO completion field, so this page is the only place it
 *   is set: once finished, the same panel reopens as "edit" and can clear it.
 * - Tesla's expected arrival is shown per part, with how many days it is
 *   past due while the part is still waiting.
 * - Loaner answer: the private cost estimate needs an explicit "no loaner"
 *   (an unanswered question is not a "no"), so the card asks with two buttons.
 *
 * STALE EDITS: the whole-form editor sends the claim's `updatedAt`; the
 * worker refuses the save (409) if the claim changed since — another tab, or
 * a quick action — instead of letting this form overwrite that change.
 *
 * A 401 means the session ended: the session is re-probed so the sign-in
 * gate takes over (and remembers this claim to come back to).
 *
 * Parts render as ONE responsive list: aligned columns on desktop, labelled
 * cards with a full-width action on phones (no sideways scrolling to reach
 * "Arrived").
 *
 * DOCUMENT ORDER is the same at every width (one DOM, no duplicated phone
 * controls, no CSS reordering — reading, focus and visual order agree):
 * header actions → the open quick-action panel → PARTS (the waiting list
 * and "Arrived") → the optional missing-data nudge → Details → loaner /
 * cost → privacy note. The parts come first because on a phone they are
 * the commonest action; details and cost are optional reading below.
 *
 * RESUME UNSAVED EDIT (read mode): a reloaded page opens read-only, so an
 * owner's own edit draft of this claim was invisible until they pressed
 * Edit. While not editing, the page offers a notice with a resume button for
 * exactly that draft (resumableEditDraft in src/client/claimDraft.ts: same
 * owner id, mode "edit", this claim id — never another owner's).
 *
 * Tags: page, claims, parts-crud, quick-actions, missing-data, concurrency, i18n, mobile, moderation
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ClaimForm.tsx, src/client/api.ts,
 *   src/client/components/ModerationNote.tsx (HiddenNotice, issue #7),
 *          src/client/costEstimate.ts, GLOSSARY.md
 */

import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { ConfirmButton } from '../components/ConfirmButton'
import { ErrorBanner } from '../components/ErrorBanner'
import { ClaimForm, type ClaimFormInput } from '../components/ClaimForm'
import { SessionGate } from '../components/SessionGate'
import { formatDate, formatDays, formatWaiting, isoDaysBetween, partWaitDays, partWaitingDays, repairDays, todayISO } from '../dates'
import { itemDisplay, modelDisplay, partDisplay, shopDisplay } from '../meta'
import { ClaimStatusPill, HiddenPill, PartStatusPill } from '../components/StatusPill'
import { HiddenNotice } from '../components/ModerationNote'
import { useApp } from '../context'
import { ReauthPanel } from '../components/ReauthPanel'
import { useReauth } from '../useReauth'
import { REPLACEMENT_TRANSPORT_PER_DAY_THB, estimateImmobilization } from '../costEstimate'
import { getDefaultClaimDraftStore, resumableEditDraft } from '../claimDraft'
import { errorText, keepError, type KeptError } from '../errors'
import type { ClaimDTO } from '../types'

type QuickTarget = { kind: 'part'; key: string; index: number } | { kind: 'finish' } | null

/**
 * Read-mode notice for the owner's own unsaved edit of THIS claim. Shown only
 * while the page is not already editing: opening the editor restores the
 * draft exactly as before (ClaimForm's own "brought back" banner). Takes
 * `lang` as a prop so it renders without the app context.
 */
export function ResumeEditNotice({ lang, onResume }: { lang: 'th' | 'en'; onResume: () => void }) {
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  return (
    <div className="banner banner-info" role="status" data-testid="resume-edit-notice">
      <span className="banner-text" lang={lang}>
        {t(
          'คุณมีรายการแก้ไขของเคลมนี้ที่ยังไม่ได้บันทึก — เปิดตัวแก้ไขเพื่อทำต่อ',
          'You have unsaved edits for this claim — open the editor to continue',
        )}
      </span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onResume} lang={lang}>
        {t('แก้ไขต่อจากร่าง', 'Resume unsaved edit')}
      </button>
    </div>
  )
}

export function ClaimDetailPage({ claimId }: { claimId: string }) {
  const { meta, lang, session, sessionLoading, refreshSession } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const [claim, setClaim] = useState<ClaimDTO | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  // Kept errors (or validation text): translated at render, so they follow a
  // language switch instead of staying in the language of the failure.
  const [formError, setFormError] = useState<KeptError | string | null>(null)
  const [stale, setStale] = useState(false)
  // Quick actions: null = closed; otherwise which part/finish is open, with
  // an editable date defaulting to today (the dominant real case).
  const [quick, setQuick] = useState<QuickTarget>(null)
  const [quickDate, setQuickDate] = useState(todayISO())
  const [quickBusy, setQuickBusy] = useState(false)
  const [quickError, setQuickError] = useState<KeptError | string | null>(null)
  const [missingDismissed, setMissingDismissed] = useState(false)
  const [answerBusy, setAnswerBusy] = useState(false)
  // In-place re-authentication (#15): a mutation refused because the sign-in
  // ran out shows the panel below, keeps everything on screen, and replays
  // once after a same-account sign-in. Destructive actions ask again.
  const reauth = useReauth()
  const ownerId = session?.id ?? ''

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setClaim(await api.getClaim(claimId))
    } catch (err) {
      setError(err)
      if (err instanceof ApiError && err.status === 401) await refreshSession()
    } finally {
      setLoading(false)
    }
  }, [claimId, refreshSession])

  useEffect(() => {
    void load()
  }, [load])

  // When a quick action opens, put the person straight into its date field
  // (and bring it into view) — no hunting for a small control that appeared.
  useEffect(() => {
    if (quick === null) return
    const input = document.querySelector<HTMLElement>('.quick-date input[type="date"]')
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    input?.focus({ preventScroll: true })
  }, [quick])

  const saveEdit = useCallback(
    async (input: ClaimFormInput): Promise<boolean> => {
      if (!claim) return false
      setBusy(true)
      setFormError(null)
      setStale(false)
      const saved = await reauth.run(
        {
          kind: 'update',
          ownerId,
          payload: input,
          request: (payload) => api.updateClaim(claim.id, payload),
          onDone: (updated) => {
            setClaim(updated)
            setEditing(false)
          },
        },
        (err) => {
          // 409: the claim changed elsewhere since the form loaded it. The
          // typed entries stay on screen (nothing is thrown away silently);
          // the banner below offers a reload.
          if (err instanceof ApiError && err.status === 409) setStale(true)
          setFormError(keepError(err, { th: 'บันทึกไม่สำเร็จ', en: 'Save failed' }))
        },
      )
      setBusy(false)
      return saved
    },
    [claim, lang, reauth.run, ownerId],
  )

  const openQuick = useCallback(
    (target: Exclude<QuickTarget, null>) => {
      setQuickError(null)
      // Finishing defaults to today; RE-editing a finish starts from the
      // stored date. An arrival always starts from today.
      setQuickDate(target.kind === 'finish' ? (claim?.completedDate ?? todayISO()) : todayISO())
      setQuick(target)
    },
    [claim],
  )

  const commitQuick = useCallback(async () => {
    if (!claim || quick === null) return
    if (quickDate === '' || quickDate > todayISO()) {
      setQuickError(t('ใส่วันที่ที่ไม่อยู่ในอนาคต', 'Enter a date that is not in the future'))
      return
    }
    setQuickBusy(true)
    setQuickError(null)
    // The version the date was recorded against: a replay after a sign-in
    // must not land it on a claim that changed in the meantime.
    const version = claim.updatedAt
    const ok = await reauth.run(
      quick.kind === 'part'
        ? {
            kind: 'part-arrival',
            ownerId,
            payload: { arrivedDate: quickDate },
            request: (payload) => api.updatePartDates(claim.id, quick.key, payload, version),
            onDone: (updated) => setClaim(updated),
          }
        : {
            // Single-field claim PATCH: the worker merges server-side, so the
            // rest of the claim (incl. parts) is untouched. Arrivals are never
            // inferred from the finish date.
            kind: 'finish',
            ownerId,
            payload: { completedDate: quickDate, expectedUpdatedAt: version },
            request: (payload) => api.updateClaim(claim.id, payload),
            onDone: (updated) => setClaim(updated),
          },
      (err) => setQuickError(keepError(err, { th: 'บันทึกไม่สำเร็จ', en: 'Save failed' })),
    )
    if (ok) setQuick(null)
    setQuickBusy(false)
  }, [claim, quick, quickDate, lang, reauth.run, ownerId])

  /** Reopen an unfinished repair: clears the completion date, nothing else. */
  const clearFinish = useCallback(async () => {
    if (!claim) return
    setQuickBusy(true)
    setQuickError(null)
    const version = claim.updatedAt
    const ok = await reauth.run(
      {
        kind: 'reopen',
        ownerId,
        payload: { completedDate: null, expectedUpdatedAt: version },
        request: (payload) => api.updateClaim(claim.id, payload),
        onDone: (updated) => setClaim(updated),
      },
      (err) => setQuickError(keepError(err, { th: 'บันทึกไม่สำเร็จ', en: 'Save failed' })),
    )
    if (ok) setQuick(null)
    setQuickBusy(false)
  }, [claim, lang, reauth.run, ownerId])

  /** "Did the shop give you a loaner?" — one explicit answer, saved at once. */
  const answerLoaner = useCallback(
    async (loanerCar: boolean) => {
      if (!claim) return
      setAnswerBusy(true)
      await reauth.run(
        {
          kind: 'loaner',
          ownerId,
          // The version this answer was given against: a replay after a
          // sign-in must not overwrite another device's newer answer.
          payload: { loanerCar, expectedUpdatedAt: claim.updatedAt },
          request: (payload) => api.updateClaim(claim.id, payload),
          onDone: (updated) => setClaim(updated),
        },
        (err) => setFormError(keepError(err, { th: 'บันทึกไม่สำเร็จ', en: 'Save failed' })),
      )
      setAnswerBusy(false)
    },
    [claim, lang, reauth.run, ownerId],
  )

  const remove = useCallback(async () => {
    if (!claim) return
    setBusy(true)
    // Destructive: never replayed silently — after a sign-in it asks again.
    await reauth.run(
      {
        kind: 'delete-claim',
        ownerId,
        payload: claim.id,
        request: () => api.deleteClaim(claim.id),
        onDone: () => {
          window.location.hash = '#/claims'
        },
      },
      (err) => setFormError(keepError(err, { th: 'ลบเคลมไม่สำเร็จ', en: 'Delete failed' })),
    )
    setBusy(false)
  }, [claim, lang, reauth.run, ownerId])

  if (loading) {
    return (
      <div className="skeleton" aria-busy="true">
        <div className="skeleton-line w-40" />
        <div className="skeleton-line w-80" />
        <div className="skeleton-line w-60" />
      </div>
    )
  }
  // The session ended while this page was open: the gate (which remembers
  // this route) replaces a dead-end error.
  if (!sessionLoading && !session) return <SessionGate />
  if (error) return <ErrorBanner error={error} onRetry={() => void load()} />
  if (!claim) return null

  const completed = claim.status === 'completed'
  const repair = repairDays(claim)
  const today = todayISO()

  // What could still be added. While the repair is in progress a waiting
  // part is normal — only a missing Tesla expected date is worth a nudge.
  // Once finished, an arrival that was never recorded is a real gap.
  const missing: Array<{ key: string; label: string }> = []
  claim.parts.forEach((p, i) => {
    const name = partDisplay(p, meta?.parts, lang)
    if (p.arrivedDate !== null) return
    if (completed) {
      missing.push({
        key: `part-${i}`,
        label: t(
          `${name} — ซ่อมเสร็จแล้ว แต่ยังไม่ได้บันทึกวันที่อะไหล่มาถึง`,
          `${name} — repair finished, but the arrival date was never recorded`,
        ),
      })
    } else if (p.expectedArrivalDate == null) {
      missing.push({
        key: `part-${i}`,
        label: t(`${name} — ยังไม่ได้ใส่วันที่คาดว่าจะมาถึง`, `${name} — no expected arrival date yet`),
      })
    }
  })
  const showMissing = !missingDismissed && missing.length > 0

  const quickPartOpen = (i: number): boolean => quick?.kind === 'part' && quick.index === i

  const missingCard = showMissing ? (    <div className="card card-pad missing-card" role="status">
      <span className="note-title" lang={lang}>
        {t('ใส่เพิ่มได้ — ช่วยให้สถิติครบขึ้น', 'Add more when you can — it sharpens the stats')}
      </span>
      <p className="muted" lang={lang}>
        {completed
          ? t(
              'กด "อะไหล่มาแล้ว" ในรายการด้านบนเพื่อบันทึกวันที่มาถึงจริงของแต่ละชิ้น',
              'Use "Arrived" in the list above to record when each part actually arrived',
            )
          : t(
              'วันที่คาดว่าจะมาถึงจาก Tesla บอกว่าอะไหล่ชิ้นไหนเลยกำหนด และเมื่ออะไหล่มาถึงให้กด "อะไหล่มาแล้ว" ในรายการด้านบน',
              "Tesla's expected date shows which parts run past their promise. When a part arrives, tap \"Arrived\" in the list above",
            )}
      </p>
      <ul className="missing-list">
        {missing.map((m) => (
          <li key={m.key} lang={lang}>{m.label}</li>
        ))}
      </ul>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setFormError(null)
            setEditing(true)
            setMissingDismissed(true)
          }}
        >
          {t('เพิ่ม / แก้ไขอะไหล่', 'Add / edit parts')}
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => setMissingDismissed(true)}>
          {t('ปิด', 'Dismiss')}
        </button>
      </div>
    </div>
  ) : null

  // Read mode only: the owner's own unsaved edit of THIS claim (same owner
  // id, mode "edit", this claim id — nothing else qualifies) offers a resume
  // button. While editing, the form's own restored-draft banner says it.
  const resumable = editing
    ? null
    : resumableEditDraft(getDefaultClaimDraftStore(), session?.id, claimId)

  return (
    <>
      <div className="detail-head">
        <div>
          <span className="kicker" lang={lang}>{t('เคลม', 'Claim')} · {claim.id.slice(0, 8)}</span>
          <h1 className="detail-title" lang={lang}>
            {modelDisplay(claim.model, meta?.models, lang)}
            <span className="muted"> · {itemDisplay(meta?.provinces, claim.province, lang)}</span>
          </h1>
          <div className="claim-pills" style={{ marginTop: 10 }}>
            <ClaimStatusPill claim={claim} />
            {claim.isHidden ? <HiddenPill /> : null}
          </div>
          {/* Hidden by a moderator: out of the public stats, still the
              owner's to edit or delete (issue #7). */}
          {claim.isHidden ? <HiddenNotice /> : null}
        </div>
        <div className="detail-actions">
          <a className="btn btn-ghost" href="#/claims">
            {t('← ทุกเคลม', '← All claims')}
          </a>
          {!editing ? (
            <>
              {!completed ? (
                <button className="btn btn-primary" onClick={() => openQuick({ kind: 'finish' })}>
                  {t('ซ่อมเสร็จแล้ว', 'Repair finished')}
                </button>
              ) : (
                <button className="btn btn-ghost" onClick={() => openQuick({ kind: 'finish' })}>
                  {t('แก้ไขวันซ่อมเสร็จ', 'Edit finish date')}
                </button>
              )}
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setFormError(null)
                  setStale(false)
                  setEditing(true)
                }}
              >
                {t('แก้ไขเคลม + อะไหล่', 'Edit claim + parts')}
              </button>
              <ConfirmButton
                label={t('ลบเคลม', 'Delete claim')}
                confirmLabel={t('ยืนยันลบ', 'Confirm delete')}
                cancelLabel={t('ยกเลิก', 'Cancel')}
                busy={busy}
                onConfirm={() => void remove()}
              />
            </>
          ) : null}
        </div>
      </div>

      {formError ? <ErrorBanner error={errorText(formError, lang)} /> : null}

      {resumable ? (
        <ResumeEditNotice
          lang={lang}
          onResume={() => {
            setFormError(null)
            setStale(false)
            setEditing(true)
          }}
        />
      ) : null}

      {/* Finish quick action: today-prefilled editable date; an approximate
          date is explicitly allowed (ADR 0001). On a finished repair the
          same panel edits the date or reopens the repair. */}
      {quick?.kind === 'finish' ? (
        <div className="card card-pad quick-action" role="group" aria-label={t('วันซ่อมเสร็จ', 'Repair finish date')}>
          <span className="note-title" lang={lang}>{t('ซ่อมเสร็จเมื่อไหร่?', 'When was the repair finished?')}</span>
          <div className="date-quick quick-date" style={{ marginTop: 8 }}>
            <input
              type="date"
              value={quickDate}
              min={claim.submittedDate}
              max={today}
              onChange={(e) => setQuickDate(e.target.value)}
              aria-label={t('วันซ่อมเสร็จ', 'Repair completion date')}
            />
            <button className="btn btn-primary" disabled={quickBusy} onClick={() => void commitQuick()}>
              {quickBusy ? t('กำลังบันทึก…', 'Saving…') : t('บันทึก', 'Save')}
            </button>
            <button className="btn btn-ghost" onClick={() => setQuick(null)}>
              {t('ยกเลิก', 'Cancel')}
            </button>
          </div>
          <span className="field-hint" lang={lang}>
            {t('จำวันที่แน่นอนไม่ได้? ใส่วันใกล้เคียงได้เลย', 'Cannot recall the exact date? A close approximate date is fine')}
          </span>
          {completed ? (
            <div style={{ marginTop: 8 }}>
              <button className="btn btn-ghost btn-sm" disabled={quickBusy} onClick={() => void clearFinish()}>
                {t('ยังซ่อมอยู่ — ล้างวันซ่อมเสร็จ', 'Still in repair — clear the finish date')}
              </button>
            </div>
          ) : null}
          {quickError ? <span className="field-error" lang={lang}>{errorText(quickError, lang)}</span> : null}
        </div>
      ) : null}

      {editing ? (
        <>
          {missingCard}
          {stale ? (
            <div className="banner banner-error" role="alert">
              <span className="banner-text" lang={lang}>
                {t(
                  'เคลมนี้ถูกแก้ไขจากที่อื่นหลังจากที่คุณเปิดหน้านี้ (อีกแท็บ หรือปุ่มบันทึกด่วน) — การบันทึกถูกปฏิเสธเพื่อไม่ให้ทับการแก้ไขนั้น หน้านี้ยังมีสิ่งที่คุณกรอกอยู่ คัดลอกไว้ก่อนถ้าต้องการ แล้วโหลดเคลมใหม่',
                  'This claim was changed elsewhere after you opened this page (another tab, or a quick action). Your save was refused so it does not overwrite that change. What you typed is still here — copy anything you need, then reload the claim.',
                )}
              </span>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setEditing(false)
                  setStale(false)
                  void load()
                }}
              >
                {t('โหลดเคลมใหม่', 'Reload claim')}
              </button>
            </div>
          ) : null}
          <div className="card card-pad">
            <ClaimForm
              meta={meta}
              initial={claim}
              submitLabel={t('บันทึกการแก้ไข', 'Save changes')}
              busy={busy}
              error={errorText(formError, lang)}
              onSubmit={saveEdit}
              onCancel={() => setEditing(false)}
            />
          </div>
        </>
      ) : (
        <>
          <section className="section section-first">
            <div className="section-head">
              <div>
                <span className="kicker" lang={lang}>{t('อะไหล่', 'Parts')}</span>
                <h2 className="section-title" lang={lang}>{t('อะไหล่ในเคลมนี้', 'Parts in this claim')}</h2>
              </div>
              {!editing ? (
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setFormError(null)
                    setEditing(true)
                  }}
                >
                  {t('เพิ่ม / แก้ไขอะไหล่', 'Add / edit parts')}
                </button>
              ) : null}
            </div>

            {claim.parts.length === 0 ? (
              <div className="empty">
                <span className="empty-title" lang={lang}>{t('ยังไม่มีอะไหล่ในเคลมนี้', 'No parts recorded yet')}</span>
                <span className="muted" lang={lang}>
                  {t('กด "แก้ไขเคลม + อะไหล่" เพื่อเพิ่มอะไหล่ที่รอ', 'Use "Edit claim + parts" to add the parts you are waiting for')}
                </span>
              </div>
            ) : (
              <div className="card parts-list-card">
                {/* ONE list for every width: aligned columns on desktop, and
                    on phones labelled cells with a full-width action. */}
                <div className="parts-list">
                  <div className="parts-list-head" aria-hidden="true">
                    <span>{t('อะไหล่', 'Part')}</span>
                    <span>{t('คาดว่าจะมาถึง', 'Expected')}</span>
                    <span>{t('วันมาถึง', 'Arrived')}</span>
                    <span>{t('เวลารอ', 'Wait')}</span>
                    <span />
                  </div>
                  {claim.parts.map((part, i) => {
                    const waiting = part.arrivedDate === null && !completed
                    const wait = waiting
                      ? partWaitingDays(part, claim.submittedDate)
                      : partWaitDays(part, claim.submittedDate)
                    // expected − today: positive = still ahead, negative = past due.
                    const expectedDelta = part.expectedArrivalDate
                      ? isoDaysBetween(today, part.expectedArrivalDate)
                      : null
                    const open = quickPartOpen(i)
                    return (
                      <div className="part-line" key={part.id ?? i}>
                        <div className="part-cell part-cell-name" data-label={t('อะไหล่', 'Part')}>
                          <span lang={lang}>{partDisplay(part, meta?.parts, lang)}</span>
                          <PartStatusPill part={part} repairFinished={completed} />
                        </div>
                        <div className="part-cell mono" data-label={t('คาดว่าจะมาถึง', 'Expected')}>
                          {formatDate(part.expectedArrivalDate, lang)}
                          {waiting && expectedDelta !== null && expectedDelta < 0 ? (
                            <div className="field-overdue" lang={lang}>
                              {t(`เลยกำหนด ${-expectedDelta} วัน`, `${-expectedDelta} ${-expectedDelta === 1 ? 'day' : 'days'} past due`)}
                            </div>
                          ) : waiting && expectedDelta !== null && expectedDelta > 0 ? (
                            <div className="faint" lang={lang}>
                              {t(`อีก ${expectedDelta} วัน`, `in ${expectedDelta} ${expectedDelta === 1 ? 'day' : 'days'}`)}
                            </div>
                          ) : null}
                        </div>
                        <div className="part-cell mono" data-label={t('วันมาถึง', 'Arrived')}>
                          {formatDate(part.arrivedDate, lang)}
                        </div>
                        <div className="part-cell mono" data-label={t('เวลารอ', 'Wait')} lang={lang}>
                          {waiting ? formatWaiting(wait, lang) : formatDays(wait, lang)}
                        </div>
                        <div className="part-cell part-cell-action">
                          {part.arrivedDate === null && !open ? (
                            <button
                              className="btn btn-ghost btn-sm"
                              onClick={() => openQuick({ kind: 'part', key: part.id ?? String(i), index: i })}
                            >
                              {t('อะไหล่มาแล้ว', 'Arrived')}
                            </button>
                          ) : null}
                          {open ? (
                            <div
                              className="date-quick quick-date part-quick"
                              role="group"
                              aria-label={t('บันทึกวันอะไหล่มาถึง', 'Record arrival date')}
                            >
                              {/* Visible on purpose: next to the "Expected"
                                  date, the owner must see this asks for the
                                  ACTUAL arrival. */}
                              <label className="quick-label" htmlFor={`part-arrival-${i}`} lang={lang}>
                                {t('อะไหล่มาถึงจริงวันที่เท่าไหร่?', 'When did the part actually arrive?')}
                              </label>
                              <input
                                id={`part-arrival-${i}`}
                                type="date"
                                value={quickDate}
                                min={part.orderedDate ?? undefined}
                                max={today}
                                onChange={(e) => setQuickDate(e.target.value)}
                                aria-label={t('วันอะไหล่มาถึง', 'Arrival date')}
                              />
                              <button className="btn btn-primary btn-sm" disabled={quickBusy} onClick={() => void commitQuick()}>
                                {quickBusy ? '…' : t('บันทึก', 'Save')}
                              </button>
                              <button className="btn btn-ghost btn-sm" onClick={() => setQuick(null)}>
                                {t('ยกเลิก', 'Cancel')}
                              </button>
                              {quickError ? <span className="field-error" lang={lang}>{errorText(quickError, lang)}</span> : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </section>

          {missingCard}

          <section className="card card-pad details-card">
            <span className="kicker" lang={lang}>{t('รายละเอียด', 'Details')}</span>
            <div className="dl">
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('อู่ / ศูนย์บริการ', 'Shop')}</div>
                <div className="dl-value" lang={lang}>{shopDisplay(meta?.shops, claim.shopId, claim.shopOther, lang)}</div>
              </div>
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('สาเหตุที่เข้าซ่อม', 'Reason')}</div>
                <div className="dl-value" lang={lang}>
                  {itemDisplay(meta?.categories, claim.reasonId, lang)}
                  {claim.reasonOther ? ` — ${claim.reasonOther}` : ''}
                </div>
              </div>
              {claim.incidentDate ? (
                <div className="dl-row">
                  <div className="dl-label" lang={lang}>{t('วันเกิดเหตุ', 'Incident')}</div>
                  <div className="dl-value mono">{formatDate(claim.incidentDate, lang)}</div>
                </div>
              ) : null}
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('วันเปิดเคลม', 'Claim opened')}</div>
                <div className="dl-value mono">{formatDate(claim.submittedDate, lang)}</div>
              </div>
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('วันซ่อมเสร็จ', 'Completed')}</div>
                <div className="dl-value mono">
                  {claim.completedDate ? formatDate(claim.completedDate, lang) : t('ยังไม่เสร็จ · Ongoing', 'Ongoing')}
                </div>
              </div>
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('ระยะเวลาซ่อม', 'Repair duration')}</div>
                <div className="dl-value mono">
                  {completed && repair !== null
                    ? formatDays(repair, lang)
                    : claim.submittedDate
                      ? t('ยังอยู่ระหว่างดำเนินการ', 'Ongoing')
                      : '—'}
                </div>
              </div>
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('มีรถสำรอง', 'Loaner car')}</div>
                <div className="dl-value" lang={lang}>
                  {/* Tri-state: null is unknown ("—"), never shown as "no". */}
                  {claim.loanerCar === true
                    ? t('มี', 'Yes')
                    : claim.loanerCar === false
                      ? t('ไม่มี', 'No')
                      : '—'}
                </div>
              </div>
              <div className="dl-row">
                <div className="dl-label" lang={lang}>{t('รถระหว่างรอซ่อม', 'Car during the wait')}</div>
                <div className="dl-value" lang={lang}>
                  {/* Tri-state: null is unknown ("—"), never shown as "drivable". */}
                  {claim.carUsable === 'drivable'
                    ? t('ยังขับได้ / ใช้ได้', 'Still drivable')
                    : claim.carUsable === 'not_drivable'
                      ? t('ใช้ไม่ได้ — จอดเก็บ', 'Not drivable — parked')
                      : claim.carUsable === 'parked_at_service'
                        ? t('ส่งจอดที่ศูนย์ Tesla', 'Parked at Tesla Service')
                        : '—'}
                </div>
              </div>
              {claim.notes ? (
                <div className="dl-row">
                  <div className="dl-label" lang={lang}>{t('โน้ตส่วนตัว', 'Private notes')}</div>
                  <div className="dl-value notes" lang={lang}>{claim.notes}</div>
                </div>
              ) : null}
            </div>
          </section>

          {(() => {
            const immobilized =
              claim.carUsable === 'not_drivable' || claim.carUsable === 'parked_at_service'
            if (!immobilized) return null
            // Unanswered loaner question: ask — an estimate that quietly
            // assumes "no loaner" would be a guess presented as a number.
            if (claim.loanerCar === null) {
              return (
                <section className="section">
                  <div className="card card-pad cost-card" role="group" aria-label={t('รถสำรอง', 'Loaner car')}>
                    <span className="kicker" lang={lang}>{t('รถสำรอง', 'Loaner car')}</span>
                    <span className="note-title" lang={lang}>
                      {t('ศูนย์ให้รถสำรองคุณระหว่างซ่อมไหม?', 'Did the shop give you a loaner while it is repaired?')}
                    </span>
                    <p className="muted" lang={lang}>
                      {t(
                        'ตอบหนึ่งคำตอบ แล้วหน้านี้จะแสดงต้นทุนการไม่ได้ใช้รถโดยประมาณ (เฉพาะคุณเห็น)',
                        'Answer once and this page shows a rough cost of being without the car (only you see it).',
                      )}
                    </p>
                    <div className="date-quick">
                      <button className="btn btn-ghost" disabled={answerBusy} onClick={() => void answerLoaner(false)}>
                        {t('ไม่มีรถสำรอง', 'No loaner')}
                      </button>
                      <button className="btn btn-ghost" disabled={answerBusy} onClick={() => void answerLoaner(true)}>
                        {t('มีรถสำรอง', 'Had a loaner')}
                      </button>
                    </div>
                  </div>
                </section>
              )
            }
            // Private cost-of-no-car estimate (never in public stats): only
            // for an owner who said NO loaner. The window stops at a recorded
            // repair completion.
            const est = estimateImmobilization(claim)
            if (est === null) return null
            return (
              <section className="section">
                <div className="card card-pad cost-card">
                  <span className="kicker" lang={lang}>{t('ต้นทุนการไม่ได้ใช้รถ (ส่วนตัว)', 'Cost of not having the car (private)')}</span>
                  <span className="note-title" lang={lang}>
                    {t(
                      `รถใช้ไม่ได้มา ${est.days} วัน (${formatDate(est.windowStart, lang)} → ${formatDate(est.windowEnd, lang)})`,
                      `The car was unusable for ${est.days} ${est.days === 1 ? 'day' : 'days'} (${formatDate(est.windowStart, lang)} → ${formatDate(est.windowEnd, lang)})`,
                    )}
                  </span>
                  <p className="cost-line" lang={lang}>
                    {t(
                      `ค่าเดินทางทดแทนโดยประมาณ ${est.days} × ~${REPLACEMENT_TRANSPORT_PER_DAY_THB.toLocaleString()}฿ ≈ ~${est.totalThb.toLocaleString()} บาท`,
                      `Estimated replacement transport: ${est.days} × ~${REPLACEMENT_TRANSPORT_PER_DAY_THB.toLocaleString()}฿ ≈ ~${est.totalThb.toLocaleString()} THB`,
                    )}
                  </p>
                  {est.ongoing ? (
                    <p className="field-overdue" lang={lang}>
                      {t('อะไหล่ยังไม่มา — ตัวเลขนี้เพิ่มขึ้นทุกวันที่รถยังจอดซ่อม', 'Parts are still outstanding — this figure climbs every day the car stays in the shop.')}
                    </p>
                  ) : null}
                  <p className="field-hint" lang={lang}>
                    {t(
                      `สมมติฐาน: ค่าเดินทางทดแทน ~${REPLACEMENT_TRANSPORT_PER_DAY_THB}฿/วัน — ประมาณการหยาบ ๆ เพื่อให้เห็นภาพเท่านั้น ไม่ใช่ตัวเลขจริง และไม่มีวันแสดงในสถิติสาธารณะ`,
                      `Assumption: ~${REPLACEMENT_TRANSPORT_PER_DAY_THB} THB/day replacement transport — a deliberately rough picture, not a real quote, and never shown in public stats.`,
                    )}
                  </p>
                </div>
              </section>
            )
          })()}

          <section className="section">
            <div className="card card-pad note-card">
              <span className="note-title" lang={lang}>{t('ความเป็นส่วนตัวของเคลมนี้', 'Privacy of this claim')}</span>
              <p lang={lang}>
                {t(
                  'สถิติสาธารณะรวมเคลมนี้เป็นส่วนรวม (มัธยฐาน) เท่านั้น — ไม่มีใครเห็นว่าเคลมนี้เป็นของคุณ โน้ตส่วนตัวไม่มีวันถูกเผยแพร่ ผู้ดูแลระบบที่ได้รับอนุญาตเห็นเคลมได้เพื่อกลั่นกรองเนื้อหา และคุณลบเคลมนี้ได้เองทุกเมื่อ',
                  'Public stats include this claim only as part of medians — nobody can see it is yours, and private notes are never published. Authorised moderators can see claims to remove abuse, and you can delete this claim yourself at any time.',
                )}
              </p>
            </div>
          </section>
        </>
      )}
      {/* Asks for a sign-in in place when a save was refused because the
          sign-in ran out; nothing above it unmounts (#15). */}
      <ReauthPanel controller={reauth} />

    </>
  )
}
