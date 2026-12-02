/**
 * Browser telemetry boundary — the ONE place that decides what this app's
 * Datadog SDKs may collect and send. Everything the SDKs are given comes
 * from here, so the privacy rules are data (tested in
 * tests/client/telemetry.test.ts) rather than intentions in a comment.
 *
 * Rules for an anonymous-first product:
 *  - SESSION REPLAY IS OFF (sessionReplaySampleRate: 0). Replay records the
 *    page as rendered, and `mask-user-input` only masks form controls — the
 *    recovery key is plain text in a <code>, private notes in a <div>, a
 *    Google name in the header. Re-enabling replay requires an explicit
 *    decision AND a way to keep those routes out of the recording; lowering
 *    the sample rate is not a fix.
 *  - NO ACCOUNT IDS EVER REACH DATADOG. Nothing calls setUser: the guest id
 *    is a stable per-person identifier and a Google id is the real Google
 *    subject. Only the account KIND ('guest' | 'google') is attached as a
 *    context property, and the SDK's own persistent anonymous id is
 *    disabled (trackAnonymousUser: false).
 *  - NO INTERACTION NAMES. Click tracking records the target element's text,
 *    which on this site can be a car model, a shop name or a part
 *    description — user content. Click analytics are not worth that.
 *  - RECORD IDS ARE SCRUBBED OR THE EVENT IS DROPPED. A claim id is a
 *    per-person identifier. The RUM SDK's `beforeSend` may only change a
 *    fixed list of fields (it hands over a copy and writes just those back
 *    — see Datadog's `limitModification`), so this module scrubs exactly
 *    those fields in place and then checks the whole event again: if a claim
 *    id survives anywhere else, the event is discarded instead of sent.
 *    View events cannot be discarded by the SDK; theirs are scrubbed, which
 *    is sufficient because a view only carries the id in its URL/referrer.
 *  - What remains is operational: which ROUTE, status, latency, error kinds.
 *
 * Tags: telemetry, datadog, privacy, rum, logs, scrubbing
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/main.tsx, src/client/context.tsx, src/client/App.tsx,
 *          src/worker/logging.ts (the server-side mirror of these rules),
 *          tests/client/telemetry.test.ts
 */

import type { datadogLogs } from '@datadog/browser-logs'
import type { datadogRum } from '@datadog/browser-rum'

type RumInit = Parameters<typeof datadogRum.init>[0]
type LogsInit = Parameters<typeof datadogLogs.init>[0]
export type RumEvent = Parameters<NonNullable<RumInit['beforeSend']>>[0]
export type LogEvent = Parameters<NonNullable<LogsInit['beforeSend']>>[0]

export const DD_SITE = 'datadoghq.com' as const
export const DD_SERVICE = 'alai-muearai'

/**
 * A claim id is 24 lowercase hex characters (randomHex(12)) — and in this
 * app nothing else is: request ids are UUIDs, asset hashes are mixed-case,
 * Datadog ids are 32 hex. So ANY standalone 24-lowercase-hex token is
 * treated as a claim id wherever it appears, in a clean URL or in free text
 * ("Failed to load resource: /api/claims/<id>", a stack frame, a message).
 * Longer hex runs (a 32-hex session id) are left alone; no lookbehind, so
 * the pattern also loads on older Safari engines.
 */
