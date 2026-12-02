/**
 * Thai text canonicalization + script fix-ups, ported from the model's official
 * runtime (runtime/thai_norm.py canonical(), runtime/line_engine.py fix_scripts,
 * invalid_share). Reads/recognition output all pass through canonical().
 *
 * Tags: ocr, thai, text-normalization
 * Model: iapp/OpenThai2.0-OCR-Text (HF, Apache-2.0)
 * Related: docs/ocr.md, src/client/ocr/pipeline.ts
 */

// Legacy Thai glyph variants (shifted/lowered marks, tail-less base chars) -> standard code points.
const PUA: Record<number, number> = {
  0xf700: 0x0e10, 0xf701: 0x0e34, 0xf702: 0x0e35, 0xf703: 0x0e36, 0xf704: 0x0e37,
  0xf705: 0x0e48, 0xf706: 0x0e49, 0xf707: 0x0e4a, 0xf708: 0x0e4b, 0xf709: 0x0e4c,
  0xf70a: 0x0e48, 0xf70b: 0x0e49, 0xf70c: 0x0e4a, 0xf70d: 0x0e4b, 0xf70e: 0x0e4c,
  0xf70f: 0x0e0d, 0xf710: 0x0e31, 0xf711: 0x0e4d, 0xf712: 0x0e47, 0xf713: 0x0e48,
  0xf714: 0x0e49, 0xf715: 0x0e4a, 0xf716: 0x0e4b, 0xf717: 0x0e4c, 0xf718: 0x0e38,
  0xf719: 0x0e39, 0xf71a: 0x0e3a,
};

// Zero-width space/joiners, soft hyphen, BOM dropped; NBSP -> space.
const DROP = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0x00ad, 0xfeff]);

function translate(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (DROP.has(code)) continue;
    out += PUA[code] !== undefined ? String.fromCodePoint(PUA[code]!) : ch;
  }
  return out;
}

/** Unicode NFC without decomposing sara am (U+0E33 stays composed). */
function nfc(text: string): string {
  return text.normalize('NFC');
}

const VOWEL_MARKS = new Set('ัิีึืฺุู็'.split(''));
const TONE_MARKS = new Set('่้๊๋์๎'.split(''));
const NIKHAHIT = 'ํ';
const ALL_MARKS = new Set([...VOWEL_MARKS, ...TONE_MARKS, NIKHAHIT]);

function isMark(ch: string): boolean {
  return ALL_MARKS.has(ch);
}

function orderMarkRun(run: string): string {
  const chars = [...run].sort(
    (a, b) =>
      (VOWEL_MARKS.has(a) ? 0 : TONE_MARKS.has(a) ? 1 : 2) -
      (VOWEL_MARKS.has(b) ? 0 : TONE_MARKS.has(b) ? 1 : 2),
  );
  const out: string[] = [];
  for (const ch of chars) {
    if (out.length === 0 || out[out.length - 1] !== ch) out.push(ch);
  }
  return out.join('');
}

// Sara am: nikhahit (+ optional tone marks on either side) + aa -> tone + ำ.
const SARA_AM = /([่-๋]?)ํ([่-๋]?)า/g;

/**
 * One canonical form for Thai text: NFC (never NFKC), mark order vowel -> tone
 * -> nikhahit, sara am composed, doubled marks collapsed, เเ -> แ, ำำ -> ำ,
 * glyph-variant PUA mapped back, spaces collapsed, line ends unified.
 */
export function canonical(text: string): string {
  let t = nfc(translate(text || ''));
  // MARK_RUN: runs of 2+ marks -> ordered, deduped.
  let out = '';
  let run = '';
  for (const ch of t) {
    if (isMark(ch)) {
      run += ch;
    } else {
      if (run.length >= 2) out += orderMarkRun(run);
      else out += run;
      run = '';
      out += ch;
    }
  }
  if (run.length >= 2) out += orderMarkRun(run);
  else out += run;
  t = out;
  t = t.replace(SARA_AM, (_m, a: string, b: string) => a + b + 'ำ');
  t = t.replaceAll('เเ', 'แ').replaceAll('ำำ', 'ำ');
  t = t.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  return t
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .trim();
}

// -- line_engine.py fix_scripts ----------------------------------------------

// A lone Latin W glued to Thai letters (Prompt/Kanit Bold พ renders like a W).
const LONE_W = /(?<![A-Za-z])[Ww](?=\.?[\u0E01-\u0E2E\u0E40-\u0E44])/g;
// A Latin O or an Arabic 0 inside a number written in Thai digits.
const ZERO_IN_THAI = /(?<=[๐-๙])[Oo0]|[Oo0](?=[๐-๙])/g;

/** Script fix-ups for look-alikes a line recognizer cannot tell apart. */
export function fixScripts(text: string): string {
  return text.replace(LONE_W, 'พ').replace(ZERO_IN_THAI, '๐');
}

// -- line_engine.py invalid_share ---------------------------------------------

const IS_THAI = (ch: string) => ch >= '\u0e00' && ch <= '\u0e7f';
const MARK_SET = new Set('\u0E31\u0E34\u0E35\u0E36\u0E37\u0E38\u0E39\u0E3A\u0E47\u0E48\u0E49\u0E4A\u0E4B\u0E4C\u0E4D\u0E4E'.split(''));
const LEADING = new Set('\u0E40\u0E41\u0E42\u0E43\u0E44'.split(''));
const IS_CONS = (ch: string) => ch >= '\u0E01' && ch <= '\u0E2E';

/**
 * Share of Thai characters that break Thai spelling: a mark with no consonant
 * under it, or a leading vowel not followed by a consonant. Stamps/seals score
 * high; real text scores near zero.
 */
export function invalidShare(text: string): number {
  const chars = [...text];
  let thai = 0;
  let bad = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (!IS_THAI(ch)) continue;
    thai++;
    const prev = i > 0 ? chars[i - 1]! : ' ';
    if (MARK_SET.has(ch) && !(IS_CONS(prev) || (MARK_SET.has(prev) && i >= 2 && IS_CONS(chars[i - 2]!)))) {
      bad++;
    } else if (LEADING.has(ch) && !(i + 1 < chars.length && IS_CONS(chars[i + 1]!))) {
      bad++;
    }
  }
  return thai > 0 ? bad / thai : 0;
}
