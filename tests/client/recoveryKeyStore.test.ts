/**
 * Pending recovery-key store tests: the hold that keeps a show-once key
 * alive across route changes until acknowledgment. Registration is
 * idempotent (StrictMode/takeover remounts), clearing happens exactly once
 * from the Done flow, and notifications drive App's takeover rendering.
 *
 * Tags: tests, recovery-key, security, store
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/recoveryKeyStore.ts,
 *          src/client/components/RecoveryKeyPanel.tsx, src/client/App.tsx
 */

import { describe, expect, it, vi } from "vitest";
import {
  clearPendingRecoveryKey,
  getPendingRecoveryKey,
  registerPendingRecoveryKey,
  subscribePendingRecoveryKey,
} from "../../src/client/recoveryKeyStore";

function listenerSpy() {
  const calls = vi.fn();
  const unsubscribe = subscribePendingRecoveryKey(calls);
  return { calls, unsubscribe };
}

describe("pending recovery key store", () => {
  it("holds a key and notifies subscribers on registration", () => {
    const { calls, unsubscribe } = listenerSpy();

    registerPendingRecoveryKey({ key: "KEY-1", reason: "created" });

    expect(getPendingRecoveryKey()).toEqual({ key: "KEY-1", reason: "created" });
    expect(calls).toHaveBeenCalledTimes(1);
    unsubscribe();
    clearPendingRecoveryKey();
  });

  it("does not re-notify for an identical registration (remount idempotency)", () => {
    registerPendingRecoveryKey({ key: "KEY-2", reason: "rotated" });
    const { calls, unsubscribe } = listenerSpy();

    registerPendingRecoveryKey({ key: "KEY-2", reason: "rotated" });

    expect(calls).not.toHaveBeenCalled();
    expect(getPendingRecoveryKey()).toEqual({ key: "KEY-2", reason: "rotated" });
    unsubscribe();
    clearPendingRecoveryKey();
  });

  it("re-registers when the key or reason differs", () => {
    registerPendingRecoveryKey({ key: "KEY-3", reason: "created" });
    const { calls, unsubscribe } = listenerSpy();

    registerPendingRecoveryKey({ key: "KEY-4", reason: "rotated" });

    expect(calls).toHaveBeenCalledTimes(1);
    expect(getPendingRecoveryKey()).toEqual({ key: "KEY-4", reason: "rotated" });
    unsubscribe();
    clearPendingRecoveryKey();
  });

  it("clears the hold exactly once and survives redundant clears", () => {
    registerPendingRecoveryKey({ key: "KEY-5", reason: "created" });
    const { calls, unsubscribe } = listenerSpy();

    clearPendingRecoveryKey();
    clearPendingRecoveryKey();

    expect(getPendingRecoveryKey()).toBeNull();
    expect(calls).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("stops notifying after unsubscribe", () => {
    const { calls, unsubscribe } = listenerSpy();
    unsubscribe();

    registerPendingRecoveryKey({ key: "KEY-6", reason: "created" });

    expect(calls).not.toHaveBeenCalled();
    clearPendingRecoveryKey();
  });
});
