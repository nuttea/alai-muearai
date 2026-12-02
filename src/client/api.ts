/**
 * Typed API client — the single choke point between the SPA and the worker.
 *
 * Tags: api, fetch, csrf, google-identity-services, expected-owner
 * Model: glm-5.3-flash
 * Related: src/shared/api.ts (contract), src/client/meta.ts, src/client/types.ts,
 *          src/client/reauth.ts (a replay reads the CSRF cookie afresh, #15),
 *          src/client/expectedOwner.ts (X-Account-Id),
 *          src/worker/auth/expectedOwner.ts (409 account_mismatch)
 *
 * CONTRACT (implemented by src/worker/index.ts):
 *   GET  /api/meta                     → MetaResponse & { csrfToken } (flat)
 *   GET  /api/stats                    → StatsResponse (status ok | insufficient_data)
 *   POST /api/auth/google {credential} → AuthResponse { user, csrfToken }
 *   GET  /api/auth/me                  → MeResponse { user | null, csrfToken }
 *   POST /api/auth/logout              → 204
 *   POST /api/auth/guest {turnstileToken}
 *                                      → { user, csrfToken, recoveryKey } (key shown once)
 *   POST /api/auth/guest/recover {recoveryKey, turnstileToken}
 *                                      → { user, csrfToken }
 *   POST /api/auth/guest/rotate {currentKey}   → { user, csrfToken, recoveryKey } (key shown once)
 *
 * Guest create/recover require a fresh Cloudflare Turnstile token (body field
 * `turnstileToken`, verified server-side per src/worker/auth/turnstile.ts).
 * Tokens are SINGLE-USE: the caller must reset the widget and drop the held
 * token after every attempt. No captcha token may ever be fabricated here.
 *   GET    /api/claims                 → { claims: ClaimDTO[] }  (own)
 *   POST   /api/claims                 → 201 { claim: ClaimDTO }
 *   GET   /api/claims/:id             → { claim: ClaimDTO }
 *   PATCH  /api/claims/:id             → { claim: ClaimDTO } (parts replaced wholesale)
 *   DELETE /api/claims/:id             → 204
 *   GET  /api/admin/claims             → { claims: ClaimAdminDTO[] }
 *   POST /api/admin/claims/:id/hide    → { claim } ({note} required, logged)
 *   POST /api/admin/claims/:id/restore → { claim } ({note} required, logged)
 *   GET  /api/admin/claims/:id/log     → { log: ModerationLogEntryDTO[] }
 *
 * CSRF double-submit, hardened: every mutating call echoes the __Host-csrf
 * cookie's signed, session-bound token in X-CSRF-Token; the token rotates at
 * login/logout/rotation and Set-Cookie refreshes the cookie automatically.
 * The worker also rejects mutations whose Origin is not this site's own
 * origin (or a configured public origin) — the browser supplies that header
 * itself. Network failures and non-JSON responses surface as neutral
 * "API unavailable" errors — never as session-expired, so the public pages
 * cannot mislead visitors.
 *
 * Expected-owner precondition (the "two tabs, two accounts" guard): the
 * calls that need a session AND mutate — create/update/delete a claim, the
 * part-date quick action, key rotation, account deletion — additionally
 * send `X-Account-Id` with the internal id of the account the page acts
 * for, read from the app context's LIVE session (src/client/expectedOwner.ts;
 * a re-auth replay pins the original owner). The worker answers
 * 409 `account_mismatch` and writes nothing when the cookie now belongs to
 * another account. Login routes, reads and admin calls send no header.
 * The id rides only in this same-origin header: never a URL, a body, a log
 * or telemetry.
 *
 * Recovery keys are displayed to the user exactly once by the server. They
 * are NEVER logged, stored, or appended to any URL by this client.
 */

