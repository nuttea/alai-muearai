/**
 * Build every raster icon in public/icons/ from the three vector marks.
 *
 *   node scripts/build-icons.mjs            (also: npm run icons)
 *
 * Sources of truth: mark.svg (full detail, used in the app header on the
 * dark interface), mark-small.svg (32px and up) and mark-16.svg (the 16px
 * favicon, drawn on the pixel grid). Everything below is generated — edit the
 * SVGs, never the PNGs.
 *
 * The mark is "the gap we fill together": a car whose front panel has not
 * arrived (the outline) and the owners, as dots, coming in to fill it.
 *
 * Two colourways of the same drawing:
 *   dark   — off-white car, amber outline, green/peach dots; for the app's
 *            near-black interface and for favicons (the tab strip is dark)
 *   light  — the concept's own palette: indigo car, coral outline, mint and
 *            peach dots on a sand tile; for home-screen icons, where a
 *            near-black tile disappears
 *
 *   favicon-16.png, favicon-32.png   dark palette on the dark tile
 *   apple-touch-icon.png 180         light palette (iOS fills transparency
 *                                    with black, so a tile is used on purpose)
 *   icon-192.png, icon-512.png       launcher icons, purpose "any"
 *   icon-maskable-512.png            full-bleed tile with the mark inside the
 *                                    80% safe circle Android may crop to
 *
 * Rendering goes through Playwright's Chromium, which the project already
 * installs for its browser tests. Pass --preview <dir> to also write a
 * contact sheet (all sizes, both colourways) for eyeballing.
 *
 * Tags: icons, favicon, pwa, logo, playwright
 * Model: glm-5.4 (ZCode)
 * Related: public/icons/mark.svg, public/icons/mark-small.svg,
 *   public/icons/mark-16.svg, public/manifest.webmanifest, index.html,
 *   THIRD_PARTY_NOTICES.md (section 5)
 */

import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const ROOT = join(process.cwd(), 'public', 'icons')
const DARK_TILE = '#101215'
const LIGHT_TILE = '#F5E6D8'

/** Concept-6 palette, keyed by the colour each element has in the SVGs. */
const LIGHT_PALETTE = new Map([
  ['#F4F4F5', '#262A5C'], // the car
  ['#D9A94E', '#EE7F5B'], // the panel that has not arrived
  ['#4CC38A', '#34B98F'], // an owner
  ['#E8A08A', '#F3A983'], // an owner
])

const dataUrl = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const recolour = (svg) => svg.replace(/#(?:F4F4F5|D9A94E|4CC38A|E8A08A)/g, (hex) => LIGHT_PALETTE.get(hex))

async function main() {
  const previewAt = process.argv.indexOf('--preview')
  const previewDir = previewAt === -1 ? null : process.argv[previewAt + 1]

  const read = (name) => readFile(join(ROOT, name), 'utf8')
  const [full, small, tiny] = await Promise.all([
    read('mark.svg'),
    read('mark-small.svg'),
    read('mark-16.svg'),
  ])
  const dark = { full: dataUrl(full), small: dataUrl(small) }
  const light = { full: dataUrl(recolour(full)), small: dataUrl(recolour(small)) }

  const browser = await chromium.launch()

  /** One PNG: `size`×`size`, the mark scaled to `scale` of it, on `tile`. */
  async function render(name, size, url, { scale = 1, tile }) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    })
    const inner = size * scale
    const margin = (size - inner) / 2
    await page.setContent(
      `<style>html,body{margin:0;background:${tile};width:100%;height:100%}` +
        `img{position:absolute;left:${margin}px;top:${margin}px;width:${inner}px;height:${inner}px}</style>` +
        `<img src="${url}">`,
    )
    await page.evaluate(() => document.images[0].decode())
    await page.screenshot({ path: join(ROOT, name), type: 'png' })
    await page.close()
    console.log(
      `${name.padEnd(24)} ${size}x${size}${scale !== 1 ? ` mark ${(scale * 100).toFixed(0)}%` : ''}`,
    )
  }

  // Favicons: dark palette, because browser tab strips are dark.
  await render('favicon-16.png', 16, dataUrl(tiny), { tile: DARK_TILE })
  await render('favicon-32.png', 32, dark.small, { tile: DARK_TILE })
  // Home-screen icons: the concept's light palette.
  await render('apple-touch-icon.png', 180, light.full, { scale: 0.94, tile: LIGHT_TILE })
  await render('icon-192.png', 192, light.full, { scale: 0.94, tile: LIGHT_TILE })
  await render('icon-512.png', 512, light.full, { scale: 0.94, tile: LIGHT_TILE })
  await render('icon-maskable-512.png', 512, light.full, { scale: 0.8, tile: LIGHT_TILE })

  if (previewDir) {
    await mkdir(previewDir, { recursive: true })
    const page = await browser.newPage({ viewport: { width: 780, height: 640 } })
    const sizes = [16, 32, 48, 64, 128, 256]
    const row = (tile, marks) =>
      `<div style="display:flex;align-items:center;gap:40px;padding:22px 30px;background:${tile}">` +
      sizes
        .map((s) => {
          const url = s === 16 ? dataUrl(tiny) : s <= 32 ? marks.small : marks.full
          return `<img src="${url}" style="width:${s}px;height:${s}px">`
        })
        .join('') +
      `</div>`
    const both = (marks) => row('#000', marks) + row('#F4F4F5', marks)
    await page.setContent(
      `<style>html,body{margin:0}img{display:block}</style>` +
        both(dark) +
        `<div style="height:16px"></div>` +
        both(light),
    )
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
    await page.screenshot({ path: join(previewDir, 'contact-sheet.png') })
    await page.close()
    console.log(`preview → ${join(previewDir, 'contact-sheet.png')}`)
  }

  await browser.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
