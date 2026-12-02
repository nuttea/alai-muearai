/**
 * Owner-scoped claim drafts — a bounded, versioned snapshot of the editable
 * claim form, kept OUTSIDE the routed form component in per-tab storage
 * (sessionStorage), so an accidental reload or a lost route race never costs
 * what the owner typed (#14).
 *
 * WHAT IT IS
 * - One draft per tab (a single bounded slot, not one key per claim).
 * - Scoped to the signed-in owner's INTERNAL user id plus the target
 *   (new vs edit, and the claim id for an edit). It is restored only when the
 *   current signed-in owner and the target both match, so a cookie that
 *   changed in another tab can never hand one person's entries to another.
 * - Versioned (`v`) and expiring: CLAIM_DRAFT_TTL_MS, stated below.
 * - An ALLOWLIST of editable fields, including unfinished part rows, their
 *   stable part ids and the arrived toggle. Everything else is dropped on
 *   save and unknown properties are never trusted on load.
 * - For edits it carries the ORIGINAL server `updatedAt` the edit began
 *   against (`baseUpdatedAt`), so a restored edit still submits with its
 *   original version precondition and cannot bypass the stale-edit (409)
 *   protection.
 *
 * WHAT IT NEVER CONTAINS: recovery keys, Google credentials, cookies, CSRF or
 * Turnstile tokens, screenshot bytes, raw recognised (OCR) text. Only the
 * field values the owner sees in the form are serialised — OCR contributes
 * solely through values the owner explicitly imported into those fields.
 *
 * WHEN IT IS WRITTEN / CLEARED
 * - Written on every change of a dirty form (never only on unmount).
 * - Kept on 401, 409, network and server failures, on refresh and on an
 *   incidental unmount.
 * - Cleared on a confirmed successful save (guarded by a revision counter so
 *   an earlier save cannot clear a newer draft), on explicit discard, on a
 *   confirmed "leave without saving", on deliberate sign-out and on account
 *   deletion; and discarded once expired.
 *
 * STORAGE IS A SAFETY NET, NOT A DEPENDENCY
 * Corrupt JSON, an unknown version, a wrong shape and expired snapshots are
 * discarded, never trusted. When storage is unavailable (private mode, quota,
 * access denied) or a write fails, the draft degrades to an in-memory copy
 * held outside the form for the life of the page — editing never breaks.
 *
 * Tags: claims, draft, sessionStorage, owner-scoped, concurrency, hash-router
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ClaimForm.tsx (the only writer/reader),
 *          src/client/useUnsavedChangesGuard.ts, src/client/navigationGuard.ts,
 *          src/client/useHashRoute.ts, src/client/context.tsx (sign-out),
 *          src/client/pages/AccountPage.tsx (account erasure),
 *          src/client/recoveryKeyStore.ts (the never-persist rule it respects),
 *          tests/client/claimDraft.test.ts
 */

/** Subset of the Storage interface the draft needs (tests pass a fake). */
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** Format version of the snapshot. A snapshot with any other `v` is discarded. */
export const CLAIM_DRAFT_VERSION = 1

/** sessionStorage key: one draft slot per tab. */
export const CLAIM_DRAFT_KEY = 'alai.claim-draft.v1'

/**
 * Draft lifetime: 7 days. sessionStorage normally dies with the tab, but a
 * browser that restores a session ("continue where you left off") can bring
 * it back much later, so the snapshot carries its own expiry as well.
 */
export const CLAIM_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** A snapshot "saved" more than this far in the future is a clock artefact. */
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000

/** Bounds: a snapshot is never larger than the form could legitimately produce. */
export const DRAFT_MAX_PARTS = 20
const DRAFT_TEXT_MAX = 2000
const DRAFT_PART_TEXT_MAX = 200
const CAR_USABLE_VALUES: ReadonlySet<string> = new Set(['drivable', 'not_drivable', 'parked_at_service'])

