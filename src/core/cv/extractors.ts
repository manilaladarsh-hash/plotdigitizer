/**
 * Unified Perceptual Extraction Engine (`runExtractionSync`)
 * Implements all 13 ExtractionAlgorithm variants with optional user ROI mask
 * and calibrated `plotBoxPolygon` clipping:
 * - averaging-window, x-step, y-step, x-step-interp (true non-uniform PCHIP/CubicSpline),
 *   custom-independents, blob-markers, marker-finder, template-matcher (SAT NCC + NMS +
 *   3x3 parabolic sub-pixel peak), skeleton-ridge, area-fill (CIELAB + Porter-Duff alpha),
 *   bar-smart (Sobel sub-pixel tip + grouped/stacked), pie-wedges, radar-vertices.
 */

import type {
  AxisSystem,
  ExtractionParams,
  PixelPoint,
} from '../../types/domain.ts';
import type { ExtractedCandidatePoint } from '../../types/worker.ts';
import { projectDataToPixel, projectPixelToData } from './axisProjection.ts';
import {
  compileColorFilter,
  estimateBackgroundRgb,
  matchesCompiledFilter,
  rgbBytesToLabTuple,
  rgbToLab,
} from './colorSpace.ts';
import {
  applyPolygonMask,
  createMask,
  hasActiveMaskPixels,
  offsetPolygon,
} from './maskOps.ts';
import { traceSkeletonCurves } from './skeletonTracer.ts';

interface SegmentedField {
  fgMask: Uint8Array;
  weights: Float32Array;
  distances: Float32Array;
  matchedPixelCount: number;
  roiClipMask: Uint8Array | null;
}

/** Build foreground binary mask + continuous color confidence weights with ROI & plot-box clipping */
function segmentForeground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  userMask: Uint8Array | null,
  params: ExtractionParams,
  plotBoxPolygon?: PixelPoint[],
): SegmentedField {
  const total = width * height;
  const fgMask = new Uint8Array(total);
  const weights = new Float32Array(total);
  const distances = new Float32Array(total);

  const hasUserMask = hasActiveMaskPixels(userMask) && userMask!.length === total;

  let plotMask: Uint8Array | null = null;
  if (params.clipToPlotBox && plotBoxPolygon && plotBoxPolygon.length >= 3) {
    plotMask = createMask(width, height);
    const poly =
      params.plotBoxMarginPx !== 0
        ? offsetPolygon(plotBoxPolygon, params.plotBoxMarginPx)
        : plotBoxPolygon;
    applyPolygonMask(plotMask, width, height, poly, false);
  }

  let roiClipMask: Uint8Array | null = null;
  if (hasUserMask && plotMask) {
    roiClipMask = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      roiClipMask[i] = userMask![i]! !== 0 && plotMask[i]! !== 0 ? 1 : 0;
    }
  } else if (hasUserMask) {
    roiClipMask = userMask;
  } else if (plotMask) {
    roiClipMask = plotMask;
  }

  const compiled = compileColorFilter(params.colorFilter);
  const thresh = Math.max(1, params.colorFilter.threshold);
  let matchedPixelCount = 0;

  for (let i = 0; i < total; i++) {
    if (roiClipMask && roiClipMask[i]! === 0) continue;
    const off = i * 4;
    const { match, distance } = matchesCompiledFilter(
      rgba[off]!,
      rgba[off + 1]!,
      rgba[off + 2]!,
      rgba[off + 3]!,
      compiled,
    );
    distances[i] = distance;
    if (match) {
      fgMask[i] = 1;
      matchedPixelCount++;
      if (params.colorFilter.mode === 'foreground') {
        const ratio = distance / thresh;
        weights[i] = Math.max(0.15, Math.exp(-0.75 * ratio * ratio));
      } else {
        weights[i] = Math.min(1, 0.35 + (distance - thresh) / Math.max(20, thresh));
      }
    }
  }

  return { fgMask, weights, distances, matchedPixelCount, roiClipMask };
}

/* ============================================================================
 * Non-Uniform Curve Interpolation (Linear, Fritsch-Carlson PCHIP, Natural Cubic Spline)
 * Fixes WPD's uniform-knot h=1 bug and includes exact right endpoint x[n-1]!
 * ============================================================================ */

function evalNonUniformCurve(
  xs: number[],
  ys: number[],
  queries: number[],
  method: 'pchip' | 'cubic-spline' | 'linear',
): Array<{ x: number; y: number }> {
  const n = xs.length;
  if (n === 0 || queries.length === 0) return [];
  if (n === 1) {
    return queries
      .filter((q) => Math.abs(q - xs[0]!) < 1e-9)
      .map((q) => ({ x: q, y: ys[0]! }));
  }

  const xMin = xs[0]!;
  const xMax = xs[n - 1]!;

  // Compute interval widths h[i] = xs[i+1] - xs[i] and slopes delta[i]
  const h = new Float64Array(n - 1);
  const delta = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1]! - xs[i]!;
    delta[i] = h[i]! > 1e-12 ? (ys[i + 1]! - ys[i]!) / h[i]! : 0;
  }

  // Binary search bracket idx with xs[idx] <= q <= xs[idx+1] (inclusive right endpoint!)
  const findInterval = (q: number): number => {
    if (q >= xMax) return n - 2;
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid]! <= q) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  if (method === 'linear' || n === 2) {
    const out: Array<{ x: number; y: number }> = [];
    for (const q of queries) {
      if (q < xMin - 1e-9 || q > xMax + 1e-9) continue;
      const clampedQ = Math.max(xMin, Math.min(xMax, q));
      const i = findInterval(clampedQ);
      const t = h[i]! > 1e-12 ? (clampedQ - xs[i]!) / h[i]! : 0;
      out.push({ x: q, y: ys[i]! + t * (ys[i + 1]! - ys[i]!) });
    }
    return out;
  }

  if (method === 'pchip') {
    // Fritsch-Carlson monotone piecewise cubic Hermite derivatives
    const m = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const dPrev = delta[i - 1]!;
      const dCurr = delta[i]!;
      if (dPrev * dCurr <= 0) {
        m[i] = 0;
      } else {
        const w1 = 2 * h[i]! + h[i - 1]!;
        const w2 = h[i]! + 2 * h[i - 1]!;
        m[i] = (w1 + w2) / (w1 / dPrev + w2 / dCurr);
      }
    }
    // Non-centered three-point endpoint derivatives with shape preservation
    let m0 =
      ((2 * h[0]! + h[1]!) * delta[0]! - h[0]! * delta[1]!) / (h[0]! + h[1]!);
    if (Math.sign(m0) !== Math.sign(delta[0]!)) m0 = 0;
    else if (
      Math.sign(delta[0]!) !== Math.sign(delta[1]!) &&
      Math.abs(m0) > 3 * Math.abs(delta[0]!)
    ) {
      m0 = 3 * delta[0]!;
    }
    m[0] = m0;

    let mn =
      ((2 * h[n - 2]! + h[n - 3]!) * delta[n - 2]! -
        h[n - 2]! * delta[n - 3]!) /
      (h[n - 2]! + h[n - 3]!);
    if (Math.sign(mn) !== Math.sign(delta[n - 2]!)) mn = 0;
    else if (
      Math.sign(delta[n - 2]!) !== Math.sign(delta[n - 3]!) &&
      Math.abs(mn) > 3 * Math.abs(delta[n - 2]!)
    ) {
      mn = 3 * delta[n - 2]!;
    }
    m[n - 1] = mn;

    const out: Array<{ x: number; y: number }> = [];
    for (const q of queries) {
      if (q < xMin - 1e-9 || q > xMax + 1e-9) continue;
      const clampedQ = Math.max(xMin, Math.min(xMax, q));
      const i = findInterval(clampedQ);
      const hi = h[i]!;
      const t = hi > 1e-12 ? (clampedQ - xs[i]!) / hi : 0;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      const yVal =
        h00 * ys[i]! + h10 * hi * m[i]! + h01 * ys[i + 1]! + h11 * hi * m[i + 1]!;
      out.push({ x: q, y: yVal });
    }
    return out;
  }

  // True Non-Uniform Natural Cubic Spline via Thomas tridiagonal solver
  const c = new Float64Array(n);
  const alpha = new Float64Array(n);
  const l = new Float64Array(n);
  const mu = new Float64Array(n);
  const z = new Float64Array(n);

  l[0] = 1;
  for (let i = 1; i < n - 1; i++) {
    alpha[i] = 3 * (delta[i]! - delta[i - 1]!);
    l[i] = 2 * (xs[i + 1]! - xs[i - 1]!) - h[i - 1]! * mu[i - 1]!;
    mu[i] = h[i]! / l[i]!;
    z[i] = (alpha[i]! - h[i - 1]! * z[i - 1]!) / l[i]!;
  }
  l[n - 1] = 1;
  for (let j = n - 2; j >= 0; j--) {
    c[j] = z[j]! - mu[j]! * c[j + 1]!;
  }

  const out: Array<{ x: number; y: number }> = [];
  for (const q of queries) {
    if (q < xMin - 1e-9 || q > xMax + 1e-9) continue;
    const clampedQ = Math.max(xMin, Math.min(xMax, q));
    const i = findInterval(clampedQ);
    const hi = h[i]!;
    const dx = clampedQ - xs[i]!;
    const b = delta[i]! - (hi * (c[i + 1]! + 2 * c[i]!)) / 3;
    const d = (c[i + 1]! - c[i]!) / (3 * hi);
    const yVal = ys[i]! + b * dx + c[i]! * dx * dx + d * dx * dx * dx;
    out.push({ x: q, y: yVal });
  }
  return out;
}

