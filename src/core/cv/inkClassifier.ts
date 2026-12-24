/**
 * Smart 1-Click Ink Feature Classifier (`classifyInkAtPointSync`)
 * Inspects a single user click on a scientific plot and automatically classifies
 * the clicked ink component as a scatter marker, continuous curve, solid bar,
 * or canvas background in < 15 ms on 1 MP figures.
 *
 * Key capabilities:
 * - 5x5 peak chromatic/ink pixel sampling so 1-2 px off-center clicks still hit
 *   the true ink core rather than antialiased edge gray (without jumping across
 *   hue boundaries at multi-curve crossings).
 * - Bounded 8-connected BFS flood fill (capped at 25,000 pixels) with exact RGB
 *   fast-path and precompiled perceptual color distance.
 * - Morphological local-density core analysis so scatter dots with attached
 *   same-color error-bar whiskers (vertical, horizontal, or cross + T-caps)
 *   still classify cleanly as `scatter-marker` with accurate core area bounds.
 */

import type { ColorFilterConfig, PixelPoint, RgbColor } from '../../types/domain.ts';
import type { InkClassificationResult } from '../../types/worker.ts';
import {
  compileColorFilter,
  minSwatchDistance,
  rgbBytesToLabTuple,
} from './colorSpace.ts';

const MAX_BFS_PIXELS = 25000;
const NEAR_WHITE_L = 92;
const NEAR_WHITE_CHROMA = 8;
const MAX_BACKGROUND_AREA_RATIO = 0.35;
const DEFAULT_THRESHOLD = 22;
const MIN_THRESHOLD = 18;

/** Read pixel RGB with transparent pixels composited over white paper */
function readCompositedRgb(
  rgba: Uint8ClampedArray,
  pixelIndex: number,
): [number, number, number] {
  const off = pixelIndex * 4;
  const r = rgba[off] ?? 255;
  const g = rgba[off + 1] ?? 255;
  const b = rgba[off + 2] ?? 255;
  const a = rgba[off + 3] ?? 255;
  if (a >= 255) return [r, g, b];
  const f = a / 255;
  return [
    Math.round(r * f + 255 * (1 - f)),
    Math.round(g * f + 255 * (1 - f)),
    Math.round(b * f + 255 * (1 - f)),
  ];
}

function isNearWhite(L: number, chroma: number): boolean {
  return L > NEAR_WHITE_L && chroma < NEAR_WHITE_CHROMA;
}

interface SampledSeed {
  x: number;
  y: number;
  rgb: RgbColor;
  L: number;
  a: number;
  b: number;
  chroma: number;
}

/**
 * Check whether pixel `(x, y)` is dark/neutral ink (e.g., black/charcoal error bar,
 * axis line, grid line, or dark feature).
 */
function isDarkNeutralAt(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): boolean {
  const [r, g, b] = readCompositedRgb(rgba, y * width + x);
  const [L, la, lb] = rgbBytesToLabTuple(r, g, b);
  return L <= 58 && Math.hypot(la, lb) < 18;
}

/**
 * Determine whether the dark-neutral pixel at `(x, y)` belongs to a thin stem
 * (1-3 px error bar, axis, or grid stroke) rather than a large filled dark bar
 * or solid dark marker interior.
 */
function isThinDarkStem(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  let dark3 = 0;
  let dark5 = 0;
  const y0 = Math.max(0, y - 2);
  const y1 = Math.min(height - 1, y + 2);
  const x0 = Math.max(0, x - 2);
  const x1 = Math.min(width - 1, x + 2);

  for (let ny = y0; ny <= y1; ny++) {
    const dyAbs = Math.abs(ny - y);
    for (let nx = x0; nx <= x1; nx++) {
      if (isDarkNeutralAt(rgba, width, nx, ny)) {
        dark5++;
        if (dyAbs <= 1 && Math.abs(nx - x) <= 1) {
          dark3++;
        }
      }
    }
  }

  if (dark5 > 16) return false;
  if (dark3 <= 7) return true;

  // Allow centerline of a 3 px vertical or horizontal stem (clear on opposite sides 2 px out)
  const clearHoriz =
    (x < 2 || !isDarkNeutralAt(rgba, width, x - 2, y)) &&
    (x + 2 >= width || !isDarkNeutralAt(rgba, width, x + 2, y));
  const clearVert =
    (y < 2 || !isDarkNeutralAt(rgba, width, x, y - 2)) &&
    (y + 2 >= height || !isDarkNeutralAt(rgba, width, x, y + 2));
  return clearHoriz || clearVert;
}

