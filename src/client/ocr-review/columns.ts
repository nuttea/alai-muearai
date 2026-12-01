/**
 * Table-column mapping for the OCR review parser.
 *
 * Parts-shipping tables (the dominant import source — see docs/ocr.md
 * "Validation") repeat the same columns: part number, description,
 * shipped/requested quantity, shipment status, price, tracking/shipment
 * numbers, and date columns. The old token-level parser merged the whole
 * visual row into one text and leaked table scaffold into saved fields
 * ("BACKLIGHT … RC 0/1 Processing TH81,497.80" as a partDescription).
 *
 * Two independent layers keep prices/tracking/quantities/status values out
 * of the saved sku/description fields:
 *
 * 1. HEADER-BOUNDARY COLUMN MAP — a group whose lines match >= 2 distinct
 *    known header labels defines the column layout; every body line is then
 *    classified purely by BOX POSITION (its horizontal center against the
 *    header boxes' midpoint boundaries, nearest header center as fallback).
 *    Lines over excluded columns (qty / status / price / tracking / date)
 *    never reach saved fields; date text still flows to the suggestion path
 *    via the full row text (dates are display-only suggestions either way).
 * 2. FAIL-SAFE TOKEN GUARDS — currency-prefixed prices ("THB1,497.80", the
 *    sample's recognizer even drops the B: "TH81,497.80"), bare
 *    grouped/decimal amounts, "0/1"-style quantity ratios and a tight
 *    shipment-status lexicon are rejected from saved fields ALWAYS, with or
 *    without a detected header. Unresolved ambiguity therefore can never
 *    auto-place a price into a saved field (approved requirement: prices and
 *    tracking numbers are not collected) — the row still goes to review,
 *    where the user can type anything by hand. Dropping a token only costs
 *    a retyped word; a stored price/tracking leak cannot be undone.
 *
 * Tags: ocr-review, parser, columns, privacy, thai-locale
 * Model: glm-5.3-flash
 * Related: src/client/ocr-review/parse.ts, src/client/ocr-review/dateHits.ts,
 *          src/client/ocr-review/skuGuard.ts,
 *          tests/client/ocr-review/sampleLines.test.ts
 */

import type { EngineRect } from './types'

/** Semantic kinds a table column can have. */
export type ColumnKind =
  | 'sku'
  | 'description'
  | 'qty' // shipped/requested — table scaffold, never saved
  | 'status' // shipment status — never saved
  | 'price' // THB price — NEVER saved (approved: no price collection)
  | 'tracking' // tracking/shipment numbers — NEVER saved (privacy)
  | 'date' // date columns — suggestions only, never saved text
  | 'other'

/** One detected column: kind + header box x-interval (image px). */
export interface ColumnSpec {
  kind: ColumnKind
  left: number
  right: number
}

/** Structural line input (mirrors EngineLine; keeps this module decoupled). */
export interface ColumnLineInput {
  text: string
  box: EngineRect | null
}

/* ---------------------------------------------------------------------------
 * Normalization shared with the parser
 * ------------------------------------------------------------------------- */

/** Lowercase, punctuation-stripped form used for header/label matching. */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s\-/,.()_|]/g, '')
}

/** Lowercase, edge-punctuation-trimmed token form (estimate/status lexicons). */
export function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[^0-9a-z\u0E00-\u0E7F]+|[^0-9a-z\u0E00-\u0E7F]+$/g, '')
}

/* ---------------------------------------------------------------------------
 * Header detection — which group is the table header, and where are the
 * columns?
 * ------------------------------------------------------------------------- */

/**
 * Known header labels per column kind, checked IN ORDER against the
 * normalized header line text (first match wins). Order matters: "Part
 * Description" contains both the bare "part" label and a description word,
 * so description must be tested first; "Shipment Status" must hit status
 * before the shipment-number pattern; date before quantity so "Shipped
 * Date" never becomes a qty column. Recognizer slips are tolerated loosely
 * ("Desoription" in the real sample still matches /des[a-z]*(rip|ipt)/).
 * Patterns are deliberately table-header-specific — body cells never reach
 * this code path with box-position classification doing the real work.
 */
