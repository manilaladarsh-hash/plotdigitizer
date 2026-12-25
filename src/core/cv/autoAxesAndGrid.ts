/**
 * Automatic Plot-Box Frame Detection, Tilted/Legend-Aware Grid Removal,
 * and Post-Extraction Ink-Check QA Audit.
 *
 * - detectPlotBoxSync: Fast Sobel H/V gradient projection + 4-side / L-spine verification (< 150ms)
 * - removeGridSync: Thin-line projection + tilt estimation + periodic spacing recovery
 *   (recovering grid lines partially occluded by legends, beating WPD's x=7 defect!)
 *   + curve-preserving directional inpainting
 * - runInkCheckSync: Verifies digitized points lie on foreground ink and flags gaps/jumps
 */

import type {
  ColorFilterConfig,
  RectPx,
} from '../../types/domain.ts';
import type {
  DetectedPlotBox,
  GridRemovalResult,
  InkCheckReport,
} from '../../types/worker.ts';
import {
  classifyCompiledPixel,
  compileColorFilter,
  computeRgbaFingerprint,
  estimateBackgroundRgb,
  rgbBytesToLabInto,
  rgbToLab,
} from './colorSpace.ts';

const _gridLabA = new Float64Array(3);
const _gridLabB = new Float64Array(3);
const _gridLabP = new Float64Array(3);

const plotBoxCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; result: DetectedPlotBox | null }>
>();

const expandSpineCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; result: RectPx }>
>();

const legendBoxCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; result: RectPx[] }>
>();

function clonePlotBox(box: DetectedPlotBox | null): DetectedPlotBox | null {
  if (!box) return null;
  return {
    rect: { ...box.rect },
    confidence: box.confidence,
    proposedPins: {
      x1: { ...box.proposedPins.x1 },
      x2: { ...box.proposedPins.x2 },
      y1: { ...box.proposedPins.y1 },
      y2: { ...box.proposedPins.y2 },
    },
  };
}

function setBoundedMap<V>(map: Map<string, V>, key: string, val: V, maxSize = 16): void {
  if (map.size >= maxSize && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

function computeGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  stride = 1,
): { gray: Float32Array; sw: number; sh: number } {
  const sw = Math.max(1, Math.floor(width / stride));
  const sh = Math.max(1, Math.floor(height / stride));
  const gray = new Float32Array(sw * sh);

  for (let y = 0; y < sh; y++) {
    const gy = y * stride;
    const gRow = gy * width;
    const sRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const off = (gRow + x * stride) * 4;
      gray[sRow + x] =
        0.299 * rgba[off]! + 0.587 * rgba[off + 1]! + 0.114 * rgba[off + 2]!;
    }
  }
  return { gray, sw, sh };
}

function findTopPeaks(
  arr: Float64Array,
  lo: number,
  hi: number,
  minSep: number,
  maxPeaks: number,
): number[] {
  const cands: Array<{ idx: number; val: number }> = [];
  const start = Math.max(1, lo);
  const end = Math.min(arr.length - 2, hi);
  for (let i = start; i <= end; i++) {
    const v = arr[i]!;
    if (v >= arr[i - 1]! && v >= arr[i + 1]! && v > 0) {
      cands.push({ idx: i, val: v });
    }
  }
  cands.sort((a, b) => b.val - a.val);

  const chosen: number[] = [];
  for (const c of cands) {
    if (chosen.every((p) => Math.abs(p - c.idx) >= minSep)) {
      chosen.push(c.idx);
      if (chosen.length >= maxPeaks) break;
    }
  }
  return chosen;
}

/**
 * Fast local Sobel edge magnitude + H/V projection peak detection for plot box frame (< 150ms).
 * Supports both 4-sided boxed plots and 2-sided L-shaped scientific axes.
 */
export function detectPlotBoxSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedPlotBox | null {
  if (width < 24 || height < 24) return null;

  const fp = computeRgbaFingerprint(rgba, width, height);
  const cacheKey = `${width}x${height}@${rgba.byteOffset}`;
  let bufMap = plotBoxCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return clonePlotBox(cached.result);
  }

  const stride = Math.max(1, Math.floor(Math.max(width, height) / 900));
  const { gray, sw, sh } = computeGrayscale(rgba, width, height, stride);

  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLuma = 0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b;

  // Sobel edge projections + background-contrast line occupancy
  const rowScore = new Float64Array(sh);
  const colScore = new Float64Array(sw);
  const isInk = new Uint8Array(sw * sh);

  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      if (Math.abs(gray[row + x]! - bgLuma) > 22) {
        isInk[row + x] = 1;
      }
    }
  }

  for (let y = 1; y < sh - 1; y++) {
    const rU = (y - 1) * sw;
    const r0 = y * sw;
    const rD = (y + 1) * sw;
    for (let x = 1; x < sw - 1; x++) {
      // Sobel Gx (strong on vertical lines) and Gy (strong on horizontal lines)
      const gx =
        -gray[rU + x - 1]! +
        gray[rU + x + 1]! -
        2 * gray[r0 + x - 1]! +
        2 * gray[r0 + x + 1]! -
        gray[rD + x - 1]! +
        gray[rD + x + 1]!;
      const gy =
        -gray[rU + x - 1]! -
        2 * gray[rU + x]! -
        gray[rU + x + 1]! +
        gray[rD + x - 1]! +
        2 * gray[rD + x]! +
        gray[rD + x + 1]!;

      const absGx = Math.abs(gx);
      const absGy = Math.abs(gy);
      if (absGx > 45 && absGx > absGy * 1.4) {
        colScore[x] = colScore[x]! + absGx;
      }
      if (absGy > 45 && absGy > absGx * 1.4) {
        rowScore[y] = rowScore[y]! + absGy;
      }
      if (isInk[r0 + x]! !== 0) {
        colScore[x] = colScore[x]! + 40;
        rowScore[y] = rowScore[y]! + 40;
      }
    }
  }

  // Smooth projections slightly (3-tap) to merge 2-px double Sobel responses onto spine center
  const smooth1D = (src: Float64Array): Float64Array => {
    const out = new Float64Array(src.length);
    for (let i = 1; i < src.length - 1; i++) {
      out[i] = 0.25 * src[i - 1]! + 0.5 * src[i]! + 0.25 * src[i + 1]!;
    }
    return out;
  };
  const sRow = smooth1D(rowScore);
  const sCol = smooth1D(colScore);

  const minSepX = Math.max(4, Math.floor(sw * 0.03));
  const minSepY = Math.max(4, Math.floor(sh * 0.03));

  const leftCands = findTopPeaks(
    sCol,
    Math.floor(sw * 0.02),
    Math.floor(sw * 0.45),
    minSepX,
    6,
  );
  const rightCands = findTopPeaks(
    sCol,
    Math.floor(sw * 0.55),
    Math.floor(sw * 0.98),
    minSepX,
    6,
  );
  const topCands = findTopPeaks(
    sRow,
    Math.floor(sh * 0.02),
    Math.floor(sh * 0.45),
    minSepY,
    6,
  );
  const bottomCands = findTopPeaks(
    sRow,
    Math.floor(sh * 0.55),
    Math.floor(sh * 0.98),
    minSepY,
    6,
  );

  // Helper: fraction of pixels along a horizontal or vertical segment carrying ink within +/-1 px
  const horizOccupancy = (y: number, x0: number, x1: number): number => {
    if (x1 <= x0) return 0;
    let hits = 0;
    for (let x = x0; x <= x1; x++) {
      const hit =
        isInk[y * sw + x]! !== 0 ||
        (y > 0 && isInk[(y - 1) * sw + x]! !== 0) ||
        (y + 1 < sh && isInk[(y + 1) * sw + x]! !== 0);
      if (hit) hits++;
    }
    return hits / (x1 - x0 + 1);
  };

  const vertOccupancy = (x: number, y0: number, y1: number): number => {
    if (y1 <= y0) return 0;
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      const hit =
        isInk[y * sw + x]! !== 0 ||
        (x > 0 && isInk[y * sw + x - 1]! !== 0) ||
        (x + 1 < sw && isInk[y * sw + x + 1]! !== 0);
      if (hit) hits++;
    }
    return hits / (y1 - y0 + 1);
  };

  // Refine candidate line to exact center of ink spine within +/-2 px
  const refineSpineX = (x: number, y0: number, y1: number): number => {
    let bestX = x;
    let bestOcc = -1;
    for (let dx = -2; dx <= 2; dx++) {
      const cx = x + dx;
      if (cx < 0 || cx >= sw) continue;
      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        if (isInk[y * sw + cx]! !== 0) hits++;
      }
      if (hits > bestOcc) {
        bestOcc = hits;
        bestX = cx;
      }
    }
    return bestX;
  };

  const refineSpineY = (y: number, x0: number, x1: number): number => {
    let bestY = y;
    let bestOcc = -1;
    for (let dy = -2; dy <= 2; dy++) {
      const cy = y + dy;
      if (cy < 0 || cy >= sh) continue;
      let hits = 0;
      for (let x = x0; x <= x1; x++) {
        if (isInk[cy * sw + x]! !== 0) hits++;
      }
      if (hits > bestOcc) {
        bestOcc = hits;
        bestY = cy;
      }
    }
    return bestY;
  };

  let bestBox: { left: number; top: number; right: number; bottom: number; score: number } | null =
    null;

  // Evaluate 4-sided frame candidates
  for (const l of leftCands) {
    for (const r of rightCands) {
      if (r - l < sw * 0.25) continue;
      for (const t of topCands) {
        for (const b of bottomCands) {
          if (b - t < sh * 0.25) continue;
          const occL = vertOccupancy(l, t, b);
          const occR = vertOccupancy(r, t, b);
          const occT = horizOccupancy(t, l, r);
          const occB = horizOccupancy(b, l, r);

          // Must have strong left & bottom axes at minimum
          if (occL < 0.55 || occB < 0.55) continue;

          const allFourStrong = occR >= 0.55 && occT >= 0.55;
          const meanOcc = allFourStrong
            ? 0.25 * (occL + occR + occT + occB)
            : 0.42 * occL + 0.42 * occB + 0.08 * occR + 0.08 * occT;
          const areaBonus = Math.sqrt(((r - l) * (b - t)) / (sw * sh));
          const score = meanOcc * (0.75 + 0.25 * areaBonus) + (allFourStrong ? 0.15 : 0);

          if (!bestBox || score > bestBox.score) {
            bestBox = { left: l, top: t, right: r, bottom: b, score };
          }
        }
      }
    }
  }

  // Fallback for open L-shaped axes (only left + bottom spines exist)
  if (!bestBox && leftCands.length > 0 && bottomCands.length > 0) {
    for (const l of leftCands) {
      for (const b of bottomCands) {
        // Walk along left spine upward from b to find top extent
        let topExtent = b;
        let gap = 0;
        for (let y = b; y >= 1; y--) {
          const hit =
            isInk[y * sw + l]! !== 0 ||
            (l > 0 && isInk[y * sw + l - 1]! !== 0) ||
            (l + 1 < sw && isInk[y * sw + l + 1]! !== 0);
          if (hit) {
            topExtent = y;
            gap = 0;
          } else {
            gap++;
            if (gap > 6) break;
          }
        }
        // Walk along bottom spine rightward from l to find right extent
        let rightExtent = l;
        gap = 0;
        for (let x = l; x < sw - 1; x++) {
          const hit =
            isInk[b * sw + x]! !== 0 ||
            (b > 0 && isInk[(b - 1) * sw + x]! !== 0) ||
            (b + 1 < sh && isInk[(b + 1) * sw + x]! !== 0);
          if (hit) {
            rightExtent = x;
            gap = 0;
          } else {
            gap++;
            if (gap > 6) break;
          }
        }

        if (rightExtent - l < sw * 0.25 || b - topExtent < sh * 0.25) continue;
        const occL = vertOccupancy(l, topExtent, b);
        const occB = horizOccupancy(b, l, rightExtent);
        if (occL < 0.7 || occB < 0.7) continue;
        const score = 0.5 * (occL + occB) * 0.85;
        if (!bestBox || score > bestBox.score) {
          bestBox = {
            left: l,
            top: topExtent,
            right: rightExtent,
            bottom: b,
            score,
          };
        }
      }
    }
  }

  if (!bestBox || bestBox.score < 0.5) {
    if (!bufMap) {
      bufMap = new Map();
      plotBoxCache.set(rgba.buffer, bufMap);
    }
    setBoundedMap(bufMap, cacheKey, { fp, result: null }, 8);
    return null;
  }

  const refL = refineSpineX(bestBox.left, bestBox.top, bestBox.bottom);
  const refR = refineSpineX(bestBox.right, bestBox.top, bestBox.bottom);
  const refT = refineSpineY(bestBox.top, bestBox.left, bestBox.right);
  const refB = refineSpineY(bestBox.bottom, bestBox.left, bestBox.right);

  const leftPx = refL * stride + 0.5 * stride;
  const rightPx = refR * stride + 0.5 * stride;
  const topPx = refT * stride + 0.5 * stride;
  const bottomPx = refB * stride + 0.5 * stride;

  const result: DetectedPlotBox = {
    rect: {
      x: leftPx,
      y: topPx,
      width: Math.max(1, rightPx - leftPx),
      height: Math.max(1, bottomPx - topPx),
    },
    confidence: Math.max(0, Math.min(1, bestBox.score)),
    proposedPins: {
      x1: { px: leftPx, py: bottomPx },
      x2: { px: rightPx, py: bottomPx },
      y1: { px: leftPx, py: bottomPx },
      y2: { px: leftPx, py: topPx },
    },
  };
  if (!bufMap) {
    bufMap = new Map();
    plotBoxCache.set(rgba.buffer, bufMap);
  }
  setBoundedMap(bufMap, cacheKey, { fp, result }, 8);
  return clonePlotBox(result);
}

