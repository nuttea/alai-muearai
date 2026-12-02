/**
 * DB detector post-processing, ported from the model's official runtime
 * (line_engine.detect/order_points/_mini_box/_box_score/_unclip): probability
 * map -> thresholded bitmap -> contours (foreground components AND enclosed
 * holes, matching cv2.findContours(RETR_LIST)) -> min-area rect -> box score ->
 * unclip -> rectify. pyclipper is replaced by exact rectangle expansion: the
 * offset of a rectangle under JT_ROUND has the expanded rectangle as its
 * min-area rect, which is all the runtime ever consumes.
 *
 * Tags: ocr, detection, post-processing
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts
 */

import type { Quad } from './geom';

export interface Rect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Angle of the w-axis, radians. */
  theta: number;
}

/**(order_points) 4 pts -> TL, TR, BR, BL. */
export function orderPoints(pts: [number, number][]): Quad {
  const sorted = [...pts].sort((a, b) => a[0]! - b[0]!);
  const left = sorted.slice(0, 2).sort((a, b) => a[1]! - b[1]!);
  const right = sorted.slice(2).sort((a, b) => a[1]! - b[1]!);
  return [left[0]!, right[0]!, right[1]!, left[1]!];
}

export function rectToQuad(r: Rect): Quad {
  const c = Math.cos(r.theta);
  const s = Math.sin(r.theta);
  const hw = r.w / 2;
  const hh = r.h / 2;
  return orderPoints([
    [r.cx + -hw * c - -hh * s, r.cy + -hw * s + -hh * c],
    [r.cx + hw * c - -hh * s, r.cy + hw * s + -hh * c],
    [r.cx + hw * c - hh * s, r.cy + hw * s + hh * c],
    [r.cx + -hw * c - hh * s, r.cy + -hw * s + hh * c],
  ]);
}

/**
 * Min-area rectangle of a point set: convex hull (Andrew monotone chain) then
 * rotating-calipers-style scan over hull edges (cv2.minAreaRect equivalent).
 */
export function minAreaRect(points: [number, number][]): Rect | null {
  if (points.length < 3) return null;
  // Dedupe.
  const seen = new Set<string>();
  const pts = points.filter((p) => {
    const key = `${p[0]},${p[1]}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (pts.length < 3) return null;
  const hull = convexHull(pts);
  if (hull.length < 3) return null;
  let best: Rect | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const dx = b[0]! - a[0]!;
    const dy = b[1]! - a[1]!;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const ux = dx / len;
    const uy = dy / len;
    // Normal (rotate u by -90: image coords y-down).
    const vx = uy;
    const vy = -ux;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const pu = (p[0]! - a[0]!) * ux + (p[1]! - a[1]!) * uy;
      const pv = (p[0]! - a[0]!) * vx + (p[1]! - a[1]!) * vy;
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      // Centre of the rect in original coordinates.
      const midU = (minU + maxU) / 2;
      const midV = (minV + maxV) / 2;
      const cx = a[0]! + midU * ux + midV * vx;
      const cy = a[1]! + midU * uy + midV * vy;
      best = { cx, cy, w, h, theta: Math.atan2(uy, ux) };
    }
  }
  return best;
}

function convexHull(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
  const cross = (o: number[], a: number[], b: number[]) =>
    (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Mean probability inside the rectangle polygon (_box_score). */
export function boxScore(prob: { data: Float32Array; width: number; height: number }, quad: Quad): number {
  const { data, width: w, height: h } = prob;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of quad) {
    minX = Math.min(minX, p[0]!);
    maxX = Math.max(maxX, p[0]!);
    minY = Math.min(minY, p[1]!);
    maxY = Math.max(maxY, p[1]!);
  }
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(minX)));
  const x1 = Math.max(0, Math.min(w - 1, Math.ceil(maxX)));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(minY)));
  const y1 = Math.max(0, Math.min(h - 1, Math.ceil(maxY)));
  // Rectangle frame: TL, TR, BL corners define axes.
  const tl = quad[0]!;
  const tr = quad[1]!;
  const bl = quad[3]!;
  const ux = tr[0]! - tl[0]!;
  const uy = tr[1]! - tl[1]!;
  const vx = bl[0]! - tl[0]!;
  const vy = bl[1]! - tl[1]!;
  const uu = ux * ux + uy * uy;
  const vv = vx * vx + vy * vy;
  if (uu < 1e-9 || vv < 1e-9) return 0;
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - tl[0]!;
      const dy = y - tl[1]!;
      const fu = (dx * ux + dy * uy) / uu;
      const fv = (dx * vx + dy * vy) / vv;
      if (fu >= 0 && fu <= 1 && fv >= 0 && fv <= 1) {
        sum += data[y * w + x]!;
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Contours of a binary bitmap as min-area rects: every foreground connected
 * component (8-connectivity, as cv2 uses for findContours on the mask) plus
 * every enclosed background region (holes), mirroring RETR_LIST.
 */
export function bitmapRects(bitmap: Uint8Array, width: number, height: number, maxCandidates: number): Rect[] {
  const rects: Rect[] = [];
  // 8-connected foreground components.
  const label = new Int32Array(width * height).fill(-1);
  const stack: number[] = [];
  let n = 0;
  const component: [number, number][] = [];
  for (let i = 0; i < bitmap.length; i++) {
    if (bitmap[i] === 0 || label[i] !== -1) continue;
    component.length = 0;
    stack.push(i);
    label[i] = n;
    while (stack.length > 0) {
      const p = stack.pop()!;
      component.push([p % width, (p / width) | 0]);
      const px = p % width;
      const py = (p / width) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (bitmap[q] === 1 && label[q] === -1) {
            label[q] = n;
            stack.push(q);
          }
        }
      }
    }
    const r = minAreaRect(component);
    if (r) rects.push(r);
    n++;
  }
  // Enclosed background regions (holes) — 4-connected like cv2.
  const hlabel = new Int32Array(width * height).fill(-1);
  for (let i = 0; i < bitmap.length; i++) {
    if (bitmap[i] !== 0 || hlabel[i] !== -1) continue;
    component.length = 0;
    stack.push(i);
    hlabel[i] = 0;
    let touchesBorder = false;
    while (stack.length > 0) {
      const p = stack.pop()!;
      const px = p % width;
      const py = (p / width) | 0;
      component.push([px, py]);
      if (px === 0 || py === 0 || px === width - 1 || py === height - 1) touchesBorder = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = px + dx;
        const ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const q = ny * width + nx;
        if (bitmap[q] === 0 && hlabel[q] === -1) {
          hlabel[q] = 0;
          stack.push(q);
        }
      }
    }
    if (!touchesBorder && component.length >= 3) {
      const r = minAreaRect(component);
      if (r) rects.push(r);
    }
  }
  return rects.length > maxCandidates ? rects.slice(0, maxCandidates) : rects;
}

/** Expand a rectangle by the DB unclip offset d = area * ratio / perimeter. */
export function unclipRect(r: Rect, ratio: number): Rect | null {
  const area = r.w * r.h;
  const perimeter = 2 * (r.w + r.h);
  if (perimeter === 0) return null;
  const d = (area * ratio) / perimeter;
  return { cx: r.cx, cy: r.cy, w: r.w + 2 * d, h: r.h + 2 * d, theta: r.theta };
}
