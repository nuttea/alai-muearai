/**
 * Two-step destructive action button: click arms it, click again confirms.
 *
 * It stays armed until the owner confirms or presses Cancel — there is no
 * countdown. An earlier version disarmed itself after a few seconds, which
 * made the confirm button vanish while a person was still reading it.
 *
 * All three labels follow the UI language: the defaults read it from the
 * app context, and callers pass `t(...)`-built strings (issue #19).
 *
 * Tags: ui, confirmation, i18n, destructive-action
 * Model: glm-5.4 (ZCode)
 * Related: src/client/styles.css (.confirm-pair), src/client/mobile.css,
 *          src/client/context.tsx
 */

import { useState } from 'react'
import { useApp } from '../context'

export function ConfirmButton({
  label,
  confirmLabel,
  cancelLabel,
  className = 'btn btn-danger btn-sm',
  busy,
  onConfirm,
}: {
  label: string
  confirmLabel?: string
  cancelLabel?: string
  className?: string
  busy?: boolean
  onConfirm: () => void
}) {
  const { lang } = useApp()
  const [armed, setArmed] = useState(false)

  if (armed) {
    return (
      <span className="confirm-pair">
        <button
          type="button"
          className={className}
          disabled={busy}
          lang={lang}
          onClick={() => {
            setArmed(false)
            onConfirm()
          }}
        >
          {confirmLabel ?? (lang === 'th' ? 'ยืนยัน' : 'Confirm')}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" lang={lang} onClick={() => setArmed(false)}>
          {cancelLabel ?? (lang === 'th' ? 'ยกเลิก' : 'Cancel')}
        </button>
      </span>
    )
  }

  return (
    <button
      type="button"
      className={className}
      lang={lang}
      onClick={() => setArmed(true)}
    >
      {label}
    </button>
  )
}
