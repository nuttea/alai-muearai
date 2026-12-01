/**
 * The claim page's "resume unsaved edit" notice: after a reload the page
 * opens in read mode, so the restored-draft banner inside the form stayed
 * hidden until the owner pressed Edit. The notice is shown for exactly one
 * situation — the signed-in owner's own intact edit draft of THIS claim.
 *
 * The condition is tested against a seeded draft store (the real store, a
 * fake storage and a fixed clock — the same harness as claimDraft.test.ts);
 * the notice itself is rendered statically in both languages.
 *
 * Tags: tests, claim-draft, resume, ownership, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/claimDraft.ts (resumableEditDraft),
 *   src/client/pages/ClaimDetailPage.tsx (ResumeEditNotice),
 *   tests/client/claimDraft.test.ts
 */

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { createClaimDraftStore, resumableEditDraft } from '../../src/client/claimDraft'
import type { ClaimDraftFields, KeyValueStore } from '../../src/client/claimDraft'
import { ResumeEditNotice } from '../../src/client/pages/ClaimDetailPage'

const OWNER = 'user_owner_a'
const OTHER = 'user_owner_b'
const T0 = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const CLAIM = '0123456789abcdef01234567'
const EDIT = { ownerId: OWNER, mode: 'edit', claimId: CLAIM } as const
const NEW = { ownerId: OWNER, mode: 'new', claimId: null } as const
const THAI = /[\u0E00-\u0E7F]/

function fields(): ClaimDraftFields {
  return {
    model: 'model3',
    provinceId: 'bangkok',
    reasonId: 'other',
    reasonOther: 'backed into a pillar',
    shopId: '',
    shopOther: '',
    incidentDate: '',
    submittedDate: '2026-11-02',
    loanerCar: null,
    carUsable: null,
    notes: 'half-typed note',
    parts: [],
  }
}

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  const store: KeyValueStore = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
  return store
}

/** A draft store over a fake storage at a fixed time. */
function storeAt(time = T0) {
  return createClaimDraftStore(fakeStorage(), () => time)
}

describe('resume notice condition — only the owner\'s own edit draft of THIS claim', () => {
  it('is shown for the signed-in owner\'s intact edit draft of this claim', () => {
    const store = storeAt()
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    expect(resumableEditDraft(store, OWNER, CLAIM)).not.toBeNull()
    expect(resumableEditDraft(store, OWNER, CLAIM)?.fields.notes).toBe('half-typed note')
  })

  it('is never shown for another owner', () => {
    const store = storeAt()
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    expect(resumableEditDraft(store, OTHER, CLAIM)).toBeNull()
    // And nothing of the owner's was removed by the other account's look.
    expect(resumableEditDraft(store, OWNER, CLAIM)).not.toBeNull()
  })

  it('is never shown without a session, or without a claim id', () => {
    const store = storeAt()
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    expect(resumableEditDraft(store, null, CLAIM)).toBeNull()
    expect(resumableEditDraft(store, undefined, CLAIM)).toBeNull()
    expect(resumableEditDraft(store, '', CLAIM)).toBeNull()
    expect(resumableEditDraft(store, OWNER, '')).toBeNull()
  })

  it('is not shown for a draft of another claim, nor for a new-claim draft', () => {
    const store = storeAt()
    store.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    expect(resumableEditDraft(store, OWNER, 'ffffffffffffffffffffffff')).toBeNull()
    const fresh = storeAt()
    fresh.save({ ...NEW, baseUpdatedAt: null, fields: fields() })
    expect(resumableEditDraft(fresh, OWNER, CLAIM)).toBeNull()
  })

  it('is not shown when there is no draft', () => {
    expect(resumableEditDraft(storeAt(), OWNER, CLAIM)).toBeNull()
  })

  it('is not shown once the draft expired, nor after it was discarded', () => {
    const shared = fakeStorage()
    const writer = createClaimDraftStore(shared, () => T0)
    writer.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    // Same storage, a week later: the store discards the expired snapshot.
    const weekLater = createClaimDraftStore(shared, () => T0 + 7 * DAY)
    expect(resumableEditDraft(weekLater, OWNER, CLAIM)).toBeNull()

    const cleared = storeAt()
    cleared.save({ ...EDIT, baseUpdatedAt: 'v1', fields: fields() })
    cleared.clearForTarget(EDIT)
    expect(resumableEditDraft(cleared, OWNER, CLAIM)).toBeNull()
  })
})

describe('resume notice copy', () => {
  it('Thai mode: the notice and the "แก้ไขต่อจากร่าง" button', () => {
    const html = renderToStaticMarkup(<ResumeEditNotice lang="th" onResume={() => {}} />)
    expect(html).toContain('role="status"')
    expect(html).toContain('lang="th">')
    expect(html).toContain('แก้ไขต่อจากร่าง</button>')
    expect(html).not.toContain('Resume unsaved edit')
  })

  it('English mode: the notice and the "Resume unsaved edit" button, and no Thai', () => {
    const html = renderToStaticMarkup(<ResumeEditNotice lang="en" onResume={() => {}} />)
    expect(html).toContain('You have unsaved edits for this claim')
    expect(html).toContain('Resume unsaved edit</button>')
    expect(html).not.toMatch(THAI)
  })
})
