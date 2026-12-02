/**
 * Public landing — GET /api/stats aggregate only. Statistics are DISABLED BY
 * DESIGN by default (anti-differencing), so this page renders the honest
 * insufficient_data state the worker returns. Its own fallback copy matches
 * the worker's note: stats do NOT "unlock with more reports" (an earlier,
 * wrong story) — they return only with a privacy design that withstands
 * long-term observation. Where the deployment opts in (STATS_ENABLED="true",
 * dev only today) the page also renders bar charts for three rankings —
 * slowest parts, repair duration by model, and by cause — medians only,
 * ≥5 distinct claims per value, rounded counts, canonical labels only.
 * No per-report data exists here by design (privacy), and an
 * independent-community disclaimer is always visible. It links to the public
 * browsing pages (issue #6): #/shops and #/parts/:id, which read the same
 * payload and the same gates.
 *
 * "Your waits" (issue #5, T4) is the one PRIVATE block: for a signed-in
 * owner with at least one claim part, their own waits next to the public
 * medians for the same part KIND. It is computed on the device from the
 * owner's own GET /api/claims and the public /api/stats — no other request,
 * nothing in telemetry, and only figures the server already published (a
 * withheld median reads as "not enough reports yet", never a number). The
 * block is not rendered at all for a signed-out visitor or without claims.
 *
 * The list behind it is OWNER-TAGGED ({ ownerId, claims }): it is fetched for
 * the session id the page shows, a late answer is ignored when the session
 * changed meanwhile, and the block renders only while the tag equals the
 * current session id — so a sign-in in another tab can never show one
 * account's waits under another (see src/worker/auth/expectedOwner.ts).
 *
 * Tags: page, stats, public, privacy, i18n, add-claim-intent, shops, parts,
 *       member-insight, issue-5, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/returnTo.ts (add-claim intention),
 *          src/shared/api.ts (StatsResponse), src/client/components/Stat.tsx,
 *          src/worker/stats/aggregate.ts (emptyStats note — keep in sync),
 *          src/client/memberInsight.ts (Your waits),
 *          src/worker/auth/expectedOwner.ts (account change in another tab)
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { clearClaimIntent, rememberClaimIntent } from '../returnTo'
import { BarList, type BarListItem } from '../components/BarList'
import { ErrorBanner } from '../components/ErrorBanner'
import { Stat } from '../components/Stat'
import { useApp } from '../context'
import {
  buildMemberInsight,
  describeMemberInsight,
  memberInsightCardCopy,
  memberInsightSummary,
} from '../memberInsight'
import { shopVerificationShort } from '../shopLabels'
import type { ClaimDTO, MetaItem, StatsDimensionRow, StatsResponse } from '../types'

/**
 * The private claim list, tagged with the account it belongs to: it may be
 * shown only while the session shows that same account.
 */
interface OwnerClaims {
  ownerId: string
  claims: ClaimDTO[]
}

