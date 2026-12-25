/**
 * Perceptual Color Spaces, Color Distance Metrics & CIELAB k-means++ Palette Extraction
 * - Precomputed 256-entry sRGB linearization LUT
 * - CIE 1976 L*a*b* (D65), Björn Ottosson Oklab, HSV cylindrical, RGB Euclidean
 * - CIE76 Delta-E and exact Sharma et al. (2005) CIEDE2000 Delta-E
 * - Deterministic k-means++ palette extraction with anti-aliasing blend suppression
 */

import type {
  ColorFilterConfig,
  ColorSpaceMetric,
  LabColor,
  OklabColor,
  RgbColor,
} from '../../types/domain.ts';
import type { PaletteSwatch } from '../../types/worker.ts';
import { getSyncedWasmEngine } from '../../wasm/bridge.ts';

/** Precomputed 256-entry sRGB [0..255] -> linear light [0..1] LUT */
export const SRGB_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] =
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const D65_XN = 0.95047;
const D65_YN = 1.0;
const D65_ZN = 1.08883;
const LAB_EPSILON = 216 / 24389; // 0.008856451679035631
const LAB_KAPPA = 24389 / 27; // 903.2962962962963
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const POW25_7 = 6103515625; // 25^7
const SIN_60_DEG = 0.8660254037844387;

// Module-level zero-allocation scratch buffers for tight inner loops
const _labScratch = new Float64Array(3);
const _hsvScratch = new Float64Array(3);
const _oklabScratch = new Float64Array(3);
const _histCounts = new Uint32Array(32768);
const _histSumR = new Uint32Array(32768);
const _histSumG = new Uint32Array(32768);
const _histSumB = new Uint32Array(32768);
const _histTouched = new Int32Array(32768);

/**
 * Fast 64-sample content fingerprint (~2 microseconds) used to validate WeakMap caches
 * keyed by `rgba.buffer` even if a sub-view is passed or pixels are mutated in-place.
 */
export function computeRgbaFingerprint(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ width, 16777619) >>> 0;
  h = Math.imul(h ^ height, 16777619) >>> 0;
  h = Math.imul(h ^ rgba.byteOffset, 16777619) >>> 0;
  const len = rgba.length;
  h = Math.imul(h ^ len, 16777619) >>> 0;
  if (len >= 4) {
    const step = Math.max(4, ((len >> 6) & ~3));
    for (let i = 0; i < len; i += step) {
      const px =
        (rgba[i]! << 24) |
        (rgba[i + 1]! << 16) |
        (rgba[i + 2]! << 8) |
        rgba[i + 3]!;
      h = Math.imul(h ^ px, 16777619) >>> 0;
    }
    const last = len - 4;
    const lastPx =
      (rgba[last]! << 24) |
      (rgba[last + 1]! << 16) |
      (rgba[last + 2]! << 8) |
      rgba[last + 3]!;
    h = Math.imul(h ^ lastPx, 16777619) >>> 0;
  }
  return h;
}