interface LegendSeg1D {
  coord: number;
  start: number;
  end: number;
}

function mergeLegendSegments(
  segments: LegendSeg1D[],
  coordTol: number,
  gapTol: number,
): LegendSeg1D[] {
  if (segments.length === 0) return [];
  const sorted = segments
    .slice()
    .sort((a, b) => (a.coord !== b.coord ? a.coord - b.coord : a.start - b.start));

  const clusters: LegendSeg1D[][] = [];
  for (const seg of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(seg.coord - last[0]!.coord) <= coordTol) {
      last.push(seg);
    } else {
      clusters.push([seg]);
    }
  }

  const merged: LegendSeg1D[] = [];
  for (const group of clusters) {
    group.sort((a, b) => a.start - b.start);
    let curStart = group[0]!.start;
    let curEnd = group[0]!.end;
    let coordW = group[0]!.coord * (curEnd - curStart + 1);
    let wSum = curEnd - curStart + 1;

    for (let i = 1; i < group.length; i++) {
      const s = group[i]!;
      if (s.start <= curEnd + gapTol) {
        if (s.end > curEnd) curEnd = s.end;
        const w = s.end - s.start + 1;
        coordW += s.coord * w;
        wSum += w;
      } else {
        merged.push({
          coord: Math.round(coordW / wSum),
          start: curStart,
          end: curEnd,
        });
        curStart = s.start;
        curEnd = s.end;
        const w = s.end - s.start + 1;
        coordW = s.coord * w;
        wSum = w;
      }
    }
    merged.push({
      coord: Math.round(coordW / wSum),
      start: curStart,
      end: curEnd,
    });
  }
  return merged;
}

/**
 * Expand a tick-calibrated inner plot rect outward to its nearest enclosing dark outer spines
 * (stopping strictly at the first true spine on each side so stacked sibling panels are never crossed,
 * while ignoring fainter interior gray gridlines that pass right through X1/X2/Y1/Y2).
 * Handles both 4-spine closed frames (Matplotlib/Origin/PRB) and open L-shaped frames (Seaborn/Tufte).
 */
