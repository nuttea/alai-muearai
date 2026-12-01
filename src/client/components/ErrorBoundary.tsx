/**
 * Route-level error boundary — a render crash in a routed page shows a
 * bilingual Thai/EN fallback card (same `banner banner-error` styling as
 * ErrorBanner) instead of a blank shell.
 *
 * Reporting goes through datadogRum.addError with the component stack ONLY.
 * The raw error's own message may in principle embed anything, so the
 * fallback never renders it and we never attach claim text, emails, names,
 * or recovery keys to the report. Session replay stays OFF globally
 * (sessionReplaySampleRate: 0 in main.tsx) — the boundary never calls
 * startReplay, so a crash is never screen-recorded.
 *
 * The fallback reads in the UI language only; `lang` is passed in by App
 * because a class component cannot read the app context itself (issue #19).
 *
 * Tags: error-handling, datadog, privacy, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/App.tsx, src/client/components/ErrorBanner.tsx,
 *          src/client/main.tsx, tests/client/ErrorBoundary.test.ts
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { datadogRum } from '@datadog/browser-rum'

/** What the reporting callback receives (component stack has no user data —
 *  it is a list of component names, never text the user typed). */
export interface BoundaryErrorInfo {
  componentStack: string | null
}

export interface ErrorBoundaryProps {
  children?: ReactNode
  /** UI language of the fallback copy; defaults to Thai. */
  lang?: 'th' | 'en'
  /** Test seam: replaces the default Datadog reporter (injected spies). */
  onError?: (error: unknown, info: BoundaryErrorInfo) => void
}

export interface ErrorBoundaryState {
  error: unknown
}

/** Fallback copy, kept as data so node-env tests can assert it without a DOM. */
export function errorFallbackCopy(): { th: string; en: string } {
  return {
    th: 'เกิดข้อผิดพลาดในหน้านี้ โปรดลองโหลดหน้าใหม่',
    en: 'Something went wrong on this page. Please try reloading.',
  }
}

/** Default reporter: Datadog RUM only; replay must stay off. */
export function reportErrorToDatadog(error: unknown, info: BoundaryErrorInfo): void {
  datadogRum.addError(error, {
    component_stack: info.componentStack ?? undefined,
    source: 'error_boundary',
  })
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const report = this.props.onError ?? reportErrorToDatadog
    report(error, { componentStack: info.componentStack ?? null })
  }

  override render(): ReactNode {
    if (this.state.error === null) {
      return this.props.children ?? null
    }
    const copy = errorFallbackCopy()
    const lang = this.props.lang ?? 'th'
    return (
      <div className="banner banner-error" role="alert">
        <span className="banner-text" lang={lang}>
          {lang === 'th' ? copy.th : copy.en}
        </span>
        <button
          className="btn btn-ghost btn-sm"
          lang={lang}
          onClick={() => window.location.reload()}
        >
          {lang === 'th' ? 'โหลดหน้าใหม่' : 'Reload'}
        </button>
      </div>
    )
  }
}
