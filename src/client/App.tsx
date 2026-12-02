/**
 * App shell: sticky nav with TH/EN switch, route switch, footer carrying the
 * independence disclaimer.
 *
 * PROTECTED ROUTES (claims, the claim form, one claim, the account,
 * moderation) render only for a signed-in visitor. While the session is
 * still being probed a skeleton shows; when there is none, SessionGate takes
 * the page's place. A visitor is never shown a protected page they cannot
 * use — and never fills in a form only to be refused at "save".
 *
 * Recovery-key takeover: while an unacknowledged show-once key is held in
 * recoveryKeyStore, the routed view is replaced by RecoveryKeyPanel for
 * EVERY route, so the key stays on screen until the user acknowledges saving
 * it — even if a navigation slipped past the panel's guards and unmounted it
 * mid-flight. Acknowledging a CREATED key there uses the same destination
 * resolver as the sign-in page (src/client/returnTo.ts).
 *
 * PUBLIC BROWSING (issue #6): #/shops, #/shops/:id and #/parts/:id render for
 * everyone; their figures come from the same flag-gated /api/stats as the
 * landing page and never need a session.
 *
 * Tags: shell, navigation, i18n, routing, disclaimer, recovery-key, session-gate, datadog, shops
 * Model: glm-5.4 (ZCode)
 * Related: src/client/useHashRoute.ts, src/client/context.tsx, src/client/styles.css,
 *          src/client/recoveryKeyStore.ts, src/client/returnTo.ts,
 *          src/client/components/RecoveryKeyPanel.tsx,
 *          src/client/components/SessionGate.tsx, src/client/components/ErrorBoundary.tsx
 */

import { Suspense, lazy, useEffect, useRef } from 'react'
import { datadogLogs } from '@datadog/browser-logs'
import { useApp } from './context'
import { useHashRoute, type View } from './useHashRoute'
import { isGuestUser } from './types'
import { abandonClaimIntentIfLeftSignIn, resolveDestination } from './returnTo'
import { StatsPage } from './pages/StatsPage'
import { PartDetailPage, ShopDetailPage, ShopsPage } from './pages/BrowsePages'
import { SignInPage } from './pages/SignInPage'
import { PrivacyPage } from './pages/PrivacyPage'
import { AccountPage } from './pages/AccountPage'
import { ClaimsPage } from './pages/ClaimsPage'
import { NewClaimPage } from './pages/NewClaimPage'
import { ClaimDetailPage } from './pages/ClaimDetailPage'
import { ModerationPage } from './pages/ModerationPage'
import { RecoveryKeyPanel } from './components/RecoveryKeyPanel'
import { SessionGate } from './components/SessionGate'
import { ErrorBoundary } from './components/ErrorBoundary'
import { clearPendingRecoveryKey, usePendingRecoveryKey } from './recoveryKeyStore'

// Dev-only synthetic stats demo. import.meta.env.DEV is statically replaced
// with `false` in production builds, so this branch folds away and Rollup
// drops the dynamic import — the demo module graph (fake data, banner,
// rankings) is fully excluded from the production bundle.
const DemoStatsPage = import.meta.env.DEV
  ? lazy(() => import('./demo/DemoStatsPage').then((m) => ({ default: m.DemoStatsPage })))
  : null

/** Routes that need a session; everything else is public. */
const PROTECTED_VIEWS: ReadonlySet<View> = new Set<View>([
  'account',
  'claims',
  'claim-new',
  'claim-detail',
  'moderation',
])

function LangToggle() {
  const { lang, setLang } = useApp()
  return (
    <span className="lang-toggle" role="group" aria-label={lang === 'th' ? 'ภาษา' : 'Language'}>
      <button
        className={lang === 'th' ? 'chip is-active' : 'chip'}
        onClick={() => setLang('th')}
        aria-pressed={lang === 'th'}
      >
        ไทย
      </button>
      <button
        className={lang === 'en' ? 'chip is-active' : 'chip'}
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
      >
        EN
      </button>
    </span>
  )
}