function srgbChannelToLinear(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 1;
  const iv = v | 0;
  if (iv === v) {
    return SRGB_TO_LINEAR[iv]!;
  }
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

/** Exact sRGB (0-255) -> CIE L*a*b* (D65 2-degree standard observer) */
export function rgbToLab(rgb: RgbColor): LabColor {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / D65_XN;
  const y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / D65_YN;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / D65_ZN;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/** Zero-allocation sRGB byte [0..255] -> CIELAB writer for tight CV inner loops */
export function rgbBytesToLabInto(
  r: number,
  g: number,
  b: number,
  out: Float64Array,
  offset = 0,
): void {
  const rl = SRGB_TO_LINEAR[r & 255]!;
  const gl = SRGB_TO_LINEAR[g & 255]!;
  const bl = SRGB_TO_LINEAR[b & 255]!;

  const fx = labF((0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / D65_XN);
  const fy = labF((0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl) / D65_YN);
  const fz = labF((0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / D65_ZN);

  out[offset] = 116 * fy - 16;
  out[offset + 1] = 500 * (fx - fy);
  out[offset + 2] = 200 * (fy - fz);
}

/** Fast inline tuple conversion for tight loops (no object allocation overhead if reused) */
export function rgbBytesToLabTuple(r: number, g: number, b: number): [number, number, number] {
  const rl = SRGB_TO_LINEAR[r & 255]!;
  const gl = SRGB_TO_LINEAR[g & 255]!;
  const bl = SRGB_TO_LINEAR[b & 255]!;

  const fx = labF((0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / D65_XN);
  const fy = labF((0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl) / D65_YN);
  const fz = labF((0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / D65_ZN);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function rgbBytesToOklabInto(r: number, g: number, b: number, out: Float64Array): void {
  const rl = SRGB_TO_LINEAR[r & 255]!;
  const gl = SRGB_TO_LINEAR[g & 255]!;
  const bl = SRGB_TO_LINEAR[b & 255]!;

  const l_ = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl);
  const m_ = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl);
  const s_ = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl);

  out[0] = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  out[1] = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  out[2] = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
}

function rgbFloatToHsvConeInto(r8: number, g8: number, b8: number, out: Float64Array): void {
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const d = max - min;
  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === r) {
      h = ((g - b) / d) % 6;
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h *= Math.PI / 3;
    if (h < 0) h += 2 * Math.PI;
  }
  const chroma = s * v;
  out[0] = chroma * Math.cos(h);
  out[1] = chroma * Math.sin(h);
  out[2] = v;
}

/** Exact Björn Ottosson sRGB (0-255) -> Oklab (L in [0, 1], a/b in ~[-0.4, 0.4]) */
export function rgbToOklab(rgb: RgbColor): OklabColor {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

/** CIE76 Euclidean Delta-E in CIELAB space */
export function deltaE76(a: LabColor, b: LabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/** Exact scalar Sharma, Wu & Dalal (2005) CIEDE2000 color difference (zero allocations) */
function deltaE2000Scalar(
  L1: number,
  a1: number,
  b1: number,
  L2: number,
  a2: number,
  b2: number,
): number {
  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar2 = Cbar * Cbar;
  const Cbar7 = Cbar2 * Cbar2 * Cbar2 * Cbar;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + POW25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.sqrt(a1p * a1p + b1 * b1);
  const C2p = Math.sqrt(a2p * a2p + b2 * b2);

  const h1p =
    b1 === 0 && a1p === 0
      ? 0
      : ((Math.atan2(b1, a1p) * RAD_TO_DEG) + 360) % 360;
  const h2p =
    b2 === 0 && a2p === 0
      ? 0
      : ((Math.atan2(b2, a2p) * RAD_TO_DEG) + 360) % 360;

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp = 0;
  const C1pC2p = C1p * C2p;
  if (C1pC2p !== 0) {
    const diff = h2p - h1p;
    if (Math.abs(diff) <= 180) {
      dhp = diff;
    } else if (diff > 180) {
      dhp = diff - 360;
    } else {
      dhp = diff + 360;
    }
  }

  const dHp = 2 * Math.sqrt(C1pC2p) * Math.sin(0.5 * dhp * DEG_TO_RAD);

  const Lbarp = 0.5 * (L1 + L2);
  const Cbarp = 0.5 * (C1p + C2p);

  let hbarp = h1p + h2p;
  if (C1pC2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) {
      hbarp = 0.5 * (h1p + h2p);
    } else if (h1p + h2p < 360) {
      hbarp = 0.5 * (h1p + h2p + 360);
    } else {
      hbarp = 0.5 * (h1p + h2p - 360);
    }
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG_TO_RAD) +
    0.24 * Math.cos((2 * hbarp) * DEG_TO_RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG_TO_RAD) -
    0.2 * Math.cos((4 * hbarp - 63) * DEG_TO_RAD);

  const thetaArg = (hbarp - 275) / 25;
  const dTheta = 30 * Math.exp(-(thetaArg * thetaArg));
  const Cbarp2 = Cbarp * Cbarp;
  const Cbarp7 = Cbarp2 * Cbarp2 * Cbarp2 * Cbarp;
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + POW25_7));

  const LbarpMinus50Sq = (Lbarp - 50) * (Lbarp - 50);
  const SL = 1 + (0.015 * LbarpMinus50Sq) / Math.sqrt(20 + LbarpMinus50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * DEG_TO_RAD) * RC;

  const termL = dLp / SL;
  const termC = dCp / SC;
  const termH = dHp / SH;

  const sumSq = termL * termL + termC * termC + termH * termH + RT * termC * termH;
  return sumSq <= 0 ? 0 : Math.sqrt(sumSq);
}

/** Exact Sharma, Wu & Dalal (2005) CIEDE2000 color difference (kL = kC = kH = 1) */
export function deltaE2000(lab1: LabColor, lab2: LabColor): number {
  return deltaE2000Scalar(lab1.L, lab1.a, lab1.b, lab2.L, lab2.a, lab2.b);
}

/** Oklab perceptual distance scaled to 0-100 (white-to-black = 100) */
export function deltaOklab(a: OklabColor, b: OklabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return 100 * Math.sqrt(dL * dL + da * da + db * db);
}

/** Convert sRGB (0-255) to cylindrical HSV cone coordinates (scaled to 0-100 distance range) */
function rgbToHsvCone(rgb: RgbColor): [number, number, number] {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === r) {
      h = ((g - b) / d) % 6;
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h *= Math.PI / 3;
    if (h < 0) h += 2 * Math.PI;
  }
  const chroma = s * v;
  return [chroma * Math.cos(h), chroma * Math.sin(h), v];
}

/** Cylindrical HSV cone distance scaled to [0, ~141] with black-to-white = 100 */
export function deltaHsv(a: RgbColor, b: RgbColor): number {
  const [x1, y1, v1] = rgbToHsvCone(a);
  const [x2, y2, v2] = rgbToHsvCone(b);
  const dx = x1 - x2;
  const dy = y1 - y2;
  const dv = v1 - v2;
  return 100 * Math.sqrt(dv * dv + 0.5 * (dx * dx + dy * dy));
}

/** Euclidean RGB distance in [0, 441.67] */
export function deltaRgb(a: RgbColor, b: RgbColor): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Unified color distance across all 5 supported metrics */
export function colorDistance(
  pixel: RgbColor,
  target: RgbColor,
  metric: ColorSpaceMetric,
): number {
  switch (metric) {
    case 'lab76':
      return deltaE76(rgbToLab(pixel), rgbToLab(target));
    case 'ciede2000':
      return deltaE2000(rgbToLab(pixel), rgbToLab(target));
    case 'oklab':
      return deltaOklab(rgbToOklab(pixel), rgbToOklab(target));
    case 'hsv':
      return deltaHsv(pixel, target);
    case 'rgb':
      return deltaRgb(pixel, target);
  }
}

interface BinBoundsCacheEntry {
  binMinDist: Float32Array;
  binMaxDist: Float32Array;
  binComputed: Uint8Array;
}

const BIN_BOUNDS_LRU_MAX = 16;
const binBoundsLru = new Map<string, BinBoundsCacheEntry>();

function getOrCreateBinBounds(
  metric: ColorSpaceMetric,
  swatches: RgbColor[],
): BinBoundsCacheEntry {
  let key = metric;
  for (let i = 0; i < swatches.length; i++) {
    const s = swatches[i]!;
    key += `|${s.r},${s.g},${s.b}`;
  }
  const existing = binBoundsLru.get(key);
  if (existing) {
    // Refresh LRU order
    binBoundsLru.delete(key);
    binBoundsLru.set(key, existing);
    return existing;
  }
  if (binBoundsLru.size >= BIN_BOUNDS_LRU_MAX) {
    const oldestKey = binBoundsLru.keys().next().value;
    if (oldestKey !== undefined) binBoundsLru.delete(oldestKey);
  }
  const entry: BinBoundsCacheEntry = {
    binMinDist: new Float32Array(32768),
    binMaxDist: new Float32Array(32768),
    binComputed: new Uint8Array(32768),
  };
  binBoundsLru.set(key, entry);
  return entry;
}

const EXACT_CACHE_SIZE = 4096;
const EXACT_CACHE_MASK = EXACT_CACHE_SIZE - 1;

export interface CompiledColorFilter {
  mode: 'foreground' | 'background';
  metric: ColorSpaceMetric;
  threshold: number;
  swatchesRgb: RgbColor[];
  swatchesLab: LabColor[];
  swatchesOklab: OklabColor[];
  swatchesHsv: Array<[number, number, number]>;
  /** Flat swatch coordinates for active metric (length = swatches.length * 3) */
  _swFlat: Float64Array;
  /** Shared lazy 15-bit RGB (32x32x32) exact conservative distance bounds */
  _binMinDist: Float32Array;
  _binMaxDist: Float32Array;
  _binComputed: Uint8Array;
  /** Per-threshold 15-bit decision LUT: 0=uncomputed, 1=guaranteed reject, 2=boundary/match */
  _binDecision: Uint8Array;
  /** L1-resident direct-mapped exact 24-bit RGB distance cache */
  _exactKey: Int32Array;
  _exactDist: Float32Array;
}

/** Precomputes swatch representations & lazy exact-bound 15-bit LUT once before pixel scans */
export function compileColorFilter(config: ColorFilterConfig): CompiledColorFilter {
  const swatchesLab = config.swatches.map((s) => rgbToLab(s));
  const swatchesOklab = config.swatches.map((s) => rgbToOklab(s));
  const swatchesHsv = config.swatches.map((s) => rgbToHsvCone(s));

  const n = config.swatches.length;
  const swFlat = new Float64Array(n * 3);
  switch (config.metric) {
    case 'rgb':
      for (let i = 0; i < n; i++) {
        const s = config.swatches[i]!;
        swFlat[i * 3] = s.r;
        swFlat[i * 3 + 1] = s.g;
        swFlat[i * 3 + 2] = s.b;
      }
      break;
    case 'lab76':
    case 'ciede2000':
      for (let i = 0; i < n; i++) {
        const s = swatchesLab[i]!;
        swFlat[i * 3] = s.L;
        swFlat[i * 3 + 1] = s.a;
        swFlat[i * 3 + 2] = s.b;
      }
      break;
    case 'oklab':
      for (let i = 0; i < n; i++) {
        const s = swatchesOklab[i]!;
        swFlat[i * 3] = s.L;
        swFlat[i * 3 + 1] = s.a;
        swFlat[i * 3 + 2] = s.b;
      }
      break;
    case 'hsv':
      for (let i = 0; i < n; i++) {
        const s = swatchesHsv[i]!;
        swFlat[i * 3] = s[0];
        swFlat[i * 3 + 1] = s[1];
        swFlat[i * 3 + 2] = s[2];
      }
      break;
  }

  const bounds = getOrCreateBinBounds(config.metric, config.swatches);
  const exactKey = new Int32Array(EXACT_CACHE_SIZE);
  exactKey.fill(-1);

  return {
    mode: config.mode,
    metric: config.metric,
    threshold: config.threshold,
    swatchesRgb: config.swatches,
    swatchesLab,
    swatchesOklab,
    swatchesHsv,
    _swFlat: swFlat,
    _binMinDist: bounds.binMinDist,
    _binMaxDist: bounds.binMaxDist,
    _binComputed: bounds.binComputed,
    _binDecision: new Uint8Array(32768),
    _exactKey: exactKey,
    _exactDist: new Float32Array(EXACT_CACHE_SIZE),
  };
}

/** Zero-allocation exact minimum swatch distance for an opaque sRGB byte triple [0..255] */
function minSwatchDistanceOpaque(
  pr: number,
  pg: number,
  pb: number,
  compiled: CompiledColorFilter,
): number {
  const swFlat = compiled._swFlat;
  const len3 = swFlat.length;
  if (len3 === 0) return Infinity;

  let best = Infinity;
  switch (compiled.metric) {
    case 'rgb': {
      for (let i = 0; i < len3; i += 3) {
        const dr = pr - swFlat[i]!;
        const dg = pg - swFlat[i + 1]!;
        const db = pb - swFlat[i + 2]!;
        const d2 = dr * dr + dg * dg + db * db;
        if (d2 < best) best = d2;
      }
      return Math.sqrt(best);
    }
    case 'lab76': {
      rgbBytesToLabInto(pr, pg, pb, _labScratch, 0);
      const L = _labScratch[0]!;
      const la = _labScratch[1]!;
      const lb = _labScratch[2]!;
      for (let i = 0; i < len3; i += 3) {
        const dL = L - swFlat[i]!;
        const da = la - swFlat[i + 1]!;
        const db = lb - swFlat[i + 2]!;
        const d2 = dL * dL + da * da + db * db;
        if (d2 < best) best = d2;
      }
      return Math.sqrt(best);
    }
    case 'ciede2000': {
      rgbBytesToLabInto(pr, pg, pb, _labScratch, 0);
      const L = _labScratch[0]!;
      const la = _labScratch[1]!;
      const lb = _labScratch[2]!;
      for (let i = 0; i < len3; i += 3) {
        const d = deltaE2000Scalar(L, la, lb, swFlat[i]!, swFlat[i + 1]!, swFlat[i + 2]!);
        if (d < best) best = d;
      }
      return best;
    }
    case 'oklab': {
      rgbBytesToOklabInto(pr, pg, pb, _oklabScratch);
      const L = _oklabScratch[0]!;
      const oa = _oklabScratch[1]!;
      const ob = _oklabScratch[2]!;
      for (let i = 0; i < len3; i += 3) {
        const dL = L - swFlat[i]!;
        const da = oa - swFlat[i + 1]!;
        const db = ob - swFlat[i + 2]!;
        const d2 = dL * dL + da * da + db * db;
        if (d2 < best) best = d2;
      }
      return 100 * Math.sqrt(best);
    }
    case 'hsv': {
      rgbFloatToHsvConeInto(pr, pg, pb, _hsvScratch);
      const x1 = _hsvScratch[0]!;
      const y1 = _hsvScratch[1]!;
      const v1 = _hsvScratch[2]!;
      for (let i = 0; i < len3; i += 3) {
        const dx = x1 - swFlat[i]!;
        const dy = y1 - swFlat[i + 1]!;
        const dv = v1 - swFlat[i + 2]!;
        const d2 = dv * dv + 0.5 * (dx * dx + dy * dy);
        if (d2 < best) best = d2;
      }
      return 100 * Math.sqrt(best);
    }
  }
}

function absAngleDiffDeg(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

/**
 * Compute provably rigorous interval [minPossibleDist, maxPossibleDist] over the 8x8x8 RGB cube
 * represented by 15-bit `bin = ((r>>3)<<10) | ((g>>3)<<5) | (b>>3)` across all 5 metrics.
 * Guarantees ZERO false rejects and ZERO false accepts at every threshold boundary.
 */
function ensureBinBounds(bin: number, compiled: CompiledColorFilter): void {
  if (compiled._binComputed[bin] !== 0) return;
  compiled._binComputed[bin] = 1;

  const swFlat = compiled._swFlat;
  const len3 = swFlat.length;
  if (len3 === 0) {
    compiled._binMinDist[bin] = Infinity;
    compiled._binMaxDist[bin] = Infinity;
    return;
  }

  const r0 = ((bin >> 10) & 31) << 3;
  const g0 = ((bin >> 5) & 31) << 3;
  const b0 = (bin & 31) << 3;
  const r1 = r0 + 7;
  const g1 = g0 + 7;
  const b1 = b0 + 7;

  let bestMin = Infinity;
  let bestMax = Infinity;

  switch (compiled.metric) {
    case 'rgb': {
      for (let i = 0; i < len3; i += 3) {
        const sr = swFlat[i]!;
        const sg = swFlat[i + 1]!;
        const sb = swFlat[i + 2]!;
        const cr = sr < r0 ? r0 : sr > r1 ? r1 : sr;
        const cg = sg < g0 ? g0 : sg > g1 ? g1 : sg;
        const cb = sb < b0 ? b0 : sb > b1 ? b1 : sb;
        const dMin = Math.sqrt((cr - sr) * (cr - sr) + (cg - sg) * (cg - sg) + (cb - sb) * (cb - sb));
        const drMax = Math.max(Math.abs(r0 - sr), Math.abs(r1 - sr));
        const dgMax = Math.max(Math.abs(g0 - sg), Math.abs(g1 - sg));
        const dbMax = Math.max(Math.abs(b0 - sb), Math.abs(b1 - sb));
        const dMax = Math.sqrt(drMax * drMax + dgMax * dgMax + dbMax * dbMax);
        if (dMin < bestMin) bestMin = dMin;
        if (dMax < bestMax) bestMax = dMax;
      }
      compiled._binMinDist[bin] = bestMin > 1e-4 ? bestMin - 1e-4 : 0;
      compiled._binMaxDist[bin] = bestMax + 1e-4;
      return;
    }

    case 'lab76': {
      const rl0 = SRGB_TO_LINEAR[r0]!;
      const gl0 = SRGB_TO_LINEAR[g0]!;
      const bl0 = SRGB_TO_LINEAR[b0]!;
      const rl1 = SRGB_TO_LINEAR[r1]!;
      const gl1 = SRGB_TO_LINEAR[g1]!;
      const bl1 = SRGB_TO_LINEAR[b1]!;

      const fxMin = labF((0.4124564 * rl0 + 0.3575761 * gl0 + 0.1804375 * bl0) / D65_XN);
      const fxMax = labF((0.4124564 * rl1 + 0.3575761 * gl1 + 0.1804375 * bl1) / D65_XN);
      const fyMin = labF((0.2126729 * rl0 + 0.7151522 * gl0 + 0.072175 * bl0) / D65_YN);
      const fyMax = labF((0.2126729 * rl1 + 0.7151522 * gl1 + 0.072175 * bl1) / D65_YN);
      const fzMin = labF((0.0193339 * rl0 + 0.119192 * gl0 + 0.9503041 * bl0) / D65_ZN);
      const fzMax = labF((0.0193339 * rl1 + 0.119192 * gl1 + 0.9503041 * bl1) / D65_ZN);

      const Lmin = 116 * fyMin - 16;
      const Lmax = 116 * fyMax - 16;
      const amin = 500 * (fxMin - fyMax);
      const amax = 500 * (fxMax - fyMin);
      const bmin = 200 * (fyMin - fzMax);
      const bmax = 200 * (fyMax - fzMin);

      for (let i = 0; i < len3; i += 3) {
        const sL = swFlat[i]!;
        const sa = swFlat[i + 1]!;
        const sb = swFlat[i + 2]!;
        const dL = sL < Lmin ? Lmin - sL : sL > Lmax ? sL - Lmax : 0;
        const da = sa < amin ? amin - sa : sa > amax ? sa - amax : 0;
        const db = sb < bmin ? bmin - sb : sb > bmax ? sb - bmax : 0;
        const dMin = Math.sqrt(dL * dL + da * da + db * db);
        const dLMax = Math.max(Math.abs(Lmin - sL), Math.abs(Lmax - sL));
        const daMax = Math.max(Math.abs(amin - sa), Math.abs(amax - sa));
        const dbMax = Math.max(Math.abs(bmin - sb), Math.abs(bmax - sb));
        const dMax = Math.sqrt(dLMax * dLMax + daMax * daMax + dbMax * dbMax);
        if (dMin < bestMin) bestMin = dMin;
        if (dMax < bestMax) bestMax = dMax;
      }
      compiled._binMinDist[bin] = bestMin > 1e-3 ? bestMin - 1e-3 : 0;
      compiled._binMaxDist[bin] = bestMax + 1e-3;
      return;
    }

    case 'oklab': {
      const rl0 = SRGB_TO_LINEAR[r0]!;
      const gl0 = SRGB_TO_LINEAR[g0]!;
      const bl0 = SRGB_TO_LINEAR[b0]!;
      const rl1 = SRGB_TO_LINEAR[r1]!;
      const gl1 = SRGB_TO_LINEAR[g1]!;
      const bl1 = SRGB_TO_LINEAR[b1]!;

      const lMin = Math.cbrt(0.4122214708 * rl0 + 0.5363325363 * gl0 + 0.0514459929 * bl0);
      const lMax = Math.cbrt(0.4122214708 * rl1 + 0.5363325363 * gl1 + 0.0514459929 * bl1);
      const mMin = Math.cbrt(0.2119034982 * rl0 + 0.6806995451 * gl0 + 0.1073969566 * bl0);
      const mMax = Math.cbrt(0.2119034982 * rl1 + 0.6806995451 * gl1 + 0.1073969566 * bl1);
      const sMin = Math.cbrt(0.0883024619 * rl0 + 0.2817188376 * gl0 + 0.6299787005 * bl0);
      const sMax = Math.cbrt(0.0883024619 * rl1 + 0.2817188376 * gl1 + 0.6299787005 * bl1);

      const Lmin = 0.2104542553 * lMin + 0.793617785 * mMin - 0.0040720468 * sMax;
      const Lmax = 0.2104542553 * lMax + 0.793617785 * mMax - 0.0040720468 * sMin;
      const amin = 1.9779984951 * lMin - 2.428592205 * mMax + 0.4505937099 * sMin;
      const amax = 1.9779984951 * lMax - 2.428592205 * mMin + 0.4505937099 * sMax;
      const bmin = 0.0259040371 * lMin + 0.7827717662 * mMin - 0.808675766 * sMax;
      const bmax = 0.0259040371 * lMax + 0.7827717662 * mMax - 0.808675766 * sMin;

      for (let i = 0; i < len3; i += 3) {
        const sL = swFlat[i]!;
        const sa = swFlat[i + 1]!;
        const sb = swFlat[i + 2]!;
        const dL = sL < Lmin ? Lmin - sL : sL > Lmax ? sL - Lmax : 0;
        const da = sa < amin ? amin - sa : sa > amax ? sa - amax : 0;
        const db = sb < bmin ? bmin - sb : sb > bmax ? sb - bmax : 0;
        const dMin = 100 * Math.sqrt(dL * dL + da * da + db * db);
        const dLMax = Math.max(Math.abs(Lmin - sL), Math.abs(Lmax - sL));
        const daMax = Math.max(Math.abs(amin - sa), Math.abs(amax - sa));
        const dbMax = Math.max(Math.abs(bmin - sb), Math.abs(bmax - sb));
        const dMax = 100 * Math.sqrt(dLMax * dLMax + daMax * daMax + dbMax * dbMax);
        if (dMin < bestMin) bestMin = dMin;
        if (dMax < bestMax) bestMax = dMax;
      }
      compiled._binMinDist[bin] = bestMin > 1e-3 ? bestMin - 1e-3 : 0;
      compiled._binMaxDist[bin] = bestMax + 1e-3;
      return;
    }

    case 'hsv': {
      // Exact triangle inequality with proven Lipschitz half-cube bound <= 5.04 (< 5.15)
      rgbFloatToHsvConeInto(r0 + 3.5, g0 + 3.5, b0 + 3.5, _hsvScratch);
      const x1 = _hsvScratch[0]!;
      const y1 = _hsvScratch[1]!;
      const v1 = _hsvScratch[2]!;
      let bestSq = Infinity;
      for (let i = 0; i < len3; i += 3) {
        const dx = x1 - swFlat[i]!;
        const dy = y1 - swFlat[i + 1]!;
        const dv = v1 - swFlat[i + 2]!;
        const d2 = dv * dv + 0.5 * (dx * dx + dy * dy);
        if (d2 < bestSq) bestSq = d2;
      }
      const centerDist = 100 * Math.sqrt(bestSq);
      compiled._binMinDist[bin] = centerDist > 5.15 ? centerDist - 5.15 : 0;
      compiled._binMaxDist[bin] = centerDist + 5.15;
      return;
    }

    case 'ciede2000': {
      const rl0 = SRGB_TO_LINEAR[r0]!;
      const gl0 = SRGB_TO_LINEAR[g0]!;
      const bl0 = SRGB_TO_LINEAR[b0]!;
      const rl1 = SRGB_TO_LINEAR[r1]!;
      const gl1 = SRGB_TO_LINEAR[g1]!;
      const bl1 = SRGB_TO_LINEAR[b1]!;

      const fxMin = labF((0.4124564 * rl0 + 0.3575761 * gl0 + 0.1804375 * bl0) / D65_XN);
      const fxMax = labF((0.4124564 * rl1 + 0.3575761 * gl1 + 0.1804375 * bl1) / D65_XN);
      const fyMin = labF((0.2126729 * rl0 + 0.7151522 * gl0 + 0.072175 * bl0) / D65_YN);
      const fyMax = labF((0.2126729 * rl1 + 0.7151522 * gl1 + 0.072175 * bl1) / D65_YN);
      const fzMin = labF((0.0193339 * rl0 + 0.119192 * gl0 + 0.9503041 * bl0) / D65_ZN);
      const fzMax = labF((0.0193339 * rl1 + 0.119192 * gl1 + 0.9503041 * bl1) / D65_ZN);

      const Lmin = 116 * fyMin - 16;
      const Lmax = 116 * fyMax - 16;
      const amin = 500 * (fxMin - fyMax);
      const amax = 500 * (fxMax - fyMin);
      const bmin = 200 * (fyMin - fzMax);
      const bmax = 200 * (fyMax - fzMin);

      const a0Near = amin <= 0 && amax >= 0 ? 0 : Math.min(Math.abs(amin), Math.abs(amax));
      const b0Near = bmin <= 0 && bmax >= 0 ? 0 : Math.min(Math.abs(bmin), Math.abs(bmax));
      const C1min = Math.sqrt(a0Near * a0Near + b0Near * b0Near);
      const aAbsMax = Math.max(Math.abs(amin), Math.abs(amax));
      const bAbsMax = Math.max(Math.abs(bmin), Math.abs(bmax));
      const C1max = Math.sqrt(aAbsMax * aAbsMax + bAbsMax * bAbsMax);

      for (let i = 0; i < len3; i += 3) {
        const L2 = swFlat[i]!;
        const a2 = swFlat[i + 1]!;
        const b2 = swFlat[i + 2]!;
        const C2 = Math.sqrt(a2 * a2 + b2 * b2);

        const CbarMin = 0.5 * (C1min + C2);
        const CbarMax = 0.5 * (C1max + C2);
        const CbarMin2 = CbarMin * CbarMin;
        const CbarMin7 = CbarMin2 * CbarMin2 * CbarMin2 * CbarMin;
        const CbarMax2 = CbarMax * CbarMax;
        const CbarMax7 = CbarMax2 * CbarMax2 * CbarMax2 * CbarMax;
        const Gmin = 0.5 * (1 - Math.sqrt(CbarMax7 / (CbarMax7 + POW25_7)));
        const Gmax = 0.5 * (1 - Math.sqrt(CbarMin7 / (CbarMin7 + POW25_7)));

        const a1pMin = amin < 0 ? (1 + Gmax) * amin : (1 + Gmin) * amin;
        const a1pMax = amax < 0 ? (1 + Gmin) * amax : (1 + Gmax) * amax;
        const a2pMin = a2 < 0 ? (1 + Gmax) * a2 : (1 + Gmin) * a2;
        const a2pMax = a2 < 0 ? (1 + Gmin) * a2 : (1 + Gmax) * a2;

        const a1pNear = a1pMin <= 0 && a1pMax >= 0 ? 0 : Math.min(Math.abs(a1pMin), Math.abs(a1pMax));
        const C1pMin = Math.sqrt(a1pNear * a1pNear + b0Near * b0Near);
        const a1pFar = Math.max(Math.abs(a1pMin), Math.abs(a1pMax));
        const C1pMax = Math.sqrt(a1pFar * a1pFar + bAbsMax * bAbsMax);

        const a2pNear = a2pMin <= 0 && a2pMax >= 0 ? 0 : Math.min(Math.abs(a2pMin), Math.abs(a2pMax));
        const a2pFar = Math.max(Math.abs(a2pMin), Math.abs(a2pMax));
        const C2pMin = Math.sqrt(a2pNear * a2pNear + b2 * b2);
        const C2pMax = Math.sqrt(a2pFar * a2pFar + b2 * b2);

        const CbarpMin = 0.5 * (C1pMin + C2pMin);
        const CbarpMax = 0.5 * (C1pMax + C2pMax);
        const LbarpMin = 0.5 * (Lmin + L2);
        const LbarpMax = 0.5 * (Lmax + L2);

        const dL50Min =
          LbarpMin <= 50 && LbarpMax >= 50
            ? 0
            : Math.min(Math.abs(LbarpMin - 50), Math.abs(LbarpMax - 50));
        const dL50Max = Math.max(Math.abs(LbarpMin - 50), Math.abs(LbarpMax - 50));
        const SLmin = 1 + (0.015 * dL50Min * dL50Min) / Math.sqrt(20 + dL50Min * dL50Min);
        const SLmax = 1 + (0.015 * dL50Max * dL50Max) / Math.sqrt(20 + dL50Max * dL50Max);

        const SCmin = 1 + 0.045 * CbarpMin;
        const SCmax = 1 + 0.045 * CbarpMax;
        const SHmin = 1 + 0.015 * CbarpMin * 0.07;
        const SHmax = 1 + 0.015 * CbarpMax * 1.93;

        const dLpMin = L2 < Lmin ? Lmin - L2 : L2 > Lmax ? L2 - Lmax : 0;
        const dLpMax = Math.max(Math.abs(Lmin - L2), Math.abs(Lmax - L2));
        const dCpMin = C1pMax < C2pMin ? C2pMin - C1pMax : C2pMax < C1pMin ? C1pMin - C2pMax : 0;
        const dCpMax = Math.max(Math.abs(C1pMax - C2pMin), Math.abs(C2pMax - C1pMin));

        const CbarpMax2 = CbarpMax * CbarpMax;
        const CbarpMax7 = CbarpMax2 * CbarpMax2 * CbarpMax2 * CbarpMax;
        const RCmax = 2 * Math.sqrt(CbarpMax7 / (CbarpMax7 + POW25_7));

        let dHpMin = 0;
        let dHpMax = 2 * Math.sqrt(C1pMax * C2pMax);
        let rtMaxAbs = RCmax * SIN_60_DEG;

        if (C1pMin > 1e-4 && C2pMin > 1e-4) {
          // Box [a1pMin..a1pMax] x [bmin..bmax] excludes origin: polar angles bounded by 4 corners
          const h0 = ((Math.atan2(bmin, a1pMin) * RAD_TO_DEG) + 360) % 360;
          const h1 = ((Math.atan2(bmin, a1pMax) * RAD_TO_DEG) + 360) % 360;
          const h2 = ((Math.atan2(bmax, a1pMin) * RAD_TO_DEG) + 360) % 360;
          const h3 = ((Math.atan2(bmax, a1pMax) * RAD_TO_DEG) + 360) % 360;

          // Unwrap corner angles around h0 (guaranteed within (-180, 180) since origin is outside box)
          const u1 = h0 + (((h1 - h0 + 540) % 360) - 180);
          const u2 = h0 + (((h2 - h0 + 540) % 360) - 180);
          const u3 = h0 + (((h3 - h0 + 540) % 360) - 180);
          const h1Lo = Math.min(h0, u1, u2, u3);
          const h1Hi = Math.max(h0, u1, u2, u3);
          const h1Span = h1Hi - h1Lo;

          if (h1Span < 175) {
            const h1Center = (((0.5 * (h1Lo + h1Hi)) % 360) + 360) % 360;
            const h1Half = 0.5 * h1Span;

            const k0 = ((Math.atan2(b2, a2pMin) * RAD_TO_DEG) + 360) % 360;
            const k1 = ((Math.atan2(b2, a2pMax) * RAD_TO_DEG) + 360) % 360;
            const uk1 = k0 + (((k1 - k0 + 540) % 360) - 180);
            const h2Center = (((0.5 * (k0 + uk1)) % 360) + 360) % 360;
            const h2Half = 0.5 * Math.abs(uk1 - k0);

            const centerDiff = absAngleDiffDeg(h1Center, h2Center);
            const dhpMin = Math.max(0, centerDiff - h1Half - h2Half);
            const dhpMax = Math.min(180, centerDiff + h1Half + h2Half);
            dHpMin = 2 * Math.sqrt(C1pMin * C2pMin) * Math.sin(0.5 * dhpMin * DEG_TO_RAD);
            dHpMax = 2 * Math.sqrt(C1pMax * C2pMax) * Math.sin(0.5 * dhpMax * DEG_TO_RAD);

            if (dhpMax < 179.5) {
              // Short-arc midpoint hbarp lies strictly within (h1Half + h2Half)/2 of short-arc midpoint
              const diffSigned = ((h2Center - h1Center + 540) % 360) - 180;
              const hbarCenter = (((h1Center + 0.5 * diffSigned) % 360) + 360) % 360;
              const hbarHalf = 0.5 * (h1Half + h2Half);
              const dist275 = Math.max(0, absAngleDiffDeg(hbarCenter, 275) - hbarHalf);
              const thetaArg = dist275 / 25;
              const dThetaMax = 30 * Math.exp(-(thetaArg * thetaArg));
              rtMaxAbs = RCmax * Math.sin(2 * dThetaMax * DEG_TO_RAD);
            }
          }
        }

        const tLmin = dLpMin / SLmax;
        const tCmin = dCpMin / SCmax;
        const tHmin = dHpMin / SHmax;
        const loSq =
          tLmin * tLmin + (1 - 0.5 * rtMaxAbs) * (tCmin * tCmin + tHmin * tHmin);
        const dMin = loSq > 0 ? Math.sqrt(loSq) : 0;

        const tLmax = dLpMax / SLmin;
        const tCmax = dCpMax / SCmin;
        const tHmax = dHpMax / SHmin;
        const hiSq =
          tLmax * tLmax + (1 + 0.5 * rtMaxAbs) * (tCmax * tCmax + tHmax * tHmax);
        const dMax = hiSq > 0 ? Math.sqrt(hiSq) : 0;

        if (dMin < bestMin) bestMin = dMin;
        if (dMax < bestMax) bestMax = dMax;
      }

      compiled._binMinDist[bin] = bestMin > 1e-3 ? bestMin - 1e-3 : 0;
      compiled._binMaxDist[bin] = bestMax + 1e-3;
      return;
    }
  }
}

/** Fast exact cached distance for opaque RGB byte triple using L1 direct-mapped 4096 cache */
function lookupExactOpaqueDist(
  pr: number,
  pg: number,
  pb: number,
  compiled: CompiledColorFilter,
): number {
  const key = (pr << 16) | (pg << 8) | pb;
  const slot = (Math.imul(key, 2654435761) >>> 20) & EXACT_CACHE_MASK;
  if (compiled._exactKey[slot] === key) {
    return compiled._exactDist[slot]!;
  }
  const d = minSwatchDistanceOpaque(pr, pg, pb, compiled);
  compiled._exactKey[slot] = key;
  compiled._exactDist[slot] = d;
  return d;
}

/**
 * Ultra-fast zero-allocation pixel classifier backed by exact-bound 15-bit RGB LUT + 4096-entry
 * exact 24-bit RGB cache.
 * Returns `-1` when pixel does NOT match, or exact non-negative `distance` when it DOES match.
 * Bit-for-bit identical to `matchesCompiledFilter` on every pixel across all 5 metrics and modes.
 */
export function classifyCompiledPixel(
  r: number,
  g: number,
  b: number,
  a: number,
  compiled: CompiledColorFilter,
): number {
  let pr = r;
  let pg = g;
  let pb = b;
  if (a < 255) {
    const alpha = a / 255;
    pr = Math.round(r * alpha + 255 * (1 - alpha));
    pg = Math.round(g * alpha + 255 * (1 - alpha));
    pb = Math.round(b * alpha + 255 * (1 - alpha));
  }

  const bin = ((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3);
  let dec = compiled._binDecision[bin]!;
  if (dec === 0) {
    ensureBinBounds(bin, compiled);
    const thresh = compiled.threshold;
    const isReject =
      compiled.mode === 'foreground'
        ? compiled._binMinDist[bin]! > thresh
        : compiled._binMaxDist[bin]! < thresh;
    dec = isReject ? 1 : 2;
    compiled._binDecision[bin] = dec;
  }
  if (dec === 1) return -1;

  const dist = lookupExactOpaqueDist(pr, pg, pb, compiled);
  if (compiled.mode === 'foreground') {
    return dist <= compiled.threshold ? dist : -1;
  }
  return dist >= compiled.threshold ? dist : -1;
}

/** Fast minimum distance from an RGBA pixel (transparent composited on white) to compiled swatches */
export function minSwatchDistance(
  r: number,
  g: number,
  b: number,
  a: number,
  compiled: CompiledColorFilter,
): number {
  if (compiled.swatchesRgb.length === 0) return Infinity;

  let pr = r;
  let pg = g;
  let pb = b;
  if (a < 255) {
    const alpha = a / 255;
    pr = Math.round(r * alpha + 255 * (1 - alpha));
    pg = Math.round(g * alpha + 255 * (1 - alpha));
    pb = Math.round(b * alpha + 255 * (1 - alpha));
  }
  return lookupExactOpaqueDist(pr, pg, pb, compiled);
}

export function matchesCompiledFilter(
  r: number,
  g: number,
  b: number,
  a: number,
  compiled: CompiledColorFilter,
): { match: boolean; distance: number } {
  const distance = minSwatchDistance(r, g, b, a, compiled);
  const match =
    compiled.mode === 'foreground'
      ? distance <= compiled.threshold
      : distance >= compiled.threshold;
  return { match, distance };
}

export function rgbToHex(rgb: RgbColor): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb.r)));
  const g = Math.max(0, Math.min(255, Math.round(rgb.g)));
  const b = Math.max(0, Math.min(255, Math.round(rgb.b)));
  return (
    '#' +
    r.toString(16).padStart(2, '0') +
    g.toString(16).padStart(2, '0') +
    b.toString(16).padStart(2, '0')
  ).toUpperCase();
}

const bgRgbCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; rgb: RgbColor }>
>();

/** Estimate paper/background RGB from perimeter + interior 5-bit histogram mode (WeakMap cached) */
export function estimateBackgroundRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): RgbColor {
  const total = width * height;
  if (total === 0) return { r: 255, g: 255, b: 255 };

  const fp = computeRgbaFingerprint(rgba, width, height);
  const cacheKey = `${width}x${height}@${rgba.byteOffset}`;
  let bufMap = bgRgbCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return { r: cached.rgb.r, g: cached.rgb.g, b: cached.rgb.b };
  }

  let touchedCount = 0;

  const addPixel = (idx: number): void => {
    const off = idx * 4;
    const alpha = rgba[off + 3] ?? 255;
    let r = rgba[off] ?? 255;
    let g = rgba[off + 1] ?? 255;
    let b = rgba[off + 2] ?? 255;
    if (alpha < 255) {
      const f = alpha / 255;
      r = Math.round(r * f + 255 * (1 - f));
      g = Math.round(g * f + 255 * (1 - f));
      b = Math.round(b * f + 255 * (1 - f));
    }
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const prev = _histCounts[bin]!;
    if (prev === 0) _histTouched[touchedCount++] = bin;
    _histCounts[bin] = prev + 1;
    _histSumR[bin] = _histSumR[bin]! + r;
    _histSumG[bin] = _histSumG[bin]! + g;
    _histSumB[bin] = _histSumB[bin]! + b;
  };

  // Sample outer 3-pixel border (heavily weighted toward paper background) + coarse interior grid
  const border = Math.min(3, Math.floor(Math.min(width, height) / 4));
  for (let y = 0; y < height; y++) {
    if (y < border || y >= height - border) {
      for (let x = 0; x < width; x += 2) addPixel(y * width + x);
    } else {
      for (let x = 0; x < border; x++) addPixel(y * width + x);
      for (let x = Math.max(border, width - border); x < width; x++) {
        addPixel(y * width + x);
      }
    }
  }

  const stride = Math.max(1, Math.floor(Math.sqrt(total / 12000)));
  for (let y = 0; y < height; y += stride) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += stride) {
      addPixel(rowOff + x);
    }
  }

  let bestBin = 32767;
  let bestCount = 0;
  let bestSumR = 0;
  let bestSumG = 0;
  let bestSumB = 0;
  for (let t = 0; t < touchedCount; t++) {
    const bin = _histTouched[t]!;
    const c = _histCounts[bin]!;
    if (c > bestCount || (c === bestCount && bin < bestBin)) {
      bestCount = c;
      bestBin = bin;
      bestSumR = _histSumR[bin]!;
      bestSumG = _histSumG[bin]!;
      bestSumB = _histSumB[bin]!;
    }
    _histCounts[bin] = 0;
    _histSumR[bin] = 0;
    _histSumG[bin] = 0;
    _histSumB[bin] = 0;
  }

  const result: RgbColor =
    bestCount === 0
      ? { r: 255, g: 255, b: 255 }
      : {
          r: Math.round(bestSumR / bestCount),
          g: Math.round(bestSumG / bestCount),
          b: Math.round(bestSumB / bestCount),
        };

  if (!bufMap) {
    bufMap = new Map();
    bgRgbCache.set(rgba.buffer, bufMap);
  }
  if (bufMap.size >= 8) {
    const first = bufMap.keys().next().value;
    if (first !== undefined) bufMap.delete(first);
  }
  bufMap.set(cacheKey, { fp, rgb: result });
  return { r: result.r, g: result.g, b: result.b };
}