export function expandToEnclosingSpineBox(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: RectPx,
): RectPx {
  const bx0 = Math.max(0, Math.min(width - 1, Math.round(box.x)));
  const by0 = Math.max(0, Math.min(height - 1, Math.round(box.y)));
  const bx1 = Math.max(bx0, Math.min(width - 1, Math.round(box.x + box.width)));
  const by1 = Math.max(by0, Math.min(height - 1, Math.round(box.y + box.height)));
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  if (bw < 40 || bh < 35) return box;

  const fp = computeRgbaFingerprint(rgba, width, height);
  const cacheKey = `${width}x${height}@${rgba.byteOffset}|${bx0},${by0},${bx1},${by1}`;
  let bufMap = expandSpineCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return { ...cached.result };
  }

  // Estimate dominant background luminance inside box
  const hist = new Uint32Array(256);
  const stepX = Math.max(2, Math.floor(bw / 48));
  const stepY = Math.max(2, Math.floor(bh / 48));
  for (let y = by0; y <= by1; y += stepY) {
    const row = y * width;
    for (let x = bx0; x <= bx1; x += stepX) {
      const off = (row + x) * 4;
      const lum = (77 * rgba[off]! + 150 * rgba[off + 1]! + 29 * rgba[off + 2]!) >> 8;
      hist[lum] = hist[lum]! + 1;
    }
  }
  let bgLuma = 255;
  let bestH = 0;
  for (let i = 0; i < 256; i++) {
    const v = (i > 0 ? hist[i - 1]! : 0) + hist[i]! + (i < 255 ? hist[i + 1]! : 0);
    if (v > bestH) {
      bestH = v;
      bgLuma = i;
    }
  }

  const spineContrast =
    bgLuma >= 120 ? Math.min(72, Math.max(46, Math.round(bgLuma * 0.3))) : 52;
  const edgeDelta =
    bgLuma >= 120 ? Math.min(32, Math.max(22, Math.round(bgLuma * 0.14))) : 26;

  const lumaAt = (x: number, y: number): number => {
    const off = (y * width + x) << 2;
    return (77 * rgba[off]! + 150 * rgba[off + 1]! + 29 * rgba[off + 2]!) >> 8;
  };

  const occThresh = 0.62;
  const contrastScratch = new Int32Array(256);

  // Sample vertical spine occupancy AND median darkness contrast along [yStart..yEnd] at column x
  const vSampleStep = Math.max(1, Math.floor(bh / 96));
  const vertSpineStats = (
    x: number,
    yStart: number,
    yEnd: number,
  ): { occ: number; medContrast: number } => {
    if (x < 1 || x >= width - 1 || yEnd <= yStart) return { occ: 0, medContrast: 0 };
    let total = 0;
    let hitCount = 0;
    const xl = x >= 2 ? x - 2 : 0;
    const xr = x + 2 < width ? x + 2 : width - 1;
    for (let y = yStart; y <= yEnd; y += vSampleStep) {
      total++;
      let bestC = 0;
      const gL = lumaAt(xl, y);
      const gR = lumaAt(xr, y);
      for (let dx = -1; dx <= 1; dx++) {
        const cx = x + dx;
        if (cx < 0 || cx >= width) continue;
        const g = lumaAt(cx, y);
        const c = g >= bgLuma ? g - bgLuma : bgLuma - g;
        if (c >= spineContrast && c > bestC) {
          const dL = g >= gL ? g - gL : gL - g;
          const dR = g >= gR ? g - gR : gR - g;
          if (dL >= edgeDelta || dR >= edgeDelta) {
            bestC = c;
          }
        }
      }
      if (bestC > 0) {
        if (hitCount < 256) contrastScratch[hitCount] = bestC;
        hitCount++;
      }
    }
    if (total === 0 || hitCount === 0) return { occ: 0, medContrast: 0 };
    const occ = hitCount / total;
    if (occ < occThresh) return { occ, medContrast: 0 };
    const nSort = hitCount < 256 ? hitCount : 256;
    const sub = contrastScratch.subarray(0, nSort);
    sub.sort();
    return {
      occ,
      medContrast: sub[nSort >> 1]!,
    };
  };

  // Sample horizontal spine occupancy AND median darkness contrast along [xStart..xEnd] at row y
  const hSampleStep = Math.max(1, Math.floor(bw / 96));
  const horizSpineStats = (
    y: number,
    xStart: number,
    xEnd: number,
  ): { occ: number; medContrast: number } => {
    if (y < 1 || y >= height - 1 || xEnd <= xStart) return { occ: 0, medContrast: 0 };
    let total = 0;
    let hitCount = 0;
    const yu = y >= 2 ? y - 2 : 0;
    const yd = y + 2 < height ? y + 2 : height - 1;
    for (let x = xStart; x <= xEnd; x += hSampleStep) {
      total++;
      let bestC = 0;
      const gU = lumaAt(x, yu);
      const gD = lumaAt(x, yd);
      for (let dy = -1; dy <= 1; dy++) {
        const cy = y + dy;
        if (cy < 0 || cy >= height) continue;
        const g = lumaAt(x, cy);
        const c = g >= bgLuma ? g - bgLuma : bgLuma - g;
        if (c >= spineContrast && c > bestC) {
          const dU = g >= gU ? g - gU : gU - g;
          const dD = g >= gD ? g - gD : gD - g;
          if (dU >= edgeDelta || dD >= edgeDelta) {
            bestC = c;
          }
        }
      }
      if (bestC > 0) {
        if (hitCount < 256) contrastScratch[hitCount] = bestC;
        hitCount++;
      }
    }
    if (total === 0 || hitCount === 0) return { occ: 0, medContrast: 0 };
    const occ = hitCount / total;
    if (occ < occThresh) return { occ, medContrast: 0 };
    const nSort = hitCount < 256 ? hitCount : 256;
    const sub = contrastScratch.subarray(0, nSort);
    sub.sort();
    return {
      occ,
      medContrast: sub[nSort >> 1]!,
    };
  };

  const maxPadX = Math.min(140, Math.max(24, Math.round(bw * 0.24)));
  const maxPadY = Math.min(140, Math.max(24, Math.round(bh * 0.28)));

  // Measure the darkest genuine outer spine contrast across the 4 margin search bands so
  // fainter gray interior gridlines passing right through X1/X2/Y1/Y2 never masquerade as spines
  let maxTrueContrast = spineContrast;
  for (let d = 0; d <= maxPadX; d += 2) {
    if (bx0 - d > 0) {
      const s = vertSpineStats(bx0 - d, by0, by1);
      if (s.occ >= occThresh && s.medContrast > maxTrueContrast) maxTrueContrast = s.medContrast;
    }
    if (bx1 + d < width - 1) {
      const s = vertSpineStats(bx1 + d, by0, by1);
      if (s.occ >= occThresh && s.medContrast > maxTrueContrast) maxTrueContrast = s.medContrast;
    }
  }
  for (let d = 0; d <= maxPadY; d += 2) {
    if (by0 - d > 0) {
      const s = horizSpineStats(by0 - d, bx0, bx1);
      if (s.occ >= occThresh && s.medContrast > maxTrueContrast) maxTrueContrast = s.medContrast;
    }
    if (by1 + d < height - 1) {
      const s = horizSpineStats(by1 + d, bx0, bx1);
      if (s.occ >= occThresh && s.medContrast > maxTrueContrast) maxTrueContrast = s.medContrast;
    }
  }
  const trueSpineMinContrast = Math.max(spineContrast, Math.round(maxTrueContrast * 0.62));

  const findSpineOutwardX = (
    startX: number,
    dir: -1 | 1,
    yStart: number,
    yEnd: number,
  ): { coord: number; found: boolean } => {
    for (let d = 0; d <= 2; d++) {
      const cx = startX + dir * d;
      const st = vertSpineStats(cx, yStart, yEnd);
      if (st.occ >= occThresh && st.medContrast >= trueSpineMinContrast) {
        return { coord: cx, found: true };
      }
    }
    for (let d = 3; d <= maxPadX; d++) {
      const cx = startX + dir * d;
      if (cx <= 0 || cx >= width - 1) break;
      const st = vertSpineStats(cx, yStart, yEnd);
      if (st.occ >= occThresh && st.medContrast >= trueSpineMinContrast) {
        let bestX = cx;
        let bestScore = st.occ * st.medContrast;
        for (let r = 1; r <= 2; r++) {
          const rx = cx + dir * r;
          const rs = vertSpineStats(rx, yStart, yEnd);
          const sc = rs.occ * rs.medContrast;
          if (rs.occ >= occThresh && sc > bestScore) {
            bestScore = sc;
            bestX = rx;
          }
        }
        return { coord: bestX, found: true };
      }
    }
    return { coord: startX, found: false };
  };

  const findSpineOutwardY = (
    startY: number,
    dir: -1 | 1,
    xStart: number,
    xEnd: number,
  ): { coord: number; found: boolean } => {
    for (let d = 0; d <= 2; d++) {
      const cy = startY + dir * d;
      const st = horizSpineStats(cy, xStart, xEnd);
      if (st.occ >= occThresh && st.medContrast >= trueSpineMinContrast) {
        return { coord: cy, found: true };
      }
    }
    for (let d = 3; d <= maxPadY; d++) {
      const cy = startY + dir * d;
      if (cy <= 0 || cy >= height - 1) break;
      const st = horizSpineStats(cy, xStart, xEnd);
      if (st.occ >= occThresh && st.medContrast >= trueSpineMinContrast) {
        let bestY = cy;
        let bestScore = st.occ * st.medContrast;
        for (let r = 1; r <= 2; r++) {
          const ry = cy + dir * r;
          const rs = horizSpineStats(ry, xStart, xEnd);
          const sc = rs.occ * rs.medContrast;
          if (rs.occ >= occThresh && sc > bestScore) {
            bestScore = sc;
            bestY = ry;
          }
        }
        return { coord: bestY, found: true };
      }
    }
    return { coord: startY, found: false };
  };

  const leftRes = findSpineOutwardX(bx0, -1, by0, by1);
  const rightRes = findSpineOutwardX(bx1, 1, by0, by1);
  const topRes = findSpineOutwardY(by0, -1, leftRes.coord, rightRes.coord);
  const botRes = findSpineOutwardY(by1, 1, leftRes.coord, rightRes.coord);

  let outL = leftRes.coord;
  let outR = rightRes.coord;
  let outT = topRes.coord;
  let outB = botRes.coord;

  // Open-spine L-frame support (Seaborn/Tufte plots with no top or right box border):
  // follow the actual left spine upward past by0, and bottom spine rightward past bx1.
  if (!topRes.found && leftRes.found) {
    let tipY = by0;
    let gap = 0;
    const minY = Math.max(1, by0 - maxPadY);
    for (let y = by0; y >= minY; y--) {
      let hit = false;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = outL + dx;
        if (cx >= 0 && cx < width && Math.abs(lumaAt(cx, y) - bgLuma) >= trueSpineMinContrast) {
          hit = true;
          break;
        }
      }
      if (hit) {
        tipY = y;
        gap = 0;
      } else {
        gap++;
        if (gap > 4) break;
      }
    }
    if (by0 - tipY >= 4) outT = tipY;
  }

  if (!rightRes.found && botRes.found) {
    let tipX = bx1;
    let gap = 0;
    const maxX = Math.min(width - 2, bx1 + maxPadX);
    for (let x = bx1; x <= maxX; x++) {
      let hit = false;
      for (let dy = -1; dy <= 1; dy++) {
        const cy = outB + dy;
        if (cy >= 0 && cy < height && Math.abs(lumaAt(x, cy) - bgLuma) >= trueSpineMinContrast) {
          hit = true;
          break;
        }
      }
      if (hit) {
        tipX = x;
        gap = 0;
      } else {
        gap++;
        if (gap > 4) break;
      }
    }
    if (tipX - bx1 >= 4) outR = tipX;
  }

  const result: RectPx = {
    x: outL,
    y: outT,
    width: Math.max(1, outR - outL),
    height: Math.max(1, outB - outT),
  };
  if (!bufMap) {
    bufMap = new Map();
    expandSpineCache.set(rgba.buffer, bufMap);
  }
  setBoundedMap(bufMap, cacheKey, { fp, result }, 16);
  return { ...result };
}

/**
 * Automatically detect bordered legend boxes strictly inside `plotBox` (inset >= 4px from outer spines).
 * Handles crisp black, slate, and gray Matplotlib/Origin/PRB legend borders (including rounded corners,
 * 3-sided spine-adjacent legends, and calibrated tick-pin rects inset inside outer axis margins),
 * validating text-like interior rows so valid curves and inset sub-plots are never mistakenly masked.
 */
