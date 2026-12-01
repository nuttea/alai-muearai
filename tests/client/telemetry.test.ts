/**
 * The browser telemetry boundary, as data: what the Datadog SDKs are
 * allowed to be configured with, and what happens to an event before it
 * leaves the browser.
 *
 * Tags: tests, telemetry, datadog, privacy, scrubbing, replay
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/telemetry.ts
 */

import { describe, expect, it } from 'vitest'
import {
  buildLogsConfig,
  buildRumConfig,
  containsRecordId,
  scrubLogEvent,
  scrubRumEvent,
  scrubText,
} from '../../src/client/telemetry'

const ID = '0123456789abcdef01234567'
const OTHER = 'fedcba9876543210fedcba98'
const DD = { applicationId: 'app-id', clientToken: 'client-token' }

describe('scrubUrl', () => {
  it('replaces claim ids in API paths and in the app hash routes', () => {
    expect(scrubText(`https://x.dev/api/claims/${ID}`)).toBe('https://x.dev/api/claims/:id')
    expect(scrubText(`https://x.dev/api/claims/${ID}/parts/2?x=1`)).toBe(
      'https://x.dev/api/claims/:id/parts/:index?[redacted]', // queries never leave
    )
    expect(scrubText(`https://x.dev/api/admin/claims/${ID}/hide`)).toBe(
      'https://x.dev/api/admin/claims/:id/hide',
    )
    expect(scrubText(`https://x.dev/#/claims/${ID}`)).toBe('https://x.dev/#/claims/:id')
  })

  it('scrubs several ids in one text (error messages, stacks)', () => {
    expect(scrubText(`GET /api/claims/${ID} then /api/claims/${OTHER}`)).toBe(
      'GET /api/claims/:id then /api/claims/:id',
    )
  })

  it('treats any standalone 24-hex token as a claim id, even as bare text', () => {
    expect(scrubText(`claim ${ID} failed`)).toBe('claim :id failed')
    expect(containsRecordId(`claim ${ID} failed`)).toBe(true)
  })

  it('a 32-hex session id is NOT a claim id, but is redacted anyway (key-shaped)', () => {
    const session = 'session 0123456789abcdef0123456789abcdef (32 hex)'
    expect(containsRecordId(session)).toBe(false)
    expect(scrubText(session)).toBe('session [redacted] (32 hex)')
  })

  it('never rewrites anything that is not a claim id', () => {
    for (const untouched of [
      '/api/claims',
      '/api/claims/new',
      '/api/admin/claims',
      '/api/auth/me',
      '/ocr/models/rec.onnx',
      '/assets/index-9S1Oi5xG.js',
      '/assets/index-DaFFp-pq.css',
      'part 1932550-EC-C',
      'request 7dc1f3a0-9c2b-4d55-9a6e-1f0f4c3b2a11',
      'ref 0123456789abcdef0123456789 (25 hex)',
    ]) {
      expect(scrubText(untouched)).toBe(untouched)
      expect(containsRecordId(untouched)).toBe(false)
    }
    expect(containsRecordId(`/api/claims/${ID}`)).toBe(true)
    expect(containsRecordId(`#/claims/${ID}`)).toBe(true)
  })
})

describe('scrubRumEvent — the RUM beforeSend hook', () => {
  it('returns a boolean (the SDK drops the event on false)', () => {
    expect(typeof scrubRumEvent({ type: 'view', view: { url: 'https://x.dev/#/' } } as never)).toBe('boolean')
  })

  it('scrubs the view URL and referrer in place', () => {
    const event = {
      type: 'view',
      view: { url: `https://x.dev/#/claims/${ID}`, referrer: `https://x.dev/#/claims/${OTHER}` },
    } as never
    expect(scrubRumEvent(event)).toBe(true)
    const view = (event as { view: { url: string; referrer: string } }).view
    expect(view.url).toBe('https://x.dev/#/claims/:id')
    expect(view.referrer).toBe('https://x.dev/#/claims/:id')
  })

  it('scrubs resource URLs and the context object', () => {
    const event = {
      type: 'resource',
      date: 123,
      context: { route: 'claim-detail', nested: [`last was /api/claims/${ID}`], n: 3 },
      resource: { url: `https://x.dev/api/claims/${ID}/parts/1`, method: 'PATCH', status_code: 200 },
    } as never
    expect(scrubRumEvent(event)).toBe(true)
    const e = event as unknown as Record<string, unknown>
    expect((e.resource as { url: string }).url).toBe('https://x.dev/api/claims/:id/parts/:index')
    expect((e.resource as { status_code: number }).status_code).toBe(200)
    expect(e.context).toEqual({ route: 'claim-detail', nested: ['last was /api/claims/:id'], n: 3 })
    expect(e.date).toBe(123)
  })

  it('scrubs error messages, stacks and their resource URL', () => {
    const event = {
      type: 'error',
      error: {
        message: `Failed to load resource: /api/claims/${ID}`,
        stack: `Error: boom\n at x (https://x.dev/#/claims/${ID}:1:1)`,
        handling_stack: '…',
        resource: { url: `https://x.dev/api/claims/${OTHER}`, status_code: 500 },
      },
    } as never
    expect(scrubRumEvent(event)).toBe(true)
    const error = (event as { error: { message: string; stack: string; resource: { url: string } } }).error
    expect(error.message).toBe('Failed to load resource: /api/claims/:id')
    expect(error.stack).not.toContain(ID)
    expect(error.resource.url).toBe('https://x.dev/api/claims/:id')
  })

  it('DROPS an event whose claim id sits in a field the SDK keeps read-only', () => {
    // The SDK only writes a fixed list of fields back from beforeSend; a
    // nested http.url is not on it, so scrubbing cannot reach it.
    const event = {
      type: 'resource',
      resource: { url: 'https://x.dev/api/stats' },
      http: { url: `/api/claims/${ID}` },
    } as never
    expect(scrubRumEvent(event)).toBe(false)
  })

  it('never drops a view event (the SDK refuses to) — it is scrubbed instead', () => {
    const event = { type: 'view', view: { url: `https://x.dev/#/claims/${ID}` } } as never
    expect(scrubRumEvent(event)).toBe(true)
    expect(JSON.stringify(event)).not.toContain(ID)
  })

  it('scrubs a click target name (defensive: click tracking is switched off)', () => {
    const event = { type: 'action', action: { target: { name: `MOCK Shop /api/claims/${ID}` } } } as never
    expect(scrubRumEvent(event)).toBe(true)
    expect((event as { action: { target: { name: string } } }).action.target.name).toBe(
      'MOCK Shop /api/claims/:id',
    )
  })
})

