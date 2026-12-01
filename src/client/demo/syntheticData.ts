/**
 * Synthetic demo dataset — LOCALLY GENERATED FAKE CLAIM CASES (dev only).
 *
 * This module never touches the network, the worker, or the D1 database.
 * It fabricates a deterministic set of repair cases (seeded PRNG) shaped
 * like the app's domain so the public stats design can be exercised
 * visually without any real data:
 *   - varied Tesla models (all six model ids guaranteed present),
 *   - varied repair reasons with realistic reason→part affinity,
 *   - a mix of ongoing vs completed claims,
 *   - enough volume (56 cases) that every published median has n >= 5,
 *   - a few parts with order date unknown / arrival date unknown so the
 *     "unknown dates are never zeroed" rule is exercised.
 *
 * Labels mirror src/worker/meta.ts (bilingual TH/EN) so the demo renders
 * offline — it must not depend on GET /api/meta being reachable.
 *
 * Deterministic by default: the same seed yields byte-identical cases, so
 * screenshots and unit tests are stable. Nothing here is ever persisted.
 *
 * Tags: demo, synthetic, dev-only, seeded-rng, fixtures
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/demo/aggregate.ts, src/client/demo/DemoStatsPage.tsx,
 *          src/worker/meta.ts (mirrored labels), src/shared/api.ts (ModelId)
 */

import type { ModelId } from '../types'

export interface DemoLabel {
  id: string
  en: string
  th: string
}

/** One replacement part inside a synthetic case. Dates "YYYY-MM-DD" or null. */
export interface DemoPart {
  partId: string
  orderedDate: string | null
  arrivedDate: string | null
}

/** One synthetic repair case (shape mirrors ClaimDTO minus private fields). */
export interface DemoCase {
  id: string
  model: ModelId
  reasonId: string
  provinceId: string
  submittedDate: string
  /** null = repair ongoing. */
  completedDate: string | null
  parts: DemoPart[]
}

/* ---------------------------------------------------------------------------
   Mirrored reference labels (offline copies of src/worker/meta.ts)
   + generation weights and reason→part affinity.
 ------------------------------------------------------------------------- */

export const DEMO_MODELS: Array<DemoLabel & { weight: number }> = [
  { id: 'model3', en: 'Model 3', th: 'รุ่น 3', weight: 24 },
  { id: 'modely', en: 'Model Y/YL', th: 'รุ่น Y/YL', weight: 34 },
  { id: 'models', en: 'Model S', th: 'รุ่น S', weight: 10 },
  { id: 'modelx', en: 'Model X', th: 'รุ่น X', weight: 10 },
  { id: 'cybertruck', en: 'Cybertruck', th: 'ไซเบอร์ทรัค', weight: 6 },
  { id: 'other', en: 'Other model', th: 'รุ่นอื่น ๆ', weight: 16 },
]

export const DEMO_PARTS: DemoLabel[] = [
  { id: 'bumper', en: 'Bumper', th: 'กันชน' },
  { id: 'body-panel', en: 'Body panel / paint', th: 'แผงตัวถัง / สี' },
  { id: 'windshield', en: 'Windshield', th: 'กระจกหน้า' },
  { id: 'glass-roof', en: 'Glass roof', th: 'หลังคากระจก' },
  { id: 'battery', en: 'Battery pack', th: 'แบตเตอรี่' },
  { id: 'drive-unit', en: 'Drive unit / motor', th: 'ชุดขับเคลื่อน / มอเตอร์' },
  { id: 'suspension', en: 'Suspension parts', th: 'ชิ้นส่วนระบบกันสะเทือน' },
  { id: 'wheels-tires', en: 'Wheels / tires', th: 'ล้อ / ยาง' },
  { id: 'charge-port', en: 'Charge port', th: 'ช่องชาร์จ' },
  { id: 'wiring', en: 'Wiring', th: 'สายไฟ' },
  { id: 'sensors-cameras', en: 'Sensors / cameras', th: 'เซ็นเซอร์ / กล้อง' },
  { id: 'lights', en: 'Lights', th: 'ไฟหน้า / ไฟท้าย' },
  { id: 'interior', en: 'Interior parts', th: 'ชิ้นส่วนภายใน' },
  { id: 'other', en: 'Other part', th: 'อะไหล่อื่น ๆ' },
]

