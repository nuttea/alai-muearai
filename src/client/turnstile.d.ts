/**
 * Minimal ambient types for the Cloudflare Turnstile widget script
 * (https://challenges.cloudflare.com/turnstile/v0/api.js), rendered
 * explicitly and shipped with no official typings. Names are prefixed `CfTs`
 * to avoid merging with unrelated globals (same convention as gsi.d.ts).
 */

interface CfTsRenderOptions {
  /** Public site key from GET /api/meta (turnstileSiteKey). */
  sitekey: string
  /**
   * Customer-defined label bound to the token. Cloudflare echoes it back as
   * `action` in the siteverify response, and the worker refuses a token whose
   * action is not the one expected by the endpoint being called — so it MUST
   * be set to that endpoint's action ('create' | 'recover'). Mirrors
   * `TurnstileAction` in src/client/types.ts.
   */
  action?: 'create' | 'recover'
  /** Fired with the single-use verification token once the challenge succeeds. */
  callback?: (token: string) => void
  /** Token expired (default ~300s): the held token is dead and must not be sent. */
  'expired-callback'?: () => void
  'timeout-callback'?: () => void
  /**
   * Challenge error. Return true to STOP automatic retry; a falsy return lets
   * the widget retry (retry: 'auto'). The caller must treat the previous
   * token as unusable.
   */
  'error-callback'?: (code?: string) => boolean | void
  theme?: 'light' | 'dark' | 'auto'
  /** Widget UI language ('th' | 'en' | 'auto'); unsupported codes fall back. */
  language?: string
  /** 'always' keeps the widget visible (transparent, simplest lifecycle). */
  appearance?: 'always' | 'execute' | 'interaction-only'
  retry?: 'auto' | 'never'
  'refresh-expired'?: 'auto' | 'manual'
  size?: 'normal' | 'compact' | 'flexible'
  tabindex?: number
}

interface CfTsTurnstile {
  /** Render a widget into `element` explicitly; returns the widget id. */
  render: (element: HTMLElement | string, options: CfTsRenderOptions) => string | undefined
  /** Force a fresh challenge — REQUIRED after every submit (tokens are single-use). */
  reset: (widgetId?: string) => void
  /** Tear the widget down (remove iframe + listeners). */
  remove: (widgetId?: string) => void
  getResponse: (widgetId?: string) => string
  isExpired: (widgetId?: string) => boolean
}

interface Window {
  turnstile?: CfTsTurnstile
}
