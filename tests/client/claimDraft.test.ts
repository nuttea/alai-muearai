/**
 * Owner-scoped claim drafts (#14): what is stored, for whom, for how long,
 * and what happens when storage is missing, blocked or corrupted.
 *
 * Tags: tests, claim-draft, sessionStorage, owner-scoped, concurrency
 * Model: glm-5.4 (ZCode)
 * Related: src/client/claimDraft.ts, tests/client/navigationGuard.test.ts,
 *          src/client/components/ClaimForm.tsx
 */

import { describe, expect, it, vi } from 'vitest'
import {
  CLAIM_DRAFT_KEY,
  CLAIM_DRAFT_TTL_MS,
  CLAIM_DRAFT_VERSION,
  createClaimDraftStore,
  getDefaultClaimDraftStore,
  parseClaimDraft,
  sanitiseDraftFields,
} from '../../src/client/claimDraft'
import type { ClaimDraftFields, KeyValueStore } from '../../src/client/claimDraft'

const OWNER = 'user_owner_a'
const OTHER = 'user_owner_b'
const DAY = 24 * 60 * 60 * 1000
const T0 = 1_800_000_000_000
const NEW = { ownerId: OWNER, mode: 'new', claimId: null } as const
const EDIT = { ownerId: OWNER, mode: 'edit', claimId: '0123456789abcdef01234567' } as const

function fields(): ClaimDraftFields {
  return {
    model: 'model3',
    provinceId: 'bangkok',
    reasonId: 'other',
    reasonOther: 'backed into a pillar',
    shopId: 'other',
    shopOther: 'Sombat Auto',
    incidentDate: '2026-11-01',
    submittedDate: '2026-11-02',
    loanerCar: null,
    carUsable: 'not_drivable',
    notes: 'mileage 12,000',
    parts: [
      // A saved part (stable id) flipped to arrived.
      {
        id: 'part_1',
        partId: 'bumper',
        partOther: '',
        partSku: '1932550-EC-C',
        partDescription: '',
        orderedDate: '',
        arrivedDate: '2026-11-10',
        expectedArrivalDate: '2026-12-15',
        arrived: true,
      },
      // An UNFINISHED row: part picked, name typed, nothing else.
      {
        id: '',
        partId: 'other',
        partOther: 'headlamp trim',
        partSku: '',
        partDescription: '',
        orderedDate: '',
        arrivedDate: '',
        expectedArrivalDate: '',
        arrived: false,
      },
    ],
  }
}

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  const store: KeyValueStore = {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key)
    }),
  }
  return { store, map, raw: () => map.get(CLAIM_DRAFT_KEY) ?? null }
}

function at(time: number) {
  let now = time
  return { now: () => now, tick: (ms: number) => { now += ms } }
}

describe('serialisation round-trip', () => {
  it('restores the unfinished part rows, their stable ids and the arrived toggle', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    const restored = createClaimDraftStore(storage.store, at(T0 + 1000).now).load(NEW)
    expect(restored?.fields).toEqual(fields())
    expect(restored?.fields.parts[0]).toMatchObject({ id: 'part_1', arrived: true, arrivedDate: '2026-11-10' })
    expect(restored?.fields.parts[1]).toMatchObject({ id: '', arrived: false, partOther: 'headlamp trim' })
    expect(restored).toMatchObject({ ownerId: OWNER, mode: 'new', claimId: null, baseUpdatedAt: null, v: CLAIM_DRAFT_VERSION })
    expect(restored?.expiresAt).toBe(T0 + CLAIM_DRAFT_TTL_MS)
  })

  it('a draft edit keeps the ORIGINAL server version editing began against', () => {
    const storage = fakeStorage()
    const clock = at(T0)
    const store = createClaimDraftStore(storage.store, clock.now)
    store.save({ ...EDIT, baseUpdatedAt: '2026-11-20T08:00:00.000Z', fields: fields() })

    const restored = store.load(EDIT)
    expect(restored?.mode).toBe('edit')
    expect(restored?.claimId).toBe(EDIT.claimId)
    expect(restored?.baseUpdatedAt).toBe('2026-11-20T08:00:00.000Z')
  })

  it('stores only the allowlisted fields — anything else handed over is dropped', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    const leaky = {
      ...fields(),
      recoveryKey: 'amrk_secret',
      csrfToken: 'csrf-secret',
      turnstileToken: 'captcha',
      cookie: 'session=abc',
      ocrRawText: 'TESLA REPAIR ORDER ...',
      screenshotBase64: 'AAAA',
    }
    // @ts-expect-error — deliberately over-full object, as a regression probe
    store.save({ ...NEW, baseUpdatedAt: null, fields: leaky, accessToken: 'x' })
    const raw = storage.raw() ?? ''
    for (const secret of ['amrk_secret', 'csrf-secret', 'captcha', 'session=abc', 'TESLA REPAIR', 'AAAA', 'accessToken']) {
      expect(raw).not.toContain(secret)
    }
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(
      ['baseUpdatedAt', 'claimId', 'expiresAt', 'fields', 'mode', 'ownerId', 'revision', 'savedAt', 'v'],
    )
  })

  it('bounds what is written: at most 20 parts and capped text', () => {
    const row = { ...fields().parts[0], partDescription: 'x'.repeat(500) }
    const capped = { ...fields(), notes: 'n'.repeat(9_000), parts: Array.from({ length: 20 }, () => row) }
    const clean = sanitiseDraftFields(capped)
    expect(clean?.parts).toHaveLength(20)
    expect(clean?.parts[0].partDescription).toHaveLength(200)
    expect(clean?.notes).toHaveLength(2000)
    // More rows than the form can hold is not a form snapshot at all.
    expect(sanitiseDraftFields({ ...capped, parts: Array.from({ length: 21 }, () => row) })).toBeNull()
  })
})

