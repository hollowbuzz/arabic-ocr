/**
 * Waraqa v1 Web Worker — fast offline Arabic OCR using ONNX Runtime Web (WASM).
 *
 * Implements Waraqa's official two-stage CPU pipeline:
 * 1. Text-line detection: PP-OCRv5 DBNet (`book/lines.onnx`, 4.8 MB, Apache-2.0)
 *    with pure-JS 8-connected components, Andrew's monotone chain convex hull,
 *    exact minimum-area oriented rectangle, and DBNet unclip expansion.
 * 2. Arabic line recognition: Waraqa v1 (`models/v1-int8.onnx` 14.4 MB or `models/v1.onnx` 24.3 MB,
 *    Apache-2.0) with neighbor-aware `line_crop`, `H=64` scaling, width-sorted dynamic batching,
 *    greedy CTC decoding, and exact UAX #9 `logical_from_visual` BiDi reconstruction.
 */

const ORT_VERSION = '1.31.1';
const ORT_CDN_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const ORT_WASM_MODULE_URL = `${ORT_CDN_BASE}ort.wasm.min.mjs`;
const WARAQA_CACHE_NAME = 'arabocr-waraqa-v1';

const CACHE_KEYS = {
  lines: 'https://arabocr.local/waraqa/lines.onnx',
  'v1-int8': 'https://arabocr.local/waraqa/v1-int8.onnx',
  v1: 'https://arabocr.local/waraqa/v1.onnx'
};

// Exact 223-character alphabet verified directly from ieasybooks-org/waraqa models/v1-int8.onnx
// (CTC class 0 is blank; class k maps to ALPHABET[k - 1]).
const ALPHABET = [
  ' ', 'ا', 'ی', 'ر', 'د', 'ن', 'ه', 'م', 'و', 'ب', 'ت', 'ک', 'س', 'ش', 'ل', 'ز',
  '\u200c', '.', 'گ', 'ف', 'خ', 'ق', 'ع', '،', 'ج', 'آ', 'ح', 'پ', 'چ', 'ط', 'ص', ':',
  'غ', '«', '»', 'ذ', 'ض', 'ظ', '؟', 'ث', 'ئ', '\u0650', 'e', '\u064b', '*', '-', '!', ')',
  '(', 'a', '؛', 'i', 'n', 'o', 'ژ', '۱', '\u0654', 'r', 't', '1', '\u064e', '"', 's', 'ـ',
  'أ', 'l', '2', '\u0651', '۲', ',', '0', '\u064f', 'c', '۰', '۳', 'd', '3', 'h', '۹', 'u',
  'ؤ', '9', '۵', 'm', '۴', '5', '4', '۸', '\u0652', 'g', '6', '۶', 'p', '۷', '8', '7',
  'y', 'f', 'S', 'A', 'ء', 'P', 'C', 'b', '/', 'M', 'v', 'w', 'T', 'k', 'B', 'D',
  'R', 'I', 'ة', '–', 'E', '_', '[', ']', 'L', 'N', 'H', 'F', 'G', 'W', 'J', '•',
  'O', '”', '“', 'إ', ';', 'K', 'x', 'z', '…', 'V', 'U', '—', "'", '=', 'Y', '&',
  '+', '\u064c', '%', 'j', '’', '←', 'q', 'Q', 'Z', '·', 'X', '#', 'é', '{', '}', '\u064d',
  '‘', '|', '?', '$', '`', '>', '×', '@', '٬', '٪', '›', '٫', 'ü', '‹', '\\', '^',
  'о', 'è', '<', 'ö', 'ä', 'ك', 'ي', 'ى', 'ٱ', '٠', '١', '٢', '٣', '٤', '٥', '٦',
  '٧', '٨', '٩', '\u0670', '\u0653', '\u0655', '\u0656', '\u0657', '\u06e1', '\u06df', '\u06e5', '\u06e6',
  '﴾', '﴿', 'ﷺ', 'ﷻ', '۝', '۞', '۩', '\u0610', '\u0611', '\u0612', '\u0613', '٭', '؍', '؞',
  '~', '§', '÷', '±', '°'
];

// DBNet & Reader constants matching Waraqa Python/Rust
const DB_MEAN = [0.485, 0.456, 0.406];
const DB_STD = [0.229, 0.224, 0.225];
const DB_LONG_SIDE = 960;
const DB_THRESHOLD = 0.3;
const DB_BOX_THRESHOLD = 0.6;
const DB_UNCLIP_RATIO = 1.5;
const DB_MAX_CANDIDATES = 1000;
const DB_MIN_SIZE = 3.0;
const DB_SMALL = 160;
const DB_MAX_ZOOM = 4.0;
const DB_MARGIN = 8;

const LINE_HEIGHT = 64;
const MAX_WIDTH = 2048;
const PAD_RIGHT = 16;
const MAX_BATCH_LINES = 16;
const BATCH_PIXELS = 64 * 1024;

// ---------- Exact UAX #9 BiDi (ported from waraqa/bidi.py) ----------
const MIRROR = {
  '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{',
  '<': '>', '>': '<', '«': '»', '»': '«', '‹': '›', '›': '‹'
};
const OPEN_BRACKETS = { '(': ')', '[': ']', '{': '}' };
const CLOSE_BRACKETS = new Set([')', ']', '}']);
const ARABIC_PUNCT = new Set(['،', '؛', '؟', '«', '»']);

