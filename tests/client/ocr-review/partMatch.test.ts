/**
 * Part-kind matching for OCR rows: our own meta labels first, then Tesla's
 * part vocabulary ("LAMP ASY, HEADLAMP", "FRT FASCIA UPR ASSY", …). Without
 * the vocabulary nearly every imported Tesla row fell back to "other" and
 * the owner had to pick the kind by hand on each card.
 *
 * Tags: tests, ocr-review, part-matching, tesla-vocabulary
 * Model: glm-5.3-flash (ZCode)
 * Related: src/client/ocr-review/parse.ts (matchPartId, PART_SYNONYMS),
 *          src/worker/meta.ts (PARTS), tests/client/ocr.tesla-order.test.ts
 */

import { describe, expect, it } from 'vitest'
import { matchPartId } from '../../../src/client/ocr-review/parse'
import { PARTS } from '../../../src/worker/meta'

const REAL = PARTS // the exact list /api/meta serves

describe('matchPartId — Tesla part vocabulary', () => {
  it.each([
    ['LAMP ASY, HEADLAMP ECE RHD LH', 'lights'],
    ['LAMP ASY, FRONT LIGHTBAR', 'lights'],
    ['FRT FASCIA UPR ASSYL NON PERF GFSH, GFTX, FREM', 'bumper'],
    ['ASSEMBLY -HOOD', 'body-panel'],
    ['BATTERY PACK, LONG RANGE', 'battery'],
    ['WIRE HARNESS, FRONT', 'wiring'],
    ['CHARGE PORT, ASSEMBLY', 'charge-port'],
    ['WINDSHIELD, ACOUSTIC', 'windshield'],
    ['CONTROL ARM, LOWER', 'suspension'],
    ['TIRE, 255/45R19', 'wheels-tires'],
    ['CAMERA, SIDE REPEATER', 'sensors-cameras'],
    ['SEAT CUSHION, DRIVER', 'interior'],
    ['DRIVE UNIT, REAR', 'drive-unit'],
    ['GLASS ROOF, FRONT', 'glass-roof'],
  ])('%s -> %s', (text, expected) => {
    expect(matchPartId(`1906103-00-F ${text} Processing THB35,735.00`, REAL)).toBe(expected)
  })

  it('keeps our own meta labels working (thai and english)', () => {
    expect(matchPartId('เปลี่ยนกันชนหน้า', REAL)).toBe('bumper')
    expect(matchPartId('Wheels / tires', REAL)).toBe('wheels-tires')
  })

  it('prefers the specific phrase over a generic word', () => {
    expect(matchPartId('STEERING WHEEL, HEATED', REAL)).toBe('interior')
    expect(matchPartId('GLASS ROOF PANEL', REAL)).toBe('glass-roof')
    expect(matchPartId('TAIL LAMP PANEL', REAL)).toBe('lights')
  })

  it('matches whole words only', () => {
    // "trim" must not read as "rim"; a known label still decides the row.
    expect(matchPartId('TRIM, INTERIOR', REAL)).toBe('interior')
    expect(matchPartId('WIRELESS MODULE', REAL)).toBeNull()
    expect(matchPartId('LIGHTBAR BRACKET', REAL)).toBe('lights')
  })

  it('returns null for wording it does not know, leaving the choice to the owner', () => {
    expect(matchPartId('MODULE, GENERIC', REAL)).toBeNull()
    expect(matchPartId('', REAL)).toBeNull()
  })

  it('ignores vocabulary for kinds the deployment does not offer', () => {
    const onlyLights = REAL.filter((p) => p.id === 'lights' || p.id === 'other')
    expect(matchPartId('LAMP ASY, HEADLAMP', onlyLights)).toBe('lights')
    expect(matchPartId('BATTERY PACK', onlyLights)).toBeNull()
  })
})
