/**
 * Local parser: raw positioned OCR lines → reviewable part rows.
 *
 * Runs entirely on-device against the pipeline's raw output
 * ({ text, confidence, box, row } lines). Grouping, table-row detection,
 * date/SKU/description extraction and meta-part matching all happen here —
 * the pipeline stays a dumb recognizer.
 *
 * Safety rules (enforced here AND by the review UI):
 * - NO OCR-derived date ever lands in a row's actual orderedDate/arrivedDate.
 *   Every date hit — estimated or not, labelled or not — becomes a transient
 *   display-only suggestion; the user transcribes confirmed dates by hand.
 *   Nothing can promote a suggestion into an actual field. The single
 *   exception is the EXPECTED arrival (Tesla's estimate): the parser still
 *   leaves it empty, and the review panel lets the user copy a parseable
 *   suggestion into it with one explicit tap per row.
 * - Tokens that look like VINs / shipment tracking numbers are DROPPED
 *   (never stored, never suggested) via skuGuard — including labelled
 *   ("VIN:5YJ…"), grouped ("5YJ 3E1 EA7 KF3 17642"), slash-fragmented
 *   ("VIN: 5YJ/ 3E1/ EA7/ KF3/17642") and word-split forms. Run detection
 *   is scoped by digit-spread/length guards so ordinary English prose
 *   ("ABC123 Front bumper assembly") survives intact.
 *   Whole tracking/shipment-number table columns are excluded via the
 *   header column map (columns.ts) — tracking numbers are never collected.
 * - PRICES are never collected either (approved requirement): the header
 *   column map keeps price-column cells out of saved fields by BOX
 *   POSITION, and price/quantity-shaped tokens are rejected by shape
 *   regardless — an unresolved column layout can never auto-place a price
 *   into partSku/partDescription (glued "THB8200000" and SPLIT
 *   "THB" + "2000000" cells alike). Quantity ("0/1") and shipment-status
 *   ("Processing") cells are table scaffold and are kept out the same way.
 * - Recognized date text and estimate labels ("(Estimated)") never persist
 *   in the description, and date text never becomes a row's SKU. An
 *   estimate label WRAPPED onto its own reading row flags the nearest row
 *   above conservatively (over-flagging only sharpens a display-only
 *   suggestion; a missed estimate would invite transcribing a guess).
 *   Identical duplicate rows dedupe to one, with the estimated flag MERGED
 *   conservatively — duplicates that disagree on "(Estimated)" keep the
 *   flag rather than lose it.
 * - Noise rows (totals, VAT, signatures, headers) are skipped — but product
 *   names that merely CONTAIN a noise-ish word (e.g. "ตราตัวอักษรเทสลา", a
 *   Tesla lettering badge) are kept: noise entries must be specific.
 * - Hard cap 20 candidate rows (the worker's parts cap). The cap prioritizes
 *   rows carrying SKU/date evidence over include=false chatter rows, so a
 *   pile of junk lines cannot push valid part rows out of the review; the
 *   overflow is reported as `truncated`.
 *
 * Tags: ocr-review, parser, thai-locale, privacy, review-first
 * Model: glm-5.3-flash
 * Related: src/client/ocr-review/columns.ts, src/client/ocr-review/dateHits.ts,
 *          src/client/ocr-review/skuGuard.ts, src/client/ocr-review/types.ts,
 *          src/client/meta.ts, src/client/components/OcrImportPanel.tsx
 */

import type { MetaItem } from '../types'
import {
  classifyLineColumn,
  detectHeaderColumns,
  isCurrencyContextPrice,
  isCurrencyLabelToken,
  isExcludedColumnKind,
  isPriceOrQtyToken,
  isStatusLineText,
  isStatusToken,
  normalizeForMatch,
  normalizeToken,
  type ColumnSpec,
} from './columns'
import { ESTIMATE_MARKER_TOKENS, extractDateHits, type RawDateHit } from './dateHits'
import { looksSensitiveSku, sensitiveRunTokens } from './skuGuard'
import type { DateSuggestion, EngineLine, ImportRowDraft, ParseOutcome } from './types'