function bidiType(ch) {
  const cp = ch.codePointAt(0);
  if (cp === 0x200c) return 'BN'; // ZWNJ
  if (ch === ' ' || ch === '\t') return 'WS';
  if (ch === '\n' || ch === '\r') return 'B';
  // Arabic combining marks & Quranic signs -> NSM
  if (
    (cp >= 0x0610 && cp <= 0x061a) ||
    (cp >= 0x064b && cp <= 0x065f) ||
    cp === 0x0670 ||
    (cp >= 0x06d6 && cp <= 0x06dc) ||
    (cp >= 0x06df && cp <= 0x06e4) ||
    (cp >= 0x06e7 && cp <= 0x06e8) ||
    (cp >= 0x06ea && cp <= 0x06ed)
  ) {
    return 'NSM';
  }
  // Arabic-Indic & Extended Arabic-Indic digits -> AN / EN
  if (cp >= 0x0660 && cp <= 0x0669) return 'AN';
  if (cp >= 0x06f0 && cp <= 0x06f9) return 'EN';
  if (cp >= 0x0030 && cp <= 0x0039) return 'EN';
  // Arabic separators / terminators
  if (cp === 0x066b || cp === 0x066c || cp === 0x060d) return 'AN';
  if (cp === 0x066a || ch === '%' || ch === '$' || ch === '#' || ch === '°' || ch === '±') return 'ET';
  if (ch === '+' || ch === '-') return 'ES';
  if (ch === '.' || ch === ',' || ch === ':' || ch === '/') return 'CS';
  // Quranic ornate parentheses are ON (NOT mirrored)
  if (cp === 0xfd3e || cp === 0xfd3f) return 'ON';
  // Arabic letters, ligatures, punctuation -> AL
  if (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  ) {
    if (cp === 0x06dd || cp === 0x06de || cp === 0x06e9) return 'ON';
    return 'AL';
  }
  // Latin / Cyrillic letters -> L
  if (
    (cp >= 0x0041 && cp <= 0x005a) ||
    (cp >= 0x0061 && cp <= 0x007a) ||
    (cp >= 0x00c0 && cp <= 0x024f) ||
    (cp >= 0x0400 && cp <= 0x04ff)
  ) {
    return 'L';
  }
  return 'ON';
}

function findRuns(items, pred) {
  const runs = [];
  let start = -1;
  for (let k = 0; k < items.length; k++) {
    if (pred(items[k], k)) {
      if (start === -1) start = k;
    } else if (start !== -1) {
      runs.push([start, k]);
      start = -1;
    }
  }
  if (start !== -1) runs.push([start, items.length]);
  return runs;
}

function strongDir(x) {
  if (x === 'R' || x === 'EN' || x === 'AN') return 'R';
  if (x === 'L') return 'L';
  return null;
}

function asStrong(x) {
  return x === 'R' || x === 'EN' || x === 'AN' ? 'R' : x;
}

