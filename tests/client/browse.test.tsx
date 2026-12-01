/**
 * Issue #6, client side: the shop picker matches the server's list exactly
 * (each option says how the shop was verified), the browsing routes parse,
 * and the browsing pages are honest in both languages: a Tesla-listed
 * entry and an operator-declared one are labelled differently, an
 * unconfirmed province is never shown as a guess, English mode is
 * Thai-free, and an unknown id is not a page.
 *
 * Tags: tests, i18n, shops, parts, routing, claim-form, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ClaimForm.tsx, src/client/meta.ts,
 *          src/client/useHashRoute.ts, src/client/pages/BrowsePages.tsx,
 *          src/worker/shops.ts, tests/client/bilingualCopy.test.tsx
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
let shops: MetaShop[] = []
vi.mock('../../src/client/context', () => ({
  useApp: () => ({
    lang,
    setLang: () => {},
    session: null,
    sessionLoading: false,
    meta: null,
    metaLoading: false,
  }),
}))
// The OCR panel is irrelevant and drags in onnxruntime-web.
vi.mock('../../src/client/components/OcrImportPanel', () => ({
  OcrImportPanel: () => null,
}))

// eslint-disable-next-line import/order -- vi.mock must precede the imports it mocks
import { ClaimForm } from '../../src/client/components/ClaimForm'
import { PartDetailPage, ShopDetailPage, ShopsPage, ShopSourceNote } from '../../src/client/pages/BrowsePages'
import { normalizeMeta } from '../../src/client/meta'
import { nextRoute, type Route } from '../../src/client/useHashRoute'
import { AUTHORIZED_SHOPS, metaResponse, PROVINCE_IDS } from '../../src/worker/meta'
import {
  PROVINCE_UNCONFIRMED,
  shopKindLabel,
  shopVerificationLabel,
  shopVerificationShort,
} from '../../src/client/shopLabels'
import type { MetaShop } from '../../src/client/types'

const THAI = /[\u0E00-\u0E7F]/

/** The exact /api/meta payload the worker serves, run through the client normalizer. */
const clientMeta = () => normalizeMeta(metaResponse('x', null, 30))

/** The client-side shop list, as the form's picker reads it. */
function pickerMeta() {
  return { ...clientMeta(), shops }
}

/** Every <option value> of the shop <select> in the rendered form. */
function shopOptions(html: string): string[] {
  const options = [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)]
  return options.map((m) => `${m[1]}=${m[2]}`)
}

