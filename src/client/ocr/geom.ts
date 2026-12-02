/**
 * Pure typed-array image + geometry primitives shared by the OCR pipeline
 * (browser worker and Node validation run the exact same code). Ports the
 * OpenCV/numpy operations used by the model's official runtime.
 *
 * Tags: ocr, image-processing
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts
 */

/** RGB, 3 bytes per pixel, row-major. */
export interface RgbImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/** 1 byte per pixel. */
export interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export type Quad = [number, number][]; // TL, TR, BR, BL

export function rgbToGray(img: RgbImage): GrayImage {
  const { width, height } = img;
  const out = new Uint8Array(width * height);
  const d = img.data;
  for (let i = 0, p = 0; i < out.length; i++, p += 3) {
    // cv2 BGR2GRAY weights (R/G/B order here).
    out[i] = (d[p]! * 0.299 + d[p + 1]! * 0.587 + d[p + 2]! * 0.114 + 0.5) | 0;
  }
  return { data: out, width, height };
}

export function grayToRgb(img: GrayImage): RgbImage {
  const out = new Uint8Array(img.width * img.height * 3);
  for (let i = 0; i < img.data.length; i++) {
    const v = img.data[i]!;
    out[i * 3] = v;
    out[i * 3 + 1] = v;
    out[i * 3 + 2] = v;
  }
  return { data: out, width: img.width, height: img.height };
}

/** Bilinear resize with cv2 border-replicate clamping (INTER_LINEAR). */
function resizeBilinear(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  const out = new Uint8Array(dw * dh * (src.length / (sw * sh) >= 3 ? 3 : 1));
  const ch = out.length / (dw * dh);
  const sx = dw > 1 ? (sw - 1) / (dw - 1) : 0;
  const sy = dh > 1 ? (sh - 1) / (dh - 1) : 0;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, y * sy);
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, x * sx);
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      for (let c = 0; c < ch; c++) {
        const a = src[(y0 * sw + x0) * ch + c]!;
        const b = src[(y0 * sw + x1) * ch + c]!;
        const e = src[(y1 * sw + x0) * ch + c]!;
        const f = src[(y1 * sw + x1) * ch + c]!;
        const top = a + (b - a) * wx;
        const bot = e + (f - e) * wx;
        out[(y * dw + x) * ch + c] = top + (bot - top) * wy + 0.5;
      }
    }
  }
  return out;
}

export function resizeRgb(src: RgbImage, dw: number, dh: number): RgbImage {
  return {
    data: resizeBilinear(src.data, src.width, src.height, dw, dh),
    width: dw,
    height: dh,
  };
}

export function resizeGray(src: GrayImage, dw: number, dh: number): GrayImage {
  return {
    data: resizeBilinear(src.data, src.width, src.height, dw, dh),
    width: dw,
    height: dh,
  };
}

/** np.rot90(img, 1) — counter-clockwise. */
export function rot90ccw(img: RgbImage): RgbImage {
  const { data, width: w, height: h } = img;
  const out = new Uint8Array(data.length);
  for (let y2 = 0; y2 < w; y2++) {
    for (let x2 = 0; x2 < h; x2++) {
      const si = (x2 * w + (w - 1 - y2)) * 3;
      const di = (y2 * h + x2) * 3;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
    }
  }
  return { data: out, width: h, height: w };
}

/** np.rot90(img, -1) — clockwise. */
export function rot90cw(img: RgbImage): RgbImage {
  const { data, width: w, height: h } = img;
  const out = new Uint8Array(data.length);
  for (let y2 = 0; y2 < w; y2++) {
    for (let x2 = 0; x2 < h; x2++) {
      const si = (y2 * w + (h - 1 - x2)) * 3;
      const di = (y2 * h + x2) * 3;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
    }
  }
  return { data: out, width: h, height: w };
}