function bracketPairs(chars, types) {
  const stack = [];
  const pairs = [];
  for (let k = 0; k < chars.length; k++) {
    if (types[k] !== 'ON') continue;
    const ch = chars[k];
    if (OPEN_BRACKETS[ch]) {
      if (stack.length < 63) stack.push([OPEN_BRACKETS[ch], k]);
    } else if (CLOSE_BRACKETS.has(ch)) {
      for (let depth = stack.length - 1; depth >= 0; depth--) {
        if (stack[depth][0] === ch) {
          pairs.push([stack[depth][1], k]);
          stack.length = depth;
          break;
        }
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs;
}

function bidiLevels(text, base = 1) {
  const charsAll = Array.from(text);
  const n = charsAll.length;
  const types = charsAll.map(bidiType);
  const real = [];
  const t = [];
  for (let i = 0; i < n; i++) {
    if (types[i] !== 'BN') {
      real.push(i);
      t.push(types[i]);
    }
  }
  const sos = base % 2 ? 'R' : 'L';
  const embedding = sos;

  // W1
  for (let k = 0; k < t.length; k++) {
    if (t[k] === 'NSM') t[k] = k > 0 ? t[k - 1] : sos;
  }
  // W2
  let last = sos;
  for (let k = 0; k < t.length; k++) {
    if (t[k] === 'R' || t[k] === 'L' || t[k] === 'AL') last = t[k];
    else if (t[k] === 'EN' && last === 'AL') t[k] = 'AN';
  }
  // W3
  for (let k = 0; k < t.length; k++) {
    if (t[k] === 'AL') t[k] = 'R';
  }
  // W4
  for (let k = 1; k < t.length - 1; k++) {
    if (t[k] === 'ES' && t[k - 1] === 'EN' && t[k + 1] === 'EN') t[k] = 'EN';
    else if (t[k] === 'CS' && t[k - 1] === t[k + 1] && (t[k - 1] === 'EN' || t[k - 1] === 'AN')) {
      t[k] = t[k - 1];
    }
  }
  // W5
  for (const [start, end] of findRuns(t, (x) => x === 'ET')) {
    if ((start > 0 && t[start - 1] === 'EN') || (end < t.length && t[end] === 'EN')) {
      for (let k = start; k < end; k++) t[k] = 'EN';
    }
  }
  // W6
  for (let k = 0; k < t.length; k++) {
    if (t[k] === 'ES' || t[k] === 'ET' || t[k] === 'CS') t[k] = 'ON';
  }
  // W7
  last = sos;
  for (let k = 0; k < t.length; k++) {
    if (t[k] === 'R' || t[k] === 'L') last = t[k];
    else if (t[k] === 'EN' && last === 'L') t[k] = 'L';
  }

  // N0
  const chars = real.map((i) => charsAll[i]);
  for (const [open, close] of bracketPairs(chars, t)) {
    const inside = new Set();
    for (let q = open + 1; q < close; q++) {
      const s = strongDir(t[q]);
      if (s) inside.add(s);
    }
    if (inside.size === 0) continue;
    let dir = embedding;
    if (!inside.has(embedding)) {
      dir = sos;
      for (let q = open - 1; q >= 0; q--) {
        const s = strongDir(t[q]);
        if (s) {
          dir = s;
          break;
        }
      }
    }
    t[open] = dir;
    t[close] = dir;
  }

  // N1, N2
  const isNeutral = (x) => x === 'B' || x === 'S' || x === 'WS' || x === 'ON';
  for (const [start, end] of findRuns(t, isNeutral)) {
    const before = start > 0 ? asStrong(t[start - 1]) : sos;
    const after = end < t.length ? asStrong(t[end]) : sos;
    const fill = before === after ? before : embedding;
    for (let k = start; k < end; k++) t[k] = fill;
  }

  // I1, I2
  const levels = new Array(n).fill(base);
  for (let k = 0; k < t.length; k++) {
    const x = t[k];
    let lvl;
    if (base % 2 === 0) {
      lvl = base + (x === 'R' ? 1 : x === 'AN' || x === 'EN' ? 2 : 0);
    } else {
      lvl = base + (x === 'L' || x === 'EN' || x === 'AN' ? 1 : 0);
    }
    levels[real[k]] = lvl;
  }
  for (let i = 0; i < n; i++) {
    if (types[i] === 'BN') {
      levels[i] = i > 0 ? levels[i - 1] : i + 1 < n ? levels[i + 1] : base;
    }
  }
  let idx = n - 1;
  while (idx >= 0 && (types[idx] === 'WS' || types[idx] === 'BN')) {
    levels[idx] = base;
    idx--;
  }
  return levels;
}

function visualOrder(levels) {
  const order = Array.from({ length: levels.length }, (_, i) => i);
  let maxLvl = -1;
  let minOdd = Infinity;
  for (const l of levels) {
    if (l > maxLvl) maxLvl = l;
    if (l % 2 === 1 && l < minOdd) minOdd = l;
  }
  if (!Number.isFinite(minOdd)) return order;

  for (let lvl = maxLvl; lvl >= minOdd; lvl--) {
    for (const [start, end] of findRuns(order, (i) => levels[i] >= lvl)) {
      let a = start;
      let b = end - 1;
      while (a < b) {
        const tmp = order[a];
        order[a] = order[b];
        order[b] = tmp;
        a++;
        b--;
      }
    }
  }
  return order;
}

function visualLabel(text, base = 1) {
  const chars = Array.from(text);
  const levels = bidiLevels(text, base);
  const ord = visualOrder(levels);
  let out = '';
  for (const i of ord) {
    out += levels[i] % 2 ? (MIRROR[chars[i]] || chars[i]) : chars[i];
  }
  return out;
}

function hasRtl(str) {
  const chars = Array.from(str);
  for (const c of chars) {
    const bt = bidiType(c);
    if (bt === 'R' || bt === 'AL') return true;
  }
  for (const c of chars) {
    if (bidiType(c) === 'L') return false;
  }
  for (const c of chars) {
    if (bidiType(c) === 'AN' || ARABIC_PUNCT.has(c)) return true;
  }
  return false;
}

function openBracketBalance(chars, start, end) {
  let bal = 0;
  for (let i = start; i <= end; i++) {
    const c = chars[i];
    if (c === '(' || c === '[' || c === '{') bal++;
    else if (c === ')' || c === ']' || c === '}') bal--;
  }
  return bal;
}

function candidateIslands(visual, digitsJoin = true) {
  const chars = Array.from(visual);
  const kinds = chars.map((c) => {
    const b = bidiType(c);
    if (b === 'L' || (digitsJoin && (b === 'EN' || b === 'AN'))) return 'ltr';
    if (b === 'R' || b === 'AL') return 'rtl';
    return b === 'EN' || b === 'AN' ? 'digit' : 'neutral';
  });

  const tokens = [];
  let i = 0;
  while (i < chars.length) {
    if (kinds[i] === 'ltr' || kinds[i] === 'digit') {
      const k = kinds[i];
      let j = i;
      let last = i;
      while (
        j < chars.length &&
        kinds[j] !== 'rtl' &&
        !((kinds[j] === 'ltr' || kinds[j] === 'digit') && kinds[j] !== k)
      ) {
        if (kinds[j] === k) last = j;
        j++;
      }
      while (
        last + 1 < chars.length &&
        CLOSE_BRACKETS.has(chars[last + 1]) &&
        openBracketBalance(chars, i, last) > 0
      ) {
        last++;
      }
      tokens.push(chars.slice(i, last + 1).join(''));
      i = last + 1;
    } else {
      tokens.push(MIRROR[chars[i]] || chars[i]);
      i++;
    }
  }
  return tokens.reverse().join('');
}

function candidateReverseRuns(visual) {
  const rev = Array.from(visual).reverse().map((c) => MIRROR[c] || c);
  const revStr = rev.join('');
  const levels = bidiLevels(revStr, 1);
  const out = [];
  let i = 0;
  while (i < rev.length) {
    if (levels[i] % 2 === 0) {
      let j = i;
      while (j < rev.length && levels[j] % 2 === 0) j++;
      for (let k = j - 1; k >= i; k--) {
        out.push(MIRROR[rev[k]] || rev[k]);
      }
      i = j;
    } else {
      out.push(rev[i]);
      i++;
    }
  }
  return out.join('');
}

function logicalFromVisual(visual) {
  if (!visual || !hasRtl(visual)) return visual;
  const candidates = [
    candidateIslands(visual, true),
    candidateReverseRuns(visual),
    candidateIslands(visual, false)
  ];
  for (const base of [1, 0]) {
    for (const cand of candidates) {
      if (visualLabel(cand, base) === visual) return cand;
    }
  }
  return candidates[0];
}

// ---------- Image & Grayscale Helpers ----------
function rgbaToGray(rgba, width, height) {
  const n = width * height;
  const gray = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = rgba[p + 3];
    if (a === 255) {
      gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
    } else {
      const af = a / 255;
      const r = rgba[p] * af + 255 * (1 - af);
      const g = rgba[p + 1] * af + 255 * (1 - af);
      const b = rgba[p + 2] * af + 255 * (1 - af);
      gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  return gray;
}

function percentileU8(gray, pct) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const target = (pct / 100) * (gray.length - 1);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc > target) return v;
  }
  return 255;
}

function normalizeContrastGentle(gray, width, height) {
  if (Math.min(width, height) < 4) return gray;
  let out = new Uint8Array(gray);
  let lo = percentileU8(out, 1);
  let hi = percentileU8(out, 99);

  // Invert dark-mode screenshots (light text on dark background)
  if (hi - lo >= 25) {
    const mid = (lo + hi) * 0.5;
    let lightCount = 0;
    for (let i = 0; i < out.length; i++) {
      if (out[i] > mid) lightCount++;
    }
    if (lightCount / out.length < 0.5) {
      for (let i = 0; i < out.length; i++) out[i] = 255 - out[i];
      lo = percentileU8(out, 1);
      hi = percentileU8(out, 99);
    }
  }

  // Stretch faint scans
  if (hi - lo >= 25 && hi - lo < 160) {
    const scale = 255 / (hi - lo);
    for (let i = 0; i < out.length; i++) {
      const v = Math.round((out[i] - lo) * scale);
      out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

function resizeGrayBilinear(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return new Uint8Array(src);
  const dst = new Uint8Array(dw * dh);

  // Area averaging when downscaling strongly for crisp anti-aliased strokes
  if (dw < sw && dh < sh) {
    const xRatio = sw / dw;
    const yRatio = sh / dh;
    for (let dy = 0; dy < dh; dy++) {
      const sy0 = dy * yRatio;
      const sy1 = Math.min(sh, sy0 + yRatio);
      const iy0 = Math.floor(sy0);
      const iy1 = Math.min(sh - 1, Math.ceil(sy1) - 1);
      for (let dx = 0; dx < dw; dx++) {
        const sx0 = dx * xRatio;
        const sx1 = Math.min(sw, sx0 + xRatio);
        const ix0 = Math.floor(sx0);
        const ix1 = Math.min(sw - 1, Math.ceil(sx1) - 1);
        let sum = 0;
        let weight = 0;
        for (let y = iy0; y <= iy1; y++) {
          const wy = Math.min(y + 1, sy1) - Math.max(y, sy0);
          const rowOff = y * sw;
          for (let x = ix0; x <= ix1; x++) {
            const wx = Math.min(x + 1, sx1) - Math.max(x, sx0);
            const w = wx * wy;
            sum += src[rowOff + x] * w;
            weight += w;
          }
        }
        dst[dy * dw + dx] = weight > 0 ? Math.round(sum / weight) : 255;
      }
    }
    return dst;
  }

  const xScale = sw / dw;
  const yScale = sh / dh;
  for (let dy = 0; dy < dh; dy++) {
    const sy = (dy + 0.5) * yScale - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, sy - y0));
    const r0 = y0 * sw;
    const r1 = y1 * sw;
    for (let dx = 0; dx < dw; dx++) {
      const sx = (dx + 0.5) * xScale - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, sx - x0));
      const top = src[r0 + x0] * (1 - wx) + src[r0 + x1] * wx;
      const bot = src[r1 + x0] * (1 - wx) + src[r1 + x1] * wx;
      dst[dy * dw + dx] = Math.round(top * (1 - wy) + bot * wy);
    }
  }
  return dst;
}