export function detectLegendBoxesSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  plotBox: RectPx,
): RectPx[] {
  if (width < 40 || height < 40) return [];
  if (plotBox.width < 70 || plotBox.height < 55) return [];

  const fp = computeRgbaFingerprint(rgba, width, height);
  const cacheKey = `${width}x${height}@${rgba.byteOffset}|${Math.round(plotBox.x)},${Math.round(plotBox.y)},${Math.round(plotBox.width)},${Math.round(plotBox.height)}`;
  let bufMap = legendBoxCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return cached.result.map((r) => ({ ...r }));
  }

  const saveLegendCache = (res: RectPx[]): RectPx[] => {
    if (!bufMap) {
      bufMap = new Map();
      legendBoxCache.set(rgba.buffer, bufMap);
    }
    setBoundedMap(bufMap, cacheKey, { fp, result: res }, 16);
    return res.map((r) => ({ ...r }));
  };

  // Snap outward to the enclosing outer panel spines if `plotBox` came from interior tick pins
  // (e.g. OCR-calibrated plots with 5% Matplotlib axis margins) or a pre-inset panel polygon.
  const effectiveBox = expandToEnclosingSpineBox(rgba, width, height, plotBox);
  const pw = effectiveBox.width;
  const ph = effectiveBox.height;
  if (pw < 70 || ph < 55) return saveLegendCache([]);

  // Strictly inset >= 4px from all 4 outer plot spines
  const inset = 4;
  const x0 = Math.max(2, Math.floor(effectiveBox.x + inset));
  const y0 = Math.max(2, Math.floor(effectiveBox.y + inset));
  const x1 = Math.min(width - 3, Math.ceil(effectiveBox.x + pw - inset));
  const y1 = Math.min(height - 3, Math.ceil(effectiveBox.y + ph - inset));
  const roiW = x1 - x0 + 1;
  const roiH = y1 - y0 + 1;
  if (roiW < 30 || roiH < 24) return [];

  // Build padded grayscale buffer (3px padding around ROI for clean orthogonal edge differentials)
  const pad = 3;
  const gx0 = Math.max(0, x0 - pad);
  const gy0 = Math.max(0, y0 - pad);
  const gx1 = Math.min(width - 1, x1 + pad);
  const gy1 = Math.min(height - 1, y1 + pad);
  const gw = gx1 - gx0 + 1;
  const gh = gy1 - gy0 + 1;

  const gray = new Uint8Array(gw * gh);
  const chroma = new Uint8Array(gw * gh);
  const hist = new Uint32Array(256);

  for (let y = gy0; y <= gy1; y++) {
    const gRow = y * width;
    const lRow = (y - gy0) * gw;
    const inRoiY = y >= y0 && y <= y1;
    for (let x = gx0; x <= gx1; x++) {
      const off = (gRow + x) * 4;
      const r = rgba[off]!;
      const g = rgba[off + 1]!;
      const b = rgba[off + 2]!;
      const lum = (77 * r + 150 * g + 29 * b) >> 8;
      const lx = x - gx0;
      gray[lRow + lx] = lum;
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      chroma[lRow + lx] = maxC - minC;
      if (inRoiY && x >= x0 && x <= x1 && ((x + y) & 1) === 0) {
        hist[lum] = hist[lum]! + 1;
      }
    }
  }

  // Dominant plot background luminance inside plotBox (3-bin smoothed mode)
  let bgLuma = 255;
  let bestHist = 0;
  for (let i = 0; i < 256; i++) {
    const v = (i > 0 ? hist[i - 1]! : 0) + hist[i]! + (i < 255 ? hist[i + 1]! : 0);
    if (v > bestHist) {
      bestHist = v;
      bgLuma = i;
    }
  }

  // Edge-aware thin horizontal & vertical border candidate maps inside ROI
  // Includes neutral-gray Matplotlib default legend border (#CCCCCC on white/light-gray paper)
  const edgeH = new Uint8Array(roiW * roiH);
  const edgeV = new Uint8Array(roiW * roiH);
  const rowCountH = new Uint16Array(roiH);
  const colCountV = new Uint16Array(roiW);
  const contrastThresh = 22;
  const gradThresh = 16;

  for (let ry = 0; ry < roiH; ry++) {
    const ly = y0 + ry - gy0;
    const lRow = ly * gw;
    const rRow = ry * roiW;
    const up1 = (ly - 1) * gw;
    const dn1 = (ly + 1) * gw;
    const up2 = (ly >= 2 ? ly - 2 : 0) * gw;
    const dn2 = (ly + 2 < gh ? ly + 2 : gh - 1) * gw;
    const up3 = (ly >= 3 ? ly - 3 : 0) * gw;
    const dn3 = (ly + 3 < gh ? ly + 3 : gh - 1) * gw;
    let rCntH = 0;

    for (let rx = 0; rx < roiW; rx++) {
      const lx = x0 + rx - gx0;
      const g = gray[lRow + lx]!;
      const bgDiff = g >= bgLuma ? g - bgLuma : bgLuma - g;

      // Fast path for flat paper background (>92% of plot interior!):
      // Only the third clause (dUp >= 24 && dDn >= 24) / (dLt >= 24 && dRt >= 24) can ever fire!
      if (bgDiff < 13) {
        const gU1 = gray[up1 + lx]!;
        const gU2 = gray[up2 + lx]!;
        const aU1 = g >= gU1 ? g - gU1 : gU1 - g;
        const aU2 = g >= gU2 ? g - gU2 : gU2 - g;
        if (aU1 >= 24 || aU2 >= 24) {
          const gD1 = gray[dn1 + lx]!;
          const gD2 = gray[dn2 + lx]!;
          const aD1 = g >= gD1 ? g - gD1 : gD1 - g;
          const aD2 = g >= gD2 ? g - gD2 : gD2 - g;
          if (aD1 >= 24 || aD2 >= 24) {
            edgeH[rRow + rx] = 1;
            rCntH++;
          }
        }

        const lxM1 = lx > 0 ? lx - 1 : 0;
        const lxM2 = lx >= 2 ? lx - 2 : 0;
        const gL1 = gray[lRow + lxM1]!;
        const gL2 = gray[lRow + lxM2]!;
        const aL1 = g >= gL1 ? g - gL1 : gL1 - g;
        const aL2 = g >= gL2 ? g - gL2 : gL2 - g;
        if (aL1 >= 24 || aL2 >= 24) {
          const lxP1 = lx + 1 < gw ? lx + 1 : gw - 1;
          const lxP2 = lx + 2 < gw ? lx + 2 : gw - 1;
          const gR1 = gray[lRow + lxP1]!;
          const gR2 = gray[lRow + lxP2]!;
          const aR1 = g >= gR1 ? g - gR1 : gR1 - g;
          const aR2 = g >= gR2 ? g - gR2 : gR2 - g;
          if (aR1 >= 24 || aR2 >= 24) {
            edgeV[rRow + rx] = 1;
            colCountV[rx] = colCountV[rx]! + 1;
          }
        }
        continue;
      }

      const ch = chroma[lRow + lx]!;
      const isNeutral = ch <= 24;

      // Horizontal border edge (thin 1-3px dark/gray border OR Matplotlib #CCCCCC semi-opaque edge)
      const gU1 = gray[up1 + lx]!;
      const gU2 = gray[up2 + lx]!;
      const gD1 = gray[dn1 + lx]!;
      const gD2 = gray[dn2 + lx]!;
      const aU1 = g >= gU1 ? g - gU1 : gU1 - g;
      const aU2 = g >= gU2 ? g - gU2 : gU2 - g;
      const dUp = aU1 > aU2 ? aU1 : aU2;
      const aD1 = g >= gD1 ? g - gD1 : gD1 - g;
      const aD2 = g >= gD2 ? g - gD2 : gD2 - g;
      const dDn = aD1 > aD2 ? aD1 : aD2;
      const gU3 = gray[up3 + lx]!;
      const gD3 = gray[dn3 + lx]!;
      const dUp3 = g >= gU3 ? g - gU3 : gU3 - g;
      const dDn3 = g >= gD3 ? g - gD3 : gD3 - g;
      if (
        (bgDiff >= contrastThresh && (dUp >= gradThresh || dDn >= gradThresh) && (dUp3 >= 14 || dDn3 >= 14)) ||
        (isNeutral && (dUp >= 10 || dDn >= 10) && (dUp3 >= 9 || dDn3 >= 9)) ||
        (dUp >= 24 && dDn >= 24)
      ) {
        edgeH[rRow + rx] = 1;
        rCntH++;
      }

      // Vertical border edge
      const lxM1 = lx > 0 ? lx - 1 : 0;
      const lxP1 = lx + 1 < gw ? lx + 1 : gw - 1;
      const lxM2 = lx >= 2 ? lx - 2 : 0;
      const lxP2 = lx + 2 < gw ? lx + 2 : gw - 1;
      const lxM3 = lx >= 3 ? lx - 3 : 0;
      const lxP3 = lx + 3 < gw ? lx + 3 : gw - 1;
      const gL1 = gray[lRow + lxM1]!;
      const gL2 = gray[lRow + lxM2]!;
      const gR1 = gray[lRow + lxP1]!;
      const gR2 = gray[lRow + lxP2]!;
      const aL1 = g >= gL1 ? g - gL1 : gL1 - g;
      const aL2 = g >= gL2 ? g - gL2 : gL2 - g;
      const dLt = aL1 > aL2 ? aL1 : aL2;
      const aR1 = g >= gR1 ? g - gR1 : gR1 - g;
      const aR2 = g >= gR2 ? g - gR2 : gR2 - g;
      const dRt = aR1 > aR2 ? aR1 : aR2;
      const gL3 = gray[lRow + lxM3]!;
      const gR3 = gray[lRow + lxP3]!;
      const dLt3 = g >= gL3 ? g - gL3 : gL3 - g;
      const dRt3 = g >= gR3 ? g - gR3 : gR3 - g;
      if (
        (bgDiff >= contrastThresh && (dLt >= gradThresh || dRt >= gradThresh) && (dLt3 >= 14 || dRt3 >= 14)) ||
        (isNeutral && (dLt >= 10 || dRt >= 10) && (dLt3 >= 9 || dRt3 >= 9)) ||
        (dLt >= 24 && dRt >= 24)
      ) {
        edgeV[rRow + rx] = 1;
        colCountV[rx] = colCountV[rx]! + 1;
      }
    }
    rowCountH[ry] = rCntH;
  }

  const minLegW = Math.max(24, Math.round(pw * 0.15));
  const maxLegW = Math.round(pw * 0.65);
  const minLegH = Math.max(18, Math.round(ph * 0.1));
  const maxLegH = Math.round(ph * 0.55);

  const minSegW = Math.max(18, Math.round(minLegW * 0.65));
  const maxSegW = Math.round(pw * 0.72);
  const minSegH = Math.max(14, Math.round(minLegH * 0.65));
  const maxSegH = Math.round(ph * 0.65);

  // Extract contiguous horizontal runs (skip rows with fewer than minSegW active pixels!)
  const rawH: LegendSeg1D[] = [];
  for (let ry = 0; ry < roiH; ry++) {
    if (rowCountH[ry]! < minSegW) continue;
    const row = ry * roiW;
    let rx = 0;
    while (rx < roiW) {
      if (edgeH[row + rx] === 0) {
        rx++;
        continue;
      }
      const start = rx;
      let end = rx;
      let gap = 0;
      rx++;
      while (rx < roiW) {
        if (edgeH[row + rx] !== 0) {
          end = rx;
          gap = 0;
        } else {
          gap++;
          if (gap > 4) break;
        }
        rx++;
      }
      const len = end - start + 1;
      if (len >= minSegW && len <= maxSegW) {
        rawH.push({ coord: ry, start, end });
      }
    }
  }

  // Extract contiguous vertical runs (skip columns with fewer than minSegH active pixels!)
  const rawV: LegendSeg1D[] = [];
  for (let rx = 0; rx < roiW; rx++) {
    if (colCountV[rx]! < minSegH) continue;
    let ry = 0;
    while (ry < roiH) {
      if (edgeV[ry * roiW + rx] === 0) {
        ry++;
        continue;
      }
      const start = ry;
      let end = ry;
      let gap = 0;
      ry++;
      while (ry < roiH) {
        if (edgeV[ry * roiW + rx] !== 0) {
          end = ry;
          gap = 0;
        } else {
          gap++;
          if (gap > 4) break;
        }
        ry++;
      }
      const len = end - start + 1;
      if (len >= minSegH && len <= maxSegH) {
        rawV.push({ coord: rx, start, end });
      }
    }
  }

  const hSegs = mergeLegendSegments(rawH, 2, 6)
    .filter((s) => s.end - s.start + 1 >= minSegW && s.end - s.start + 1 <= maxSegW)
    .sort((a, b) => b.end - b.start - (a.end - a.start))
    .slice(0, 28);
  const vSegs = mergeLegendSegments(rawV, 2, 6)
    .filter((s) => s.end - s.start + 1 >= minSegH && s.end - s.start + 1 <= maxSegH)
    .sort((a, b) => b.end - b.start - (a.end - a.start))
    .slice(0, 28);

  if (hSegs.length === 0 || vSegs.length === 0) return saveLegendCache([]);

  const horizOcc = (ry: number, rx0: number, rx1: number): number => {
    if (rx1 <= rx0 || ry < 0 || ry >= roiH) return 0;
    let hits = 0;
    for (let x = rx0; x <= rx1; x++) {
      if (
        edgeH[ry * roiW + x] !== 0 ||
        (ry > 0 && edgeH[(ry - 1) * roiW + x] !== 0) ||
        (ry + 1 < roiH && edgeH[(ry + 1) * roiW + x] !== 0)
      ) {
        hits++;
      }
    }
    return hits / (rx1 - rx0 + 1);
  };

  const vertOcc = (rx: number, ry0: number, ry1: number): number => {
    if (ry1 <= ry0 || rx < 0 || rx >= roiW) return 0;
    let hits = 0;
    for (let y = ry0; y <= ry1; y++) {
      if (
        edgeV[y * roiW + rx] !== 0 ||
        (rx > 0 && edgeV[y * roiW + rx - 1] !== 0) ||
        (rx + 1 < roiW && edgeV[y * roiW + rx + 1] !== 0)
      ) {
        hits++;
      }
    }
    return hits / (ry1 - ry0 + 1);
  };

  // Collect candidate rectangles [l, t, r, b] in ROI coordinates from 4-sided and 3-sided intersections
  interface RectCand {
    l: number;
    t: number;
    r: number;
    b: number;
  }
  const candMap = new Map<string, RectCand>();
  const addCand = (l: number, t: number, r: number, b: number): void => {
    const w = r - l;
    const h = b - t;
    if (w < minLegW || w > maxLegW || h < minLegH || h > maxLegH) return;
    if (l < 0 || t < 0 || r >= roiW || b >= roiH) return;
    const key = `${l >> 2}_${t >> 2}_${r >> 2}_${b >> 2}`;
    if (!candMap.has(key)) {
      candMap.set(key, { l, t, r, b });
    }
  };

  const cornerTol = 12;
  // Pair horizontal segments (top, bottom) + matching vertical segments (or 3-sided span)
  for (let i = 0; i < hSegs.length; i++) {
    const hA = hSegs[i]!;
    for (let j = i + 1; j < hSegs.length; j++) {
      const hB = hSegs[j]!;
      const t = Math.min(hA.coord, hB.coord);
      const b = Math.max(hA.coord, hB.coord);
      const h = b - t;
      if (h < minLegH || h > maxLegH) continue;

      // Check shared horizontal span overlap
      const ovL = Math.max(hA.start, hB.start);
      const ovR = Math.min(hA.end, hB.end);
      if (ovR - ovL < minLegW * 0.7) continue;

      // Find vertical segments spanning [t, b] near the horizontal endpoints
      const leftVs: number[] = [];
      const rightVs: number[] = [];
      for (const vs of vSegs) {
        if (vs.start <= t + cornerTol && vs.end >= b - cornerTol) {
          if (Math.abs(vs.coord - hA.start) <= cornerTol || Math.abs(vs.coord - hB.start) <= cornerTol) {
            leftVs.push(vs.coord);
          }
          if (Math.abs(vs.coord - hA.end) <= cornerTol || Math.abs(vs.coord - hB.end) <= cornerTol) {
            rightVs.push(vs.coord);
          }
        }
      }

      if (leftVs.length > 0 && rightVs.length > 0) {
        for (const l of leftVs) {
          for (const r of rightVs) {
            addCand(l, t, r, b);
          }
        }
      } else if (leftVs.length > 0) {
        const r = Math.min(roiW - 1, Math.max(hA.end, hB.end));
        for (const l of leftVs) addCand(l, t, r, b);
      } else if (rightVs.length > 0) {
        const l = Math.max(0, Math.min(hA.start, hB.start));
        for (const r of rightVs) addCand(l, t, r, b);
      }
    }
  }

  // Also check 3-sided candidates anchored by 2 verticals + 1 horizontal
  for (let i = 0; i < vSegs.length; i++) {
    const vA = vSegs[i]!;
    for (let j = i + 1; j < vSegs.length; j++) {
      const vB = vSegs[j]!;
      const l = Math.min(vA.coord, vB.coord);
      const r = Math.max(vA.coord, vB.coord);
      const w = r - l;
      if (w < minLegW || w > maxLegW) continue;
      const ovT = Math.max(vA.start, vB.start);
      const ovB = Math.min(vA.end, vB.end);
      if (ovB - ovT < minLegH * 0.7) continue;

      for (const hs of hSegs) {
        if (hs.start <= l + cornerTol && hs.end >= r - cornerTol) {
          if (Math.abs(hs.coord - vA.start) <= cornerTol || Math.abs(hs.coord - vB.start) <= cornerTol) {
            addCand(l, hs.coord, r, Math.min(roiH - 1, Math.max(vA.end, vB.end)));
          }
          if (Math.abs(hs.coord - vA.end) <= cornerTol || Math.abs(hs.coord - vB.end) <= cornerTol) {
            addCand(l, Math.max(0, Math.min(vA.start, vB.start)), r, hs.coord);
          }
        }
      }
    }
  }

  if (candMap.size === 0) return saveLegendCache([]);

  // Validate border continuity (>= 65% on at least 3 sides) & interior legend-like text structure
  interface ValidLegend {
    rect: RectPx;
    score: number;
  }
  const valid: ValidLegend[] = [];

  for (const cand of candMap.values()) {
    const { l, t, r, b } = cand;
    const bw = r - l;
    const bh = b - t;
    const cornerSkipX = Math.min(9, Math.floor(bw * 0.12));
    const cornerSkipY = Math.min(9, Math.floor(bh * 0.14));

    const occT = horizOcc(t, l + cornerSkipX, r - cornerSkipX);
    const occB = horizOcc(b, l + cornerSkipX, r - cornerSkipX);
    const occL = vertOcc(l, t + cornerSkipY, b - cornerSkipY);
    const occR = vertOcc(r, t + cornerSkipY, b - cornerSkipY);

    const sides = [occT, occB, occL, occR].sort((u, v) => v - u);
    const strongSides = sides.filter((s) => s >= 0.65).length;
    if (strongSides < 3) continue;
    const top3Mean = (sides[0]! + sides[1]! + sides[2]!) / 3;
    if (top3Mean < 0.7) continue;

    // Inspect interior [l+3..r-3] x [t+3..b-3] for text-like legend entries (not empty / not inset curve plot)
    const ix0 = l + 3;
    const iy0 = t + 3;
    const ix1 = r - 3;
    const iy1 = b - 3;
    const inW = ix1 - ix0 + 1;
    const inH = iy1 - iy0 + 1;
    if (inW < 14 || inH < 10) continue;

    // Estimate local interior background luma (handles semi-opaque white legend box on gray plot!)
    const inHist = new Uint32Array(256);
    for (let ry = iy0; ry <= iy1; ry += 2) {
      const ly = y0 + ry - gy0;
      const lRow = ly * gw;
      for (let rx = ix0; rx <= ix1; rx += 2) {
        const lx = x0 + rx - gx0;
        const gVal = gray[lRow + lx]!;
        inHist[gVal] = inHist[gVal]! + 1;
      }
    }
    let inBgLuma = bgLuma;
    let bestInH = 0;
    for (let i = 0; i < 256; i++) {
      const v = (i > 0 ? inHist[i - 1]! : 0) + inHist[i]! + (i < 255 ? inHist[i + 1]! : 0);
      if (v > bestInH) {
        bestInH = v;
        inBgLuma = i;
      }
    }

    // Connected components of dark/text-like ink & chromatic ink inside the candidate box
    const inN = inW * inH;
    const darkMask = new Uint8Array(inN);
    const anyInkMask = new Uint8Array(inN);
    let darkPx = 0;
    let anyInkPx = 0;

    for (let dy = 0; dy < inH; dy++) {
      const ly = y0 + iy0 + dy - gy0;
      const lRow = ly * gw;
      const dRow = dy * inW;
      for (let dx = 0; dx < inW; dx++) {
        const lx = x0 + ix0 + dx - gx0;
        const gVal = gray[lRow + lx]!;
        const ch = chroma[lRow + lx]!;
        const diff = Math.abs(gVal - inBgLuma);
        if (diff >= 28 || ch >= 26) {
          anyInkMask[dRow + dx] = 1;
          anyInkPx++;
          if (diff >= 28 && ch < 38) {
            darkMask[dRow + dx] = 1;
            darkPx++;
          }
        }
      }
    }

    const inkFrac = anyInkPx / inN;
    if (inkFrac < 0.006 || inkFrac > 0.55) continue;

    // Check if there is a giant plot-spanning curve (indicates an inset sub-plot, NOT a legend!)
    const visAny = new Uint8Array(inN);
    const q = new Int32Array(inN);
    let hasInsetSpanningCurve = false;
    for (let i = 0; i < inN; i++) {
      if (anyInkMask[i] === 0 || visAny[i] !== 0) continue;
      let head = 0;
      let tail = 0;
      visAny[i] = 1;
      q[tail++] = i;
      let cMinX = i % inW;
      let cMaxX = cMinX;
      let cMinY = (i - cMinX) / inW;
      let cMaxY = cMinY;
      while (head < tail) {
        const cur = q[head++]!;
        const cx = cur % inW;
        const cy = (cur - cx) / inW;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = cy + oy;
          if (ny < 0 || ny >= inH) continue;
          const nRow = ny * inW;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = cx + ox;
            if (nx < 0 || nx >= inW) continue;
            const nIdx = nRow + nx;
            if (anyInkMask[nIdx] !== 0 && visAny[nIdx] === 0) {
              visAny[nIdx] = 1;
              q[tail++] = nIdx;
            }
          }
        }
      }
      const spanW = cMaxX - cMinX + 1;
      const spanH = cMaxY - cMinY + 1;
      // A single curve spanning >62% width AND >45% height inside the box is an inset plot, not a legend!
      if (spanW > inW * 0.62 && spanH > inH * 0.45) {
        hasInsetSpanningCurve = true;
        break;
      }
    }
    if (hasInsetSpanningCurve) continue;

    // Find small dark text-like glyph components & group into horizontal text rows
    interface TextBlob {
      minX: number;
      maxX: number;
      cy: number;
      bw: number;
      bh: number;
    }
    const visDark = new Uint8Array(inN);
    const textBlobs: TextBlob[] = [];
    const wordBars: TextBlob[] = [];
    const maxGlyphH = Math.min(28, Math.max(12, Math.round(inH * 0.45)));
    const maxGlyphW = Math.min(30, Math.max(14, Math.round(inW * 0.35)));

    for (let i = 0; i < inN; i++) {
      if (darkMask[i] === 0 || visDark[i] !== 0) continue;
      let head = 0;
      let tail = 0;
      visDark[i] = 1;
      q[tail++] = i;
      let cMinX = i % inW;
      let cMaxX = cMinX;
      let cMinY = (i - cMinX) / inW;
      let cMaxY = cMinY;
      let area = 0;

      while (head < tail) {
        const cur = q[head++]!;
        area++;
        const cx = cur % inW;
        const cy = (cur - cx) / inW;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = cy + oy;
          if (ny < 0 || ny >= inH) continue;
          const nRow = ny * inW;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = cx + ox;
            if (nx < 0 || nx >= inW) continue;
            const nIdx = nRow + nx;
            if (darkMask[nIdx] !== 0 && visDark[nIdx] === 0) {
              visDark[nIdx] = 1;
              q[tail++] = nIdx;
            }
          }
        }
      }

      const cbw = cMaxX - cMinX + 1;
      const cbh = cMaxY - cMinY + 1;
      if (area >= 4 && area <= 360 && cbh >= 4 && cbh <= maxGlyphH && cbw >= 2 && cbw <= maxGlyphW) {
        textBlobs.push({ minX: cMinX, maxX: cMaxX, cy: 0.5 * (cMinY + cMaxY), bw: cbw, bh: cbh });
      } else if (
        area >= 12 &&
        cbh >= 3 &&
        cbh <= maxGlyphH &&
        cbw >= 8 &&
        cbw <= inW * 0.72 &&
        cbw / cbh >= 1.5
      ) {
        // Handles merged word labels or synthetic dark text bars
        wordBars.push({ minX: cMinX, maxX: cMaxX, cy: 0.5 * (cMinY + cMaxY), bw: cbw, bh: cbh });
      }
    }

    // Group textBlobs into horizontal text lines
    textBlobs.sort((a, b) => a.cy - b.cy);
    const textRows: TextBlob[][] = [];
    for (const tb of textBlobs) {
      const lastRow = textRows[textRows.length - 1];
      if (lastRow) {
        const rowCy = lastRow.reduce((s, x) => s + x.cy, 0) / lastRow.length;
        const rowH = Math.max(...lastRow.map((x) => x.bh));
        if (Math.abs(tb.cy - rowCy) <= Math.max(4.5, rowH * 0.5)) {
          lastRow.push(tb);
          continue;
        }
      }
      textRows.push([tb]);
    }

    // Count genuine horizontal text rows (>= 3 closely-spaced glyph blobs in a horizontal line)
    let validTextRowCount = 0;
    let totalRowGlyphs = 0;
    for (const row of textRows) {
      if (row.length < 3) continue;
      row.sort((a, b) => a.minX - b.minX);
      let maxRun = 1;
      let curRun = 1;
      for (let k = 1; k < row.length; k++) {
        const gap = row[k]!.minX - row[k - 1]!.maxX;
        const maxGap = Math.max(12, Math.max(row[k]!.bh, row[k - 1]!.bh) * 1.45);
        if (gap <= maxGap) {
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 1;
        }
      }
      if (maxRun >= 3) {
        validTextRowCount++;
        totalRowGlyphs += maxRun;
      }
    }

    // Check quadrant placement (legends overwhelmingly sit tucked into one corner/quadrant of plotBox)
    const centerX = (l + r) * 0.5;
    const centerY = (t + b) * 0.5;
    const nearLeft = l <= roiW * 0.12;
    const nearRight = r >= roiW * 0.88;
    const nearTop = t <= roiH * 0.12;
    const nearBot = b >= roiH * 0.88;
    const sitsInQuadrant =
      ((nearLeft || centerX < roiW * 0.45) || (nearRight || centerX > roiW * 0.55)) &&
      ((nearTop || centerY < roiH * 0.45) || (nearBot || centerY > roiH * 0.55));

    const hasStrongText = validTextRowCount >= 1 && totalRowGlyphs >= 4;
    const hasWordBarRows = wordBars.length >= 2 && darkPx >= 24 && sitsInQuadrant;

    if (!hasStrongText && !hasWordBarRows) continue;

    const score =
      top3Mean * 2.0 +
      (strongSides === 4 ? 0.4 : 0) +
      Math.min(1.2, validTextRowCount * 0.25) +
      (sitsInQuadrant ? 0.2 : 0);

    valid.push({
      rect: {
        x: x0 + l,
        y: y0 + t,
        width: bw + 1,
        height: bh + 1,
      },
      score,
    });
  }

  if (valid.length === 0) return saveLegendCache([]);

  // Deduplicate overlapping boxes (keep highest-scoring clean enclosing legend frame)
  valid.sort((a, b) => b.score - a.score);
  const kept: RectPx[] = [];
  for (const cand of valid) {
    const cr = cand.rect;
    const cArea = cr.width * cr.height;
    const overlaps = kept.some((kr) => {
      const ox0 = Math.max(cr.x, kr.x);
      const oy0 = Math.max(cr.y, kr.y);
      const ox1 = Math.min(cr.x + cr.width, kr.x + kr.width);
      const oy1 = Math.min(cr.y + cr.height, kr.y + kr.height);
      if (ox1 <= ox0 || oy1 <= oy0) return false;
      const inter = (ox1 - ox0) * (oy1 - oy0);
      return inter / Math.max(1, Math.min(cArea, kr.width * kr.height)) > 0.3;
    });
    if (!overlaps) {
      kept.push(cr);
      if (kept.length >= 3) break;
    }
  }

  return saveLegendCache(kept);
}