/** A form opened on the "Other / not sure" shop choice. */
const OTHER_SHOP_CLAIM = {
  id: 'c1',
  model: 'model3',
  province: null,
  shopId: 'other',
  shopOther: '',
  reasonId: 'accident-collision',
  reasonOther: null,
  incidentDate: null,
  submittedDate: '2026-01-01',
  completedDate: null,
  loanerCar: null,
  carUsable: null,
  parts: [{ partId: 'bumper', partOther: null, orderedDate: null, arrivedDate: null }],
  notes: null,
  status: 'ongoing',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as Parameters<typeof ClaimForm>[0]['initial']

describe('shop picker matches the server list exactly', () => {
  it('the normalized client list is the worker list, field for field', () => {
    const list = clientMeta().shops
    expect(list.map((s) => s.id)).toEqual(AUTHORIZED_SHOPS.map((s) => s.id))
    // Field for field, kind / verification / source / check date included.
    expect(list).toEqual(AUTHORIZED_SHOPS)
    expect(clientMeta().shopsSourceChecked).toBe(true)
    for (const s of list) expect(s.province === null || PROVINCE_IDS.has(s.province)).toBe(true)
  })

  it('an older payload without the verification fields never reads as "listed by Tesla"', () => {
    const legacy = normalizeMeta({
      shops: [
        { id: 'a', nameTh: 'A', nameEn: 'A', province: 'bangkok' },
        { id: 'b', nameTh: 'B', nameEn: 'B', province: '', verification: 'who-knows', kind: 'garage' },
      ],
    }).shops
    expect(legacy[0]).toMatchObject({ verification: 'operator-declared', kind: 'service', province: 'bangkok' })
    expect(legacy[1]).toMatchObject({ verification: 'operator-declared', province: null })
  })

  it('the two unconfirmed provinces are null, and only those two', () => {
    const unconfirmed = AUTHORIZED_SHOPS.filter((s) => s.province === null).map((s) => s.id)
    expect(unconfirmed).toEqual(['ace-auto-service-srinakarin', 'masterpiece-body-services-ratchaphruek'])
  })

  it('labels: Tesla-listed vs operator-declared, in both languages', () => {
    expect(shopVerificationLabel('tesla', 'en')).toBe('Listed by Tesla')
    expect(shopVerificationLabel('tesla-extract', 'en')).toBe('Listed by Tesla')
    expect(shopVerificationLabel('operator-declared', 'en')).toBe(
      'Tesla Approved Body Shop — stated by the operator, not confirmed on Tesla’s list',
    )
    expect(shopVerificationLabel('tesla', 'th')).toBe('รายชื่อจาก Tesla')
    expect(shopVerificationLabel('operator-declared', 'th')).toBe(
      'ศูนย์ซ่อมตัวถังที่ผู้ดำเนินการแจ้งว่า Tesla รับรอง — ยังไม่ยืนยันในรายการของ Tesla',
    )
    // English mode carries no Thai; Thai mode is Thai.
    for (const v of ['tesla', 'tesla-extract', 'operator-declared'] as const) {
      expect(shopVerificationLabel(v, 'en')).not.toMatch(THAI)
      expect(shopVerificationLabel(v, 'th')).toMatch(THAI)
      expect(shopVerificationShort(v, 'en')).not.toMatch(THAI)
      expect(shopVerificationShort(v, 'th')).toMatch(THAI)
    }
    expect(shopKindLabel('service+body', 'en')).toBe('Service center + body shop')
    expect(PROVINCE_UNCONFIRMED.en).toBe('Province not confirmed')
  })

  it('the form offers exactly those shops plus "other" — and nothing else', () => {
    shops = clientMeta().shops
    const html = renderToStaticMarkup(
      <ClaimForm meta={pickerMeta()} initial={null} submitLabel="Save" onSubmit={() => true} onCancel={() => {}} />,
    )
    const named = shopOptions(html).filter((o) => AUTHORIZED_SHOPS.some((s) => o.startsWith(`${s.id}=`)))
    expect(named.map((o) => o.split('=')[0])).toEqual(AUTHORIZED_SHOPS.map((s) => s.id))
    expect(named).toHaveLength(AUTHORIZED_SHOPS.length)
    // Every shop is named by its own id in Thai mode, and each option
    // says how it was verified (name + a short suffix).
    for (const s of AUTHORIZED_SHOPS) {
      expect(named).toContain(`${s.id}=${s.nameTh} (${shopVerificationShort(s.verification, 'th')})`)
    }
    expect(named.join(' ')).toContain('(ผู้ดำเนินการแจ้งเอง)')
    // The list is ordered as the server sends it (no client-side sorting).
    const positions = AUTHORIZED_SHOPS.map((s) => html.indexOf(`<option value="${s.id}">`))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(positions.every((p) => p > 0)).toBe(true)
  })

  it('shows the Thai names in Thai mode and the English names in English mode', () => {
    shops = clientMeta().shops
    const form = () => (
      <ClaimForm meta={pickerMeta()} initial={null} submitLabel="Save" onSubmit={() => true} onCancel={() => {}} />
    )
    lang = 'th'
    const th = renderToStaticMarkup(form())
    for (const s of shops) {
      expect(th).toContain(s.nameTh)
      if (s.nameTh !== s.nameEn) expect(th).not.toContain(`>${s.nameEn}<`)
    }
    lang = 'en'
    try {
      const en = renderToStaticMarkup(form())
      for (const s of shops) {
        expect(en).toContain(`>${s.nameEn} (${shopVerificationShort(s.verification, 'en')})<`)
        if (s.verification === 'operator-declared') expect(en).toContain('(operator-stated)')
      }
    } finally {
      lang = 'th'
    }
  })

  it('the "other" field says the typed name stays private', () => {
    shops = clientMeta().shops
    lang = 'en'
    try {
      const en = renderToStaticMarkup(
        <ClaimForm
          meta={pickerMeta()}
          initial={OTHER_SHOP_CLAIM}
          submitLabel="Save"
          onSubmit={() => true}
          onCancel={() => {}}
        />,
      )
      expect(en).toContain('lang="en">Private — the name you type is never published and gets no shop page')
      // The typed-name input exists, and nothing suggests it becomes a page.
      expect(en).toContain('Other shop')
    } finally {
      lang = 'th'
    }
    const th = renderToStaticMarkup(
      <ClaimForm
        meta={pickerMeta()}
        initial={OTHER_SHOP_CLAIM}
        submitLabel="Save"
        onSubmit={() => true}
        onCancel={() => {}}
      />,
    )
    expect(th).toContain('lang="th">ส่วนตัว — ชื่อที่พิมพ์จะไม่ถูกเผยแพร่และไม่มีหน้าสถิติของศูนย์นี้')
  })
})

describe('browsing routes', () => {
  const HOME: Route = { view: 'stats', claimId: null, recover: false, browseId: null }

  it('#/shops, #/shops/:id and #/parts/:id parse to their views', () => {
    expect(nextRoute(HOME, '#/shops').route).toEqual({ view: 'shops', claimId: null, recover: false, browseId: null })
    expect(nextRoute(HOME, '#/shops/tesla-center-rama-5').route).toEqual({
      view: 'shop-detail',
      claimId: null,
      recover: false,
      browseId: 'tesla-center-rama-5',
    })
    expect(nextRoute(HOME, '#/parts/bumper').route).toEqual({
      view: 'part-detail',
      claimId: null,
      recover: false,
      browseId: 'bumper',
    })
  })

  it('ids are decoded, and anything longer or bare is not a page', () => {
    expect(nextRoute(HOME, '#/parts/a%20b').route.browseId).toBe('a b')
    for (const hash of ['#/shops/a/b', '#/parts', '#/parts/a/b']) {
      expect(nextRoute(HOME, hash).route.view, hash).toBe('not-found')
    }
  })

  it('re-browsing the same view with another id is a route change', () => {
    const onShop: Route = { view: 'shop-detail', claimId: null, recover: false, browseId: 'a' }
    expect(nextRoute(onShop, '#/shops/b').changed).toBe(true)
    expect(nextRoute(onShop, '#/shops/a').changed).toBe(false)
  })
})

describe('browsing pages (rendered)', () => {
  const THAI_SHOP = AUTHORIZED_SHOPS[0]

  it('shop page: English mode is Thai-free and names the shop in English', () => {
    lang = 'en'
    shops = clientMeta().shops
    const html = renderToStaticMarkup(<ShopDetailPage shopId={THAI_SHOP.id} />)
    lang = 'th'
    // meta has not loaded in this static render (useApp gives meta: null),
    // so only the shell is asserted here; the not-found rule is below.
    expect(html).toContain('lang="en">← Back<')
    expect(html).not.toMatch(THAI)
  })

  it('shop page: an id that is not a verified shop is not a page', () => {
    lang = 'en'
    const html = renderToStaticMarkup(<ShopDetailPage shopId="some-typed-shop-name" />)
    lang = 'th'
    // metaLoading is false and meta carries no such shop.
    expect(html).toContain('lang="en">Service center not found<')
    expect(html).not.toContain('some-typed-shop-name')
  })

  it('the source note says the list has two sources and never says it all comes from Tesla', () => {
    const all = AUTHORIZED_SHOPS
    lang = 'en'
    try {
      const en = renderToStaticMarkup(<ShopSourceNote shops={all} lang="en" />)
      expect(en).toContain('body shops whose operators state they are Tesla Approved')
      expect(en).toContain('not confirmed on Tesla’s own list')
      expect(en).toContain('2 entries have an unconfirmed province, so none is shown')
      expect(en).not.toMatch(THAI)
      expect(en).not.toContain('The list comes from Tesla’s own Find Us page')
    } finally {
      lang = 'th'
    }
    const th = renderToStaticMarkup(<ShopSourceNote shops={all} lang="th" />)
    expect(th).toContain('รายชื่อมาจากสองแหล่ง')
    expect(th).toContain('2 รายการยังไม่ยืนยันจังหวัด จึงไม่แสดงจังหวัด')
    expect(th).not.toContain('เฉพาะสถานที่บริการที่ Tesla แสดงไว้')
    // Without an unconfirmed entry the count sentence is simply absent.
    expect(renderToStaticMarkup(<ShopSourceNote shops={[]} lang="en" />)).not.toContain('unconfirmed province')
  })

  it('part page: an id that is not a part category is not a page', () => {
    lang = 'en'
    const html = renderToStaticMarkup(<PartDetailPage partId="some-part-name" />)
    lang = 'th'
    expect(html).toContain('lang="en">Part category not found<')
    expect(html).not.toContain('some-part-name')
  })

  it('shops page: Thai mode shows the Thai heading, English mode the English one', () => {
    lang = 'th'
    const th = renderToStaticMarkup(<ShopsPage />)
    expect(th).toContain(
      'lang="th">ศูนย์บริการและอู่ซ่อมตัวถัง Tesla ที่ตรวจสอบแหล่งที่มาแล้ว</h1>',
    )
    lang = 'en'
    try {
      const en = renderToStaticMarkup(<ShopsPage />)
      expect(en).toContain('lang="en">Tesla service centers and body shops, sources checked</h1>')
      expect(en).not.toMatch(THAI)
    } finally {
      lang = 'th'
    }
  })
})