function padReplicate(gray, w, h, margin) {
  const nw = w + margin * 2;
  const nh = h + margin * 2;
  const out = new Uint8Array(nw * nh);
  for (let ny = 0; ny < nh; ny++) {
    const sy = Math.max(0, Math.min(h - 1, ny - margin));
    const srcOff = sy * w;
    const dstOff = ny * nw;
    for (let nx = 0; nx < nw; nx++) {
      const sx = Math.max(0, Math.min(w - 1, nx - margin));
      out[dstOff + nx] = gray[srcOff + sx];
    }
  }
  return { gray: out, width: nw, height: nh };
}

// ---------- Pure-JS DBNet Post-Processing (ported from waraqa-rs/src/text_lines.rs) ----------
function convexHull(points) {
  if (points.length <= 1) return points.slice();
  const sorted = points.slice().sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function minAreaRect(points) {
  const hull = convexHull(points);
  if (hull.length === 0) return null;
  if (hull.length === 1) {
    return { cx: hull[0][0], cy: hull[0][1], ux: 1, uy: 0, halfU: 0.5, halfV: 0.5 };
  }

  let bestArea = Infinity;
  let best = null;

  for (let i = 0; i < hull.length; i++) {
    const p0 = hull[i];
    const p1 = hull[(i + 1) % hull.length];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;

    let minU = Infinity, maxU = -Infinity;
    let minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const pu = p[0] * ux + p[1] * uy;
      const pv = p[0] * vx + p[1] * vy;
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
      const midU = (minU + maxU) * 0.5;
      const midV = (minV + maxV) * 0.5;
      best = {
        cx: midU * ux + midV * vx,
        cy: midU * uy + midV * vy,
        ux,
        uy,
        halfU: w * 0.5,
        halfV: h * 0.5
      };
    }
  }
  return best;
}