/** One editable part row, exactly as the form holds it (allowlisted fields). */
export interface ClaimDraftPart {
  /** Stable part id once the worker has assigned one; '' for an unsaved part. */
  id: string
  partId: string
  partOther: string
  partSku: string
  partDescription: string
  orderedDate: string
  arrivedDate: string
  expectedArrivalDate: string
  /** UI-only: the row shows the actual-arrival date line. */
  arrived: boolean
}

/** The allowlist of editable form fields — nothing else is serialised. */
export interface ClaimDraftFields {
  model: string
  provinceId: string
  reasonId: string
  reasonOther: string
  shopId: string
  shopOther: string
  incidentDate: string
  submittedDate: string
  loanerCar: boolean | null
  carUsable: string | null
  notes: string
  parts: ClaimDraftPart[]
}

/** Who the draft belongs to and which form it was written in. */
export interface ClaimDraftTarget {
  /** The signed-in owner's internal user id (session.id). */
  ownerId: string
  mode: 'new' | 'edit'
  /** The claim id for an edit; null for a new claim. */
  claimId: string | null
}

/** The stored snapshot: target + original version + the allowlisted fields. */
export interface ClaimDraft extends ClaimDraftTarget {
  v: typeof CLAIM_DRAFT_VERSION
  /**
   * The server `updatedAt` the edit began against. A restored edit submits
   * with THIS value, so it cannot overwrite a change made elsewhere since.
   * null for a new claim.
   */
  baseUpdatedAt: string | null
  /** Epoch ms the snapshot was written. */
  savedAt: number
  /** Epoch ms after which the snapshot is discarded (savedAt + TTL). */
  expiresAt: number
  /** Monotonic per store; guards "clear on save" against a newer draft. */
  revision: number
  fields: ClaimDraftFields
}