export const DEMO_REASONS: Array<DemoLabel & { weight: number; parts: string[] }> = [
  {
    id: 'accident-collision',
    en: 'Accident / collision',
    th: 'อุบัติเหตุ / ชนกระแทก',
    weight: 34,
    parts: ['bumper', 'body-panel', 'lights', 'sensors-cameras', 'wheels-tires', 'suspension'],
  },
  {
    id: 'vandalism',
    en: 'Vandalism',
    th: 'ถูกทำลาย',
    weight: 5,
    parts: ['body-panel', 'lights', 'windshield', 'wheels-tires'],
  },
  {
    id: 'water-damage',
    en: 'Flood / water damage',
    th: 'น้ำท่วม / เสียหายจากน้ำ',
    weight: 6,
    parts: ['battery', 'interior', 'sensors-cameras'],
  },
  {
    id: 'battery-charging-issue',
    en: 'Battery / charging problem',
    th: 'ปัญหาแบตเตอรี่ / การชาร์จ',
    weight: 12,
    parts: ['battery', 'charge-port', 'drive-unit'],
  },
  {
    id: 'mechanical-failure',
    en: 'Mechanical failure',
    th: 'ชิ้นส่วนชำรุด',
    weight: 16,
    parts: ['suspension', 'drive-unit', 'interior', 'body-panel'],
  },
  {
    id: 'software-electronics',
    en: 'Software / electronics',
    th: 'ซอฟต์แวร์ / อิเล็กทรอนิกส์',
    weight: 8,
    parts: ['sensors-cameras', 'lights', 'interior'],
  },
  {
    id: 'glass-damage',
    en: 'Glass damage',
    th: 'กระจกเสียหาย',
    weight: 12,
    parts: ['windshield', 'glass-roof'],
  },
  {
    id: 'tire-wheel-damage',
    en: 'Tire / wheel damage',
    th: 'ยาง / ล้อเสียหาย',
    weight: 9,
    parts: ['wheels-tires', 'suspension'],
  },
  {
    id: 'other',
    en: 'Other reason',
    th: 'เหตุผลอื่น ๆ',
    weight: 6,
    parts: ['interior', 'bumper', 'other'],
  },
]

const DEMO_PROVINCES: Array<DemoLabel & { weight: number }> = [
  { id: 'bangkok', en: 'Bangkok', th: 'กรุงเทพมหานคร', weight: 30 },
  { id: 'samut-prakan', en: 'Samut Prakan', th: 'สมุทรปราการ', weight: 6 },
  { id: 'nonthaburi', en: 'Nonthaburi', th: 'นนทบุรี', weight: 5 },
  { id: 'chonburi', en: 'Chonburi', th: 'ชลบุรี', weight: 5 },
  { id: 'chiang-mai', en: 'Chiang Mai', th: 'เชียงใหม่', weight: 5 },
  { id: 'khon-kaen', en: 'Khon Kaen', th: 'ขอนแก่น', weight: 4 },
  { id: 'phuket', en: 'Phuket', th: 'ภูเก็ต', weight: 4 },
  { id: 'nakhon-ratchasima', en: 'Nakhon Ratchasima', th: 'นครราชสีมา', weight: 4 },
]

/* ---------------------------------------------------------------------------
   Deterministic PRNG (mulberry32) + date helpers
 ------------------------------------------------------------------------- */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Day 0 of the synthetic calendar (2025-12-01 UTC). */
const DEMO_EPOCH_MS = Date.UTC(2025, 11, 1)
/** Latest synthetic date (2026-11-15) — nothing is ever in the future. */
const DEMO_AS_OF_DAY = Math.round((Date.UTC(2026, 10, 15) - DEMO_EPOCH_MS) / 86400000)

function isoFromDay(day: number): string {
  return new Date(DEMO_EPOCH_MS + day * 86400000).toISOString().slice(0, 10)
}

function dayFromIso(iso: string): number {
  return Math.round((Date.parse(`${iso}T00:00:00Z`) - DEMO_EPOCH_MS) / 86400000)
}

function intBetween(rand: () => number, min: number, max: number): number {
  return min + Math.floor(rand() * (max - min + 1))
}

function pickWeighted<T extends { weight: number }>(rand: () => number, items: readonly T[]): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0)
  let roll = rand() * total
  for (const item of items) {
    roll -= item.weight
    if (roll < 0) return item
  }
  return items[items.length - 1]
}

function sampleWithoutReplacement<T>(rand: () => number, items: readonly T[], count: number): T[] {
  const pool = [...items]
  const out: T[] = []
  while (out.length < count && pool.length > 0) {
    out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0])
  }
  return out
}

/* ---------------------------------------------------------------------------
   Generator
 ------------------------------------------------------------------------- */

/** Case volume: comfortably above the n>=5 median threshold everywhere. */
export const DEMO_CASE_COUNT = 56