function rectMeanScore(prob, pw, ph, rect) {
  const corners = rectCorners(rect);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [cx, cy] of corners) {
    if (cx < x0) x0 = cx;
    if (cx > x1) x1 = cx;
    if (cy < y0) y0 = cy;
    if (cy > y1) y1 = cy;
  }
  const ix0 = Math.max(0, Math.floor(x0));
  const ix1 = Math.min(pw - 1, Math.ceil(x1));
  const iy0 = Math.max(0, Math.floor(y0));
  const iy1 = Math.min(ph - 1, Math.ceil(y1));

  let sum = 0;
  let cnt = 0;
  for (let y = iy0; y <= iy1; y++) {
    const rowOff = y * pw;
    for (let x = ix0; x <= ix1; x++) {
      const dx = x - rect.cx;
      const dy = y - rect.cy;
      const pu = Math.abs(dx * rect.ux + dy * rect.uy);
      const pv = Math.abs(-dx * rect.uy + dy * rect.ux);
      if (pu <= rect.halfU + 0.5 && pv <= rect.halfV + 0.5) {
        sum += prob[rowOff + x];
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function rectCorners(r) {
  const ux = r.ux * r.halfU;
  const uy = r.uy * r.halfU;
  const vx = -r.uy * r.halfV;
  const vy = r.ux * r.halfV;
  return [
    [r.cx - ux - vx, r.cy - uy - vy],
    [r.cx + ux - vx, r.cy + uy - vy],
    [r.cx + ux + vx, r.cy + uy + vy],
    [r.cx - ux + vx, r.cy - uy + vy]
  ];
}

function boxesFromProbMap(prob, pw, ph, origW, origH) {
  const visited = new Uint8Array(pw * ph);
  const queueX = new Int32Array(pw * ph);
  const queueY = new Int32Array(pw * ph);
  const sx = origW / pw;
  const sy = origH / ph;
  const boxes = [];

  for (let y = 0; y < ph && boxes.length < DB_MAX_CANDIDATES; y++) {
    for (let x = 0; x < pw && boxes.length < DB_MAX_CANDIDATES; x++) {
      const startIdx = y * pw + x;
      if (visited[startIdx] || prob[startIdx] <= DB_THRESHOLD) continue;

      let head = 0;
      let tail = 0;
      queueX[tail] = x;
      queueY[tail] = y;
      tail++;
      visited[startIdx] = 1;

      const boundary = [];
      let count = 0;

      while (head < tail) {
        const cx = queueX[head];
        const cy = queueY[head];
        head++;
        count++;

        let isBorder = cx === 0 || cy === 0 || cx === pw - 1 || cy === ph - 1;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= ph) continue;
          const rowOff = ny * pw;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= pw) continue;
            const nidx = rowOff + nx;
            if (prob[nidx] <= DB_THRESHOLD) {
              isBorder = true;
            } else if (!visited[nidx]) {
              visited[nidx] = 1;
              queueX[tail] = nx;
              queueY[tail] = ny;
              tail++;
            }
          }
        }
        if (isBorder) boundary.push([cx, cy]);
      }

      if (count < 4 || boundary.length < 3) continue;

      const rect = minAreaRect(boundary);
      if (!rect) continue;
      const shortSide = Math.min(2 * rect.halfU, 2 * rect.halfV);
      if (shortSide < DB_MIN_SIZE) continue;
      if (rectMeanScore(prob, pw, ph, rect) < DB_BOX_THRESHOLD) continue;

      // DBNet unclip expansion: dist = area * ratio / perimeter
      const w = 2 * rect.halfU;
      const h = 2 * rect.halfV;
      const perim = 2 * (w + h);
      const dist = perim > 1e-6 ? (w * h * DB_UNCLIP_RATIO) / perim : 0;
      const expanded = {
        ...rect,
        halfU: rect.halfU + dist,
        halfV: rect.halfV + dist
      };
      if (Math.min(2 * expanded.halfU, 2 * expanded.halfV) < DB_MIN_SIZE + 2) continue;

      const corners = rectCorners(expanded);
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const [px, py] of corners) {
        const gx = Math.max(0, Math.min(origW, Math.round(px * sx)));
        const gy = Math.max(0, Math.min(origH, Math.round(py * sy)));
        if (gx < bx0) bx0 = gx;
        if (gx > bx1) bx1 = gx;
        if (gy < by0) by0 = gy;
        if (gy > by1) by1 = gy;
      }
      if (bx1 - bx0 >= 4 && by1 - by0 >= 4) {
        boxes.push({ x0: bx0, y0: by0, x1: bx1, y1: by1 });
      }
    }
  }
  return boxes;
}

// ---------- Arabic RTL Reading Order (handles spreads & multi-column) ----------
function orderArabicLines(boxes, pageW, pageH) {
  if (boxes.length <= 1) return boxes.map((_, i) => i);

  // Merge boxes on the exact same visual row only if they're distinct columns or sort right-to-left
  const medianH = (() => {
    const hs = boxes.map((b) => b.y1 - b.y0).sort((a, b) => a - b);
    return hs[Math.floor(hs.length / 2)] || 20;
  })();

  // Detect two-page spread or clean two-column vertical gutter
  const findVerticalGutter = (indices, minX, maxX) => {
    const spanW = maxX - minX;
    if (indices.length < 6 || spanW < 100) return null;
    const bins = 200;
    const cover = new Uint16Array(bins);
    for (const idx of indices) {
      const b = boxes[idx];
      if (b.x1 - b.x0 > 0.62 * spanW) continue; // ignore spanning headings
      const s = Math.max(0, Math.floor(((b.x0 - minX) / spanW) * bins));
      const e = Math.min(bins - 1, Math.ceil(((b.x1 - minX) / spanW) * bins));
      for (let k = s; k <= e; k++) cover[k]++;
    }
    const startBin = Math.floor(bins * 0.35);
    const endBin = Math.ceil(bins * 0.65);
    let bestRun = 0;
    let bestCenter = -1;
    let run = 0;
    for (let k = startBin; k < endBin; k++) {
      if (cover[k] === 0) {
        run++;
        if (run > bestRun) {
          bestRun = run;
          bestCenter = k - run * 0.5;
        }
      } else {
        run = 0;
      }
    }
    if (bestRun < 4) return null; // gutter must be >= 2% of page width
    const gutterX = minX + (bestCenter / bins) * spanW;
    const rightSide = [];
    const leftSide = [];
    const spanning = [];
    for (const idx of indices) {
      const b = boxes[idx];
      if (b.x0 < gutterX && b.x1 > gutterX) spanning.push(idx);
      else if ((b.x0 + b.x1) * 0.5 >= gutterX) rightSide.push(idx);
      else leftSide.push(idx);
    }
    if (rightSide.length >= 3 && leftSide.length >= 3 && spanning.length <= Math.max(2, indices.length * 0.2)) {
      return { rightSide, leftSide, spanning };
    }
    return null;
  };

  const sortColumn = (indices) => {
    // Group boxes into visual rows (overlap >= 45% of min height), sort rows top-to-bottom,
    // and within a row sort right-to-left (descending x1) for Arabic RTL!
    const sortedByY = indices.slice().sort((a, b) => (boxes[a].y0 + boxes[a].y1) - (boxes[b].y0 + boxes[b].y1));
    const rows = [];
    for (const idx of sortedByY) {
      const b = boxes[idx];
      const bcy = (b.y0 + b.y1) * 0.5;
      let placed = false;
      for (const row of rows) {
        const ref = boxes[row[0]];
        const overlap = Math.min(ref.y1, b.y1) - Math.max(ref.y0, b.y0);
        const minH = Math.min(ref.y1 - ref.y0, b.y1 - b.y0);
        if (overlap >= 0.45 * minH || Math.abs((ref.y0 + ref.y1) * 0.5 - bcy) < 0.35 * medianH) {
          row.push(idx);
          placed = true;
          break;
        }
      }
      if (!placed) rows.push([idx]);
    }
    const out = [];
    for (const row of rows) {
      row.sort((a, b) => boxes[b].x1 - boxes[a].x1); // RTL within same line
      out.push(...row);
    }
    return out;
  };

  const allIdx = boxes.map((_, i) => i);
  const split = findVerticalGutter(allIdx, 0, pageW);
  if (!split) return sortColumn(allIdx);

  // Spanning headings above columns go first, then right column/page, then left column/page
  const colTop = Math.min(
    ...split.rightSide.concat(split.leftSide).map((i) => boxes[i].y0)
  );
  const topSpanning = sortColumn(split.spanning.filter((i) => (boxes[i].y0 + boxes[i].y1) * 0.5 < colTop + medianH));
  const botSpanning = sortColumn(split.spanning.filter((i) => (boxes[i].y0 + boxes[i].y1) * 0.5 >= colTop + medianH));
  return [...topSpanning, ...sortColumn(split.rightSide), ...sortColumn(split.leftSide), ...botSpanning];
}