/* ============================================================================
 * 1. Averaging Window (intensity/confidence-weighted cluster centroids)
 * ============================================================================ */

function extractAveragingWindow(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
): ExtractedCandidatePoint[] {
  const dxStep = Math.max(1, params.dxPx);
  const dyStep = Math.max(1, params.dyPx);

  interface ColCluster {
    x: number;
    y: number;
    w: number;
    deSum: number;
  }

  const colClusters: ColCluster[] = [];

  for (let x = 0; x < width; x++) {
    let inRun = false;
    let lastY = -1;
    let sumY = 0;
    let sumW = 0;
    let deSum = 0;

    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      if (field.fgMask[idx]! !== 0) {
        const w = field.weights[idx]!;
        if (!inRun) {
          inRun = true;
          sumY = (y + 0.5) * w;
          sumW = w;
          deSum = field.distances[idx]! * w;
          lastY = y;
        } else if (y - lastY <= dyStep) {
          sumY += (y + 0.5) * w;
          sumW += w;
          deSum += field.distances[idx]! * w;
          lastY = y;
        } else {
          colClusters.push({ x: x + 0.5, y: sumY / sumW, w: sumW, deSum });
          sumY = (y + 0.5) * w;
          sumW = w;
          deSum = field.distances[idx]! * w;
          lastY = y;
        }
      }
    }
    if (inRun && sumW > 0) {
      colClusters.push({ x: x + 0.5, y: sumY / sumW, w: sumW, deSum });
    }
  }

  const used = new Uint8Array(colClusters.length);
  const points: ExtractedCandidatePoint[] = [];

  for (let i = 0; i < colClusters.length; i++) {
    if (used[i]! !== 0) continue;
    const seed = colClusters[i]!;
    used[i] = 1;
    let sumX = seed.x * seed.w;
    let sumY = seed.y * seed.w;
    let sumW = seed.w;
    let deSum = seed.deSum;

    for (let j = i + 1; j < colClusters.length; j++) {
      if (used[j]! !== 0) continue;
      const cand = colClusters[j]!;
      if (cand.x - seed.x > dxStep * 2) break;
      if (Math.abs(cand.x - seed.x) <= dxStep && Math.abs(cand.y - seed.y) <= dyStep) {
        used[j] = 1;
        sumX += cand.x * cand.w;
        sumY += cand.y * cand.w;
        sumW += cand.w;
        deSum += cand.deSum;
      }
    }

    points.push({
      px: sumX / sumW,
      py: sumY / sumW,
      origin: 'auto',
      confidenceDeltaE: deSum / sumW,
    });
  }

  return points;
}

/* ============================================================================
 * 2. X-Step & Y-Step (sub-pixel weighted centroids along calibrated or pixel steps)
 * ============================================================================ */

function extractStepAxis(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
  axisSystem: AxisSystem,
  direction: 'x' | 'y',
): ExtractedCandidatePoint[] {
  const points: ExtractedCandidatePoint[] = [];
  const mergeGap = Math.max(2, direction === 'x' ? params.dyPx : params.dxPx);

  if (direction === 'x') {
    const step = Math.max(1, params.dxPx);
    const cols: number[] = [];

    if (
      params.stepUnit === 'data' &&
      params.dxData !== undefined &&
      params.dxData > 0 &&
      params.xMinData !== undefined &&
      params.xMaxData !== undefined &&
      params.xMaxData > params.xMinData
    ) {
      const count = Math.min(2000, Math.floor((params.xMaxData - params.xMinData) / params.dxData) + 1);
      for (let k = 0; k < count; k++) {
        const xv = params.xMinData + k * params.dxData;
        const p = projectDataToPixel(axisSystem, xv, 0);
        if (p && p.px >= 0 && p.px < width) cols.push(p.px);
      }
    } else {
      for (let x = 0; x < width; x += step) {
        cols.push(x + 0.5);
      }
    }

    for (const cx of cols) {
      const ix = Math.max(0, Math.min(width - 1, Math.floor(cx)));
      let inRun = false;
      let lastY = -1;
      let sumX = 0;
      let sumY = 0;
      let sumW = 0;
      let deSum = 0;

      const xLo = Math.max(0, ix - 1);
      const xHi = Math.min(width - 1, ix + 1);

      for (let y = 0; y < height; y++) {
        const row = y * width;
        let rowW = 0;
        let rowX = 0;
        let rowDe = 0;
        for (let x = xLo; x <= xHi; x++) {
          const idx = row + x;
          if (field.fgMask[idx]! !== 0) {
            const w = field.weights[idx]! * (x === ix ? 1.5 : 0.6);
            rowW += w;
            rowX += (x + 0.5) * w;
            rowDe += field.distances[idx]! * w;
          }
        }
        if (rowW > 0) {
          if (!inRun) {
            inRun = true;
            sumX = rowX;
            sumY = (y + 0.5) * rowW;
            sumW = rowW;
            deSum = rowDe;
            lastY = y;
          } else if (y - lastY <= mergeGap) {
            sumX += rowX;
            sumY += (y + 0.5) * rowW;
            sumW += rowW;
            deSum += rowDe;
            lastY = y;
          } else {
            points.push({
              px: sumX / sumW,
              py: sumY / sumW,
              origin: 'auto',
              confidenceDeltaE: deSum / sumW,
            });
            sumX = rowX;
            sumY = (y + 0.5) * rowW;
            sumW = rowW;
            deSum = rowDe;
            lastY = y;
          }
        }
      }
      if (inRun && sumW > 0) {
        points.push({
          px: sumX / sumW,
          py: sumY / sumW,
          origin: 'auto',
          confidenceDeltaE: deSum / sumW,
        });
      }
    }
    return points;
  }

  // Y-Step
  const stepY = Math.max(1, params.dyPx);
  for (let y = 0; y < height; y += stepY) {
    const iy = Math.max(0, Math.min(height - 1, Math.floor(y)));
    const yLo = Math.max(0, iy - 1);
    const yHi = Math.min(height - 1, iy + 1);
    let inRun = false;
    let lastX = -1;
    let sumX = 0;
    let sumY = 0;
    let sumW = 0;
    let deSum = 0;

    for (let x = 0; x < width; x++) {
      let colW = 0;
      let colY = 0;
      let colDe = 0;
      for (let yy = yLo; yy <= yHi; yy++) {
        const idx = yy * width + x;
        if (field.fgMask[idx]! !== 0) {
          const w = field.weights[idx]! * (yy === iy ? 1.5 : 0.6);
          colW += w;
          colY += (yy + 0.5) * w;
          colDe += field.distances[idx]! * w;
        }
      }
      if (colW > 0) {
        if (!inRun) {
          inRun = true;
          sumX = (x + 0.5) * colW;
          sumY = colY;
          sumW = colW;
          deSum = colDe;
          lastX = x;
        } else if (x - lastX <= mergeGap) {
          sumX += (x + 0.5) * colW;
          sumY += colY;
          sumW += colW;
          deSum += colDe;
          lastX = x;
        } else {
          points.push({
            px: sumX / sumW,
            py: sumY / sumW,
            origin: 'auto',
            confidenceDeltaE: deSum / sumW,
          });
          sumX = (x + 0.5) * colW;
          sumY = colY;
          sumW = colW;
          deSum = colDe;
          lastX = x;
        }
      }
    }
    if (inRun && sumW > 0) {
      points.push({
        px: sumX / sumW,
        py: sumY / sumW,
        origin: 'auto',
        confidenceDeltaE: deSum / sumW,
      });
    }
  }
  return points;
}