function WhoAmI() {
  const { session, signOut, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  if (!session) {
    return (
      // "Sign in" means "I have an account": it opens the recovery form.
      // Creating an account starts from "Add my claim" instead — a returning
      // owner must never land on account creation by default.
      <a className="btn btn-ghost btn-sm" href="#/signin/recover">
        {t('เข้าสู่ระบบ', 'Sign in')}
      </a>
    )
  }
  const guest = isGuestUser(session)
  const displayName =
    session.name ?? (guest ? t('ผู้เยี่ยมชม', 'Guest') : session.email ?? session.id)
  const initial = displayName.trim().charAt(0).toUpperCase() || '?'
  return (
    <span className="whoami">
      <a className="whoami-id" href="#/account" title={t('บัญชีของฉัน', 'My account')}>
        <span className="avatar avatar-fallback" aria-hidden="true">{initial}</span>
        <span className="whoami-name">{displayName}</span>
      </a>
      <button className="btn btn-ghost btn-sm" onClick={() => void signOut()} aria-label={t('ออกจากระบบ', 'Sign out')}>
        {/* Phones show the short label so the header fits a 360px screen. */}
        <span className="signout-full">{t('ออกจากระบบ', 'Sign out')}</span>
        <span className="signout-short" aria-hidden="true">{t('ออก', 'Out')}</span>
      </button>
    </span>
  )
}

function NotFound() {
  const { lang } = useApp()
  return (
    <div className="empty">
      <span className="empty-title">{lang === 'th' ? 'ไม่พบหน้านี้' : 'Page not found'}</span>
      <span className="muted" lang={lang}>
        {lang === 'th' ? 'ลิงก์อาจเก่าหรือพิมพ์ผิด' : 'The link may be old or mistyped.'}
      </span>
      <a className="btn btn-primary" href="#/">
        {lang === 'th' ? 'กลับหน้าสถิติ' : 'Back to stats'}
      </a>
    </div>
  )
}

/** Placeholder while the session probe decides gate vs page. */
function PageSkeleton() {
  const { lang } = useApp()
  return (
    <div className="skeleton" aria-busy="true" aria-label={lang === 'th' ? 'กำลังโหลด' : 'Loading'}>
      <div className="skeleton-line w-40" />
      <div className="skeleton-line w-80" />
      <div className="skeleton-line w-60" />
    </div>
  )
}

export function App() {
  const { route } = useHashRoute()
  const { session, sessionLoading, lang } = useApp()
  const pendingKey = usePendingRecoveryKey()

  // Datadog: the current view NAME rides on every browser log as
  // @context.route — the route kind only ("claim-detail"), never the claim
  // id or any user-entered text.
  const routeView = route.view
  useEffect(() => {
    datadogLogs.setGlobalContextProperty('route', routeView)
  }, [routeView])

  // The add-claim intention lives only for the sign-in journey: leaving
  // #/signin (or #/signin/recover) for any other route without signing in
  // abandons it, so it cannot fire on a later, unrelated sign-in. Sign-in
  // itself consumes it before navigating away (resolveDestination), so the
  // normal path — Add my claim → sign-in → the form — is unaffected.
  const previousHashRef = useRef<string | null>(null)
  useEffect(() => {
    const hash = window.location.hash
    abandonClaimIntentIfLeftSignIn(previousHashRef.current, hash)
    previousHashRef.current = hash
  }, [route])

  const view = (() => {
    switch (route.view) {
      case 'stats':
        return <StatsPage />
      case 'stats-demo':
        // Dev-only route; in production the lazy component is null, so this
        // honestly falls through to NotFound (the demo never ships).
        return DemoStatsPage ? (
          <Suspense fallback={<div className="empty" aria-busy="true" />}>
            <DemoStatsPage />
          </Suspense>
        ) : (
          <NotFound />
        )
      case 'signin':
        return <SignInPage startOnRecover={route.recover} />
      case 'privacy':
        return <PrivacyPage />
      case 'account':
        return <AccountPage />
      case 'claims':
        return <ClaimsPage />
      case 'claim-new':
        return <NewClaimPage />
      case 'claim-detail':
        return route.claimId ? <ClaimDetailPage claimId={route.claimId} /> : <NotFound />
      case 'moderation':
        return <ModerationPage />
      // Public browsing (issue #6). A detail route always carries an id (the
      // router never emits these views without one); the page itself matches
      // it against the verified list and renders not-found for anything else.
      case 'shops':
        return <ShopsPage />
      case 'shop-detail':
        return route.browseId ? <ShopDetailPage shopId={route.browseId} /> : <NotFound />
      case 'part-detail':
        return route.browseId ? <PartDetailPage partId={route.browseId} /> : <NotFound />
      default:
        return <NotFound />
    }
  })()

  // A protected page is only ever rendered for a signed-in visitor.
  const needsSession = PROTECTED_VIEWS.has(route.view)
  const gated = needsSession ? (sessionLoading ? <PageSkeleton /> : session ? view : <SessionGate />) : view

  // Unacknowledged recovery key: it owns the screen on every route until
  // the Done button (inside RecoveryKeyPanel) releases the hold. A key from
  // account CREATION (the sign-in page's own panel was unmounted mid-flight,
  // e.g. by browser Back) ends where the ONE resolver says: the new-claim
  // form when that was the signed-out intention, else the claims home — a
  // remembered route is never used for a brand-new account. A ROTATED key
  // belongs to the account page the owner is already on: Done just releases
  // the screen, as before.
  const takeover = pendingKey ? (
    <RecoveryKeyPanel
      recoveryKey={pendingKey.key}
      reason={pendingKey.reason}
      onDone={() => {
        if (pendingKey.reason === 'created') {
          window.location.hash = resolveDestination('new')
        }
      }}
    />
  ) : null

  const claimsActive =
    route.view === 'claims' || route.view === 'claim-new' || route.view === 'claim-detail'

  return (
    <div className="shell">
      <header className="shell-header">
        <a className="brand" href="#/">
          {/* Decorative: the link's name is the text beside it. */}
          <img className="brand-mark" src="/icons/mark-small.svg?v=2" alt="" width="34" height="34" />
          <span className="brand-text">
            <span className="brand-th" lang="th">อะไหล่เมื่อไหร่</span>
            <span className="brand-en" lang="en">Alai Muearai</span>
          </span>
        </a>
        <nav className="nav" aria-label={lang === 'th' ? 'เมนูหลัก' : 'Primary'}>
          <a className={route.view === 'stats' ? 'nav-link is-active' : 'nav-link'} href="#/">
            {lang === 'th' ? 'สถิติ' : 'Stats'}
          </a>
          {import.meta.env.DEV ? (
            <a
              className={route.view === 'stats-demo' ? 'nav-link nav-link-demo is-active' : 'nav-link nav-link-demo'}
              href="#/stats-demo"
              title={lang === 'th' ? 'สาธิตข้อมูลจำลอง (dev เท่านั้น)' : 'Synthetic demo (dev only)'}
            >
              {lang === 'th' ? 'สาธิตจำลอง' : 'Demo'}
            </a>
          ) : null}
          {session ? (
            <a className={claimsActive ? 'nav-link is-active' : 'nav-link'} href="#/claims">
              {lang === 'th' ? 'เคลมของฉัน' : 'My claims'}
            </a>
          ) : null}
          {session?.isAdmin ? (
            <a className={route.view === 'moderation' ? 'nav-link is-active' : 'nav-link'} href="#/moderation">
              {lang === 'th' ? 'กลั่นกรอง' : 'Moderation'}
            </a>
          ) : null}
        </nav>
        <div className="nav-auth">
          <LangToggle />
          <WhoAmI />
        </div>
      </header>

      {/* Routed view wrapped so a render crash shows the bilingual fallback
          card (and reports to Datadog) instead of a blank shell. The
          recovery-key takeover stays outside: the show-once key panel must
          never be unmounted by a boundary error state swap. `tabIndex=-1`
          makes <main> a focus target so a route change can move focus to it
          (useHashRoute) for keyboard and screen-reader users. */}
      <main className="shell-main" tabIndex={-1}>
        {takeover ?? <ErrorBoundary lang={lang}>{gated}</ErrorBoundary>}
      </main>

      <footer className="shell-footer">
        <span lang={lang}>
          {lang === 'th'
            ? 'โครงการอิสระโดยชุมชน — ไม่มีความเกี่ยวข้องกับ Tesla, Inc. สถิติเป็นส่วนรวมเท่านั้น ไม่มีข้อมูลรายบุคคล'
            : 'Independent community project — not affiliated with Tesla, Inc. Aggregate stats only; never individual data.'}
        </span>
        <span className="shell-footer-links faint">
          <a href="#/privacy" lang={lang}>{lang === 'th' ? 'ความเป็นส่วนตัว' : 'Privacy'}</a>
          <span lang="en">Alai Muearai · อะไหล่เมื่อไหร่</span>
        </span>
      </footer>
    </div>
  )
}