// ---------- Neighbor-Aware Line Cropping (exact port of waraqa-rs preprocess::line_crop) ----------
function lineCropGray(gray, width, height, b, allBoxes) {
  const h = Math.max(4, b.y1 - b.y0);
  const cyB = (b.y0 + b.y1) * 0.5;

  let topLimit = 0;
  let botLimit = height;
  for (const nb of allBoxes) {
    if (nb === b || Math.min(nb.x1, b.x1) - Math.max(nb.x0, b.x0) <= 0) continue;
    const cyN = (nb.y0 + nb.y1) * 0.5;
    if (cyN < cyB) {
      topLimit = Math.max(topLimit, Math.min((nb.y1 + b.y0) * 0.5, b.y0 + 0.12 * h));
    } else if (cyN > cyB) {
      botLimit = Math.min(botLimit, Math.max((b.y1 + nb.y0) * 0.5, b.y1 - 0.12 * h));
    }
  }

  let sx0 = Math.max(0, Math.min(width, Math.round(b.x0 - 0.25 * h)));
  let sx1 = Math.max(0, Math.min(width, Math.round(b.x1 + 0.25 * h)));
  let sy0 = Math.max(0, Math.min(height, Math.round(Math.max(topLimit, b.y0 - 0.14 * h))));
  let sy1 = Math.max(0, Math.min(height, Math.round(Math.min(botLimit, b.y1 + 0.14 * h))));

  if (sy1 <= sy0) {
    sy0 = Math.max(0, Math.min(height - 1, Math.round(b.y0)));
    sy1 = Math.max(sy0 + 1, Math.min(height, Math.round(b.y1)));
  }
  if (sx1 <= sx0) {
    sx0 = Math.max(0, Math.min(width - 1, Math.round(b.x0)));
    sx1 = Math.max(sx0 + 1, Math.min(width, Math.round(b.x1)));
  }

  const cw = sx1 - sx0;
  const ch = sy1 - sy0;
  const crop = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const srcOff = (sy0 + y) * width + sx0;
    const dstOff = y * cw;
    crop.set(gray.subarray(srcOff, srcOff + cw), dstOff);
  }

  const padT = Math.max(0, sy0 - Math.round(b.y0 - 0.18 * h));
  const padB = Math.max(0, Math.round(b.y1 + 0.18 * h) - sy1);
  const padL = Math.max(0, sx0 - Math.round(b.x0 - 0.35 * h));
  const padR = Math.max(0, Math.round(b.x1 + 0.35 * h) - sx1);

  if (padT === 0 && padB === 0 && padL === 0 && padR === 0) {
    return { gray: crop, width: cw, height: ch, cropBox: { x0: sx0, y0: sy0, x1: sx1, y1: sy1 } };
  }

  const paper = percentileU8(crop, 90);
  const nw = cw + padL + padR;
  const nh = ch + padT + padB;
  const padded = new Uint8Array(nw * nh);
  padded.fill(paper);
  for (let y = 0; y < ch; y++) {
    padded.set(crop.subarray(y * cw, (y + 1) * cw), (y + padT) * nw + padL);
  }
  return { gray: padded, width: nw, height: nh, cropBox: { x0: sx0, y0: sy0, x1: sx1, y1: sy1 } };
}

function scaleLineToHeight(gray, w, h) {
  const newW = Math.max(8, Math.min(MAX_WIDTH, Math.round((w * LINE_HEIGHT) / Math.max(1, h))));
  const resized = resizeGrayBilinear(gray, w, h, newW, LINE_HEIGHT);
  const f32 = new Float32Array(newW * LINE_HEIGHT);
  for (let i = 0; i < resized.length; i++) {
    f32[i] = 1.0 - resized[i] / 255.0; // ink = 1, paper = 0
  }
  return { data: f32, width: newW, height: LINE_HEIGHT };
}

// Fallback ink-band splitter when DBNet returns 0 boxes on a tiny tight snippet
function fallbackTextBands(gray, width, height) {
  const lo = percentileU8(gray, 2);
  const hi = percentileU8(gray, 98);
  if (hi - lo < 20) return [{ x0: 0, y0: 0, x1: width, y1: height }];
  const thresh = lo + 0.55 * (hi - lo);
  const minInk = Math.max(1, Math.floor(0.003 * width));
  const bands = [];
  let inBand = false;
  let start = 0;
  for (let y = 0; y < height; y++) {
    let cnt = 0;
    const off = y * width;
    for (let x = 0; x < width; x++) {
      if (gray[off + x] <= thresh) cnt++;
    }
    if (cnt > minInk && !inBand) {
      inBand = true;
      start = y;
    } else if (cnt <= minInk && inBand) {
      inBand = false;
      bands.push([start, y]);
    }
  }
  if (inBand) bands.push([start, height]);
  if (!bands.length) return [{ x0: 0, y0: 0, x1: width, y1: height }];

  const tallest = Math.max(...bands.map(([a, b]) => b - a));
  const merged = [bands[0].slice()];
  for (let i = 1; i < bands.length; i++) {
    if (bands[i][0] - merged[merged.length - 1][1] <= Math.max(2, 0.25 * tallest)) {
      merged[merged.length - 1][1] = bands[i][1];
    } else {
      merged.push(bands[i].slice());
    }
  }
  return merged
    .filter(([a, b]) => b - a >= Math.max(4, 0.25 * tallest))
    .map(([y0, y1]) => {
      let x0 = width;
      let x1 = 0;
      for (let y = y0; y < y1; y++) {
        const off = y * width;
        for (let x = 0; x < width; x++) {
          if (gray[off + x] <= thresh) {
            if (x < x0) x0 = x;
            if (x + 1 > x1) x1 = x + 1;
          }
        }
      }
      return x1 > x0 ? { x0, y0, x1, y1 } : { x0: 0, y0, x1: width, y1 };
    });
}