import type {
  ClaimAdminDTO,
  ClaimDTO,
  ClientMeta,
  GuestKeyResponse,
  ModerationLogEntryDTO,
  MeResponse,
  SessionUser,
  StatsResponse,
  UserDTO,
} from './types'
import { normalizeMeta } from './meta'
import { LEGACY_NETWORK_MESSAGE } from './errors'
import { EXPECTED_OWNER_HEADER, expectedOwnerId } from './expectedOwner'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * Message of the client's own network / bad-response errors. It is NOT shown
 * as-is: src/client/errors.ts maps those codes to per-language copy at
 * display time (and recognises this exact sentence when a caller stored it
 * as text).
 */
export const API_UNAVAILABLE: string = LEGACY_NETWORK_MESSAGE

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

// The worker issues a SIGNED, session-bound token in a __Host- prefixed
// cookie (host-only by browser enforcement — see src/worker/auth/csrf.ts).
// The browser sends Origin itself; this client never fabricates one.
function csrfToken(): string {
  const entry = document.cookie.split('; ').find((row) => row.startsWith('__Host-csrf='))
  if (!entry) return ''
  try {
    return decodeURIComponent(entry.slice('__Host-csrf='.length))
  } catch {
    return entry.slice('__Host-csrf='.length)
  }
}

interface RequestOptions {
  method?: string
  body?: unknown
  /**
   * True for the calls that need a session AND mutate, and for the private
   * reads: the request then names the account the page acts for in
   * X-Account-Id (expectedOwner.ts).
   */
  asOwner?: boolean
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers = new Headers()
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  if (MUTATING.has(method)) headers.set('x-csrf-token', csrfToken())
  // Read at send time, never captured: the LIVE owner (or the one a replay
  // is pinned to). No session → no header.
  if (options.asOwner) {
    const ownerId = expectedOwnerId()
    if (ownerId !== null) headers.set(EXPECTED_OWNER_HEADER, ownerId)
  }

  let response: Response
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch {
    throw new ApiError(0, 'network_error', API_UNAVAILABLE)
  }

  const text = await response.text()
  let payload: unknown = null
  if (text !== '') {
    try {
      payload = JSON.parse(text)
    } catch {
      // Non-JSON body (e.g. a stray HTML page): the API is effectively down.
      throw new ApiError(response.status, 'bad_response', API_UNAVAILABLE)
    }
  }

  if (!response.ok) {
    const record = (payload ?? {}) as { error?: { code?: unknown; message?: unknown } }
    const code = typeof record.error?.code === 'string' ? record.error.code : 'http_error'
    const message = typeof record.error?.message === 'string'
      ? record.error.message
      : API_UNAVAILABLE
    throw new ApiError(response.status, code, message)
  }

