/**
 * ErrorBoundary unit tests (node env, no jsdom): React elements are plain
 * objects, so the fallback tree is inspected directly without a DOM. Covers
 * the fallback state shape (getDerivedStateFromError), the fallback markup
 * (bilingual Thai/EN card reusing ErrorBanner's banner-error styling), and
 * the reporting contract (injected onError callback shape; default reporter
 * forwards to datadogRum.addError, mocked here).
 *
 * Tags: tests, error-handling, datadog, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/components/ErrorBoundary.tsx, src/client/App.tsx,
 *          src/client/components/ErrorBanner.tsx
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

vi.mock('@datadog/browser-rum', () => ({
  datadogRum: { addError: vi.fn() },
}))

// eslint-disable-next-line import/order -- vi.mock must precede the import it mocks
import { datadogRum } from '@datadog/browser-rum'
import {
  ErrorBoundary,
  errorFallbackCopy,
  reportErrorToDatadog,
  type BoundaryErrorInfo,
} from '../../src/client/components/ErrorBoundary'

const addErrorMock = vi.mocked(datadogRum.addError)

/** Flatten a rendered React element tree to its text content (no DOM). */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  const element = node as { props?: { children?: unknown } }
  return element.props ? textOf(element.props.children) : ''
}

function makeBoundary(
  props: Partial<{ onError: (error: unknown, info: BoundaryErrorInfo) => void; lang: 'th' | 'en' }> = {},
) {
  const children = <p className="probe">content</p>
  const boundary = new ErrorBoundary({ children, ...props })
  return { boundary, children }
}

beforeEach(() => {
  addErrorMock.mockClear()
})

describe('fallback state (getDerivedStateFromError)', () => {
  it('returns exactly the caught error as state, reference-preserved', () => {
    const error = new Error('boom')
    expect(ErrorBoundary.getDerivedStateFromError(error)).toEqual({ error })
    expect(ErrorBoundary.getDerivedStateFromError(error).error).toBe(error)
  })

  it('accepts non-Error throwables (strings) without reshaping them', () => {
    expect(ErrorBoundary.getDerivedStateFromError('string failure')).toEqual({
      error: 'string failure',
    })
  })

  it('renders children untouched while no error is held', () => {
    const { boundary, children } = makeBoundary()
    expect(boundary.render()).toBe(children)
  })

  it('renders null when there is neither error nor children', () => {
    const boundary = new ErrorBoundary({})
    expect(boundary.render()).toBeNull()
  })
})

describe('fallback markup (UI-language copy, ErrorBanner card styling)', () => {
  function renderFallback(lang?: 'th' | 'en'): { className: string; role: string; text: string; textLang: string } {
    const { boundary } = makeBoundary({ ...(lang ? { lang } : {}) } as Partial<{ lang: 'th' | 'en' }>)
    boundary.state = { error: new Error('boom') }
    const element = boundary.render() as {
      type: string
      props: { className: string; role: string; children: Array<{ props: { lang?: string; children?: unknown } }> }
    }
    return {
      className: element.props.className,
      role: element.props.role,
      text: textOf(element),
      textLang: element.props.children[0].props.lang ?? '',
    }
  }

  it('reuses the ErrorBanner card classes and alert role', () => {
    const fallback = renderFallback()
    expect(fallback.className).toBe('banner banner-error')
    expect(fallback.role).toBe('alert')
  })

  it('defaults to Thai copy, tagged Thai, and never shows the raw error message', () => {
    const copy = errorFallbackCopy()
    const fallback = renderFallback()
    expect(fallback.text).toContain(copy.th)
    expect(fallback.text).not.toContain(copy.en)
    expect(fallback.text).toContain('โหลดหน้าใหม่')
    expect(fallback.text).not.toContain('boom')
    expect(fallback.textLang).toBe('th')
  })

  it('shows only English copy, tagged English, when the UI language is English (issue #19)', () => {
    const copy = errorFallbackCopy()
    const fallback = renderFallback('en')
    expect(fallback.text).toContain(copy.en)
    expect(fallback.text).toContain('Reload')
    expect(fallback.text).not.toContain(copy.th)
    expect(fallback.text).not.toMatch(/[\u0E00-\u0E7F]/)
    expect(fallback.textLang).toBe('en')
  })

  it('exposes non-empty bilingual copy of a stable shape', () => {
    const copy = errorFallbackCopy()
    expect(Object.keys(copy).sort()).toEqual(['en', 'th'])
    expect(copy.th.length).toBeGreaterThan(0)
    expect(copy.en.length).toBeGreaterThan(0)
  })
})

describe('reporting contract (componentDidCatch)', () => {
  const error = new Error('render crash')
  const reactInfo = { componentStack: '\n    at ClaimDetailPage' }

  it('forwards the error and a component-stack-only info object to the injected callback', () => {
    const onError = vi.fn()
    const { boundary } = makeBoundary({ onError })

    boundary.componentDidCatch(error, reactInfo)

    expect(onError).toHaveBeenCalledTimes(1)
    const [reportedError, info] = onError.mock.calls[0]
    expect(reportedError).toBe(error)
    expect(info).toEqual({ componentStack: reactInfo.componentStack })
    // Injected reporter replaces Datadog entirely.
    expect(addErrorMock).not.toHaveBeenCalled()
  })

  it('defaults to datadogRum.addError when no callback is injected', () => {
    const { boundary } = makeBoundary()

    boundary.componentDidCatch(error, reactInfo)

    expect(addErrorMock).toHaveBeenCalledTimes(1)
    const [reportedError, context] = addErrorMock.mock.calls[0]
    expect(reportedError).toBe(error)
    expect(context).toEqual({
      component_stack: reactInfo.componentStack,
      source: 'error_boundary',
    })
  })

  it('passes componentStack: null through when React omits it', () => {
    const { boundary } = makeBoundary()
    boundary.componentDidCatch(error, { componentStack: null })
    expect(addErrorMock).toHaveBeenCalledWith(error, { component_stack: undefined, source: 'error_boundary' })
  })

  it('default reporter sends only the error and metadata (no message rewrites)', () => {
    const info: BoundaryErrorInfo = { componentStack: 'at StatsPage' }
    reportErrorToDatadog(error, info)
    expect(addErrorMock).toHaveBeenCalledWith(error, {
      component_stack: 'at StatsPage',
      source: 'error_boundary',
    })
    expect(addErrorMock).toHaveBeenCalledTimes(1)
  })
})
