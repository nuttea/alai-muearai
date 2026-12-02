/**
 * Public browsing pages (issue #6): the verified-shop list, one page per
 * verified shop, and one page per part category.
 *
 * DATA: everything shown comes from TWO public reads the app already makes —
 * /api/meta (the curated shop list, each entry with its kind, verification
 * level, source and check date; the part taxonomy) and /api/stats (the
 * figures).
 *
 * HONESTY: the list is NOT all Tesla's. Tesla's own locations are labelled
 * "Listed by Tesla"; the operator-declared body shops are labelled as stated
 * by the operator and not confirmed on Tesla's list (src/client/shopLabels.ts).
 * An entry with no confirmed province shows that instead of a guess.
 *
 * The figures exist only where the deployment set
 * STATS_ENABLED="true" (dev/experiments); everywhere else /api/stats is the
 * honest disabled state and these pages show names plus that explanation,
 * never a number.
 *
 * PRIVACY CONTRACT rendered here, nothing more:
 *  - a shop page exists ONLY for a shop on the verified list — "other / not
 *    sure" claims have no shop id, so there is no page and no figure for
 *    them, and their typed text is never sent to the client;
 *  - every figure is already gated server-side (>= 5 distinct claims, counts
 *    rounded to the nearest 5, canonical ids only); a shop or part with
 *    nothing past the gates reads "ข้อมูลไม่เพียงพอ / Not enough data" — the
 *    page never computes, infers or fills in a value itself;
 *  - the suppressed placeholder is the same component on every page.
 *
 * Tags: page, public, stats, shops, parts, privacy, i18n, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/browseFormat.ts, src/client/pages/StatsPage.tsx,
 *          src/client/shopLabels.ts, src/worker/shops.ts,
 *          src/worker/stats/aggregate.ts,
 *          src/client/useHashRoute.ts, src/shared/api.ts
 */

import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { BarList } from '../components/BarList'
import { ErrorBanner } from '../components/ErrorBanner'
import { Stat } from '../components/Stat'
import { useApp } from '../context'
import type { MetaShop, StatsResponse, StatsShopRow } from '../types'
import { PROVINCE_UNCONFIRMED, shopKindLabel, shopVerificationLabel } from '../shopLabels'
import { canonicalLabel, claimsText, dimensionItems, waitingItems } from './browseFormat'

const SHOPS_SOURCE_URL = 'https://www.tesla.com/findus/list/services/Thailand'

/** "Service center · Listed by Tesla" — what an entry is, and on whose word. */
function shopCredential(shop: MetaShop, lang: 'th' | 'en'): string {
  return `${shopKindLabel(shop.kind, lang)} · ${shopVerificationLabel(shop.verification, lang)}`
}

/** Loads /api/stats once; `retry` re-runs after a failed request. */
function usePublicStats(): {
  stats: StatsResponse | null
  error: unknown
  loading: boolean
  retry: () => void
} {
  const [stats, setStats] = useState<StatsResponse | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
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
  return { stats, error, loading, retry: () => void load() }
}

/** True when statistics are not published in this environment at all. */
function statsAreOff(stats: StatsResponse | null): boolean {
  return stats?.publication === 'off'
}

/**
 * The notice above a list while no figure is published. When statistics are
 * OFF it is one short line plus a disclosure (the technical reason); only
 * when they are on but thin does it show the longer explanation.
 */
function DisabledNote({ stats, lang }: { stats: StatsResponse | null; lang: 'th' | 'en' }) {
  if (statsAreOff(stats)) {
    return (
      <div className="card card-pad note-card">
        <span className="note-title" lang={lang}>
          {lang === 'th' ? 'ยังไม่เปิดสถิติเวลารอ' : 'Wait statistics are off'}
        </span>
        <p lang={lang}>
          {lang === 'th'
            ? 'คุณยังบันทึกและอัปเดตเคลมได้ตามปกติ'
            : 'You can still save and update your claims.'}
        </p>
        <details className="mi-details">
          <summary lang={lang}>{lang === 'th' ? 'ทำไมยังไม่แสดงสถิติ?' : 'Why are statistics off?'}</summary>
          <p lang={lang}>{lang === 'th' ? stats?.note.th : stats?.note.en}</p>
        </details>
      </div>
    )
  }
  return (
    <div className="card card-pad note-card">
      <span className="note-title" lang={lang}>
        {lang === 'th' ? 'สถิติสาธารณะยังไม่เปิดให้ดู' : 'Public stats are not published yet'}
      </span>
      <p lang={lang}>
        {stats
          ? lang === 'th'
            ? stats.note.th
            : stats.note.en
          : lang === 'th'
            ? 'สถิติถูกปิดไว้ชั่วคราวโดยเจตนา เพื่อไม่ให้ตัวเลขระบุตัวบุคคลได้'
            : 'Stats are disabled by design for now, so no figure can single out a person.'}
      </p>
    </div>
  )
}