/** Worker cap: at most 20 parts per claim — candidates never exceed this. */
export const MAX_IMPORT_ROWS = 20

/* ---------------------------------------------------------------------------
 * Line grouping
 * ------------------------------------------------------------------------- */

export interface LineGroup {
  lines: EngineLine[] // sorted left → right
  top: number | null
}

/**
 * Group recognized lines into visual table rows. Uses the pipeline's `row`
 * hint when present; otherwise clusters by vertical box overlap. Lines
 * without a usable box stay singletons in input order.
 */
export function groupLinesIntoRows(lines: EngineLine[]): LineGroup[] {
  const boxed = lines.filter((l) => l.box !== null)
  const unboxed = lines.filter((l) => l.box === null)

  const groups: LineGroup[] = []
  const byRowHint = new Map<number, LineGroup>()

  for (const line of boxed) {
    const hint = line.row
    if (hint !== null && Number.isInteger(hint) && hint >= 0) {
      let group = byRowHint.get(hint)
      if (!group) {
        group = { lines: [], top: line.box!.top }
        byRowHint.set(hint, group)
        groups.push(group)
      }
      group.lines.push(line)
    } else {
      // Vertical-overlap fallback: join the group whose vertical span
      // overlaps this line by >= 40% of the smaller height.
      const box = line.box!
      const h = Math.max(1, box.bottom - box.top)
      let target: LineGroup | null = null
      for (const group of groups) {
        const top = group.top ?? box.top
        const gh = Math.max(
          1,
          ...group.lines.map((l) => (l.box ? l.box.bottom - l.box.top : h)),
        )
        const overlap = Math.min(box.bottom, top + gh) - Math.max(box.top, top)
        if (overlap / Math.min(h, gh) >= 0.4) {
          target = group
          break
        }
      }
      if (target) {
        target.lines.push(line)
        target.top = Math.min(target.top ?? box.top, box.top)
      } else {
        groups.push({ lines: [line], top: box.top })
      }
    }
  }

  // Sort: row-hint groups first by hint order of appearance is unstable once
  // mixed with fallback clusters — order everything by top when available.
  const sortable = groups.map((g) => ({
    g,
    top: g.top ?? Number.MAX_SAFE_INTEGER,
  }))
  sortable.sort((a, b) => a.top - b.top)
  const ordered = sortable.map(({ g }) => g)
  for (const group of ordered) {
    group.lines.sort((a, b) => (a.box?.left ?? 0) - (b.box?.left ?? 0))
  }
  // Unboxed lines: keep each as its own group at the end, in input order.
  for (const line of unboxed) ordered.push({ lines: [line], top: null })
  return ordered
}

/* ---------------------------------------------------------------------------
 * Row classification helpers
 * ------------------------------------------------------------------------- */

/** Strong total/VAT/signature/header markers — never part rows. Thai uses
 *  substring matching; latin uses word-boundary regexes. Entries must be
 *  SPECIFIC: generic words that occur inside product names (e.g. bare
 *  "ตัวอักษร" — part of "ตราตัวอักษรเทสลา", Tesla lettering badge) would
 *  silently drop real rows. */
const NOISE_SUBSTRINGS = [
  'ยอดรวม', 'ราคารวม', 'รวมทั้งสิ้น', 'รวมเงิน', 'จำนวนเงิน',
  'ภาษี', 'ส่วนลด', 'ค้างชำระ', 'ชำระเงิน', 'ลงชื่อ', 'ผู้รับเงิน',
  'ผู้จ่ายเงิน', 'หมายเหตุ', 'ขอบคุณ', '(ตัวอักษร)', 'ใบเสร็จ', 'ใบกำกับ',
  'หน้าสัญญา', 'อายุความ',
]
const NOISE_WORDS = /\b(vat|subtotal|total|amount|balance|invoice|receipt|signature|thank|grand)\b/i