/**
 * Scan a 7x7 window around `(cx, cy)` for an adjacent vivid chromatic feature
 * (within `<= 3.5 px` of the click), used when a user grazes a thin dark-neutral
 * error-bar stem attached to a colored scatter marker or curve.
 */
function findAdjacentVividChromaticSeed7x7(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
): SampledSeed | null {
  const x0 = Math.max(0, cx - 3);
  const x1 = Math.min(width - 1, cx + 3);
  const y0 = Math.max(0, cy - 3);
  const y1 = Math.min(height - 1, cy + 3);

  let vividCount = 0;
  let bestScore = -1;
  let best: SampledSeed | null = null;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const [r, g, b] = readCompositedRgb(rgba, rowOff + x);
      const [L, la, lb] = rgbBytesToLabTuple(r, g, b);
      const chroma = Math.hypot(la, lb);
      if (chroma < 18 || L > 88) continue;

      vividCount++;
      const dist = Math.hypot(x - cx, dy);
      if (dist > 3.5) continue;

      const darkness = Math.max(0, 100 - L);
      const rawScore = chroma * 2.2 + darkness * 0.65;
      const weightedScore = rawScore / (1 + 0.12 * dist);
      if (weightedScore > bestScore) {
        bestScore = weightedScore;
        best = {
          x,
          y,
          rgb: { r, g, b },
          L,
          a: la,
          b: lb,
          chroma,
        };
      }
    }
  }

  // Require at least 2 vivid chromatic pixels in the 7x7 neighborhood to avoid single-pixel noise
  return vividCount >= 2 ? best : null;
}

/**
 * Sample the most chromatic/saturated (or darkest neutral) ink pixel inside a
 * 5x5 window around `clickPx`, upgrading antialiased edges to the pure ink core
 * while refusing to jump across distinct hue boundaries at curve crossings.
 * When clicking directly on a thin dark-neutral error-bar stem adjacent to a
 * vivid chromatic marker/curve (<= 3.5 px away), upgrades to the chromatic ink.
 */
function sampleBestInkPixel5x5(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
): SampledSeed | null {
  const [cr, cg, cb] = readCompositedRgb(rgba, cy * width + cx);
  const [cL, cA, cB] = rgbBytesToLabTuple(cr, cg, cb);
  const cChroma = Math.hypot(cA, cB);

  // Determine whether center pixel already belongs to a solid chromatic or dark-neutral stroke
  const centerIsChromatic = cChroma >= 14 && cL <= NEAR_WHITE_L;
  const centerIsDarkNeutral = !centerIsChromatic && cL <= 45;

  // If the click landed on a thin dark-neutral stem (e.g., error bar / axis tick) right
  // next to a vivid chromatic scatter dot or curve, upgrade to the adjacent chromatic ink.
  if (centerIsDarkNeutral && isThinDarkStem(rgba, width, height, cx, cy)) {
    const vividAdjacent = findAdjacentVividChromaticSeed7x7(rgba, width, height, cx, cy);
    if (vividAdjacent) return vividAdjacent;
  }

  const x0 = Math.max(0, cx - 2);
  const x1 = Math.min(width - 1, cx + 2);
  const y0 = Math.max(0, cy - 2);
  const y1 = Math.min(height - 1, cy + 2);

  let bestScore = -1;
  let best: SampledSeed | null = null;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const [r, g, b] = readCompositedRgb(rgba, rowOff + x);
      const [L, la, lb] = rgbBytesToLabTuple(r, g, b);
      const chroma = Math.hypot(la, lb);

      if (isNearWhite(L, chroma)) continue;

      if (centerIsChromatic) {
        // Stay within ~60 degrees of the clicked hue so we never jump onto a crossing curve
        if (chroma < 8) continue;
        const cosHue = (la * cA + lb * cB) / (chroma * cChroma);
        if (cosHue < 0.5) continue;
      } else if (centerIsDarkNeutral) {
        // Stay on dark/neutral ink rather than jumping to a nearby colored feature
        if (chroma >= 20) continue;
      }

      const darkness = Math.max(0, 100 - L);
      const dist = Math.hypot(x - cx, dy);
      const rawScore = chroma * 2.2 + darkness * 0.65;
      const weightedScore = rawScore / (1 + 0.08 * dist);

      if (weightedScore > bestScore) {
        bestScore = weightedScore;
        best = {
          x,
          y,
          rgb: { r, g, b },
          L,
          a: la,
          b: lb,
          chroma,
        };
      }
    }
  }

  // Also upgrade if a near-miss click (on white paper / AA fringe) locked onto a thin
  // dark error-bar stem while a vivid chromatic dot sits within 3.5 px of the click.
  if (
    !centerIsChromatic &&
    best &&
    best.chroma < 18 &&
    best.L <= 60 &&
    isThinDarkStem(rgba, width, height, best.x, best.y)
  ) {
    const vividAdjacent = findAdjacentVividChromaticSeed7x7(rgba, width, height, cx, cy);
    if (vividAdjacent) return vividAdjacent;
  }

  return best;
}

