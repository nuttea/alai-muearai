/**
 * DEV-ONLY synthetic stats demo page (route #/stats-demo).
 *
 * This module is reached ONLY through a dynamic import gated on
 * `import.meta.env.DEV` (see src/client/App.tsx). Vite replaces the constant
 * with `false` in production builds, so this file — and everything it imports
 * — is excluded from the production bundle. The page renders a LOUD mock
 * banner in Thai and English, computes all statistics locally from
 * synthetic cases, and never fetches anything: no /api/stats, no /api/meta,
 * no D1 database access of any kind.
 *
 * Tags: demo, synthetic, dev-only, stats, banner, i18n, responsive
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/App.tsx (dev-gated lazy import),
 *          src/client/demo/syntheticData.ts, src/client/demo/aggregate.ts,
 *          src/client/components/Stat.tsx, src/client/styles.css (.demo-*)
 */

import { useMemo } from 'react'
import { useApp } from '../context'
import { Stat } from '../components/Stat'
import { Bi } from '../components/Bi'
import './demo.css'
import {
  DEMO_MODELS,
  DEMO_PARTS,
  DEMO_REASONS,
  DEFAULT_DEMO_SEED,
  demoLabel,
  generateSyntheticCases,
} from './syntheticData'
import { DEMO_MIN_SAMPLE, aggregateDemoCases } from './aggregate'

// Belt and braces: if this module ever loads outside dev, shout about it.
console.warn(
  '[alai-muearai] SYNTHETIC DEMO loaded — every number on this page is fake, generated locally. Dev only.',
)