/**
 * Document-HEADER phrases (Tesla Repair Order layout): "Order Number …",
 * "VIN/Model …", "Order Status …", "Reference Repair Order …", "Placed On …",
 * and the parts table's own column header "Part Description".
 * These lines are document metadata — never part rows — and the VIN/Model
 * line in particular is the one line of a Tesla claim screenshot most likely
 * to carry a real VIN (or an OCR-truncated fragment of one), so it must not
 * become an includable review row at all. Phrases are deliberately SPECIFIC
 * (multi-word) so a real part description containing a bare word like
 * "order" is never dropped. The table-header group is still read by
 * detectHeaderColumns BEFORE this check runs, so the column map survives.
 */
const HEADER_NOISE_RE =
  /\b(order\s+number|repair\s+order|vin\s*\/\s*model|order\s+status|placed\s+on|part\s+description)\b/i

function isNoiseRow(text: string): boolean {
  if (NOISE_SUBSTRINGS.some((s) => text.includes(s))) return true
  if (HEADER_NOISE_RE.test(text)) return true
  return NOISE_WORDS.test(text)
}

const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9\-/]{1,30}$/

/**
 * Detect a generic part-number token: must contain letters AND digits or at
 * least 3 consecutive digits. Skipped entirely (null): tokens that belong to
 * recognized date text (a date must never become a SKU), tokens flagged as
 * members of a split VIN/tracking run, VIN/tracking-like tokens
 * (dropped — never stored, never suggested), and price/quantity-shaped
 * tokens (a currency amount must never become a SKU either — e.g. a
 * headerless "THB2000000" cell, glued or SPLIT as "THB" + "2000000").
 */
function detectSku(
  tokens: string[],
  dateTokens: Set<string>,
  runTokens: Set<number>,
): string | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const clean = tokens[i].trim()
    if (!SKU_RE.test(clean)) continue
    if (dateTokens.has(clean)) continue // "15/03/2025" is a date, not a SKU
    if (runTokens.has(i)) continue // fragment of a split VIN / tracking run
    if (isPriceOrQtyToken(clean)) continue // price/quantity value, not a SKU
    if (isCurrencyContextPrice(tokens, i)) continue // "THB" + "2000000" split cell
    const hasLetters = /[A-Za-z]/.test(clean)
    const hasDigits = /\d/.test(clean)
    const digitRun = /\d{3,}/.test(clean)
    if ((hasLetters && hasDigits) || digitRun) {
      if (looksSensitiveSku(clean)) continue // privacy: drop, do not suggest
      return clean.slice(0, 40) // worker partSku cap
    }
  }
  return null
}

/**
 * Tesla part vocabulary → canonical part kind. Tesla writes part names in
 * its own abbreviations ("LAMP ASY, HEADLAMP ECE RHD LH", "FRT FASCIA UPR
 * ASSY", "ASSEMBLY -HOOD") which never contain our own labels ("Lights"), so
 * label matching alone left nearly every imported row on "other" and made
 * the owner pick the kind by hand for each one.
 *
 * Order is the priority: specific phrases first, generic single words last.
 * A phrase only matches as WHOLE WORDS ("trim" is never "rim", "wireless" is
 * never "wire"), and the first hit wins — so "STEERING WHEEL" is interior,
 * not wheels. These are suggestions for the owner to confirm on the review
 * card (the recognized wording is shown right under the select), never a
 * silent classification; an id missing from /api/meta is ignored.
 */