describe('scrubLogEvent — the logs beforeSend hook', () => {
  it('scrubs message, http.url, error and context in place', () => {
    const event = {
      status: 'error',
      message: `GET /api/claims/${ID} 500`,
      http: { url: `https://x.dev/api/claims/${ID}`, method: 'GET' },
      error: { message: `x ${ID}`, stack: `at /api/claims/${ID}` },
      context: { route: 'claim-detail', detail: `/api/claims/${ID}` },
    } as never
    expect(scrubLogEvent(event)).toBe(true)
    const e = event as unknown as Record<string, unknown>
    expect(e.message).toBe('GET /api/claims/:id 500')
    expect(e.http).toEqual({ url: 'https://x.dev/api/claims/:id', method: 'GET' })
    expect(e.context).toEqual({ route: 'claim-detail', detail: '/api/claims/:id' })
    expect(JSON.stringify(e)).not.toContain(ID)
  })

  it('drops a log that still carries a claim id anywhere', () => {
    const event = { message: 'odd', origin: `/api/claims/${ID}` } as never
    expect(scrubLogEvent(event)).toBe(false)
  })
})

describe('the SDK init configuration', () => {
  it('RUM: no replay, no click names, no persistent anonymous id, scrub hook installed', () => {
    const config = buildRumConfig(DD, 'dev') as unknown as Record<string, unknown>
    expect(config.sessionReplaySampleRate).toBe(0)
    expect(config.sessionSampleRate).toBe(100)
    expect(config.trackUserInteractions).toBe(false)
    expect(config.trackAnonymousUser).toBe(false)
    expect(config.defaultPrivacyLevel).toBe('mask-user-input')
    expect(config.beforeSend).toBe(scrubRumEvent)
    expect(config.service).toBe('alai-muearai')
    expect(config.env).toBe('dev')
    expect(config.applicationId).toBe('app-id')
    // Nothing in the configuration identifies a person: no user is ever set.
    expect(config).not.toHaveProperty('user')
  })

  it('logs: no persistent anonymous id, errors forwarded, scrub hook installed', () => {
    const config = buildLogsConfig(DD, 'production') as unknown as Record<string, unknown>
    expect(config.trackAnonymousUser).toBe(false)
    expect(config.forwardErrorsToLogs).toBe(true)
    expect(config.beforeSend).toBe(scrubLogEvent)
    expect(config.env).toBe('production')
  })
})

// Third review: the scrubber handled claim ids only, while the docs promised
// emails, phones and recovery keys too.
describe('scrubText — emails, phones, recovery keys, URL queries', () => {
  const R = '[redacted]'

  it('redacts an email, keeping the text around it', () => {
    expect(scrubText('owner someone@example.com reported')).toBe(`owner ${R} reported`)
  })

  it('redacts a recovery key, dashed or not', () => {
    expect(scrubText('key ABCDEFGH-ABCDEFGH-ABCDEFGH-ABCDEFGH end')).toBe(`key ${R} end`)
    expect(scrubText('key ABCDEFGHIJKLMNOPQRSTUVWXYZ234567 end')).toBe(`key ${R} end`)
  })

  it('redacts Thai phone numbers with or without separators', () => {
    expect(scrubText('call 0812345678 now')).toBe(`call ${R} now`)
    expect(scrubText('call 081-234-5678 now')).toBe(`call ${R} now`)
    expect(scrubText('call +66 81 234 5678 now')).toBe(`call ${R} now`)
  })

  it('drops the query of any URL', () => {
    expect(scrubText('see https://x.example/a?recoveryKey=ABCDEFGH-ABCDEFGH-ABCDEFGH-ABCDEFGH&b=1 please'))
      .toBe('see https://x.example/a?[redacted] please')
  })

  it('leaves dates, part numbers and ordinary words alone', () => {
    for (const keep of ['2026-11-29', '1932550-EC-C', 'waiting 12 days', 'Model 3 2026']) {
      expect(scrubText(keep)).toBe(keep)
    }
  })
})