export function DemoStatsPage() {
  const { lang } = useApp()
  const cases = useMemo(() => generateSyntheticCases(DEFAULT_DEMO_SEED), [])
  const agg = useMemo(() => aggregateDemoCases(cases), [cases])

  const maxReasonClaims = agg.reasonRanks[0]?.claims ?? 1
  const ongoingPct = agg.casesTotal > 0 ? Math.round((agg.ongoingClaims / agg.casesTotal) * 100) : 0

  return (
    <>
      {/*
       * Loud mock banner — impossible to mistake for real data.
       * Thai first, English second, high-contrast warning styling (.demo-banner).
       */}
      <div className="demo-banner" role="alert" data-demo="synthetic">
        <strong className="demo-banner-title" lang="th">
          ⚠ โหมดสาธิต — ข้อมูลจำลองทั้งหมด ไม่ใช่ข้อมูลจริง ⚠
        </strong>
        <strong className="demo-banner-title-en" lang="en">
          DEMO MODE — SYNTHETIC DATA ONLY (dev build, not in production)
        </strong>
        <span lang="th">
          ตัวเลขทั้งหมดบนหน้านี้ถูกสร้างขึ้นแบบสุ่มจำลองในเครื่องของคุณ (seed {DEFAULT_DEMO_SEED})
          ไม่มีการอ่านหรือเขียนฐานข้อมูล และไม่มีการเรียก API สถิติ
        </span>
        <span lang="en">
          Every number below is fake, generated locally in your browser from a fixed seed (seed{' '}
          {DEFAULT_DEMO_SEED}). No database is read or written and /api/stats is never called.
        </span>
      </div>

      <section className="hero">
        <span className="kicker" lang="en">Synthetic demo · ข้อมูลจำลอง (dev only)</span>
        <h1 className="hero-title" lang="th">
          {lang === 'th'
            ? 'ตัวอย่างดีไซน์สถิติ — อะไหล่ Tesla รอนานแค่ไหน?'
            : 'Stats design preview — how long do Tesla parts take?'}
        </h1>
        <p className="hero-lede" lang="th">
          {lang === 'th'
            ? `หน้านี้ใช้เคสจำลอง ${agg.casesTotal} เคสเพื่อพรีวิวดีไซน์ ตัวอย่างนี้แสดงมัธยฐานเมื่อมีข้อมูลอย่างน้อย ${DEMO_MIN_SAMPLE} เคส แต่ยังไม่ใช่กติกาความเป็นส่วนตัวสำหรับข้อมูลจริง`
            : `This preview uses ${agg.casesTotal} synthetic cases. It displays medians with at least ${DEMO_MIN_SAMPLE} observations, but does not implement the privacy rules required for real data.`}
        </p>
        <p className="faint" lang="en">
          {lang === 'th'
            ? 'Synthetic demo page (dev only). The production build never ships this route.'
            : 'จำลองทั้งหมด — หน้านี้มีเฉพาะในบิลด์สำหรับนักพัฒนาเท่านั้น'}
        </p>
        <div className="hero-actions">
          <a className="btn btn-ghost" href="#/">
            {lang === 'th' ? '← กลับหน้าสถิติจริง' : '← Back to the real stats page'}
          </a>
        </div>
      </section>

      <section className="section" style={{ marginTop: 8 }}>
        <div className="stat-grid">
          <Stat
            label={lang === 'th' ? 'เคสจำลองทั้งหมด' : 'Synthetic cases'}
            en="Cases (fake)"
            value={String(agg.casesTotal)}
          />
          <Stat
            label={lang === 'th' ? `กำลังซ่อม (${ongoingPct}%)` : `Ongoing (${ongoingPct}%)`}
            en="Ongoing"
            value={String(agg.ongoingClaims)}
          />
          <Stat
            label={lang === 'th' ? 'ซ่อมเสร็จแล้ว' : 'Completed'}
            en="Completed"
            value={String(agg.completedClaims)}
          />
          <Stat
            label={lang === 'th' ? 'อะไหล่ที่สั่ง / มาแล้ว' : 'Parts ordered / arrived'}
            en="Parts"
            value={`${agg.partsOrdered} / ${agg.partsArrived}`}
          />
          <Stat
            label={lang === 'th' ? 'เวลารออะไหล่ (มัธยฐาน)' : 'Median part wait'}
            en="Median part wait"
            value={agg.medianPartWaitDays !== null ? String(Math.round(agg.medianPartWaitDays)) : '—'}
            unit={lang === 'th' ? 'วัน' : 'days'}
            sample={agg.medianPartWaitSample}
            gated={agg.medianPartWaitDays === null}
          />
          <Stat
            label={lang === 'th' ? 'ระยะเวลาซ่อม (มัธยฐาน)' : 'Median repair duration'}
            en="Median repair"
            value={agg.medianRepairDays !== null ? String(Math.round(agg.medianRepairDays)) : '—'}
            unit={lang === 'th' ? 'วัน' : 'days'}
            sample={agg.medianRepairSample}
            gated={agg.medianRepairDays === null}
          />
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title" lang="th">
            อะไหล่ที่เจอบ่อย <span className="faint">(จำลอง)</span>
          </h2>
          <span className="section-sub" lang="en">
            Most-reported parts — synthetic. Median wait shown only at n ≥ {DEMO_MIN_SAMPLE}.
          </span>
        </div>
        <div className="card card-pad">
          <div className="demo-table-scroll">
            <table className="demo-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">{lang === 'th' ? 'อะไหล่' : 'Part'}</th>
                  <th scope="col" className="num">{lang === 'th' ? 'เคส' : 'Claims'}</th>
                  <th scope="col" className="num">{lang === 'th' ? 'สั่งแล้ว' : 'Ordered'}</th>
                  <th scope="col" className="num">{lang === 'th' ? 'มาแล้ว' : 'Arrived'}</th>
                  <th scope="col" className="num">{lang === 'th' ? 'รอมัธยฐาน (วัน)' : 'Median wait (days)'}</th>
                </tr>
              </thead>
              <tbody>
                {agg.partRanks.map((row, i) => (
                  <tr key={row.partId}>
                    <td className="num">{i + 1}</td>
                    <td>
                      <Bi th={demoLabel(DEMO_PARTS, row.partId, 'th')} en={demoLabel(DEMO_PARTS, row.partId, 'en')} />
                    </td>
                    <td className="num">{row.claims}</td>
                    <td className="num">{row.ordered}</td>
                    <td className="num">{row.arrived}</td>
                    {row.medianWaitDays !== null ? (
                      <td className="num">
                        {Math.round(row.medianWaitDays)}
                        <span className="faint"> (n = {row.waitSamples})</span>
                      </td>
                    ) : (
                      <td className="num demo-gated" lang="en">
                        — <span className="faint">(n &lt; {DEMO_MIN_SAMPLE})</span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title" lang="th">
            สาเหตุการซ่อม <span className="faint">(จำลอง)</span>
          </h2>
          <span className="section-sub" lang="en">Repair reasons — synthetic.</span>
        </div>
        <div className="card card-pad">
          <ol className="demo-rank-list">
            {agg.reasonRanks.map((row) => (
              <li className="demo-rank-row" key={row.reasonId}>
                <span className="demo-rank-label">
                  <Bi
                    th={demoLabel(DEMO_REASONS, row.reasonId, 'th')}
                    en={demoLabel(DEMO_REASONS, row.reasonId, 'en')}
                  />
                </span>
                <span
                  className="demo-rank-bar"
                  aria-hidden="true"
                  style={{ width: `${Math.max(6, Math.round((row.claims / maxReasonClaims) * 100))}%` }}
                />
                <span className="demo-rank-count mono" lang="en">{row.claims}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title" lang="th">
            รุ่นรถในชุดข้อมูลจำลอง
          </h2>
          <span className="section-sub" lang="en">Models covered by the synthetic set.</span>
        </div>
        <div className="demo-chips">
          {DEMO_MODELS.map((model) => (
            <span className="demo-chip" key={model.id}>
              <Bi th={model.th} en={model.en} />
            </span>
          ))}
        </div>
      </section>

      <section className="section">
        <div className="card card-pad note-card">
          <span className="kicker" lang="en">About this demo</span>
          <span className="note-title">
            {lang === 'th' ? 'เกี่ยวกับหน้าสาธิตนี้' : 'About this demo'}
          </span>
          <p lang="th">
            ข้อมูลทั้งหมด{lang === 'th' ? 'สร้างขึ้นในเครื่องด้วย seed คงที่ ' : 'generated locally with fixed seed '}
            <span className="mono">{DEFAULT_DEMO_SEED}</span>
            {lang === 'th'
              ? ` — รีเฟรชแล้วได้ตัวเลขเดิมเสมอ กติกาการแสดงผลฝึกไว้ใช้กับของจริง: มัธยฐานเท่านั้น ไม่ใช้ค่าเฉลี่ย วันที่ไม่ทราบจะไม่ถูกนับเป็นศูนย์ และค่าที่ตัวอย่างน้อยกว่า ${DEMO_MIN_SAMPLE} จะไม่ถูกแสดง (ขึ้นเครื่องหมาย —)`
              : ' — refreshing reproduces the exact same numbers. The display rules rehearse the production design: medians never averages, unknown dates are never zeroed, and anything under a sample of ' + DEMO_MIN_SAMPLE + ' is withheld (shown as “—”).'}
          </p>
          <p lang="en">
            {lang === 'th'
              ? 'โค้ดของหน้านี้ถูกตัดออกจากบิลด์จริงทั้งหมด (dynamic import ภายใต้ import.meta.env.DEV) และ /api/stats ยังคงปิดอยู่ตามเดิม'
              : 'This page is code-split behind import.meta.env.DEV and fully excluded from production bundles; the /api/stats endpoint remains disabled as before.'}
          </p>
        </div>
      </section>
    </>
  )
}
