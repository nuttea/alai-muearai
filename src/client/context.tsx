/**
 * App-wide state: session, /api/meta reference data, and UI language.
 *
 * Tags: react-context, session, meta, i18n, datadog, privacy, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts, src/client/types.ts, src/client/App.tsx, src/client/main.tsx,
 *          src/client/returnTo.ts, src/client/claimDraft.ts (discardClaimDrafts),
 *          src/client/useReauth.ts (refreshBinding, #15),
 *          src/client/expectedOwner.ts (live session owner → X-Account-Id)
 *
 * Session and meta load in parallel on mount. The language preference
 * (th | en) persists in localStorage and drives document.documentElement.lang.
 * Sign-out clears the session, discards the owner's per-tab claim draft
 * (a deliberate sign-out must not leave typed entries behind, #14) and
 * returns to the public stats page.
 *
 * Expected-owner precondition: the provider publishes the id of the session
 * it shows to src/client/expectedOwner.ts on every render, so the API client
 * names the LIVE account in X-Account-Id on every mutating call (never a
 * captured stale one).
 *
 * Privacy: Datadog never receives an account id (see telemetry.ts). The only
 * thing attached on a session change is the account KIND, 'guest' | 'google'
 * — not identifying, and enough to tell the two sign-in paths apart. The
 * expected-owner id goes nowhere but the same-origin X-Account-Id header.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import { datadogLogs } from '@datadog/browser-logs'
import { datadogRum } from '@datadog/browser-rum'
import { api } from './api'
import { clearClaimIntent } from './returnTo'
import { discardClaimDrafts } from './claimDraft'
import { publishSessionOwner } from './expectedOwner'
import type { ClientMeta, Lang, SessionUser } from './types'

const LANG_KEY = 'am.lang'

export interface AppState {
  session: SessionUser | null
  sessionLoading: boolean
  meta: ClientMeta | null
  metaLoading: boolean
  metaError: string | null
  lang: Lang
  setLang: (lang: Lang) => void
  reloadMeta: () => Promise<void>
  setSession: (user: SessionUser | null) => void
  /**
   * Re-probe the session. Pages call it after a 401 so an expired session is
   * noticed immediately and the sign-in gate takes over, instead of the page
   * retrying a request that can never succeed.
   */
  refreshSession: () => Promise<void>
  /**
   * Re-probe the session WITHOUT the gate transition (#15). `GET /api/auth/me`
   * makes the worker re-mint the CSRF cookie for the session it actually sees
   * — after an expiry, an anonymous one — so a recovery sign-in made in place
   * is not refused with `403 csrf_failed` for holding a token signed against
   * the dead session. It never sets `sessionLoading`, so a mounted form stays
   * mounted; the caller decides what to do with the answer.
   */
  refreshBinding: () => Promise<SessionUser | null>
  signOut: () => Promise<void>
}

const AppContext = createContext<AppState | null>(null)

