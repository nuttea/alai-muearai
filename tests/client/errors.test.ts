/**
 * Error language: a known API error code reads in the UI language, the
 * client's own network message is per language, and an unknown code keeps
 * the server's message verbatim. Both languages are asserted for every
 * code, without retyping the Thai copy (it is checked to be Thai, distinct
 * from the English, and NOT the server's English line).
 *
 * Tags: tests, errors, i18n, api
 * Model: glm-5.4 (ZCode)
 * Related: src/client/errors.ts, src/client/api.ts, tests/client/ErrorBanner.test.tsx
 */

import { describe, expect, it } from 'vitest'
import { ApiError, API_UNAVAILABLE } from '../../src/client/api'
import { copyFor, LEGACY_NETWORK_MESSAGE, messageFor } from '../../src/client/errors'
import type { Lang } from '../../src/client/types'

const THAI = /[\u0E00-\u0E7F]/

/** Every code the worker sends that the client knows (plus its own two). */
const KNOWN_CODES = [
  'unauthorized',
  'forbidden',
  'csrf_failed',
  'origin_failed',
  'rate_limited',
  'stale_claim',
  'not_found',
  'invalid_recovery_key',
  'captcha_failed',
  'captcha_unavailable',
  'captcha_not_configured',
  'invalid_captcha',
  'missing_captcha',
  'invalid_body',
  'invalid_json',
  'missing_field',
  'field_too_long',
  'conflicting_field',
  'invalid_date',
  'invalid_model',
  'invalid_reason',
  'invalid_part',
  'invalid_province',
  'too_many_parts',
  'payload_too_large',
  'network_error',
  'bad_response',
]

const SERVER_LINE = 'Some English words from the worker.'

describe('known codes read in the UI language, in both languages', () => {
  for (const code of KNOWN_CODES) {
    it(code, () => {
      const error = new ApiError(400, code, SERVER_LINE)
      const th = messageFor(error, 'th')
      const en = messageFor(error, 'en')
      expect(th).toMatch(THAI)
      expect(th).not.toContain(SERVER_LINE)
      expect(en).not.toMatch(THAI)
      expect(en).not.toContain(SERVER_LINE)
      expect(th).not.toBe(en)
      // Stable: the same code gives the same text every time.
      expect(messageFor(new ApiError(500, code, 'other wording'), 'th')).toBe(th)
    })
  }

  it('the presentation copy is data: copyFor returns both languages', () => {
    expect(copyFor('rate_limited')).toEqual({ th: messageFor(new ApiError(429, 'rate_limited', 'x'), 'th'), en: messageFor(new ApiError(429, 'rate_limited', 'x'), 'en') })
    expect(copyFor('something_new')).toBeNull()
  })

  it('a future captcha_* code still reads as a human-check problem; nothing else is guessed', () => {
    const th = messageFor(new ApiError(403, 'captcha_brand_new', SERVER_LINE), 'th')
    expect(th).toMatch(THAI)
    expect(th).not.toContain(SERVER_LINE)
    expect(copyFor('not_a_real_code')).toBeNull()
  })

  it('an account changed in another tab is explained in both languages', () => {
    const en = messageFor(new ApiError(409, 'account_mismatch', SERVER_LINE), 'en')
    const th = messageFor(new ApiError(409, 'account_mismatch', SERVER_LINE), 'th')
    expect(en).toBe("The signed-in account changed in another tab — reload the page to see that account's claims.")
    expect(th).toMatch(THAI)
    expect(th).not.toContain(SERVER_LINE)
    expect(copyFor('invalid_something_new')).toBeNull()
  })

  it('the English copy of the codes the claim form and sign-in can hit', () => {
    const en = (code: string) => messageFor(new ApiError(400, code, SERVER_LINE), 'en')
    expect(en('stale_claim')).toBe('This claim was changed elsewhere after you opened it — reload the claim before saving')
    expect(en('missing_field')).toBe('Some required fields are still empty')
    expect(en('field_too_long')).toBe('Some text is too long')
    expect(en('too_many_parts')).toBe('A claim can hold at most 20 parts')
    expect(en('invalid_recovery_key')).toBe('That recovery key is not valid — check it and try again')
    expect(en('rate_limited')).toBe('Too many attempts — wait a moment and try again')
    expect(en('unauthorized')).toBe('Your sign-in has expired — please sign in again')
    expect(en('captcha_failed')).toBe('The human check did not pass — please try again')
    expect(en('captcha_not_configured')).toBe('Guest sign-in is not set up on this server')
  })

  it('the list-reference codes share one sentence', () => {
    const en = messageFor(new ApiError(400, 'invalid_province', SERVER_LINE), 'en')
    for (const code of ['invalid_model', 'invalid_reason', 'invalid_part']) {
      expect(messageFor(new ApiError(400, code, SERVER_LINE), 'en')).toBe(en)
    }
  })
})

describe('the network message is per language', () => {
  it('no longer one fixed mixed-language sentence', () => {
    const network = new ApiError(0, 'network_error', API_UNAVAILABLE)
    const th = messageFor(network, 'th')
    const en = messageFor(network, 'en')
    expect(th).toMatch(THAI)
    expect(th).not.toMatch(/[A-Za-z]{4,}/) // no English phrase left in the Thai line
    expect(en).toBe('Could not reach the server — check your connection and try again')
    expect(en).not.toMatch(THAI)
  })

  it('an unexpected answer from the server has its own line', () => {
    expect(messageFor(new ApiError(502, 'bad_response', API_UNAVAILABLE), 'en')).toBe(
      'The server sent an unexpected answer — try again',
    )
  })

  it('a caller that stored the OLD fixed sentence as text is still understood', () => {
    expect(API_UNAVAILABLE).toBe(LEGACY_NETWORK_MESSAGE)
    expect(messageFor(API_UNAVAILABLE, 'en')).toBe('Could not reach the server — check your connection and try again')
    expect(messageFor(API_UNAVAILABLE, 'th')).toMatch(THAI)
  })
})

describe('what is never translated', () => {
  it('an unknown code keeps the server message verbatim, in both languages', () => {
    const error = new ApiError(418, 'teapot', SERVER_LINE)
    expect(messageFor(error, 'th')).toBe(SERVER_LINE)
    expect(messageFor(error, 'en')).toBe(SERVER_LINE)
  })

  it('a plain Error keeps its message', () => {
    expect(messageFor(new Error('boom'), 'th')).toBe('boom')
    expect(messageFor(new Error('boom'), 'en')).toBe('boom')
  })

  it('a string passes through (callers build theirs with t(...))', () => {
    for (const lang of ['th', 'en'] as const satisfies Lang[]) {
      expect(messageFor('already localized', lang)).toBe('already localized')
    }
  })

  it('falls back when there is nothing to show', () => {
    expect(messageFor(null, 'th', 'fallback')).toBe('fallback')
    expect(messageFor(undefined, 'en', 'fallback')).toBe('fallback')
    expect(messageFor('', 'en', 'fallback')).toBe('fallback')
    expect(messageFor('   ', 'en', 'fallback')).toBe('fallback')
    expect(messageFor(new Error(''), 'en', 'fallback')).toBe('fallback')
    expect(messageFor({ code: 'x' }, 'en', 'fallback')).toBe('fallback')
    expect(messageFor(null, 'en')).toBe('')
  })
})
