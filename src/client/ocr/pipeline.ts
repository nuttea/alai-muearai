/**
 * OpenThai2.0-OCR-Text browser pipeline — a faithful TypeScript port of the
 * model's official Python runtime (runtime/line_engine.py, LineOCR): DB text
 * line detector + CTC line recognizer over injected ONNX sessions, orientation
 * correction, deskew, blank-gap line splitting, reading order, junk filters,
 * word boxes. Environment-agnostic: sessions are injected, pixels are plain
 * typed arrays, so the same code runs in the browser worker and in the Node
 * validation harness.
 *
 * Tags: ocr, thai, onnx, pipeline
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/contract.ts, src/client/ocr/worker.ts
 */

import type { OcrLine, OcrPageResult, OcrWord } from './contract';
import {
  type GrayImage,
  type Mat3,
  type Quad,
  type RgbImage,
  apply3,
  cropQuad,
  deskewImage,
  flattenGray,
  flip180,
  grayToRgb,
  identity3,
  invert3,
  matMul,
  rgbToGray,
  rot90cw,
  rot90ccw,
  rot90Matrix,
  resizeGray,
  resizeRgb,
} from './geom';
import { bitmapRects, boxScore, orderPoints, rectToQuad, unclipRect, type Rect } from './detPost';
import { ctcDetail, wordsOf, type CharSpan } from './ctc';
import { fragments, lineHeight, pageSkew, readingOrder, verticalOf } from './order';
import { canonical, fixScripts, invalidShare } from './thaiText';

/** Minimal session interface implemented by the browser worker and the Node harness. */
export interface OcrSession {
  /** Run one input; returns the first output as flat data. */
  run(data: Float32Array, dims: number[]): Promise<Float32Array>;
}

export interface OcrConfig {
  det: {
    limit: number;
    thresh: number;
    boxThresh: number;
    unclip: number;
    minSize: number;
    maxCandidates: number;
    vPad: number;
    splitGap: number;
  };
  rec: {
    height: number;
    maxW: number;
    batch: number;
    dropBelow: number;
    minChars: number;
    junkBelow: number;
    junkInvalid: number;
    color: 'flatten' | 'gray' | 'stretch' | 'bgr';
  };
  ori: { enabled: boolean; sample: number; flipBelow: number; flipMargin: number; deskewAbove: number };
  join: { thaiNoSpace: boolean };
}

export const DEFAULT_CONFIG: OcrConfig = {
  det: { limit: 1280, thresh: 0.2, boxThresh: 0.4, unclip: 1.4, minSize: 3, maxCandidates: 3000, vPad: 0, splitGap: 1.2 },
  rec: { height: 48, maxW: 3200, batch: 16, dropBelow: 0.8, minChars: 2, junkBelow: 0.9, junkInvalid: 0.05, color: 'flatten' },
  ori: { enabled: true, sample: 8, flipBelow: 0.8, flipMargin: 0.15, deskewAbove: 2.5 },
  join: { thaiNoSpace: false },
};

// det.yml PostProcess overrides thresh/box_thresh/unclip_ratio; config.json
// overrides the rec filters + colour mode. Both are already folded into
// DEFAULT_CONFIG (thresh 0.2, boxThresh 0.4, unclip 1.4 from det.yml;
// dropBelow 0.8, junkBelow 0.9, junkInvalid 0.05, minChars 2, color flatten
// from the repo's config.json).

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

interface RecResult {
  text: string;
  confidence: number;
  chars: CharSpan[] | null;
}

interface WorkBox {
  quad: Quad;
  rec: RecResult;
}

export class LineOcr {
  readonly config: OcrConfig;
  readonly chars: string[];
  constructor(
    private readonly det: OcrSession,
    private readonly rec: OcrSession,
    dictChars: string[],
    configOverrides?: Partial<OcrConfig>,
  ) {
    this.config = mergeConfig(DEFAULT_CONFIG, configOverrides);
    // CTC classes: 0 = blank, then the dictionary, then the appended space.
    this.chars = ['', ...dictChars, ' '];
  }

  get classCount(): number {
    return this.chars.length;
  }

  // -- detection -----------------------------------------------------------

