/**
 * Engine-bridge tests — structural normalization of the OCR pipeline's
 * payloads (quad boxes, confidence scales, page shape) and the engine
 * singleton lifecycle against a stubbed Worker.
 *
 * Tags: tests, ocr-review, engine, bridge
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/engine.ts, src/client/ocr/index.ts
 */

import { afterAll, describe, expect, it, vi } from 'vitest'

// createOcrEngine spawns a module Worker (browser API). Node's test env has
// no Worker — stub the minimal surface the facade uses so the singleton
// lifecycle can be exercised.
class StubWorker {
  onmessage: ((ev: unknown) => void) | null = null
  postMessage(): void {}
  terminate(): void {}
}
vi.stubGlobal('Worker', StubWorker)

const { normalizeBox, normalizeLine, normalizePage, loadOcrEngine, disposeEngine, describeProgress } =
  await import('../../../src/client/ocr-review/engine')

afterAll(() => {
  disposeEngine()
})

describe('normalizeBox', () => {
  it('converts the pipeline quad (TL,TR,BR,BL corners) to a rect', () => {
    expect(normalizeBox([[10, 20], [110, 20], [110, 40], [10, 40]])).toEqual({
      left: 10,
      top: 20,
      right: 110,
      bottom: 40,
    })
  })

  it('accepts x0y0x1y1 arrays and object shapes', () => {
    expect(normalizeBox([5, 6, 7, 8])).toEqual({ left: 5, top: 6, right: 7, bottom: 8 })
    expect(normalizeBox({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ left: 1, top: 2, right: 4, bottom: 6 })
    expect(normalizeBox({ x0: 1, y0: 2, x1: 3, y1: 4 })).toEqual({ left: 1, top: 2, right: 3, bottom: 4 })
    expect(normalizeBox({ left: 1, top: 2, right: 3, bottom: 4 })).toEqual({ left: 1, top: 2, right: 3, bottom: 4 })
  })

  it('returns null for unusable boxes', () => {
    expect(normalizeBox(null)).toBeNull()
    expect(normalizeBox('nope')).toBeNull()
    expect(normalizeBox([1, 2])).toBeNull()
  })
})

describe('normalizeLine / normalizePage', () => {
  it('normalizes confidence to 0..1 (0..100 scales tolerated)', () => {
    expect(normalizeLine({ text: 'x', confidence: 0.85, row: 0, box: [[0, 0], [1, 0], [1, 1], [0, 1]] })?.confidence).toBe(0.85)
    expect(normalizeLine({ text: 'x', confidence: 85, row: 0, box: null })?.confidence).toBe(0.85)
    expect(normalizeLine({ text: 'x', confidence: -3, row: 0, box: null })?.confidence).toBe(0)
  })

  it('rejects lines without usable text', () => {
    expect(normalizeLine({ text: '   ', confidence: 1, row: 0 })).toBeNull()
    expect(normalizeLine('not-an-object')).toBeNull()
    expect(normalizeLine(null)).toBeNull()
  })

  it('normalizes a full page and tolerates width/height absence', () => {
    const page = normalizePage({
      status: 'ok',
      lines: [{ text: 'a', confidence: 1, row: 0, box: [[0, 0], [9, 0], [9, 9], [0, 9]] }, { text: '' }],
      width: 100,
      height: 50,
    })
    expect(page?.lines).toHaveLength(1)
    expect(page?.width).toBe(100)
    expect(normalizePage({ lines: 'nope' })).toBeNull()
    expect(normalizePage(undefined)).toBeNull()
  })
})

describe('engine singleton', () => {
  it('creates the pipeline engine lazily and caches it', async () => {
    const engine = loadOcrEngine()
    expect(typeof engine.ensureReady).toBe('function')
    expect(typeof engine.recognize).toBe('function')
    expect(loadOcrEngine()).toBe(engine)
    disposeEngine()
    const fresh = loadOcrEngine()
    expect(fresh).not.toBe(engine)
  })

  it('describeProgress renders all stages bilingually', () => {
    expect(describeProgress({ stage: 'models', loaded: 1_000_000, total: 3_000_000 }).en).toContain('1.0/3.0 MB (33%)')
    expect(describeProgress({ stage: 'models', loaded: 9, total: 3 }).en).toContain('100%')
    expect(describeProgress({ stage: 'working' }).th).toContain('อ่านเอกสาร')
    expect(describeProgress({ stage: 'ready' }).en).toBe('Ready')
  })
})
