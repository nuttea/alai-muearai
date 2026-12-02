/**
 * Sign-in gate for protected pages (claims, the claim form, one claim, the
 * account, moderation): what a signed-out visitor sees instead of the page.
 *
 * THE RETURN JOURNEY. A sign-in lasts a limited time and repairs run for
 * weeks, so "I opened my claim and it asked me to sign in" is the normal
 * experience of every returning owner — not an error. This screen therefore:
 *   1. remembers where the visitor was going (returnTo.ts), so sign-in can
 *      bring them straight back;
 *   2. leads with the RECOVERY KEY — the way back into an existing account —
 *      not with "create an account", which would silently start an empty one;
 *   3. warns that a new account will not contain earlier claims;
 *   4. offers Google last, as the optional path it is.
 * It is also what a 401 turns into when a session dies mid-use (pages
 * re-probe the session, see context.refreshSession): the visitor is asked to
 * sign in again instead of being shown a retry that can never succeed.
 *
 * Tags: component, auth, session, return-journey, gate
 * Model: glm-5.4 (ZCode)
 * Related: src/client/returnTo.ts, src/client/App.tsx, src/client/pages/SignInPage.tsx
 */

import { useEffect } from 'react'
import { rememberReturnTo } from '../returnTo'
import { useHashRoute } from '../useHashRoute'
import { useApp } from '../context'

export function SessionGate() {
  const { lang, meta } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const ttl = meta?.sessionTtlDays ?? 30

  // Remember the interrupted route for the sign-in that follows — on every
  // route change, not only on mount: this gate stays mounted while a
  // signed-out visitor moves between protected pages, and a once-only
  // remember would send the sign-in back to the FIRST page they opened.
  const { route } = useHashRoute()
  useEffect(() => {
    rememberReturnTo(window.location.hash)
  }, [route])

  return (
    <div className="center-page">
      <div className="card card-pad auth-card">
        <span className="kicker" lang={lang}>{t('เข้าสู่ระบบ', 'Sign in')}</span>
        <h1 className="auth-title" lang={lang}>{t('เข้าสู่ระบบเพื่อดูเคลมของคุณ', 'Sign in to see your claims')}</h1>
        <p className="auth-lede" lang={lang}>
          {t(
            `การเข้าสู่ระบบมีอายุ ${ttl} วัน หลังจากนั้นต้องใช้รหัสกู้คืนเพื่อกลับเข้ามา — เคลมของคุณยังอยู่ครบ เมื่อเข้าสู่ระบบแล้วจะกลับมาหน้านี้อัตโนมัติ`,
            `A sign-in lasts ${ttl} days. After that, your recovery key brings you back — your claims are all still here, and you will return to this page automatically.`,
          )}
        </p>
        <a className="btn btn-primary" href="#/signin/recover" lang={lang}>
          {t('ใช้รหัสกู้คืนเพื่อกลับเข้าสู่ระบบ', 'Sign in with my recovery key')}
        </a>
        <div className="auth-divider" lang={lang}>{t('หรือ', 'or')}</div>
        <a className="btn btn-ghost" href="#/signin" lang={lang}>
          {t('เริ่มบัญชีใหม่ / ใช้ Google', 'Start a new account / use Google')}
        </a>
        <p className="auth-note" lang={lang}>
          {t(
            'บัญชีใหม่จะเริ่มว่าง — จะไม่มีเคลมเดิม ให้ใช้รหัสกู้คืนหากเคยเพิ่มเคลมไว้ก่อน',
            'A new account starts empty — it will not contain claims you added before. Use your recovery key if you have added claims before.',
          )}
        </p>
      </div>
    </div>
  )
}