/**
 * Count 3x3 and 5x5 component neighbors (visited[idx] === 2) for a pixel `(x, y)`.
 */
function countLocalNeighborhood(
  visited: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): [number, number] {
  let c3 = 0;
  let c5 = 0;
  const y0 = Math.max(0, y - 2);
  const y1 = Math.min(height - 1, y + 2);
  const x0 = Math.max(0, x - 2);
  const x1 = Math.min(width - 1, x + 2);

  for (let ny = y0; ny <= y1; ny++) {
    const dyAbs = Math.abs(ny - y);
    const rowOff = ny * width;
    for (let nx = x0; nx <= x1; nx++) {
      if (visited[rowOff + nx]! === 2) {
        c5++;
        if (dyAbs <= 1 && Math.abs(nx - x) <= 1) {
          c3++;
        }
      }
    }
  }
  return [c3, c5];
}

/**
 * Detect whether a connected component consists of a single compact, denser
 * scatter-marker core with attached thin vertical/horizontal error-bar whiskers
 * of the same color. Returns the estimated marker `coreArea` if matched, else null.
 */
function detectWhiskeredMarkerCore(
  visited: Uint8Array,
  width: number,
  height: number,
  compQueue: Int32Array,
  compCount: number,
): number | null {
  if (compCount < 16 || compCount > 2500) return null;

  const c3Arr = new Uint8Array(compCount);
  const c5Arr = new Uint8Array(compCount);

  let veryStrictCoreCount = 0;
  let strictCoreCount = 0;
  let relaxedCoreCount = 0;

  for (let i = 0; i < compCount; i++) {
    const idx = compQueue[i]!;
    const x = idx % width;
    const y = (idx - x) / width;
    const [c3, c5] = countLocalNeighborhood(visited, width, height, x, y);
    c3Arr[i] = c3;
    c5Arr[i] = c5;
    if (c3 === 9 && c5 >= 23) veryStrictCoreCount++;
    if (c3 === 9 && c5 >= 19) strictCoreCount++;
    if (c3 === 9 && c5 >= 15) relaxedCoreCount++;
  }

  // Prefer very-strict core threshold (rejects even 3 px stems & 3 px T-cap junctions),
  // falling back to strict (2 px stems) and relaxed (tiny r~2.5 dots).
  const minC5 =
    veryStrictCoreCount > 0 ? 23 : strictCoreCount > 0 ? 19 : relaxedCoreCount > 0 ? 15 : 0;
  if (minC5 === 0) return null;

  let csMinX = width;
  let csMaxX = -1;
  let csMinY = height;
  let csMaxY = -1;
  let sumX = 0;
  let sumY = 0;
  let seedCount = 0;

  for (let i = 0; i < compCount; i++) {
    if (c3Arr[i]! === 9 && c5Arr[i]! >= minC5) {
      const idx = compQueue[i]!;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < csMinX) csMinX = x;
      if (x > csMaxX) csMaxX = x;
      if (y < csMinY) csMinY = y;
      if (y > csMaxY) csMaxY = y;
      sumX += x;
      sumY += y;
      seedCount++;
    }
  }

  if (seedCount === 0) return null;

  const csW = csMaxX - csMinX + 1;
  const csH = csMaxY - csMinY + 1;

  // Dense core must be a single compact localized marker (not a thick curve or multi-dot chain)
  if (csW > 38 || csH > 38) return null;
  const csAspect = Math.max(csW, csH) / Math.max(1, Math.min(csW, csH));
  if (Math.max(csW, csH) > 4 && csAspect > 2.5) return null;

  const coreCx = sumX / seedCount;
  const coreCy = sumY / seedCount;
  // Core erosion shrinks a disk by ~2.5 px (minC5=23) or ~2.0 px (minC5<=19); dilate back
  const coreRadius = Math.max(csW, csH) * 0.5 + (minC5 >= 23 ? 2.5 : 2.0);
  const coreRadiusIncl = coreRadius + 1.0;
  const coreRadiusInclSq = coreRadiusIncl * coreRadiusIncl;
  const bandHalf = Math.max(12, coreRadius * 2.4);

  let coreArea = 0;
  let maxCoreC5 = 0;
  let whiskerCount = 0;
  let whiskerC5Sum = 0;
  let whiskerDenseCount = 0;
  let whiskerInCrossBand = 0;
  const whiskerDenseThresh = minC5 >= 23 ? 23 : 19;

  for (let i = 0; i < compCount; i++) {
    const idx = compQueue[i]!;
    const x = idx % width;
    const y = (idx - x) / width;
    const dx = x - coreCx;
    const dy = y - coreCy;

    if (dx * dx + dy * dy <= coreRadiusInclSq) {
      coreArea++;
      if (c5Arr[i]! > maxCoreC5) maxCoreC5 = c5Arr[i]!;
    } else {
      whiskerCount++;
      whiskerC5Sum += c5Arr[i]!;
      if (c5Arr[i]! >= whiskerDenseThresh) whiskerDenseCount++;
      if (Math.abs(dx) <= bandHalf || Math.abs(dy) <= bandHalf) {
        whiskerInCrossBand++;
      }
    }
  }

  if (coreArea < 12 || coreArea > 1600) return null;
  if (coreArea / compCount < 0.08) return null;

  if (whiskerCount > 0) {
    const meanWhiskerC5 = whiskerC5Sum / whiskerCount;
    const maxAllowedWhiskerC5 = minC5 >= 19 ? 15.5 : 11.5;
    if (meanWhiskerC5 > maxAllowedWhiskerC5) return null;
    if (maxCoreC5 < meanWhiskerC5 + 4) return null;
    if (whiskerDenseCount / whiskerCount > 0.05) return null;
    if (whiskerInCrossBand / whiskerCount < 0.85) return null;
  }

  return coreArea;
}