/**
 * The one suppressed placeholder, identical wherever a figure is withheld.
 * With statistics off it says so: "Not enough data" would wrongly suggest
 * that more reports could turn a figure on.
 */
function NotEnough({ lang, off = false }: { lang: 'th' | 'en'; off?: boolean }) {
  return (
    <span className="browse-gated" lang={lang}>
      {off
        ? (lang === 'th' ? 'ยังไม่เปิดสถิติ' : 'Statistics off')
        : (lang === 'th' ? 'ข้อมูลไม่เพียงพอ' : 'Not enough data')}
    </span>
  )
}

function LoadingSkeleton() {
  return (
    <div className="stat-grid" aria-busy="true">
      {[0, 1].map((i) => (
        <div className="skeleton" key={i}>
          <div className="skeleton-line w-40" />
          <div className="skeleton-line w-60" />
        </div>
      ))}
    </div>
  )
}

/** Small link back to a parent page. */
function BackLink({ href, lang }: { href: string; lang: 'th' | 'en' }) {
  return (
    <a className="browse-back" href={href} lang={lang}>
      {lang === 'th' ? '← กลับ' : '← Back'}
    </a>
  )
}

/**
 * Where the list comes from and what it does not claim — shown on both shop
 * pages. Says outright that part of it is operator-declared, and counts the
 * entries whose province is unconfirmed, so nobody reads a guess as a fact.
 */
export function ShopSourceNote({ shops, lang }: { shops: MetaShop[]; lang: 'th' | 'en' }) {
  const unconfirmedProvince = shops.filter((shop) => shop.province === null).length
  return (
    <p className="muted" lang={lang}>
      {lang === 'th'
        ? 'รายชื่อมาจากสองแหล่ง: ศูนย์บริการของ Tesla ที่ Tesla แสดงในหน้า Find Us ของ Tesla เอง และอู่ซ่อมตัวถังที่ผู้ดำเนินการของอู่แจ้งเองว่า Tesla รับรอง — ยังไม่ได้ยืนยันในรายชื่อของ Tesla · การตรวจสอบแหล่งที่มาไม่ได้แปลว่าเรารับรองคุณภาพงาน · เคลมที่เลือก "อื่น ๆ / ไม่แน่ใจ" ไม่ปรากฏในหน้านี้ และชื่อที่พิมพ์ไว้จะไม่ถูกเผยแพร่ · ทุกตัวเลขแสดงเมื่อมีอย่างน้อย 5 เคลม และจำนวนปัดเป็นหลัก 5'
        : 'The list has two sources: service centers Tesla itself shows on its Find Us page, and body shops whose operators state they are Tesla Approved — not confirmed on Tesla’s own list · checking a source is not an endorsement of its work · claims filed under “Other / not sure” never appear here, and the name typed there is never published · every figure needs at least 5 claims, and counts are rounded to the nearest 5'}
      {unconfirmedProvince > 0
        ? lang === 'th'
          ? ` · ${unconfirmedProvince} รายการยังไม่ยืนยันจังหวัด จึงไม่แสดงจังหวัด`
          : ` · ${unconfirmedProvince} ${unconfirmedProvince === 1 ? 'entry has' : 'entries have'} an unconfirmed province, so none is shown`
        : ''}
    </p>
  )
}