/* ============================================================================
 * 3. X-Step Interpolated & Custom Independents (tags synthetic rows 'interpolated')
 * ============================================================================ */

function extractXStepInterpolated(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
  axisSystem: AxisSystem,
  customOnly: boolean,
): ExtractedCandidatePoint[] {
  const rawXs: number[] = [];
  const rawYs: number[] = [];

  for (let x = 0; x < width; x++) {
    let sumY = 0;
    let sumW = 0;
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      if (field.fgMask[idx]! !== 0) {
        const w = field.weights[idx]!;
        sumY += (y + 0.5) * w;
        sumW += w;
      }
    }
    if (sumW > 0) {
      rawXs.push(x + 0.5);
      rawYs.push(sumY / sumW);
    }
  }

  if (rawXs.length < 2) {
    return rawXs.map((px, i) => ({
      px,
      py: rawYs[i]!,
      origin: 'interpolated',
    }));
  }

  // Optional boxcar smoothing
  const smoothR = Math.max(0, Math.floor(params.smoothWindow / 2));
  const smoothYs = rawYs.slice();
  if (smoothR > 0) {
    for (let i = 0; i < rawYs.length; i++) {
      const lo = Math.max(0, i - smoothR);
      const hi = Math.min(rawYs.length - 1, i + smoothR);
      let s = 0;
      for (let k = lo; k <= hi; k++) s += rawYs[k]!;
      smoothYs[i] = s / (hi - lo + 1);
    }
  }

  const queries: number[] = [];
  if (customOnly && params.customXValues && params.customXValues.length > 0) {
    const midY = rawYs[rawYs.length >> 1]!;
    const refData = projectPixelToData(axisSystem, rawXs[0]!, midY);
    const refYData = refData?.y ?? 0;
    for (const xv of params.customXValues) {
      const p = projectDataToPixel(axisSystem, xv, refYData);
      if (p) queries.push(p.px);
    }
  } else if (
    params.stepUnit === 'data' &&
    params.dxData !== undefined &&
    params.dxData > 0 &&
    params.xMinData !== undefined &&
    params.xMaxData !== undefined &&
    params.xMaxData > params.xMinData
  ) {
    const midY = rawYs[rawYs.length >> 1]!;
    const refYData = projectPixelToData(axisSystem, rawXs[0]!, midY)?.y ?? 0;
    const count = Math.min(2000, Math.floor((params.xMaxData - params.xMinData) / params.dxData) + 1);
    for (let k = 0; k < count; k++) {
      const xv = params.xMinData + k * params.dxData;
      const p = projectDataToPixel(axisSystem, xv, refYData);
      if (p) queries.push(p.px);
    }
  } else {
    const step = Math.max(1, params.dxPx);
    const xStart = rawXs[0]!;
    const xEnd = rawXs[rawXs.length - 1]!;
    for (let x = xStart; x <= xEnd; x += step) {
      queries.push(x);
    }
    if (queries.length > 0 && xEnd - queries[queries.length - 1]! > 1e-6) {
      queries.push(xEnd);
    }
  }

  const method = params.interpolationMethod ?? 'pchip';
  const evals = evalNonUniformCurve(rawXs, smoothYs, queries, method);
  return evals.map((pt) => ({
    px: pt.x,
    py: pt.y,
    origin: 'interpolated',
  }));
}

/* ============================================================================
 * 4. Blob Markers (8-connected components filtered by area & circularity,
 *    with morphological core extraction for markers with attached error bars)
 * ============================================================================ */

interface CoreTier {
  minC3: number;
  minC5: number;
  expandToC3Nine: boolean;
  maxCutRatio: number;
  minCircFloor: number;
  maxAspect: number;
}

const BLOB_CORE_TIERS: readonly CoreTier[] = [
  { minC3: 9, minC5: 20, expandToC3Nine: true, maxCutRatio: 0.4, minCircFloor: 0, maxAspect: 2.0 },
  { minC3: 9, minC5: 16, expandToC3Nine: false, maxCutRatio: 0.38, minCircFloor: 0, maxAspect: 1.9 },
  { minC3: 8, minC5: 12, expandToC3Nine: false, maxCutRatio: 0.35, minCircFloor: 0.45, maxAspect: 1.9 },
  { minC3: 7, minC5: 9, expandToC3Nine: false, maxCutRatio: 0.3, minCircFloor: 0.55, maxAspect: 1.8 },
];