/** Fixed default seed so the demo (and its tests) are reproducible. */
export const DEFAULT_DEMO_SEED = 20261121

/** Synthetic submissions spread over ~300 days, all clamped <= DEMO_AS_OF_DAY. */
function submittedDayFor(i: number, rand: () => number): number {
  const spread = Math.round((DEMO_AS_OF_DAY * 300) / 340)
  return Math.min(Math.floor((i * spread) / DEMO_CASE_COUNT) + intBetween(rand, 0, 6), DEMO_AS_OF_DAY)
}

function makeParts(
  rand: () => number,
  reasonParts: readonly string[],
  submittedDay: number,
  ongoing: boolean,
): DemoPart[] {
  const countRoll = rand()
  const wantParts = countRoll < 0.62 ? 1 : countRoll < 0.9 ? 2 : 3
  const chosen = sampleWithoutReplacement(rand, reasonParts, Math.min(wantParts, reasonParts.length))
  return chosen.map((partId) => {
    let orderedDate: string | null = null
    let arrivedDate: string | null = null
    if (rand() < 0.9) {
      const orderedDay = Math.min(submittedDay + intBetween(rand, 0, 3), DEMO_AS_OF_DAY)
      orderedDate = isoFromDay(orderedDay)
      // Ongoing claims more often still wait for the part to arrive.
      const arrivalChance = ongoing ? 0.66 : 0.82
      if (rand() < arrivalChance) {
        arrivedDate = isoFromDay(Math.min(orderedDay + intBetween(rand, 7, 55), DEMO_AS_OF_DAY))
      }
    } else if (rand() < 0.15) {
      // Rare: arrival known but order date unknown — never zeroed downstream.
      arrivedDate = isoFromDay(Math.min(submittedDay + intBetween(rand, 14, 60), DEMO_AS_OF_DAY))
    }
    return { partId, orderedDate, arrivedDate }
  })
}

/** Guarantee every mirrored part id occurs at least once (patch, no reseeding). */
function ensurePartCoverage(cases: DemoCase[], rand: () => number): void {
  const seen = new Set<string>()
  for (const c of cases) for (const p of c.parts) seen.add(p.partId)
  DEMO_PARTS.forEach((part, i) => {
    if (seen.has(part.id)) return
    const target = cases[i % cases.length]
    const submittedDay = dayFromIso(target.submittedDate)
    const orderedDay = Math.min(submittedDay + 2, DEMO_AS_OF_DAY)
    target.parts.push({
      partId: part.id,
      orderedDate: isoFromDay(orderedDay),
      arrivedDate: rand() < 0.8 ? isoFromDay(Math.min(orderedDay + intBetween(rand, 7, 40), DEMO_AS_OF_DAY)) : null,
    })
  })
}

/**
 * Generate the synthetic demo dataset. Fully deterministic for a given seed:
 * no Date.now(), no Math.random(), no persistence, no network, no DB.
 */
export function generateSyntheticCases(seed: number = DEFAULT_DEMO_SEED): DemoCase[] {
  const rand = mulberry32(seed)
  const cases: DemoCase[] = []

  for (let i = 0; i < DEMO_CASE_COUNT; i++) {
    // First N cases take each model/reason id once, guaranteeing full coverage.
    const model = i < DEMO_MODELS.length ? DEMO_MODELS[i] : pickWeighted(rand, DEMO_MODELS)
    const reason = i < DEMO_REASONS.length ? DEMO_REASONS[i] : pickWeighted(rand, DEMO_REASONS)
    const province = pickWeighted(rand, DEMO_PROVINCES)

    const submittedDay = submittedDayFor(i, rand)
    const ongoing = rand() < 0.3
    const completedDay = ongoing
      ? null
      : Math.min(submittedDay + intBetween(rand, 12, 60), DEMO_AS_OF_DAY)

    cases.push({
      id: `demo-${String(i + 1).padStart(3, '0')}`,
      model: model.id as ModelId,
      reasonId: reason.id,
      provinceId: province.id,
      submittedDate: isoFromDay(submittedDay),
      completedDate: completedDay === null ? null : isoFromDay(completedDay),
      parts: makeParts(rand, reason.parts, submittedDay, ongoing),
    })
  }

  ensurePartCoverage(cases, rand)
  return cases
}

/** Bilingual label lookup over a mirrored demo table (falls back to the id). */
export function demoLabel(items: readonly DemoLabel[], id: string, lang: 'th' | 'en'): string {
  const hit = items.find((item) => item.id === id)
  if (!hit) return id
  return lang === 'th' ? hit.th : hit.en
}
