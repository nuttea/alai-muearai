/**
 * The optional Google sign-in section, shared by the sign-in page and the
 * in-place re-authentication panel (#15).
 *
 * Google is the alternative, off the main path: its script is loaded ONLY
 * when the visitor opens this section (someone who never touches it is never
 * reported to Google), and the SEPARATE-ACCOUNT WARNING comes before the
 * button. A Google account and a recovery-key account are never linked, so
 * signing in with Google here cannot reach claims made with a recovery key.
 *
 * The official GIS button is rendered once the section is open. StrictMode
 * runs effects twice — the host is cleared before rendering.
 *
 * Tags: component, auth, google-identity-services, lazy-load, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/SignInPage.tsx, src/client/components/ReauthPanel.tsx,
 *          src/client/api.ts (signInWithGoogle), src/client/gsi.d.ts
 */

import { useEffect, useRef, useState } from 'react'
import { useApp } from '../context'

const GSI_SRC = 'https://accounts.google.com/gsi/client'

function loadGsiScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SRC}"]`)
    if (existing) {
      if (window.google?.accounts?.id) resolve()
      else {
        existing.addEventListener('load', () => resolve())
        existing.addEventListener('error', () => reject(new Error('Google Sign-In could not load')))
      }
      return
    }
    const script = document.createElement('script')
    script.src = GSI_SRC
    script.async = true
    script.defer = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Google Sign-In could not load'))
    document.head.appendChild(script)
  })
}

export function GoogleSignInSection({
  onCredential,
  onError,
  disabled = false,
}: {
  /** The GIS ID token of a finished sign-in. */
  onCredential: (credential: string) => void
  /** The Google script could not load. */
  onError: (message: string) => void
  /** While true the button is not (re)rendered, e.g. during a sign-in. */
  disabled?: boolean
}) {
  const { meta, metaLoading, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  // Google is opt-in: its script loads the first time this section opens.
  const [googleOpen, setGoogleOpen] = useState(false)
  const buttonHostRef = useRef<HTMLDivElement>(null)
  const credentialRef = useRef(onCredential)
  credentialRef.current = onCredential

  useEffect(() => {
    const host = buttonHostRef.current
    if (!host || !googleOpen || metaLoading || disabled) return
    const clientId = meta?.googleClientId
    if (!clientId) return

    let cancelled = false
    void loadGsiScript()
      .then(() => {
        if (cancelled || !window.google?.accounts?.id) return
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => credentialRef.current(response.credential),
          cancel_on_tap_outside: true,
        })
        host.innerHTML = ''
        window.google.accounts.id.renderButton(host, {
          theme: 'filled_black',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          logo_alignment: 'center',
          locale: lang === 'th' ? 'th' : 'en',
        })
      })
      .catch(() => onError(t('โหลด Google Sign-In ไม่สำเร็จ', 'Google Sign-In could not load')))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onError and t only read lang
  }, [meta, metaLoading, disabled, googleOpen, lang])

  return (
    <details className="auth-optional" onToggle={(e) => setGoogleOpen(e.currentTarget.open)}>
      <summary lang={lang}>{t('ใช้ Google แทน (ไม่บังคับ)', 'Use Google instead (optional)')}</summary>
      <div className="auth-optional-body">
        <p className="guest-note" lang={lang}>
          {t(
            'Google จะเปิดบัญชีแยกอีกบัญชีหนึ่ง ซึ่งดูเคลมของบัญชีที่ใช้รหัสกู้คืนไม่ได้ และรวมสองบัญชีเข้าด้วยกันไม่ได้',
            'Google opens a separate account. It cannot see claims made with a recovery-key account, and the two accounts cannot be merged.',
          )}
        </p>
        <p className="guest-note" lang={lang}>
          {t(
            'ถ้าใช้ Google เราจะได้รับชื่อและอีเมลของคุณ — ไม่ใช่ค่าเริ่มต้น และไม่จำเป็น',
            'If you use Google we receive your name and email — this is not the default and not required.',
          )}
        </p>
        {!googleOpen ? null : metaLoading ? (
          <span className="muted" lang={lang}>{t('กำลังโหลด…', 'Loading…')}</span>
        ) : !meta?.googleClientId ? (
          <span className="faint" lang={lang}>{t('ยังไม่ได้เปิดให้ใช้ Google', 'Google sign-in is not available')}</span>
        ) : (
          <div className="gsi-slot" ref={buttonHostRef} />
        )}
      </div>
    </details>
  )
}