// ---------- ONNX Session Management inside Worker ----------
let ort = null;
let linesSession = null;
let linesInputName = null;
let readerSession = null;
let loadedVariant = null;

async function ensureOrt() {
  if (ort) return ort;
  ort = await import(ORT_WASM_MODULE_URL);
  ort.env.wasm.wasmPaths = ORT_CDN_BASE;
  ort.env.wasm.numThreads = 1; // Each parallel Web Worker uses 1 clean WASM thread (works without COOP/COEP)
  ort.env.wasm.simd = true;
  return ort;
}

async function initSessions(variant = 'v1-int8') {
  if (linesSession && readerSession && loadedVariant === variant) {
    return;
  }

  const ortMod = await ensureOrt();
  const cache = await caches.open(WARAQA_CACHE_NAME);

  const [linesResp, readerResp] = await Promise.all([
    cache.match(CACHE_KEYS.lines),
    cache.match(CACHE_KEYS[variant] || CACHE_KEYS['v1-int8'])
  ]);

  if (!linesResp || !readerResp) {
    throw new Error('WARAQA_NOT_DOWNLOADED');
  }

  if (readerSession) {
    await readerSession.release().catch(() => {});
    readerSession = null;
  }

  if (!linesSession) {
    const linesBuf = await linesResp.arrayBuffer();
    linesSession = await ortMod.InferenceSession.create(new Uint8Array(linesBuf), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all'
    });
    linesInputName = linesSession.inputNames[0];
  }

  const readerBuf = await readerResp.arrayBuffer();
  readerSession = await ortMod.InferenceSession.create(new Uint8Array(readerBuf), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all'
  });
  loadedVariant = variant;
}

async function detectLinesSingle(gray, width, height) {
  const maxSide = Math.max(width, height);
  const ratio = maxSide > DB_LONG_SIDE ? DB_LONG_SIDE / maxSide : 1.0;
  const rh = Math.max(32, Math.round(Math.floor(height * ratio) / 32) * 32);
  const rw = Math.max(32, Math.round(Math.floor(width * ratio) / 32) * 32);
  const resized = resizeGrayBilinear(gray, width, height, rw, rh);

  const plane = rh * rw;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const f = resized[i] / 255.0;
    data[i] = (f - DB_MEAN[0]) / DB_STD[0];
    data[plane + i] = (f - DB_MEAN[1]) / DB_STD[1];
    data[2 * plane + i] = (f - DB_MEAN[2]) / DB_STD[2];
  }

  const tensor = new ort.Tensor('float32', data, [1, 3, rh, rw]);
  const out = await linesSession.run({ [linesInputName]: tensor });
  const outTensor = out[linesSession.outputNames[0]];
  const [, , ph, pw] = outTensor.dims;
  const boxes = boxesFromProbMap(outTensor.data, pw, ph, width, height);
  tensor.dispose?.();
  outTensor.dispose?.();
  return boxes;
}

async function detectLines(gray, width, height) {
  if (width < 4 || height < 4) return [];
  if (height >= DB_SMALL) {
    return detectLinesSingle(gray, width, height);
  }
  const padded = padReplicate(gray, width, height, DB_MARGIN);
  const scale = Math.max(1.0, Math.min(DB_MAX_ZOOM, DB_SMALL / padded.height));
  let bigGray = padded.gray;
  let bw = padded.width;
  let bh = padded.height;
  if (scale > 1.0 && Math.round(bw * scale) * Math.round(bh * scale) <= 4_000_000) {
    bw = Math.max(1, Math.round(bw * scale));
    bh = Math.max(1, Math.round(bh * scale));
    bigGray = resizeGrayBilinear(padded.gray, padded.width, padded.height, bw, bh);
  }
  const sx = bw / padded.width;
  const sy = bh / padded.height;
  const raw = await detectLinesSingle(bigGray, bw, bh);
  const boxes = [];
  for (const b of raw) {
    const x0 = Math.max(0, b.x0 / sx - DB_MARGIN);
    const y0 = Math.max(0, b.y0 / sy - DB_MARGIN);
    const x1 = Math.min(width, b.x1 / sx - DB_MARGIN);
    const y1 = Math.min(height, b.y1 / sy - DB_MARGIN);
    if (x1 - x0 >= 3 && y1 - y0 >= 3) {
      boxes.push({ x0, y0, x1, y1 });
    }
  }
  return boxes;
}

function roundUp(n, mult) {
  return Math.ceil(n / mult) * mult;
}

function makeBatches(inputs) {
  const order = inputs.map((_, i) => i).sort((a, b) => inputs[a].width - inputs[b].width);
  const batches = [];
  let start = 0;
  while (start < order.length) {
    let end = start + 1;
    while (end < order.length) {
      const count = end - start + 1;
      const paddedW = roundUp(inputs[order[end]].width + PAD_RIGHT, 4);
      if (count > MAX_BATCH_LINES || count * paddedW > BATCH_PIXELS) break;
      end++;
    }
    batches.push(order.slice(start, end));
    start = end;
  }
  return batches;
}

function greedyCtcDecode(logprobsData, rowOffset, seqLen, vocabSize) {
  let prev = 0;
  const chars = [];
  const confs = [];
  for (let t = 0; t < seqLen; t++) {
    const base = rowOffset + t * vocabSize;
    let bestK = 0;
    let bestVal = logprobsData[base];
    for (let k = 1; k < vocabSize; k++) {
      const v = logprobsData[base + k];
      if (v > bestVal) {
        bestVal = v;
        bestK = k;
      }
    }
    if (bestK !== 0 && bestK !== prev) {
      const ch = ALPHABET[bestK - 1];
      if (ch !== undefined) {
        chars.push(ch);
        confs.push(Math.exp(bestVal));
      }
    } else if (bestK !== 0 && confs.length > 0) {
      const p = Math.exp(bestVal);
      if (p > confs[confs.length - 1]) confs[confs.length - 1] = p;
    }
    prev = bestK;
  }
  const visual = chars.join('').trim();
  const meanConf = confs.length ? (confs.reduce((a, b) => a + b, 0) / confs.length) * 100 : 0;
  return { visual, confidence: meanConf };
}