const PART_SYNONYMS: ReadonlyArray<readonly [string, string]> = [
  ['glass-roof', 'glass roof'],
  ['glass-roof', 'roof glass'],
  ['glass-roof', 'panoramic roof'],
  ['glass-roof', 'sunroof'],
  ['windshield', 'windshield'],
  ['windshield', 'windscreen'],
  ['charge-port', 'charge port'],
  ['charge-port', 'charging port'],
  ['charge-port', 'chargeport'],
  ['drive-unit', 'drive unit'],
  ['drive-unit', 'halfshaft'],
  ['drive-unit', 'half shaft'],
  ['drive-unit', 'gearbox'],
  ['suspension', 'control arm'],
  ['suspension', 'stabilizer bar'],
  ['interior', 'steering wheel'],
  ['lights', 'headlamp'],
  ['lights', 'headlight'],
  ['lights', 'head lamp'],
  ['lights', 'head light'],
  ['lights', 'taillight'],
  ['lights', 'tail lamp'],
  ['lights', 'tail light'],
  ['lights', 'lightbar'],
  ['body-panel', 'body panel'],
  ['body-panel', 'quarter panel'],
  ['body-panel', 'door panel'],
  ['sensors-cameras', 'sensor'],
  ['sensors-cameras', 'camera'],
  ['sensors-cameras', 'radar'],
  ['sensors-cameras', 'ultrasonic'],
  ['battery', 'battery'],
  ['wiring', 'wiring'],
  ['wiring', 'wire'],
  ['wiring', 'harness'],
  ['wiring', 'cable'],
  ['lights', 'lamp'],
  ['lights', 'light'],
  ['lights', 'bulb'],
  ['bumper', 'fascia'],
  ['bumper', 'bumper'],
  ['bumper', 'grille'],
  ['wheels-tires', 'tire'],
  ['wheels-tires', 'tyre'],
  ['wheels-tires', 'wheel'],
  ['wheels-tires', 'rim'],
  ['suspension', 'suspension'],
  ['suspension', 'shock'],
  ['suspension', 'strut'],
  ['suspension', 'knuckle'],
  ['suspension', 'stabilizer'],
  ['suspension', 'susp'],
  ['body-panel', 'hood'],
  ['body-panel', 'bonnet'],
  ['body-panel', 'fender'],
  ['body-panel', 'liftgate'],
  ['body-panel', 'tailgate'],
  ['body-panel', 'spoiler'],
  ['body-panel', 'pillar'],
  ['body-panel', 'rocker'],
  ['body-panel', 'molding'],
  ['body-panel', 'mirror'],
  ['body-panel', 'panel'],
  ['body-panel', 'door'],
  ['interior', 'seat'],
  ['interior', 'interior'],
  ['interior', 'dashboard'],
  ['interior', 'console'],
  ['interior', 'armrest'],
  ['interior', 'screen'],
  ['interior', 'display'],
  ['interior', 'carpet'],
]

/** Whole-word (unigram + bigram) vocabulary of a text, lowercase. */
function wordSet(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[a-z]+/g) ?? []
  const words = new Set(tokens)
  for (let i = 0; i + 1 < tokens.length; i += 1) words.add(`${tokens[i]} ${tokens[i + 1]}`)
  return words
}

/**
 * Best canonical part id for a row's text, or null when nothing is
 * recognised (the caller then uses 'other'). An explicit meta label (th or
 * en) wins; otherwise the first Tesla-vocabulary synonym applies.
 */
export function matchPartId(text: string, parts: MetaItem[]): string | null {
  const hay = normalizeForMatch(text)
  let best: { id: string; len: number } | null = null
  for (const part of parts) {
    if (part.id === 'other') continue
    for (const label of [part.en, part.th]) {
      const needle = normalizeForMatch(label)
      if (needle.length < 3) continue
      if (hay.includes(needle) && (best === null || needle.length > best.len)) {
        best = { id: part.id, len: needle.length }
      }
    }
  }
  if (best !== null) return best.id

  const known = new Set(parts.filter((p) => p.id !== 'other').map((p) => p.id))
  const words = wordSet(text)
  for (const [partId, phrase] of PART_SYNONYMS) {
    if (known.has(partId) && words.has(phrase)) return partId
  }
  return null
}

