/**
 * Bilingual label: Thai primary, small-caps English secondary.
 *
 * Tags: i18n, bilingual, thai-english
 * Model: glm-5.3-flash
 * Related: src/client/styles.css (.bi)
 */

export function Bi({ th, en, className }: { th: string; en?: string; className?: string }) {
  return (
    <span className={className ? `bi ${className}` : 'bi'}>
      <span className="bi-th" lang="th">{th}</span>
      {en ? <span className="bi-en" lang="en">{en}</span> : null}
    </span>
  )
}