/** Estimate periodic spacing via 1D RANSAC / pairwise gap voting */
function estimatePeriodicSpacing(positions: number[], minSpan: number): number | undefined {
  if (positions.length < 2) return undefined;
  const sorted = positions.slice().sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i]! - sorted[i - 1]!;
    if (d >= minSpan) diffs.push(d);
  }
  if (diffs.length === 0) return undefined;

  let bestSpacing = diffs[0]!;
  let bestScore = -1;

  for (const cand of diffs) {
    // Also test half-period in case one grid line was completely hidden behind a legend
    for (const step of [cand, cand * 0.5]) {
      if (step < minSpan) continue;
      let score = 0;
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          const ratio = (sorted[j]! - sorted[i]!) / step;
          const err = Math.abs(ratio - Math.round(ratio)) * step;
          if (err <= 2.5) score++;
        }
      }
      if (score > bestScore || (score === bestScore && step > bestSpacing)) {
        bestScore = score;
        bestSpacing = step;
      }
    }
  }

  // Refine spacing using inlier adjacent gaps
  const inliers = diffs.filter(
    (d) => Math.abs(d / bestSpacing - Math.round(d / bestSpacing)) * bestSpacing <= 2.5,
  );
  if (inliers.length > 0) {
    let sumStep = 0;
    let sumMult = 0;
    for (const d of inliers) {
      const m = Math.max(1, Math.round(d / bestSpacing));
      sumStep += d;
      sumMult += m;
    }
    return sumStep / sumMult;
  }
  return bestSpacing;
}

