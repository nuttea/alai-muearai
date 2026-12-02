/**
 * Account page — profile summary plus guest recovery-key management.
 *
 * Google users manage sign-in security through Google itself, so this page
 * only shows their identity (the two identity kinds are NEVER linked).
 * Guest accounts (no password, no email) get the recovery-key section:
 * rotating requires the CURRENT key in the request body (proof of
 * possession), invalidates it immediately, and returns a new key shown
 * exactly once — the warning copy here and in RecoveryKeyPanel carries
 * that cost explicitly.
 *
 * Every string on this page follows the UI language; the copy lives in
 * accountCopy.ts as { th, en } pairs (issue #19).
 *
 * ERASURE: the signed-in owner can delete the account together with every
 * claim it owns (DELETE /api/auth/account). Two-step confirmation; it cannot
 * be undone. A signed-out visitor sees the sign-in gate instead of this page.
 *
 * Account erasure also discards the owner's per-tab claim draft (#14).
 *
 * EXPECTED OWNER (the two-tabs guard): both mutations here run through
 * useReauth, which names the account the page shows in X-Account-Id. When the
 * signed-in account changed in another tab the worker answers
 * 409 account_mismatch and writes NOTHING: the hook shows the in-place
 * account-changed panel (bilingual, says the page must be reloaded) and the
 * action's onDone never runs — so a deletion confirmed on one account's
 * screen can never erase another account, and the page is not left for.
 *
 * Tags: page, auth, guest, recovery-key, rotation, account-deletion, i18n, claim-draft, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts (rotateRecoveryKey), src/client/types.ts (isGuestUser),
 *          src/client/pages/accountCopy.ts,
 *          src/client/claimDraft.ts (discardClaimDrafts on erasure),
 *          src/client/components/RecoveryKeyPanel.tsx, src/client/components/ConfirmButton.tsx,
 *          src/client/useReauth.ts (account-changed panel),
 *          src/worker/auth/expectedOwner.ts (409 account_mismatch)
 */

import { useState } from 'react'
import { api } from '../api'
import { ConfirmButton } from '../components/ConfirmButton'
import { ErrorBanner } from '../components/ErrorBanner'
import { RecoveryKeyPanel, type KeyReason } from '../components/RecoveryKeyPanel'
import { SessionGate } from '../components/SessionGate'
import { useApp } from '../context'
import { ReauthPanel } from '../components/ReauthPanel'
import { useReauth } from '../useReauth'
import { discardClaimDrafts } from '../claimDraft'
import { isGuestUser } from '../types'
import { accountCopy } from './accountCopy'