export function flip180(img: RgbImage): RgbImage {
  const { data, width: w, height: h } = img;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((h - 1 - y) * w + (w - 1 - x)) * 3;
      const di = (y * w + x) * 3;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
    }
  }
  return { data: out, width: w, height: h };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const arr = [...values].sort((a, b) => a - b);
  const mid = arr.length >> 1;
  return arr.length % 2 ? arr[mid]! : (arr[mid - 1]! + arr[mid]!) / 2;
}

/**
 * cv2-style rotate about the image centre by `angleDeg` (positive = visually
 * counter-clockwise), canvas grown to fit, filled with the median border colour
 * (line_engine._deskew).
 */
export function deskewImage(img: RgbImage, angleDeg: number): RgbImage {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const { width: W, height: H } = img;
  const cx = W / 2;
  const cy = H / 2;
  const nW = Math.round(H * Math.abs(sin) + W * Math.abs(cos));
  const nH = Math.round(H * Math.abs(cos) + W * Math.abs(sin));
  // Median colour of the four border strips.
  const edge: number[][] = [[], [], [], []];
  for (let x = 0; x < W; x++) {
    for (const c of [0, 1, 2]) {
      edge[c]!.push(img.data[(0 * W + x) * 3 + c]!);
      edge[c]!.push(img.data[((H - 1) * W + x) * 3 + c]!);
    }
  }
  for (let y = 0; y < H; y++) {
    for (const c of [0, 1, 2]) {
      edge[c]!.push(img.data[(y * W + 0) * 3 + c]!);
      edge[c]!.push(img.data[(y * W + (W - 1)) * 3 + c]!);
    }
  }
  const fill = [median(edge[0]!), median(edge[1]!), median(edge[2]!)];
  const out = new Uint8Array(nW * nH * 3);
  for (let i = 0; i < out.length; i += 3) {
    out[i] = fill[0]!;
    out[i + 1] = fill[1]!;
    out[i + 2] = fill[2]!;
  }
  // cv2.getRotationMatrix2D((cx,cy), angle, 1): dst = M @ [x,y,1] with
  // alpha = cos, beta = sin; M maps source -> destination.
  const alpha = cos;
  const beta = sin;
  const m0 = alpha;
  const m1 = beta;
  const m2 = (1 - alpha) * cx - beta * cy + (nW / 2 - W / 2);
  const m3 = -beta;
  const m4 = alpha;
  const m5 = beta * cx + (1 - alpha) * cy + (nH / 2 - H / 2);
  for (let y = 0; y < nH; y++) {
    for (let x = 0; x < nW; x++) {
      // Inverse map destination -> source.
      const dx = x - m2;
      const dy = y - m5;
      const det = m0 * m4 - m1 * m3;
      const sxv = (m4 * dx - m1 * dy) / det;
      const syv = (-m3 * dx + m0 * dy) / det;
      const sx = Math.max(0, Math.min(W - 1, sxv));
      const sy = Math.max(0, Math.min(H - 1, syv));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const wx = sx - x0;
      const wy = sy - y0;
      const di = (y * nW + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = img.data[(y0 * W + x0) * 3 + c]!;
        const b = img.data[(y0 * W + x1) * 3 + c]!;
        const e = img.data[(y1 * W + x0) * 3 + c]!;
        const f = img.data[(y1 * W + x1) * 3 + c]!;
        const top = a + (b - a) * wx;
        const bot = e + (f - e) * wx;
        out[di + c] = top + (bot - top) * wy + 0.5;
      }
    }
  }
  return { data: out, width: nW, height: nH };
}

/** 3x3 affine matrix (row-major, [x,y,1] convention). */
export type Mat3 = number[]; // 9 entries

export function identity3(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function matMul(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
    }
  }
  return o;
}

export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}

export function apply3(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6]! * x + m[7]! * y + m[8]!;
  return [(m[0]! * x + m[1]! * y + m[2]!) / w, (m[3]! * x + m[4]! * y + m[5]!) / w];
}

