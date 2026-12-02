/**
 * The pure half of in-place re-authentication (#15): which answers count as
 * "the sign-in ran out", how an interrupted action is captured, the one
 * pending slot, the same-owner rule and the single retry.
 *
 * The hook that drives the panel (src/client/useReauth.ts) is covered by the
 * browser journey in e2e/reauth.spec.ts.
 *
 * Tags: tests, reauth, retry, same-owner, capture
 * Model: glm-5.4 (ZCode)
 * Related: src/client/reauth.ts, src/client/useReauth.ts, e2e/reauth.spec.ts
 */

import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../src/client/api'
import {
  captureAction,
  isDestructive,
  isSignedOutAnswer,
  PendingActionSlot,
  RetryOnce,
  sameOwner,
} from '../../src/client/reauth'

const SIGNED_OUT = new ApiError(401, 'unauthorized', 'Sign in first.')
const WRONG_KEY = new ApiError(401, 'invalid_recovery_key', 'That key does not match.')

type NotePayload = { note: string }

/** captureAction with the test's concrete payload/result types. */
function cap(spec: object) {
  return captureAction(spec as import('../../src/client/reauth').ActionSpec<number, NotePayload>)
}

function spec(overrides: Record<string, unknown> = {}) {
  const request = vi.fn(async (payload: { note: string }) => payload.note.length)
  const onDone = vi.fn()
  return {
    request,
    onDone,
    base: {
      kind: 'update' as const,
      ownerId: 'guest-abc',
      payload: { note: 'hello' },
      request,
      onDone,
      ...overrides,
    },
  }
}

describe('which failure means "the sign-in ran out"', () => {
  it('is exactly the 401 unauthorized answer', () => {
    expect(isSignedOutAnswer(SIGNED_OUT)).toBe(true)
  })

  it('is not another 401 (a wrong recovery key is an input error)', () => {
    expect(isSignedOutAnswer(WRONG_KEY)).toBe(false)
  })

  it('is not a conflict, a network failure or a plain error', () => {
    expect(isSignedOutAnswer(new ApiError(409, 'stale_claim', 'changed elsewhere'))).toBe(false)
    expect(isSignedOutAnswer(new ApiError(0, 'network_error', 'offline'))).toBe(false)
    expect(isSignedOutAnswer(new Error('Sign in first.'))).toBe(false)
    expect(isSignedOutAnswer(null)).toBe(false)
  })
})

describe('capturing the interrupted action', () => {
  it('freezes exactly what was sent — a later edit of the original object changes nothing', () => {
    const payload = { note: 'hello', parts: [{ id: 'abcd1234' }] }
    const { base, request } = spec({ payload })
    const action = cap(base)
    payload.note = 'changed later'
    payload.parts.push({ id: 'zzzz9999' })
    expect(action.payload).toEqual({ note: 'hello', parts: [{ id: 'abcd1234' }] })
    expect(Object.isFrozen(action)).toBe(true)
    expect(Object.isFrozen(action.payload)).toBe(true)
    void action.send()
    expect(request).toHaveBeenCalledWith(action.payload)
  })

  it('sends the SAME payload on every attempt; completion belongs to the driver', async () => {
    const { base, request, onDone } = spec()
    const action = cap(base)
    await expect(action.send()).resolves.toBe(5)
    await expect(action.send()).resolves.toBe(5)
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0]![0]).toBe(request.mock.calls[1]![0])
    // send() only sends: the hook calls onDone once a result is confirmed.
    expect(onDone).not.toHaveBeenCalled()
    await action.onDone(5)
    expect(onDone).toHaveBeenCalledWith(5)
  })

  it('allows one replay, never a second', () => {
    const { base } = spec()
    const action = cap(base)
    expect(action.retries.claim()).toBe(true)
    expect(action.retries.claim()).toBe(false)
  })

  it('flags exactly the destructive kinds', () => {
    for (const kind of ['delete-claim', 'delete-account', 'rotate-key'] as const) {
      expect(isDestructive(kind)).toBe(true)
      expect(captureAction({ ...spec().base, kind }).destructive).toBe(true)
    }
    for (const kind of ['create', 'update', 'part-arrival', 'finish', 'reopen', 'loaner'] as const) {
      expect(isDestructive(kind)).toBe(false)
    }
  })
})

describe('one pending action at a time', () => {
  it('holds one; a second is refused until the first is released', () => {
    const slot = new PendingActionSlot()
    expect(slot.peek()).toBeNull()
    const first = cap(spec().base)
    const second = cap(spec().base)
    expect(slot.capture(first)).toBe(true)
    expect(slot.capture(second)).toBe(false)
    expect(slot.peek()).toBe(first)
    slot.release()
    expect(slot.peek()).toBeNull()
    expect(slot.capture(second)).toBe(true)
  })
})

describe('the same-owner rule', () => {
  it('only a non-empty id equal to the signed-in account passes', () => {
    expect(sameOwner('guest-abc', 'guest-abc')).toBe(true)
    expect(sameOwner('guest-abc', 'guest-xyz')).toBe(false)
    expect(sameOwner('', 'guest-abc')).toBe(false)
    expect(sameOwner(null, null)).toBe(false)
    expect(sameOwner('guest-abc', undefined)).toBe(false)
  })
})

describe('RetryOnce', () => {
  it('is true exactly once', () => {
    const retry = new RetryOnce()
    expect(retry.claim()).toBe(true)
    expect(retry.claim()).toBe(false)
    expect(retry.claim()).toBe(false)
  })
})
