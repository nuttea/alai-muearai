/**
 * SKU sensitivity guard — mirrors the worker's conservative rejection
 * (src/worker/claims/schema.ts rejectSensitiveSku) on the client, so the
 * review UI can drop identity/shipment-looking tokens BEFORE they are ever
 * stored or suggested, and show a friendly inline error on manual entry.
 *
 * A generic part SKU is NEVER proof of identity or shipment, so anything
 * that looks like a VIN (17+ alphanumerics mixing letters and digits), a
 * UPS tracking number ("1Z…"), or postal/courier tracking (a 10+ digit run)
 * is rejected. ALL separators — spaces, dashes, colons, punctuation — are
 * stripped before the looks-like checks, so grouped formats
 * ("5YJ 3E1 EA7 KF3 17642") and labelled formats ("VIN:5YJ3E1EA7KF317642",
 * "Tracking:123456789012") cannot sneak through.
 *
 * A VIN split across WORD boundaries ("5YJ 3E1 EA7 KF3 17642" as five OCR
 * tokens) — or across SLASH boundaries ("5YJ/ 3E1/ EA7/ KF3/17642", the OCR
 * misreading a laser-etched line break as a slash) — cannot be seen by a
 * single-token check; `sensitiveRunTokens` flags the tokens of consecutive
 * alnum-core runs whose compact join is VIN-shaped or tracking-shaped, so
 * the parser can drop every fragment (and the "VIN:" label token).
 *
 * Conservative: a false rejection beats a stored VIN. Mixed letter+digit is
 * required for the length rule so long single English words in descriptions
 * are not nuked, and pure-digit runs are caught by the tracking rule.
 *
 * Tags: ocr-review, sku, privacy, vin-guard
 * Model: glm-5.3-flash
 * Related: src/worker/claims/schema.ts, src/client/ocr-review/parse.ts,
 *          src/client/components/OcrImportPanel.tsx, src/client/components/ClaimForm.tsx
 */

const VIN_LENGTH = 17
const UPS_PREFIX = '1Z'
const TRACKING_DIGITS = 10

/** Uppercase, separator-stripped form used for the looks-like checks. */
export function compactSku(value: string): string {
  return value.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
}

function isVinShaped(compact: string): boolean {
  if (compact.length < VIN_LENGTH) return false
  // A VIN always mixes letters and digits; requiring both keeps long single
  // words (all-letter) out of the false-positive zone.
  return /[A-Z]/.test(compact) && /\d/.test(compact)
}

/**
 * True when the value looks like a VIN (standalone, labelled, or grouped),
 * a UPS tracking number, or carries a 10+ digit tracking run. Conservative:
 * even VIN-length strings with I/O/Q (which real VINs exclude) are rejected.
 */
export function looksSensitiveSku(value: string): boolean {
  const compact = compactSku(value)
  if (compact.length === 0) return false
  if (isVinShaped(compact)) return true
  if (compact.startsWith(UPS_PREFIX)) return true
  if (new RegExp(`\\d{${TRACKING_DIGITS},}`).test(compact)) return true
  return false
}

/**
 * An OCR fragment that can join a cross-token identifier run: any token
 * whose non-alphanumeric characters STRIP OUT to pure letters/digits. This
 * tolerates the punctuation OCR leaves glued to a fragment — the trailing
 * slash of a laser-etched VIN ("5YJ/", "KF3/17642"), a label colon
 * ("VIN:") — while Thai words (no alnum core) still break runs.
 */
function isRunCandidate(token: string): boolean {
  return /^[0-9A-Za-z]+$/.test(compactSku(token))
}

/**
 * Dash-delimited part-number shape (Tesla "1932384-00-B", "2038284-00-E",
 * and generic "123456-78-9A" style). Such a token is an IDENTIFIED part
 * number, not an identifier fragment: letting it join a cross-token run
 * made acronym-heavy part descriptions compact to exactly a VIN-shaped
 * blob ("1932384-00-B FRT FASCIA LWR ASSYL BASE" -> 30 chars) and nuked
 * the real SKU with the whole row. A token matching this shape ends the
 * run scan instead of joining it; the per-token guard still applies, and
 * genuine fragmented VINs (no dashes) continue to form their own runs.
 */
const PART_NUMBER_TOKEN_RE = /^\d{5,8}-[0-9A-Z]{1,4}-[0-9A-Z]{1,4}$/i

function isPartNumberToken(token: string): boolean {
  return PART_NUMBER_TOKEN_RE.test(token.trim())
}

/**
 * Indices of tokens that belong to a sensitive cross-token run: consecutive
 * run-candidate tokens whose compact join is VIN-shaped (17+ mixed
 * alphanumerics) or carries a 10+ digit run. The parser uses this so a VIN
 * fragmented by OCR spaces ("5YJ 3E1 EA7 KF3 17642") or slashes
 * ("VIN: 5YJ/ 3E1/ EA7/ KF3/17642") cannot be smuggled in
 * fragment-by-fragment as SKU or description.
 *
 * Two guards keep ordinary English prose out of the blast radius (review
 * finding: "ABC123 Front bumper assembly" used to lose its whole
 * description because the joined prose inflates to a VIN-shaped string):
 * - SPREAD — a real fragmented identifier scatters digits across >= 2
 *   fragments, while prose digits live in the one token that names the part
 *   number ("ABC123"); a run whose digits are all in a single token is left
 *   to the per-token guard (which still drops a full VIN/tracking value).
 *   An EXACT 17-character join is the one exception — that is a whole VIN,
 *   regardless of how its digits are distributed.
 * - LENGTH — a genuine identifier + its glued label compacts to <= 30
 *   characters; prose inflates far beyond that, so a long letter+digit
 *   sentence that merely happens to contain two digit-bearing words is not
 *   flagged.
 */
export function sensitiveRunTokens(tokens: string[]): Set<number> {
  const flagged = new Set<number>()
  let start = 0
  while (start < tokens.length) {
    if (!isRunCandidate(tokens[start]) || isPartNumberToken(tokens[start])) {
      // Not a fragment candidate — or an identified part number, which
      // BREAKS the run instead of joining it (see PART_NUMBER_TOKEN_RE).
      start += 1
      continue
    }
    let end = start
    while (end < tokens.length && isRunCandidate(tokens[end])) end += 1
    const joined = compactSku(tokens.slice(start, end).join(''))
    let digitBearing = 0
    for (let i = start; i < end; i += 1) {
      if (/\d/.test(compactSku(tokens[i]))) digitBearing += 1
    }
    const vinRun =
      isVinShaped(joined) &&
      (digitBearing >= 2 ? joined.length <= 30 : joined.length === VIN_LENGTH)
    const trackingRun =
      digitBearing >= 2 && new RegExp(`\\d{${TRACKING_DIGITS},}`).test(joined)
    if (vinRun || trackingRun) {
      for (let i = start; i < end; i += 1) flagged.add(i)
    }
    start = end
  }
  return flagged
}
