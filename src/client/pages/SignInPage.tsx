/**
 * Sign-in hub — ANONYMOUS FIRST.
 *
 * The default path is an account without identity: no email, no Google, no
 * password — one recovery key instead. Google is the OPTIONAL alternative and
 * its script is loaded only when the owner opens that section (a visitor who
 * never touches it is never reported to Google).
 *
 * Two modes on one card:
 *  - create  — "no email required": Turnstile (action 'create') →
 *              POST /api/auth/guest → the recovery key is shown exactly once
 *              (RecoveryKeyPanel takeover, never logged or placed in a URL).
 *  - recover — "sign in with your recovery key": the returning owner's path
 *              (GuestRecoverForm, Turnstile action 'recover').
 *
 * THE RETURN JOURNEY: arriving at #/signin/recover (the sign-in gate sends
 * signed-out owners there) opens straight onto the recovery form. After a
 * successful sign-in the visitor goes back to the route the gate remembered
 * (returnTo.ts). After CREATING an account a remembered route is never
 * honoured (a new account is empty, so the remembered claim cannot be
 * theirs): they go to the new-claim form when that is what they asked for
 * signed-out, else the claims list. Both decisions live in ONE resolver
 * (resolveDestination), shared with App's recovery-key takeover; this page
 * calls it for a new account only from the key panel's Done.
 *
 * Guest create AND recover are protected by Cloudflare Turnstile; the page
 * renders ONE widget at a time, bound to the action its endpoint requires.
 * When /api/meta has no turnstileSiteKey the guest paths are disabled with an
 * honest notice (the worker fails closed regardless).
 *
 * Tags: page, auth, anonymous, google-identity-services, guest, recovery-key, turnstile, return-journey, add-claim-intent
 * Model: glm-5.4 (ZCode)
 * Related: src/client/returnTo.ts, src/client/components/SessionGate.tsx,
 *          src/client/components/GoogleSignInSection.tsx (the optional Google section),
 *          src/client/components/GuestRecoverForm.tsx,
 *          src/client/components/TurnstileWidget.tsx,
 *          src/client/components/RecoveryKeyPanel.tsx, src/client/gsi.d.ts
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { ErrorBanner } from '../components/ErrorBanner'
import { errorText, keepError, type KeptError } from '../errors'
import { GuestRecoverForm } from '../components/GuestRecoverForm'
import { GoogleSignInSection } from '../components/GoogleSignInSection'
import { RecoveryKeyPanel, type KeyReason } from '../components/RecoveryKeyPanel'
import { TurnstileWidget, type TurnstileHandle } from '../components/TurnstileWidget'
import { useApp } from '../context'
import { resolveDestination } from '../returnTo'

type Mode = 'create' | 'recover'

/**
 * Where to go after a successful sign-in — see resolveDestination. Both
 * remembered slots are ALWAYS consumed here, so neither can replay on a
 * later visit.
 */
function destination(freshAccount: boolean): string {
  return resolveDestination(freshAccount ? 'new' : 'existing')
}

