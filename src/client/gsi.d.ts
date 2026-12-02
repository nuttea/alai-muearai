/**
 * Minimal ambient types for the Google Identity Services script
 * (https://accounts.google.com/gsi/client), which ships no official typings.
 * Names are prefixed `Gsi` to avoid merging with unrelated globals such as
 * @cloudflare/workers-types' own GoogleAccounts interface.
 */

interface GsiCredentialResponse {
  /** The base64 JWT ID token sent to POST /api/auth/google. */
  credential: string
  select_by?: string
}

interface GsiIdConfig {
  client_id: string
  callback: (response: GsiCredentialResponse) => void
  auto_select?: boolean
  cancel_on_tap_outside?: boolean
  use_fedcm_for_prompt?: boolean
}

interface GsiButtonOptions {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'large' | 'medium' | 'small'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number
  locale?: string
}

interface GsiIdApi {
  initialize(config: GsiIdConfig): void
  renderButton(parent: HTMLElement, options: GsiButtonOptions): void
  prompt(): void
  disableAutoSelect(): void
}

interface GsiAccountsApi {
  /** google.accounts.id — the Identity Services surface. */
  id: GsiIdApi
}

interface GsiGoogleApi {
  accounts: GsiAccountsApi
}

interface Window {
  google?: GsiGoogleApi
}
