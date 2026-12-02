/**
 * Moderation — admin-only: every claim, hide/restore from public stats.
 * ClaimAdminDTO carries userId (owner email is not exposed).
 *
 * Every hide/restore REQUIRES a short note (inline form, both languages): the
 * worker refuses the action without one and appends it to the append-only
 * moderation_log, which each row's "History" toggle shows to the admin.
 *
 * Tags: page, admin, moderation, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts, src/shared/api.ts (ClaimAdminDTO,
 *   ModerationLogEntryDTO), src/client/components/ModerationNote.tsx,
 *   src/client/components/ModerationContent.tsx ("Review content": the full
 *   claim — parts, dates, typed shop text, notes — rendered ONLY for the
 *   admin, from the admin DTO; the owner endpoint is not loosened),
 *   migrations/0008_moderation_log.sql, tests/client/moderationCopy.test.tsx,
 *   tests/client/moderationContent.test.tsx
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { ErrorBanner } from '../components/ErrorBanner'
import { errorText, keepError, type KeptError } from '../errors'
import { useApp } from '../context'
import { formatDate, formatDays, partWaitDays, repairDays } from '../dates'
import { itemDisplay, modelDisplay, shopDisplay } from '../meta'
import { ModerationContent } from '../components/ModerationContent'
import { ModerationLogList, ModerationNoteForm } from '../components/ModerationNote'
import type { ClaimAdminDTO, ModerationLogEntryDTO } from '../types'
import { ClaimStatusPill, HiddenPill } from '../components/StatusPill'

type Filter = 'all' | 'ongoing' | 'completed' | 'hidden'

const FILTERS: Array<{ id: Filter; th: string; en: string }> = [
  { id: 'all', th: 'ทั้งหมด', en: 'All' },
  { id: 'ongoing', th: 'กำลังซ่อม', en: 'Ongoing' },
  { id: 'completed', th: 'ซ่อมเสร็จ', en: 'Completed' },
  { id: 'hidden', th: 'ถูกซ่อน', en: 'Hidden' },
]

export function ModerationPage() {
  const { session, sessionLoading, meta, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const [claims, setClaims] = useState<ClaimAdminDTO[]>([])
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  // Kept, not pre-translated: re-translated at render on a language switch.
  const [rowError, setRowError] = useState<KeptError | null>(null)
  /** The claim whose note form is open ({ id, hidden: the target state }). */
  const [noteFor, setNoteFor] = useState<{ id: string; hidden: boolean } | null>(null)
  /** The claim whose moderation log is expanded. */
  const [logFor, setLogFor] = useState<string | null>(null)
  /** The claim whose full content ("Review content") is expanded. */
  const [contentFor, setContentFor] = useState<string | null>(null)
  /** Loaded logs by claim id; null = the load failed, [] = no actions yet. */
  const [logEntries, setLogEntries] = useState<Record<string, ModerationLogEntryDTO[] | null>>({})

  const isAdmin = session?.isAdmin === true

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setClaims(await api.adminListClaims())
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (isAdmin) void load()
    else if (!sessionLoading) setLoading(false)
  }, [isAdmin, sessionLoading, load])

  const visible = useMemo(() => {
    let rows = claims
    if (filter === 'ongoing') rows = rows.filter((c) => c.status === 'ongoing' && !c.isHidden)
    if (filter === 'completed') rows = rows.filter((c) => c.status === 'completed' && !c.isHidden)
    if (filter === 'hidden') rows = rows.filter((c) => c.isHidden)
    const q = query.trim().toLowerCase()
    if (q !== '') {
      rows = rows.filter((c) =>
        [
          modelDisplay(c.model, meta?.models, lang),
          itemDisplay(meta?.provinces, c.province, lang),
          shopDisplay(meta?.shops, c.shopId, c.shopOther, lang),
          itemDisplay(meta?.categories, c.reasonId, lang),
          c.reasonOther ?? '',
          c.userId,
        ]
          .join(' ')
          .toLowerCase()
          .includes(q),
      )
    }
    return rows
  }, [claims, filter, query, meta, lang])

  const setHidden = useCallback(
    async (claim: ClaimAdminDTO, hidden: boolean, note: string) => {
      setRowBusy(claim.id)
      setRowError(null)
      try {
        if (hidden) await api.adminHideClaim(claim.id, note)
        else await api.adminRestoreClaim(claim.id, note)
      } catch (err) {
        setRowError(keepError(err, { th: 'ทำรายการไม่สำเร็จ', en: 'The action failed' }))
        setRowBusy(null)
        return
      }
      // The action SUCCEEDED from here on: a failing history load below must
      // never turn it into "The action failed".
      setClaims((rows) => rows.map((c) => (c.id === claim.id ? { ...c, isHidden: hidden } : c)))
      setNoteFor(null)
      // The action was logged server-side: show it right away.
      setLogFor(claim.id)
      setLogEntries((all) => ({ ...all, [claim.id]: [] }))
      try {
        const entries = await api.adminClaimLog(claim.id)
        setLogEntries((all) => ({ ...all, [claim.id]: entries }))
      } catch {
        // null = the history could not be loaded (the list says so); the
        // moderator can toggle history closed and open to try again.
        setLogEntries((all) => ({ ...all, [claim.id]: null }))
      } finally {
        setRowBusy(null)
      }
    },
    [lang],
  )

  const toggleLog = useCallback(async (claimId: string) => {
    if (logFor === claimId) {
      setLogFor(null)
      return
    }
    setLogFor(claimId)
    if (logEntries[claimId] === undefined) {
      try {
        const entries = await api.adminClaimLog(claimId)
        setLogEntries((all) => ({ ...all, [claimId]: entries }))
      } catch {
        setLogEntries((all) => ({ ...all, [claimId]: null }))
      }
    }
  }, [logFor, logEntries])

  if (!sessionLoading && !isAdmin) {
    return (
      <div className="empty">
        <span className="empty-title" lang={lang}>{lang === 'th' ? 'สำหรับผู้ดูแลระบบ' : 'Admins only'}</span>
        <span className="muted" lang={lang}>
          {lang === 'th' ? 'หน้านี้ใช้ได้เฉพาะบัญชีผู้ดูแล' : 'This page requires an administrator account.'}
        </span>
        <a className="btn btn-ghost" href="#/">
          {lang === 'th' ? '← กลับหน้าสถิติ' : '← Back to stats'}
        </a>
      </div>
    )
  }

  const hiddenCount = claims.filter((c) => c.isHidden).length

  return (
    <>
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{t('การกลั่นกรอง', 'Moderation')}</span>
          <h1 className="section-title" lang={lang}>
            {lang === 'th' ? 'กลั่นกรองเคลม' : 'Moderate claims'}
          </h1>
          <p className="section-sub" lang={lang}>
            {lang === 'th'
              ? `ทั้งหมด ${claims.length} เคลม · ถูกซ่อน ${hiddenCount} — เคลมที่ถูกซ่อนจะไม่ถูกนับในสถิติสาธารณะ`
              : `${claims.length} claims · ${hiddenCount} hidden — hidden claims are excluded from public stats`}
          </p>
        </div>
      </div>

      <div className="toolbar">
        <div className="chip-row" role="tablist">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              className={filter === f.id ? 'chip is-active' : 'chip'}
              onClick={() => setFilter(f.id)}
            >
              {lang === 'th' ? f.th : f.en}
            </button>
          ))}
        </div>
        <input
          className="search-input"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={lang === 'th' ? 'ค้นรุ่น/จังหวัด/อู่/สาเหตุ…' : 'Search model/province/shop/reason…'}
        />
      </div>

      {rowError ? <ErrorBanner error={errorText(rowError, lang)} /> : null}
      {error ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}

      {loading || sessionLoading ? (
        <div className="admin-list">
          {[0, 1, 2].map((i) => (
            <div className="skeleton" key={i}>
              <div className="skeleton-line w-60" />
              <div className="skeleton-line w-40" />
            </div>
          ))}
        </div>
      ) : error ? null : visible.length === 0 ? (
        <div className="empty">
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ไม่มีเคลมที่ตรงกับตัวกรอง' : 'No claims match the filter'}
          </span>
        </div>
      ) : (
        <div className="admin-list">
          {visible.map((claim) => {
            const repair = repairDays(claim)
            const waits = claim.parts
              .map((p) => partWaitDays(p, claim.submittedDate))
              .filter((d): d is number => d !== null)
            const longestWait = waits.length > 0 ? Math.max(...waits) : null
            return (
              <div className={claim.isHidden ? 'admin-row is-hidden' : 'admin-row'} key={claim.id}>
                <div className="admin-row-main">
                  <span className="admin-row-title" lang={lang}>
                    {modelDisplay(claim.model, meta?.models, lang)}
                    <span className="faint"> · {itemDisplay(meta?.provinces, claim.province, lang)}</span>
                  </span>
                  <span className="admin-row-sub mono">{claim.userId.slice(0, 12)}…</span>
                </div>
                <div className="admin-row-cell" lang={lang}>
                  <ClaimStatusPill claim={claim} />{' '}
                  <span className="faint">
                    {formatDate(claim.submittedDate, lang)}
                    {repair !== null ? ` · ${formatDays(repair, lang)}` : ''}
                    {longestWait !== null ? ` · ⏳ ${formatDays(longestWait, lang)}` : ''}
                  </span>
                  <div style={{ marginTop: 6 }}>
                    {shopDisplay(meta?.shops, claim.shopId, claim.shopOther, lang)}
                    {' · '}
                    {itemDisplay(meta?.categories, claim.reasonId, lang)}
                    {claim.reasonOther ? ` — ${claim.reasonOther}` : ''}
                  </div>
                </div>
                <div className="admin-row-cell">
                  {claim.isHidden ? <HiddenPill /> : <span className="faint">{lang === 'th' ? 'อยู่ในสถิติสาธารณะ' : 'In public stats'}</span>}
                </div>
                <div className="admin-row-actions">
                  <button
                    className="btn btn-ghost btn-sm"
                    lang={lang}
                    aria-expanded={contentFor === claim.id}
                    onClick={() => setContentFor(contentFor === claim.id ? null : claim.id)}
                  >
                    {contentFor === claim.id ? t('ซ่อนเนื้อหา', 'Hide content') : t('ตรวจเนื้อหา', 'Review content')}
                  </button>
                  {claim.isHidden ? (
                    <button
                      className="btn btn-ghost btn-sm"
                      lang={lang}
                      disabled={rowBusy === claim.id}
                      onClick={() => {
                        setNoteFor({ id: claim.id, hidden: false })
                      }}
                    >
                      {t('กู้คืน', 'Restore')}
                    </button>
                  ) : (
                    <button
                      className="btn btn-danger btn-sm"
                      lang={lang}
                      disabled={rowBusy === claim.id}
                      onClick={() => setNoteFor({ id: claim.id, hidden: true })}
                    >
                      {t('ซ่อนจากสาธารณะ', 'Hide from stats')}
                    </button>
                  )}
                  <button
                    className="btn btn-ghost btn-sm"
                    lang={lang}
                    aria-expanded={logFor === claim.id}
                    onClick={() => void toggleLog(claim.id)}
                  >
                    {logFor === claim.id ? t('ซ่อนประวัติ', 'Hide history') : t('ประวัติ', 'History')}
                  </button>
                </div>
                {noteFor?.id === claim.id || logFor === claim.id || contentFor === claim.id ? (
                  <div className="admin-row-extra">
                    {contentFor === claim.id ? <ModerationContent claim={claim} /> : null}
                    {noteFor?.id === claim.id ? (
                      /* Full-width row: the input and both buttons fit a 390px phone. */
                      <ModerationNoteForm
                        action={noteFor.hidden ? 'hide' : 'restore'}
                        busy={rowBusy === claim.id}
                        onSubmit={(note) => void setHidden(claim, noteFor.hidden, note)}
                        onCancel={() => setNoteFor(null)}
                      />
                    ) : null}
                    {logFor === claim.id ? (
                      <>
                        <span className="note-title" lang={lang}>{t('ประวัติการกลั่นกรอง', 'Moderation log')}</span>
                        <ModerationLogList entries={logEntries[claim.id] ?? []} />
                        {logEntries[claim.id] === null ? (
                          <span className="field-error" lang={lang}>{t('โหลดประวัติไม่สำเร็จ', 'Could not load the history')}</span>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