/**
 * Detect vertical, horizontal, and slightly-tilted grid lines (even when partially occluded
 * by legends!) and remove them via curve-preserving directional inpainting.
 */
export function removeGridSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxTiltDeg = 2.5,
  plotBox?: RectPx,
): GridRemovalResult {
  const out = new Uint8ClampedArray(rgba);
  if (width < 16 || height < 16) {
    return {
      cleanedRgba: out.buffer,
      width,
      height,
      detectedAngleDeg: 0,
      removedPixelCount: 0,
    };
  }

  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(bgRgb);

  const detectedBox = plotBox ?? detectPlotBoxSync(rgba, width, height)?.rect;
  const roiX0 = Math.max(2, Math.floor(detectedBox ? detectedBox.x + 3 : 2));
  const roiY0 = Math.max(2, Math.floor(detectedBox ? detectedBox.y + 3 : 2));
  const roiX1 = Math.min(
    width - 3,
    Math.ceil(detectedBox ? detectedBox.x + detectedBox.width - 3 : width - 3),
  );
  const roiY1 = Math.min(
    height - 3,
    Math.ceil(detectedBox ? detectedBox.y + detectedBox.height - 3 : height - 3),
  );
  const roiW = roiX1 - roiX0 + 1;
  const roiH = roiY1 - roiY0 + 1;

  if (roiW < 12 || roiH < 12) {
    return {
      cleanedRgba: out.buffer,
      width,
      height,
      detectedAngleDeg: 0,
      removedPixelCount: 0,
    };
  }

  // Precompute per-pixel Delta-E from background inside ROI (zero-alloc scalar Lab)
  const bgDist = new Float32Array(width * height);
  const bgL = bgLab.L;
  const bgA = bgLab.a;
  const bgB = bgLab.b;
  for (let y = Math.max(0, roiY0 - 3); y <= Math.min(height - 1, roiY1 + 3); y++) {
    const row = y * width;
    for (let x = Math.max(0, roiX0 - 3); x <= Math.min(width - 1, roiX1 + 3); x++) {
      const off = (row + x) * 4;
      rgbBytesToLabInto(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!, _gridLabP, 0);
      const dL = _gridLabP[0]! - bgL;
      const da = _gridLabP[1]! - bgA;
      const db = _gridLabP[2]! - bgB;
      bgDist[row + x] = Math.sqrt(dL * dL + da * da + db * db);
    }
  }

  // Thin vertical and thin horizontal candidate maps (excludes thick solid shapes & legend interiors)
  const thinV = new Uint8Array(width * height);
  const thinH = new Uint8Array(width * height);
  const gridMinDe = 5;

  for (let y = roiY0; y <= roiY1; y++) {
    const row = y * width;
    for (let x = roiX0; x <= roiX1; x++) {
      const d = bgDist[row + x]!;
      if (d < gridMinDe) continue;

      // Thin vertical candidate: differs from background, flanked by near-background at +-2..3 px horizontally
      const leftBg = Math.min(bgDist[row + x - 2]!, bgDist[row + x - 3]!);
      const rightBg = Math.min(bgDist[row + x + 2]!, bgDist[row + x + 3]!);
      if (leftBg < d * 0.65 && rightBg < d * 0.65) {
        thinV[row + x] = 1;
      }

      // Thin horizontal candidate: flanked by near-background at +-2..3 px vertically
      const upBg = Math.min(
        bgDist[(y - 2) * width + x]!,
        bgDist[(y - 3) * width + x]!,
      );
      const dnBg = Math.min(
        bgDist[(y + 2) * width + x]!,
        bgDist[(y + 3) * width + x]!,
      );
      if (upBg < d * 0.65 && dnBg < d * 0.65) {
        thinH[row + x] = 1;
      }
    }
  }

  // Step 1: Tilt angle search by maximizing squared projection energy
  const projectScoreForAngle = (angleDeg: number): {
    energy: number;
    projX: Float64Array;
    projY: Float64Array;
  } => {
    const tanA = Math.tan((angleDeg * Math.PI) / 180);
    const projX = new Float64Array(roiW);
    const projY = new Float64Array(roiH);
    const cy = 0.5 * (roiY0 + roiY1);
    const cx = 0.5 * (roiX0 + roiX1);

    for (let y = roiY0; y <= roiY1; y++) {
      const row = y * width;
      const shiftX = (y - cy) * tanA;
      for (let x = roiX0; x <= roiX1; x++) {
        if (thinV[row + x]! !== 0) {
          const u = Math.round(x - shiftX - roiX0);
          if (u >= 0 && u < roiW) projX[u] = projX[u]! + 1;
        }
        if (thinH[row + x]! !== 0) {
          const v = Math.round(y + (x - cx) * tanA - roiY0);
          if (v >= 0 && v < roiH) projY[v] = projY[v]! + 1;
        }
      }
    }

    let energy = 0;
    for (let i = 0; i < roiW; i++) energy += projX[i]! * projX[i]!;
    for (let i = 0; i < roiH; i++) energy += projY[i]! * projY[i]!;
    return { energy, projX, projY };
  };

  let bestAngle = 0;
  let bestProj = projectScoreForAngle(0);

  if (maxTiltDeg > 0.05) {
    const limit = Math.min(10, Math.abs(maxTiltDeg));
    // Coarse sweep (0.25 deg)
    for (let ang = -limit; ang <= limit + 1e-6; ang += 0.25) {
      if (Math.abs(ang) < 1e-6) continue;
      const res = projectScoreForAngle(ang);
      if (res.energy > bestProj.energy * 1.03) {
        bestProj = res;
        bestAngle = ang;
      }
    }
    // Fine sweep around bestAngle (0.05 deg)
    const centerAng = bestAngle;
    for (let ang = centerAng - 0.25; ang <= centerAng + 0.25 + 1e-6; ang += 0.05) {
      if (Math.abs(ang) > limit + 1e-6) continue;
      const res = projectScoreForAngle(ang);
      if (res.energy > bestProj.energy) {
        bestProj = res;
        bestAngle = ang;
      }
    }
  }

  // Step 2: Detect direct grid line positions + infer legend-occluded periodic lines!
  const detectLines = (
    proj: Float64Array,
    spanLen: number,
  ): { lines: number[]; spacing: number | undefined } => {
    // 3-tap sum captures 2-px thick or slightly anti-aliased grid lines cleanly
    const agg = new Float64Array(proj.length);
    for (let i = 0; i < proj.length; i++) {
      agg[i] =
        (i > 0 ? proj[i - 1]! : 0) +
        proj[i]! +
        (i + 1 < proj.length ? proj[i + 1]! : 0);
    }

    // Low 22% direct threshold catches grid lines even when a legend covers 40-50% of their span
    const directThresh = Math.max(8, spanLen * 0.22);
    const directLines: number[] = [];
    const minLineSep = 8;

    const cands: Array<{ idx: number; val: number }> = [];
    for (let i = 2; i < proj.length - 2; i++) {
      const v = agg[i]!;
      if (v >= directThresh && v >= agg[i - 1]! && v >= agg[i + 1]!) {
        cands.push({ idx: i, val: v });
      }
    }
    cands.sort((a, b) => b.val - a.val);
    for (const c of cands) {
      if (directLines.every((p) => Math.abs(p - c.idx) >= minLineSep)) {
        directLines.push(c.idx);
      }
    }
    directLines.sort((a, b) => a - b);

    const spacing = estimatePeriodicSpacing(directLines, Math.max(10, minLineSep));

    // Periodic recovery pass: recover any line on the regular grid lattice whose span
    // was heavily occluded by a legend box (so its score was 10%-22% of spanLen)
    if (spacing !== undefined && directLines.length >= 2) {
      const recoveredThresh = Math.max(5, spanLen * 0.1);
      const anchor = directLines[0]!;
      const kMin = Math.floor(-anchor / spacing);
      const kMax = Math.ceil((proj.length - 1 - anchor) / spacing);

      for (let k = kMin; k <= kMax; k++) {
        const pred = Math.round(anchor + k * spacing);
        if (pred < 3 || pred >= proj.length - 3) continue;
        if (directLines.some((p) => Math.abs(p - pred) < minLineSep * 0.7)) continue;

        let localBest = pred;
        let localMax = 0;
        for (let off = -2; off <= 2; off++) {
          const idx = pred + off;
          if (idx >= 1 && idx < proj.length - 1 && agg[idx]! > localMax) {
            localMax = agg[idx]!;
            localBest = idx;
          }
        }
        if (localMax >= recoveredThresh) {
          directLines.push(localBest);
        }
      }
      directLines.sort((a, b) => a - b);
    }

    return { lines: directLines, spacing };
  };

  const vDetected = detectLines(bestProj.projX, roiH);
  const hDetected = detectLines(bestProj.projY, roiW);

  // Step 3: Estimate characteristic grid-line RGB color from detected grid pixels
  const tanA = Math.tan((bestAngle * Math.PI) / 180);
  const cy = 0.5 * (roiY0 + roiY1);
  const cx = 0.5 * (roiX0 + roiX1);

  const isVGrid = new Uint8Array(width * height);
  const isHGrid = new Uint8Array(width * height);

  const sampleGridR: number[] = [];
  const sampleGridG: number[] = [];
  const sampleGridB: number[] = [];

  for (const u of vDetected.lines) {
    for (let y = roiY0; y <= roiY1; y++) {
      const xCenter = Math.round(roiX0 + u + (y - cy) * tanA);
      for (let dx = -1; dx <= 1; dx++) {
        const x = xCenter + dx;
        if (x < roiX0 || x > roiX1) continue;
        const idx = y * width + x;
        if (bgDist[idx]! >= gridMinDe) {
          isVGrid[idx] = 1;
          if (thinV[idx]! !== 0 && sampleGridR.length < 4000) {
            const off = idx * 4;
            sampleGridR.push(rgba[off]!);
            sampleGridG.push(rgba[off + 1]!);
            sampleGridB.push(rgba[off + 2]!);
          }
        }
      }
    }
  }

  for (const v of hDetected.lines) {
    for (let x = roiX0; x <= roiX1; x++) {
      const yCenter = Math.round(roiY0 + v - (x - cx) * tanA);
      for (let dy = -1; dy <= 1; dy++) {
        const y = yCenter + dy;
        if (y < roiY0 || y > roiY1) continue;
        const idx = y * width + x;
        if (bgDist[idx]! >= gridMinDe) {
          isHGrid[idx] = 1;
          if (thinH[idx]! !== 0 && sampleGridR.length < 8000) {
            const off = idx * 4;
            sampleGridR.push(rgba[off]!);
            sampleGridG.push(rgba[off + 1]!);
            sampleGridB.push(rgba[off + 2]!);
          }
        }
      }
    }
  }

  // Median grid color (protects high-contrast dark/chromatic curves & legend text from erasure!)
  const medianInt = (arr: number[], fallback: number): number => {
    if (arr.length === 0) return fallback;
    arr.sort((a, b) => a - b);
    return arr[arr.length >> 1]!;
  };
  const gridRgb = {
    r: medianInt(sampleGridR, 210),
    g: medianInt(sampleGridG, 210),
    b: medianInt(sampleGridB, 210),
  };
  const gridLab = rgbToLab(gridRgb);
  const gridBgDe = Math.hypot(
    gridLab.L - bgLab.L,
    gridLab.a - bgLab.a,
    gridLab.b - bgLab.b,
  );

  // Step 4: Curve-Preserving Directional Inpainting
  let removedPixelCount = 0;

  for (let y = roiY0; y <= roiY1; y++) {
    const row = y * width;
    for (let x = roiX0; x <= roiX1; x++) {
      const idx = row + x;
      const inV = isVGrid[idx]! !== 0;
      const inH = isHGrid[idx]! !== 0;
      if (!inV && !inH) continue;

      const off = idx * 4;
      const pr = rgba[off]!;
      const pg = rgba[off + 1]!;
      const pb = rgba[off + 2]!;
      rgbBytesToLabInto(pr, pg, pb, _gridLabP, 0);
      const pL = _gridLabP[0]!;
      const pA = _gridLabP[1]!;
      const pB = _gridLabP[2]!;
      const distToGrid = Math.hypot(pL - gridLab.L, pA - gridLab.a, pB - gridLab.b);

      // Select orthogonal flanking neighbor coordinates (or diagonal at H+V intersections)
      let xA = x;
      let yA = y;
      let xB = x;
      let yB = y;

      if (inV && !inH) {
        xA = Math.max(0, x - 2);
        xB = Math.min(width - 1, x + 2);
      } else if (inH && !inV) {
        yA = Math.max(0, y - 2);
        yB = Math.min(height - 1, y + 2);
      } else {
        // Intersection of horizontal and vertical grid lines: use diagonal flanks
        xA = Math.max(0, x - 2);
        yA = Math.max(0, y - 2);
        xB = Math.min(width - 1, x + 2);
        yB = Math.min(height - 1, y + 2);
      }

      const offA = (yA * width + xA) * 4;
      const offB = (yB * width + xB) * 4;
      const deA = bgDist[yA * width + xA]!;
      const deB = bgDist[yB * width + xB]!;

      // Case 1: Both flanks are near background -> clean grid pixel, inpaint from flanks
      if (deA < 10 && deB < 10) {
        // Guard against erasing an isolated high-contrast chromatic/dark dot sitting on the grid
        if (distToGrid > Math.max(22, gridBgDe * 0.9) && bgDist[idx]! > gridBgDe + 18) {
          continue;
        }
        out[off] = Math.round(0.5 * (rgba[offA]! + rgba[offB]!));
        out[off + 1] = Math.round(0.5 * (rgba[offA + 1]! + rgba[offB + 1]!));
        out[off + 2] = Math.round(0.5 * (rgba[offA + 2]! + rgba[offB + 2]!));
        removedPixelCount++;
        continue;
      }

      // Case 2: Both flanks are strong curve ink of similar color -> curve crosses grid!
      rgbBytesToLabInto(rgba[offA]!, rgba[offA + 1]!, rgba[offA + 2]!, _gridLabA, 0);
      rgbBytesToLabInto(rgba[offB]!, rgba[offB + 1]!, rgba[offB + 2]!, _gridLabB, 0);
      const aL = _gridLabA[0]!;
      const aA = _gridLabA[1]!;
      const aB = _gridLabA[2]!;
      const bL = _gridLabB[0]!;
      const bA = _gridLabB[1]!;
      const bB = _gridLabB[2]!;
      const flankDiff = Math.hypot(aL - bL, aA - bA, aB - bB);
      if (deA >= 12 && deB >= 12 && flankDiff < 25) {
        // If current pixel is closer to grid color than curve color, restore curve color smoothly
        const distToCurve = Math.hypot(
          pL - 0.5 * (aL + bL),
          pA - 0.5 * (aA + bA),
          pB - 0.5 * (aB + bB),
        );
        if (distToGrid < distToCurve) {
          out[off] = Math.round(0.5 * (rgba[offA]! + rgba[offB]!));
          out[off + 1] = Math.round(0.5 * (rgba[offA + 1]! + rgba[offB + 1]!));
          out[off + 2] = Math.round(0.5 * (rgba[offA + 2]! + rgba[offB + 2]!));
          removedPixelCount++;
        }
        continue;
      }

      // Case 3: One flank is background and pixel closely matches grid color (not legend text/border)
      if ((deA < 10 || deB < 10) && distToGrid < Math.max(12, gridBgDe * 0.45)) {
        const bgOff = deA < deB ? offA : offB;
        out[off] = rgba[bgOff]!;
        out[off + 1] = rgba[bgOff + 1]!;
        out[off + 2] = rgba[bgOff + 2]!;
        removedPixelCount++;
      }
    }
  }

  return {
    cleanedRgba: out.buffer,
    width,
    height,
    detectedAngleDeg: bestAngle,
    xSpacingPx: vDetected.spacing,
    ySpacingPx: hDetected.spacing,
    removedPixelCount,
  };
}

