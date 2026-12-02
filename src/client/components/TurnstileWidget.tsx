/**
 * Cloudflare Turnstile widget (explicit render) for guest account
 * create / recover — the two unauthenticated endpoints the worker protects
 * with siteverify (src/worker/auth/turnstile.ts, body field `turnstileToken`).
 *
 * Lifecycle contract (tokens are SINGLE-USE):
 *   - The script is loaded once globally (?render=explicit); each surface
 *     renders its OWN widget and retains its own widget id.
 *   - `onTokenChange(token)` fires on success; `onTokenChange(null)` fires on
 *     expiry / error / reset, and the parent MUST treat the token as spent.
 *   - The parent MUST call `reset()` (via the handle ref) after every submit
 *     attempt — success or failure — before allowing a retry, and keep the
 *     submit control disabled while the held token is null.
 *   - There is no bypass: when the site key is absent the parent renders an
 *     honest "unavailable" notice instead (the worker fail-closes anyway),
 *     and a failed script load keeps the surface disabled.
 *
 * ACTION BINDING (anti-reuse): the widget is rendered with an `action`
 * ('create' | 'recover') that Cloudflare echoes back in the siteverify
 * response. The worker REJECTS a token whose action is not the one expected
 * by the endpoint it was sent to, so every surface MUST pass the action of
 * the endpoint it submits to — a token solved on the create surface cannot
 * be replayed on the recover surface (and vice versa). Changing the action
 * re-renders the widget (and drops any held token).
 *
 * Tags: turnstile, captcha, abuse, security, single-use-token, action-binding
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/auth/turnstile.ts, src/client/api.ts (guest endpoints),
 *          src/client/turnstile.d.ts, src/client/types.ts (TurnstileAction),
 *          src/client/pages/SignInPage.tsx,
 *          src/client/components/GuestRecoverForm.tsx
 */

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { TurnstileAction } from '../types'

export type { TurnstileAction }

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** Shared in-flight script promise; `window.turnstile` short-circuits later calls. */
let turnstileScript: Promise<CfTsTurnstile> | null = null

function loadTurnstile(): Promise<CfTsTurnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (turnstileScript) return turnstileScript
  turnstileScript = new Promise<CfTsTurnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SRC
    script.async = true
    script.defer = true
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile)
      else {
        turnstileScript = null
        reject(new Error(TURNSTILE_LOAD_FAILED))
      }
    }
    script.onerror = () => {
      turnstileScript = null
      reject(new Error(TURNSTILE_LOAD_FAILED))
    }
    document.head.appendChild(script)
  })
  return turnstileScript
}

/** Internal marker for the caught-and-discarded loader error. */
const TURNSTILE_LOAD_FAILED = 'TURNSTILE_LOAD_FAILED'

/** What the page says instead, in both languages; the UI language picks one
 *  (issue #19). */
const TURNSTILE_LOAD_FAILED_COPY = {
  th: 'โหลดระบบตรวจสอบไม่สำเร็จ — ลองรีเฟรชหน้าอีกครั้ง',
  en: 'Verification widget failed to load — please refresh the page',
} as const

/** Imperative handle so the surface can demand a fresh token after a submit. */
export interface TurnstileHandle {
  reset(): void
}

export interface TurnstileWidgetProps {
  /** Site key from /api/meta — surfaces render an unavailable notice when ''. */
  siteKey: string
  /**
   * Widget action bound to the token: 'create' for guest account creation,
   * 'recover' for key recovery. MUST match the endpoint the token is sent to
   * — the worker refuses a token solved for the other endpoint.
   */
  action: TurnstileAction
  /** Widget UI language derived from the app language ('th' | 'en'). */
  language?: string
  /** Single-use token (or null after expiry/error/reset) for THIS surface. */
  onTokenChange: (token: string | null) => void
  /** React 19 ref-as-prop; exposes reset() for post-submit token rotation. */
  ref?: Ref<TurnstileHandle>
}

export function TurnstileWidget({
  siteKey,
  action,
  language,
  onTokenChange,
  ref,
}: TurnstileWidgetProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  // Latest-callback refs keep the widget render effect free of identity churn.
  const tokenCbRef = useRef(onTokenChange)
  tokenCbRef.current = onTokenChange

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        tokenCbRef.current(null) // Held token is spent; demand a fresh one.
        const api = window.turnstile
        const id = widgetIdRef.current
        if (api && id) {
          try {
            api.reset(id)
          } catch {
            // Widget already gone — cleanup will remove the container.
          }
        }
      },
    }),
    [],
  )

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    setLoadFailed(false)
    void loadTurnstile()
      .then((api) => {
        if (cancelled) return
        // StrictMode double-effect: clear any first-run widget before re-render.
        host.innerHTML = ''
        // The normal widget is 300px wide. Inside a narrow phone card
        // there can be less room than that, which used to push the sign-in
        // card wider than the screen — fall back to the compact (150×140)
        // form wherever the card's content area is too narrow.
        const available = host.closest('.auth-card')?.clientWidth ?? host.clientWidth
        const size = available > 0 && available < 310 ? 'compact' : 'normal'
        widgetIdRef.current =
          api.render(host, {
            size,
            sitekey: siteKey,
            // Binds the token to this endpoint — the worker checks it.
            action,
            theme: 'dark',
            appearance: 'always',
            retry: 'auto',
            'refresh-expired': 'auto',
            ...(language ? { language } : {}),
            callback: (token) => tokenCbRef.current(token),
            'expired-callback': () => tokenCbRef.current(null),
            'timeout-callback': () => tokenCbRef.current(null),
            // Falsy return keeps retry: 'auto' alive on transient failures.
            'error-callback': () => {
              tokenCbRef.current(null)
            },
          }) ?? null
      })
      .catch(() => {
        if (cancelled) return
        setLoadFailed(true)
        tokenCbRef.current(null)
      })
    return () => {
      cancelled = true
      tokenCbRef.current(null) // Unmounting surface never leaves a live token behind.
      const id = widgetIdRef.current
      if (id !== null && window.turnstile) {
        try {
          window.turnstile.remove(id)
        } catch {
          // Script gone (e.g. full reload) — nothing left to remove.
        }
      }
      widgetIdRef.current = null
    }
  }, [siteKey, action, language])

  return (
    <div className="turnstile-slot">
      {loadFailed ? (
        <span className="faint turnstile-failed" role="alert" lang={language === 'en' ? 'en' : 'th'}>
          {TURNSTILE_LOAD_FAILED_COPY[language === 'en' ? 'en' : 'th']}
        </span>
      ) : null}
      <div ref={hostRef} className="turnstile-host" />
    </div>
  )
}
