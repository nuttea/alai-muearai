/**
 * Horizontal bar list for aggregate insights — pure CSS, no chart library.
 *
 * Bars encode the published medians (days); every value is ALSO present as
 * text so the data is never graphic-only (screen readers and no-image
 * clients get the numbers). Bar length is proportional to the largest value
 * in the list; a floor keeps the smallest bar visible. Sub-lines carry the
 * secondary metric and (rounded) sample size.
 *
 * Labels arrive already in the UI language; they are tagged with it
 * (issue #19).
 *
 * Tags: component, stats, visualization, i18n, accessibility
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/StatsPage.tsx, src/client/styles.css (.barlist-*)
 */

import { useApp } from '../context'

export interface BarListItem {
  /** Stable key (canonical meta id). */
  id: string;
  /** Display label in the active language (canonical ids only, no free text). */
  label: string;
  /** Bar length = the metric value (median days). */
  value: number;
  /** Full text of the value, e.g. "27 วัน" / "27 days". */
  valueLabel: string;
  /** Optional secondary line under the bar, e.g. "รออะไหล่ 18 วัน · 10 เคลม". */
  subLabel?: string;
}

export function BarList({ items }: { items: BarListItem[] }) {
  const { lang } = useApp()
  if (items.length === 0) return null
  const max = Math.max(...items.map((it) => it.value), 1)
  return (
    <ol className="barlist">
      {items.map((it, i) => {
        // >=6% width floor: a one-day bar stays visible next to a 30-day one.
        const width = Math.max(6, Math.round((it.value / max) * 100))
        return (
          <li key={it.id} className="barlist-row">
            <span className="barlist-rank" aria-hidden="true">
              {i + 1}
            </span>
            <span className="barlist-label" lang={lang}>
              {it.label}
            </span>
            <span
              className="barlist-track"
              role="img"
              aria-label={`${it.label}: ${it.valueLabel}`}
            >
              <span className="barlist-fill" style={{ width: `${width}%` }} />
            </span>
            <span className="barlist-value">{it.valueLabel}</span>
            {it.subLabel ? (
              <span className="barlist-sub" lang={lang}>
                {it.subLabel}
              </span>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}