function buildBlobAreaBounds(coreArea: number): {
  suggestedMinBlobAreaPx: number;
  suggestedMaxBlobAreaPx: number;
} {
  return {
    suggestedMinBlobAreaPx: Math.max(4, Math.round(coreArea * 0.35)),
    suggestedMaxBlobAreaPx: Math.max(400, Math.round(coreArea * 3.2)),
  };
}

/**
 * Classify the clicked ink feature at `clickPx` into `scatter-marker`, `curve`,
 * `bar`, or `background`, returning the recommended extraction algorithm,
 * sampled ink color, component geometry, and smart marker-area bounds.
 */
export function classifyInkAtPointSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  clickPx: PixelPoint,
  colorFilter?: ColorFilterConfig,
): InkClassificationResult {
  const totalPixels = width * height;
  const fallbackWhite: RgbColor = { r: 255, g: 255, b: 255 };

  if (
    width <= 0 ||
    height <= 0 ||
    rgba.length < totalPixels * 4 ||
    !Number.isFinite(clickPx.px) ||
    !Number.isFinite(clickPx.py) ||
    clickPx.px < 0 ||
    clickPx.py < 0 ||
    clickPx.px >= width ||
    clickPx.py >= height
  ) {
    return {
      kind: 'background',
      suggestedAlgorithm: 'skeleton-ridge',
      componentPixelCount: 0,
      bboxWidth: 0,
      bboxHeight: 0,
      suggestedColor: fallbackWhite,
    };
  }

  const cx = Math.max(0, Math.min(width - 1, Math.floor(clickPx.px)));
  const cy = Math.max(0, Math.min(height - 1, Math.floor(clickPx.py)));

  // 1. Sample the best chromatic/saturated ink pixel inside a 5x5 window
  const seed = sampleBestInkPixel5x5(rgba, width, height, cx, cy);
  if (!seed || isNearWhite(seed.L, seed.chroma)) {
    const [r, g, b] = readCompositedRgb(rgba, cy * width + cx);
    return {
      kind: 'background',
      suggestedAlgorithm: 'skeleton-ridge',
      componentPixelCount: 0,
      bboxWidth: 0,
      bboxHeight: 0,
      suggestedColor: { r, g, b },
    };
  }

  const suggestedColor = seed.rgb;
  const metric = colorFilter?.metric ?? 'lab76';
  const threshold = Math.max(MIN_THRESHOLD, colorFilter?.threshold ?? DEFAULT_THRESHOLD);
  const thresholdSq = threshold * threshold;
  const compiled =
    metric === 'lab76'
      ? null
      : compileColorFilter({
          mode: 'foreground',
          metric,
          swatches: [suggestedColor],
          threshold,
        });

  const seedR = suggestedColor.r;
  const seedG = suggestedColor.g;
  const seedB = suggestedColor.b;
  const seedL = seed.L;
  const seedA = seed.a;
  const seedLabB = seed.b;

  const matchesSeedColor = (pixelIndex: number): boolean => {
    const off = pixelIndex * 4;
    const rawR = rgba[off]!;
    const rawG = rgba[off + 1]!;
    const rawB = rgba[off + 2]!;
    const rawA = rgba[off + 3]!;

    // Fast exact-RGB pass for uniform bars, curves, and solid markers
    if (rawA === 255 && rawR === seedR && rawG === seedG && rawB === seedB) {
      return true;
    }

    if (metric === 'lab76') {
      let pr = rawR;
      let pg = rawG;
      let pb = rawB;
      if (rawA < 255) {
        const f = rawA / 255;
        pr = Math.round(rawR * f + 255 * (1 - f));
        pg = Math.round(rawG * f + 255 * (1 - f));
        pb = Math.round(rawB * f + 255 * (1 - f));
      }
      const [L, la, lb] = rgbBytesToLabTuple(pr, pg, pb);
      const dL = L - seedL;
      const da = la - seedA;
      const db = lb - seedLabB;
      return dL * dL + da * da + db * db <= thresholdSq;
    }

    return minSwatchDistance(rawR, rawG, rawB, rawA, compiled!) <= threshold;
  };

  // 2. Bounded 8-connected BFS flood fill (capped at MAX_BFS_PIXELS = 25,000)
  // visited states: 0 = unvisited, 1 = visited & rejected, 2 = accepted component pixel
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(MAX_BFS_PIXELS);
  let head = 0;
  let tail = 0;

  const seedIdx = seed.y * width + seed.x;
  visited[seedIdx] = 2;
  queue[tail++] = seedIdx;

  let minX = seed.x;
  let maxX = seed.x;
  let minY = seed.y;
  let maxY = seed.y;
  let hitCap = false;

  bfsLoop: while (head < tail) {
    const cur = queue[head++]!;
    const x = cur % width;
    const y = (cur - x) / width;

    const ny0 = y > 0 ? y - 1 : 0;
    const ny1 = y + 1 < height ? y + 1 : height - 1;
    const nx0 = x > 0 ? x - 1 : 0;
    const nx1 = x + 1 < width ? x + 1 : width - 1;

    for (let ny = ny0; ny <= ny1; ny++) {
      const rowOff = ny * width;
      for (let nx = nx0; nx <= nx1; nx++) {
        const nIdx = rowOff + nx;
        if (visited[nIdx]! !== 0) continue;

        if (matchesSeedColor(nIdx)) {
          if (tail >= MAX_BFS_PIXELS) {
            hitCap = true;
            break bfsLoop;
          }
          visited[nIdx] = 2;
          queue[tail++] = nIdx;
          if (nx < minX) minX = nx;
          if (nx > maxX) maxX = nx;
          if (ny < minY) minY = ny;
          if (ny > maxY) maxY = ny;
        } else {
          visited[nIdx] = 1;
        }
      }
    }
  }

  const componentPixelCount = tail;
  const bboxWidth = maxX - minX + 1;
  const bboxHeight = maxY - minY + 1;

  // 3. Background area check (> 35% of image area, including stride check when BFS hits cap)
  if (componentPixelCount / totalPixels > MAX_BACKGROUND_AREA_RATIO) {
    return {
      kind: 'background',
      suggestedAlgorithm: 'skeleton-ridge',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedColor,
    };
  }

  if (hitCap) {
    const stride = Math.max(4, Math.floor(Math.sqrt(totalPixels / 16000)));
    let sampled = 0;
    let matched = 0;
    for (let y = 0; y < height; y += stride) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += stride) {
        sampled++;
        if (matchesSeedColor(rowOff + x)) matched++;
      }
    }
    if (sampled > 0 && matched / sampled > MAX_BACKGROUND_AREA_RATIO) {
      return {
        kind: 'background',
        suggestedAlgorithm: 'skeleton-ridge',
        componentPixelCount,
        bboxWidth,
        bboxHeight,
        suggestedColor,
      };
    }
  }

  // Reject isolated tiny 1-5 px noise specks
  if (componentPixelCount < 6) {
    return {
      kind: 'background',
      suggestedAlgorithm: 'skeleton-ridge',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedColor,
    };
  }

  const minDim = Math.min(bboxWidth, bboxHeight);
  const maxDim = Math.max(bboxWidth, bboxHeight);
  const aspectRatio = maxDim / Math.max(1, minDim);
  const fillRatio = componentPixelCount / Math.max(1, bboxWidth * bboxHeight);

  // 4. Bar: filled rectangular region
  if (fillRatio > 0.62 && minDim >= 12 && maxDim >= 24 && aspectRatio >= 1.4) {
    return {
      kind: 'bar',
      suggestedAlgorithm: 'bar-smart',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedColor,
    };
  }

  const isThinDashStroke = minDim <= 4 && maxDim >= 14 && aspectRatio >= 3.5;

  // 5. Compact scatter marker
  if (
    bboxWidth <= 44 &&
    bboxHeight <= 44 &&
    componentPixelCount >= 6 &&
    componentPixelCount <= 1600 &&
    !isThinDashStroke
  ) {
    let coreArea = componentPixelCount;
    // If elongated inside 44x44 (e.g., short same-color error bars), isolate the dense core area
    if (aspectRatio > 1.8) {
      const detectedCore = detectWhiskeredMarkerCore(
        visited,
        width,
        height,
        queue,
        componentPixelCount,
      );
      if (detectedCore !== null) {
        coreArea = detectedCore;
      }
    }
    const { suggestedMinBlobAreaPx, suggestedMaxBlobAreaPx } = buildBlobAreaBounds(coreArea);
    return {
      kind: 'scatter-marker',
      suggestedAlgorithm: 'blob-markers',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedMinBlobAreaPx,
      suggestedMaxBlobAreaPx,
      suggestedColor,
    };
  }

  // 6. Scatter marker with attached same-color vertical/horizontal error-bar whiskers
  if (
    maxDim > 44 &&
    componentPixelCount <= 2500 &&
    maxDim <= Math.max(300, Math.min(width, height) * 0.6)
  ) {
    const coreArea = detectWhiskeredMarkerCore(
      visited,
      width,
      height,
      queue,
      componentPixelCount,
    );
    if (coreArea !== null) {
      const { suggestedMinBlobAreaPx, suggestedMaxBlobAreaPx } = buildBlobAreaBounds(coreArea);
      return {
        kind: 'scatter-marker',
        suggestedAlgorithm: 'blob-markers',
        componentPixelCount,
        bboxWidth,
        bboxHeight,
        suggestedMinBlobAreaPx,
        suggestedMaxBlobAreaPx,
        suggestedColor,
      };
    }
  }

  // 7. Curve: elongated thin stroke (including horizontal/vertical thin curves & short dashes)
  if ((maxDim > 44 && fillRatio < 0.45) || (maxDim > 44 && minDim < 12) || isThinDashStroke) {
    return {
      kind: 'curve',
      suggestedAlgorithm: 'skeleton-ridge',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedColor,
    };
  }

  // 8. Large wide filled rectangular region fallback
  if (fillRatio > 0.62 && minDim >= 12 && maxDim >= 24) {
    return {
      kind: 'bar',
      suggestedAlgorithm: 'bar-smart',
      componentPixelCount,
      bboxWidth,
      bboxHeight,
      suggestedColor,
    };
  }

  return {
    kind: 'curve',
    suggestedAlgorithm: 'skeleton-ridge',
    componentPixelCount,
    bboxWidth,
    bboxHeight,
    suggestedColor,
  };
}
