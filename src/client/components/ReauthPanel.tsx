/**
 * In-place re-authentication panel (#15): shown BY THE PAGE, above the form
 * or the action it interrupted, while everything the owner typed stays
 * mounted behind it.
 *
 * What it does, phase by phase (state and policy live in useReauth):
 *  - binding  — the session binding is being refreshed (a line, no inputs);
 *  - ready    — recovery-key sign-in (GuestRecoverForm with its OWN widget,
 *               action 'recover', reset after every attempt) and the lazy
 *               Google section with its separate-account warning;
 *  - wrong-owner — a different account signed in: an explanation, nothing else;
 *  - account-changed — the signed-in account changed in ANOTHER tab and the
 *               worker refused the action (409 account_mismatch): a bilingual
 *               explanation, nothing sent, nobody signed out, no inputs;
 *  - confirm  — a destructive action waits to be confirmed again;
 *  - working  — the one replay is in flight.
 *
 * The panel takes focus when it is ready, so a keyboard or screen-reader
 * user is told what happened without hunting for it.
 *
 * Privacy: the recovery key is typed into GuestRecoverForm and goes only in
 * its request body. Nothing about the flow is stored, logged or placed in a
 * URL.
 *
 * Tags: component, auth, session, reauth, turnstile, google, i18n, accessibility
 * Model: glm-5.4 (ZCode)
 * Related: src/client/useReauth.ts, src/client/reauth.ts, src/client/components/reauthCopy.ts,
 *          src/client/components/GuestRecoverForm.tsx, src/client/components/GoogleSignInSection.tsx,
 *          src/client/components/ErrorBanner.tsx
 */

import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { useApp } from '../context'
import type { ReauthController } from '../useReauth'
import { ErrorBanner } from './ErrorBanner'
import { GoogleSignInSection } from './GoogleSignInSection'
import { GuestRecoverForm } from './GuestRecoverForm'
import { REAUTH_ACTION, reauthCopy } from './reauthCopy'

export function ReauthPanel({ controller }: { controller: ReauthController }) {
  const { lang } = useApp()
  const pick = (pair: { th: string; en: string }) => (lang === 'th' ? pair.th : pair.en)
  const { view, recovered, decline, confirmDestructive } = controller
  const hostRef = useRef<HTMLDivElement>(null)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [googleError, setGoogleError] = useState<string | null>(null)

  const phase = view?.phase ?? null
  const ready = phase === 'ready'

  // Bring the panel to the person the moment it asks for something.
  useEffect(() => {
    if (!ready) return
    hostRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    hostRef.current?.focus({ preventScroll: true })
  }, [ready])

  if (view === null) return null
  const action = pick(REAUTH_ACTION[view.action.kind])

  const signInWithGoogle = async (credential: string) => {
    setGoogleBusy(true)
    setGoogleError(null)
    try {
      await recovered(await api.signInWithGoogle(credential))
    } catch (err) {
      setGoogleError(err instanceof Error ? err.message : pick(reauthCopy.googleFailed))
    } finally {
      setGoogleBusy(false)
    }
  }

  return (
    <div
      className="card card-pad reauth-panel"
      role="alert"
      aria-live="polite"
      tabIndex={-1}
      ref={hostRef}
      data-phase={view.phase}
    >
      <span className="kicker" lang={lang}>
        {view.phase === 'account-changed' ? pick(reauthCopy.accountChangedKicker) : (lang === 'th' ? 'เข้าสู่ระบบอีกครั้ง' : 'Sign in again')}
      </span>
      <h2 className="reauth-title" lang={lang}>
        {view.phase === 'account-changed' ? pick(reauthCopy.accountChangedTitle) : pick(reauthCopy.title)}
      </h2>

      {view.phase === 'binding' ? (
        <p className="muted" lang={lang}>{pick(reauthCopy.checking)}</p>
      ) : null}

      {/* Another tab changed the signed-in account; the worker refused the
          action (409 account_mismatch). Nothing was done and nobody is signed
          out: the page must be reloaded. */}
      {view.phase === 'account-changed' ? (
        <>
          <p className="reauth-lede" lang={lang}>
            {pick(reauthCopy.accountChanged).replace('{action}', action)}
          </p>
          <div className="recover-actions">
            <button className="btn btn-ghost" onClick={() => decline()} lang={lang}>
              {pick(reauthCopy.close)}
            </button>
          </div>
        </>
      ) : null}

      {(view.phase === 'ready' || view.phase === 'working') ? (
        <p className="reauth-lede" lang={lang}>{pick(reauthCopy.lede).replace('{action}', action)}</p>
      ) : null}

      {view.phase === 'ready' ? (
        <>
          <GuestRecoverForm manageSession={false} onRecovered={(user) => void recovered(user)} />
          <GoogleSignInSection
            onCredential={(credential) => void signInWithGoogle(credential)}
            onError={setGoogleError}
            disabled={googleBusy}
          />
          {googleError ? <ErrorBanner error={googleError} /> : null}
        </>
      ) : null}

      {view.phase === 'wrong-owner' ? (
        <>
          <p className="reauth-lede" lang={lang}>{pick(reauthCopy.wrongOwner)}</p>
          <div className="recover-actions">
            <button className="btn btn-primary" onClick={() => decline()} lang={lang}>
              {pick(reauthCopy.tryAnotherKey)}
            </button>
          </div>
        </>
      ) : null}

      {view.phase === 'confirm' ? (
        <>
          <p className="reauth-lede" lang={lang}>{pick(reauthCopy.confirm).replace('{action}', action)}</p>
          <div className="recover-actions">
            <button className="btn btn-danger" onClick={confirmDestructive} lang={lang}>
              {pick(reauthCopy.confirmButton)}
            </button>
            <button className="btn btn-ghost" onClick={decline} lang={lang}>
              {pick(reauthCopy.cancel)}
            </button>
          </div>
        </>
      ) : null}

      {view.phase === 'working' ? (
        <p className="muted" aria-busy="true" lang={lang}>{pick(reauthCopy.working)}</p>
      ) : null}

      {view.phase === 'ready' ? (
        <div className="recover-actions">
          <button className="btn btn-ghost btn-sm" onClick={decline} lang={lang}>
            {pick(reauthCopy.notNow)}
          </button>
        </div>
      ) : null}
    </div>
  )
}
