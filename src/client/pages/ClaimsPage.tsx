/**
 * My Claims — the signed-in owner's claims, ONGOING FIRST.
 *
 * The page someone comes back to after weeks: the repairs still in progress
 * (the ones with something to update) sort above the finished ones, and an
 * ongoing-first filter hides the history by default. The reviewer found a
 * newest-first list made "which claim did I need to update?" a search task.
 *
 * A 401 here means the session ended since the page loaded: the session is
 * re-probed (context.refreshSession) so the sign-in gate takes over, instead
 * of offering a retry that can never succeed.
 *
 * Tags: page, claims, owner, sorting, return-journey, i18n
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/components/ClaimCard.tsx, src/client/components/SessionGate.tsx,
 *          src/client/context.tsx (refreshSession), tests/client/claimsSort.test.ts
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api'
import { ClaimCard } from '../components/ClaimCard'
import { ErrorBanner } from '../components/ErrorBanner'
import { SessionGate } from '../components/SessionGate'
import { useApp } from '../context'
import type { Claim } from '../types'

export type ClaimFilter = 'ongoing' | 'all'

/** An owner's claims: still in repair first, then newest claim first. */
export function sortClaimsForOwner(claims: readonly Claim[]): Claim[] {
  return [...claims].sort((a, b) => {
    const aDone = a.status === 'completed'
    const bDone = b.status === 'completed'
    if (aDone !== bDone) return aDone ? 1 : -1
    return (b.submittedDate ?? '').localeCompare(a.submittedDate ?? '')
  })
}

export function ClaimsPage() {
  const { session, sessionLoading, meta, lang, refreshSession } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const [claims, setClaims] = useState<Claim[]>([])
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<ClaimFilter>('ongoing')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setClaims(sortClaimsForOwner(await api.listClaims()))
    } catch (err) {
      setError(err)
      // The session may have ended since the page loaded: let the gate react.
      if (err instanceof ApiError && err.status === 401) await refreshSession()
    } finally {
      setLoading(false)
    }
  }, [refreshSession])

  useEffect(() => {
    if (session) void load()
    else if (!sessionLoading) setLoading(false)
  }, [session, sessionLoading, load])

  const ongoing = claims.filter((c) => c.status !== 'completed')
  const completed = claims.length - ongoing.length
  const visible = useMemo(() => (filter === 'ongoing' ? ongoing : claims), [filter, ongoing, claims])

  const countLabel = (n: number): string => (lang === 'th' ? `${n} เคลม` : `${n} ${n === 1 ? 'claim' : 'claims'}`)

  return (
    <>
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{t('เคลมของฉัน', 'My claims')}</span>
          <h1 className="section-title" lang={lang}>{t('เคลมของฉัน', 'My claims')}</h1>
          <p className="section-sub" lang={lang}>
            {!sessionLoading && claims.length > 0
              ? lang === 'th'
                ? `${countLabel(claims.length)} · กำลังซ่อม ${ongoing.length} · ซ่อมเสร็จ ${completed}`
                : `${countLabel(claims.length)} · ${ongoing.length} in repair · ${completed} finished`
              : t(
                  'เคลมซ่อมของคุณจะปรากฏที่นี่ — อัปเดตได้ทุกเมื่อเมื่ออะไหล่มาถึงหรือซ่อมเสร็จ',
                  'Your claims will appear here — update them any time a part arrives or the repair finishes.',
                )}
          </p>
        </div>
        <a className="btn btn-primary" href="#/claims/new" lang={lang}>
          {t('+ เพิ่มเคลม', '+ Add a claim')}
        </a>
      </div>

      {error ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}

      {loading || sessionLoading ? (
        <div className="claim-list" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div className="skeleton" key={i}>
              <div className="skeleton-line w-40" />
              <div className="skeleton-line w-80" />
              <div className="skeleton-line w-60" />
            </div>
          ))}
        </div>
      ) : !session ? (
        <SessionGate />
      ) : claims.length === 0 ? (
        <div className="empty">
          <span className="empty-title" lang={lang}>{t('ยังไม่มีเคลม', 'No claims yet')}</span>
          <span className="muted" lang={lang}>
            {t(
              'เพิ่มอะไหล่ที่ต้องรอ — ตอบ 4 ข้อ แล้วกดบันทึก',
              'Add a part you had to wait for — four quick answers, then save.',
            )}
          </span>
          <a className="btn btn-primary" href="#/claims/new" lang={lang}>
            {t('+ เพิ่มเคลม', '+ Add a claim')}
          </a>
        </div>
      ) : (
        <>
          {completed > 0 ? (
            <div className="chip-row claim-filter" role="group" aria-label={t('กรองเคลม', 'Filter claims')}>
              <button
                type="button"
                className={filter === 'ongoing' ? 'chip is-active' : 'chip'}
                aria-pressed={filter === 'ongoing'}
                onClick={() => setFilter('ongoing')}
                lang={lang}
              >
                {t(`กำลังซ่อม ${ongoing.length}`, `${ongoing.length} in repair`)}
              </button>
              <button
                type="button"
                className={filter === 'all' ? 'chip is-active' : 'chip'}
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
                lang={lang}
              >
                {t(`ทั้งหมด ${claims.length}`, `All ${claims.length}`)}
              </button>
            </div>
          ) : null}
          <div className="claim-list">
            {visible.map((claim) => (
              <ClaimCard key={claim.id} claim={claim} meta={meta} href={`#/claims/${claim.id}`} />
            ))}
          </div>
          {filter === 'ongoing' && ongoing.length === 0 ? (
            <p className="muted" lang={lang}>
              {t('ไม่มีเคลมที่กำลังซ่อม — ดูประวัติได้ที่ "ทั้งหมด"', 'Nothing in repair right now — see "All" for your history.')}
            </p>
          ) : null}
          <details className="install-tip">
            <summary lang={lang}>{t('กลับมาอัปเดตง่าย ๆ: เพิ่มทางลัดไปที่หน้าจอหลัก', 'Come back easily: add this page to your home screen')}</summary>
            <p className="field-hint" lang={lang}>
              {t(
                'เปิดเมนูของเบราว์เซอร์ แล้วเลือก "เพิ่มไปที่หน้าจอหลัก" (Add to Home screen) — ทางลัดจะเปิดหน้านี้โดยตรง การเข้าสู่ระบบจะจดจำเครื่องนี้ไว้ และขอรหัสกู้คืนเมื่อหมดอายุ',
                'Open the browser menu and choose "Add to Home screen" — the shortcut opens this page directly. Your sign-in is remembered on this device, and the recovery key is asked for when it expires.',
              )}
            </p>
          </details>
        </>
      )}
    </>
  )
}