describe('ownership', () => {
  it('does not restore a draft into a different signed-in owner', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    expect(store.load({ ...NEW, ownerId: OTHER })).toBeNull()
    expect(store.load({ ...NEW, ownerId: '' })).toBeNull()
    // The other owner's edit of the same tab neither sees nor erases it.
    expect(store.load({ ...EDIT, ownerId: OTHER })).toBeNull()
    expect(storage.raw()).not.toBeNull()
  })

  it('restores only for the same target: another claim, or new-vs-edit, is not this draft', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })

    expect(store.load(EDIT)).not.toBeNull()
    expect(store.load({ ...EDIT, claimId: 'ffffffffffffffffffffffff' })).toBeNull()
    expect(store.load(NEW)).toBeNull()
  })

  it('clearForOwner removes only that owner\'s draft', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    store.clearForOwner(OTHER) // a different account signs out in this tab
    expect(store.load(NEW)).not.toBeNull()

    store.clearForOwner(OWNER) // deliberate sign-out of the draft's owner
    expect(store.load(NEW)).toBeNull()
    expect(storage.raw()).toBeNull()
  })
})

describe('expiry', () => {
  it('states its lifetime: 7 days', () => {
    expect(CLAIM_DRAFT_TTL_MS).toBe(7 * DAY)
  })

  it('is restored the day before expiry and discarded exactly at expiry', () => {
    const storage = fakeStorage()
    const clock = at(T0)
    const store = createClaimDraftStore(storage.store, clock.now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    clock.tick(CLAIM_DRAFT_TTL_MS - 1)
    expect(store.load(NEW)).not.toBeNull()

    clock.tick(1)
    expect(store.load(NEW)).toBeNull()
    // Expired means gone, not merely ignored.
    expect(storage.raw()).toBeNull()
  })

  it('a snapshot "saved" far in the future (clock moved back) is not trusted', () => {
    const storage = fakeStorage()
    const clock = at(T0)
    const store = createClaimDraftStore(storage.store, clock.now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    clock.tick(-3 * DAY)
    expect(store.load(NEW)).toBeNull()
  })
})

describe('corrupt, unknown and missing storage', () => {
  const bad = [
    ['corrupt JSON', '{not json'],
    ['wrong version', JSON.stringify({ v: 999, ownerId: OWNER, mode: 'new', claimId: null, savedAt: T0, fields: fields() })],
    ['missing owner', JSON.stringify({ v: 1, mode: 'new', claimId: null, savedAt: T0, fields: fields() })],
    ['edit without claim id', JSON.stringify({ v: 1, ownerId: OWNER, mode: 'edit', savedAt: T0, fields: fields() })],
    ['fields of the wrong shape', JSON.stringify({ v: 1, ownerId: OWNER, mode: 'new', claimId: null, savedAt: T0, fields: { model: 3 } })],
    ['not an object', '[1,2,3]'],
  ] as const

  for (const [name, raw] of bad) {
    it(`discards ${name} without throwing, then works normally`, () => {
      const storage = fakeStorage({ [CLAIM_DRAFT_KEY]: raw })
      const store = createClaimDraftStore(storage.store, at(T0).now)
      expect(store.load(NEW)).toBeNull()
      expect(storage.raw()).toBeNull() // discarded, never left to resurface
      store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
      expect(store.load(NEW)?.fields).toEqual(fields())
    })
  }

  it('parseClaimDraft reports corrupt input as purge, an empty slot as nothing', () => {
    expect(parseClaimDraft('{oops', T0)).toEqual({ draft: null, purge: true })
    expect(parseClaimDraft(null, T0)).toEqual({ draft: null, purge: false })
  })

  it('unknown properties inside a stored snapshot are dropped, not trusted', () => {
    const tampered = JSON.stringify({
      v: 1,
      ownerId: OWNER,
      mode: 'new',
      claimId: null,
      baseUpdatedAt: 'should-not-survive-new',
      savedAt: T0,
      expiresAt: T0 + 100 * DAY, // a forged far-future expiry is ignored
      revision: 1,
      fields: { ...fields(), cookie: 'a', parts: [{ ...fields().parts[0], extra: 'x' }] },
    })
    const { draft } = parseClaimDraft(tampered, T0)
    expect(draft?.baseUpdatedAt).toBeNull()
    expect(draft?.expiresAt).toBe(T0 + CLAIM_DRAFT_TTL_MS)
    expect(draft?.fields).not.toHaveProperty('cookie')
    expect(JSON.stringify(draft)).not.toContain('"extra"')
  })

  it('falls back to an in-memory draft when there is no storage at all', () => {
    const store = createClaimDraftStore(null, at(T0).now)
    expect(store.isPersistent()).toBe(false)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    expect(store.load(NEW)?.fields).toEqual(fields())
  })

  it('falls back to memory when storage throws on access (private mode / denied)', () => {
    const hostile: KeyValueStore = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('SecurityError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }
    const store = createClaimDraftStore(hostile, at(T0).now)
    expect(store.isPersistent()).toBe(false)
    expect(() => store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })).not.toThrow()
    expect(store.load(NEW)?.fields).toEqual(fields())
    expect(() => store.clear()).not.toThrow()
    expect(store.load(NEW)).toBeNull()
  })

  it('keeps the draft in memory when the storage QUOTA is exhausted mid-edit', () => {
    let full = false
    const map = new Map<string, string>()
    const storage: KeyValueStore = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        if (full) throw new Error('QuotaExceededError')
        map.set(key, value)
      },
      removeItem: (key) => {
        map.delete(key)
      },
    }
    const store = createClaimDraftStore(storage, at(T0).now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    expect(store.isPersistent()).toBe(true)

    full = true
    const edited = { ...fields(), notes: 'typed after the quota ran out' }
    expect(() => store.save({ ...NEW, baseUpdatedAt: null, fields: edited })).not.toThrow()
    // The newest content is what comes back, not the older persisted copy.
    expect(store.load(NEW)?.fields.notes).toBe('typed after the quota ran out')
  })

  it('the in-memory draft expires exactly like a stored one', () => {
    const clock = at(T0)
    const store = createClaimDraftStore(null, clock.now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    clock.tick(CLAIM_DRAFT_TTL_MS)
    expect(store.load(NEW)).toBeNull()
    expect(store.revision()).toBe(1) // the counter is never reused
  })

  it('the default page store never throws even when sessionStorage is unusable', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError')
      },
    })
    try {
      const store = getDefaultClaimDraftStore()
      expect(() => store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })).not.toThrow()
      expect(store.load(NEW)?.fields).toEqual(fields())
    } finally {
      if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage
    }
  })
})

