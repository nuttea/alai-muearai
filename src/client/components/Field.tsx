/**
 * Labeled form field wrapper: Thai label + tracked English sublabel (both
 * are shown together, each tagged with its own language — see `.bi-*` /
 * `.field-*` rules in styles.css, which reorder them per UI language).
 *
 * The hint, the error and the "required" marker switch with the UI language,
 * so they carry `lang={lang}` (issue #19: no switching text is permanently
 * tagged Thai).
 *
 * Tags: forms, ui, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/styles.css (.field), src/client/components/Bi.tsx,
 *          src/client/components/ClaimForm.tsx
 */

import type { ReactNode } from 'react'
import { useApp } from '../context'

export function Field({
  label,
  en,
  required,
  hint,
  error,
  children,
}: {
  label: string
  en?: string
  required?: boolean
  hint?: string
  error?: string
  children: ReactNode
}) {
  const { lang } = useApp()
  return (
    <label className="field">
      <span className="field-label">
        <span className="field-th" lang="th">{label}</span>
        {required ? <span className="req" lang={lang}>{lang === 'th' ? '* จำเป็น' : '* Required'}</span> : null}
        {en ? <span className="field-en" lang="en">{en}</span> : null}
      </span>
      {children}
      {hint ? <span className="field-hint" lang={lang}>{hint}</span> : null}
      {error ? <span className="field-error" lang={lang}>{error}</span> : null}
    </label>
  )
}