function extractMarkerCoresFromComponent(
  field: SegmentedField,
  width: number,
  height: number,
  compPixels: number[],
  compState: Uint8Array,
  dilatedFlag: Uint8Array,
  minArea: number,
  maxArea: number,
  minCirc: number,
): ExtractedCandidatePoint[] {
  const area = compPixels.length;
  for (let i = 0; i < area; i++) {
    compState[compPixels[i]!] = 1;
  }

  // Compute local 3x3 and 5x5 foreground neighborhood density within this component
  const c3Arr = new Uint8Array(area);
  const c5Arr = new Uint8Array(area);
  for (let i = 0; i < area; i++) {
    const idx = compPixels[i]!;
    const cx = idx % width;
    const cy = (idx - cx) / width;
    let c3 = 0;
    let c5 = 0;
    const y0 = cy >= 2 ? cy - 2 : 0;
    const y1 = cy + 2 < height ? cy + 2 : height - 1;
    const x0 = cx >= 2 ? cx - 2 : 0;
    const x1 = cx + 2 < width ? cx + 2 : width - 1;
    for (let ny = y0; ny <= y1; ny++) {
      const dyAbs = ny >= cy ? ny - cy : cy - ny;
      const rowOff = ny * width;
      for (let nx = x0; nx <= x1; nx++) {
        if (compState[rowOff + nx]! !== 0) {
          c5++;
          if (dyAbs <= 1 && (nx >= cx ? nx - cx : cx - nx) <= 1) {
            c3++;
          }
        }
      }
    }
    c3Arr[i] = c3;
    c5Arr[i] = c5;
  }

  let extracted: ExtractedCandidatePoint[] = [];

  for (const tier of BLOB_CORE_TIERS) {
    let seedCount = 0;
    for (let i = 0; i < area; i++) {
      if (c3Arr[i]! >= tier.minC3 && c5Arr[i]! >= tier.minC5) {
        compState[compPixels[i]!] = 2;
        seedCount++;
      } else if (tier.expandToC3Nine && c3Arr[i]! === 9 && c5Arr[i]! >= 16) {
        // Eligible 1-step interior ring (excludes 1-3 px whisker stems)
        compState[compPixels[i]!] = 4;
      }
    }

    if (seedCount > 0) {
      const tierCores: ExtractedCandidatePoint[] = [];
      const effMinCirc = Math.max(minCirc, tier.minCircFloor);

      for (let i = 0; i < area; i++) {
        const seedStart = compPixels[i]!;
        if (compState[seedStart]! !== 2) continue;

        // Group eroded core seeds into 8-connected clusters
        const cluster: number[] = [seedStart];
        compState[seedStart] = 3;
        let head = 0;
        while (head < cluster.length) {
          const cur = cluster[head++]!;
          const cx = cur % width;
          const cy = (cur - cx) / width;
          const ny0 = cy > 0 ? cy - 1 : 0;
          const ny1 = cy + 1 < height ? cy + 1 : height - 1;
          const nx0 = cx > 0 ? cx - 1 : 0;
          const nx1 = cx + 1 < width ? cx + 1 : width - 1;
          for (let ny = ny0; ny <= ny1; ny++) {
            const rowOff = ny * width;
            for (let nx = nx0; nx <= nx1; nx++) {
              const nIdx = rowOff + nx;
              if (compState[nIdx]! === 2) {
                compState[nIdx] = 3;
                cluster.push(nIdx);
              }
            }
          }
        }

        // For strict 5x5-eroded tier, expand 1 px into eligible c3===9 && c5>=16 interior pixels
        let coreBase = cluster;
        if (tier.expandToC3Nine) {
          const expanded = cluster.slice();
          for (let k = 0; k < cluster.length; k++) {
            const cur = cluster[k]!;
            const cx = cur % width;
            const cy = (cur - cx) / width;
            const ny0 = cy > 0 ? cy - 1 : 0;
            const ny1 = cy + 1 < height ? cy + 1 : height - 1;
            const nx0 = cx > 0 ? cx - 1 : 0;
            const nx1 = cx + 1 < width ? cx + 1 : width - 1;
            for (let ny = ny0; ny <= ny1; ny++) {
              const rowOff = ny * width;
              for (let nx = nx0; nx <= nx1; nx++) {
                const nIdx = rowOff + nx;
                if (compState[nIdx]! === 4) {
                  compState[nIdx] = 3;
                  expanded.push(nIdx);
                }
              }
            }
          }
          coreBase = expanded;
        }

        // Compactness check on eroded core rejects thin X-crossings of thick curves
        let sMinX = width;
        let sMaxX = -1;
        let sMinY = height;
        let sMaxY = -1;
        for (let k = 0; k < coreBase.length; k++) {
          const p = coreBase[k]!;
          const px = p % width;
          const py = (p - px) / width;
          if (px < sMinX) sMinX = px;
          if (px > sMaxX) sMaxX = px;
          if (py < sMinY) sMinY = py;
          if (py > sMaxY) sMaxY = py;
        }
        const seedFill =
          coreBase.length / Math.max(1, (sMaxX - sMinX + 1) * (sMaxY - sMinY + 1));
        if (seedFill < 0.48) continue;

        // Dilate core by 1 px (8-connected) within fgMask to recover unbiased marker body
        const dilatedPixels: number[] = [];
        for (let k = 0; k < coreBase.length; k++) {
          const cur = coreBase[k]!;
          const cx = cur % width;
          const cy = (cur - cx) / width;
          const ny0 = cy > 0 ? cy - 1 : 0;
          const ny1 = cy + 1 < height ? cy + 1 : height - 1;
          const nx0 = cx > 0 ? cx - 1 : 0;
          const nx1 = cx + 1 < width ? cx + 1 : width - 1;
          for (let ny = ny0; ny <= ny1; ny++) {
            const rowOff = ny * width;
            for (let nx = nx0; nx <= nx1; nx++) {
              const nIdx = rowOff + nx;
              if (compState[nIdx]! !== 0 && dilatedFlag[nIdx]! === 0) {
                dilatedFlag[nIdx] = 1;
                dilatedPixels.push(nIdx);
              }
            }
          }
        }

        const coreArea = dilatedPixels.length;
        if (coreArea >= minArea && coreArea <= maxArea) {
          let sumX = 0;
          let sumY = 0;
          let sumW = 0;
          let deSum = 0;
          let cMinX = width;
          let cMaxX = -1;
          let cMinY = height;
          let cMaxY = -1;
          let boundaryEdges = 0;
          let cutEdges = 0;

          for (let k = 0; k < coreArea; k++) {
            const p = dilatedPixels[k]!;
            const px = p % width;
            const py = (p - px) / width;
            const w = field.weights[p]!;
            sumX += (px + 0.5) * w;
            sumY += (py + 0.5) * w;
            sumW += w;
            deSum += field.distances[p]! * w;
            if (px < cMinX) cMinX = px;
            if (px > cMaxX) cMaxX = px;
            if (py < cMinY) cMinY = py;
            if (py > cMaxY) cMaxY = py;

            if (px === 0 || dilatedFlag[p - 1]! === 0) {
              boundaryEdges++;
              if (px > 0 && compState[p - 1]! !== 0) cutEdges++;
            }
            if (px === width - 1 || dilatedFlag[p + 1]! === 0) {
              boundaryEdges++;
              if (px + 1 < width && compState[p + 1]! !== 0) cutEdges++;
            }
            if (py === 0 || dilatedFlag[p - width]! === 0) {
              boundaryEdges++;
              if (py > 0 && compState[p - width]! !== 0) cutEdges++;
            }
            if (py === height - 1 || dilatedFlag[p + width]! === 0) {
              boundaryEdges++;
              if (py + 1 < height && compState[p + width]! !== 0) cutEdges++;
            }
          }

          if (sumW > 0) {
            const cPerim = Math.max(1, boundaryEdges * (Math.PI / 4));
            const cCirc = Math.min(1, (4 * Math.PI * coreArea) / (cPerim * cPerim));
            const cBw = cMaxX - cMinX + 1;
            const cBh = cMaxY - cMinY + 1;
            const cAspect = Math.max(cBw, cBh) / Math.max(1, Math.min(cBw, cBh));
            const cutRatio = cutEdges / Math.max(1, boundaryEdges);

            if (
              cCirc >= effMinCirc &&
              cAspect <= tier.maxAspect &&
              cutRatio <= tier.maxCutRatio
            ) {
              const centroidX = sumX / sumW;
              const centroidY = sumY / sumW;
              let moment = 0;
              for (let k = 0; k < coreArea; k++) {
                const p = dilatedPixels[k]!;
                const px = (p % width) + 0.5;
                const py = ((p - (p % width)) / width) + 0.5;
                moment += (px - centroidX) ** 2 + (py - centroidY) ** 2;
              }
              tierCores.push({
                px: centroidX,
                py: centroidY,
                origin: 'auto',
                areaPx: coreArea,
                moment,
                confidenceDeltaE: deSum / sumW,
              });
            }
          }
        }

        for (let k = 0; k < coreArea; k++) {
          dilatedFlag[dilatedPixels[k]!] = 0;
        }
      }

      if (tierCores.length > 0) {
        extracted = tierCores;
        break;
      }
    }

    // Reset component state to 1 before trying next tier
    for (let i = 0; i < area; i++) {
      compState[compPixels[i]!] = 1;
    }
  }

  // Clean up component state back to 0
  for (let i = 0; i < area; i++) {
    compState[compPixels[i]!] = 0;
  }

  return extracted;
}

function extractBlobMarkers(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
): ExtractedCandidatePoint[] {
  const total = width * height;
  const visited = new Uint8Array(total);
  const compState = new Uint8Array(total);
  const dilatedFlag = new Uint8Array(total);
  const queue = new Int32Array(total);
  const points: ExtractedCandidatePoint[] = [];

  const minArea = Math.max(1, params.minBlobAreaPx);
  const maxArea = Math.max(minArea, params.maxBlobAreaPx);
  const minCirc = Math.max(0, Math.min(1, params.minCircularity));

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const start = row + x;
      if (field.fgMask[start]! === 0 || visited[start]! !== 0) continue;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      const compPixels: number[] = [];
      let sumX = 0;
      let sumY = 0;
      let sumW = 0;
      let deSum = 0;
      let boundaryEdges = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;

      while (head < tail) {
        const cur = queue[head++]!;
        compPixels.push(cur);
        const cx = cur % width;
        const cy = (cur - cx) / width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const w = field.weights[cur]!;
        sumX += (cx + 0.5) * w;
        sumY += (cy + 0.5) * w;
        sumW += w;
        deSum += field.distances[cur]! * w;

        // 4-connected perimeter edge count for accurate circularity
        if (cx === 0 || field.fgMask[cur - 1]! === 0) boundaryEdges++;
        if (cx === width - 1 || field.fgMask[cur + 1]! === 0) boundaryEdges++;
        if (cy === 0 || field.fgMask[cur - width]! === 0) boundaryEdges++;
        if (cy === height - 1 || field.fgMask[cur + width]! === 0) boundaryEdges++;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = ny * width + nx;
            if (field.fgMask[nIdx]! !== 0 && visited[nIdx]! === 0) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      const area = compPixels.length;
      if (area < minArea || sumW <= 0) continue;

      // Crofton-adjusted perimeter (~pi/4 factor converts Manhattan grid edges to Euclidean perimeter)
      const perim = Math.max(1, boundaryEdges * (Math.PI / 4));
      const circularity = Math.min(1, (4 * Math.PI * area) / (perim * perim));
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
      const fillRatio = area / Math.max(1, bw * bh);

      const passesDirect = area <= maxArea && circularity >= minCirc;
      const looksCleanIsolated =
        passesDirect &&
        circularity >= 0.58 &&
        aspect <= 1.45 &&
        fillRatio >= 0.48;

      if (!looksCleanIsolated) {
        const cores = extractMarkerCoresFromComponent(
          field,
          width,
          height,
          compPixels,
          compState,
          dilatedFlag,
          minArea,
          maxArea,
          minCirc,
        );
        if (cores.length > 0) {
          // If the component was already valid and core extraction barely trimmed anything,
          // keep the full anti-aliased component footprint for peak sub-pixel accuracy.
          if (!(passesDirect && cores.length === 1 && (cores[0]!.areaPx ?? 0) >= area * 0.9)) {
            for (const c of cores) points.push(c);
            continue;
          }
        } else if (!passesDirect) {
          continue;
        }
      }

      const centroidX = sumX / sumW;
      const centroidY = sumY / sumW;

      let moment = 0;
      for (const pIdx of compPixels) {
        const px = (pIdx % width) + 0.5;
        const py = ((pIdx - (pIdx % width)) / width) + 0.5;
        moment += (px - centroidX) ** 2 + (py - centroidY) ** 2;
      }

      points.push({
        px: centroidX,
        py: centroidY,
        origin: 'auto',
        areaPx: area,
        moment,
        confidenceDeltaE: deSum / sumW,
      });
    }
  }

  points.sort((a, b) => a.px - b.px);
  return points;
}

