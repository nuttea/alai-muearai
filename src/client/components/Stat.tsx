/**
 * Instrument-readout stat block for the public stats page.
 *
 * The unit, the gated line and the sample line follow the UI language and
 * are tagged with it (issue #19); the label stays the bilingual pair.
 *
 * Tags: ui, stats, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/styles.css (.stat), src/client/pages/StatsPage.tsx
 */

import { Bi } from './Bi'
import { useApp } from '../context'

export function Stat({
  label,
  en,
  value,
  unit,
  sample,
  gated,
}: {
  label: string
  en: string
  value: string
  unit?: string
  /** Sample size behind a median, shown as "n". */
  sample?: number | null
  /** True when the backend gated the value (privacy threshold). */
  gated?: boolean
}) {
  const { lang } = useApp()
  return (
    <div className="stat">
      <div className={gated ? 'stat-value stat-gated' : 'stat-value'} aria-live="polite">
        {gated ? '—' : value}
        {unit && !gated ? <span className="stat-unit" lang={lang}>{unit}</span> : null}
      </div>
      <div className="stat-label">
        <Bi th={label} en={en} />
      </div>
      {gated ? (
        <div className="stat-sample" lang={lang}>{lang === 'th' ? 'ยังรายงานไม่พอ รอสถิติเมื่อมีเคสมากขึ้น' : 'Not enough reports yet'}</div>
      ) : sample != null && sample > 0 ? (
        <div className="stat-sample mono" lang={lang}>n ≈ {sample}</div>
      ) : null}
    </div>
  )
}