/**
 * Post-extraction QA audit checking whether digitized points sit on foreground ink,
 * flagging sudden vertical jumps over empty paper, and locating uncovered ink segments.
 */
export function runInkCheckSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  points: Array<{ id: string; px: number; py: number }>,
  colorFilter: ColorFilterConfig,
  plotBox?: RectPx,
): InkCheckReport {
  const total = width * height;
  if (total === 0) {
    return {
      inkExplainedRatio: 1,
      offInkPointIds: [],
      jumpPointIds: [],
      unexplainedRegions: [],
      warnings: [],
    };
  }

  const compiled = compileColorFilter(colorFilter);
  const x0 = Math.max(0, Math.floor(plotBox ? plotBox.x : 0));
  const y0 = Math.max(0, Math.floor(plotBox ? plotBox.y : 0));
  const x1 = Math.min(
    width - 1,
    Math.ceil(plotBox ? plotBox.x + plotBox.width : width - 1),
  );
  const y1 = Math.min(
    height - 1,
    Math.ceil(plotBox ? plotBox.y + plotBox.height : height - 1),
  );

  const fgMask = new Uint8Array(total);
  let totalInk = 0;
  const binDec = compiled._binDecision;

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      const off = idx * 4;
      const r = rgba[off]!;
      const g = rgba[off + 1]!;
      const b = rgba[off + 2]!;
      const a = rgba[off + 3]!;
      if (a === 255) {
        const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        if (binDec[bin] === 1) continue;
      }
      if (classifyCompiledPixel(r, g, b, a, compiled) >= 0) {
        fgMask[idx] = 1;
        totalInk++;
      }
    }
  }

  // 1. Check each digitized point sits within 3 px of foreground ink
  const offInkPointIds: string[] = [];
  for (const pt of points) {
    const px = Math.round(pt.px);
    const py = Math.round(pt.py);
    let onInk = false;
    for (let dy = -3; dy <= 3 && !onInk; dy++) {
      const ny = py + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -3; dx <= 3; dx++) {
        const nx = px + dx;
        if (nx < 0 || nx >= width) continue;
        if (fgMask[ny * width + nx]! !== 0) {
          onInk = true;
          break;
        }
      }
    }
    if (!onInk) offInkPointIds.push(pt.id);
  }

  // 2. Check sudden vertical jumps over empty white space
  const jumpPointIds: string[] = [];
  const boxH = Math.max(1, y1 - y0);
  const jumpThreshY = Math.max(25, boxH * 0.16);
  const sortedPts = points.slice().sort((a, b) => a.px - b.px);

  for (let i = 1; i < sortedPts.length; i++) {
    const prev = sortedPts[i - 1]!;
    const curr = sortedPts[i]!;
    const dy = Math.abs(curr.py - prev.py);
    const dx = Math.abs(curr.px - prev.px);
    if (dy > jumpThreshY && dx < dy * 1.5) {
      // Sample line segment between prev and curr
      const steps = Math.max(8, Math.ceil(Math.hypot(dx, dy)));
      let inkHits = 0;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const sx = Math.round(prev.px + t * (curr.px - prev.px));
        const sy = Math.round(prev.py + t * (curr.py - prev.py));
        let near = false;
        for (let oy = -2; oy <= 2 && !near; oy++) {
          const ny = sy + oy;
          if (ny < 0 || ny >= height) continue;
          for (let ox = -2; ox <= 2; ox++) {
            const nx = sx + ox;
            if (nx < 0 || nx >= width) continue;
            if (fgMask[ny * width + nx]! !== 0) {
              near = true;
              break;
            }
          }
        }
        if (near) inkHits++;
      }
      if (inkHits / (steps - 1) < 0.25) {
        jumpPointIds.push(curr.id);
      }
    }
  }

  // 3. Rasterize dilated point coverage & connect adjacent nearby points
  const covered = new Uint8Array(total);
  const coverRadius = 6;
  const coverR2 = coverRadius * coverRadius;

  const stampDisc = (cx: number, cy: number): void => {
    const lx0 = Math.max(x0, Math.floor(cx - coverRadius));
    const lx1 = Math.min(x1, Math.ceil(cx + coverRadius));
    const ly0 = Math.max(y0, Math.floor(cy - coverRadius));
    const ly1 = Math.min(y1, Math.ceil(cy + coverRadius));
    for (let y = ly0; y <= ly1; y++) {
      const row = y * width;
      const dy = y + 0.5 - cy;
      for (let x = lx0; x <= lx1; x++) {
        const dx = x + 0.5 - cx;
        if (dx * dx + dy * dy <= coverR2) {
          covered[row + x] = 1;
        }
      }
    }
  };

  for (let i = 0; i < sortedPts.length; i++) {
    const p = sortedPts[i]!;
    stampDisc(p.px, p.py);
    if (i > 0) {
      const prev = sortedPts[i - 1]!;
      const dist = Math.hypot(p.px - prev.px, p.py - prev.py);
      if (dist <= 35 && dist > 3) {
        const steps = Math.ceil(dist / 3);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          stampDisc(prev.px + t * (p.px - prev.px), prev.py + t * (p.py - prev.py));
        }
      }
    }
  }

  let explainedInk = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      if (fgMask[idx]! !== 0 && covered[idx]! !== 0) {
        explainedInk++;
      }
    }
  }

  const inkExplainedRatio = totalInk > 0 ? explainedInk / totalInk : 1;

  // 4. Connected components of unexplained foreground ink
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const regions: Array<{ rect: RectPx; area: number }> = [];

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const start = row + x;
      if (fgMask[start]! === 0 || covered[start]! !== 0 || visited[start]! !== 0) {
        continue;
      }
      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++]!;
        area++;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < x0 || nx > x1) continue;
            const nIdx = ny * width + nx;
            if (fgMask[nIdx]! !== 0 && covered[nIdx]! === 0 && visited[nIdx]! === 0) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      if (area >= 16) {
        regions.push({
          rect: {
            x: minX,
            y: minY,
            width: maxX - minX + 1,
            height: maxY - minY + 1,
          },
          area,
        });
      }
    }
  }

  regions.sort((a, b) => b.area - a.area);
  const unexplainedRegions = regions.slice(0, 10).map((r) => r.rect);

  const warnings: string[] = [];
  if (offInkPointIds.length > 0) {
    warnings.push(
      `${offInkPointIds.length} extracted point(s) do not sit on matching foreground ink.`,
    );
  }
  if (jumpPointIds.length > 0) {
    warnings.push(
      `${jumpPointIds.length} abrupt vertical jump(s) detected across empty background.`,
    );
  }
  if (totalInk > 20 && inkExplainedRatio < 0.75) {
    warnings.push(
      `Only ${(inkExplainedRatio * 100).toFixed(0)}% of matched curve ink is covered (${unexplainedRegions.length} uncovered region(s)).`,
    );
  }

  return {
    inkExplainedRatio,
    offInkPointIds,
    jumpPointIds,
    unexplainedRegions,
    warnings,
  };
}