  return payload as T
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function claimFrom(payload: unknown): ClaimDTO {
  const obj = isRecord(payload) ? payload : {}
  const claim = isRecord(obj.claim) ? obj.claim : null
  if (!claim) throw new ApiError(502, 'bad_response', API_UNAVAILABLE)
  return claim as ClaimDTO
}

function claimsFrom(payload: unknown): ClaimDTO[] {
  const obj = isRecord(payload) ? payload : {}
  return Array.isArray(obj.claims) ? (obj.claims as ClaimDTO[]) : []
}

/** Validate a `{ user, csrfToken, recoveryKey }` payload (guest create / rotate). */
function guestKeyFrom(payload: unknown): GuestKeyResponse {
  const obj = isRecord(payload) ? payload : {}
  if (
    !isRecord(obj.user) ||
    typeof obj.csrfToken !== 'string' ||
    typeof obj.recoveryKey !== 'string' ||
    obj.recoveryKey === ''
  ) {
    throw new ApiError(502, 'bad_response', API_UNAVAILABLE)
  }
  return { user: obj.user as SessionUser, recoveryKey: obj.recoveryKey, csrfToken: obj.csrfToken }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const api = {
  /** GET /api/meta — reference data + GIS client id (+ csrf cookie issue). */
  async fetchMeta(): Promise<ClientMeta> {
    return normalizeMeta(await request<unknown>('/api/meta'))
  },

  /** GET /api/stats — public aggregate; status may be insufficient_data. */
  async fetchStats(): Promise<StatsResponse> {
    return request<StatsResponse>('/api/stats')
  },

  /** GET /api/auth/me — session probe; user null when signed out (200). */
  async fetchSession(): Promise<UserDTO | null> {
    const payload = await request<MeResponse>('/api/auth/me')
    return isRecord(payload) && isRecord(payload.user) ? (payload.user as UserDTO) : null
  },

  /** POST /api/auth/google — exchange a GIS ID token for a session cookie. */
  async signInWithGoogle(credential: string): Promise<UserDTO> {
    const payload = await request<unknown>('/api/auth/google', {
      method: 'POST',
      body: { credential },
    })
    const obj = isRecord(payload) ? payload : {}
    if (!isRecord(obj.user)) throw new ApiError(502, 'bad_response', API_UNAVAILABLE)
    return obj.user as UserDTO
  },

  /**
   * POST /api/auth/logout — clear the session cookie.
   *
   * `asOwner: true` names the account the page shows (X-Account-Id), so the
   * worker refuses (409 account_mismatch) to end a DIFFERENT account's
   * session that another tab signed in. Without it the request signs out
   * whatever session the browser holds — used on purpose to sign a wrong
   * account back out during re-authentication (useReauth).
   */
  async signOut(options: { asOwner?: boolean } = {}): Promise<void> {
    await request<unknown>('/api/auth/logout', { method: 'POST', body: {}, asOwner: options.asOwner })
  },

  /**
   * POST /api/auth/guest — create a guest account (no Google, no password,
   * no email). Requires a fresh single-use Cloudflare Turnstile token from
   * the guest-create widget (body field `turnstileToken`, per
   * src/worker/auth/turnstile.ts). Sets the session cookie; the returned
   * recoveryKey is the ONLY way back into the account and is shown to the
   * user exactly once. Never logged, never stored, never placed in a URL by
   * this client.
   */
  async createGuestAccount(turnstileToken: string): Promise<GuestKeyResponse> {
    return guestKeyFrom(
      await request<unknown>('/api/auth/guest', {
        method: 'POST',
        body: { turnstileToken },
      }),
    )
  },

  /**
   * POST /api/auth/guest/recover — exchange a previously saved recovery key
   * for a fresh session cookie. Requires a fresh single-use Turnstile token
   * alongside the key (body field `turnstileToken`). The key travels only in
   * the request body over same-origin fetch; the response carries
   * { user, csrfToken } (no key).
   */
  async recoverGuestAccount(recoveryKey: string, turnstileToken: string): Promise<SessionUser> {
    const payload = await request<unknown>('/api/auth/guest/recover', {
      method: 'POST',
      body: { recoveryKey: recoveryKey.trim(), turnstileToken },
    })
    const obj = isRecord(payload) ? payload : {}
    if (!isRecord(obj.user)) throw new ApiError(502, 'bad_response', API_UNAVAILABLE)
    return obj.user as SessionUser
  },

  /**
   * POST /api/auth/guest/rotate — issue a NEW recovery key. Requires the
   * session cookie AND the current key in the body (proof of possession);
   * the previous key stops working immediately and the new one is shown
   * exactly once. CSRF as usual.
   */
  async rotateRecoveryKey(currentKey: string): Promise<GuestKeyResponse> {
    return guestKeyFrom(
      await request<unknown>('/api/auth/guest/rotate', {
        method: 'POST',
        body: { currentKey: currentKey.trim() },
        asOwner: true,
      }),
    )
  },

  /** GET /api/claims — the caller's own claims. */
  async listClaims(): Promise<ClaimDTO[]> {
    // A PRIVATE read: it names the account the page acts for, so the worker
    // refuses (409 account_mismatch) when the browser's cookie is someone
    // else's — another account's claims never reach this page.
    return claimsFrom(await request<unknown>('/api/claims', { asOwner: true }))
  },

  /** GET /api/claims/:id */
  async getClaim(id: string): Promise<ClaimDTO> {
    return claimFrom(
      await request<unknown>(`/api/claims/${encodeURIComponent(id)}`, { asOwner: true }),
    )
  },

  /** POST /api/claims — create (parts array rides inside the payload). */
  async createClaim(input: unknown): Promise<ClaimDTO> {
    return claimFrom(await request<unknown>('/api/claims', { method: 'POST', body: input, asOwner: true }))
  },

  /** PATCH /api/claims/:id — merged server-side; provided parts replace all. */
  async updateClaim(id: string, input: unknown): Promise<ClaimDTO> {
    return claimFrom(
      await request<unknown>(`/api/claims/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: input,
        asOwner: true,
      }),
    )
  },

  /**
   * PATCH /api/claims/:id/parts/:key — targeted single-part date update
   * ("อะไหล่มาแล้ว" quick action). `key` is the part's stable id when it
   * has one, else its index. Server-side merge; the rest of the parts array
   * is never sent and never overwritten. `expectedUpdatedAt` (optional) is
   * the version the date was recorded against: the worker answers 409
   * stale_claim when the claim changed since (#15).
   */
  async updatePartDates(
    id: string,
    key: string | number,
    dates: {
      orderedDate?: string | null;
      arrivedDate?: string | null;
      expectedArrivalDate?: string | null;
    },
    expectedUpdatedAt?: string,
  ): Promise<ClaimDTO> {
    return claimFrom(
      await request<unknown>(
        `/api/claims/${encodeURIComponent(id)}/parts/${encodeURIComponent(String(key))}`,
        {
          method: 'PATCH',
          body: expectedUpdatedAt === undefined ? dates : { ...dates, expectedUpdatedAt },
          asOwner: true,
        },
      ),
    )
  },

  /**
   * DELETE /api/auth/account — erase the signed-in account together with
   * every claim it owns. Irreversible; the session ends with it.
   */
  async deleteAccount(): Promise<void> {
    await request<unknown>('/api/auth/account', { method: 'DELETE', asOwner: true })
  },

  /** DELETE /api/claims/:id */
  async deleteClaim(id: string): Promise<void> {
    await request<unknown>(`/api/claims/${encodeURIComponent(id)}`, { method: 'DELETE', asOwner: true })
  },

  /** GET /api/admin/claims — every claim with isHidden/userId (admin only). */
  async adminListClaims(): Promise<ClaimAdminDTO[]> {
    const payload = await request<unknown>('/api/admin/claims')
    const obj = isRecord(payload) ? payload : {}
    return Array.isArray(obj.claims) ? (obj.claims as ClaimAdminDTO[]) : []
  },

  /** POST /api/admin/claims/:id/hide — `note` (1-200 chars) is required and logged. */
  async adminHideClaim(id: string, note: string): Promise<void> {
    await request<unknown>(`/api/admin/claims/${encodeURIComponent(id)}/hide`, {
      method: 'POST',
      body: { note },
      asOwner: true,
    })
  },

  /** POST /api/admin/claims/:id/restore — `note` (1-200 chars) is required and logged. */
  async adminRestoreClaim(id: string, note: string): Promise<void> {
    await request<unknown>(`/api/admin/claims/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: { note },
      asOwner: true,
    })
  },

  /** GET /api/admin/claims/:id/log — append-only moderation history (admin only). */
  async adminClaimLog(id: string): Promise<ModerationLogEntryDTO[]> {
    const payload = await request<unknown>(`/api/admin/claims/${encodeURIComponent(id)}/log`)
    const obj = isRecord(payload) ? payload : {}
    return Array.isArray(obj.log) ? (obj.log as ModerationLogEntryDTO[]) : []
  },
}
