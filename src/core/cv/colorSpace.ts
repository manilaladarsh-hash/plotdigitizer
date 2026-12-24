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

/** Exact Sharma, Wu & Dalal (2005) CIEDE2000 color difference (kL = kC = kH = 1) */
export function deltaE2000(lab1: LabColor, lab2: LabColor): number {
  const L1 = lab1.L;
  const a1 = lab1.a;
  const b1 = lab1.b;
  const L2 = lab2.L;
  const a2 = lab2.a;
  const b2 = lab2.b;

  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar7 = Math.pow(Cbar, 7);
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

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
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

export interface CompiledColorFilter {
  mode: 'foreground' | 'background';
  metric: ColorSpaceMetric;
  threshold: number;
  swatchesRgb: RgbColor[];
  swatchesLab: LabColor[];
  swatchesOklab: OklabColor[];
  swatchesHsv: Array<[number, number, number]>;
}

/** Precomputes swatch representations once before scanning millions of pixels */
export function compileColorFilter(config: ColorFilterConfig): CompiledColorFilter {
  return {
    mode: config.mode,
    metric: config.metric,
    threshold: config.threshold,
    swatchesRgb: config.swatches,
    swatchesLab: config.swatches.map((s) => rgbToLab(s)),
    swatchesOklab: config.swatches.map((s) => rgbToOklab(s)),
    swatchesHsv: config.swatches.map((s) => rgbToHsvCone(s)),
  };
}

/** Fast minimum distance from an RGBA pixel (transparent composited on white) to compiled swatches */
export function minSwatchDistance(
  r: number,
  g: number,
  b: number,
  a: number,
  compiled: CompiledColorFilter,
): number {
  const n = compiled.swatchesRgb.length;
  if (n === 0) return Infinity;

  // Transparent pixels treated as white paper (WPD "clear-white" parity)
  let pr = r;
  let pg = g;
  let pb = b;
  if (a < 255) {
    const alpha = a / 255;
    pr = Math.round(r * alpha + 255 * (1 - alpha));
    pg = Math.round(g * alpha + 255 * (1 - alpha));
    pb = Math.round(b * alpha + 255 * (1 - alpha));
  }

  let best = Infinity;
  switch (compiled.metric) {
    case 'rgb': {
      for (let i = 0; i < n; i++) {
        const s = compiled.swatchesRgb[i]!;
        const dr = pr - s.r;
        const dg = pg - s.g;
        const db = pb - s.b;
        const d = Math.sqrt(dr * dr + dg * dg + db * db);
        if (d < best) best = d;
      }
      return best;
    }
    case 'lab76': {
      const [L, la, lb] = rgbBytesToLabTuple(pr, pg, pb);
      for (let i = 0; i < n; i++) {
        const s = compiled.swatchesLab[i]!;
        const dL = L - s.L;
        const da = la - s.a;
        const db = lb - s.b;
        const d = Math.sqrt(dL * dL + da * da + db * db);
        if (d < best) best = d;
      }
      return best;
    }
    case 'ciede2000': {
      const [L, la, lb] = rgbBytesToLabTuple(pr, pg, pb);
      const pxLab: LabColor = { L, a: la, b: lb };
      for (let i = 0; i < n; i++) {
        const d = deltaE2000(pxLab, compiled.swatchesLab[i]!);
        if (d < best) best = d;
      }
      return best;
    }
    case 'oklab': {
      const pxOk = rgbToOklab({ r: pr, g: pg, b: pb });
      for (let i = 0; i < n; i++) {
        const d = deltaOklab(pxOk, compiled.swatchesOklab[i]!);
        if (d < best) best = d;
      }
      return best;
    }
    case 'hsv': {
      const [x1, y1, v1] = rgbToHsvCone({ r: pr, g: pg, b: pb });
      for (let i = 0; i < n; i++) {
        const [x2, y2, v2] = compiled.swatchesHsv[i]!;
        const dx = x1 - x2;
        const dy = y1 - y2;
        const dv = v1 - v2;
        const d = 100 * Math.sqrt(dv * dv + 0.5 * (dx * dx + dy * dy));
        if (d < best) best = d;
      }
      return best;
    }
  }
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

/** Estimate paper/background RGB from perimeter + interior 5-bit histogram mode */
export function estimateBackgroundRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): RgbColor {
  const total = width * height;
  if (total === 0) return { r: 255, g: 255, b: 255 };

  const counts = new Uint32Array(32768);
  const sumR = new Float64Array(32768);
  const sumG = new Float64Array(32768);
  const sumB = new Float64Array(32768);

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
    counts[bin] = (counts[bin] ?? 0) + 1;
    sumR[bin] = (sumR[bin] ?? 0) + r;
    sumG[bin] = (sumG[bin] ?? 0) + g;
    sumB[bin] = (sumB[bin] ?? 0) + b;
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
  for (let bin = 0; bin < 32768; bin++) {
    const c = counts[bin]!;
    if (c > bestCount) {
      bestCount = c;
      bestBin = bin;
    }
  }

  if (bestCount === 0) return { r: 255, g: 255, b: 255 };
  return {
    r: Math.round(sumR[bestBin]! / bestCount),
    g: Math.round(sumG[bestBin]! / bestCount),
    b: Math.round(sumB[bestBin]! / bestCount),
  };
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

  const backgroundRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(backgroundRgb);

  let useMask = false;
  if (mask && mask.length === total) {
    for (let i = 0; i < total; i++) {
      if (mask[i]! !== 0) {
        useMask = true;
        break;
      }
    }
  }

  // 5-bit per channel RGB quantization histogram (32,768 bins)
  const counts = new Uint32Array(32768);
  const sumR = new Float64Array(32768);
  const sumG = new Float64Array(32768);
  const sumB = new Float64Array(32768);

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
      counts[bin] = counts[bin]! + 1;
      sumR[bin] = sumR[bin]! + r;
      sumG[bin] = sumG[bin]! + g;
      sumB[bin] = sumB[bin]! + b;
      sampledPixels++;

      if (useMask || (inInsetY && x >= insetX0 && x <= insetX1)) {
        interiorTotal++;
        if (bgLab.L >= 55 && r < 135 && g < 135 && b < 135) {
          const [pL, pA, pB] = rgbBytesToLabTuple(r, g, b);
          const pChroma = Math.hypot(pA, pB);
          const pDistBg = Math.hypot(pL - bgLab.L, pA - bgLab.a, pB - bgLab.b);
          if (pL < 42 && pChroma < 14 && pDistBg >= 22) {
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

  const bins: WeightedColorBin[] = [];
  for (let bin = 0; bin < 32768; bin++) {
    const c = counts[bin]!;
    if (c === 0) continue;
    const r = sumR[bin]! / c;
    const g = sumG[bin]! / c;
    const b = sumB[bin]! / c;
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