const HEX_ID = /(^|[^0-9a-zA-Z])([0-9a-f]{24})(?![0-9a-zA-Z])/g
const HEX_ID_ONCE = /(^|[^0-9a-zA-Z])[0-9a-f]{24}(?![0-9a-zA-Z])/
/** The part segment of the targeted endpoint: /api/claims/<id>/parts/<n> */
const API_PART = /\/(api\/claims\/[0-9a-f]{24}\/parts)\/[^/\s?#]+/g
const API_PART_ONCE = /\/api\/claims\/[0-9a-f]{24}\/parts\/[^/\s?#]+/

/**
 * Replace claim ids in a URL (or any text) with a placeholder. The part
 * segment is handled first, while the claim id it follows is still visible.
 * Part numbers ("1932550-EC-C"), request ids and ordinary words are never
 * rewritten.
 */
/**
 * Everything else that must never leave the browser. The recovery key is
 * 32 base32 characters; owners may hold it dashed (8-8-8-8) or not, so any
 * 32+ run of key characters is redacted — over-redacting a long token is
 * harmless here, leaking a key is not. Thai phone numbers: 08x / 0[2-9]x with
 * optional separators (dates never start with 0, so they are untouched).
 * No lookbehind: the patterns must also load on older Safari engines.
 */
const EMAIL = /(^|[^A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g
const PHONE = /(^|[^0-9])((?:\+66|0)[ -]?[2-9][0-9](?:[ -]?[0-9]{3}[ -]?[0-9]{4}|[0-9]{6}))(?![0-9])/g
const KEY = /(^|[^A-Za-z0-9])([A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8}-[A-Za-z0-9]{8})(?![A-Za-z0-9])/g
const KEY_UNGROUPED = /(^|[^A-Za-z0-9])([A-Za-z0-9]{32,})(?![A-Za-z0-9])/g
const URL_QUERY = /(https?:\/\/[^\s?]+)\?[^\s]*/g

export function scrubText(value: string): string {
  return value
    .replace(API_PART, '/$1/:index')
    .replace(HEX_ID, '$1:id')
    .replace(EMAIL, '$1[redacted]')
    .replace(KEY, '$1[redacted]')
    .replace(KEY_UNGROUPED, '$1[redacted]')
    .replace(PHONE, '$1[redacted]')
    .replace(URL_QUERY, '$1?[redacted]')
}

/** True when a text still carries a claim id anywhere. */
export function containsRecordId(value: string): boolean {
  return API_PART_ONCE.test(value) || HEX_ID_ONCE.test(value)
}

type Mutable = Record<string, unknown>

function asRecord(value: unknown): Mutable | null {
  return typeof value === 'object' && value !== null ? (value as Mutable) : null
}

/** In-place scrub of one string field; anything else is left alone. */
function scrubField(holder: Mutable | null, key: string): void {
  const value = holder?.[key]
  if (holder !== null && typeof value === 'string') holder[key] = scrubText(value)
}

/** Copy of a context object with every string scrubbed (depth-capped). */
function scrubContext(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (depth >= 8) return value
  if (Array.isArray(value)) return value.map((item) => scrubContext(item, depth + 1))
  const record = asRecord(value)
  if (record === null) return value
  const out: Mutable = {}
  for (const [key, item] of Object.entries(record)) out[key] = scrubContext(item, depth + 1)
  return out
}

/**
 * RUM `beforeSend`: scrub the modifiable fields IN PLACE (the SDK only
 * writes those back) and return false to drop an event that still carries a
 * claim id somewhere the SDK would not let us change.
 */
export function scrubRumEvent(event: RumEvent): boolean {
  const e = asRecord(event)
  if (e === null) return true
  const view = asRecord(e.view)
  scrubField(view, 'url')
  scrubField(view, 'referrer')
  scrubField(view, 'name')
  const error = asRecord(e.error)
  scrubField(error, 'message')
  scrubField(error, 'stack')
  scrubField(error, 'handling_stack')
  scrubField(error, 'fingerprint')
  scrubField(asRecord(error?.resource), 'url')
  const resource = asRecord(e.resource)
  scrubField(resource, 'url')
  // Defensive: click tracking is off, but this is the one action field that
  // can carry user content (the clicked element's text).
  scrubField(asRecord(asRecord(e.action)?.target), 'name')
  if (e.context !== undefined) e.context = scrubContext(e.context)

  // Safety net for fields the SDK keeps read-only (e.g. a nested http.url).
  if (e.type !== 'view' && containsRecordId(JSON.stringify(e))) return false
  return true
}

/** Browser-logs `beforeSend`: mutate in place, drop anything still identifying. */
export function scrubLogEvent(event: LogEvent): boolean {
  const e = asRecord(event)
  if (e === null) return true
  scrubField(e, 'message')
  const error = asRecord(e.error)
  scrubField(error, 'message')
  scrubField(error, 'stack')
  scrubField(error, 'fingerprint')
  scrubField(asRecord(e.http), 'url')
  if (e.context !== undefined) e.context = scrubContext(e.context)
  return !containsRecordId(JSON.stringify(e))
}

export interface TelemetryCredentials {
  applicationId: string
  clientToken: string
}

/** The full RUM init configuration. No replay, no click names, no anonymous id. */
export function buildRumConfig(dd: TelemetryCredentials, env: string): RumInit {
  return {
    applicationId: dd.applicationId,
    clientToken: dd.clientToken,
    site: DD_SITE,
    service: DD_SERVICE,
    env,
    // Every session is measured for performance…
    sessionSampleRate: 100,
    // …and NONE is recorded as a replay (see the header).
    sessionReplaySampleRate: 0,
    // Kept so a future, deliberate re-enable starts from the safest level.
    defaultPrivacyLevel: 'mask-user-input',
    trackResources: true,
    trackLongTasks: true,
    // Click targets carry user content on this site — not collected.
    trackUserInteractions: false,
    // No cross-visit anonymous identifier.
    trackAnonymousUser: false,
    beforeSend: scrubRumEvent,
  }
}

/** The full browser-logs init configuration. */
export function buildLogsConfig(dd: TelemetryCredentials, env: string): LogsInit {
  return {
    clientToken: dd.clientToken,
    site: DD_SITE,
    service: DD_SERVICE,
    env,
    sessionSampleRate: 100,
    trackAnonymousUser: false,
    // Uncaught exceptions and failed network requests become browser logs;
    // each one is scrubbed of record ids before it leaves the browser.
    forwardErrorsToLogs: true,
    beforeSend: scrubLogEvent,
  }
}