/* ============================================================================
 * 5. Template Matcher (Summed-Area-Table NCC + NMS + 3x3 Parabolic Sub-Pixel Peak)
 * ============================================================================ */

function buildIntegralImage(
  src: Float32Array,
  width: number,
  height: number,
): { sat: Float64Array; satSq: Float64Array } {
  const stride = width + 1;
  const sat = new Float64Array((height + 1) * stride);
  const satSq = new Float64Array((height + 1) * stride);

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSqSum = 0;
    const srcRow = y * width;
    const dstRow = (y + 1) * stride;
    const prevRow = y * stride;

    for (let x = 0; x < width; x++) {
      const v = src[srcRow + x]!;
      rowSum += v;
      rowSqSum += v * v;
      sat[dstRow + x + 1] = sat[prevRow + x + 1]! + rowSum;
      satSq[dstRow + x + 1] = satSq[prevRow + x + 1]! + rowSqSum;
    }
  }

  return { sat, satSq };
}

function rectSum(
  sat: Float64Array,
  stride: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  return (
    sat[y1 * stride + x1]! -
    sat[y0 * stride + x1]! -
    sat[y1 * stride + x0]! +
    sat[y0 * stride + x0]!
  );
}

function extractTemplateMatches(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
  warnings: string[],
): ExtractedCandidatePoint[] {
  // Determine template rectangle from templateBox or seedPoint
  let tx0 = 0;
  let ty0 = 0;
  let tw = 0;
  let th = 0;

  if (params.templateBox && params.templateBox.width >= 3 && params.templateBox.height >= 3) {
    tx0 = Math.max(0, Math.floor(params.templateBox.x));
    ty0 = Math.max(0, Math.floor(params.templateBox.y));
    tw = Math.min(width - tx0, Math.ceil(params.templateBox.width));
    th = Math.min(height - ty0, Math.ceil(params.templateBox.height));
  } else if (params.seedPoint) {
    const half = 7;
    tx0 = Math.max(0, Math.round(params.seedPoint.px) - half);
    ty0 = Math.max(0, Math.round(params.seedPoint.py) - half);
    tw = Math.min(width - tx0, half * 2 + 1);
    th = Math.min(height - ty0, half * 2 + 1);
  } else {
    warnings.push('Template matcher requires a templateBox or seedPoint.');
    return [];
  }

  if (tw < 3 || th < 3 || tw >= width || th >= height) {
    warnings.push('Template size is invalid for the image dimensions.');
    return [];
  }

  // Build normalized template patch from foreground weights
  const tSize = tw * th;
  const tpl = new Float32Array(tSize);
  let tSum = 0;
  let tSqSum = 0;
  const activeTplCoords: Array<{ dx: number; dy: number; val: number }> = [];

  for (let dy = 0; dy < th; dy++) {
    for (let dx = 0; dx < tw; dx++) {
      const v = field.weights[(ty0 + dy) * width + (tx0 + dx)]!;
      tpl[dy * tw + dx] = v;
      tSum += v;
      tSqSum += v * v;
      if (v > 0.05) activeTplCoords.push({ dx, dy, val: v });
    }
  }

  if (tSqSum < 0.5 || activeTplCoords.length === 0) {
    warnings.push('Selected template contains no matching foreground pixels.');
    return [];
  }

  // Compute exact Summed-Area-Table (SAT) on foreground weight field for O(1) window norms
  const { sat, satSq } = buildIntegralImage(field.weights, width, height);
  const satStride = width + 1;

  const outW = width - tw + 1;
  const outH = height - th + 1;
  const scores = new Float32Array(outW * outH);
  const tNorm = Math.sqrt(tSqSum);
  const minWinSum = tSum * 0.35;
  const threshold = Math.max(0.1, Math.min(0.99, params.templateThreshold));

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      // O(1) SAT skip if window lacks sufficient ink energy
      const winSum = rectSum(sat, satStride, x, y, x + tw, y + th);
      if (winSum < minWinSum) continue;

      const winSq = rectSum(satSq, satStride, x, y, x + tw, y + th);
      if (winSq < 1e-6) continue;

      let dot = 0;
      for (let k = 0; k < activeTplCoords.length; k++) {
        const c = activeTplCoords[k]!;
        dot += c.val * field.weights[(y + c.dy) * width + (x + c.dx)]!;
      }

      const ncc = dot / (tNorm * Math.sqrt(winSq));
      if (ncc >= threshold) {
        scores[y * outW + x] = ncc;
      }
    }
  }

  // Non-Maximum Suppression (NMS) + 3x3 Parabolic Sub-Pixel Peak Refinement
  const nmsRx = Math.max(2, Math.floor(tw * 0.5));
  const nmsRy = Math.max(2, Math.floor(th * 0.5));

  interface Peak {
    x: number;
    y: number;
    score: number;
  }
  const peaks: Peak[] = [];

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const s = scores[y * outW + x]!;
      if (s < threshold) continue;

      let isMax = true;
      const yLo = Math.max(0, y - nmsRy);
      const yHi = Math.min(outH - 1, y + nmsRy);
      const xLo = Math.max(0, x - nmsRx);
      const xHi = Math.min(outW - 1, x + nmsRx);
      for (let ny = yLo; ny <= yHi && isMax; ny++) {
        for (let nx = xLo; nx <= xHi; nx++) {
          if (ny === y && nx === x) continue;
          const ns = scores[ny * outW + nx]!;
          if (ns > s || (ns === s && (ny < y || (ny === y && nx < x)))) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ x, y, score: s });
    }
  }

  // Compute centroid offset inside the template so returned points sit on marker center
  let tCx = tw * 0.5;
  let tCy = th * 0.5;
  if (tSum > 0) {
    let sx = 0;
    let sy = 0;
    for (const c of activeTplCoords) {
      sx += (c.dx + 0.5) * c.val;
      sy += (c.dy + 0.5) * c.val;
    }
    tCx = sx / tSum;
    tCy = sy / tSum;
  }

  const points: ExtractedCandidatePoint[] = peaks.map((pk) => {
    let ddx = 0;
    let ddy = 0;
    if (pk.x > 0 && pk.x + 1 < outW) {
      const sm = scores[pk.y * outW + pk.x - 1]!;
      const s0 = pk.score;
      const sp = scores[pk.y * outW + pk.x + 1]!;
      const denom = sm - 2 * s0 + sp;
      if (denom < -1e-9) {
        ddx = Math.max(-0.5, Math.min(0.5, (sm - sp) / (2 * denom)));
      }
    }
    if (pk.y > 0 && pk.y + 1 < outH) {
      const sm = scores[(pk.y - 1) * outW + pk.x]!;
      const s0 = pk.score;
      const sp = scores[(pk.y + 1) * outW + pk.x]!;
      const denom = sm - 2 * s0 + sp;
      if (denom < -1e-9) {
        ddy = Math.max(-0.5, Math.min(0.5, (sm - sp) / (2 * denom)));
      }
    }
    return {
      px: pk.x + ddx + tCx,
      py: pk.y + ddy + tCy,
      origin: 'auto',
      confidenceDeltaE: (1 - pk.score) * 100,
    };
  });

  points.sort((a, b) => a.px - b.px);
  return points;
}