  async detect(img: RgbImage): Promise<Quad[]> {
    const c = this.config.det;
    const H0 = img.height;
    const W0 = img.width;
    // White border so edge-touching text still forms closed regions.
    const pad = Math.max(8, Math.floor(0.05 * Math.min(H0, W0)));
    const pw = W0 + 2 * pad;
    const ph = H0 + 2 * pad;
    const padded = new Uint8Array(pw * ph * 3).fill(255);
    for (let y = 0; y < H0; y++) {
      const si = y * W0 * 3;
      const di = ((y + pad) * pw + pad) * 3;
      padded.set(img.data.subarray(si, si + W0 * 3), di);
    }
    const h = ph;
    const w = pw;
    const s = c.limit > 0 ? Math.min(c.limit / Math.max(h, w), 4.0) : 1.0;
    const rh = Math.max(32, Math.round((h * s) / 32) * 32);
    const rw = Math.max(32, Math.round((w * s) / 32) * 32);
    const scaled = resizeRgb(padded.length === pw * ph * 3 ? { data: padded, width: pw, height: ph } : img, rw, rh);
    // Normalize to CHW float.
    const x = new Float32Array(3 * rh * rw);
    for (let y = 0; y < rh; y++) {
      for (let xx = 0; xx < rw; xx++) {
        const p = (y * rw + xx) * 3;
        for (let ch = 0; ch < 3; ch++) {
          x[ch * rh * rw + y * rw + xx] = (scaled.data[p + ch]! / 255 - DET_MEAN[ch]!) / DET_STD[ch]!;
        }
      }
    }
    const out = await this.det.run(x, [1, 3, rh, rw]);
    const prob = { data: out, width: rw, height: rh };
    const bitmap = new Uint8Array(rw * rh);
    for (let i = 0; i < bitmap.length; i++) bitmap[i] = out[i]! > c.thresh ? 1 : 0;
    const sx = w / rw;
    const sy = h / rh;
    const rects = bitmapRects(bitmap, rw, rh, c.maxCandidates);
    const boxes: Quad[] = [];
    for (const rect of rects) {
      if (Math.min(rect.w, rect.h) < c.minSize) continue;
      let quad = rectToQuad(rect);
      if (boxScore(prob, quad) < c.boxThresh) continue;
      const big = unclipRect(rect, c.unclip);
      if (big === null) continue;
      if (Math.min(big.w, big.h) < c.minSize + 2) continue;
      quad = rectToQuad(big);
      for (const p of quad) {
        p[0] = Math.max(0, Math.min(W0 - 1, p[0]! * sx - pad));
        p[1] = Math.max(0, Math.min(H0 - 1, p[1]! * sy - pad));
      }
      if (c.vPad > 0) {
        const hh = Math.max(Math.hypot(quad[0]![0]! - quad[3]![0]!, quad[0]![1]! - quad[3]![1]!), 1.0) * (c.vPad / 2);
        for (const idx of [0, 1]) quad[idx]![1] = Math.max(0, quad[idx]![1]! - hh);
        for (const idx of [2, 3]) quad[idx]![1] = Math.min(H0 - 1, quad[idx]![1]! + hh);
      }
      const xs = quad.map((p) => p[0]!);
      const ys = quad.map((p) => p[1]!);
      if (Math.max(...xs) - Math.min(...xs) >= 2 && Math.max(...ys) - Math.min(...ys) >= 2) boxes.push(quad);
    }
    return boxes;
  }

  // -- recognition ---------------------------------------------------------