describe('clear on save / discard, newer-draft protection', () => {
  it('a confirmed save clears the draft (clearIfRevision)', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    const revision = store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    store.clearIfRevision(revision)
    expect(store.load(NEW)).toBeNull()
    expect(storage.raw()).toBeNull()
  })

  it('a failed save keeps the draft: nothing is cleared unless asked', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    // 401 / 409 / network / server failure: the form only reports false.
    expect(store.load(NEW)).not.toBeNull()
  })

  it('an earlier submitted revision NEVER clears a newer draft', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    const submitted = store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    // The owner keeps typing while the request is in flight.
    const newer = store.save({ ...NEW, baseUpdatedAt: null, fields: { ...fields(), notes: 'typed during save' } })
    expect(newer).toBeGreaterThan(submitted)

    // ...and the earlier revision is the one that succeeds.
    store.clearIfRevision(submitted)
    expect(store.load(NEW)?.fields.notes).toBe('typed during save')
  })

  it('explicit discard clears it for the form it belongs to, not for another', () => {
    const storage = fakeStorage()
    const store = createClaimDraftStore(storage.store, at(T0).now)
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })

    store.clearForTarget({ ...EDIT, ownerId: OTHER })
    expect(store.load(EDIT)).not.toBeNull()

    store.clearForTarget(EDIT)
    expect(store.load(EDIT)).toBeNull()
    expect(storage.raw()).toBeNull()
  })

  it('revisions are monotonic and survive a reload of the page', () => {
    const storage = fakeStorage()
    const first = createClaimDraftStore(storage.store, at(T0).now)
    const a = first.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    const b = first.save({ ...NEW, baseUpdatedAt: null, fields: fields() })

    const second = createClaimDraftStore(storage.store, at(T0 + 5).now) // after reload
    const c = second.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    expect(b).toBeGreaterThan(a)
    expect(c).toBeGreaterThan(b)
    // An old in-flight clear from before the reload cannot remove it either.
    second.clearIfRevision(a)
    expect(second.load(NEW)).not.toBeNull()
  })

  it('the in-memory fallback also protects a newer draft', () => {
    const store = createClaimDraftStore(null, at(T0).now)
    const submitted = store.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    store.save({ ...NEW, baseUpdatedAt: null, fields: { ...fields(), notes: 'newer' } })
    store.clearIfRevision(submitted)
    expect(store.load(NEW)?.fields.notes).toBe('newer')
  })
})