/** True for estimate-label tokens ("(Estimated)", "est.", "ประมาณ…"). */
function isEstimateToken(token: string): boolean {
  const norm = normalizeToken(token)
  if (norm === '') return false
  for (const marker of ESTIMATE_MARKER_TOKENS) {
    if (norm.startsWith(marker)) return true
  }
  return false
}

/**
 * Description from leftover tokens. Never persists: recognized date text
 * (dateTokens), the chosen SKU, estimate labels, VIN/tracking tokens
 * (standalone or as fragments of a split run — spaces OR slashes), pure
 * numbers, price/quantity values (THB amounts — glued "THB8200000" or split
 * "THB" + "2000000", grouped/decimal amounts, "0/1" ratios), the bare
 * currency label of a split price cell, and shipment status values — the
 * table scaffold stays out of the part's name even when no header column
 * map could classify its cell by position.
 */
function cleanDescription(
  tokens: string[],
  sku: string | null,
  dateTokens: Set<string>,
  runTokens: Set<number>,
): string {
  return tokens
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !/^\d+([.,]\d+)?$/.test(t)) // pure numbers = qty/prices
    .filter(({ t }) => !isPriceOrQtyToken(t)) // THB prices & 0/1 quantities never persist
    .filter(({ i }) => !isCurrencyContextPrice(tokens, i)) // "THB" + "2000000" split cell
    .filter(({ t, i }) =>
      // The bare currency label of a split price cell ("THB 2000000 …")
      // is scaffold too; a stray "THB" nowhere near a number is prose.
      !(isCurrencyLabelToken(t) && (isCurrencyContextPrice(tokens, i + 1) || isCurrencyContextPrice(tokens, i - 1))),
    )
    .filter(({ t }) => !isStatusToken(t)) // shipment-status values never persist
    .filter(({ t }) => (sku === null ? true : t !== sku))
    .filter(({ t }) => !dateTokens.has(t)) // recognized date text never persists
    .filter(({ t }) => !isEstimateToken(t)) // "(Estimated)" etc. never persists
    .filter(({ i }) => !runTokens.has(i)) // split VIN/tracking fragments
    .filter(({ t }) => !looksSensitiveSku(t)) // VIN/tracking tokens never persist
    .map(({ t }) => t)
    .join(' ')
    .trim()
    .slice(0, 200) // worker partDescription cap
}

/* ---------------------------------------------------------------------------
 * Row building
 * ------------------------------------------------------------------------- */

