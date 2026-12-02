/**
 * Guest account recovery: paste a previously saved recovery key, receive a
 * session cookie. The key travels only in the POST body to
 * /api/auth/guest/recover — never in a URL, never logged.
 *
 * The endpoint is protected by Cloudflare Turnstile: this surface renders its
 * OWN widget — with action 'recover', the action the worker requires for
 * POST /api/auth/guest/recover — and submits the single-use token as
 * `turnstileToken`. The
 * submit control stays disabled until a fresh token exists, and the widget
 * is reset after every attempt (tokens are single-use). When /api/meta has
 * no turnstileSiteKey the form degrades to an honest unavailable notice —
 * there is no bypass (the worker fails closed regardless).
 *
 * Tags: auth, guest, recovery-key, form, turnstile
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/api.ts (recoverGuestAccount),
 *          src/client/components/TurnstileWidget.tsx, src/worker/auth/turnstile.ts,
 *          src/client/pages/SignInPage.tsx,
 *          src/client/components/ReauthPanel.tsx (in-place, #15)
 */

import { useRef, useState, type FormEvent } from 'react'
import { api } from '../api'
import { errorText, keepError, type KeptError } from '../errors'
import { ErrorBanner } from './ErrorBanner'
import { TurnstileWidget, type TurnstileHandle } from './TurnstileWidget'
import { useApp } from '../context'
import type { SessionUser } from '../types'

export function GuestRecoverForm({
  onRecovered,
  onCancel,
  manageSession = true,
}: {
  onRecovered: (user: SessionUser) => void
  onCancel?: () => void
  /**
   * False for the in-place re-authentication panel (#15): there the caller
   * checks that the returned account is the one the interrupted action was
   * captured for BEFORE any session state changes, so a different account
   * never takes the page over.
   */
  manageSession?: boolean
}) {
  const { setSession, meta, metaLoading, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const siteKey = meta?.turnstileSiteKey
  const turnstileReady = typeof siteKey === 'string' && siteKey !== ''
  const [key, setKey] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Kept, not pre-translated: re-translated at render on a language switch.
  const [error, setError] = useState<KeptError | string | null>(null)
  const turnstileRef = useRef<TurnstileHandle | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = key.trim()
    if (trimmed === '') {
      setError(t('กรุณาใส่รหัสกู้คืน', 'Please enter your recovery key.'))
      return
    }
    if (!turnstileReady || token === null) {
      // Implicit submission guard: never send without a fresh single-use token.
      setError(t('กรุณารอการตรวจสอบให้เสร็จก่อน', 'Please complete the verification first.'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const user = await api.recoverGuestAccount(trimmed, token)
      if (manageSession) setSession(user)
      onRecovered(user)
    } catch (err) {
      // Known codes (invalid recovery key, captcha, rate limit…) read in
      // the UI language; anything else keeps its message.
      setError(keepError(err, { th: 'กู้คืนบัญชีไม่สำเร็จ', en: 'Account recovery failed' }))
    } finally {
      setBusy(false)
      // Tokens are SINGLE-USE: success or failure, reset the widget and
      // require a fresh solve before the next attempt.
      setToken(null)
      turnstileRef.current?.reset()
    }
  }

  return (
    <form className="recover-form" onSubmit={(event) => void submit(event)}>
      <label className="field">
        <span className="field-label">
          <span className="field-th" lang="th">รหัสกู้คืน</span>
          <span className="field-en" lang="en">Recovery key</span>
        </span>
        <textarea
          className="recover-input mono"
          rows={3}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          disabled={busy}
        />
        <span className="field-hint" lang={lang}>
          {t('คัดลอกมาจากไฟล์ที่บันทึกไว้ได้เลย เราตัดช่องว่างหัว–ท้ายให้อัตโนมัติ', 'Paste the key you saved; leading/trailing whitespace is trimmed.')}
        </span>
      </label>

      {turnstileReady && siteKey ? (
        <TurnstileWidget
          ref={turnstileRef}
          siteKey={siteKey}
          action="recover"
          language={lang === 'th' ? 'th' : 'en'}
          onTokenChange={setToken}
        />
      ) : metaLoading ? (
        <span className="faint" lang={lang}>{t('กำลังโหลด…', 'Loading…')}</span>
      ) : (
        <span className="faint" role="alert" lang={lang}>
          {t('ยังไม่ได้ตั้งค่าการตรวจสอบ — การกู้คืนบัญชียังใช้ไม่ได้ชั่วคราว', 'Account recovery is temporarily unavailable — verification not configured')}
        </span>
      )}

      {error ? <ErrorBanner error={errorText(error, lang)} /> : null}

      <div className="recover-actions">
        <button
          className="btn btn-primary"
          type="submit"
          disabled={busy || !turnstileReady || token === null}
          lang={lang}
        >
          {busy
            ? (lang === 'th' ? 'กำลังตรวจรหัส…' : 'Checking…')
            : (lang === 'th' ? 'เข้าสู่ระบบด้วยรหัสนี้' : 'Sign in with this key')}
        </button>
        {onCancel ? (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={onCancel}
            disabled={busy}
            lang={lang}
          >
            {lang === 'th' ? 'ยกเลิก' : 'Cancel'}
          </button>
        ) : null}
      </div>
    </form>
  )
}
