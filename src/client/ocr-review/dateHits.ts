/**
 * Date extraction from raw OCR line text.
 *
 * Handles the formats Thai repair-shop documents actually use:
 * - ISO-ish `2025-03-15` / `2025/03/15`
 * - Day-first `15/03/2025`, `15.03.68` (day/month/year assumed — Thai layout)
 * - Thai month names `15 มี.ค. 2568`, `15 มีนาคม 2568`
 * - English months `15 Mar 2025`, `March 15, 2025` (month names only — a
 *   preceding label word like "ordered" can never be consumed as a month)
 * - Buddhist Era years (> 2400) convert to Gregorian by −543 (2568 → 2025)
 *
 * ESTIMATES: when estimate markers (ประมาณ, คาด, est., expected, scheduled,
 * ~, …) appear in the 32 chars before or the 24 chars after the match, the
 * hit is flagged `estimated: true`. The wide after-window catches suffix
 * labels ("15/03/2025 (Estimated)") and estimate labels wrapped onto the
 * same visual row ("17 Nov 2026 Estimated").
 *
 * Estimated, unparseable, and unclear-role dates NEVER reach claim actuals —
 * in fact NO OCR-derived date ever reaches the actual fields: parse.ts keeps
 * orderedDate/arrivedDate empty for every OCR row and the review UI carries
 * all hits as transient, display-only suggestions the user must transcribe.
 *
 * Tags: ocr-review, dates, thai-locale, parsing
 * Model: glm-5.3-flash
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/types.ts
 */

export type OcrDateKind = 'ordered' | 'arrived' | 'unknown'

export interface RawDateHit {
  /** `yyyy-mm-dd` when parseable, else null. */
  iso: string | null
  /** Matched text exactly as recognized. */
  rawText: string
  /** Ordered/arrived when keyword-classified; else 'unknown'. */
  kind: OcrDateKind
  /** Document marks this as an estimate (ประมาณ / est. / scheduled / ~ …). */
  estimated: boolean
}

const BE_OFFSET = 543
/** Gregorian validity window, mirroring the worker (>= 2008). */
const MIN_YEAR = 2008
const MAX_YEAR = 2100

const THAI_MONTHS: Array<[string, number]> = [
  ['ม.ค.', 1], ['มกราคม', 1],
  ['ก.พ.', 2], ['กุมภาพันธ์', 2],
  ['มี.ค.', 3], ['มีนาคม', 3],
  ['เม.ย.', 4], ['เมษายน', 4],
  ['พ.ค.', 5], ['พฤษภาคม', 5],
  ['มิ.ย.', 6], ['มิถุนายน', 6],
  ['ก.ค.', 7], ['กรกฎาคม', 7],
  ['ส.ค.', 8], ['สิงหาคม', 8],
  ['ก.ย.', 9], ['กันยายน', 9],
  ['ต.ค.', 10], ['ตุลาคม', 10],
  ['พ.ย.', 11], ['พฤศจิกายน', 11],
  ['ธ.ค.', 12], ['ธันวาคม', 12],
]

const EN_MONTHS: Array<[string, number]> = [
  ['jan', 1], ['feb', 2], ['mar', 3], ['apr', 4], ['may', 5], ['jun', 6],
  ['jul', 7], ['aug', 8], ['sep', 9], ['oct', 10], ['nov', 11], ['dec', 12],
]

/** Month-name alternation for the EN rule — longest first, full + short.
 *  Restricting to real month names stops label words ("ordered 15 …",
 *  "shipped 5 …") from matching as the month and swallowing the date. */
const EN_MONTH_NAMES: string[] = [
  'january', 'february', 'september', 'november', 'december',
  'febr', 'march', 'april', 'june', 'july', 'august', 'october',
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]

const ESTIMATE_MARKERS = ['ประมาณ', 'โดยประมาณ', 'คาด', 'กำหนด', '~', '≈']
/** Latin estimate markers, matched with a leading word boundary so 'eta'
 *  never fires inside "retail" / "detail" etc. */
// 'esti' is a PREFIX marker: the reader garbles the label on real Tesla
// claim rows ("(Estimstd)", "(Estiited)"), and a missed estimate flag is the
// one error this module refuses to make — over-flagging only sharpens a
// display-only hint. It cannot fire inside a word ("latest"): every marker
// needs a non-letter boundary in front.
const ESTIMATE_WORD_MARKERS = ['est.', 'esti', 'estimate', 'expected', 'eta', 'scheduled', 'schedule']

/** Lowercase, punctuation-trimmed estimate marker tokens. The parser uses
 *  this to scrub estimate labels ("(Estimated)", "est.", "ประมาณ") out of
 *  descriptions so wrapped estimate text never pollutes a part's name. */