function buildRow(
  group: LineGroup,
  parts: MetaItem[],
  columns: ColumnSpec[] | null,
): ImportRowDraft | null {
  const text = group.lines.map((l) => l.text).join(' ').trim()
  if (text === '') return null

  // Column-aware partition (header map present): lines sitting over excluded
  // columns (qty/status/price/tracking/date) NEVER reach the saved fields —
  // by box position, not by their text. Their date text still feeds the
  // suggestion path below via the full row text. Lines without a usable box
  // stay saved-side; the token-level guards keep prices/quantities/status
  // values out of them regardless (fail-safe when the box is missing).
  const savedLines =
    columns === null
      ? group.lines
      : group.lines.filter(
          (l) =>
            l.box === null ||
            !isExcludedColumnKind(classifyLineColumn(l.box, columns)),
        )
  const savedText = savedLines.map((l) => l.text).join(' ').trim()
  // A headerless bare shipment-status line is table scaffold, not a part row.
  if (savedText !== '' && isStatusLineText(savedText)) return null

  const tokens = savedText.split(/\s+/).filter((t) => t !== '')
  const dateHits: RawDateHit[] = extractDateHits(text)
  // Tokens that belong to recognized date text (the "17", "Nov", "2026" of
  // an EN date, "15/03/2025" of a numeric one) — never a SKU, never in the
  // description.
  const dateTokens = new Set<string>()
  for (const hit of dateHits) {
    for (const token of hit.rawText.split(/\s+/)) {
      if (token !== '') dateTokens.add(token)
    }
  }
  const runTokens = sensitiveRunTokens(tokens)
  const sku = detectSku(tokens, dateTokens, runTokens)
  const description = cleanDescription(tokens, sku, dateTokens, runTokens)
  if (sku === null && dateHits.length === 0 && description === '') return null

  // REVIEW-FIRST: every OCR-derived date — estimated or not, labelled or
  // not — is a transient display-only suggestion. Actual date fields stay
  // EMPTY; the user transcribes confirmed dates by hand. Nothing in the app
  // promotes a suggestion into an actual field.
  const orderedDate = ''
  const arrivedDate = ''
  // Tesla's estimate is never pre-filled here either: the review panel
  // offers each PARSEABLE suggestion as an explicit "use this date" tap.
  const expectedArrivalDate = ''
  const suggestions: DateSuggestion[] = dateHits.map((hit) => ({
    kind: hit.iso === null ? 'invalid' : hit.kind,
    iso: hit.iso,
    rawText: hit.rawText,
    estimated: hit.estimated,
  }))

  const partId = matchPartId(`${sku ?? ''} ${text}`, parts)
  const confidence = group.lines.reduce(
    (min, l) => Math.min(min, l.confidence),
    1,
  )

  return {
    rowId: '', // re-numbered by parseOcrPage after cap selection
    include: sku !== null || dateHits.length > 0,
    sku: sku ?? '',
    description,
    partId: partId ?? 'other',
    partOther: partId === null ? description.slice(0, 120) : '',
    orderedDate,
    arrivedDate,
    expectedArrivalDate,
    suggestions,
    confidence: Math.max(0, Math.min(1, Number(confidence.toFixed(2)))),
  }
}

/** Row dedupe key (case/spacing-insensitive). Includes the suggestion raw
 *  texts: two physically distinct lines with identical SKU/description but
 *  DIFFERENT date evidence are separate rows — deduping them would silently
 *  destroy evidence the reviewer needs. Only genuinely identical lines
 *  (same SKU/description, same date texts) collapse; a disagreement on the
 *  estimated FLAG alone does not keep two rows — parseOcrPage merges it
 *  conservatively onto the kept row instead. */
function rowKey(row: ImportRowDraft): string {
  return [
    row.sku,
    row.description,
    row.orderedDate,
    row.arrivedDate,
    row.suggestions.map((s) => s.rawText).join(' '),
  ]
    .map((v) => v.toLowerCase().replace(/\s+/g, ' ').trim())
    .join('|')
}

/* ---------------------------------------------------------------------------
 * Wrapped estimate markers
 * ------------------------------------------------------------------------- */

/** True when a group's entire text is an estimate label ("(Estimated)",
 *  including recognizer slips like the sample's "(Estiated)") — the
 *  date-label wrap a tall date cell produces as its own reading row. Groups
 *  carrying digits or any non-label token are NOT markers: a group like
 *  "(Estimated) 24 Nov 2026" holds a real date hit and is handled as a row.
 */
function isEstimateMarkerGroup(group: LineGroup): boolean {
  const text = group.lines.map((l) => l.text).join(' ').trim()
  if (text === '' || /\d/.test(text) || text.length > 40) return false
  const tokens = text.split(/\s+/)
  return tokens.every(isEstimateToken)
}

/** Max line height of a group (fallback 20px for box-less lines). */
function groupHeight(group: LineGroup): number {
  let h = 0
  for (const line of group.lines) {
    if (line.box !== null) h = Math.max(h, line.box.bottom - line.box.top)
  }
  return h > 0 ? h : 20
}

/**
 * A wrapped "(Estimated)" label belongs to the date of the part row directly
 * ABOVE it — the recognizer splits the tall date cell into its own reading
 * row (the sample table wraps 5 of its 7 estimate labels this way). Flag
 * CONSERVATIVELY: the nearest row-bearing group above gets estimated=true —
 * over-flagging only sharpens a display-only suggestion, while a missed
 * estimate would invite the user to transcribe a guess as a fact. The reach
 * is bounded (4x line height, min 100px) so a stray label far below cannot
 * flag an unrelated row; a marker with unknown position flags anyway
 * (conservative when ambiguity cannot be resolved geometrically).
 */
