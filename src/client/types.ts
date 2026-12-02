/**
 * Client types — thin re-exports of the authoritative shared contract
 * (src/shared/api.ts) plus client-only view types.
 *
 * Tags: types, contract, re-export
 * Model: glm-5.3-flash
 * Related: src/shared/api.ts, src/client/api.ts, src/client/meta.ts
 */

import type {
  ClaimAdminDTO,
  ClaimDTO,
  MetaResponse,
  PartInput,
  UserDTO,
} from '../shared/api'

export type {
  ModelId,
  Label,
  MetaItem,
  MetaResponse,
  MetaShop,
  ShopKind,
  ShopVerification,
  PartInput,
  ClaimInput,
  ClaimDTO,
  ClaimAdminDTO,
  ModerationLogEntryDTO,
  UserDTO,
  AuthResponse,
  MeResponse,
  StatsSummary,
  StatsResponse,
  StatsBreakdowns,
  StatsPartWaitRow,
  StatsDimensionRow,
  StatsWaitingRow,
  StatsShopRow,
  StatsPartModelsRow,
  ApiErrorBody,
} from '../shared/api'

/** Owner-visible claim. `isHidden` is owner-facing; `userId` is admin-only. */
export type Claim = ClaimDTO
/** One replacement part inside a claim (partId 'other' → partOther required). */
export type Part = PartInput
/** Admin listing row (adds userId). */
export type AdminClaim = ClaimAdminDTO

export type Lang = 'th' | 'en'

/**
 * Cloudflare Turnstile widget action — MUST match the endpoint the token is
 * sent to, because the worker requires the siteverify response's `action` to
 * equal that endpoint's expected action ('create' for POST /api/auth/guest,
 * 'recover' for POST /api/auth/guest/recover). A token solved for one
 * endpoint is refused by the other (403 captcha_failed), so the widget MUST
 * be rendered with the action of the surface that owns it.
 *
 * Mirrors `TurnstileAction` in src/worker/auth/turnstile.ts.
 */
export type TurnstileAction = 'create' | 'recover'

/**
 * Signed-in user as observed at runtime. Guest accounts have `email: null`
 * and `identity: 'guest'`; Google users carry `identity: 'google'` plus their
 * email. Declared client-side (not re-derived from UserDTO) so the SPA stays
 * type-safe across the transition to identity-tagged users — assignability
 * from the older UserDTO shape (email: string) is preserved.
 */
export interface SessionUser {
  id: string
  email: string | null
  name: string | null
  isAdmin: boolean
  /** 'guest' | 'google' — present once the worker tags identities. */
  identity?: 'guest' | 'google'
}

/**
 * Payload of POST /api/auth/guest and POST /api/auth/guest/rotate.
 * `recoveryKey` is returned EXACTLY ONCE — the server cannot show it again,
 * so the client must never log it or put it in a URL. `csrfToken` echoes the
 * issued csrf cookie (the request helper already reads it from the cookie).
 */
export interface GuestKeyResponse {
  user: SessionUser
  recoveryKey: string
  csrfToken: string
}

/**
 * True when the signed-in user is a guest account (no Google identity).
 * Uses ONLY the explicit `identity` tag from the worker — no email-pattern
 * guessing. The two identity kinds are never linked.
 */
export function isGuestUser(user: SessionUser | null | undefined): boolean {
  return user?.identity === 'guest'
}

/** /api/meta payload plus the runtime-only keys the worker spreads into the
 *  response that the shared type types as `string | null`. normalizeMeta
 *  degrades both to '' when absent, so '' (not null) is the client-side
 *  "unavailable" marker — feature surfaces must disable themselves then. */
export interface ClientMeta extends MetaResponse {
  googleClientId: string
  /** '' = Turnstile not configured → guest create/recover must be disabled in the UI. */
  turnstileSiteKey: string
}