export function SignInPage({ startOnRecover = false }: { startOnRecover?: boolean }) {
  const { meta, metaLoading, metaError, reloadMeta, setSession, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  // Kept, not pre-translated: the banner re-translates it on a language switch.
  const [error, setError] = useState<KeptError | string | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>(startOnRecover ? 'recover' : 'create')
  const [freshKey, setFreshKey] = useState<{ key: string; reason: KeyReason } | null>(null)
  // Guest-create surface: single-use Turnstile token + its widget handle.
  const [guestToken, setGuestToken] = useState<string | null>(null)
  const turnstileRef = useRef<TurnstileHandle | null>(null)

  // #/signin → #/signin/recover (the gate's link) can happen while mounted.
  useEffect(() => {
    if (startOnRecover) setMode('recover')
  }, [startOnRecover])

  const handleCredential = useCallback(
    async (credential: string) => {
      setBusy(true)
      setError(null)
      try {
        const user = await api.signInWithGoogle(credential)
        if (!user) throw new Error(t('เข้าสู่ระบบไม่สำเร็จ', 'Sign-in failed'))
        setSession(user)
        window.location.hash = destination(false)
      } catch (err) {
        setError(keepError(err, { th: 'เข้าสู่ระบบไม่สำเร็จ', en: 'Sign-in failed' }))
      } finally {
        setBusy(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t only reads lang
    [setSession, lang],
  )

  const handleCreateGuest = useCallback(async () => {
    // Defense-in-depth: the button is disabled without a token; never send an
    // empty one (the worker would answer 400 missing_captcha).
    if (guestToken === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.createGuestAccount(guestToken)
      setSession(result.user)
      // The key is now only in memory — the panel must acknowledge saving
      // before the user moves on. Do NOT navigate away from it.
      setFreshKey({ key: result.recoveryKey, reason: 'created' })
    } catch (err) {
      setError(keepError(err, { th: 'สร้างบัญชีไม่สำเร็จ', en: 'Could not create the account' }))
    } finally {
      setBusy(false)
      // Tokens are SINGLE-USE: success or failure, the held token is spent.
      // Reset the widget and require a fresh solve before any retry.
      setGuestToken(null)
      turnstileRef.current?.reset()
    }
  }, [guestToken, setSession, lang])

  // A freshly issued recovery key takes over the page until it is saved.
  if (freshKey) {
    return (
      <RecoveryKeyPanel
        recoveryKey={freshKey.key}
        reason={freshKey.reason}
        onDone={() => {
          setFreshKey(null)
          window.location.hash = destination(true)
        }}
      />
    )
  }

  const creating = mode === 'create'

  return (
    <div className="center-page">
      <div className="card card-pad auth-card">
        <span className="kicker" lang={lang}>
          {creating ? t('ไม่ต้องใช้อีเมล', 'No email required') : t('รหัสกู้คืน', 'Recovery key')}
        </span>
        <h1 className="auth-title" lang={lang}>
          {creating
            ? t('เริ่มใช้งานโดยไม่ต้องใช้อีเมล', 'Start without an email')
            : t('กลับเข้ามาด้วยรหัสกู้คืน', 'Sign in with your recovery key')}
        </h1>
        <p className="auth-lede" lang={lang}>
          {creating
            ? t(
                'ไม่ต้องใช้อีเมล ไม่ต้องใช้ Google — ระบบจะสร้างบัญชีให้ พร้อมรหัสกู้คืนหนึ่งชุด ใช้กลับเข้ามาอัปเดตเคลมภายหลัง',
                'No email, no Google. An account is created for you with one recovery key — keep it to come back and update your claims.',
              )
            : t(
                'วางรหัสที่บันทึกไว้ แล้วระบบจะพาคุณกลับไปหน้าเคลม',
                'Paste the key you saved and you will be taken back to your claim.',
              )}
        </p>

        {creating ? (
          <div className="guest-actions">
            <p className="guest-note" lang={lang}>
              {t(
                'แอปนี้สำหรับงานซ่อมที่มีอะไหล่ที่ต้องรออย่างน้อย 1 ชิ้น งานซ่อมที่คิดแค่ค่าแรง หรืออะไหล่ที่มีพร้อมส่ง ไม่อยู่ในขอบเขต อะไหล่ที่มาถึงแล้วก็รายงานได้',
                'This app is for repairs with at least one part you had to wait for. Labour-only repairs and in-stock parts are outside it. Parts that have already arrived can still be reported.',
              )}
            </p>
            {meta?.turnstileSiteKey ? (
              <>
                <TurnstileWidget
                  ref={turnstileRef}
                  siteKey={meta.turnstileSiteKey}
                  action="create"
                  language={lang === 'th' ? 'th' : 'en'}
                  onTokenChange={setGuestToken}
                />
                <button
                  className="btn btn-primary"
                  disabled={busy || guestToken === null}
                  onClick={() => void handleCreateGuest()}
                  lang={lang}
                >
                  {busy ? t('กำลังสร้างบัญชี…', 'Creating…') : t('เริ่มใช้งาน', 'Continue')}
                </button>
              </>
            ) : (
              <span className="faint" role="alert" lang={lang}>
                {metaLoading
                  ? t('กำลังโหลด…', 'Loading…')
                  : t(
                      'ยังตรวจสอบตัวตนไม่ได้ชั่วคราว — ลองใหม่ภายหลัง หรือรีเฟรชหน้านี้',
                      'Verification is temporarily unavailable — try again or reload this page.',
                    )}
              </span>
            )}
            <span className="guest-note" lang={lang}>
              {t(
                'รหัสกู้คืนแสดงเพียงครั้งเดียว และไม่มีทางขอใหม่ได้',
                'Your recovery key is shown only once and cannot be reissued.',
              )}
            </span>
          </div>
        ) : (
          <GuestRecoverForm
            onRecovered={() => {
              // Back to the claim (or page) the owner was trying to open.
              window.location.hash = destination(false)
            }}
          />
        )}

        {metaError ? <ErrorBanner error={metaError} onRetry={() => void reloadMeta()} /> : null}
        {error ? <ErrorBanner error={errorText(error, lang)} /> : null}

        <button
          type="button"
          className="btn btn-ghost recover-toggle"
          onClick={() => {
            setError(null)
            setMode(creating ? 'recover' : 'create')
          }}
          lang={lang}
        >
          {creating
            ? t('มีรหัสกู้คืนอยู่แล้ว — เข้าสู่ระบบด้วยรหัส', 'I already have a recovery key')
            : t('ยังไม่มีรหัส — สร้างบัญชีใหม่', 'No key yet — create an account')}
        </button>

        {/* Google is optional and off the main path; opening it is what loads
            Google's script (GoogleSignInSection). */}
        <GoogleSignInSection
          onCredential={(credential) => void handleCredential(credential)}
          onError={setError}
          disabled={busy || freshKey !== null}
        />

        <p className="auth-note" lang={lang}>
          {t(
            'ค่าเริ่มต้นเราไม่รู้ว่าคุณคือใคร — ไม่มีชื่อ อีเมล หรือเบอร์โทร ผู้ดูแลระบบเห็นเคลมได้เพื่อกลั่นกรองเนื้อหาเท่านั้น และคุณลบทุกอย่างได้เอง',
            'By default we do not know who you are — no name, email or phone. Moderators can see claims only to remove abuse, and you can delete everything yourself.',
          )}
        </p>
        <a className="auth-privacy-link" href="#/privacy" lang={lang}>
          {t('อ่านสิ่งที่เราเก็บ (และไม่เก็บ)', 'Read what we store — and do not store')}
        </a>
      </div>
    </div>
  )
}
