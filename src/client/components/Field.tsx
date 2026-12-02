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
  group = false,
  children,
}: {
  label: string
  en?: string
  required?: boolean
  hint?: string
  error?: string
  /**
   * True for a field that holds SEVERAL controls (a radio group): the
   * wrapper is then a <fieldset> with a <legend>, because a <label> may
   * wrap only one control and each radio carries its own label.
   */
  group?: boolean
  children: ReactNode
}) {
  const { lang } = useApp()
  const caption = (
    <span className="field-label">
      <span className="field-th" lang="th">{label}</span>
      {required ? <span className="req" lang={lang}>{lang === 'th' ? '* จำเป็น' : '* Required'}</span> : null}
      {en ? <span className="field-en" lang="en">{en}</span> : null}
    </span>
  )
  const notes = (
    <>
      {hint ? <span className="field-hint" lang={lang}>{hint}</span> : null}
      {error ? <span className="field-error" lang={lang}>{error}</span> : null}
    </>
  )
  if (group) {
    return (
      <fieldset className="field field-group">
        <legend className="field-label">{caption.props.children}</legend>
        {children}
        {notes}
      </fieldset>
    )
  }
  return (
    <label className="field">
      {caption}
      {children}
      {notes}
    </label>
  )
}