async function recognizeScaledLines(scaledLines, onLineProgress) {
  const results = new Array(scaledLines.length);
  const batches = makeBatches(scaledLines);
  let doneLines = 0;

  for (const batch of batches) {
    let maxW = 0;
    for (const idx of batch) {
      if (scaledLines[idx].width > maxW) maxW = scaledLines[idx].width;
    }
    const paddedW = roundUp(maxW + PAD_RIGHT, 4);
    const B = batch.length;
    const xData = new Float32Array(B * LINE_HEIGHT * paddedW);
    const widthsData = new BigInt64Array(B);

    for (let row = 0; row < B; row++) {
      const item = scaledLines[batch[row]];
      widthsData[row] = BigInt(item.width);
      const rowBase = row * LINE_HEIGHT * paddedW;
      for (let y = 0; y < LINE_HEIGHT; y++) {
        xData.set(
          item.data.subarray(y * item.width, (y + 1) * item.width),
          rowBase + y * paddedW
        );
      }
    }

    const imageTensor = new ort.Tensor('float32', xData, [B, 1, LINE_HEIGHT, paddedW]);
    const widthsTensor = new ort.Tensor('int64', widthsData, [B]);

    const outputs = await readerSession.run({ image: imageTensor, widths: widthsTensor });
    const logprobs = outputs[readerSession.outputNames[0]];
    const lengths = outputs[readerSession.outputNames[1]];

    const [, maxT, vocabSize] = logprobs.dims;
    const lpData = logprobs.data;
    const lenData = lengths.data;

    for (let row = 0; row < B; row++) {
      const seqLen = Math.min(maxT, Number(lenData[row]));
      const rowOffset = row * maxT * vocabSize;
      const { visual, confidence } = greedyCtcDecode(lpData, rowOffset, seqLen, vocabSize);
      const logical = logicalFromVisual(visual).normalize('NFC').trim();
      results[batch[row]] = { text: logical, visual, confidence };
    }

    imageTensor.dispose?.();
    widthsTensor.dispose?.();
    logprobs.dispose?.();
    lengths.dispose?.();

    doneLines += B;
    onLineProgress?.(doneLines / scaledLines.length);
  }

  return results;
}

/**
 * Estimates per-word RTL bounding boxes along a recognized line box so the
 * Selection Word Editor can highlight words on the cropped image preview.
 */
function buildLineWords(text, lineIndex, confidence, box, includeBoxes) {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  if (!includeBoxes || !box) {
    return tokens.map((tok) => ({
      text: tok,
      confidence,
      bbox: null,
      lineIndex
    }));
  }

  const totalWeight = tokens.reduce((sum, t) => sum + Math.max(1, t.length) + 0.6, 0);
  const lineW = Math.max(1, box.x1 - box.x0);
  // Arabic words read Right -> Left across the line box
  let cursorRight = box.x1;
  return tokens.map((tok) => {
    const share = (Math.max(1, tok.length) + 0.6) / totalWeight;
    const wPx = share * lineW;
    const x0 = Math.max(box.x0, cursorRight - wPx);
    const x1 = cursorRight;
    cursorRight = x0;
    return {
      text: tok,
      confidence,
      bbox: { x0, y0: box.y0, x1, y1: box.y1 },
      lineIndex
    };
  });
}

async function recognizeRgbaImage({ rgbaBuffer, width, height, variant, includeBoxes, jobId }) {
  await initSessions(variant);

  const gray = rgbaToGray(new Uint8Array(rgbaBuffer), width, height);
  const normGray = normalizeContrastGentle(gray, width, height);

  self.postMessage({ type: 'progress', jobId, stage: 'Detecting Arabic text lines...', progress: 0.15 });
  let boxes = await detectLines(normGray, width, height);

  if (boxes.length === 0) {
    boxes = fallbackTextBands(normGray, width, height);
  }

  const orderedIndices = orderArabicLines(boxes, width, height);
  const orderedBoxes = orderedIndices.map((i) => boxes[i]);

  const scaledLines = orderedBoxes.map((box) => {
    const cropped = lineCropGray(normGray, width, height, box, boxes);
    const normLine = normalizeContrastGentle(cropped.gray, cropped.width, cropped.height);
    return scaleLineToHeight(normLine, cropped.width, cropped.height);
  });

  if (scaledLines.length === 0) {
    return { text: '', words: [], lineCount: 0 };
  }

  self.postMessage({
    type: 'progress',
    jobId,
    stage: `Reading ${scaledLines.length} Arabic line${scaledLines.length === 1 ? '' : 's'}...`,
    progress: 0.25
  });

  const recs = await recognizeScaledLines(scaledLines, (frac) => {
    self.postMessage({
      type: 'progress',
      jobId,
      stage: `Reading ${scaledLines.length} Arabic line${scaledLines.length === 1 ? '' : 's'}...`,
      progress: 0.25 + frac * 0.73
    });
  });

  const linesOut = [];
  const wordsOut = [];
  let lineIndex = 0;

  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    if (!rec || !rec.text) continue;
    linesOut.push(rec.text);
    const lineWords = buildLineWords(
      rec.text,
      lineIndex,
      rec.confidence,
      orderedBoxes[i],
      includeBoxes
    );
    wordsOut.push(...lineWords);
    lineIndex++;
  }

  return {
    text: linesOut.join('\n'),
    words: wordsOut,
    lineCount: linesOut.length
  };
}

// ---------- Worker Message Bus ----------
self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      await initSessions(msg.variant || 'v1-int8');
      self.postMessage({ type: 'ready', jobId: msg.jobId });
      return;
    }

    if (msg.type === 'recognize') {
      const result = await recognizeRgbaImage(msg);
      self.postMessage({ type: 'result', jobId: msg.jobId, result });
      return;
    }

    if (msg.type === 'dispose') {
      if (linesSession) await linesSession.release().catch(() => {});
      if (readerSession) await readerSession.release().catch(() => {});
      linesSession = null;
      readerSession = null;
      loadedVariant = null;
      self.postMessage({ type: 'disposed', jobId: msg.jobId });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId: msg.jobId,
      message: err?.message || String(err)
    });
  }
};