function flagWrappedEstimates(
  items: Array<{ group: LineGroup; row: ImportRowDraft | null }>,
): void {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!
    if (item.row !== null || !isEstimateMarkerGroup(item.group)) continue
    for (let j = i - 1; j >= 0; j -= 1) {
      const cand = items[j]!
      if (cand.row === null) continue
      let inRange = true
      if (item.group.top !== null && cand.group.top !== null) {
        const gap = item.group.top - cand.group.top
        inRange =
          gap >= 0 &&
          gap <= Math.max(
            4 * groupHeight(item.group),
            4 * groupHeight(cand.group),
            100,
          )
      }
      if (inRange) {
        for (const suggestion of cand.row.suggestions) suggestion.estimated = true
      }
      break
    }
  }
}

/**
 * Parse grouped OCR output into review rows.
 * `parts` is /api/meta's parts list (ids must match the worker — the parser
 * only selects known ids or 'other', never invents one).
 *
 * Identical rows dedupe to ONE review row, but the estimated flag is merged
 * conservatively: when two otherwise-identical lines disagree on whether
 * their date is an estimate (one carries "(Estimated)", one doesn't), the
 * kept row's matching suggestion is flagged estimated if EITHER occurrence
 * said so — over-flagging only sharpens a display-only suggestion, while
 * losing the flag would invite transcribing a guess as a fact.
 */
export function parseOcrPage(
  page: { lines: EngineLine[] },
  parts: MetaItem[],
): ParseOutcome {
  const groups = groupLinesIntoRows(page.lines)
  // Header column map: the first group matching >= 2 distinct known header
  // labels defines the column layout for the whole page (null = headerless —
  // the fail-safe token guards in columns.ts then protect saved fields).
  let columns: ColumnSpec[] | null = null
  const items: Array<{ group: LineGroup; row: ImportRowDraft | null }> = []
  let skipped = 0
  const seen = new Map<string, ImportRowDraft>()

  for (const group of groups) {
    if (columns === null) columns = detectHeaderColumns(group.lines)
    const text = group.lines.map((l) => l.text).join(' ').trim()
    if (text === '' || isNoiseRow(text)) {
      skipped += 1
      continue
    }
    const row = buildRow(group, parts, columns)
    if (row === null) {
      skipped += 1
      items.push({ group, row: null })
      continue
    }
    const key = rowKey(row)
    const kept = seen.get(key)
    if (kept) {
      skipped += 1
      for (const suggestion of row.suggestions) {
        if (!suggestion.estimated) continue
        const target = kept.suggestions.find((s) => s.rawText === suggestion.rawText)
        if (target) target.estimated = true
      }
      continue
    }
    seen.set(key, row)
    items.push({ group, row })
  }

  flagWrappedEstimates(items)

  const candidates: ImportRowDraft[] = []
  for (const item of items) {
    if (item.row !== null) candidates.push(item.row)
  }

  // Cap with priority: rows carrying SKU/date evidence (include=true) claim
  // slots before include=false chatter rows, so junk lines earlier on the
  // page can never push a valid part row out of the review. Overflow beyond
  // the cap is reported as truncated.
  const primary = candidates.filter((r) => r.include)
  const secondary = candidates.filter((r) => !r.include)
  const rows = primary.slice(0, MAX_IMPORT_ROWS)
  rows.push(...secondary.slice(0, Math.max(0, MAX_IMPORT_ROWS - rows.length)))
  for (let i = 0; i < rows.length; i += 1) rows[i] = { ...rows[i], rowId: `ocr-${i}` }

  const truncated = candidates.length - rows.length
  return { rows, truncated: Math.max(0, truncated), skipped }
}
