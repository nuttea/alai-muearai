/**
 * The client half of the expected-owner precondition: the API client names
 * the LIVE session account in X-Account-Id on the mutating session calls,
 * sends no header when signed out, and lets a re-auth replay pin the
 * original owner. Plus the pure classifier of the 409 answer.
 *
 * The hook's behaviour on that answer (the in-place account-changed panel)
 * is covered by the browser journey in e2e/account-mismatch.spec.ts.
 *
 * Tags: tests, api, expected-owner, account-mismatch, privacy
 * Model: glm-5.4 (ZCode)
 * Related: src/client/expectedOwner.ts, src/client/api.ts, src/client/reauth.ts,
 *          tests/client/reauth.test.ts, e2e/account-mismatch.spec.ts
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../src/client/api'
import {
  EXPECTED_OWNER_HEADER,
  actingAsOwner,
  expectedOwnerId,
  publishSessionOwner,
} from '../../src/client/expectedOwner'
import { isAccountMismatch, isSignedOutAnswer } from '../../src/client/reauth'

const OWNER_CALLS: Array<[name: string, run: () => Promise<unknown>, method: string, path: string]> = [
  ['createClaim', () => api.createClaim({ model: 'model3' }), 'POST', '/api/claims'],
  ['updateClaim', () => api.updateClaim('abc', { completedDate: null }), 'PATCH', '/api/claims/abc'],
  [
    'updatePartDates',
    () => api.updatePartDates('abc', 0, { arrivedDate: '2026-02-01' }),
    'PATCH',
    '/api/claims/abc/parts/0',
  ],
  ['deleteClaim', () => api.deleteClaim('abc'), 'DELETE', '/api/claims/abc'],
  ['rotateRecoveryKey', () => api.rotateRecoveryKey('key'), 'POST', '/api/auth/guest/rotate'],
  ['deleteAccount', () => api.deleteAccount(), 'DELETE', '/api/auth/account'],
  // The user's own sign-out names the account the page shows; the admin
  // actions name the administrator the page acts as.
  ['signOut as the shown account', () => api.signOut({ asOwner: true }), 'POST', '/api/auth/logout'],
  ['adminHideClaim', () => api.adminHideClaim('abc', 'note'), 'POST', '/api/admin/claims/abc/hide'],
  ['adminRestoreClaim', () => api.adminRestoreClaim('abc', 'note'), 'POST', '/api/admin/claims/abc/restore'],
]

/**
 * Calls that never carry the header. A plain signOut is one on purpose: the
 * re-authentication cleanup signs out whatever session the browser holds.
 */
const HEADERLESS_CALLS: Array<[name: string, run: () => Promise<unknown>]> = [
  ['fetchMeta', () => api.fetchMeta()],
  ['fetchStats', () => api.fetchStats()],
  ['fetchSession', () => api.fetchSession()],
  ['signInWithGoogle', () => api.signInWithGoogle('credential')],
  ['signOut (cleanup)', () => api.signOut()],
  ['createGuestAccount', () => api.createGuestAccount('token')],
  ['recoverGuestAccount', () => api.recoverGuestAccount('key', 'token')],
]

/** Private reads: they name the account the page acts for, like mutations. */
const PRIVATE_READS: Array<[name: string, run: () => Promise<unknown>, path: string]> = [
  ['listClaims', () => api.listClaims(), '/api/claims'],
  ['getClaim', () => api.getClaim('abc'), '/api/claims/abc'],
]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('X-Account-Id from the API client', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    publishSessionOwner(null)
    vi.stubGlobal('document', { cookie: '__Host-csrf=token' })
    fetchMock = vi.fn(async () => json({ claim: { id: 'abc' }, user: { id: 'u' }, csrfToken: 't', recoveryKey: 'k' }))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Header value the last fetch sent, or undefined when it sent none. */
  function lastHeader(name: string): string | undefined {
    const [, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
    return (init.headers as Headers).get(name) ?? undefined
  }

  it.each(OWNER_CALLS)('$name names the LIVE session owner', async (_name, run, method, path) => {
    publishSessionOwner('guest-live')
    await run()
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
    expect(url).toBe(path)
    expect(init.method).toBe(method)
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-live')
    // The id rides in the header only: not in the URL, not in the body.
    expect(url).not.toContain('guest-live')
    expect(String(init.body ?? '')).not.toContain('guest-live')
    // And the CSRF echo is still there on every mutation.
    expect((init.headers as Headers).get('x-csrf-token')).toBe('token')
  })

  it.each(PRIVATE_READS)('$name names the LIVE session owner', async (_name, run, path) => {
    publishSessionOwner('guest-live')
    await run()
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit]
    expect(url).toBe(path)
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-live')
    expect(url).not.toContain('guest-live')
  })

  it.each(PRIVATE_READS)('$name sends NO header when signed out', async (_name, run) => {
    publishSessionOwner(null)
    await run()
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBeUndefined()
  })

  it('reads the owner when each request is built — never a value captured earlier', async () => {
    publishSessionOwner('guest-before')
    const pending = api.deleteClaim('abc')
    publishSessionOwner('guest-after')
    await pending
    // request() reads the live owner the moment the call starts.
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-before')
    // The very next call carries the new live owner: nothing was cached.
    await api.deleteClaim('abc')
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-after')
  })

  it.each(OWNER_CALLS)('$name sends NO header when signed out', async (_name, run) => {
    publishSessionOwner(null)
    await run()
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBeUndefined()
  })

  it('treats an empty id as signed out', async () => {
    publishSessionOwner('')
    expect(expectedOwnerId()).toBeNull()
    await api.deleteAccount()
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBeUndefined()
  })

  it.each(HEADERLESS_CALLS)('$name never names an owner', async (_name, run) => {
    publishSessionOwner('guest-live')
    await run()
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBeUndefined()
  })

  it('pins a replay to the ORIGINAL owner, whatever the live session is', async () => {
    publishSessionOwner('guest-other')
    const result = await actingAsOwner('guest-original', async () => {
      expect(expectedOwnerId()).toBe('guest-original')
      await api.createClaim({ model: 'model3' })
      return 'done'
    })
    expect(result).toBe('done')
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-original')
    // The pin never outlives the replay.
    expect(expectedOwnerId()).toBe('guest-other')
    await api.deleteAccount()
    expect(lastHeader(EXPECTED_OWNER_HEADER)).toBe('guest-other')
  })

  it('removes the pin even when the replay throws', async () => {
    publishSessionOwner('guest-live')
    await expect(
      actingAsOwner('guest-original', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(expectedOwnerId()).toBe('guest-live')
  })
})

describe('which answer means "the signed-in account changed"', () => {
  const MISMATCH = new ApiError(409, 'account_mismatch', 'The signed-in account is not the one this page acts for.')

  it('is exactly the 409 account_mismatch answer', () => {
    expect(isAccountMismatch(MISMATCH)).toBe(true)
  })

  it('is not another 409 (a stale claim version is a conflict of its own)', () => {
    expect(isAccountMismatch(new ApiError(409, 'stale_claim', 'Changed.'))).toBe(false)
  })

  it('is not a sign-out answer, and a sign-out answer is not it', () => {
    const signedOut = new ApiError(401, 'unauthorized', 'Sign in first.')
    expect(isSignedOutAnswer(MISMATCH)).toBe(false)
    expect(isAccountMismatch(signedOut)).toBe(false)
    expect(isAccountMismatch(null)).toBe(false)
    expect(isAccountMismatch(new Error('network'))).toBe(false)
  })
})