/** What the form hands over to be saved (timestamps are the store's job). */
export type ClaimDraftInput = ClaimDraftTarget & {
  baseUpdatedAt: string | null
  fields: ClaimDraftFields
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** Every string field the form owns; null when one of them is not a string. */
const FIELD_STRINGS = [
  'model',
  'provinceId',
  'reasonId',
  'reasonOther',
  'shopId',
  'shopOther',
  'incidentDate',
  'submittedDate',
  'notes',
] as const
const PART_STRINGS = [
  'id',
  'partId',
  'partOther',
  'partSku',
  'partDescription',
  'orderedDate',
  'arrivedDate',
  'expectedArrivalDate',
] as const

/**
 * True when `value` is exactly a form field set: every allowlisted string is
 * a string, the tri-state answers have their allowed types, and there are at
 * most DRAFT_MAX_PARTS rows each shaped like a part row. Anything else is a
 * corrupt or foreign snapshot and is never trusted. Extra properties do not
 * count against it — they are simply never read.
 */
function isFieldSet(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const raw = value as Record<string, unknown>
  for (const key of FIELD_STRINGS) {
    if (typeof raw[key] !== 'string') return false
  }
  if (raw.loanerCar !== null && typeof raw.loanerCar !== 'boolean') return false
  if (raw.carUsable !== null && !(typeof raw.carUsable === 'string' && CAR_USABLE_VALUES.has(raw.carUsable))) {
    return false
  }
  if (!Array.isArray(raw.parts) || raw.parts.length > DRAFT_MAX_PARTS) return false
  return raw.parts.every((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const p = item as Record<string, unknown>
    if (typeof p.arrived !== 'boolean') return false
    return PART_STRINGS.every((key) => typeof p[key] === 'string')
  })
}

/**
 * Rebuild the fields purely from the allowlist, dropping every other
 * property. Returns null when a value cannot be a form field set at all
 * (corrupt or wrong shape) — such a snapshot is never trusted.
 */
export function sanitiseDraftFields(value: unknown): ClaimDraftFields | null {
  if (!isFieldSet(value)) return null
  const raw = value as Record<string, unknown>
  const parts = (raw.parts as Array<Record<string, unknown>>).map(
    (p): ClaimDraftPart => ({
      id: text(p.id, DRAFT_PART_TEXT_MAX),
      partId: text(p.partId, DRAFT_PART_TEXT_MAX),
      partOther: text(p.partOther, DRAFT_PART_TEXT_MAX),
      partSku: text(p.partSku, DRAFT_PART_TEXT_MAX),
      partDescription: text(p.partDescription, DRAFT_PART_TEXT_MAX),
      orderedDate: text(p.orderedDate, DRAFT_PART_TEXT_MAX),
      arrivedDate: text(p.arrivedDate, DRAFT_PART_TEXT_MAX),
      expectedArrivalDate: text(p.expectedArrivalDate, DRAFT_PART_TEXT_MAX),
      arrived: p.arrived as boolean,
    }),
  )
  return {
    model: text(raw.model, DRAFT_PART_TEXT_MAX),
    provinceId: text(raw.provinceId, DRAFT_PART_TEXT_MAX),
    reasonId: text(raw.reasonId, DRAFT_PART_TEXT_MAX),
    reasonOther: text(raw.reasonOther, DRAFT_TEXT_MAX),
    shopId: text(raw.shopId, DRAFT_PART_TEXT_MAX),
    shopOther: text(raw.shopOther, DRAFT_TEXT_MAX),
    incidentDate: text(raw.incidentDate, DRAFT_PART_TEXT_MAX),
    submittedDate: text(raw.submittedDate, DRAFT_PART_TEXT_MAX),
    loanerCar: raw.loanerCar as boolean | null,
    carUsable: (raw.carUsable as string | null) ?? null,
    notes: text(raw.notes, DRAFT_TEXT_MAX),
    parts,
  }
}

function sameTarget(a: ClaimDraftTarget | null, b: ClaimDraftTarget | null): boolean {
  if (a === null || b === null) return false
  return a.ownerId === b.ownerId && a.mode === b.mode && a.claimId === b.claimId
}

export interface ClaimDraftStore {
  /** The live revision counter (0 = no draft). */
  revision(): number
  /** Snapshot the fields; the owner must be known. Returns the new revision. */
  save(input: ClaimDraftInput): number
  /** Remove this slot (all owners) — sign-out with an unknown owner. */
  clear(): void
  /** Remove the draft only when it belongs to this owner (deliberate sign-out, deletion). */
  clearForOwner(ownerId: string): void
  /** Remove the draft only when it is this target's (discard, back to clean). */
  clearForTarget(target: ClaimDraftTarget): void
  /** Remove the draft only if nothing newer was written since `sinceRevision`. */
  clearIfRevision(sinceRevision: number): void
  /**
   * The owner's intact, unexpired draft for exactly this target, or null.
   * An expired / corrupt / unknown-version snapshot is discarded, not returned.
   * Another owner's draft is left untouched and simply not returned.
   */
  load(target: ClaimDraftTarget): ClaimDraft | null
  /** Whether the persisted copy is usable (false = in-memory fallback only). */
  isPersistent(): boolean
}

/**
 * Parse and validate one stored snapshot. Returns null (and says whether to
 * purge the slot) for anything that must not be trusted.
 */
export function parseClaimDraft(raw: string | null, now: number): { draft: ClaimDraft | null; purge: boolean } {
  if (raw === null || raw === '') return { draft: null, purge: false }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { draft: null, purge: true }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { draft: null, purge: true }
  const snap = value as Record<string, unknown>
  // Unknown format version: never interpreted, only discarded.
  if (snap.v !== CLAIM_DRAFT_VERSION) return { draft: null, purge: true }
  const ownerId = text(snap.ownerId, DRAFT_PART_TEXT_MAX)
  const claimId = typeof snap.claimId === 'string' ? snap.claimId : null
  const mode = snap.mode === 'edit' || snap.mode === 'new' ? snap.mode : null
  if (ownerId === '' || mode === null) return { draft: null, purge: true }
  if (mode === 'edit' && claimId === null) return { draft: null, purge: true }
  if (typeof snap.savedAt !== 'number' || !Number.isFinite(snap.savedAt)) return { draft: null, purge: true }
  const baseUpdatedAt =
    mode === 'edit' && typeof snap.baseUpdatedAt === 'string' ? snap.baseUpdatedAt : null
  if (mode === 'edit' && baseUpdatedAt === null) return { draft: null, purge: true }
  const fields = sanitiseDraftFields(snap.fields)
  if (fields === null) return { draft: null, purge: true }
  // Expiry is derived from savedAt + TTL, never from a stored value alone.
  const expiresAt = snap.savedAt + CLAIM_DRAFT_TTL_MS
  if (now >= expiresAt || snap.savedAt > now + MAX_CLOCK_SKEW_MS) return { draft: null, purge: true }
  const revision = typeof snap.revision === 'number' && Number.isFinite(snap.revision) && snap.revision > 0
    ? Math.floor(snap.revision)
    : 1
  return {
    draft: { v: CLAIM_DRAFT_VERSION, ownerId, mode, claimId: mode === 'edit' ? claimId : null, baseUpdatedAt, savedAt: snap.savedAt, expiresAt, revision, fields },
    purge: false,
  }
}

function serialise(draft: ClaimDraft): string {
  return JSON.stringify(draft)
}

/**
 * Probe a Storage-like object once. Returns null when there is none or when
 * it cannot be written to (private mode, access denied, disabled).
 */
function usableStorage(storage: KeyValueStore | null | undefined): KeyValueStore | null {
  if (storage === null || storage === undefined) return null
  try {
    const probe = `${CLAIM_DRAFT_KEY}.probe`
    storage.setItem(probe, '1')
    storage.removeItem(probe)
    return storage
  } catch {
    return null
  }
}

/**
 * A draft store over one per-tab storage. `storage` may be null (none) or
 * may throw on access; either way the store keeps working, in memory only,
 * and keeps offering the storage on every save so nothing is ever thrown to
 * the form. `now` is injectable for the expiry tests.
 */
export function createClaimDraftStore(
  storage?: KeyValueStore | null,
  now: () => number = () => Date.now(),
): ClaimDraftStore {
  const candidate = usableStorage(storage)
  /**
   * The in-memory copy, kept in the SAME serialised form as the stored one
   * so it goes through the identical validation and expiry check. It is
   * always written: it is what a failed write falls back on and what an
   * incidental unmount/remount in the same page reads back.
   */
  let memoryRaw: string | null = null
  let counter = 0

  function readStored(): string | null {
    if (candidate === null) return null
    try {
      return candidate.getItem(CLAIM_DRAFT_KEY)
    } catch {
      return null
    }
  }

  function erase(): void {
    memoryRaw = null
    removeStored()
  }

  function write(draft: ClaimDraft): void {
    memoryRaw = serialise(draft)
    counter = Math.max(counter, draft.revision)
    if (candidate === null) return
    try {
      candidate.setItem(CLAIM_DRAFT_KEY, memoryRaw)
    } catch {
      // Quota or private mode: the in-memory copy already holds the draft.
    }
  }

  function removeStored(): void {
    if (candidate === null) return
    try {
      candidate.removeItem(CLAIM_DRAFT_KEY)
    } catch {
      // A slot that cannot be cleared is overwritten on the next save.
    }
  }

  /**
   * The live draft, wherever it is. Both copies are parsed on every read —
   * so expiry, corruption and an unknown version apply to the in-memory
   * copy exactly as to the stored one — and the higher revision wins.
   */
  function current(): ClaimDraft | null {
    const stored = parseClaimDraft(readStored(), now())
    if (stored.purge) removeStored() // corrupt / expired: discarded, never trusted
    const memory = parseClaimDraft(memoryRaw, now())
    if (memory.purge) memoryRaw = null
    const live = memory.draft !== null && (stored.draft === null || memory.draft.revision >= stored.draft.revision)
      ? memory.draft
      : stored.draft
    if (live !== null) counter = Math.max(counter, live.revision)
    return live
  }

  return {
    revision() {
      return counter
    },
    save(input) {
      // One more than anything ever seen, so a revision is never reused.
      const seen = current()
      if (seen !== null) counter = Math.max(counter, seen.revision)
      counter += 1
      const savedAt = now()
      const fields = sanitiseDraftFields(input.fields)
      // The form only hands over well-formed fields; anything else is a bug
      // that must still not break editing — nothing is saved, nothing thrown.
      if (fields === null) return counter
      write({
        // Built field by field from the allowlist: an extra property that
        // somehow rides along in `input` is never written.
        ownerId: typeof input.ownerId === 'string' ? input.ownerId.slice(0, DRAFT_PART_TEXT_MAX) : '',
        mode: input.mode,
        claimId: input.mode === 'edit' ? (input.claimId ?? null) : null,
        baseUpdatedAt: input.mode === 'edit' && typeof input.baseUpdatedAt === 'string' ? input.baseUpdatedAt : null,
        v: CLAIM_DRAFT_VERSION,
        savedAt,
        expiresAt: savedAt + CLAIM_DRAFT_TTL_MS,
        revision: counter,
        fields,
      })
      return counter
    },
    clear() {
      erase()
    },
    clearForOwner(ownerId) {
      const live = current()
      // Another owner's draft is not ours to remove (a cookie that changed
      // in another tab does not make this person the draft's owner).
      if (live !== null && live.ownerId === ownerId) erase()
    },
    clearForTarget(target) {
      if (sameTarget(current(), target)) erase()
    },
    clearIfRevision(sinceRevision) {
      // A newer draft was written after this save began: keep it.
      if (counter !== sinceRevision) return
      erase()
    },
    load(target) {
      const live = current()
      if (live === null || !sameTarget(live, target)) return null
      return live
    },
    isPersistent() {
      return candidate !== null
    },
  }
}

let defaultStore: ClaimDraftStore | null = null

/**
 * The page's draft store: per-tab sessionStorage behind the default store.
 * Accessing sessionStorage can itself throw (some private modes), so the
 * lookup is guarded and simply yields an in-memory store in that case.
 */
export function getDefaultClaimDraftStore(): ClaimDraftStore {
  if (defaultStore === null) {
    let storage: KeyValueStore | null = null
    try {
      storage = typeof sessionStorage === 'undefined' ? null : sessionStorage
    } catch {
      storage = null
    }
    defaultStore = createClaimDraftStore(storage)
  }
  return defaultStore
}

/** For tests only: forget the page store so the next call builds a fresh one. */
export function resetDefaultClaimDraftStoreForTests(): void {
  defaultStore = null
}

/**
 * The signed-in owner's intact, unexpired EDIT draft for exactly THIS claim,
 * or null. The claim page shows a "resume" notice for it while it is in read
 * mode: after a reload the page opens read-only, so the restored-draft banner
 * inside the form would otherwise stay hidden until the owner pressed Edit.
 *
 * Strict about ownership and target, by construction of the lookup: another
 * owner's draft, a draft for another claim, a new-claim draft, an expired or
 * corrupt snapshot, or no session (empty owner id) all yield null — nothing
 * is ever removed or written here.
 */
export function resumableEditDraft(
  store: ClaimDraftStore,
  ownerId: string | null | undefined,
  claimId: string,
): ClaimDraft | null {
  if (!ownerId || !claimId) return null
  return store.load({ ownerId, mode: 'edit', claimId })
}

/**
 * Deliberate sign-out and account deletion (the two paths that end an
 * owner's session on purpose). With an owner id only THAT owner's draft is
 * removed; a different owner's draft in the same tab is not ours to touch.
 * Without one (owner unknown) the tab's slot is cleared entirely.
 */
export function discardClaimDrafts(ownerId?: string | null): void {
  const store = getDefaultClaimDraftStore()
  if (ownerId) store.clearForOwner(ownerId)
  else store.clear()
}