/* ============================================================================
 * 6. Marker Finder (isolated blobs + empirical NCC refinement for overlapping markers)
 * ============================================================================ */

function extractMarkerFinder(
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
  warnings: string[],
): ExtractedCandidatePoint[] {
  const blobs = extractBlobMarkers(field, width, height, params);
  if (blobs.length === 0) return [];

  // Build empirical marker box around median-sized compact blob and run SAT-NCC to pick up touching markers
  const sortedByArea = blobs
    .slice()
    .sort((a, b) => (a.areaPx ?? 0) - (b.areaPx ?? 0));
  const medBlob = sortedByArea[sortedByArea.length >> 1]!;
  const estRadius = Math.max(
    3,
    Math.min(18, Math.ceil(Math.sqrt((medBlob.areaPx ?? 25) / Math.PI)) + 1),
  );

  const tplParams: ExtractionParams = {
    ...params,
    templateBox: {
      x: Math.max(0, Math.floor(medBlob.px - estRadius)),
      y: Math.max(0, Math.floor(medBlob.py - estRadius)),
      width: estRadius * 2 + 1,
      height: estRadius * 2 + 1,
    },
    templateThreshold: Math.max(0.65, params.templateThreshold),
  };

  const nccPts = extractTemplateMatches(field, width, height, tplParams, warnings);
  const merged = blobs.slice();
  const minDist = estRadius * 1.1;

  for (const np of nccPts) {
    if (merged.every((b) => Math.hypot(b.px - np.px, b.py - np.py) > minDist)) {
      merged.push(np);
    }
  }
  merged.sort((a, b) => a.px - b.px);
  return merged;
}

/* ============================================================================
 * 7. Bar Smart (baseline-attached bar segmentation + sub-pixel Sobel top-edge refinement)
 * ============================================================================ */

function extractBarSmart(
  rgba: Uint8ClampedArray,
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
  axisSystem: AxisSystem,
): ExtractedCandidatePoint[] {
  const isHoriz = axisSystem.barOrientation === 'horizontal';
  const basePin = axisSystem.pins.find((p) => p.role === 'barBase');
  const topPin = axisSystem.pins.find((p) => p.role === 'barTop');

  const minBarWidth = Math.max(3, Math.floor(params.dxPx * 0.4));
  const points: ExtractedCandidatePoint[] = [];

  const lumaAt = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const off = (cy * width + cx) * 4;
    return 0.299 * rgba[off]! + 0.587 * rgba[off + 1]! + 0.114 * rgba[off + 2]!;
  };

  if (!isHoriz) {
    // Vertical bars: find baseline Y
    let baseY = basePin ? Math.round(basePin.py) : height - 1;
    let growDir: -1 | 1 = -1; // Default bars grow upward (smaller py)
    if (basePin && topPin) {
      growDir = topPin.py <= basePin.py ? -1 : 1;
    } else if (!basePin) {
      // Infer baseline as bottom-most row with foreground bar presence
      for (let y = height - 1; y >= 0; y--) {
        let count = 0;
        const row = y * width;
        for (let x = 0; x < width; x++) {
          if (field.fgMask[row + x]! !== 0) count++;
        }
        if (count >= minBarWidth) {
          baseY = y;
          break;
        }
      }
    }

    // Column foreground occupancy attached to or spanning bars
    const colHasBar = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      let fgCount = 0;
      for (let y = 0; y < height; y++) {
        if (field.fgMask[y * width + x]! !== 0) fgCount++;
      }
      if (fgCount >= 3) colHasBar[x] = 1;
    }

    // Bridge narrow 2-px gaps (e.g. error-bar stems slicing through a bar)
    for (let x = 2; x < width - 2; x++) {
      if (colHasBar[x]! === 0 && colHasBar[x - 1]! !== 0 && colHasBar[x + 1]! !== 0) {
        colHasBar[x] = 1;
      }
    }

    // Extract contiguous horizontal bar spans
    let barIdx = 0;
    let x = 0;
    while (x < width) {
      if (colHasBar[x]! === 0) {
        x++;
        continue;
      }
      const xStart = x;
      while (x < width && colHasBar[x]! !== 0) x++;
      const xEnd = x - 1;
      const barW = xEnd - xStart + 1;
      if (barW < minBarWidth) continue;

      const xMid = 0.5 * (xStart + xEnd) + 0.5;
      const innerX0 = xStart + Math.floor(barW * 0.2);
      const innerX1 = xEnd - Math.floor(barW * 0.2);

      // Scan vertically inside the inner 60% of the bar width for contiguous segments (supports stacked bars!)
      const rowHasFg = new Uint8Array(height);
      const innerSpan = Math.max(1, innerX1 - innerX0 + 1);
      for (let y = 0; y < height; y++) {
        let hits = 0;
        const row = y * width;
        for (let ix = innerX0; ix <= innerX1; ix++) {
          if (field.fgMask[row + ix]! !== 0) hits++;
        }
        if (hits >= innerSpan * 0.5) rowHasFg[y] = 1;
      }

      // Extract vertical segments along this bar column
      let y = 0;
      while (y < height) {
        if (rowHasFg[y]! === 0) {
          y++;
          continue;
        }
        const yTop = y;
        while (y < height && rowHasFg[y]! !== 0) y++;
        const yBot = y - 1;
        if (yBot - yTop + 1 < 2) continue;

        // Tip edge is yTop (if growing up) or yBot (if growing down)
        const tipRow = growDir === -1 ? yTop : yBot;
        const lowerRow = growDir === -1 ? yBot : yTop;

        // Sub-pixel vertical Sobel edge refinement around tipRow
        let bestSobelY = tipRow + (growDir === -1 ? 0 : 1);
        const sobelMag = (ry: number): number => {
          let sum = 0;
          for (let ix = innerX0; ix <= innerX1; ix++) {
            const gy =
              -lumaAt(ix - 1, ry - 1) -
              2 * lumaAt(ix, ry - 1) -
              lumaAt(ix + 1, ry - 1) +
              lumaAt(ix - 1, ry + 1) +
              2 * lumaAt(ix, ry + 1) +
              lumaAt(ix + 1, ry + 1);
            sum += Math.abs(gy);
          }
          return sum / innerSpan;
        };

        let peakRow = tipRow;
        let peakVal = -1;
        for (let ry = Math.max(1, tipRow - 2); ry <= Math.min(height - 2, tipRow + 2); ry++) {
          const m = sobelMag(ry);
          if (m > peakVal) {
            peakVal = m;
            peakRow = ry;
          }
        }
        if (peakVal > 10 && peakRow > 0 && peakRow < height - 1) {
          const sm = sobelMag(peakRow - 1);
          const s0 = peakVal;
          const sp = sobelMag(peakRow + 1);
          const denom = sm - 2 * s0 + sp;
          const delta =
            denom < -1e-6
              ? Math.max(-0.5, Math.min(0.5, (sm - sp) / (2 * denom)))
              : 0;
          bestSobelY = peakRow + 0.5 + delta;
        }

        barIdx++;
        const isStacked = Math.abs(lowerRow - baseY) > 6;
        points.push({
          px: xMid,
          py: bestSobelY,
          lowerPy: isStacked ? lowerRow + 0.5 : baseY + 0.5,
          origin: 'auto',
          label: `Bar ${barIdx}`,
        });
      }
    }
    return points;
  }

  // Horizontal bars
  let baseX = basePin ? Math.round(basePin.px) : 0;
  const growDir: 1 | -1 = basePin && topPin && topPin.px < basePin.px ? -1 : 1;

  const rowHasBar = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    let fgCount = 0;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (field.fgMask[row + x]! !== 0) fgCount++;
    }
    if (fgCount >= 3) rowHasBar[y] = 1;
  }

  let barIdx = 0;
  let y = 0;
  while (y < height) {
    if (rowHasBar[y]! === 0) {
      y++;
      continue;
    }
    const yStart = y;
    while (y < height && rowHasBar[y]! !== 0) y++;
    const yEnd = y - 1;
    const barH = yEnd - yStart + 1;
    if (barH < minBarWidth) continue;

    const yMid = 0.5 * (yStart + yEnd) + 0.5;
    const innerY0 = yStart + Math.floor(barH * 0.2);
    const innerY1 = yEnd - Math.floor(barH * 0.2);
    const innerSpan = Math.max(1, innerY1 - innerY0 + 1);

    const colHasFg = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      let hits = 0;
      for (let iy = innerY0; iy <= innerY1; iy++) {
        if (field.fgMask[iy * width + x]! !== 0) hits++;
      }
      if (hits >= innerSpan * 0.5) colHasFg[x] = 1;
    }

    let x = 0;
    while (x < width) {
      if (colHasFg[x]! === 0) {
        x++;
        continue;
      }
      const xL = x;
      while (x < width && colHasFg[x]! !== 0) x++;
      const xR = x - 1;
      if (xR - xL + 1 < 2) continue;

      const tipCol = growDir === 1 ? xR : xL;
      const sobelMag = (rx: number): number => {
        let sum = 0;
        for (let iy = innerY0; iy <= innerY1; iy++) {
          const gx =
            -lumaAt(rx - 1, iy - 1) +
            lumaAt(rx + 1, iy - 1) -
            2 * lumaAt(rx - 1, iy) +
            2 * lumaAt(rx + 1, iy) -
            lumaAt(rx - 1, iy + 1) +
            lumaAt(rx + 1, iy + 1);
          sum += Math.abs(gx);
        }
        return sum / innerSpan;
      };

      let peakCol = tipCol;
      let peakVal = -1;
      for (let rx = Math.max(1, tipCol - 2); rx <= Math.min(width - 2, tipCol + 2); rx++) {
        const m = sobelMag(rx);
        if (m > peakVal) {
          peakVal = m;
          peakCol = rx;
        }
      }
      let bestSobelX = tipCol + 0.5;
      if (peakVal > 10 && peakCol > 0 && peakCol < width - 1) {
        const sm = sobelMag(peakCol - 1);
        const s0 = peakVal;
        const sp = sobelMag(peakCol + 1);
        const denom = sm - 2 * s0 + sp;
        const delta =
          denom < -1e-6
            ? Math.max(-0.5, Math.min(0.5, (sm - sp) / (2 * denom)))
            : 0;
        bestSobelX = peakCol + 0.5 + delta;
      }

      barIdx++;
      points.push({
        px: bestSobelX,
        py: yMid,
        lowerPy: baseX + 0.5,
        origin: 'auto',
        label: `Bar ${barIdx}`,
      });
    }
  }
  return points;
}