const HEADER_PATTERNS: ReadonlyArray<readonly [ColumnKind, RegExp]> = [
  ['tracking', /tracking|shipmentnumber|เลขพัสดุ|เลขติดตาม|หมายเลขพัสดุ/],
  ['status', /status|สถานะ/],
  ['date', /date|วันที่/],
  ['qty', /requested|qty|quantity|จำนวน(?!เงิน)/],
  ['price', /price|ราคา|ยอดเงิน/],
  ['description', /des[a-z]*(rip|ipt)|desc|รายการ|คำอธิบาย|รายละเอียด/],
  ['sku', /part|sku|รหัส|item/],
]

function matchHeaderKind(text: string): ColumnKind | null {
  const norm = normalizeForMatch(text)
  if (norm === '') return null
  for (const [kind, re] of HEADER_PATTERNS) {
    if (re.test(norm)) return kind
  }
  return null
}

/**
 * Detect the column layout from a candidate header group's lines. Requires
 * >= 2 matched lines AND >= 2 distinct kinds — a single stray label word
 * ("ราคาถูก" in a description) can never fabricate a map. Adjacent
 * same-kind headers merge into one interval ("Tracking Number" +
 * "Shipment Number", "Shipped Date" + "Delivery Date" in the sample).
 * Returns null when the group is not a recognizable header.
 */
export function detectHeaderColumns(lines: ColumnLineInput[]): ColumnSpec[] | null {
  const matched: Array<{ kind: ColumnKind; box: EngineRect }> = []
  const kinds = new Set<ColumnKind>()
  for (const line of lines) {
    if (line.box === null) continue
    const kind = matchHeaderKind(line.text)
    if (kind === null) continue
    matched.push({ kind, box: line.box })
    kinds.add(kind)
  }
  if (matched.length < 2 || kinds.size < 2) return null

  const sorted = [...matched].sort((a, b) => a.box.left - b.box.left)
  const columns: ColumnSpec[] = []
  for (const m of sorted) {
    const last = columns[columns.length - 1]
    if (last && last.kind === m.kind) {
      last.left = Math.min(last.left, m.box.left)
      last.right = Math.max(last.right, m.box.right)
    } else {
      columns.push({ kind: m.kind, left: m.box.left, right: m.box.right })
    }
  }
  return columns
}

/**
 * Column kind for one body line, by BOX POSITION ONLY (never its text, so a
 * description mentioning "วันที่" keeps its own column). The line's
 * horizontal center is looked up against midpoint boundaries between
 * adjacent header intervals; badly overlapping headers fall back to the
 * nearest header center. Returns null only when the map is empty.
 */
export function classifyLineColumn(box: EngineRect, columns: ColumnSpec[]): ColumnKind | null {
  if (columns.length === 0) return null
  const center = (box.left + box.right) / 2
  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i]!
    const start =
      i === 0 ? Number.NEGATIVE_INFINITY : (columns[i - 1]!.right + col.left) / 2
    const end =
      i === columns.length - 1
        ? Number.POSITIVE_INFINITY
        : (col.right + columns[i + 1]!.left) / 2
    if (center >= start && center < end) return col.kind
  }
  // Inverted boundaries from overlapping headers — nearest header center.
  let best = columns[0]!
  let bestDist = Math.abs((best.left + best.right) / 2 - center)
  for (let i = 1; i < columns.length; i += 1) {
    const col = columns[i]!
    const d = Math.abs((col.left + col.right) / 2 - center)
    if (d < bestDist) {
      best = col
      bestDist = d
    }
  }
  return best.kind
}

/** Columns whose contents NEVER reach the saved sku/description fields.
 *  Date-column text is not lost: the parser extracts date suggestions from
 *  the full row text before partitioning. */
const EXCLUDED_KINDS: ReadonlySet<ColumnKind> = new Set([
  'qty',
  'status',
  'price',
  'tracking',
  'date',
])

export function isExcludedColumnKind(kind: ColumnKind | null): boolean {
  return kind !== null && EXCLUDED_KINDS.has(kind)
}

/* ---------------------------------------------------------------------------
 * Fail-safe token guards — independent of any header map
 * ------------------------------------------------------------------------- */