export const ESTIMATE_MARKER_TOKENS: ReadonlySet<string> = new Set(
  [...ESTIMATE_MARKERS, ...ESTIMATE_WORD_MARKERS]
    .map((m) => m.toLowerCase().replace(/^[^0-9a-z\u0E00-\u0E7F]+|[^0-9a-z\u0E00-\u0E7F]+$/g, ''))
    .filter((m) => m !== ''),
)
const ORDERED_MARKERS = ['สั่ง', 'order']
const ARRIVED_MARKERS = ['มาถึง', 'ได้ของ', 'รับของ', 'ถึงแล้ว', 'received', 'arrival', 'arrived', 'delivered', 'delivery']

/** Context window widths (chars) for marker detection around a match. */
const BEFORE_WINDOW = 32
const AFTER_WINDOW = 24

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isValidYMD(year: number, month: number, day: number): boolean {
  if (year < MIN_YEAR || year > MAX_YEAR) return false
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const ms = Date.UTC(year, month - 1, day)
  return new Date(ms).toISOString().slice(0, 10) === `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatYMD(year: number, month: number, day: number): string | null {
  if (!isValidYMD(year, month, day)) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Buddhist Era years (> 2400) → Gregorian. */
function toGregorianYear(year: number): number {
  return year > 2400 ? year - BE_OFFSET : year
}

/** 2-digit year: 43..99 → BE 25xx, else 20xx. */
function expandShortYear(yy: number): number {
  if (yy >= 43 && yy <= 99) return 2500 + yy - BE_OFFSET
  return 2000 + yy
}

function hasMarker(text: string, markers: string[], wordMarkers: string[]): boolean {
  const lower = text.toLowerCase()
  if (markers.some((m) => lower.includes(m))) return true
  return wordMarkers.some((m) =>
    // Reviewed false positive in the security scan: `m` comes from a fixed
    // internal marker list and is escaped — never from user or OCR text.
    new RegExp(`(^|[^a-z])${escapeRegExp(m)}`, 'i').test(lower), // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  )
}

/**
 * Classify a date hit from the text IMMEDIATELY BEFORE it (label-first
 * layout: "วันที่สั่ง 15/03/2025", "มาถึง 20/03/68"). Text after the date is
 * ignored on purpose — the label belonging to the NEXT date must not leak
 * backwards. No keyword → 'unknown'; the parser never guesses a role.
 */
function classifyKind(contextBefore: string): OcrDateKind {
  const lower = contextBefore.toLowerCase()
  const orderedAt = Math.max(...ORDERED_MARKERS.map((m) => lower.lastIndexOf(m)))
  const arrivedAt = Math.max(...ARRIVED_MARKERS.map((m) => lower.lastIndexOf(m)))
  if (orderedAt < 0 && arrivedAt < 0) return 'unknown'
  if (arrivedAt < 0) return 'ordered'
  if (orderedAt < 0) return 'arrived'
  return orderedAt > arrivedAt ? 'ordered' : 'arrived'
}

interface MatchRule {
  regex: RegExp
  /** Build (iso, matchedText) from the regex match; null = unparseable. */
  build: (m: RegExpExecArray) => { year: number; month: number; day: number } | null
  /**
   * True when the regex captures a LEFT-BOUNDARY character in group 1
   * before the day (the EN day-first alternative) — the mid-number guard
   * must then measure at the day itself (m.index + m[1].length), not at
   * the boundary. Only the boundary-capturing rule sets this; every other
   * rule's m[2] is a date component, not a boundary.
   */
  boundaryCaptured?: boolean
}

const RULES: MatchRule[] = [
  // 2025-03-15 / 2025/03/15 / 2025.03.15  (year first)
  {
    regex: /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g,
    build: (m) => ({ year: toGregorianYear(Number(m[1])), month: Number(m[2]), day: Number(m[3]) }),
  },
  // 15/03/2025, 15.03.68, 15-03-25  (day first — Thai document layout)
  {
    regex: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g,
    build: (m) => {
      const yearRaw = Number(m[3])
      return {
        year: toGregorianYear(yearRaw > 99 ? yearRaw : expandShortYear(yearRaw)),
        month: Number(m[2]),
        day: Number(m[1]),
      }
    },
  },
  // 15 มี.ค. 2568 / 15 มีนาคม 2568 (year optional)
  {
    regex: new RegExp(
      String.raw`\b(\d{1,2})\s+(` +
        // Every regex metacharacter in a month name ("มี.ค." has dots) is
        // escaped by the one complete escaper, not dot by dot.
        THAI_MONTHS.map(([name]) => escapeRegExp(name)).join('|') +
        String.raw`)\s*(\d{4})?`,
      'gu',
    ),
    build: (m) => {
      const month = THAI_MONTHS.find(([name]) => name === m[2])?.[1]
      if (month === undefined) return null
      // No year → cannot yield a real date; caller renders it as 'invalid'.
      if (m[3] === undefined) return { year: 0, month, day: Number(m[1]) }
      return { year: toGregorianYear(Number(m[3])), month, day: Number(m[1]) }
    },
  },
  // 15 Mar 2025 / Mar 15, 2025 / March 15 2025 (year optional).
  // Month position only accepts real month names, so label words before a
  // date ("ordered 15 Mar 2025") can never be consumed as the month.
  // The day-first alternative captures its LEFT BOUNDARY character and
  // rejects digits/dot/comma there: a price's decimal tail ("THB29,010.00
  // Dec 1, 2026") must not read as the day "00" + month "Dec" — that
  // leftmost match would overlap and shadow the real date. Captured boundary
  // instead of a lookbehind keeps old Safari engines (pre-16.4) working.
  // The month-first alternative takes a PERIOD where a comma belongs
  // ("Dec 8. 2026"): on a real Tesla Repair Order the browser reads the
  // delivery cell that way, day intact. It still requires whitespace after
  // the month, so a misread day ("Dec.6, 2026" for Dec 8) offers no date at
  // all rather than a wrong one to tap.
  {
    regex: new RegExp(
      String.raw`(^|[^0-9.,])(\d{1,2})\s*(` +
        EN_MONTH_NAMES.join('|') +
        String.raw`)\.?\s*,?\s*(\d{4})?\b|\b(` +
        EN_MONTH_NAMES.join('|') +
        String.raw`)\.?\s+(\d{1,2})\s*[.,]?\s*(\d{4})?\b`,
      'giu',
    ),
    boundaryCaptured: true,
    build: (m) => {
      // Two alternatives: "15 Mar 2025" (day first, boundary in m[1]) or
      // "Mar 15, 2025" (month first).
      const dayFirst = m[2] !== undefined
      const dayStr = dayFirst ? m[2] : m[6]
      const monStr = String(dayFirst ? m[3] : m[5] ?? '').toLowerCase()
      const yearStr = dayFirst ? m[4] : m[7]
      const month = EN_MONTHS.find(([name]) => monStr.startsWith(name))?.[1]
      if (month === undefined || dayStr === undefined) return null
      if (yearStr === undefined) return { year: 0, month, day: Number(dayStr) }
      return { year: toGregorianYear(Number(yearStr)), month, day: Number(dayStr) }
    },
  },
]

/**
 * Extract every date occurrence from one line of text. Overlapping matches
 * are de-duplicated (first rule wins). Hits that match a pattern but carry
 * no year (or fail calendar validation) come back with `iso: null` so the
 * review UI can show them as unusable rather than silently dropping them.
 *
 * Mid-number guard: a candidate whose immediately preceding character is a
 * digit, dot, or comma is a FRACTION TAIL, not a day — e.g. a Tesla Repair
 * Order row "THB29,010.00 Dec 1, 2026 (Estimated)" makes the day-first EN
 * rule match "00 Dec" out of the price's decimal "010.00", which would
 * otherwise (being the leftmost match) shadow the real date "Dec 1, 2026".
 * Skipping without recording the span lets the regex continue to the true
 * date on the same line.
 */
export function extractDateHits(text: string): RawDateHit[] {
  const hits: RawDateHit[] = []
  const spans: Array<[number, number]> = []

  for (const rule of RULES) {
    rule.regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = rule.regex.exec(text)) !== null) {
      const start = m.index
      const end = m.index + m[0].length
      if (spans.some(([s, e]) => start < e && end > s)) continue // overlaps an earlier hit
      // Mid-number guard, measured at the DAY (the EN day-first alternative
      // captures a boundary character before the day, so m.index alone can
      // point one char early): a day whose preceding char is a digit, or a
      // dot/comma directly after a digit, is a fraction tail — e.g.
      // "THB29,010.00 Dec 1, 2026" must not read "00 Dec" as day+month —
      // while "No. 17 Nov 2026" (abbreviation dot) stays a real date.
      const dayOffset = rule.boundaryCaptured === true && m[1] !== undefined ? m[1].length : 0
      const dayStart = start + dayOffset
      const prevChar = dayStart > 0 ? text[dayStart - 1]! : ''
      const prev2 = dayStart > 1 ? text[dayStart - 2]! : ''
      const fractionTail =
        /\d/.test(prevChar) || ((prevChar === '.' || prevChar === ',') && /\d/.test(prev2))
      if (fractionTail) continue // fraction tail, not a day
      const parts = rule.build(m)
      // Role labels live BEFORE the date (label-first layout).
      const before = text.slice(Math.max(0, start - BEFORE_WINDOW), start)
      // Estimate markers may precede OR hug/follow the date
      // ("~15/03", "15/03 ~", "15/03/2025 (Estimated)", "17 Nov 2026
      // Estimated" wrapped onto the same visual row).
      const after = text.slice(end, Math.min(text.length, end + AFTER_WINDOW))
      const iso = parts && parts.year !== 0 ? formatYMD(parts.year, parts.month, parts.day) : null
      hits.push({
        iso,
        rawText: m[0].trim(),
        kind: classifyKind(before),
        estimated:
          hasMarker(before, ESTIMATE_MARKERS, ESTIMATE_WORD_MARKERS) ||
          hasMarker(after, ESTIMATE_MARKERS, ESTIMATE_WORD_MARKERS),
      })
      spans.push([start, end])
    }
  }
  return hits.sort((a, b) => text.indexOf(a.rawText) - text.indexOf(b.rawText))
}
