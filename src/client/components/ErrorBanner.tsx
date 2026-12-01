/**
 * Error banner with optional retry.
 *
 * Accepts an Error, an ApiError, or a plain STRING (pages that keep their
 * error state as text) — a specific server message must never collapse into
 * the generic line just because of its type.
 *
 * The fallback line and the Retry label follow the UI language, and the
 * message is tagged with it (issue #19). A message handed in by a caller is
 * assumed to be in the UI language — callers build theirs with `t(...)`.
 *
 * Tags: error-handling, ui, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts (ApiError), tests/client/ErrorBanner.test.tsx
 */

import { useApp } from '../context'
import { messageFor } from '../errors'

/** Fallback copy, kept as data so node-env tests can assert it without a DOM. */
export function errorBannerFallback(): { th: string; en: string } {
  return { th: 'เกิดข้อผิดพลาด', en: 'Something went wrong' }
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { lang } = useApp()
  const fallback = errorBannerFallback()
  // Known codes read in the UI language (src/client/errors.ts); an unknown
  // code keeps the server's message; strings pass through as before.
  const message = messageFor(error, lang, lang === 'th' ? fallback.th : fallback.en)
  return (
    <div className="banner banner-error" role="alert">
      <span className="banner-text" lang={lang}>{message}</span>
      {onRetry ? (
        <button className="btn btn-ghost btn-sm" onClick={onRetry} lang={lang}>
          {lang === 'th' ? 'ลองใหม่' : 'Retry'}
        </button>
      ) : null}
    </div>
  )
}