/** Currency-prefixed amount: THB1,497.80 / TH8200000 / ฿1,250.00. */
const PRICE_PREFIXED_RE = /^(?:thb?|฿)\s*[\d.,]+$/i

/** Bare grouped/decimal amount: 1,497.80 / 20,000 / 445.79. */
const PRICE_AMOUNT_RE = /^(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d{1,2})$/

/** Shipped/requested quantity cell: 0/1, 0 / 2. */
const QTY_RATIO_RE = /^\d+\s*\/\s*\d+$/

/**
 * True for tokens that are price or quantity VALUES. Applied ALWAYS — with
 * or without a detected header — so an unresolved column layout can never
 * auto-place a price into a saved field. Deliberately not smarter: a part
 * number that starts with "THB…" is dropped too, and the reviewer can
 * re-type it — the reverse leak is not recoverable.
 */
export function isPriceOrQtyToken(token: string): boolean {
  const t = token.trim()
  if (t === '') return false
  return PRICE_PREFIXED_RE.test(t) || PRICE_AMOUNT_RE.test(t) || QTY_RATIO_RE.test(t)
}

/* ---
 * Currency-label context (review regression: headerless "THB 2000000
 * กันชน" turned the bare digits into a numeric partSku). When the OCR
 * splits the currency prefix from the amount into separate tokens
 * ("THB" + "2000000"), neither half matches isPriceOrQtyToken alone —
 * the glue-prefix regex needs "THB2000000" in ONE token and the amount
 * regex needs a comma grouping. These helpers close that gap.
 * ---------------------------------------------------------------- */

/** Standalone currency labels: "THB 2000000", "2000000 THB", "฿ 4500".
 *  Deliberately tight — THB/TH/฿/baht only (the sample recognizer's "TH8…"
 *  is the GLUED form isPriceOrQtyToken already catches). */
const CURRENCY_LABELS: ReadonlySet<string> = new Set(['thb', 'th', 'baht', 'บาท'])

/** True when the token is a bare currency label ("THB"). */
export function isCurrencyLabelToken(token: string): boolean {
  return CURRENCY_LABELS.has(normalizeToken(token))
}

/** Plain integer/simple decimal: 2000000, 4500, 1299.90. */
const BARE_NUMBER_RE = /^\d+(?:[.,]\d+)?$/

/**
 * True when tokens[i] is a bare number a currency label points at —
 * "THB" + "2000000" in either order. Such a number is the VALUE of a
 * price cell, never a part SKU.
 */
export function isCurrencyContextPrice(tokens: readonly string[], i: number): boolean {
  if (i < 0 || i >= tokens.length) return false
  const t = tokens[i].trim()
  if (!BARE_NUMBER_RE.test(t)) return false
  return (
    (i > 0 && isCurrencyLabelToken(tokens[i - 1])) ||
    (i + 1 < tokens.length && isCurrencyLabelToken(tokens[i + 1]))
  )
}

/**
 * Tight single-token shipment-status lexicon. Deliberately NARROW: words
 * that occur inside real part names or prose ("transit" in "Ford Transit",
 * "ordered"/"received") are excluded on purpose. These values describe the
 * shipment, not the part, and are never saved.
 */
const STATUS_TOKENS: ReadonlySet<string> = new Set([
  'processing', 'pending', 'shipped', 'delivered', 'cancelled', 'canceled',
  'completed', 'preparing', 'packing',
  'กำลังดำเนินการ', 'กำลังจัดส่ง', 'กำลังเตรียม', 'จัดส่งแล้ว',
  'รอดำเนินการ', 'รอจัดส่ง', 'รอส่ง', 'สำเร็จ', 'เสร็จสิ้น', 'ยกเลิก',
  'ได้รับแล้ว', 'อยู่ระหว่างจัดส่ง', 'อยู่ระหว่างดำเนินการ',
])

/** True when the token is a shipment-status cell value. */
export function isStatusToken(token: string): boolean {
  return STATUS_TOKENS.has(normalizeToken(token))
}

/** True when a group's whole saved text is just a status cell value — a
 *  headerless bare status line is table scaffold, not a part row. */
export function isStatusLineText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '' || /\s/.test(trimmed)) return false
  return isStatusToken(trimmed)
}
