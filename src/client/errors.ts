/**
 * Error language: what a failed request says on screen, in the UI language.
 *
 * The worker answers every error as `{ error: { code, message } }` with an
 * ENGLISH message. Until now that English line was shown verbatim even in
 * Thai mode, and the client's own network failure was one fixed mixed-language
 * sentence. `messageFor(error, lang)` is the one place that turns an error
 * into display text:
 *
 *  - an ApiError (anything with a string `code`) whose code is KNOWN here
 *    gets a Thai / English presentation string — never the server's English;
 *  - an unknown code keeps the server message verbatim (it is all we have,
 *    and inventing copy for an error we do not understand would mislead);
 *  - the client's own network / bad-response errors are per language;
 *  - a plain Error keeps its message; a string is passed through (callers
 *    build theirs with `t(...)`) — except the one legacy fixed network
 *    sentence, which older callers still hand over as text and which is
 *    recognised here so it too follows the UI language.
 *
 * The codes are the ones the worker actually throws (src/worker/**, `new
 * HttpError(status, "code", …)`). `account_mismatch` does not exist yet and
 * is deliberately absent: add it here the day the worker starts sending it.
 *
 * Tags: errors, i18n, api, copy
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts (ApiError, request), src/client/components/ErrorBanner.tsx,
 *   src/client/pages/ClaimDetailPage.tsx, src/client/pages/NewClaimPage.tsx,
 *   src/client/pages/SignInPage.tsx, src/worker/http.ts (HttpError)

 */

import type { Lang } from './types'

/** Bilingual presentation copy for one known error code. */
type Copy = { th: string; en: string }

/**
 * The fixed network sentence the client used to build its own errors with.
 * Kept only so that a caller which stored `error.message` as text is still
 * recognised at display time; `api.ts` still uses it as the Error message.
 */
export const LEGACY_NETWORK_MESSAGE =
  'ไม่สามารถติดต่อเซิร์ฟเวอร์ได้ (API unavailable — please try again later)'

const copy = (th: string, en: string): Copy => ({ th, en })

/** Known codes → presentation copy. Keys are the worker's exact codes. */
const KNOWN: ReadonlyMap<string, Copy> = new Map<string, Copy>([
  // ---- session and request legitimacy -----------------------------------
  ['unauthorized', copy('เซสชันหมดอายุ โปรดเข้าสู่ระบบอีกครั้ง', 'Your sign-in has expired — please sign in again')],
  ['forbidden', copy('คุณไม่มีสิทธิ์ทำรายการนี้', 'You are not allowed to do that')],
  ['csrf_failed', copy('คำขอถูกปฏิเสธเพราะการตรวจสอบความปลอดภัย โปรดโหลดหน้าใหม่แล้วลองอีกครั้ง', 'The request failed a security check — reload the page and try again')],
  ['origin_failed', copy('คำขอไม่ได้มาจากเว็บไซต์นี้ จึงถูกปฏิเสธ', 'The request did not come from this site, so it was refused')],
  ['rate_limited', copy('พยายามบ่อยเกินไป โปรดรอสักครู่แล้วลองใหม่', 'Too many attempts — wait a moment and try again')],
  ['stale_claim', copy('เคลมนี้ถูกแก้ไขจากที่อื่นหลังจากที่คุณเปิดหน้านี้ โปรดโหลดเคลมใหม่ก่อนบันทึก', 'This claim was changed elsewhere after you opened it — reload the claim before saving')],
  ['account_mismatch', copy(
    'บัญชีที่ลงชื่อเข้าใช้เปลี่ยนจากแท็บอื่น — โหลดหน้าใหม่เพื่อดูเคลมของบัญชีนั้น',
    'The signed-in account changed in another tab — reload the page to see that account\'s claims.',
  )],
  ['not_found', copy('ไม่พบรายการนี้ อาจถูกลบไปแล้ว', 'Not found — it may have been deleted')],

  // ---- guest accounts ------------------------------------------------------
  ['invalid_recovery_key', copy('รหัสกู้คืนไม่ถูกต้อง โปรดตรวจสอบแล้วลองอีกครั้ง', 'That recovery key is not valid — check it and try again')],
  ['captcha_failed', copy('การตรวจสอบว่าคุณเป็นมนุษย์ไม่ผ่าน โปรดลองอีกครั้ง', 'The human check did not pass — please try again')],
  ['captcha_unavailable', copy('ระบบตรวจสอบมนุษย์ใช้งานไม่ได้ชั่วคราว โปรดลองใหม่ภายหลัง', 'The human check is unavailable right now — try again later')],
  ['captcha_not_configured', copy('การเข้าสู่ระบบแบบผู้เยี่ยมชมยังไม่พร้อมใช้งานบนเซิร์ฟเวอร์นี้', 'Guest sign-in is not set up on this server')],
  ['invalid_captcha', copy('ไม่ได้รับการยืนยันว่าคุณเป็นมนุษย์ โปรดลองอีกครั้ง', 'The human check is missing or invalid — try again')],
  ['missing_captcha', copy('ไม่ได้รับการยืนยันว่าคุณเป็นมนุษย์ โปรดลองอีกครั้ง', 'The human check is missing or invalid — try again')],

  // ---- request body / validation used by the claim form -------------------
  ['invalid_body', copy('ข้อมูลที่ส่งไม่ถูกต้อง โปรดตรวจสอบแล้วลองอีกครั้ง', 'The submitted data is not valid — check it and try again')],
  ['invalid_json', copy('ข้อมูลที่ส่งไม่ถูกต้อง โปรดตรวจสอบแล้วลองอีกครั้ง', 'The submitted data is not valid — check it and try again')],
  ['missing_field', copy('ยังกรอกข้อมูลที่จำเป็นไม่ครบ', 'Some required fields are still empty')],
  ['field_too_long', copy('ข้อความในบางช่องยาวเกินไป', 'Some text is too long')],
  ['conflicting_field', copy('กรอกข้อมูลซ้ำซ้อนในสองช่องที่ใช้แทนกัน โปรดเลือกอย่างใดอย่างหนึ่ง', 'Two fields that stand in for each other are both filled — use just one')],
  ['invalid_date', copy('วันที่ไม่ถูกต้อง โปรดตรวจสอบอีกครั้ง', 'A date is not valid — check it again')],
  ['too_many_parts', copy('ใส่อะไหล่ได้ไม่เกิน 20 รายการต่อเคลม', 'A claim can hold at most 20 parts')],
  ['payload_too_large', copy('ข้อมูลมีขนาดใหญ่เกินไป', 'The data is too large to send')],

  // ---- the client's own errors (src/client/api.ts) ------------------------
  ['network_error', copy('ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง', 'Could not reach the server — check your connection and try again')],
  ['bad_response', copy('เซิร์ฟเวอร์ตอบกลับมาไม่ถูกต้อง โปรดลองอีกครั้ง', 'The server sent an unexpected answer — try again')],
])