/** Map from an image of (W,H) to np.rot90(image, k) coordinates. */
export function rot90Matrix(k: number, W: number, H: number): Mat3 {
  if (k === 1) return [0, 1, 0, -1, 0, W - 1, 0, 0, 1];
  if (k === -1) return [0, -1, H - 1, 1, 0, 0, 0, 0, 1];
  return [-1, 0, W - 1, 0, -1, H - 1, 0, 0, 1];
}

/**
 * Perspective-rectify a quad into a `w x h` line image (line_engine.crop_line).
 * Our quads are min-area rectangles, so the exact mapping is affine; sample
 * bilinearly with border-replicate.
 */
export function cropQuad(img: RgbImage, box: Quad, w: number, h: number): RgbImage {
  const out = new Uint8Array(Math.max(1, w) * Math.max(1, h) * 3);
  const tl = box[0]!;
  const tr = box[1]!;
  const br = box[2]!;
  const bl = box[3]!;
  const W = img.width;
  const H = img.height;
  for (let y = 0; y < h; y++) {
    const fy = y / h;
    for (let x = 0; x < w; x++) {
      const fx = x / w;
      const px = tl[0]! + fx * (tr[0]! - tl[0]!) + fy * (bl[0]! - tl[0]!);
      const py = tl[1]! + fx * (tr[1]! - tl[1]!) + fy * (bl[1]! - tl[1]!);
      const sx = Math.max(0, Math.min(W - 1, px));
      const sy = Math.max(0, Math.min(H - 1, py));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const wx = sx - x0;
      const wy = sy - y0;
      const di = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = img.data[(y0 * W + x0) * 3 + c]!;
        const b = img.data[(y0 * W + x1) * 3 + c]!;
        const e = img.data[(y1 * W + x0) * 3 + c]!;
        const f = img.data[(y1 * W + x1) * 3 + c]!;
        const top = a + (b - a) * wx;
        const bot = e + (f - e) * wx;
        out[di + c] = top + (bot - top) * wy + 0.5;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * line_engine._flatten: dark text on white from any line crop. Each column's
 * background is the median of the crop's top/bottom margin rows, smoothed with
 * a sliding median along the line; text is whatever differs from it.
 */
export function flattenGray(g: GrayImage): GrayImage {
  const { data, width: w, height: h } = g;
  const k = Math.max(2, Math.floor(h / 6));
  const bgCols = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const col: number[] = [];
    for (let y = 0; y < Math.min(k, h); y++) col.push(data[y * w + x]!);
    for (let y = Math.max(0, h - k); y < h; y++) col.push(data[y * w + x]!);
    bgCols[x] = median(col);
  }
  // Sliding median with window win (cv2.medianBlur over 3 identical rows
  // reduces to a 1-D median of the bg column values).
  const win = Math.max(3, Math.min(h | 1, 255));
  const half = win >> 1;
  const bg = new Float64Array(w);
  const winBuf: number[] = [];
  for (let x = 0; x < w; x++) {
    winBuf.push(bgCols[x]!);
    if (winBuf.length > win) winBuf.shift();
    bg[x] = median(winBuf);
  }
  // |g - bg| histogram -> 98th percentile (min 24).
  const hist = new Float64Array(256);
  const d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = Math.min(255, Math.abs(data[y * w + x]! - bg[x]!) | 0);
      d[y * w + x] = v;
      hist[v]++;
    }
  }
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i]!;
  let cum = 0;
  let hi = 24;
  for (let i = 0; i < 256; i++) {
    cum += hist[i]!;
    if (cum >= 0.98 * total) {
      hi = Math.max(i, 24);
      break;
    }
  }
  const out = new Uint8Array(w * h);
  const scale = 255 / hi;
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.max(0, Math.min(255, 255 - d[i]! * scale)) | 0;
  }
  return { data: out, width: w, height: h };
}
