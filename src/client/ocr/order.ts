/**
 * Reading order, line grouping and junk filtering, ported from the model's
 * official runtime (line_engine: reading_order/_blocks/_gaps/_next_to/_prose/
 * _numbered_across/_enum/page_skew/line_height/_fragments/_vertical).
 *
 * Tags: ocr, layout, reading-order
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts
 */

import type { Quad } from './geom';

const hypot = (dx: number, dy: number) => Math.hypot(dx, dy);

export function lineHeight(boxes: Quad[]): number {
  const hs = boxes.map((b) => Math.max(hypot(b[0]![0]! - b[3]![0]!, b[0]![1]! - b[3]![1]!), 1.0));
  const lines = hs
    .map((h, i) => ({ h, wide: hypot(boxes[i]![1]![0]! - boxes[i]![0]![0]!, boxes[i]![1]![1]! - boxes[i]![0]![1]!) >= 2 * h }))
    .filter((x) => x.wide)
    .map((x) => x.h);
  const pool = lines.length >= 3 ? lines : hs;
  if (pool.length === 0) return 1.0;
  const sorted = [...pool].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Median text-line angle in degrees, from boxes at least 3x wider than tall. */
export function pageSkew(boxes: Quad[]): number {
  const angles: number[] = [];
  for (const b of boxes) {
    const dx = b[1]![0]! - b[0]![0]!;
    const dy = b[1]![1]! - b[0]![1]!;
    const h = hypot(b[0]![0]! - b[3]![0]!, b[0]![1]! - b[3]![1]!);
    if (hypot(dx, dy) >= 3 * Math.max(h, 1.0)) angles.push((Math.atan2(dy, dx) * 180) / Math.PI);
  }
  if (angles.length === 0) return 0;
  const sorted = [...angles].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** +1 taller than ratio x wide, -1 that much wider than tall, 0 otherwise. */
export function verticalOf(box: Quad, ratio: number): number {
  const w = hypot(box[0]![0]! - box[1]![0]!, box[0]![1]! - box[1]![1]!);
  const h = hypot(box[0]![0]! - box[3]![0]!, box[0]![1]! - box[3]![1]!);
  return h >= ratio * Math.max(w, 1.0) ? 1 : w >= ratio * Math.max(h, 1.0) ? -1 : 0;
}

interface Ext { x0: number; x1: number; y0: number; y1: number }

/**
 * Rows top to bottom, each left to right, in deskewed coordinates, block by
 * block (prose columns read one after the other; tables keep row order).
 */
export function readingOrder(boxes: Quad[], angle: number | null, texts: string[] | null): number[][] {
  if (boxes.length === 0) return [];
  const a = ((-(angle ?? pageSkew(boxes))) * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const pts = boxes.map((b) => b.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]));
  const ext: Ext[] = pts.map((p) => ({
    x0: Math.min(...p.map((q) => q[0]!)),
    x1: Math.max(...p.map((q) => q[0]!)),
    y0: Math.min(...p.map((q) => q[1]!)),
    y1: Math.max(...p.map((q) => q[1]!)),
  }));
  const hmed = lineHeight(boxes);
  const idx = boxes.map((_, i) => i);
  const blocks = columnsEnabled() ? blocksOf(idx, ext, hmed, texts, 0) : [idx];
  const cy = ext.map((e) => (e.y0 + e.y1) / 2);
  const rx = ext.map((e) => (e.x0 + e.x1) / 2);
  const hs = boxes.map((b) => Math.max(hypot(b[0]![0]! - b[3]![0]!, b[0]![1]! - b[3]![1]!), 1.0));
  const tol = 0.5 * hmed;
  const rows: number[][] = [];
  for (const blk of blocks) {
    const full = blk.filter((i) => hs[i]! >= 0.6 * hmed);
    const useFull = full.length > 0 ? full : blk;
    const fullSet = new Set(useFull);
    const small = blk.filter((i) => !fullSet.has(i));
    const brows: number[][] = [];
    for (const i of [...useFull].sort((p, q) => cy[p]! - cy[q]!)) {
      if (brows.length > 0) {
        const mean = brows[brows.length - 1]!.reduce((s, j) => s + cy[j]!, 0) / brows[brows.length - 1]!.length;
        if (Math.abs(cy[i]! - mean) <= tol) {
          brows[brows.length - 1]!.push(i);
          continue;
        }
      }
      brows.push([i]);
    }
    const centre = brows.map((r) => r.reduce((s, j) => s + cy[j]!, 0) / r.length);
    for (const i of small) {
      let bestR = -1;
      let bestD = Infinity;
      for (let r = 0; r < centre.length; r++) {
        const d = Math.abs(cy[i]! - centre[r]!);
        if (d < bestD) {
          bestD = d;
          bestR = r;
        }
      }
      if (bestR >= 0 && bestD <= tol + 0.5 * hs[i]!) brows[bestR]!.push(i);
      else {
        brows.push([i]);
        centre.push(cy[i]!);
      }
    }
    const order = brows.map((_, r) => r).sort((p, q) => centre[p]! - centre[q]!);
    for (const r of order) rows.push([...brows[r]!].sort((p, q) => rx[p]! - rx[q]!));
  }
  return rows;
}

// Multi-column splitting is only meaningful on dense pages; enabled always to
// mirror the reference runtime.
function columnsEnabled(): boolean {
  return true;
}

function gapsOf(iv: [number, number][], minGap: number): [number, number][] {
  const sorted = [...iv].sort((a, b) => a[0]! - b[0]!);
  const out: [number, number][] = [];
  let reach = sorted[0]![1]!;
  for (const [lo, hi] of sorted.slice(1)) {
    if (lo - reach >= minGap) out.push([reach, lo]);
    reach = Math.max(reach, hi!);
  }
  return out;
}

const DIGITS = new Set('0123456789๐๑๒๓๔๕๖๗๘๙'.split(''));
const ENUM = /^\s*\(?([0-9๐-๙]{1,4})\s*[.)]/;
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';

function enumOf(text: string): number | null {
  const m = ENUM.exec(text);
  if (!m) return null;
  let v = 0;
  for (const ch of m[1]!) {
    const i = '0123456789'.indexOf(ch);
    v = v * 10 + (i >= 0 ? i : THAI_DIGITS.indexOf(ch));
  }
  return v;
}

function numberedAcross(
  lcol: number[], rcol: number[], ext: Ext[], hmed: number, texts: string[] | null,
): boolean {
  if (texts === null) return false;
  let pairs = 0;
  for (const i of lcol) {
    const a = enumOf(texts[i]!);
    if (a === null) continue;
    const cy = (ext[i]!.y0 + ext[i]!.y1) / 2;
    for (const j of rcol) {
      if (enumOf(texts[j]!) === a + 1 && Math.abs((ext[j]!.y0 + ext[j]!.y1) / 2 - cy) <= 0.5 * hmed) {
        pairs++;
        break;
      }
    }
  }
  return pairs >= 0.5 * Math.min(lcol.length, rcol.length);
}

function prose(col: number[], ext: Ext[], hmed: number, texts: string[] | null): boolean {
  if (col.length < 12) return false;
  const widths = col.map((i) => ext[i]!.x1 - ext[i]!.x0);
  const span = Math.max(...col.map((i) => ext[i]!.x1)) - Math.min(...col.map((i) => ext[i]!.x0));
  const median = med(widths);
  if (median < 7 * hmed) return false;
  const wideShare = widths.filter((w) => w >= 0.75 * span).length / widths.length;
  if (wideShare < 0.5) return false;
  if (texts !== null) {
    const chars: string[] = [];
    for (const i of col) for (const c of texts[i]!) if (!/\s/.test(c)) chars.push(c);
    if (chars.length > 0) {
      const digitCount = chars.filter((c) => DIGITS.has(c)).length;
      if (digitCount > 0.3 * chars.length) return false;
    }
  }
  return true;
}

function med(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Recursive XY-cut into reading-order blocks (line_engine._blocks). */
function blocksOf(idx: number[], ext: Ext[], hmed: number, texts: string[] | null, depth: number): number[][] {
  if (idx.length < 6 || depth > 12) return [idx];
  const cuts: [number, number[], number[]][] = [];
  for (const [g0, g1] of gapsOf(idx.map((i) => [ext[i]!.x0, ext[i]!.x1] as [number, number]), 0.8 * hmed)) {
    const left = idx.filter((i) => ext[i]!.x1 <= g0);
    const right = idx.filter((i) => ext[i]!.x0 >= g1);
    const lcol = nextTo(left, ext, hmed, true);
    const rcol = nextTo(right, ext, hmed, false);
    if (prose(lcol, ext, hmed, texts) && prose(rcol, ext, hmed, texts) && !numberedAcross(lcol, rcol, ext, hmed, texts)) {
      cuts.push([g1 - g0, left, right]);
    }
  }
  if (cuts.length > 0) {
    let best = cuts[0]!;
    for (const c of cuts) if (c[0]! > best[0]!) best = c;
    return blocksOf(best[1]!, ext, hmed, texts, depth + 1).concat(blocksOf(best[2]!, ext, hmed, texts, depth + 1));
  }
  const hg = gapsOf(idx.map((i) => [ext[i]!.y0, ext[i]!.y1] as [number, number]), 0.8 * hmed);
  if (hg.length === 0) return [idx];
  let best = hg[0]!;
  for (const g of hg) if (g[1]! - g[0]! > best[1]! - best[0]!) best = g;
  const top = idx.filter((i) => ext[i]!.y1 <= best[0]!);
  const bottom = idx.filter((i) => ext[i]!.y0 >= best[1]!);
  return blocksOf(top, ext, hmed, texts, depth + 1).concat(blocksOf(bottom, ext, hmed, texts, depth + 1));
}

function nextTo(side: number[], ext: Ext[], hmed: number, gutterOnRight: boolean): number[] {
  if (side.length === 0) return side;
  const g = gapsOf(side.map((i) => [ext[i]!.x0, ext[i]!.x1] as [number, number]), 0.8 * hmed);
  if (g.length === 0) return side;
  if (gutterOnRight) {
    const last = g[g.length - 1]!;
    return side.filter((i) => ext[i]!.x0 >= last[1]!);
  }
  const first = g[0]!;
  return side.filter((i) => ext[i]!.x1 <= first[0]!);
}

/**
 * Boxes that are pieces of a neighbouring line (a stacked mark or a tail
 * detected on its own): at most 3 characters, under 35% of the page's line
 * height, and touching a full-height line above or below (_fragments).
 */
export function fragments(boxes: Quad[], texts: string[], confs: number[]): Set<number> {
  const out = new Set<number>();
  if (boxes.length < 3) return out;
  const hs = boxes.map((b) => hypot(b[0]![0]! - b[3]![0]!, b[0]![1]! - b[3]![1]!));
  const hmed = lineHeight(boxes);
  for (let i = 0; i < boxes.length; i++) {
    const nonSpace = texts[i]!.replaceAll(' ', '').length;
    if (hs[i]! >= 0.35 * hmed || nonSpace > 3) continue;
    const b = boxes[i]!;
    const x0 = Math.min(...b.map((p) => p[0]!));
    const x1 = Math.max(...b.map((p) => p[0]!));
    const y0 = Math.min(...b.map((p) => p[1]!));
    const y1 = Math.max(...b.map((p) => p[1]!));
    for (let j = 0; j < boxes.length; j++) {
      if (j === i || hs[j]! < 0.6 * hmed) continue;
      const c = boxes[j]!;
      const cx0 = Math.min(...c.map((p) => p[0]!));
      const cx1 = Math.max(...c.map((p) => p[0]!));
      const cy1 = Math.max(...c.map((p) => p[1]!));
      const cy0 = Math.min(...c.map((p) => p[1]!));
      if (cx0 <= x1 && x0 <= cx1 && Math.min(Math.abs(y0 - cy1), Math.abs(cy0 - y1)) <= 0.5 * hmed) {
        out.add(i);
        break;
      }
    }
  }
  return out;
}