  /** Line crop -> flattened/rec-ready crop (colour mode from config). */
  private prepCrop(crop: RgbImage): RgbImage {
    const mode = this.config.rec.color;
    if (mode === 'bgr' || crop.data.length === 0) return crop;
    const g = rgbToGray(crop);
    if (mode === 'gray') return grayToRgb(g);
    if (mode === 'flatten') return grayToRgb(flattenGray(g));
    // stretch
    const hist = new Float64Array(256);
    for (const v of g.data) hist[v]++;
    let cum = 0;
    let lo = 0;
    let medV = 0;
    let hi = 255;
    for (let i = 0; i < 256; i++) {
      cum += hist[i]!;
      if (cum >= 0.02 * g.data.length && lo === 0) lo = i;
      if (cum >= 0.5 * g.data.length && medV === 0) medV = i;
      if (cum >= 0.98 * g.data.length) {
        hi = i;
        break;
      }
    }
    const lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      let v = i;
      if (hi - lo >= 16) v = Math.max(0, Math.min(255, ((i - lo) * 255) / (hi - lo)));
      lut[i] = v;
    }
    if (lut[medV]! < 128) {
      for (let i = 0; i < 256; i++) lut[i] = 255 - lut[i]!;
    }
    const out = new Uint8Array(g.data.length);
    for (let i = 0; i < out.length; i++) out[i] = lut[g.data[i]!]!;
    return grayToRgb({ data: out, width: g.width, height: g.height });
  }

  /**
   * Recognize crops (line_engine.recognize_detail): height 48, width follows
   * the line, batched by width ratio, greedy CTC with per-char spans.
   */
  async recognizeDetail(crops: RgbImage[]): Promise<RecResult[]> {
    const c = this.config.rec;
    const H = c.height;
    const prepared: RgbImage[] = [];
    for (const crop of crops) {
      if (c.color === 'flatten') {
        const scaleH = Math.max(1, Math.ceil((H * crop.width) / Math.max(crop.height, 1)));
        prepared.push(this.prepCrop(resizeRgb(crop, scaleH, H)));
      } else {
        prepared.push(this.prepCrop(crop));
      }
    }
    const ratios = prepared.map((cr) => cr.width / Math.max(cr.height, 1));
    const out: RecResult[] = crops.map(() => ({ text: '', confidence: 0, chars: null }));
    const order = ratios.map((_, i) => i).sort((a, b) => ratios[a]! - ratios[b]!);
    for (let b = 0; b < order.length; b += c.batch) {
      const idx = order.slice(b, b + c.batch);
      let maxRatio = 0;
      for (const i of idx) maxRatio = Math.max(maxRatio, ratios[i]!);
      const W = Math.min(c.maxW, Math.max(16, Math.ceil(H * maxRatio)));
      const batch = new Float32Array(idx.length * 3 * H * W); // zeros = mid-grey
      const widths: number[] = [];
      for (let n = 0; n < idx.length; n++) {
        const crop = prepared[idx[n]!]!;
        const rw = Math.min(W, Math.max(1, Math.ceil(H * ratios[idx[n]!]!)));
        widths.push(rw);
        const im = resizeRgb(crop, rw, H);
        for (let y = 0; y < H; y++) {
          for (let xx = 0; xx < rw; xx++) {
            const p = (y * rw + xx) * 3;
            for (let ch = 0; ch < 3; ch++) {
              batch[((n * 3 + ch) * H + y) * W + xx] = (im.data[p + ch]! / 255 - 0.5) / 0.5;
            }
          }
        }
      }
      const probs = await this.rec.run(batch, [idx.length, 3, H, W]);
      // Output: [N, T, classes], T = W / 8.
      const classes = this.classCount;
      const T = Math.floor(probs.length / (idx.length * classes));
      for (let n = 0; n < idx.length; n++) {
        const row = probs.subarray(n * T * classes, (n + 1) * T * classes);
        const d = ctcDetail(row, T, classes, W / T, widths[n]!, this.chars);
        out[idx[n]!] = { text: d.text, confidence: d.confidence, chars: d.chars };
      }
    }
    return out;
  }

  private async recognize(crops: RgbImage[]): Promise<[string, number][]> {
    const res = await this.recognizeDetail(crops);
    return res.map((r) => [r.text, r.confidence]);
  }

  /** Recognize every box; tall boxes are also read rotated both ways (_read_boxes). */
  private async readBoxes(img: RgbImage, boxes: Quad[]): Promise<RecResult[]> {
    const raw = boxes.map((b) => this.cropLineRaw(img, b));
    const tall: number[] = [];
    for (let n = 0; n < raw.length; n++) {
      if (raw[n]!.height >= 1.5 * raw[n]!.width) tall.push(n);
    }
    const altCrops: RgbImage[] = [];
    for (const n of tall) {
      altCrops.push(rot90ccw(raw[n]!));
      altCrops.push(rot90cw(raw[n]!));
    }
    const res = await this.recognizeDetail([...raw, ...altCrops]);
    const out = res.slice(0, raw.length);
    for (let j = 0; j < tall.length; j++) {
      const n = tall[j]!;
      const a1 = res[raw.length + j]!;
      const a2 = res[raw.length + tall.length + j]!;
      const alt = a1.confidence > a2.confidence ? a1 : a2;
      if (alt.confidence > out[n]!.confidence) out[n] = { text: alt.text, confidence: alt.confidence, chars: null };
    }
    return out;
  }

  /** crop_line(img, box, turn=0): rectified crop at native quad size. */
  private cropLineRaw(img: RgbImage, box: Quad): RgbImage {
    const w = Math.max(1, Math.round(Math.max(hyp(box[0]!, box[1]!), hyp(box[2]!, box[3]!))));
    const h = Math.max(1, Math.round(Math.max(hyp(box[0]!, box[3]!), hyp(box[1]!, box[2]!))));
    return cropQuad(img, box, w, h);
  }

  // -- page ----------------------------------------------------------------

  /** Full page read: detect -> orient -> split -> recognize -> order -> filter. */
  async read(img: RgbImage): Promise<OcrPageResult> {
    const t0 = Date.now();
    const origW = img.width;
    const origH = img.height;
    let work = img;
    let tf: Mat3 = identity3();
    let rotation: 0 | 90 | 180 | 270 = 0;
    const oc = this.config.ori;
    const t0d = Date.now();
    let boxes = await this.detect(work);
    if (boxes.length === 0 && origH <= 200 && origW >= 1.5 * origH) {
      // Small line-shaped image: read the whole thing as one line.
      boxes = [[
        [0, 0], [origW - 1, 0], [origW - 1, origH - 1], [0, origH - 1],
      ]];
    }
    let skew = 0;
    if (oc.enabled) {
      const k = await this.sideways(work, boxes);
      if (k !== 0) {
        tf = matMul(rot90Matrix(k, work.width, work.height), tf);
        work = k === 1 ? rot90ccw(work) : rot90cw(work);
        boxes = await this.detect(work);
        rotation = k === -1 ? 90 : 270;
      }
      skew = pageSkew(boxes);
      if (Math.abs(skew) >= oc.deskewAbove) {
        work = deskewImage(work, skew);
        tf = matMul(deskewMatrix(skew, work.width, work.height, origW, origH), tf);
        boxes = await this.detect(work);
      }
    }
    const t1 = Date.now();
    let page = await this.readPage(work, boxes);
    if (oc.enabled && rotation === 0 && (await this.upsideDown(work, page))) {
      tf = matMul(rot90Matrix(2, work.width, work.height), tf);
      work = flip180(work);
      boxes = await this.detect(work);
      rotation = 180;
      page = await this.readPage(work, boxes);
    }
    boxes = page.boxes.map((b) => b.quad);
    const back = invert3(tf);
    const t2 = Date.now();
    const { dropBelow, minChars, junkBelow, junkInvalid } = this.config.rec;
    const lines: OcrLine[] = [];
    const rowTexts: string[] = [];
    const fragSet = fragments(page.boxes.map((b) => b.quad), page.boxes.map((b) => b.rec.text), page.boxes.map((b) => b.rec.confidence));
    page.rows.forEach((row, ri) => {
      const parts: string[] = [];
      for (const i of row) {
        const wb = page.boxes[i]!;
        const rawText = wb.rec.text;
        const conf = wb.rec.confidence;
        const text = fixScripts(canonical(rawText));
        if (fragSet.has(i)) continue;
        let reason: string | null = null;
        if (!text) reason = 'empty';
        else if (conf < dropBelow) reason = 'low_confidence';
        else if (text.replaceAll(' ', '').length < minChars) reason = 'too_short';
        else if (conf < junkBelow && invalidShare(text) > junkInvalid) reason = 'invalid_thai';
        const box = quadApply(back, wb.quad);
        if (reason !== null) continue;
        parts.push(text);
        let words: OcrWord[] | undefined;
        if (wb.rec.chars !== null) {
          words = wordsOf(wb.rec.chars, wb.quad, text, conf).map((w) => ({
            ...w,
            box: quadApply(back, w.box),
          }));
        }
        const entry: OcrLine = {
          text,
          confidence: Math.round(conf * 10000) / 10000,
          row: ri,
          box,
        };
        if (words !== undefined) entry.words = words;
        lines.push(entry);
      }
      if (parts.length > 0) rowTexts.push(parts.join(' '));
    });
    const text = this.joinRows(rowTexts);
    const chars = lines.reduce((s, l) => s + l.text.length, 0);
    const confidence =
      chars > 0 ? lines.reduce((s, l) => s + l.confidence * l.text.length, 0) / chars : 0;
    return {
      status: lines.length > 0 ? 'ok' : 'empty',
      text,
      confidence: Math.round(confidence * 10000) / 10000,
      lines,
      width: origW,
      height: origH,
      rotation,
      ms: Date.now() - t0,
    };
  }

  private joinRows(rows: string[]): string {
    if (!this.config.join.thaiNoSpace) return rows.join('\n');
    if (rows.length === 0) return '';
    const isThai = (ch: string) => ch >= '\u0e00' && ch <= '\u0e7f';
    let out = rows[0]!;
    for (const r of rows.slice(1)) {
      out += (out.length > 0 && isThai(out[out.length - 1]!) && r.length > 0 && isThai(r[0]!) ? '' : '\n') + r;
    }
    return out;
  }

  /** np.rot90 k that turns a sideways page upright, 0 if not sideways (_sideways). */
  private async sideways(img: RgbImage, boxes: Quad[]): Promise<number> {
    const votes = boxes.map((b) => verticalOf(b, 2.0));
    const vert = boxes.filter((_, i) => votes[i] === 1);
    const horizCount = votes.filter((v) => v === -1).length;
    if (vert.length < 3 || vert.length <= horizCount) return 0;
    const sorted = [...vert].sort(
      (a, b) =>
        Math.hypot(b[0]![0]! - b[3]![0]!, b[0]![1]! - b[3]![1]!) -
        Math.hypot(a[0]![0]! - a[3]![0]!, a[0]![1]! - a[3]![1]!),
    );
    const sample = sorted.slice(0, this.config.ori.sample).map((b) => this.cropLineRaw(img, b));
    const res = await this.recognize([
      ...sample.map((c) => rot90ccw(c)),
      ...sample.map((c) => rot90cw(c)),
    ]);
    const ccw = res.slice(0, sample.length).reduce((s, r) => s + r[1]!, 0);
    const cw = res.slice(sample.length).reduce((s, r) => s + r[1]!, 0);
    return ccw > cw ? 1 : -1;
  }

  /** Only for a page that reads badly: do the longest lines read better 180 turned? */
  private async upsideDown(img: RgbImage, page: { boxes: WorkBox[] }): Promise<boolean> {
    const oc = this.config.ori;
    const confs = page.boxes.map((b) => b.rec).filter((r) => r.text.length >= 2).map((r) => r.confidence);
    if (confs.length < 3) return false;
    const sortedConfs = [...confs].sort((a, b) => a - b);
    const mid = sortedConfs.length >> 1;
    const median = sortedConfs.length % 2 ? sortedConfs[mid]! : (sortedConfs[mid - 1]! + sortedConfs[mid]!) / 2;
    if (median >= oc.flipBelow) return false;
    const idx = page.boxes
      .map((b, i) => ({ i, v: verticalOf(b.quad, 2.0), w: Math.hypot(b.quad[0]![0]! - b.quad[1]![0]!, b.quad[0]![1]! - b.quad[1]![1]!) }))
      .filter((x) => x.v === -1)
      .sort((a, b) => b.w - a.w)
      .slice(0, oc.sample)
      .map((x) => x.i);
    if (idx.length < 3) return false;
    const up = idx.reduce((s, i) => s + page.boxes[i]!.rec.confidence, 0) / idx.length;
    const flipped = await this.recognize(
      idx.map((i) => {
        const crop = this.cropLineRaw(img, page.boxes[i]!.quad);
        return flip180(crop);
      }),
    );
    const mean = flipped.reduce((s, r) => s + r[1]!, 0) / flipped.length;
    return mean > up + oc.flipMargin;
  }

  /** split_one + whole-line fallback acceptance (line_engine._page). */
  private async readPage(img: RgbImage, boxes: Quad[]): Promise<{ rows: number[][]; boxes: WorkBox[]; angle: number }> {
    const groups: Quad[][] = [];
    for (const b of boxes) groups.push(await this.splitOne(img, b));
    const changed = groups.map((g, i) => g.length > 1 || g[0] !== boxes[i]);
    const pieces: Quad[] = groups.flat();
    const whole = boxes.filter((_, i) => changed[i]);
    const res = await this.readBoxes(img, [...pieces, ...whole]);
    const final: Quad[] = [];
    const out: RecResult[] = [];
    let k = 0;
    let e = pieces.length;
    for (let i = 0; i < boxes.length; i++) {
      const g = groups[i]!;
      const r = res.slice(k, k + g.length);
      k += g.length;
      if (changed[i]) {
        const alt = res[e]!;
        e++;
        const nPieces = r.reduce((s, x) => s + x.text.replaceAll(' ', '').length, 0);
        const minConf = Math.min(...r.map((x) => x.confidence));
        if (minConf < this.config.rec.dropBelow || nPieces < 0.9 * alt.text.replaceAll(' ', '').length) {
          final.push(boxes[i]!);
          out.push(alt);
          continue;
        }
      }
      for (let j = 0; j < g.length; j++) {
        final.push(g[j]!);
        out.push(r[j]!);
      }
    }
    const angle = pageSkew(final);
    const rows = readingOrder(final, angle, out.map((x) => x.text));
    return {
      rows,
      angle,
      boxes: final.map((quad, i) => ({ quad, rec: out[i]! })),
    };
  }

  /** Cut a line box at blank stretches >= ratio x its height (line_engine.split_one). */
  private async splitOne(img: RgbImage, b: Quad): Promise<Quad[]> {
    const ratio = this.config.det.splitGap;
    if (!ratio) return [b];
    const w0 = Math.max(1, Math.round(Math.max(hyp(b[0]!, b[1]!), hyp(b[2]!, b[3]!))));
    const h0 = Math.max(1, Math.round(Math.max(hyp(b[0]!, b[3]!), hyp(b[1]!, b[2]!))));
    if (w0 < 4 * h0 || h0 < 4) return [b];
    const crop = cropQuad(img, b, w0, h0);
    const g = rgbToGray(crop);
    const flat = flattenGray(g);
    const ink = new Uint8Array(w0);
    for (let y = 0; y < h0; y++) {
      for (let x = 0; x < w0; x++) {
        if (flat.data[y * w0 + x]! < 128) ink[x] = 1;
      }
    }
    const segs: [number, number][] = [];
    let start: number | null = null;
    let blank = 0;
    for (let x = 0; x < w0; x++) {
      if (ink[x]) {
        if (start === null) start = x;
        else if (blank >= ratio * h0) {
          segs.push([start, x - blank]);
          start = x;
        }
        blank = 0;
      } else if (start !== null) {
        blank++;
      }
    }
    if (start !== null) segs.push([start, w0 - blank]);
    if (segs.length === 0 || (segs.length === 1 && segs[0]![0]! < ratio * h0 && w0 - segs[0]![1]! < ratio * h0)) return [b];
    const top = [b[1]![0]! - b[0]![0]!, b[1]![1]! - b[0]![1]!];
    const bot = [b[2]![0]! - b[3]![0]!, b[2]![1]! - b[3]![1]!];
    const pad = 0.15 * h0;
    const out: Quad[] = [];
    for (const [x0, x1] of segs) {
      const t0 = Math.max(0, (x0 - pad) / w0);
      const t1 = Math.min(1, (x1 + pad) / w0);
      out.push([
        [b[0]![0]! + t0 * top[0]!, b[0]![1]! + t0 * top[1]!],
        [b[0]![0]! + t1 * top[0]!, b[0]![1]! + t1 * top[1]!],
        [b[3]![0]! + t1 * bot[0]!, b[3]![1]! + t1 * bot[1]!],
        [b[3]![0]! + t0 * bot[0]!, b[3]![1]! + t0 * bot[1]!],
      ]);
    }
    return out;
  }
}

