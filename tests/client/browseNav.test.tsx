/**
 * The Insights page's reference-data navigation (shops list, part categories)
 * is rendered whenever the lists are non-empty — independent of whether
 * public figures are published. With STATS_ENABLED off (production) those
 * pages would otherwise be reachable only by deep link.
 *
 * Rendered statically: the stats request lives in an effect that never runs
 * under renderToStaticMarkup, so the page is in its "figures not loaded"
 * state here — exactly the state in which the links must still be there.
 *
 * Tags: tests, routing, shops, parts, navigation, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/StatsPage.tsx, src/client/pages/BrowsePages.tsx,
 *   e2e/browse.spec.ts
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

let lang: 'th' | 'en' = 'th'
let shops: { id: string; nameTh: string; nameEn: string }[] = []
let parts: { id: string; th: string; en: string }[] = []

vi.mock('../../src/client/context', () => ({
  useApp: () => ({
    lang,
    setLang: () => {},
    session: null,
    sessionLoading: false,
    meta: { shops, parts },
    metaLoading: false,
  }),
}))

// eslint-disable-next-line import/order -- vi.mock must precede the import it mocks
import { StatsPage } from '../../src/client/pages/StatsPage'

const THAI = /[\u0E00-\u0E7F]/

const SHOP = { id: 'tesla-center-rama-5', nameTh: 'Tesla Center Rama 5, Nonthaburi', nameEn: 'Tesla Center Rama 5, Nonthaburi' }
const PART = { id: 'bumper', th: 'กันชน', en: 'Bumper' }

function withLists(lists: { shops?: typeof shops; parts?: typeof parts }, render: () => string): string {
  shops = lists.shops ?? []
  parts = lists.parts ?? []
  try {
    return render()
  } finally {
    shops = []
    parts = []
  }
}

describe('Insights page: browsing links do not depend on published figures', () => {
  it('links to the shops list, every shop and every part category are present with no figures on the page', () => {
    const html = withLists({ shops: [SHOP], parts: [PART] }, () => renderToStaticMarkup(<StatsPage />))
    expect(html).toContain('href="#/shops"')
    expect(html).toContain('href="#/shops/tesla-center-rama-5"')
    expect(html).toContain('href="#/parts/bumper"')
    // No figures were rendered (the stats request has not answered).
    expect(html).not.toContain('Claims tracked')
  })

  it('English mode shows the English headings and names, and no Thai', () => {
    lang = 'en'
    try {
      const html = withLists({ shops: [SHOP], parts: [PART] }, () => renderToStaticMarkup(<StatsPage />))
      expect(html).toContain('lang="en">Browse deeper<')
      expect(html).toContain('lang="en">Service centers<')
      expect(html).toContain('lang="en">Part categories<')
      expect(html).toContain('lang="en">Bumper<')
      expect(html).toContain('lang="en">All service centers<')
      expect(html).not.toMatch(THAI)
    } finally {
      lang = 'th'
    }
  })

  it('Thai mode shows the Thai headings and names', () => {
    const html = withLists({ shops: [SHOP], parts: [PART] }, () => renderToStaticMarkup(<StatsPage />))
    expect(html).toContain('lang="th">ศูนย์บริการ<')
    expect(html).toContain('lang="th">หมวดอะไหล่<')
    expect(html).toContain('lang="th">กันชน<')
  })

  it('each list renders on its own, and nothing renders with both empty', () => {
    const shopsOnly = withLists({ shops: [SHOP] }, () => renderToStaticMarkup(<StatsPage />))
    expect(shopsOnly).toContain('href="#/shops"')
    expect(shopsOnly).not.toContain('href="#/parts/')
    const partsOnly = withLists({ parts: [PART] }, () => renderToStaticMarkup(<StatsPage />))
    expect(partsOnly).toContain('href="#/parts/bumper"')
    expect(partsOnly).not.toContain('href="#/shops"')
    const empty = withLists({}, () => renderToStaticMarkup(<StatsPage />))
    expect(empty).not.toContain('href="#/shops')
    expect(empty).not.toContain('href="#/parts/')
    expect(empty).not.toContain('Browse deeper')
  })
})