interface WeightedColorBin {
  r: number;
  g: number;
  b: number;
  L: number;
  a: number;
  lb: number;
  count: number;
}

interface LabCluster {
  L: number;
  a: number;
  lb: number;
  r: number;
  g: number;
  b: number;
  count: number;
}

/**
 * Fast deterministic k-means++ palette extractor in CIELAB with anti-aliasing blend suppression.
 */
export function extractPaletteSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask?: Uint8Array | null,
  maxColors = 8,
): { swatches: PaletteSwatch[]; backgroundRgb: RgbColor } {
  const total = width * height;
  if (total === 0) {
    return { swatches: [], backgroundRgb: { r: 255, g: 255, b: 255 } };
  }

  let useMask = false;
  if (mask && mask.length === total) {
    for (let i = 0; i < total; i++) {
      if (mask[i]! !== 0) {
        useMask = true;
        break;
      }
    }
  }

  // Rust/WASM accelerated palette extractor (zero RGBA copy after initial image sync)
  const wasmEngine = getSyncedWasmEngine(rgba, width, height);
  if (wasmEngine) {
    if (useMask && mask) {
      wasmEngine.set_mask(mask);
    } else {
      wasmEngine.clear_mask();
    }
    const packed = wasmEngine.extract_palette(useMask, Math.max(1, maxColors));
    if (packed.length >= 4) {
      const backgroundRgb: RgbColor = {
        r: Math.round(packed[0]!),
        g: Math.round(packed[1]!),
        b: Math.round(packed[2]!),
      };
      const count = Math.round(packed[3]!);
      const swatches: PaletteSwatch[] = new Array(count);
      for (let i = 0; i < count; i++) {
        const base = 4 + i * 6;
        const rgb: RgbColor = {
          r: Math.round(packed[base]!),
          g: Math.round(packed[base + 1]!),
          b: Math.round(packed[base + 2]!),
        };
        const roleId = Math.round(packed[base + 4]!);
        const role: PaletteSwatch['role'] =
          roleId === 0 ? 'chromatic' : roleId === 1 ? 'neutral' : 'background';
        swatches[i] = {
          rgb,
          hex: rgbToHex(rgb),
          pixelCount: Math.round(packed[base + 3]!),
          role,
          suggestedDeltaE: Math.round(packed[base + 5]!),
        };
      }
      return { swatches, backgroundRgb };
    }
  }

  const backgroundRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(backgroundRgb);

  // Reuse 5-bit per channel RGB quantization histogram (zero 917KB allocs, clears only touched bins)
  let touchedCount = 0;

  const stride = Math.max(1, Math.floor(Math.sqrt(total / 40000)));
  let sampledPixels = 0;

  // Track interior dark-neutral data ink (L* < 42, chroma < 14) so black curves & dots
  // inside the plot area are surfaced as a selectable swatch without grabbing outer spines.
  const insetX0 = Math.floor(width * 0.1);
  const insetX1 = Math.ceil(width * 0.9);
  const insetY0 = Math.floor(height * 0.1);
  const insetY1 = Math.ceil(height * 0.9);
  let interiorTotal = 0;
  let darkInkCount = 0;
  let darkSumR = 0;
  let darkSumG = 0;
  let darkSumB = 0;
  let darkSumL = 0;
  let darkSumA = 0;
  let darkSumLabB = 0;
  const checkDarkInk = bgLab.L >= 55;
  const bgL = bgLab.L;
  const bgA = bgLab.a;
  const bgB = bgLab.b;

  for (let y = 0; y < height; y += stride) {
    const rowOff = y * width;
    const inInsetY = y >= insetY0 && y <= insetY1;
    for (let x = 0; x < width; x += stride) {
      const idx = rowOff + x;
      if (useMask && mask![idx]! === 0) continue;
      const off = idx * 4;
      const alpha = rgba[off + 3] ?? 255;
      let r = rgba[off] ?? 255;
      let g = rgba[off + 1] ?? 255;
      let b = rgba[off + 2] ?? 255;
      if (alpha < 255) {
        const f = alpha / 255;
        r = Math.round(r * f + 255 * (1 - f));
        g = Math.round(g * f + 255 * (1 - f));
        b = Math.round(b * f + 255 * (1 - f));
      }
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const prev = _histCounts[bin]!;
      if (prev === 0) _histTouched[touchedCount++] = bin;
      _histCounts[bin] = prev + 1;
      _histSumR[bin] = _histSumR[bin]! + r;
      _histSumG[bin] = _histSumG[bin]! + g;
      _histSumB[bin] = _histSumB[bin]! + b;
      sampledPixels++;

      if (useMask || (inInsetY && x >= insetX0 && x <= insetX1)) {
        interiorTotal++;
        if (checkDarkInk && r < 135 && g < 135 && b < 135) {
          rgbBytesToLabInto(r, g, b, _labScratch, 0);
          const pL = _labScratch[0]!;
          const pA = _labScratch[1]!;
          const pB = _labScratch[2]!;
          if (pL < 42 && pA * pA + pB * pB < 196) {
            const dL = pL - bgL;
            const dA = pA - bgA;
            const dB = pB - bgB;
            if (dL * dL + dA * dA + dB * dB >= 484) {
              darkInkCount++;
              darkSumR += r;
              darkSumG += g;
              darkSumB += b;
              darkSumL += pL;
              darkSumA += pA;
              darkSumLabB += pB;
            }
          }
        }
      }
    }
  }

  const bins: WeightedColorBin[] = [];
  for (let t = 0; t < touchedCount; t++) {
    const bin = _histTouched[t]!;
    const c = _histCounts[bin]!;
    const r = _histSumR[bin]! / c;
    const g = _histSumG[bin]! / c;
    const b = _histSumB[bin]! / c;
    _histCounts[bin] = 0;
    _histSumR[bin] = 0;
    _histSumG[bin] = 0;
    _histSumB[bin] = 0;
    const lab = rgbToLab({ r, g, b });
    bins.push({ r, g, b, L: lab.L, a: lab.a, lb: lab.b, count: c });
  }

  if (bins.length === 0) {
    return { swatches: [], backgroundRgb };
  }

  // Sort bins descending by count and keep up to 512 top bins for fast k-means++
  bins.sort((x, y) => y.count - x.count);
  const workBins = bins.length > 512 ? bins.slice(0, 512) : bins;

  const targetK = Math.max(2, Math.min(maxColors + 4, workBins.length));

  // Deterministic k-means++ seeding in CIELAB:
  // Seed 0 = bin closest to estimated background (or most frequent bin)
  const centers: Array<{ L: number; a: number; lb: number }> = [];
  let bgSeedIdx = 0;
  let bestBgDist = Infinity;
  for (let i = 0; i < Math.min(workBins.length, 24); i++) {
    const b = workBins[i]!;
    const d = Math.hypot(b.L - bgLab.L, b.a - bgLab.a, b.lb - bgLab.b);
    if (d < bestBgDist) {
      bestBgDist = d;
      bgSeedIdx = i;
    }
  }
  const seed0 = workBins[bgSeedIdx]!;
  centers.push({ L: seed0.L, a: seed0.a, lb: seed0.lb });

  const minDistSq = new Float64Array(workBins.length);
  minDistSq.fill(Infinity);

  for (let k = 1; k < targetK; k++) {
    const prev = centers[k - 1]!;
    let bestScore = -1;
    let bestIdx = 0;
    for (let i = 0; i < workBins.length; i++) {
      const bin = workBins[i]!;
      const dL = bin.L - prev.L;
      const da = bin.a - prev.a;
      const db = bin.lb - prev.lb;
      const d2 = dL * dL + da * da + db * db;
      if (d2 < minDistSq[i]!) minDistSq[i] = d2;

      // Weight by sqrt(count) so prominent distinct curve colors win over 1-px noise specks
      const score = minDistSq[i]! * Math.pow(bin.count, 0.35);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestScore <= 1) break;
    const chosen = workBins[bestIdx]!;
    centers.push({ L: chosen.L, a: chosen.a, lb: chosen.lb });
  }

  // Weighted Lloyd k-means iterations in CIELAB
  const K = centers.length;
  const assign = new Int32Array(workBins.length);
  const accL = new Float64Array(K);
  const accA = new Float64Array(K);
  const accB = new Float64Array(K);
  const accR = new Float64Array(K);
  const accG = new Float64Array(K);
  const accBl = new Float64Array(K);
  const accW = new Float64Array(K);

  for (let iter = 0; iter < 15; iter++) {
    let changed = false;
    accL.fill(0);
    accA.fill(0);
    accB.fill(0);
    accR.fill(0);
    accG.fill(0);
    accBl.fill(0);
    accW.fill(0);

    for (let i = 0; i < workBins.length; i++) {
      const bin = workBins[i]!;
      let bestC = 0;
      let bestD2 = Infinity;
      for (let c = 0; c < K; c++) {
        const ctr = centers[c]!;
        const dL = bin.L - ctr.L;
        const da = bin.a - ctr.a;
        const db = bin.lb - ctr.lb;
        const d2 = dL * dL + da * da + db * db;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestC = c;
        }
      }
      if (assign[i] !== bestC) {
        assign[i] = bestC;
        changed = true;
      }
      const w = bin.count;
      accL[bestC] = accL[bestC]! + bin.L * w;
      accA[bestC] = accA[bestC]! + bin.a * w;
      accB[bestC] = accB[bestC]! + bin.lb * w;
      accR[bestC] = accR[bestC]! + bin.r * w;
      accG[bestC] = accG[bestC]! + bin.g * w;
      accBl[bestC] = accBl[bestC]! + bin.b * w;
      accW[bestC] = accW[bestC]! + w;
    }

    for (let c = 0; c < K; c++) {
      const w = accW[c]!;
      if (w > 0) {
        centers[c] = {
          L: accL[c]! / w,
          a: accA[c]! / w,
          lb: accB[c]! / w,
        };
      }
    }
    if (!changed) break;
  }

  // Collect non-empty clusters
  let clusters: LabCluster[] = [];
  for (let c = 0; c < K; c++) {
    const w = accW[c]!;
    if (w <= 0) continue;
    clusters.push({
      L: accL[c]! / w,
      a: accA[c]! / w,
      lb: accB[c]! / w,
      r: accR[c]! / w,
      g: accG[c]! / w,
      b: accBl[c]! / w,
      count: w,
    });
  }

  // Greedy merge clusters within Delta-E76 < 10
  clusters.sort((x, y) => y.count - x.count);
  const merged: LabCluster[] = [];
  for (const cl of clusters) {
    let target: LabCluster | null = null;
    for (const m of merged) {
      const dE = Math.hypot(cl.L - m.L, cl.a - m.a, cl.lb - m.lb);
      if (dE < 10) {
        target = m;
        break;
      }
    }
    if (target) {
      const tot = target.count + cl.count;
      target.L = (target.L * target.count + cl.L * cl.count) / tot;
      target.a = (target.a * target.count + cl.a * cl.count) / tot;
      target.lb = (target.lb * target.count + cl.lb * cl.count) / tot;
      target.r = (target.r * target.count + cl.r * cl.count) / tot;
      target.g = (target.g * target.count + cl.g * cl.count) / tot;
      target.b = (target.b * target.count + cl.b * cl.count) / tot;
      target.count = tot;
    } else {
      merged.push({ ...cl });
    }
  }

  // Anti-aliasing blend suppression: remove minor clusters lying along bg -> major fg segment
  const filtered: LabCluster[] = [];
  for (let i = 0; i < merged.length; i++) {
    const cl = merged[i]!;
    const distBg = Math.hypot(cl.L - bgLab.L, cl.a - bgLab.a, cl.lb - bgLab.b);
    let isAaBlend = false;
    if (distBg >= 8) {
      for (let j = 0; j < merged.length; j++) {
        if (i === j) continue;
        const dom = merged[j]!;
        if (dom.count < cl.count * 1.8) continue;
        const domDistBg = Math.hypot(
          dom.L - bgLab.L,
          dom.a - bgLab.a,
          dom.lb - bgLab.b,
        );
        if (domDistBg < 15) continue;

        const vx = dom.r - backgroundRgb.r;
        const vy = dom.g - backgroundRgb.g;
        const vz = dom.b - backgroundRgb.b;
        const vLen2 = vx * vx + vy * vy + vz * vz;
        if (vLen2 < 100) continue;

        const wx = cl.r - backgroundRgb.r;
        const wy = cl.g - backgroundRgb.g;
        const wz = cl.b - backgroundRgb.b;
        const t = (wx * vx + wy * vy + wz * vz) / vLen2;
        if (t > 0.08 && t < 0.92) {
          const px = backgroundRgb.r + t * vx;
          const py = backgroundRgb.g + t * vy;
          const pz = backgroundRgb.b + t * vz;
          const perpDist = Math.hypot(cl.r - px, cl.g - py, cl.b - pz);
          if (perpDist < 14) {
            isAaBlend = true;
            break;
          }
        }
      }
    }
    if (!isAaBlend) {
      filtered.push(cl);
    }
  }

  const finalClusters = filtered.length > 0 ? filtered : merged;
  const scaleFactor = stride * stride;

  // Build PaletteSwatches with role & adaptive suggestedDeltaE
  const swatches: PaletteSwatch[] = finalClusters.map((cl, idx) => {
    const rgb: RgbColor = {
      r: Math.round(cl.r),
      g: Math.round(cl.g),
      b: Math.round(cl.b),
    };
    const dBg = Math.hypot(cl.L - bgLab.L, cl.a - bgLab.a, cl.lb - bgLab.b);
    const chroma = Math.hypot(cl.a, cl.lb);
    const role: PaletteSwatch['role'] =
      dBg < 12 ? 'background' : chroma >= 10 ? 'chromatic' : 'neutral';

    let nearestOther = 60;
    for (let j = 0; j < finalClusters.length; j++) {
      if (j === idx) continue;
      const other = finalClusters[j]!;
      const dE = Math.hypot(cl.L - other.L, cl.a - other.a, cl.lb - other.lb);
      if (dE < nearestOther) nearestOther = dE;
    }

    const suggestedDeltaE = Math.round(
      Math.max(10, Math.min(35, nearestOther * 0.45)),
    );

    return {
      rgb,
      hex: rgbToHex(rgb),
      pixelCount: Math.min(total, Math.round(cl.count * scaleFactor)),
      role,
      suggestedDeltaE,
    };
  });

  // Sort: chromatic first (by pixelCount), then neutral, then background last (or preserve prominent)
  const roleOrder: Record<PaletteSwatch['role'], number> = {
    chromatic: 0,
    neutral: 1,
    background: 2,
  };
  swatches.sort((a, b) => {
    const ro = roleOrder[a.role] - roleOrder[b.role];
    if (ro !== 0) return ro;
    return b.pixelCount - a.pixelCount;
  });

  // Filter ultra-tiny noise swatches (< 0.02% of sampled pixels) if we have plenty of colors
  const minCount = Math.max(1, Math.floor(sampledPixels * scaleFactor * 0.0002));
  const cleaned = swatches.filter(
    (s, i) => i < 2 || s.role === 'background' || s.pixelCount >= minCount,
  );

  // Surface ONE clean dark-ink interior swatch when meaningful black/charcoal data curves
  // or scatter dots exist inside the masked/inset plot interior (0.08% <= frac < 35%).
  const darkFrac = interiorTotal > 0 ? darkInkCount / interiorTotal : 0;
  const maxOut = Math.max(1, maxColors);
  if (bgLab.L >= 55 && darkInkCount >= 4 && darkFrac >= 0.0008 && darkFrac < 0.35) {
    const darkRgb: RgbColor = {
      r: Math.round(darkSumR / darkInkCount),
      g: Math.round(darkSumG / darkInkCount),
      b: Math.round(darkSumB / darkInkCount),
    };
    const darkLab: LabColor = {
      L: darkSumL / darkInkCount,
      a: darkSumA / darkInkCount,
      b: darkSumLabB / darkInkCount,
    };

    let nearestOther = 52;
    for (const s of cleaned) {
      if (s.role === 'background') continue;
      const sLab = rgbToLab(s.rgb);
      const dE = Math.hypot(darkLab.L - sLab.L, darkLab.a - sLab.a, darkLab.b - sLab.b);
      if (dE >= 12 && dE < nearestOther) nearestOther = dE;
    }

    const darkSwatch: PaletteSwatch = {
      rgb: darkRgb,
      hex: rgbToHex(darkRgb),
      pixelCount: Math.min(total, Math.round(darkInkCount * scaleFactor)),
      role: 'neutral',
      suggestedDeltaE: Math.round(Math.max(16, Math.min(28, nearestOther * 0.45))),
    };

    // Deduplicate any existing near-identical dark neutral swatch
    const deduped = cleaned.filter((s) => {
      if (s.role !== 'neutral') return true;
      const sLab = rgbToLab(s.rgb);
      const dE = Math.hypot(darkLab.L - sLab.L, darkLab.a - sLab.a, darkLab.b - sLab.b);
      return dE >= 18;
    });

    // Place right after vivid chromatic swatches (so vivid curves stay first),
    // ensuring the dark-ink swatch fits within `maxOut` even when many chromatic clusters exist.
    const chromaticList = deduped.filter((s) => s.role === 'chromatic');
    const restList = deduped.filter((s) => s.role !== 'chromatic');
    const maxChromatic = Math.max(0, maxOut - 1);
    const ordered = [
      ...chromaticList.slice(0, maxChromatic),
      darkSwatch,
      ...restList,
    ];
    return {
      swatches: ordered.slice(0, maxOut),
      backgroundRgb,
    };
  }

  return {
    swatches: cleaned.slice(0, maxOut),
    backgroundRgb,
  };
}