const hyp = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

function quadApply(m: Mat3, quad: Quad): Quad {
  return quad.map((p) => apply3(m, p[0]!, p[1]!)) as Quad;
}

/**
 * cv2.getRotationMatrix2D((W/2,H/2), angle, 1) with the canvas-growth
 * translation the reference runtime adds (line_engine._deskew). Note: the
 * runtime computes the matrix for the PRE-rotation image size.
 */
function deskewMatrix(angleDeg: number, W: number, H: number, origW: number, origH: number): Mat3 {
  void W;
  void H;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = origW / 2;
  const cy = origH / 2;
  const nW = Math.round(origH * Math.abs(sin) + origW * Math.abs(cos));
  const nH = Math.round(origH * Math.abs(cos) + origW * Math.abs(sin));
  const m0 = cos;
  const m1 = sin;
  const m2 = (1 - cos) * cx - sin * cy + (nW / 2 - origW / 2);
  const m3 = -sin;
  const m4 = cos;
  const m5 = sin * cx + (1 - cos) * cy + (nH / 2 - origH / 2);
  return [m0, m1, m2, m3, m4, m5, 0, 0, 1];
}

function mergeConfig(base: OcrConfig, overrides?: Partial<OcrConfig>): OcrConfig {
  if (!overrides) return base;
  return {
    det: { ...base.det, ...overrides.det },
    rec: { ...base.rec, ...overrides.rec },
    ori: { ...base.ori, ...overrides.ori },
    join: { ...base.join, ...overrides.join },
  };
}

export { orderPoints, resizeGray, lineHeight };