export function ShopsPage() {
  const { lang, meta, metaLoading } = useApp()
  const { stats, error, loading, retry } = usePublicStats()
  const shops = meta?.shops ?? []
  const rows = stats?.status === 'ok' ? stats.breakdowns?.shops ?? [] : []
  const rowOf = (shopId: string): StatsShopRow | undefined => rows.find((r) => r.shopId === shopId)
  const provinceLabel = (id: string): string =>
    canonicalLabel(meta?.provinces, id, lang, '', '')
  const published = stats !== null && stats.status === 'ok'

  return (
    <section className="section section-first">
      <span className="kicker" lang={lang}>{lang === 'th' ? 'เลือกดูตามศูนย์บริการ' : 'Browse by service center'}</span>
      <h1 className="section-title" lang={lang}>
        {lang === 'th'
          ? 'ศูนย์บริการและอู่ซ่อมตัวถัง Tesla ที่ตรวจสอบแหล่งที่มาแล้ว'
          : 'Tesla service centers and body shops, sources checked'}
      </h1>
      <p className="section-sub" lang={lang}>
        {statsAreOff(stats)
          ? (lang === 'th'
              ? 'เลือกดูข้อมูลและแหล่งที่มาของศูนย์บริการ ขณะนี้ยังไม่แสดงสถิติเวลารอ'
              : 'Browse service centers and their sources. Wait statistics are currently off.')
          : (lang === 'th'
              ? 'เลือกศูนย์เพื่อดูระยะเวลาซ่อม อะไหล่ที่คนกำลังรอ และแยกตามรุ่น — เฉพาะตัวเลขที่มีเคลมเพียงพอเท่านั้น'
              : 'Pick a center for repair durations, the parts people are waiting on there, and the split by model — only figures backed by enough claims.')}
      </p>

      {error ? <ErrorBanner error={error} onRetry={retry} /> : null}

      {metaLoading || loading ? (
        <LoadingSkeleton />
      ) : shops.length === 0 ? (
        <div className="empty">
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ยังไม่มีรายการศูนย์บริการที่ยืนยันแล้ว' : 'No verified service centers yet'}
          </span>
          <span className="muted" lang={lang}>
            {lang === 'th'
              ? 'เราแสดงเฉพาะศูนย์ที่ตรวจสอบแหล่งที่มาแล้วเท่านั้น จะไม่สร้างรายการขึ้นเอง'
              : 'We list only centers whose source has been checked — we never make a list up.'}
          </span>
        </div>
      ) : (
        <>
          {!published ? (
            <div style={{ marginTop: 8 }}>
              <DisabledNote stats={stats} lang={lang} />
            </div>
          ) : null}

          <div className="browse-list">
            {shops.map((shop) => {
              const row = published ? rowOf(shop.id) : undefined
              const anyMedian = row !== undefined && (row.medianRepairDays !== null || row.medianPartWaitDays !== null)
              return (
                <a className="card browse-card" href={`#/shops/${encodeURIComponent(shop.id)}`} key={shop.id}>
                  <span className="browse-card-name" lang={lang}>
                    {lang === 'th' ? shop.nameTh : shop.nameEn}
                  </span>
                  {/* What it is and on whose word; the province only when
                      confirmed — an unconfirmed one says so, never a guess. */}
                  <span className="browse-card-sub" lang={lang}>{shopCredential(shop, lang)}</span>
                  {shop.province === null ? (
                    <span className="browse-card-sub" lang={lang}>{PROVINCE_UNCONFIRMED[lang]}</span>
                  ) : shop.province !== '' ? (
                    <span className="browse-card-sub" lang={lang}>{provinceLabel(shop.province)}</span>
                  ) : null}
                  <span className="browse-card-stats">
                    {anyMedian && row ? (
                      <>
                        {row.medianRepairDays !== null ? (
                          <span lang={lang}>
                            {lang === 'th' ? 'ซ่อม (มัธยฐาน) ' : 'Median repair '}
                            {row.medianRepairDays} {lang === 'th' ? 'วัน' : 'days'}
                          </span>
                        ) : null}
                        {row.medianPartWaitDays !== null ? (
                          <span lang={lang}>
                            {lang === 'th' ? 'รออะไหล่ (มัธยฐาน) ' : 'Median part wait '}
                            {row.medianPartWaitDays} {lang === 'th' ? 'วัน' : 'days'}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <NotEnough lang={lang} off={statsAreOff(stats)} />
                    )}
                  </span>
                </a>
              )
            })}
          </div>

          <div style={{ marginTop: 18 }}>
            <ShopSourceNote shops={shops} lang={lang} />
            <p className="muted" lang={lang}>
              <a href={SHOPS_SOURCE_URL} target="_blank" rel="noopener noreferrer">
                {lang === 'th'
                  ? 'ดูศูนย์บริการที่ Tesla แสดงเอง (เฉพาะรายการ "รายชื่อจาก Tesla")'
                  : 'See the service centers Tesla itself lists (the “Listed by Tesla” entries only)'}
              </a>
            </p>
          </div>
        </>
      )}

      <p style={{ marginTop: 24 }}>
        <BackLink href="#/" lang={lang} />
      </p>
    </section>
  )
}

export function ShopDetailPage({ shopId }: { shopId: string }) {
  const { lang, meta, metaLoading } = useApp()
  const { stats, error, loading, retry } = usePublicStats()
  const shop = meta?.shops.find((s) => s.id === shopId) ?? null
  const rows = stats?.status === 'ok' ? stats.breakdowns?.shops ?? [] : []
  const row = rows.find((r) => r.shopId === shopId)
  const published = stats !== null && stats.status === 'ok'
  const modelLabel = (id: string): string =>
    canonicalLabel(meta?.models, id, lang, 'รุ่นอื่น ๆ', 'Other model')
  const partLabel = (id: string): string =>
    canonicalLabel(meta?.parts, id, lang, 'อะไหล่อื่น ๆ', 'Other part')
  // No province line for a missing shop; an unconfirmed one says so.
  const provinceLabel =
    shop === null
      ? ''
      : shop.province === null
        ? PROVINCE_UNCONFIRMED[lang]
        : canonicalLabel(meta?.provinces, shop.province, lang, '', '')

  if (!metaLoading && shop === null) {
    return (
      <section className="section section-first">
        <BackLink href="#/shops" lang={lang} />
        <div className="empty" style={{ marginTop: 12 }}>
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ไม่พบศูนย์บริการนี้' : 'Service center not found'}
          </span>
          <span className="muted" lang={lang}>
            {lang === 'th'
              ? 'หน้าศูนย์มีเฉพาะศูนย์ที่ยืนยันรายชื่อแล้วเท่านั้น'
              : 'A center page exists only for a verified center.'}
          </span>
          <a className="btn btn-ghost" href="#/shops" lang={lang}>
            {lang === 'th' ? 'ดูรายการศูนย์บริการ' : 'All service centers'}
          </a>
        </div>
      </section>
    )
  }

  const somethingShown =
    row !== undefined &&
    (row.medianRepairDays !== null ||
      row.medianPartWaitDays !== null ||
      row.models.length > 0 ||
      row.waiting.length > 0)

  const modelItems = row ? dimensionItems(row.models, modelLabel, lang) : []
  const waiting = row ? waitingItems(row.waiting, partLabel, lang) : []

  return (
    <section className="section section-first">
      <BackLink href="#/shops" lang={lang} />
      <h1 className="section-title" lang={lang}>
        {shop ? (lang === 'th' ? shop.nameTh : shop.nameEn) : ''}
      </h1>
      {shop ? (
        <>
          <p className="section-sub" lang={lang}>{shopCredential(shop, lang)}</p>
          {provinceLabel !== '' ? (
            <p className="section-sub" lang={lang}>{provinceLabel}</p>
          ) : null}
        </>
      ) : null}

      {error ? <ErrorBanner error={error} onRetry={retry} /> : null}

      {metaLoading || loading ? (
        <LoadingSkeleton />
      ) : !published ? (
        <DisabledNote stats={stats} lang={lang} />
      ) : somethingShown && row ? (
        <>
          {(row.medianRepairDays !== null || row.medianPartWaitDays !== null) ? (
            <div className="stat-grid" style={{ marginTop: 8 }}>
              <Stat
                label="ระยะเวลาซ่อม (มัธยฐาน)"
                en="Median repair"
                value={row.medianRepairDays !== null ? String(row.medianRepairDays) : '—'}
                unit={lang === 'th' ? 'วัน' : 'days'}
                sample={row.medianRepairClaims}
                gated={row.medianRepairDays === null}
              />
              <Stat
                label="เวลารออะไหล่ (มัธยฐาน)"
                en="Median part wait"
                value={row.medianPartWaitDays !== null ? String(row.medianPartWaitDays) : '—'}
                unit={lang === 'th' ? 'วัน' : 'days'}
                sample={row.medianPartWaitClaims}
                gated={row.medianPartWaitDays === null}
              />
            </div>
          ) : null}

          {waiting.length > 0 ? (
            <div className="card card-pad" style={{ marginTop: 16 }}>
              <span className="kicker" lang={lang}>{lang === 'th' ? 'กำลังรอตอนนี้ที่ศูนย์นี้' : 'Waiting now at this center'}</span>
              <h2 className="note-title" lang={lang}>
                {lang === 'th' ? 'อะไหล่ที่คนกำลังรอ' : 'Parts people are waiting on'}
              </h2>
              <BarList items={waiting} />
            </div>
          ) : null}

          {modelItems.length > 0 ? (
            <div className="card card-pad" style={{ marginTop: 16 }}>
              <span className="kicker" lang={lang}>{lang === 'th' ? 'แยกตามรุ่น' : 'By model'}</span>
              <h2 className="note-title" lang={lang}>
                {lang === 'th' ? 'รุ่นไหนรอนานที่ศูนย์นี้' : 'Which model takes longest here'}
              </h2>
              <BarList items={modelItems} />
            </div>
          ) : null}
        </>
      ) : (
        <div className="empty" style={{ marginTop: 8 }}>
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ข้อมูลไม่เพียงพอ' : 'Not enough data'}
          </span>
          <span className="muted" lang={lang}>
            {lang === 'th'
              ? 'ศูนย์นี้ยังมีเคลมไม่ถึง 5 เคลมสำหรับตัวเลขใด ๆ — เราจะไม่แสดงตัวเลขที่อาจระบุตัวบุคคลได้'
              : 'Fewer than 5 claims back any figure for this center yet — a number that could identify someone is never shown.'}
          </span>
        </div>
      )}

      <div style={{ marginTop: 24 }}>
        <ShopSourceNote shops={meta?.shops ?? []} lang={lang} />
        {/* The page this entry was read on, and when — so the label above
            can be checked by anyone. */}
        {shop ? (
          <p className="muted" lang={lang}>
            <a href={shop.sourceUrl} target="_blank" rel="noopener noreferrer">
              {lang === 'th' ? 'แหล่งที่อ่าน' : 'Source'}
              {shop.checkedOn !== ''
                ? ` · ${lang === 'th' ? 'ตรวจสอบ' : 'checked'} ${shop.checkedOn}`
                : ''}
            </a>
          </p>
        ) : null}
        <p className="muted" lang={lang}>
          <a href="#/" lang={lang}>{lang === 'th' ? 'กลับหน้าสถิติภาพรวม' : 'Back to insights'}</a>
        </p>
      </div>
    </section>
  )
}

export function PartDetailPage({ partId }: { partId: string }) {
  const { lang, meta, metaLoading } = useApp()
  const { stats, error, loading, retry } = usePublicStats()
  const part = meta?.parts.find((p) => p.id === partId) ?? null
  const breakdowns = stats?.status === 'ok' ? stats.breakdowns : null
  const waitRow = breakdowns?.partWait.find((r) => r.partId === partId)
  const waitingRow = breakdowns?.waiting.find((r) => r.partId === partId)
  const modelsRow = breakdowns?.partModels.find((r) => r.partId === partId)
  const published = stats !== null && stats.status === 'ok'
  const modelLabel = (id: string): string =>
    canonicalLabel(meta?.models, id, lang, 'รุ่นอื่น ๆ', 'Other model')
  const modelItems = modelsRow ? dimensionItems(modelsRow.models, modelLabel, lang) : []

  if (!metaLoading && part === null) {
    return (
      <section className="section section-first">
        <BackLink href="#/" lang={lang} />
        <div className="empty" style={{ marginTop: 12 }}>
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ไม่พบหมวดอะไหล่นี้' : 'Part category not found'}
          </span>
          <a className="btn btn-ghost" href="#/" lang={lang}>
            {lang === 'th' ? 'กลับหน้าสถิติ' : 'Back to stats'}
          </a>
        </div>
      </section>
    )
  }

  const anyFigure = waitRow !== undefined || waitingRow !== undefined || modelItems.length > 0

  return (
    <section className="section section-first">
      <BackLink href="#/" lang={lang} />
      <h1 className="section-title" lang={lang}>
        {part ? (lang === 'th' ? part.th : part.en) : ''}
      </h1>
      <p className="section-sub" lang={lang}>
        {lang === 'th'
          ? 'เวลารอของอะไหล่หมวดนี้ — ของที่มาแล้ว และที่ยังกำลังรอ — และการแยกตามรุ่น'
          : 'Waits for this kind of part — completed and still waiting — and the split by model.'}
      </p>

      {error ? <ErrorBanner error={error} onRetry={retry} /> : null}

      {metaLoading || loading ? (
        <LoadingSkeleton />
      ) : !published ? (
        <DisabledNote stats={stats} lang={lang} />
      ) : anyFigure ? (
        <>
          <div className="stat-grid" style={{ marginTop: 8 }}>
            <Stat
              label="เวลารออะไหล่ ของที่มาแล้ว (มัธยฐาน)"
              en="Median completed wait"
              value={waitRow ? String(waitRow.medianWaitDays) : '—'}
              unit={lang === 'th' ? 'วัน' : 'days'}
              sample={waitRow?.claims}
              gated={waitRow === undefined}
            />
            <Stat
              label="รอมาแล้ว ของที่ยังรออยู่ (มัธยฐาน)"
              en="Median wait so far"
              value={waitingRow ? String(waitingRow.medianWaitingDays) : '—'}
              unit={lang === 'th' ? 'วัน' : 'days'}
              sample={waitingRow?.waitingClaims}
              gated={waitingRow === undefined}
            />
            <Stat
              label="กำลังรอ (จำนวนเคลม)"
              en="Waiting claims"
              value={waitingRow ? String(waitingRow.waitingClaims) : '—'}
              gated={waitingRow === undefined}
            />
            <Stat
              label="เลยกำหนดจาก Tesla"
              en="Past Tesla’s date"
              value={waitingRow?.pastExpectedShare != null ? `${waitingRow.pastExpectedShare}%` : '—'}
              gated={waitingRow === undefined || waitingRow.pastExpectedShare === null}
            />
          </div>

          {modelItems.length > 0 ? (
            <div className="card card-pad" style={{ marginTop: 16 }}>
              <span className="kicker" lang={lang}>{lang === 'th' ? 'แยกตามรุ่น' : 'By model'}</span>
              <h2 className="note-title" lang={lang}>
                {lang === 'th' ? 'อะไหล่หมวดนี้ — รุ่นไหนรอนาน' : 'This part — which model waits longest'}
              </h2>
              <p className="muted" lang={lang}>
                {lang === 'th'
                  ? 'ตัวอย่างคือการรออะไหล่หมวดนี้เท่านั้นในแต่ละเคลม · แต่ละค่าแสดงเมื่อมีอย่างน้อย 5 เคลม'
                  : 'Each sample is a claim’s wait for THIS part kind only · each value needs at least 5 distinct claims.'}
              </p>
              <BarList items={modelItems} />
            </div>
          ) : null}

          {waitingRow ? (
            <p className="muted" lang={lang} style={{ marginTop: 14 }}>
              {lang === 'th'
                ? `กำลังรอทั้งหมดประมาณ ${claimsText(waitingRow.waitingClaims, lang)} (ตามรายงานล่าสุดของแต่ละเจ้าของ)`
                : `About ${claimsText(waitingRow.waitingClaims, lang)} are waiting right now (by each owner’s last report).`}
            </p>
          ) : null}
        </>
      ) : (
        <div className="empty" style={{ marginTop: 12 }}>
          <span className="empty-title" lang={lang}>
            {lang === 'th' ? 'ข้อมูลไม่เพียงพอ' : 'Not enough data'}
          </span>
          <span className="muted" lang={lang}>
            {lang === 'th'
              ? 'หมวดนี้ยังมีเคลมไม่ถึง 5 เคลมสำหรับตัวเลขใด ๆ — เราจะไม่แสดงตัวเลขที่อาจระบุตัวบุคคลได้'
              : 'Fewer than 5 claims back any figure for this part category yet — a number that could identify someone is never shown.'}
          </span>
        </div>
      )}

      <div style={{ marginTop: 24 }}>
        <p className="muted" lang={lang}>
          {lang === 'th'
            ? 'จัดกลุ่มตามหมวดอะไหล่มาตรฐานเท่านั้น — ไม่เผยแพร่ชื่ออะไหล่หรือหมายเลขชิ้นส่วนที่ผู้ใช้พิมพ์ · ดูตามศูนย์บริการได้ที่'
            : 'Grouped by standard part categories only — typed part names and part numbers are never published · browse by service center at'}
          {' '}
          <a href="#/shops" lang={lang}>{lang === 'th' ? 'รายการศูนย์บริการ' : 'service centers'}</a>
        </p>
      </div>
    </section>
  )
}
