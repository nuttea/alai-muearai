/**
 * CTC decoding + word boxes, ported from the model's official runtime
 * (line_engine._ctc_detail/_words/_advance). Classes: 0 = CTC blank, then the
 * 528-entry dictionary, then the appended space.
 *
 * Tags: ocr, ctc, decoding
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts
 */

import type { OcrWord } from './contract';
import { canonical, fixScripts } from './thaiText';

export interface CharSpan {
  ch: string;
  /** Fraction of the crop's width this character's CTC frames started at. */
  x0: number;
  x1: number;
  conf: number;
}

export interface CtcResult {
  text: string;
  confidence: number;
  chars: CharSpan[];
}

/**
 * Greedy CTC decode with per-character frame spans (_ctc_detail). `stride`
 * maps frame index -> padded batch width pixels; `width` is the crop's actual
 * width, so spans come back as fractions of the crop.
 */
export function ctcDetail(
  probs: Float32Array,
  frames: number,
  classes: number,
  stride: number,
  width: number,
  chars: string[],
): CtcResult {
  const ids = new Int32Array(frames);
  const conf = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    let best = 0;
    let bestP = probs[t * classes]!;
    for (let c = 1; c < classes; c++) {
      const p = probs[t * classes + c]!;
      if (p > bestP) {
        bestP = p;
        best = c;
      }
    }
    ids[t] = best;
    conf[t] = bestP;
  }
  const out: CharSpan[] = [];
  const probsList: number[] = [];
  let t = 0;
  while (t < frames) {
    let end = t + 1;
    while (end < frames && ids[end] === ids[t]) end++;
    if (ids[t] !== 0) {
      const ch = ids[t] < chars.length ? chars[ids[t]]! : '';
      out.push({ ch, x0: Math.min(1, (t * stride) / width), x1: Math.min(1, (end * stride) / width), conf: conf[t]! });
      probsList.push(conf[t]!);
    }
    t = end;
  }
  const confidence = probsList.length > 0 ? probsList.reduce((s, p) => s + p, 0) / probsList.length : 0;
  return { text: out.map((c) => c.ch).join(''), confidence, chars: out };
}

// Thai Mn characters (marks above/below a base consonant) — the only
// combining-category characters this recognizer emits in practice.
const THAI_MN = new Set(
  '\u0E31\u0E34\u0E35\u0E36\u0E37\u0E38\u0E39\u0E3A\u0E47\u0E48\u0E49\u0E4A\u0E4B\u0E4C\u0E4D\u0E4E'.split(''),
);

function isCombiningLike(ch: string): boolean {
  return THAI_MN.has(ch);
}

function advanceOf(tokens: CharSpan[][]): number {
  const steps: number[] = [];
  for (const tok of tokens) {
    const xs = tok.filter((c) => c.ch !== '' && !isCombiningLike(c.ch)).map((c) => c.x0);
    for (let i = 1; i < xs.length; i++) {
      if (xs[i]! > xs[i - 1]!) steps.push(xs[i]! - xs[i - 1]!);
    }
  }
  if (steps.length > 0) return med(steps);
  if (tokens.length > 0 && tokens[tokens.length - 1]!.length > 0) {
    const last = tokens[tokens.length - 1]!;
    const first = tokens[0]!;
    const n = tokens.reduce((s, t) => s + t.length, 0);
    return (last[last.length - 1]!.x1 - first[0]!.x0) / Math.max(n, 1);
  }
  return 0;
}

function med(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Words of one line with their boxes, cut from the character positions the
 * recognizer reported; Thai runs without spaces stay one token (_words).
 * Quad is the line box TL,TR,BR,BL in working coordinates; returned boxes are
 * in the same coordinates.
 */
export function wordsOf(
  chars: CharSpan[] | undefined,
  quad: [number, number][],
  text: string,
  conf: number,
): OcrWord[] {
  const whole = [{ text, confidence: Math.round(conf * 10000) / 10000, box: quad.map((p) => [p[0]!, p[1]!] as [number, number]) }];
  if (!chars || chars.length === 0) return whole;
  const tokens: CharSpan[][] = [];
  const gaps: number[] = [];
  let cur: CharSpan[] = [];
  for (const ch of chars) {
    if (/\s/.test(ch.ch) || ch.ch === '') {
      if (cur.length > 0) {
        tokens.push(cur);
        gaps.push((ch.x0 + ch.x1) / 2);
        cur = [];
      } else if (gaps.length > 0) {
        gaps[gaps.length - 1] = (gaps[gaps.length - 1]! + (ch.x0 + ch.x1) / 2) / 2;
      }
    } else {
      cur.push(ch);
    }
  }
  if (cur.length > 0) tokens.push(cur);
  if (tokens.length === 0) return whole;
  const adv = advanceOf(tokens);
  const b = quad;
  const out: OcrWord[] = [];
  for (let n = 0; n < tokens.length; n++) {
    const tok = tokens[n]!;
    const t = fixScripts(canonical(tok.map((c) => c.ch).join('')));
    if (!t) continue;
    const first = tok[0]!.x0;
    const last = tok[tok.length - 1]!.x1;
    let x0: number;
    if (n > 0) x0 = Math.min(first, Math.max(gaps[n - 1]! + 0.2 * adv, first - 0.5 * adv));
    else x0 = Math.max(0, first - adv);
    let x1: number;
    if (n < gaps.length && n < tokens.length - 1) x1 = Math.max(last, Math.min(gaps[n]! - 0.2 * adv, last + 0.5 * adv));
    else x1 = Math.min(1, last + 0.5 * adv);
    const p = (frac: number, top: boolean): [number, number] => {
      const a = top ? b[0]! : b[3]!;
      const q = top ? b[1]! : b[2]!;
      return [a[0]! + frac * (q[0]! - a[0]!), a[1]! + frac * (q[1]! - a[1]!)];
    };
    const box: [number, number][] = [p(x0, true), p(x1, true), p(x1, false), p(x0, false)];
    const confidence = Math.round((tok.reduce((s, c) => s + c.conf, 0) / tok.length) * 10000) / 10000;
    out.push({ text: t, confidence, box });
  }
  return out.length > 0 ? out : whole;
}