export function StatsPage() {
  const { session, sessionLoading, lang, meta } = useApp()
  const [stats, setStats] = useState<StatsResponse | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  /** The signed-in owner's own claims — input of the private "Your waits" card only. */
  const [ownClaims, setOwnClaims] = useState<OwnerClaims | null>(null)
  // Read live when a claim list arrives: the account the page shows THEN
  // decides whether the list may be shown (see the effect below).
  const shownOwnerId = useRef<string | null>(null)
  shownOwnerId.current = sessionLoading ? null : (session?.id ?? null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStats(await api.fetchStats())
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // A signed-out visitor back on this page has left the sign-in flow without
  // signing in: the add-claim intention they recorded here is stale, so it
  // must not fire on some later, unrelated sign-in. (The CTAs below record
  // it in their click handlers and then leave this page, so it survives.)
  const signedOut = !sessionLoading && !session
  useEffect(() => {
    if (signedOut) clearClaimIntent()
  }, [signedOut])

  // Private "Your waits" input: the owner's own, already owner-scoped claim
  // list. Fetched only for a signed-in visitor, keyed by the session id the
  // list was asked FOR; a failure leaves the card unrendered (no retry UI of
  // its own — it is a bonus, not the page).
  //
  // OWNER-TAGGED: the list is stored as { ownerId, claims }, never as a bare
  // array. Another tab may sign in as somebody else while this page is still
  // mounted: then the fetch answers THAT account's claims under a cookie the
  // page did not choose. So a late answer is ignored unless the page still
  // shows the account it was asked for, the cache is dropped on any account
  // change, and the card renders only for the owner the session shows now.
  const ownerId = sessionLoading ? null : (session?.id ?? null)
  useEffect(() => {
    // Not signed in (or the gate is deciding): nothing private is kept.
    if (ownerId === null) {
      setOwnClaims(null)
      return
    }
    // An account change drops the previous owner's list before the new one
    // arrives — nothing of one account is ever shown under another.
    setOwnClaims(null)
    let cancelled = false
    api
      .listClaims()
      .then((list) => {
        if (cancelled) return
        // The answer belongs to whoever the cookie was at request time; show
        // it only if that is still the account on screen.
        if (shownOwnerId.current !== ownerId) return
        setOwnClaims({ ownerId, claims: list })
      })
      .catch(() => {
        if (!cancelled) setOwnClaims(null)
      })
    return () => {
      cancelled = true
    }
  }, [ownerId])

  const s = stats?.summary ?? null
  const insufficient = stats != null && stats.status !== 'ok'
  // Publication is closed in this environment (production): say so, instead of
  // talking about sample sizes or a "first case".
  const statsOff = stats?.publication === 'off'
  const breakdowns = stats?.status === 'ok' ? stats.breakdowns : null
  const partWait = breakdowns?.partWait ?? []
  const waiting = breakdowns?.waiting ?? []

  /** Display label for a canonical meta id (free text is never published). */
  const metaLabel = (list: MetaItem[] | undefined, id: string, fallback: string): string => {
    const hit = list?.find((entry) => entry.id === id)
    if (hit) return lang === 'th' ? hit.th : hit.en
    return id === 'other' ? fallback : id
  }
  const partLabel = (partId: string): string =>
    metaLabel(meta?.parts, partId, lang === 'th' ? 'อะไหล่อื่น ๆ' : 'Other part')
  const modelLabel = (id: string): string =>
    metaLabel(meta?.models, id, lang === 'th' ? 'รุ่นอื่น ๆ' : 'Other model')
  const reasonLabel = (id: string): string =>
    metaLabel(meta?.categories, id, lang === 'th' ? 'เหตุผลอื่น ๆ' : 'Other reason')

  const insightMeta = { partLabel }
  // The private card is fed ONLY from a list that belongs to the account the
  // session shows right now — never from a previous owner's kept-around list.
  const shownClaims = ownClaims !== null && ownClaims.ownerId === ownerId ? ownClaims.claims : []
  const insightRows = buildMemberInsight(shownClaims, stats, new Date(), insightMeta)
  const insightCopy = memberInsightCardCopy(lang)
  const insightSummary = memberInsightSummary(insightRows, insightMeta, lang)

  const days = (n: number): string => (lang === 'th' ? `${n} วัน` : `${n} days`)
  const claims = (n: number): string => (lang === 'th' ? `${n} เคลม` : `${n} claims`)

  /** Bars for the part ranking (median completed wait: clock start → arrival). */
  const partItems: BarListItem[] = partWait.map((r) => ({
    id: r.partId,
    label: partLabel(r.partId),
    value: r.medianWaitDays,
    valueLabel: days(r.medianWaitDays),
    subLabel: claims(r.claims),
  }))

  /**
   * Bars for the shortage board: median days waited SO FAR, per part people
   * are still waiting on. The sub-line carries the open-case count and, when
   * enough owners gave a Tesla date, how many are already past it.
   */
  const waitingItems: BarListItem[] = waiting.map((r) => ({
    id: r.partId,
    label: partLabel(r.partId),
    value: r.medianWaitingDays,
    valueLabel: days(r.medianWaitingDays),
    subLabel:
      `${lang === 'th' ? 'กำลังรอ' : 'waiting'} ${claims(r.waitingClaims)}` +
      (r.pastExpectedShare !== null
        ? ` · ${lang === 'th' ? 'เลยกำหนด' : 'past due'} ${r.pastExpectedShare}%`
        : ''),
  }))

  /** "Kept or slipped" against Tesla's date, as one plain sentence. */
  const slipSentence: string | null =
    s?.expectedKeptShare === null || s === null || s.expectedKeptShare === null
      ? null
      : lang === 'th'
        ? `ของที่มาถึงแล้วและมีกำหนดจาก Tesla: ${s.expectedKeptShare}% มาตามกำหนด${
            s.medianSlipDays === null
              ? ''
              : s.medianSlipDays === 0
                ? ' (มัธยฐานตรงกำหนดพอดี)'
                : s.medianSlipDays > 0
                  ? ` (มัธยฐานช้ากว่ากำหนด ${s.medianSlipDays} วัน)`
                  : ` (มัธยฐานเร็วกว่ากำหนด ${-s.medianSlipDays} วัน)`
          }`
        : `Of the parts that have arrived and had a Tesla date, ${s.expectedKeptShare}% made it on time${
            s.medianSlipDays === null
              ? ''
              : s.medianSlipDays === 0
                ? ' (median: exactly on the day)'
                : s.medianSlipDays > 0
                  ? ` (median ${s.medianSlipDays} days late)`
                  : ` (median ${-s.medianSlipDays} days early)`
          }`

  /**
   * Bars for a dimension ranking. The bar metric is repair duration when any
   * row cleared that gate, otherwise part wait; rows whose chosen metric is
   * withheld simply don't appear (the gate hides them, honestly). The other
   * metric, when published, rides the sub-line.
   */
  const dimensionItems = (rows: StatsDimensionRow[], labelOf: (id: string) => string): BarListItem[] => {
    if (rows.length === 0) return []
    const byRepair = rows.some((r) => r.medianRepairDays !== null)
    const items: BarListItem[] = []
    for (const r of rows) {
      const label = labelOf(r.id)
      if (byRepair) {
        if (r.medianRepairDays === null) continue
        items.push({
          id: r.id,
          label,
          value: r.medianRepairDays,
          valueLabel: days(r.medianRepairDays),
          subLabel:
            r.medianPartWaitDays !== null
              ? `${lang === 'th' ? 'รออะไหล่' : 'part wait'} ~${days(r.medianPartWaitDays)} · ${claims(r.medianRepairClaims ?? 0)}`
              : claims(r.medianRepairClaims ?? 0),
        })
      } else {
        if (r.medianPartWaitDays === null) continue
        items.push({
          id: r.id,
          label,
          value: r.medianPartWaitDays,
          valueLabel: days(r.medianPartWaitDays),
          subLabel: claims(r.medianPartWaitClaims ?? 0),
        })
      }
    }
    return items
  }

  const modelItems = dimensionItems(breakdowns?.models ?? [], modelLabel)
  const reasonItems = dimensionItems(breakdowns?.reasons ?? [], reasonLabel)

  /** The reference-data lists (names, not figures): shown whenever loaded. */
  const hasReferenceLists = (meta?.shops.length ?? 0) > 0 || (meta?.parts.length ?? 0) > 0

  return (
    <>
      <section className="hero">
        <span className="kicker" lang={lang}>{lang === 'th' ? 'ข้อมูลสาธารณะ' : 'Public Insights'}</span>
        <h1 className="hero-title" lang={lang}>
          {statsOff
            ? (lang === 'th' ? 'บันทึกการรออะไหล่ Tesla ของคุณ' : 'Track your Tesla parts wait')
            : (lang === 'th' ? 'อะไหล่ Tesla ในไทย รอนานแค่ไหน?' : 'How long do Tesla parts take in Thailand?')}
        </h1>
        <p className="hero-lede" lang={lang}>
          {statsOff
            ? (lang === 'th'
                ? 'บันทึกอะไหล่ที่คุณกำลังรอ แล้วกลับมาอัปเดตเมื่ออะไหล่มาถึงหรือซ่อมเสร็จ — ไม่ต้องใช้อีเมล'
                : 'Record the parts you are waiting for, then come back and update when they arrive or the repair is finished — no email needed.')
            : (lang === 'th'
                ? 'สถิติรวมจากเจ้าของรถที่แชร์เคสซ่อม — รออะไหล่กี่วัน ซ่อมกี่วัน ข้อมูลเป็นสถิติส่วนรวมเท่านั้น ไม่มีข้อมูลรายบุคคล'
                : 'Aggregate stats from owners sharing repair cases — part waits and repair durations. Summary statistics only; never personal data.')}
        </p>
        <div className="hero-actions">
          {sessionLoading ? null : session ? (
            <>
              <a className="btn btn-primary" href="#/claims" lang={lang}>
                {lang === 'th' ? 'เคลมของฉัน' : 'My claims'}
              </a>
              <a className="btn btn-ghost" href="#/claims/new" lang={lang}>
                {lang === 'th' ? 'เขียนเคลม' : 'New claim'}
              </a>
            </>
          ) : (
            <>
              <a className="btn btn-primary" href="#/signin" lang={lang} onClick={() => rememberClaimIntent()}>
                {lang === 'th' ? 'เพิ่มเคลมของฉัน' : 'Add my claim'}
              </a>
              <span className="hero-note" lang={lang}>
                {lang === 'th'
                  ? 'ไม่ต้องใช้อีเมล — ตอบ 4 ข้อ แล้วกดบันทึก'
                  : 'No email required — four quick answers, then save'}
              </span>
            </>
          )}
        </div>
        <p className="disclaimer faint" lang={lang}>
          {lang === 'th'
            ? 'โครงการอิสระโดยชุมชนเจ้าของรถ — ไม่มีความเกี่ยวข้องกับ Tesla, Inc. หรือศูนย์บริการทางการ'
            : 'Independent community project by owners — not affiliated with Tesla, Inc. or its service network.'}
        </p>
      </section>

      {/* Private, client-side only: above the public figures, and only for a
          signed-in owner whose claims yield a row (src/client/memberInsight.ts)
          — and only while the kept list is tagged with the account the
          session shows right now (ownerId === session.id). */}
      {!sessionLoading && session && ownClaims?.ownerId === session.id && insightRows.length > 0 ? (
        <section className="section member-insight" aria-label={insightCopy.title} data-testid="member-insight">
          <div className="card card-pad">
            <span className="kicker" lang={lang}>{insightCopy.kicker}</span>
            <h2 className="note-title" lang={lang}>{insightCopy.title}</h2>
            {insightSummary !== null ? (
              <p className="mi-summary" lang={lang}>{insightSummary}</p>
            ) : null}
            <ul className="mi-list">
              {insightRows.map((row, index) => {
                const copy = describeMemberInsight(row, insightMeta, lang, statsOff)
                return (
                  <li className="mi-row" key={`${row.kind}-${index}`} lang={lang}>
                    <span className="mi-part">
                      {copy.label}
                      <a className="mi-update" href={`#/claims/${encodeURIComponent(row.claimId)}`} lang={lang}>
                        {lang === 'th' ? 'อัปเดตเคลมนี้' : 'Update this claim'}
                      </a>
                    </span>
                    <span className="mi-own mono">{copy.own}</span>
                    <span className="mi-public">
                      <span className={copy.withheld ? 'mi-withheld' : ''}>{copy.publicLine}</span>
                      {copy.publicLine2 !== null ? (
                        <span className="mi-sub">{copy.publicLine2}</span>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ul>
            <details className="mi-details">
              <summary lang={lang}>{lang === 'th' ? 'วิธีคำนวณและความเป็นส่วนตัว' : 'How this is calculated, and your privacy'}</summary>
              <p className="muted" lang={lang}>{insightCopy.lede}</p>
            </details>
          </div>
        </section>
      ) : null}

      {error ? <ErrorBanner error={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <div className="stat-grid" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div className="skeleton" key={i}>
              <div className="skeleton-line w-40" />
              <div className="skeleton-line w-60" />
            </div>
          ))}
        </div>
      ) : insufficient ? (
        <div className="empty" style={{ marginTop: 12 }}>
          <span className="empty-title" lang={lang}>
            {statsOff
              ? (lang === 'th' ? 'ยังไม่แสดงสถิติสาธารณะเพื่อปกป้องความเป็นส่วนตัว' : 'Public statistics are off to protect privacy')
              : (lang === 'th' ? 'สถิติสาธารณะยังไม่เปิดให้ดู' : 'Public stats are not published yet')}
          </span>
          {statsOff ? (
            <>
              <span className="muted" lang={lang}>
                {lang === 'th'
                  ? 'คุณยังบันทึกและอัปเดตเคลมได้ตามปกติ — และดูเวลารอของคุณเทียบกับค่ามัธยฐานได้เมื่อเปิดสถิติ'
                  : 'You can still save and update your claims — and see your wait beside the median once statistics are on.'}
              </span>
              <details className="mi-details">
                <summary lang={lang}>{lang === 'th' ? 'ทำไมยังไม่แสดงสถิติ?' : 'Why are statistics off?'}</summary>
                <span className="muted" lang={lang}>{lang === 'th' ? stats?.note.th : stats?.note.en}</span>
              </details>
            </>
          ) : (
            <span className="muted" lang={lang}>
              {stats?.note
                ? lang === 'th'
                  ? stats.note.th
                  : stats.note.en
                : lang === 'th'
                  ? 'สถิติถูกปิดไว้ชั่วคราวโดยเจตนา เพราะแม้ตัวเลขที่ปัดกลมแล้วหรือค่ามัธยฐานที่แน่นอน ก็ยังถูกเฝ้าดูเมื่อเวลาผ่านไปจนอาจเดาเคสของแต่ละคนได้'
                  : 'Stats are disabled by design for now: even rounded counts and exact medians can be tracked over time until they single out an individual claim. They return only with a privacy design that withstands long-term observation.'}
            </span>
          )}
          {!session ? (
            <a className="btn btn-primary" href="#/signin" lang={lang} onClick={() => rememberClaimIntent()}>
              {lang === 'th' ? 'เพิ่มเคลมของฉัน' : 'Add my claim'}
            </a>
          ) : (
            <a className="btn btn-primary" href="#/claims/new" lang={lang}>
              {lang === 'th' ? 'เพิ่มเคลมของฉัน' : 'Add my claim'}
            </a>
          )}
          {import.meta.env.DEV ? (
            <a className="btn btn-ghost" href="#/stats-demo" lang={lang}>
              {lang === 'th'
                ? 'ดูหน้าสาธิตด้วยข้อมูลจำลอง (dev เท่านั้น)'
                : 'Preview the stats design with synthetic demo data (dev only)'}
            </a>
          ) : null}
        </div>
      ) : s ? (
        <>
          <section className="section" style={{ marginTop: 8 }}>
            <div className="stat-grid">
              <Stat
                label={lang === 'th' ? 'เคลมทั้งหมด' : 'Claims tracked'}
                en="Claims"
                value={s.claimsTotal !== null ? String(s.claimsTotal) : '—'}
                gated={s.claimsTotal === null}
              />
              <Stat
                label={lang === 'th' ? 'กำลังซ่อม' : 'Ongoing'}
                en="Ongoing"
                value={s.ongoingClaims !== null ? String(s.ongoingClaims) : '—'}
                gated={s.ongoingClaims === null}
              />
              <Stat
                label={lang === 'th' ? 'ซ่อมเสร็จแล้ว' : 'Completed'}
                en="Completed"
                value={s.completedClaims !== null ? String(s.completedClaims) : '—'}
                gated={s.completedClaims === null}
              />
              <Stat
                label={lang === 'th' ? 'อะไหล่มาแล้ว / ทั้งหมด' : 'Arrived / total parts'}
                en="Parts"
                value={
                  s.partsOrdered !== null && s.partsArrived !== null
                    ? `${s.partsArrived} / ${s.partsOrdered}`
                    : '—'
                }
                gated={s.partsOrdered === null || s.partsArrived === null}
              />
              <Stat
                label={lang === 'th' ? 'เวลารออะไหล่ (มัธยฐาน)' : 'Median part wait'}
                en="Median part wait"
                value={s.medianPartWaitDays !== null ? String(Math.round(s.medianPartWaitDays)) : '—'}
                unit={lang === 'th' ? 'วัน' : 'days'}
                sample={s.medianPartWaitSample}
                gated={s.medianPartWaitDays === null}
              />
              <Stat
                label={lang === 'th' ? 'ระยะเวลาซ่อม (มัธยฐาน)' : 'Median repair duration'}
                en="Median repair"
                value={s.medianRepairDays !== null ? String(Math.round(s.medianRepairDays)) : '—'}
                unit={lang === 'th' ? 'วัน' : 'days'}
                sample={s.medianRepairSample}
                gated={s.medianRepairDays === null}
              />
              <Stat
                label={lang === 'th' ? 'มีรถสำรอง (รอ 30+ วัน)' : 'Loaner car (30+ day waits)'}
                en="Loaner share"
                value={s.loanerYesShare !== null ? `${s.loanerYesShare}%` : '—'}
                sample={s.loanerAnswered}
                gated={s.loanerYesShare === null}
              />
              <Stat
                label={lang === 'th' ? 'มาตามกำหนด Tesla' : 'On time vs Tesla date'}
                en="Kept promise"
                value={s.expectedKeptShare !== null ? `${s.expectedKeptShare}%` : '—'}
                gated={s.expectedKeptShare === null}
              />
            </div>
          </section>

          {/* Shortage board FIRST: the question the site exists to answer —
              which part, how long, how many cases right now. */}
          {waitingItems.length > 0 ? (
            <section className="section" aria-live="polite">
              <div className="card card-pad">
                <span className="kicker" lang={lang}>{lang === 'th' ? 'กำลังรอตอนนี้' : 'Waiting now'}</span>
                <h2 className="note-title" lang={lang}>
                  {lang === 'th' ? 'อะไหล่ที่คนกำลังรอนานที่สุดตอนนี้' : 'Parts people are waiting on longest right now'}
                </h2>
                <p className="muted" lang={lang}>
                  {lang === 'th'
                    ? 'แถบ = ระยะเวลารอจนถึงวันนี้ (มัธยฐาน) ตามรายงานล่าสุดของแต่ละเจ้าของ · "เลยกำหนด" = เลยวันจัดส่งที่ Tesla แจ้งไว้แล้ว · แต่ละอันดับต้องมีอย่างน้อย 5 เคลมกำลังรอ'
                    : 'Bar = median days waited so far, by each owner’s last report · "past due" = beyond the delivery date Tesla gave · each rank needs at least 5 claims waiting'}
                </p>
                <BarList items={waitingItems} />
                {slipSentence !== null ? (
                  <p className="muted" lang={lang} style={{ marginTop: 14 }}>
                    {slipSentence}
                  </p>
                ) : null}
              </div>
            </section>
          ) : null}

          {partItems.length > 0 ? (
            <section className="section" aria-live="polite">
              <div className="card card-pad">
                <span className="kicker" lang={lang}>{lang === 'th' ? 'ของที่รอแล้วมาแล้ว' : 'Completed waits'}</span>
                <h2 className="note-title" lang={lang}>
                  {lang === 'th' ? 'อะไหล่ที่เคยรอนานที่สุด (ของที่มาแล้ว)' : 'Longest completed waits'}
                </h2>
                <p className="muted" lang={lang}>
                  {lang === 'th'
                    ? 'มัธยฐานระยะเวลารอตั้งแต่วันเริ่มรอจนถึงวันอะไหล่มาถึงจริง เฉพาะอะไหล่ที่มาแล้ว — แต่ละอันดับต้องมีอย่างน้อย 5 เคลมเสมอ'
                    : 'Median wait from the wait start to the actual arrival, for parts that have arrived — each rank always reflects at least 5 distinct claims.'}
                </p>
                <BarList items={partItems} />
              </div>
            </section>
          ) : null}

          {modelItems.length > 0 ? (
            <section className="section" aria-live="polite">
              <div className="card card-pad">
                <span className="kicker" lang={lang}>{lang === 'th' ? 'แยกตามรุ่น' : 'By model'}</span>
                <h2 className="note-title" lang={lang}>
                  {lang === 'th' ? 'รุ่นไหนรอนาน' : 'Which model takes longest'}
                </h2>
                <p className="muted" lang={lang}>
                  {lang === 'th'
                    ? 'แถบ = มัธยฐานระยะเวลาซ่อม (วันเปิดเคลม → วันซ่อมเสร็จ) · ตัวเลขรอง = มัธยฐานเวลารออะไหล่ — แต่ละค่าแสดงเมื่อมีอย่างน้อย 5 เคลม'
                    : 'Bar = median repair duration (submission → completion) · secondary = median part wait — each value needs at least 5 distinct claims.'}
                </p>
                <BarList items={modelItems} />
              </div>
            </section>
          ) : null}

          {reasonItems.length > 0 ? (
            <section className="section" aria-live="polite">
              <div className="card card-pad">
                <span className="kicker" lang={lang}>{lang === 'th' ? 'แยกตามสาเหตุ' : 'By cause'}</span>
                <h2 className="note-title" lang={lang}>
                  {lang === 'th' ? 'สาเหตุแบบไหนรอนาน' : 'Which cause takes longest'}
                </h2>
                <p className="muted" lang={lang}>
                  {lang === 'th'
                    ? 'เช่น น้ำท่วม อุบัติเหตุชนกระแทก — แถบ = มัธยฐานระยะเวลาซ่อม · ตัวเลขรอง = มัธยฐานเวลารออะไหล่ — แต่ละค่าแสดงเมื่อมีอย่างน้อย 5 เคลม'
                    : 'e.g. flood, collision — bar = median repair duration · secondary = median part wait — each value needs at least 5 distinct claims.'}
                </p>
                <BarList items={reasonItems} />
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {/* Reference-data navigation (issue #6): the shops list and the part
          categories are names, not figures, so they are reachable whenever
          the lists are non-empty — with public stats off too (production),
          where the pages show the "not published" note. Every link targets
          a canonical id from /api/meta, and the target page shows a figure
          only where the server published one. */}
      {hasReferenceLists ? (
        <section className="section">
          <div className="card card-pad">
            <span className="kicker" lang={lang}>{lang === 'th' ? 'เลือกดูรายละเอียด' : 'Browse deeper'}</span>
            <h2 className="note-title" lang={lang}>
              {lang === 'th' ? 'ดูตามศูนย์บริการ หรือตามหมวดอะไหล่' : 'By service center, or by part category'}
            </h2>
            <p className="muted" lang={lang}>
              {lang === 'th'
                ? 'หน้าย่อยแสดงเฉพาะตัวเลขที่มีเคลมเพียงพอเท่านั้น — ศูนย์ที่ไม่อยู่ในรายการที่ตรวจสอบแหล่งที่มาแล้วจะไม่มีหน้าของตัวเอง'
                : 'Sub-pages show only figures backed by enough claims — a center not on the checked list never gets a page of its own.'}
            </p>
            {(meta?.shops.length ?? 0) > 0 ? (
              <>
                <h3 className="browse-heading" lang={lang}>{lang === 'th' ? 'ศูนย์บริการ' : 'Service centers'}</h3>
                <div className="chip-row">
                  {(meta?.shops ?? []).map((s) => (
                    <a className="chip" href={`#/shops/${encodeURIComponent(s.id)}`} key={s.id} lang={lang}>
                      {lang === 'th' ? s.nameTh : s.nameEn}
                      {' · '}
                      {shopVerificationShort(s.verification, lang)}
                    </a>
                  ))}
                  <a className="chip chip-more" href="#/shops" lang={lang}>
                    {lang === 'th' ? 'รายการศูนย์บริการทั้งหมด' : 'All service centers'}
                  </a>
                </div>
              </>
            ) : null}
            {(meta?.parts.length ?? 0) > 0 ? (
              <>
                <h3 className="browse-heading" lang={lang}>{lang === 'th' ? 'หมวดอะไหล่' : 'Part categories'}</h3>
                <div className="chip-row">
                  {(meta?.parts ?? []).map((p) => (
                    <a className="chip" href={`#/parts/${encodeURIComponent(p.id)}`} key={p.id} lang={lang}>
                      {lang === 'th' ? p.th : p.en}
                    </a>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="section">
        <div className="card card-pad note-card">
          <span className="kicker" lang={lang}>{lang === 'th' ? 'วิธีคำนวณ และความเป็นส่วนตัว' : 'Methodology & privacy'}</span>
          <span className="note-title" lang={lang}>
            {lang === 'th' ? 'วิธีคำนวณ และความเป็นส่วนตัว' : 'How this is computed, and your privacy'}
          </span>
          <p lang={lang}>
            {lang === 'th'
              ? 'เวลารอ = วันเริ่มรอ (วันเปิดเคลม หรือวันสั่งอะไหล่ถ้าระบุ) → วันอะไหล่มาถึงจริง เฉพาะอะไหล่ที่ต้องรอ (ไม่รวมอะไหล่ที่มีพร้อมส่ง) · ระยะเวลาซ่อม = วันเปิดเคลม → วันซ่อมเสร็จ · เคสที่ผู้ดูแลซ่อนไว้จะถูกตัดออกจากสถิติทั้งหมด และวันที่ไม่ทราบจะไม่ถูกนับเป็นศูนย์'
              : 'Part wait = wait start (the claim start date, or the part’s own order date when given) → actual arrival, for parts people had to wait for (in-stock parts are not reported) · Repair duration = claim start → completion · Admin-hidden claims are excluded from all aggregates, and unknown dates are never counted as zero.'}
          </p>
          <p lang={lang}>
            {lang === 'th'
              ? stats !== null && stats.status === 'ok'
                ? 'ตัวเลขแต่ละค่าแสดงเมื่อมีเคสเพียงพอ (อย่างน้อย 5 เคลม) และจำนวนปัดเป็นหลัก 5 เพื่อลดโอกาสระบุตัวตน — กราฟทุกตัว (อะไหล่ รุ่น สาเหตุ) ใช้กติกาเดียวกันทุกข้อ: มัธยฐานเท่านั้น ไม่ใช้ค่าเฉลี่ย แต่ละค่าต้องมีอย่างน้อย 5 เคลมที่มีวันครบถ้วน จำนวนเคลมปัดเป็นหลัก 5 และแสดงสูงสุด 10 อันดับสำหรับอะไหล่ โดยจัดกลุ่มตามชนิด/รุ่น/สาเหตุตามหมวดหมู่มาตรฐานเท่านั้น ไม่เผยแพร่ข้อความแบบกำหนดเองหรือหมายเลขอะไหล่ ส่วนรถสำรอง: นับเฉพาะเคลมที่รออะไหล่ 30 วันขึ้นไป และเจ้าของตอบคำถามรถสำรองแล้ว ("ยังไม่ทราบ" ไม่ถูกนับทั้งสองฝั่ง) ตารางกำลังรอใช้รายงานล่าสุดของแต่ละเจ้าของ และนับว่า "กำลังรอ" จนกว่าจะบันทึกวันอะไหล่มาถึงหรือวันซ่อมเสร็จ'
                : 'ตอนนี้ยังไม่เผยแพร่ตัวเลขใดๆ เลย เพราะการจำกัดขนาดกลุ่มและการปัดตัวเลขเพียงอย่างเดียวยังทนต่อการเฝ้าดูเมื่อเวลาผ่านไปไม่ได้ เมื่อเปิดสถิติจะใช้กติกาเดิมที่ประกาศไว้: ใช้มัธยฐาน (median) เท่านั้น ไม่ใช้ค่าเฉลี่ย และแต่ละตัวเลขจะแสดงเมื่อมีเคสเพียงพอ (อย่างน้อย 5 เคลม) — หากไม่พอจะไม่แสดงอะไรเลย เพื่อไม่ให้เดาเคสของแต่ละคนได้'
              : stats !== null && stats.status === 'ok'
                ? 'Each metric appears only above five distinct claims and counts are rounded to the nearest five to reduce re-identification risk. Every chart (parts, models, causes) follows the same rules: medians only (never averages), each value needs at least five distinct claims with complete dates, counts rounded to five, at most ten part rows, grouped by standard part/model/cause categories only — custom descriptions and part numbers are never published. The loaner share counts only claims whose longest known part wait is 30+ days and whose owner answered the loaner question ("not sure" excluded from both sides). The waiting board reflects each owner’s last report and counts a part as waiting until its arrival or the repair’s completion is recorded.'
                : 'No numbers are published at all right now: thresholding and rounding alone do not survive being watched over time (temporal differencing). When statistics return, the announced rules still apply — medians, never averages, each metric only above five distinct claims, and nothing numeric shown below the gates — so no individual case can be inferred.'}
          </p>
          <p lang={lang}>
            {lang === 'th'
              ? 'ไม่มีข้อมูลรายบุคคล ชื่อผู้ใช้ ทะเบียนรถ ราคา หรือหมายเลขอะไหล่ ปรากฏในหน้าสาธารณะตลอดไป'
              : 'No individual reports, owner names, plates, prices or part numbers ever appear on public pages.'}
          </p>
        </div>
      </section>
    </>
  )
}
