/**
 * ErrorBanner tests (node env, no jsdom): React elements are plain objects,
 * so the rendered tree is inspected directly without a DOM.
 *
 * Regression: callers hand this component STRINGS (SignInPage keeps
 * `error` as `string | null`), and the banner used to print only
 * Error instances — so a specific "Too many requests. Try again in about
 * 40 seconds." collapsed into "Something went wrong".
 *
 * Language (issue #19): the fallback line and the Retry label follow the UI
 * language, and the message span is tagged with it.
 *
 * Tags: tests, error-handling, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ErrorBanner.tsx, src/client/pages/SignInPage.tsx
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

let lang: 'th' | 'en' = 'th'
vi.mock('../../src/client/context', () => ({
  useApp: () => ({ lang }),
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import { ApiError } from '../../src/client/api'
import { ErrorBanner, errorBannerFallback } from '../../src/client/components/ErrorBanner'

type El = { props: { role?: string; lang?: string; children?: unknown } }

/** What ErrorBanner returns, with the props this test reads made explicit. */
function render(error: unknown, onRetry?: () => void): El & { props: { children: unknown[] } } {
  return ErrorBanner({ error, onRetry }) as unknown as ReturnType<typeof render>
}

function alertText(el: ReturnType<typeof render>): string {
  return (el.props.children[0] as El).props.children as string
}

beforeEach(() => {
  lang = 'th'
})

describe('ErrorBanner shows the message it was given', () => {
  it('prints a plain string (how the sign-in page reports failures)', () => {
    const el = render('Too many requests. Try again in about 40 seconds.')
    expect(el.props.role).toBe('alert')
    expect(alertText(el)).toBe('Too many requests. Try again in about 40 seconds.')
  })

  it('prints an ApiError / Error message', () => {
    // A KNOWN code is presented in the UI language (Thai mode here), never
    // as the server's English line; see "follows the UI language" below for
    // English mode and for an unknown code, which stays verbatim.
    expect(alertText(render(new ApiError(409, 'stale_claim', 'The claim changed meanwhile'))))
      .toMatch(/[\u0E00-\u0E7F]/)
    expect(alertText(render(new ApiError(409, 'stale_claim', 'The claim changed meanwhile'))))
      .not.toBe('The claim changed meanwhile')
    expect(alertText(render(new Error('boom')))).toBe('boom')
  })

  it('falls back to the Thai line for anything else in Thai mode', () => {
    expect(alertText(render(null))).toBe('เกิดข้อผิดพลาด')
    expect(alertText(render({ code: 'x' }))).toBe('เกิดข้อผิดพลาด')
    expect(alertText(render('   '))).toBe('เกิดข้อผิดพลาด')
  })

  it('renders a retry button only when given a handler', () => {
    const onRetry = vi.fn()
    const withRetry = render('x', onRetry)
    expect(Array.isArray(withRetry.props.children)).toBe(true)
    expect(withRetry.props.children).toHaveLength(2)
    expect(render('x').props.children[1]).toBeNull()
  })
})

describe('ErrorBanner follows the UI language (issue #19)', () => {
  it('English mode: English fallback, English Retry, tagged lang="en"', () => {
    lang = 'en'
    const el = render(null, () => {})
    expect(alertText(el)).toBe(errorBannerFallback().en)
    expect(alertText(el)).not.toMatch(/[\u0E00-\u0E7F]/)
    const retry = el.props.children[1] as El & { props: { children: string } }
    expect(retry.props.children).toBe('Retry')
    expect(retry.props.lang).toBe('en')
    expect((el.props.children[0] as El).props.lang).toBe('en')
  })

  it('Thai mode: Thai fallback and Thai Retry, tagged lang="th"', () => {
    const el = render(null, () => {})
    expect(alertText(el)).toBe(errorBannerFallback().th)
    const retry = el.props.children[1] as El & { props: { children: string } }
    expect(retry.props.children).toBe('ลองใหม่')
    expect(retry.props.lang).toBe('th')
  })

  it('the fallback is one language per string — never "Thai (English)"', () => {
    expect(errorBannerFallback().en).not.toMatch(/[\u0E00-\u0E7F]/)
    expect(errorBannerFallback().th).not.toMatch(/[A-Za-z]{3,}/)
  })

  it('a known code follows the UI language; an unknown code stays verbatim', () => {
    const rateLimited = new ApiError(429, 'rate_limited', 'Too many requests. Try again in about 40 seconds.')
    lang = 'en'
    try {
      expect(alertText(render(rateLimited))).toBe('Too many attempts — wait a moment and try again')
      const network = new ApiError(0, 'network_error', 'does not matter')
      expect(alertText(render(network))).toBe('Could not reach the server — check your connection and try again')
    } finally {
      lang = 'th'
    }
    const thaiLine = alertText(render(rateLimited))
    expect(thaiLine).toMatch(/[\u0E00-\u0E7F]/)
    expect(thaiLine).not.toContain('Too many requests')
    expect(alertText(render(new ApiError(0, 'network_error', 'x')))).not.toMatch(/[A-Za-z]{4,}/)
    // Unknown code: the server's English is all there is, in either language.
    const unknown = new ApiError(418, 'teapot', 'Short and stout.')
    for (lang of ['th', 'en'] as const) {
      expect(alertText(render(unknown))).toBe('Short and stout.')
    }
    lang = 'th'
  })
})
