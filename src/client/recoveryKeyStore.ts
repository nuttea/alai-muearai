/**
 * In-memory hold for an unacknowledged show-once recovery key.
 *
 * Security contract: the key lives ONLY in this module-scoped variable —
 * never localStorage, sessionStorage, console, or any URL. The store exists
 * so the key survives an unmount that races navigation (e.g. the user
 * presses browser Back and the routed view swaps before the guard's revert
 * lands): App re-renders the RecoveryKeyPanel from this store regardless of
 * route until the user acknowledges saving (Done) or a page reload clears
 * memory. This is the last line of defense behind navigationGuard.ts.
 *
 * Tags: recovery-key, security, show-once, store, use-sync-external-store
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/components/RecoveryKeyPanel.tsx (registers/clears),
 *          src/client/navigationGuard.ts, src/client/App.tsx (takeover render)
 */

import { useSyncExternalStore } from 'react'

export type KeyReason = 'created' | 'rotated'

export interface PendingRecoveryKey {
  key: string
  reason: KeyReason
}

let pending: PendingRecoveryKey | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/**
 * Hold a freshly issued key for the takeover renderer. Idempotent: mounting
 * another RecoveryKeyPanel for the same key (StrictMode remounts, the
 * takeover instance itself) does not re-notify.
 */
export function registerPendingRecoveryKey(entry: PendingRecoveryKey): void {
  if (
    pending !== null &&
    pending.key === entry.key &&
    pending.reason === entry.reason
  ) {
    return
  }
  pending = entry
  emit()
}

/**
 * Release the key — called ONLY from the acknowledgment flow (the Done
 * button inside RecoveryKeyPanel). Anything else (route change, unmount)
 * must leave the store intact so the takeover keeps the key visible.
 */
export function clearPendingRecoveryKey(): void {
  if (pending === null) return
  pending = null
  emit()
}

export function getPendingRecoveryKey(): PendingRecoveryKey | null {
  return pending
}

export function subscribePendingRecoveryKey(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Reactive read for the App-level takeover renderer. */
export function usePendingRecoveryKey(): PendingRecoveryKey | null {
  return useSyncExternalStore(subscribePendingRecoveryKey, getPendingRecoveryKey)
}