export function AccountPage() {
  const { session, sessionLoading, setSession, lang, meta } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const pick = (pair: { th: string; en: string }) => (lang === 'th' ? pair.th : pair.en)
  const [freshKey, setFreshKey] = useState<{ key: string; reason: KeyReason } | null>(null)
  const [currentKey, setCurrentKey] = useState('')
  const [rotating, setRotating] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<unknown>(null)
  // In-place re-authentication for the two mutations on this page (#15).
  // Declared before EVERY early return: hooks keep their order.
  const reauth = useReauth()

  if (sessionLoading) {
    return (
      <div className="empty">
        <span className="muted" lang={lang}>{pick(accountCopy.loading)}</span>
      </div>
    )
  }

  if (!session) return <SessionGate />

  const guest = isGuestUser(session)
  const displayName = session.name
    ?? (guest ? pick(accountCopy.guestName) : session.email)
    ?? session.id
  const initial = displayName.trim().charAt(0).toUpperCase() || '?'

  const rotate = () => {
    const key = currentKey.trim()
    if (key === '') {
      setError(new Error(pick(accountCopy.currentKeyMissing)))
      return
    }
    setRotating(true)
    setError(null)
    // Destructive (#15): if the sign-in ran out, the panel asks for a sign-in
    // in place and then for a fresh confirmation — never a silent rotation.
    void reauth
      .run(
        {
          kind: 'rotate-key',
          ownerId: session.id,
          payload: key,
          request: (current) => api.rotateRecoveryKey(current),
          onDone: (result) => {
            setSession(result.user)
            setCurrentKey('')
            setFreshKey({ key: result.recoveryKey, reason: 'rotated' })
          },
        },
        // Errors never echo the (new) key — surface the neutral banner only.
        (err) => setError(err),
      )
      .finally(() => setRotating(false))
  }

  /** Erase the account and every claim it owns. Cannot be undone. */
  const eraseAccount = async () => {
    setDeleting(true)
    setDeleteError(null)
    // Destructive (#15): a sign-in that ran out is renewed in place, then the
    // deletion is confirmed again — never replayed on a mere sign-in.
    // Expected owner: on 409 account_mismatch (the account changed in another
    // tab) the hook shows its panel and onDone below is NOT called — the
    // deletion never falls through to another account.
    await reauth.run(
      {
        kind: 'delete-account',
        ownerId: session.id,
        payload: null,
        request: () => api.deleteAccount(),
        onDone: () => {
          // The account is gone: its per-tab claim draft must not outlive it (#14).
          discardClaimDrafts(session.id)
          setSession(null)
          window.location.hash = '#/'
        },
      },
      (err) => setDeleteError(err),
    )
    setDeleting(false)
  }

  // Rotation succeeded: the new key takes over the page until acknowledged.
  if (freshKey) {
    return (
      <RecoveryKeyPanel
        recoveryKey={freshKey.key}
        reason={freshKey.reason}
        onDone={() => setFreshKey(null)}
        doneLabel={pick(accountCopy.backToAccount)}
      />
    )
  }

  return (
    <div className="account-page">
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{pick(accountCopy.kicker)}</span>
          <h1 className="section-title" lang={lang}>{pick(accountCopy.heading)}</h1>
        </div>
      </div>

      <div className="card card-pad account-card">
        <span className="avatar avatar-fallback" aria-hidden="true">{initial}</span>
        <div className="account-id">
          <span className="account-name">{displayName}</span>
          {session.email ? (
            <span className="account-email faint mono" lang="en">{session.email}</span>
          ) : null}
          <span className="account-kind faint" lang={lang}>
            {pick(guest ? accountCopy.kindGuest : accountCopy.kindGoogle)}
          </span>
        </div>
        {session.isAdmin ? <span className="pill pill-admin">Admin</span> : null}
      </div>

      {guest ? (
        <div className="card card-pad key-manage-card">
          <span className="kicker" lang={lang}>{pick(accountCopy.kickerKey)}</span>
          <h2 className="key-manage-title" lang={lang}>{pick(accountCopy.keyTitle)}</h2>
          <p className="key-manage-lede" lang={lang}>
            {pick(accountCopy.keyLede(meta?.sessionTtlDays ?? 30))}
          </p>

          {error ? <ErrorBanner error={error} /> : null}

          <div className="rotate-form">
            <label className="field">
              <span className="field-label">
                <span lang={lang}>{pick(accountCopy.currentKey)}</span>
              </span>
              <textarea
                className="recover-input mono"
                rows={2}
                value={currentKey}
                onChange={(event) => setCurrentKey(event.target.value)}
                placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                disabled={rotating}
              />
            </label>

            <div className="rotate-row">
              <ConfirmButton
                label={pick(accountCopy.rotate)}
                confirmLabel={pick(accountCopy.confirmRotate)}
                className="btn btn-danger"
                busy={rotating}
                onConfirm={rotate}
              />
              <span className="rotate-warn" lang={lang} role="note">
                {pick(accountCopy.rotateWarn)}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="card card-pad key-manage-card">
          <span className="kicker" lang={lang}>{pick(accountCopy.kickerSecurity)}</span>
          <h2 className="key-manage-title" lang={lang}>{pick(accountCopy.securityTitle)}</h2>
          <p className="key-manage-lede" lang={lang}>{pick(accountCopy.securityLede)}</p>
        </div>
      )}

      <div className="card card-pad key-manage-card danger-zone">
                  <span className="kicker" lang={lang}>{pick(accountCopy.kickerDelete)}</span>
        <h2 className="key-manage-title" lang={lang}>
          {t('ลบบัญชีและเคลมทั้งหมด', 'Delete the account and every claim')}
        </h2>
        <p className="key-manage-lede" lang={lang}>
          {t(
            'ลบแล้วหายถาวรและกู้คืนไม่ได้ — ทุกเคลม รหัสกู้คืน และการเข้าสู่ระบบบนทุกเครื่องจะถูกลบในครั้งเดียว ถ้าต้องการลบเพียงบางเคลม ให้ลบจากหน้าเคลมนั้นแทน สถิติสาธารณะเป็นตัวเลขรวม จึงไม่มีทางถอดเคลมที่ลบไปแล้วออกจากค่ามัธยฐานที่เผยแพร่ไปแล้ว',
            'Permanent and irreversible — every claim, the recovery key and your sign-in on every device are removed at once. To remove only some claims, delete them from their own pages instead. Public statistics are aggregates, so a deleted claim cannot be subtracted from a median that was already published.',
          )}
        </p>
        {deleteError ? <ErrorBanner error={deleteError} /> : null}
        <ConfirmButton
          label={t('ลบบัญชีของฉัน', 'Delete my account')}
          confirmLabel={t('ใช่ ลบทุกอย่างถาวร', 'Yes, delete everything permanently')}
          cancelLabel={t('ยกเลิก', 'Cancel')}
          className="btn btn-danger"
          busy={deleting}
          onConfirm={() => void eraseAccount()}
        />
        <a className="auth-privacy-link" href="#/privacy" lang={lang}>
          {t('สิ่งที่เราเก็บ และไม่เก็บ', 'What we store — and do not store')}
        </a>
      </div>

      {/* Asks for a sign-in in place when a mutation was refused because the
          sign-in ran out (#15). */}
      <ReauthPanel controller={reauth} />
    </div>
  )
}