/* ============================================================================
 * 8. Area Fill (CIELAB foreground + Porter-Duff alpha-unmixed envelope extractor)
 * ============================================================================ */

function extractAreaFill(
  rgba: Uint8ClampedArray,
  field: SegmentedField,
  width: number,
  height: number,
  params: ExtractionParams,
): ExtractedCandidatePoint[] {
  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const targetRgb = params.colorFilter.swatches[0] ?? { r: 0, g: 114, b: 178 };
  const targetLab = rgbToLab(targetRgb);
  const bgLab = rgbToLab(bgRgb);
  const thresh = Math.max(8, params.colorFilter.threshold);

  // Build enhanced mask combining direct segmentation with Porter-Duff alpha unmixing
  const bandMask = new Uint8Array(field.fgMask);
  const vR = targetRgb.r - bgRgb.r;
  const vG = targetRgb.g - bgRgb.g;
  const vB = targetRgb.b - bgRgb.b;
  const vLen2 = vR * vR + vG * vG + vB * vB;

  if (vLen2 > 200) {
    for (let i = 0; i < width * height; i++) {
      if (bandMask[i]! !== 0) continue;
      if (field.roiClipMask && field.roiClipMask[i]! === 0) continue;
      const off = i * 4;
      const pr = rgba[off]!;
      const pg = rgba[off + 1]!;
      const pb = rgba[off + 2]!;

      // Solve optimal Porter-Duff opacity alpha: P = alpha * target + (1 - alpha) * bg
      const alpha =
        ((pr - bgRgb.r) * vR + (pg - bgRgb.g) * vG + (pb - bgRgb.b) * vB) / vLen2;
      if (alpha >= 0.15 && alpha <= 1.05) {
        const aClamped = Math.min(1, alpha);
        const predR = bgRgb.r + aClamped * vR;
        const predG = bgRgb.g + aClamped * vG;
        const predB = bgRgb.b + aClamped * vB;
        const [pL, pA, pB] = rgbBytesToLabTuple(pr, pg, pb);
        const [eL, eA, eB] = rgbBytesToLabTuple(
          Math.round(predR),
          Math.round(predG),
          Math.round(predB),
        );
        const residDe = Math.hypot(pL - eL, pA - eA, pB - eB);
        const bgDe = Math.hypot(pL - bgLab.L, pA - bgLab.a, pB - bgLab.b);
        if (residDe <= Math.min(10, thresh * 0.5) && bgDe >= 6) {
          bandMask[i] = 1;
        }
      }
    }
  }

  const step = Math.max(1, Math.round(params.dxPx));
  const points: ExtractedCandidatePoint[] = [];

  for (let x = 0; x < width; x += step) {
    let topY = -1;
    let botY = -1;
    for (let y = 0; y < height; y++) {
      if (bandMask[y * width + x]! !== 0) {
        if (topY === -1) topY = y;
        botY = y;
      }
    }
    if (topY === -1 || botY < topY) continue;

    // Sub-pixel edge refinement on upper and lower band boundary
    let upperPy = topY + 0.5;
    if (topY > 0) {
      const oIn = (topY * width + x) * 4;
      const oOut = ((topY - 1) * width + x) * 4;
      const [inL, inA, inB] = rgbBytesToLabTuple(rgba[oIn]!, rgba[oIn + 1]!, rgba[oIn + 2]!);
      const [ouL, ouA, ouB] = rgbBytesToLabTuple(rgba[oOut]!, rgba[oOut + 1]!, rgba[oOut + 2]!);
      const dIn = Math.hypot(inL - targetLab.L, inA - targetLab.a, inB - targetLab.b);
      const dOut = Math.hypot(ouL - targetLab.L, ouA - targetLab.a, ouB - targetLab.b);
      const frac = dOut > dIn ? Math.max(0, Math.min(0.5, dIn / (dIn + dOut))) : 0;
      upperPy = topY + frac;
    }

    points.push({
      px: x + 0.5,
      py: upperPy,
      lowerPy: botY + 0.5,
      origin: 'auto',
    });
  }

  return points;
}

/* ============================================================================
 * 9. Pie Wedges (radial concentric-ring CIELAB angular transition extractor)
 * ============================================================================ */