/** A value that is not on one of the reference lists (model / reason / part / province). */
const OFF_LIST = copy('มีค่าที่ไม่อยู่ในรายการให้เลือก โปรดโหลดหน้าใหม่แล้วเลือกใหม่', 'A value is not on the list — reload the page and pick again')
/** Any other `captcha_*` the worker may add: honest without pretending to know it. */
const CAPTCHA_OTHER = copy('การตรวจสอบว่าคุณเป็นมนุษย์ไม่สำเร็จ โปรดลองอีกครั้ง', 'The human check did not succeed — please try again')

/** The copy for a known code, or null when the code is unknown. */
export function copyFor(code: string): Copy | null {
  const hit = KNOWN.get(code) ?? null
  if (hit !== null) return hit
  if (/^invalid_(model|reason|part|province)$/.test(code)) return OFF_LIST
  if (/^captcha_/.test(code)) return CAPTCHA_OTHER
  return null
}

/** True for an Error that carries a string `code` (the client's ApiError). */
export function hasErrorCode(error: unknown): error is Error & { code: string } {
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'string'
}

/**
 * The text to show for `error` in `lang`. `fallback` is used when the error
 * carries no message at all (not an Error, or an empty message).
 */
export function messageFor(error: unknown, lang: Lang, fallback = ''): string {
  if (typeof error === 'string') {
    if (error.trim() === '') return fallback
    // The one legacy fixed sentence: a network failure stored as text.
    if (error.trim() === LEGACY_NETWORK_MESSAGE) return KNOWN.get('network_error')![lang]
    return error
  }
  if (hasErrorCode(error)) {
    const known = copyFor(error.code)
    if (known !== null) return known[lang]
    // Unknown code: the server's message is all we have — shown verbatim.
    return error.message.trim() !== '' ? error.message : fallback
  }
  if (error instanceof Error) return error.message.trim() !== '' ? error.message : fallback
  // A primitive thrown by someone (a number, a boolean) is shown as text;
  // a plain object carries nothing readable — never "[object Object]".
  if (error === null || error === undefined || typeof error === 'object') return fallback
  const text = String(error).trim()
  return text !== '' ? text : fallback
}

/** What a page keeps for a failed request: the error itself and per-language fallback copy. */
export interface KeptError {
  error: unknown
  fallback: Copy
}

export function keepError(error: unknown, fallback: Copy): KeptError {
  return { error, fallback }
}

/**
 * The text to show NOW, in the UI language. Pages keep `KeptError` (or a
 * plain validation string) in state and call this while rendering, so a
 * language switch re-translates an error that is already on screen instead
 * of leaving it in the old language.
 */
export function errorText(kept: KeptError | string | null | undefined, lang: Lang): string | null {
  if (kept === null || kept === undefined) return null
  if (typeof kept === 'string') return kept
  return messageFor(kept.error, lang, lang === 'th' ? kept.fallback.th : kept.fallback.en)
}