function initialLang(): Lang {
  try {
    const stored = window.localStorage.getItem(LANG_KEY)
    return stored === 'en' ? 'en' : 'th'
  } catch {
    return 'th'
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<SessionUser | null>(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [meta, setMetaState] = useState<ClientMeta | null>(null)
  const [metaLoading, setMetaLoading] = useState(true)
  const [metaError, setMetaError] = useState<string | null>(null)
  const [lang, setLangState] = useState<Lang>(initialLang)

  useEffect(() => {
    document.documentElement.lang = lang === 'th' ? 'th' : 'en'
    document.documentElement.dataset.lang = lang
    try {
      window.localStorage.setItem(LANG_KEY, lang)
    } catch {
      // Storage may be unavailable (private mode) — in-memory lang still works.
    }
  }, [lang])

  const setLang = useCallback((next: Lang) => setLangState(next), [])

  // Datadog: NO account id is ever attached. The guest id is a stable
  // per-person identifier and a Google id is the real Google subject —
  // setUser would ship either to a third party, which contradicts an
  // anonymous-first promise. Only the account KIND rides along, and it is
  // removed again on sign-out. Calls before the SDKs init (VITE_DD_* gate in
  // main.tsx) are buffered/no-op, so this is safe when Datadog is disabled.
  useEffect(() => {
    if (session) {
      datadogLogs.setGlobalContextProperty('account', session.identity)
      datadogRum.setGlobalContextProperty('account', session.identity)
    } else {
      datadogLogs.removeGlobalContextProperty('account')
      datadogRum.removeGlobalContextProperty('account')
    }
  }, [session])

  // Read live by reloadMeta's fallback so that function keeps a stable
  // identity: if it depended on `lang`, the start-up effect below would re-run
  // on every language switch, re-probe the session and unmount the page the
  // owner is in the middle of editing (third review, P1).
  const langRef = useRef(lang)
  langRef.current = lang

  const reloadMeta = useCallback(async () => {
    setMetaLoading(true)
    setMetaError(null)
    try {
      setMetaState(await api.fetchMeta())
    } catch (error) {
      // The fallback reads in the UI language at the time of the failure
      // (issue #19); a network Error message is kept verbatim.
      setMetaError(
        error instanceof Error
          ? error.message
          : (langRef.current === 'th' ? 'โหลดข้อมูลอ้างอิงไม่สำเร็จ' : 'Could not load the reference data'),
      )
    } finally {
      setMetaLoading(false)
    }
  }, [])

  const refreshSession = useCallback(async () => {
    setSessionLoading(true)
    try {
      setSessionState(await api.fetchSession())
    } catch {
      // Never block public pages on session probing (e.g. API down).
      setSessionState(null)
    } finally {
      setSessionLoading(false)
    }
  }, [])

  // Start-up only: both callbacks are stable, so a language switch (or any
  // other state change) never re-probes the session and never swaps the page
  // the owner is on for the loading shell.
  useEffect(() => {
    void refreshSession()
    void reloadMeta()
  }, [refreshSession, reloadMeta])

  // In-place re-authentication (#15): see AppState.refreshBinding. A failed
  // probe answers null and changes no state at all.
  const refreshBinding = useCallback(async (): Promise<SessionUser | null> => {
    try {
      return await api.fetchSession()
    } catch {
      return null
    }
  }, [])

  const setSession = useCallback((user: SessionUser | null) => setSessionState(user), [])

  // Latest session for callbacks that must not re-create on every sign-in.
  const sessionRef = useRef(session)
  sessionRef.current = session
  // The LIVE owner for the API client's X-Account-Id header
  // (expectedOwner.ts): read at send time by the client, so it is published
  // here on every render and never captured by a caller.
  publishSessionOwner(session?.id)

  // The draft owner is read live so signOut stays a stable callback.
  const signOut = useCallback(async () => {
    discardClaimDrafts(sessionRef.current?.id)
    try {
      // The user's own sign-out names the account this page shows, so it
      // cannot end another account's session that another tab signed in.
      await api.signOut({ asOwner: true })
    } catch {
      // Best effort: clear the local view even if the request fails.
    }
    // Flush BEFORE the hash write: the protected pages (and with them any
    // armed unsaved-changes guard) must be gone from the tree by the time the
    // hashchange task runs, or a dirty form would ask "stay?" about a
    // sign-out that has already happened.
    flushSync(() => setSessionState(null))
    // The form is gone from the tree now, so nothing can write the draft
    // again: clear once more in case a keystroke landed while the logout
    // request was in flight (a deliberate sign-out must discard the draft).
    discardClaimDrafts(sessionRef.current?.id)
    // An add-claim intention belongs to the visitor who recorded it while
    // signed out; it must not wait around for whoever signs in next.
    clearClaimIntent()
    window.location.hash = '#/'
  }, [])

  const value = useMemo<AppState>(
    () => ({
      session,
      sessionLoading,
      meta,
      metaLoading,
      metaError,
      lang,
      setLang,
      reloadMeta,
      setSession,
      refreshSession,
      refreshBinding,
      signOut,
    }),
    [session, sessionLoading, meta, metaLoading, metaError, lang, setLang, reloadMeta, setSession, refreshSession, refreshBinding, signOut],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppState {
  const state = useContext(AppContext)
  if (!state) throw new Error('useApp must be used within <AppProvider>')
  return state
}
