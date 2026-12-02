/**
 * Reference-data display helpers + /api/meta normalization.
 *
 * Tags: meta, labels, thai-english, provinces, shops
 * Model: glm-5.3-flash; shops glm-5.4 (ZCode)
 * Related: src/shared/api.ts, src/client/types.ts, src/client/api.ts,
 *   src/client/shopLabels.ts, src/worker/shops.ts
 *
 * The worker's /api/meta is the source of truth for models, categories
 * (repair reasons), parts, provinces (ids such as "bangkok"), and the
 * curated shop list (each entry with its kind, verification level, source
 * URL and check date; `province` is null when unconfirmed).
 * Province/reason/part values sent to the API are ids from these lists — the
 * form must never invent free-text ids.
 */

import type {
  ClientMeta,
  Lang,
  MetaItem,
  MetaResponse,
  MetaShop,
  Part,
  ShopKind,
  ShopVerification,
} from './types'

/** Fallback display labels when /api/meta is unavailable (display only —
 *  submission is blocked without meta, since ids must match the worker). */
const MODEL_FALLBACK: Record<string, { th: string; en: string }> = {
  model3: { th: 'Model 3', en: 'Model 3' },
  modely: { th: 'Model Y/YL', en: 'Model Y/YL' },
  models: { th: 'Model S', en: 'Model S' },
  modelx: { th: 'Model X', en: 'Model X' },
  cybertruck: { th: 'ไซเบอร์ทรัค', en: 'Cybertruck' },
  other: { th: 'รุ่นอื่น ๆ', en: 'Other model' },
}

/** Display label for a model id in the active language. */
export function modelDisplay(model: string, models: MetaItem[] | undefined, lang: Lang): string {
  const hit = models?.find((m) => m.id === model)
  if (hit) return lang === 'th' ? hit.th : hit.en
  return MODEL_FALLBACK[model]?.[lang] ?? model
}

/** Display label for a MetaItem id (provinces/categories/parts). */
export function itemDisplay(
  items: MetaItem[] | undefined,
  id: string | null | undefined,
  lang: Lang,
): string {
  if (!id) return '—'
  const hit = items?.find((item) => item.id === id)
  if (!hit) return id
  return lang === 'th' ? hit.th : hit.en
}

/** Shop display: verified shops carry nameTh/nameEn; otherwise the free text. */
export function shopDisplay(
  shops: MetaResponse['shops'] | undefined,
  shopId: string | null,
  shopOther: string | null,
  lang: Lang,
): string {
  if (shopId) {
    const hit = shops?.find((s) => s.id === shopId)
    if (hit) return lang === 'th' ? hit.nameTh : hit.nameEn
    return shopId
  }
  return shopOther && shopOther !== '' ? shopOther : '—'
}

/** Part display: verified part names via meta; partId "other" uses partOther. */
export function partDisplay(part: Part, parts: MetaItem[] | undefined, lang: Lang): string {
  if (part.partId === 'other') return part.partOther ?? '—'
  return itemDisplay(parts, part.partId, lang)
}

// ---------------------------------------------------------------------------
// Defensive normalization of GET /api/meta
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any

function isRecord(value: unknown): value is Record<string, Any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickStr(obj: Record<string, Any>, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function normalizeItems(value: Any): MetaItem[] {
  if (!Array.isArray(value)) return []
  const out: MetaItem[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const id = pickStr(raw, ['id', 'key'])
    if (id === '') continue
    out.push({
      id,
      th: pickStr(raw, ['th', 'nameTh', 'label']),
      en: pickStr(raw, ['en', 'nameEn', 'label']),
    })
  }
  return out
}

const SHOP_KINDS: ReadonlySet<string> = new Set(['service', 'body', 'service+body'])
const SHOP_VERIFICATIONS: ReadonlySet<string> = new Set(['tesla', 'tesla-extract', 'operator-declared'])

/**
 * The verification level, or the WEAKEST label when the payload carries
 * anything else (an older or unknown value). An unknown entry is then read
 * as "stated by the operator, not confirmed on Tesla's list" — never as
 * "listed by Tesla", which would be a claim nobody has made.
 */
function shopVerification(raw: Record<string, Any>): ShopVerification {
  const value = pickStr(raw, ['verification'])
  return SHOP_VERIFICATIONS.has(value) ? (value as ShopVerification) : 'operator-declared'
}

function normalizeShops(value: Any): MetaShop[] {
  if (!Array.isArray(value)) return []
  const out: MetaShop[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const id = pickStr(raw, ['id'])
    if (id === '') continue
    const kind = pickStr(raw, ['kind'])
    out.push({
      id,
      nameTh: pickStr(raw, ['nameTh']),
      nameEn: pickStr(raw, ['nameEn']),
      kind: SHOP_KINDS.has(kind) ? (kind as ShopKind) : 'service',
      verification: shopVerification(raw),
      // Canonical province id, or null when the server has none confirmed
      // (or an older payload sent ''): no province is shown then.
      province: pickStr(raw, ['province']) || null,
      sourceUrl: pickStr(raw, ['sourceUrl']),
      checkedOn: pickStr(raw, ['checkedOn']),
    })
  }
  return out
}

const EMPTY: MetaItem[] = []

/** Normalize the /api/meta payload; missing sections degrade to empty lists
 *  (the form stays disabled until meta loads — ids must match the worker). */
export function normalizeMeta(raw: unknown): ClientMeta {
  const obj = isRecord(raw) ? raw : {}
  return {
    models: normalizeItems(obj.models),
    categories: normalizeItems(obj.categories),
    parts: normalizeItems(obj.parts),
    provinces: normalizeItems(obj.provinces),
    shops: normalizeShops(obj.shops),
    shopsSourceChecked: obj.shopsSourceChecked === true,
    // Sign-in lifetime in days; a missing/garbage value falls back to the
    // worker default (30) so copy never shows a nonsense number.
    sessionTtlDays:
      typeof obj.sessionTtlDays === 'number' && Number.isFinite(obj.sessionTtlDays)
        ? obj.sessionTtlDays
        : 30,
    other: {
      reasonId: 'other',
      partId: 'other',
      modelId: 'other',
      shopOther: true,
    },
    googleClientId: pickStr(obj, ['googleClientId', 'google_client_id', 'clientId']),
    turnstileSiteKey: pickStr(obj, ['turnstileSiteKey']),
  }
}

export const NO_ITEMS: MetaItem[] = EMPTY