function extractPieWedges(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  params: ExtractionParams,
  axisSystem: AxisSystem,
): ExtractedCandidatePoint[] {
  const centerPin = axisSystem.pins.find((p) => p.role === 'pieCenter');
  const startPin = axisSystem.pins.find((p) => p.role === 'pieStart');

  const cx = centerPin ? centerPin.px : width * 0.5;
  const cy = centerPin ? centerPin.py : height * 0.5;
  const radius = startPin
    ? Math.hypot(startPin.px - cx, startPin.py - cy)
    : Math.min(width, height) * 0.35;
  if (radius < 6) return [];

  const ellipse = axisSystem.pieEllipse ?? { ratio: 1, tiltRad: 0, innerFraction: 0 };
  const cosT = Math.cos(ellipse.tiltRad);
  const sinT = Math.sin(ellipse.tiltRad);
  const startAngle = startPin
    ? Math.atan2(startPin.py - cy, startPin.px - cx)
    : -Math.PI / 2;
  const dir = axisSystem.pieDirection === 'ccw' ? -1 : 1;

  const numBins = 360;
  const rings = [0.35, 0.5, 0.62, 0.74, 0.84].map(
    (f) => ellipse.innerFraction + f * (1 - ellipse.innerFraction),
  );

  const ringL = new Float64Array(numBins);
  const ringA = new Float64Array(numBins);
  const ringB = new Float64Array(numBins);

  const ellipsePt = (ang: number, rFrac: number): PixelPoint => {
    const localAng = ang - ellipse.tiltRad;
    const ux = radius * rFrac * Math.cos(localAng);
    const uy = radius * ellipse.ratio * rFrac * Math.sin(localAng);
    return {
      px: cx + ux * cosT - uy * sinT,
      py: cy + ux * sinT + uy * cosT,
    };
  };

  for (let b = 0; b < numBins; b++) {
    const ang = startAngle + dir * (b / numBins) * Math.PI * 2;
    let sL = 0;
    let sA = 0;
    let sB = 0;
    let cnt = 0;
    for (const rf of rings) {
      const p = ellipsePt(ang, rf);
      const ix = Math.round(p.px);
      const iy = Math.round(p.py);
      if (ix < 0 || ix >= width || iy < 0 || iy >= height) continue;
      const off = (iy * width + ix) * 4;
      const [L, a, lb] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
      sL += L;
      sA += a;
      sB += lb;
      cnt++;
    }
    if (cnt > 0) {
      ringL[b] = sL / cnt;
      ringA[b] = sA / cnt;
      ringB[b] = sB / cnt;
    }
  }

  // Detect angular Delta-E transition peaks between adjacent wedges
  const diffs = new Float64Array(numBins);
  for (let b = 0; b < numBins; b++) {
    const prev = (b - 1 + numBins) % numBins;
    const next = (b + 1) % numBins;
    diffs[b] = Math.hypot(
      ringL[next]! - ringL[prev]!,
      ringA[next]! - ringA[prev]!,
      ringB[next]! - ringB[prev]!,
    );
  }

  const edgeThresh = Math.max(8, params.colorFilter.threshold * 0.45);
  const boundaryBins: number[] = [];
  for (let b = 0; b < numBins; b++) {
    const v = diffs[b]!;
    if (v < edgeThresh) continue;
    const p1 = diffs[(b - 1 + numBins) % numBins]!;
    const p2 = diffs[(b - 2 + numBins) % numBins]!;
    const n1 = diffs[(b + 1) % numBins]!;
    const n2 = diffs[(b + 2) % numBins]!;
    if (v >= p1 && v >= p2 && v >= n1 && v >= n2) {
      if (
        boundaryBins.length === 0 ||
        Math.min(
          Math.abs(b - boundaryBins[boundaryBins.length - 1]!),
          numBins - Math.abs(b - boundaryBins[boundaryBins.length - 1]!),
        ) >= 4
      ) {
        boundaryBins.push(b);
      }
    }
  }

  return boundaryBins.map((bin, idx) => {
    const ang = startAngle + dir * (bin / numBins) * Math.PI * 2;
    const rimPt = ellipsePt(ang, 1.0);
    return {
      px: rimPt.px,
      py: rimPt.py,
      origin: 'auto',
      label: `Wedge ${idx + 1}`,
    };
  });
}

/* ============================================================================
 * 10. Radar Vertices (radial spoke foreground scan)
 * ============================================================================ */

function extractRadarVertices(
  field: SegmentedField,
  width: number,
  height: number,
  axisSystem: AxisSystem,
): ExtractedCandidatePoint[] {
  const centerPin = axisSystem.pins.find((p) => p.role === 'radarCenter');
  const tipPin = axisSystem.pins.find((p) => p.role === 'radarTip');

  const cx = centerPin ? centerPin.px : width * 0.5;
  const cy = centerPin ? centerPin.py : height * 0.5;
  const maxR = tipPin
    ? Math.hypot(tipPin.px - cx, tipPin.py - cy)
    : Math.min(width, height) * 0.4;
  if (maxR < 6) return [];

  const spokes = Math.max(3, Math.min(360, axisSystem.radarSpokes ?? 6));
  const dir = axisSystem.radarDirection === 'ccw' ? -1 : 1;
  const startAngle = tipPin
    ? Math.atan2(tipPin.py - cy, tipPin.px - cx)
    : -Math.PI / 2;

  const points: ExtractedCandidatePoint[] = [];

  for (let k = 0; k < spokes; k++) {
    const ang = startAngle + dir * k * ((2 * Math.PI) / spokes);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);

    // Walk outward along spoke from r = 2 to 1.1 * maxR in 0.5-px steps, finding outermost foreground band
    let lastBandSumR = 0;
    let lastBandSumW = 0;
    let inBand = false;
    let bestR = -1;

    const rLimit = maxR * 1.1;
    for (let s = 4; s <= Math.ceil(rLimit * 2); s++) {
      const r = s * 0.5;
      const sx = Math.floor(cx + r * cosA);
      const sy = Math.floor(cy + r * sinA);
      if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
      const idx = sy * width + sx;
      if (field.fgMask[idx]! !== 0) {
        const w = field.weights[idx]!;
        if (!inBand) {
          inBand = true;
          lastBandSumR = r * w;
          lastBandSumW = w;
        } else {
          lastBandSumR += r * w;
          lastBandSumW += w;
        }
        bestR = lastBandSumR / lastBandSumW;
      } else {
        inBand = false;
      }
    }

    if (bestR >= 0) {
      points.push({
        px: cx + bestR * cosA,
        py: cy + bestR * sinA,
        origin: 'auto',
        label: axisSystem.radarSpokeRanges?.[k]?.label ?? `Spoke ${k + 1}`,
      });
    }
  }

  return points;
}

/* ============================================================================
 * Unified Public Dispatcher
 * ============================================================================ */

export function runExtractionSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array | null,
  params: ExtractionParams,
  axisSystem: AxisSystem,
  plotBoxPolygon?: PixelPoint[],
): {
  points: ExtractedCandidatePoint[];
  matchedPixelCount: number;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { points: [], matchedPixelCount: 0, warnings: ['Invalid image dimensions.'] };
  }

  // Pie-wedges uses direct CIELAB angular color transitions (doesn't require single-color foreground match)
  if (params.algorithm === 'pie-wedges') {
    const points = extractPieWedges(rgba, width, height, params, axisSystem);
    return { points, matchedPixelCount: points.length, warnings };
  }

  const field = segmentForeground(
    rgba,
    width,
    height,
    mask,
    params,
    plotBoxPolygon,
  );

  if (field.matchedPixelCount === 0 && params.algorithm !== 'area-fill') {
    warnings.push(
      'No pixels matched the current color filter and mask. Increase threshold or adjust swatches.',
    );
    return { points: [], matchedPixelCount: 0, warnings };
  }

  let points: ExtractedCandidatePoint[] = [];

  switch (params.algorithm) {
    case 'averaging-window':
      points = extractAveragingWindow(field, width, height, params);
      break;
    case 'x-step':
      points = extractStepAxis(field, width, height, params, axisSystem, 'x');
      break;
    case 'y-step':
      points = extractStepAxis(field, width, height, params, axisSystem, 'y');
      break;
    case 'x-step-interp':
      points = extractXStepInterpolated(field, width, height, params, axisSystem, false);
      break;
    case 'custom-independents':
      points = extractXStepInterpolated(field, width, height, params, axisSystem, true);
      break;
    case 'blob-markers':
      points = extractBlobMarkers(field, width, height, params);
      break;
    case 'marker-finder':
      points = extractMarkerFinder(field, width, height, params, warnings);
      break;
    case 'template-matcher':
      points = extractTemplateMatches(field, width, height, params, warnings);
      break;
    case 'skeleton-ridge': {
      const traced = traceSkeletonCurves(field.fgMask, width, height, {
        stepPx: Math.max(1, params.dxPx),
        maxDashGapPx: params.maxDashGapPx,
        smoothWindow: params.smoothWindow,
        seedPoint: params.seedPoint,
        weights: field.weights,
      });
      points = traced.points;
      break;
    }
    case 'bar-smart':
      points = extractBarSmart(rgba, field, width, height, params, axisSystem);
      break;
    case 'area-fill':
      points = extractAreaFill(rgba, field, width, height, params);
      break;
    case 'radar-vertices':
      points = extractRadarVertices(field, width, height, axisSystem);
      break;
  }

  return {
    points,
    matchedPixelCount: field.matchedPixelCount,
    warnings,
  };
}
