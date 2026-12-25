import type { CurveFitResult, DigitizedPoint } from '../../types/domain.ts';
import { differentiateDataset } from './calculus.ts';
import { interpolateCurve } from './interpolation.ts';

export interface CleanXYPoint {
  x: number;
  y: number;
}

export interface PeakInfo {
  index: number;
  kind: 'peak' | 'valley';
  x: number;
  y: number;
  /** Parabolic vertex for a single extremum or X midpoint of a plateau */
  refinedX: number;
  prominence: number;
  baseline: number;
  height: number;
  fwhm: number | null;
  leftHalfX: number | null;
  rightHalfX: number | null;
  area: number;
}

export type SingleSeriesTransformOp =
  | 'normalize-01'
  | 'normalize-peak'
  | 'baseline-linear'
  | 'y-over-x'
  | 'inv-x'
  | 'inv-y'
  | 'ln-y'
  | 'log10-y'
  | 'scale-offset'
  | 'savgol-smooth';

export type TwoSeriesCombineOp = 'subtract' | 'add' | 'divide' | 'multiply';

export interface ParsedCsvRow {
  x: number;
  y: number;
  yErr?: number;
  xErr?: number;
}

export interface ParsedCsvSeries {
  rows: ParsedCsvRow[];
  xLabel?: string;
  yLabel?: string;
  hasYErr: boolean;
  hasXErr: boolean;
  skippedLines: number;
}

function getSortedIncludedXY(points: readonly DigitizedPoint[]): CleanXYPoint[] {
  const valid = points
    .filter((p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => a.x - b.x);

  if (valid.length <= 1) return valid;

  const deduped: CleanXYPoint[] = [];
  let i = 0;
  while (i < valid.length) {
    const x0 = valid[i]!.x;
    let ySum = valid[i]!.y;
    let count = 1;
    let j = i + 1;
    while (j < valid.length && Math.abs(valid[j]!.x - x0) <= 1e-12 * Math.max(1, Math.abs(x0))) {
      ySum += valid[j]!.y;
      count++;
      j++;
    }
    deduped.push({ x: x0, y: ySum / count });
    i = j;
  }
  return deduped;
}

function solveSmallLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, idx) => [...row, b[idx]!]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const pivot = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / pivot;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - f * M[col]![c]!;
      }
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r]![n]!;
    for (let c = r + 1; c < n; c++) {
      sum -= M[r]![c]! * x[c]!;
    }
    x[r] = sum / M[r]![r]!;
  }
  return x;
}

/**
 * Automatic local peak / valley finder with topological prominence, parabolic
 * sub-sample peak center refinement, FWHM measurement, and baseline-subtracted area.
 */
export function findPeaks(
  points: readonly DigitizedPoint[],
  options?: {
    minProminenceFraction?: number;
    includeValleys?: boolean;
    maxPeaks?: number;
  },
): PeakInfo[] {
  const pts = getSortedIncludedXY(points);
  const n = pts.length;
  if (n < 3) return [];

  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.y < yMin) yMin = p.y;
    if (p.y > yMax) yMax = p.y;
  }
  const ySpan = yMax - yMin;
  if (ySpan <= 1e-12) return [];

  const minProm = Math.max(0.01, options?.minProminenceFraction ?? 0.08) * ySpan;
  const maxPeaks = options?.maxPeaks ?? 12;

  const findDirected = (sign: 1 | -1): PeakInfo[] => {
    const out: PeakInfo[] = [];
    for (let start = 1, end = 1; start < n - 1; start = end + 1) {
      const yCurr = sign * pts[start]!.y;
      end = start;
      while (end + 1 < n && pts[end + 1]!.y === pts[start]!.y) end++;
      if (end === n - 1 || yCurr <= sign * pts[start - 1]!.y || yCurr <= sign * pts[end + 1]!.y) {
        continue;
      }
      const i = Math.floor((start + end) / 2);

      // Compute exact topological prominence by walking left/right until hitting a higher peak
      let leftMin = yCurr;
      let leftBaseIdx = i;
      for (let j = i - 1; j >= 0; j--) {
        const yj = sign * pts[j]!.y;
        if (yj < leftMin) {
          leftMin = yj;
          leftBaseIdx = j;
        }
        if (yj > yCurr) break;
      }

      let rightMin = yCurr;
      let rightBaseIdx = i;
      for (let j = i + 1; j < n; j++) {
        const yj = sign * pts[j]!.y;
        if (yj < rightMin) {
          rightMin = yj;
          rightBaseIdx = j;
        }
        if (yj > yCurr) break;
      }

      const keyBaseSigned = Math.max(leftMin, rightMin);
      const prominence = yCurr - keyBaseSigned;
      if (prominence < minProm) continue;

      const baseline = sign * keyBaseSigned;
      const height = sign * prominence;
      const halfLevelSigned = keyBaseSigned + 0.5 * prominence;

      // Interpolate left & right half-maximum crossings
      let leftHalfX: number | null = null;
      for (let j = i; j > leftBaseIdx; j--) {
        const yHi = sign * pts[j]!.y;
        const yLo = sign * pts[j - 1]!.y;
        if (yLo <= halfLevelSigned) {
          const denom = yHi - yLo;
          const frac = Math.abs(denom) > 1e-12 ? (halfLevelSigned - yLo) / denom : 0.5;
          leftHalfX = pts[j - 1]!.x + frac * (pts[j]!.x - pts[j - 1]!.x);
          break;
        }
      }

      let rightHalfX: number | null = null;
      for (let j = i; j < rightBaseIdx; j++) {
        const yHi = sign * pts[j]!.y;
        const yLo = sign * pts[j + 1]!.y;
        if (yLo <= halfLevelSigned) {
          const denom = yHi - yLo;
          const frac = Math.abs(denom) > 1e-12 ? (halfLevelSigned - yLo) / denom : 0.5;
          rightHalfX = pts[j + 1]!.x - frac * (pts[j + 1]!.x - pts[j]!.x);
          break;
        }
      }

      const fwhm =
        leftHalfX !== null && rightHalfX !== null && rightHalfX > leftHalfX
          ? rightHalfX - leftHalfX
          : null;

      // Use the midpoint in X for flat extrema, even on nonuniform grids.
      let refinedX = (pts[start]!.x + pts[end]!.x) / 2;
      const x0 = pts[i - 1]!.x;
      const x1 = pts[i]!.x;
      const x2 = pts[i + 1]!.x;
      const f0 = pts[i - 1]!.y;
      const f1 = pts[i]!.y;
      const f2 = pts[i + 1]!.y;
      const d10 = x1 - x0;
      const d21 = x2 - x1;
      const d20 = x2 - x0;
      if (start === end && d10 > 1e-12 && d21 > 1e-12 && d20 > 1e-12) {
        const a2 = ((f2 - f1) / d21 - (f1 - f0) / d10) / d20;
        const a1 = (f1 - f0) / d10 - a2 * (x0 + x1);
        if (Math.abs(a2) > 1e-14) {
          const vx = -a1 / (2 * a2);
          if (vx >= x0 && vx <= x2) {
            refinedX = vx;
          }
        }
      }

      // Baseline-subtracted trapezoidal area between leftBaseIdx and rightBaseIdx
      let area = 0;
      for (let j = leftBaseIdx; j < rightBaseIdx; j++) {
        const dx = pts[j + 1]!.x - pts[j]!.x;
        const h0 = Math.max(0, sign * pts[j]!.y - keyBaseSigned);
        const h1 = Math.max(0, sign * pts[j + 1]!.y - keyBaseSigned);
        area += 0.5 * (h0 + h1) * dx;
      }

      out.push({
        index: i,
        kind: sign === 1 ? 'peak' : 'valley',
        x: pts[i]!.x,
        y: pts[i]!.y,
        refinedX,
        prominence,
        baseline,
        height,
        fwhm,
        leftHalfX,
        rightHalfX,
        area: sign * area,
      });
    }
    return out;
  };

  const results = findDirected(1);
  if (options?.includeValleys) {
    results.push(...findDirected(-1));
  }
  results.sort((a, b) => b.prominence - a.prominence);
  return results.slice(0, maxPeaks).sort((a, b) => a.refinedX - b.refinedX);
}

/**
 * Resample a digitized series onto a uniform linear or log10 X grid using PCHIP,
 * Natural Cubic Spline, or Linear interpolation.
 */
export function resampleSeries(
  points: readonly DigitizedPoint[],
  options: {
    count: number;
    method: 'pchip' | 'cubic-spline' | 'linear';
    spacing?: 'linear' | 'log10';
    xMin?: number;
    xMax?: number;
  },
): CleanXYPoint[] {
  const pts = getSortedIncludedXY(points);
  if (pts.length < 2) return pts;

  const count = Math.max(2, Math.min(2000, Math.round(options.count)));
  const dataMin = pts[0]!.x;
  const dataMax = pts[pts.length - 1]!.x;
  const xMin = options.xMin !== undefined && Number.isFinite(options.xMin) ? options.xMin : dataMin;
  const xMax = options.xMax !== undefined && Number.isFinite(options.xMax) ? options.xMax : dataMax;
  if (xMax <= xMin) return [{ x: xMin, y: pts[0]!.y }];

  const queryX: number[] = [];
  if (options.spacing === 'log10' && xMin > 0 && xMax > 0) {
    const lMin = Math.log10(xMin);
    const lMax = Math.log10(xMax);
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      queryX.push(Math.pow(10, lMin + t * (lMax - lMin)));
    }
  } else {
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      queryX.push(xMin + t * (xMax - xMin));
    }
  }

  return interpolateCurve(pts, queryX, options.method);
}

/**
 * Non-uniform local cubic Savitzky-Golay value smoothing (preserves peak heights
 * and curvatures much better than simple moving-average filtering).
 */
export function smoothSeriesSavitzkyGolay(
  points: readonly DigitizedPoint[],
  windowSize: 5 | 7 | 9 | 11 = 7,
): CleanXYPoint[] {
  const pts = getSortedIncludedXY(points);
  const n = pts.length;
  if (n < 5) return pts;

  const W = Math.min(n, Math.max(5, windowSize));
  const half = Math.floor(W / 2);
  const degree = Math.min(3, W - 1);
  const m = degree + 1;

  const out: CleanXYPoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    let start = i - half;
    let end = start + W - 1;
    if (start < 0) {
      start = 0;
      end = W - 1;
    } else if (end >= n) {
      end = n - 1;
      start = Math.max(0, end - W + 1);
    }

    const xi = pts[i]!.x;
    let scale = 0;
    for (let j = start; j <= end; j++) {
      const dist = Math.abs(pts[j]!.x - xi);
      if (dist > scale) scale = dist;
    }
    if (scale <= 1e-15) {
      out[i] = { x: xi, y: pts[i]!.y };
      continue;
    }

    const ata: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
    const aty: number[] = new Array<number>(m).fill(0);

    for (let j = start; j <= end; j++) {
      const u = (pts[j]!.x - xi) / scale;
      const yj = pts[j]!.y;
      const powers = new Array<number>(m);
      powers[0] = 1;
      for (let p = 1; p < m; p++) powers[p] = powers[p - 1]! * u;
      for (let r = 0; r < m; r++) {
        aty[r] = aty[r]! + powers[r]! * yj;
        for (let c = 0; c < m; c++) {
          ata[r]![c] = ata[r]![c]! + powers[r]! * powers[c]!;
        }
      }
    }

    const coeffs = solveSmallLinear(ata, aty);
    out[i] = { x: xi, y: coeffs && Number.isFinite(coeffs[0]!) ? coeffs[0]! : pts[i]!.y };
  }
  return out;
}

/**
 * Local neighbor-interpolation MAD outlier detector.
 * Flags stray digitized points whose vertical deviation from the local chord exceeds
 * `threshold * robustSigma` AND at least 4% of the total Y range so smooth clean data is untouched.
 */
export function detectOutliersMad(
  points: readonly DigitizedPoint[],
  threshold = 3.5,
): string[] {
  const included = points
    .filter((p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y))
    .slice()
    .sort((a, b) => a.x - b.x);
  const n = included.length;
  if (n < 5) return [];

  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const p of included) {
    if (p.y < yMin) yMin = p.y;
    if (p.y > yMax) yMax = p.y;
  }
  const ySpan = yMax - yMin;
  if (ySpan <= 1e-12) return [];

  // For each point, predict y from surrounding neighbors using 3x3 left-right chords
  // so a single outlier touches at most 3 of 9 chords at any neighbor, keeping neighbors immune
  const residuals: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const pt = included[i]!;
    const preds: number[] = [];
    for (let dl = 1; dl <= 3; dl++) {
      for (let dr = 1; dr <= 3; dr++) {
        const li = i - dl;
        const ri = i + dr;
        if (li >= 0 && ri < n) {
          const pL = included[li]!;
          const pR = included[ri]!;
          const dx = pR.x - pL.x;
          if (Math.abs(dx) > 1e-12) {
            const t = (pt.x - pL.x) / dx;
            preds.push(pL.y + t * (pR.y - pL.y));
          }
        }
      }
    }
    if (preds.length === 0) {
      // Boundary point: extrapolate from pairs among the 3 nearest interior points
      if (i === 0 && n >= 4) {
        for (let a = 1; a <= 2; a++) {
          for (let b = a + 1; b <= 3; b++) {
            const p1 = included[a]!;
            const p2 = included[b]!;
            const dx = p2.x - p1.x;
            if (Math.abs(dx) > 1e-12) {
              preds.push(p1.y + ((pt.x - p1.x) / dx) * (p2.y - p1.y));
            }
          }
        }
      } else if (i === n - 1 && n >= 4) {
        for (let a = 1; a <= 2; a++) {
          for (let b = a + 1; b <= 3; b++) {
            const p1 = included[n - 1 - a]!;
            const p2 = included[n - 1 - b]!;
            const dx = p1.x - p2.x;
            if (Math.abs(dx) > 1e-12) {
              preds.push(p1.y + ((pt.x - p1.x) / dx) * (p1.y - p2.y));
            }
          }
        }
      } else {
        preds.push(pt.y);
      }
    }
    preds.sort((a, b) => a - b);
    const mid = Math.floor(preds.length / 2);
    const medPred =
      preds.length % 2 === 1 ? preds[mid]! : 0.5 * (preds[mid - 1]! + preds[mid]!);
    residuals[i] = Math.abs(pt.y - medPred);
  }

  const sortedRes = residuals.slice().sort((a, b) => a - b);
  const medRes = sortedRes[Math.floor(sortedRes.length / 2)]!;
  const absDevs = residuals.map((r) => Math.abs(r - medRes)).sort((a, b) => a - b);
  const mad = absDevs[Math.floor(absDevs.length / 2)]!;
  const robustSigma = Math.max(1.4826 * mad, 1.4826 * medRes, 0.004 * ySpan);
  const absFloor = 0.04 * ySpan;

  const outlierIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = residuals[i]!;
    if (r > Math.max(absFloor, medRes + threshold * robustSigma)) {
      outlierIds.push(included[i]!.id);
    }
  }
  return outlierIds;
}

/**
 * Evaluate y(x) and dy/dx(x) at an arbitrary query X coordinate using both PCHIP
 * interpolation of the digitized points and the active fitted curve (when present).
 */
export function evaluateAtX(
  points: readonly DigitizedPoint[],
  queryX: number,
  activeFit?: CurveFitResult | null,
): {
  x: number;
  yInterp: number | null;
  dydx: number | null;
  yFit: number | null;
  outOfRange: boolean;
} {
  if (!Number.isFinite(queryX)) {
    return { x: queryX, yInterp: null, dydx: null, yFit: null, outOfRange: true };
  }

  const pts = getSortedIncludedXY(points);
  let yInterp: number | null = null;
  let dydx: number | null = null;
  let outOfRange = true;

  if (pts.length >= 2) {
    const xMin = pts[0]!.x;
    const xMax = pts[pts.length - 1]!.x;
    outOfRange = queryX < xMin || queryX > xMax;
    const clampedX = Math.max(xMin, Math.min(xMax, queryX));
    const res = interpolateCurve(pts, [clampedX], 'pchip');
    yInterp = res[0]?.y ?? null;

    const span = Math.max(xMax - xMin, 1e-9);
    const eps = Math.min(span * 1e-4, 1e-4);
    const xL = Math.max(xMin, clampedX - eps);
    const xR = Math.min(xMax, clampedX + eps);
    if (xR > xL + 1e-12) {
      const pair = interpolateCurve(pts, [xL, xR], 'pchip');
      if (pair.length === 2) {
        dydx = (pair[1]!.y - pair[0]!.y) / (xR - xL);
      }
    } else {
      const derivs = differentiateDataset(points as DigitizedPoint[], { method: 'central' });
      if (derivs.length > 0) dydx = derivs[0]!.dydx;
    }
  } else if (pts.length === 1) {
    outOfRange = Math.abs(queryX - pts[0]!.x) > 1e-12;
    yInterp = pts[0]!.y;
  }

  let yFit: number | null = null;
  if (activeFit && activeFit.curvePoints.length >= 2) {
    const fp = activeFit.curvePoints;
    const fMin = fp[0]!.x;
    const fMax = fp[fp.length - 1]!.x;
    if (queryX >= fMin - 1e-9 && queryX <= fMax + 1e-9) {
      const interpFit = interpolateCurve(fp, [Math.max(fMin, Math.min(fMax, queryX))], 'linear');
      yFit = interpFit[0]?.y ?? null;
    }
  }

  return { x: queryX, yInterp, dydx, yFit, outOfRange };
}

/**
 * Single-series scientific math transforms (returns clean transformed XY coordinates).
 */
export function transformSeriesSingle(
  points: readonly DigitizedPoint[],
  op: SingleSeriesTransformOp,
  params?: { scaleY?: number; offsetY?: number; scaleX?: number; offsetX?: number; windowSize?: 5 | 7 | 9 | 11 },
): { points: CleanXYPoint[]; suffix: string } {
  const pts = getSortedIncludedXY(points);
  if (pts.length === 0) return { points: [], suffix: op };

  switch (op) {
    case 'normalize-01': {
      let yMin = Number.POSITIVE_INFINITY;
      let yMax = Number.NEGATIVE_INFINITY;
      for (const p of pts) {
        if (p.y < yMin) yMin = p.y;
        if (p.y > yMax) yMax = p.y;
      }
      const span = yMax - yMin;
      return {
        points: pts.map((p) => ({ x: p.x, y: span > 1e-12 ? (p.y - yMin) / span : 0 })),
        suffix: 'norm 0-1',
      };
    }
    case 'normalize-peak': {
      let maxAbs = 0;
      for (const p of pts) maxAbs = Math.max(maxAbs, Math.abs(p.y));
      return {
        points: pts.map((p) => ({ x: p.x, y: maxAbs > 1e-12 ? p.y / maxAbs : p.y })),
        suffix: 'norm peak',
      };
    }
    case 'baseline-linear': {
      if (pts.length < 2) return { points: pts, suffix: 'baseline sub' };
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      const dx = last.x - first.x;
      return {
        points: pts.map((p) => {
          const t = Math.abs(dx) > 1e-12 ? (p.x - first.x) / dx : 0;
          const base = first.y + t * (last.y - first.y);
          return { x: p.x, y: p.y - base };
        }),
        suffix: 'baseline sub',
      };
    }
    case 'y-over-x':
      return {
        points: pts
          .filter((p) => Math.abs(p.x) > 1e-12)
          .map((p) => ({ x: p.x, y: p.y / p.x })),
        suffix: 'y/x',
      };
    case 'inv-x':
      return {
        points: pts
          .filter((p) => Math.abs(p.x) > 1e-12)
          .map((p) => ({ x: 1 / p.x, y: p.y }))
          .sort((a, b) => a.x - b.x),
        suffix: 'vs 1/x',
      };
    case 'inv-y':
      return {
        points: pts
          .filter((p) => Math.abs(p.y) > 1e-12)
          .map((p) => ({ x: p.x, y: 1 / p.y })),
        suffix: '1/y',
      };
    case 'ln-y':
      return {
        points: pts
          .filter((p) => p.y > 0)
          .map((p) => ({ x: p.x, y: Math.log(p.y) })),
        suffix: 'ln(y)',
      };
    case 'log10-y':
      return {
        points: pts
          .filter((p) => p.y > 0)
          .map((p) => ({ x: p.x, y: Math.log10(p.y) })),
        suffix: 'log10(y)',
      };
    case 'scale-offset': {
      const sy = params?.scaleY ?? 1;
      const oy = params?.offsetY ?? 0;
      const sx = params?.scaleX ?? 1;
      const ox = params?.offsetX ?? 0;
      return {
        points: pts.map((p) => ({ x: p.x * sx + ox, y: p.y * sy + oy })),
        suffix: 'scaled',
      };
    }
    case 'savgol-smooth':
      return {
        points: smoothSeriesSavitzkyGolay(points, params?.windowSize ?? 7),
        suffix: 'smoothed',
      };
  }
}

/**
 * Combine two digitized series (A op B) over their overlapping X domain by PCHIP-interpolating
 * series B onto series A's X coordinates.
 */
export function combineTwoSeries(
  pointsA: readonly DigitizedPoint[],
  pointsB: readonly DigitizedPoint[],
  op: TwoSeriesCombineOp,
): CleanXYPoint[] {
  const a = getSortedIncludedXY(pointsA);
  const b = getSortedIncludedXY(pointsB);
  if (a.length === 0 || b.length < 2) return [];

  const bMin = b[0]!.x;
  const bMax = b[b.length - 1]!.x;
  const overlapA = a.filter((pt) => pt.x >= bMin - 1e-9 && pt.x <= bMax + 1e-9);
  if (overlapA.length === 0) return [];

  const queryX = overlapA.map((pt) => Math.max(bMin, Math.min(bMax, pt.x)));
  const bInterp = interpolateCurve(b, queryX, 'pchip');

  const out: CleanXYPoint[] = [];
  for (let i = 0; i < overlapA.length; i++) {
    const x = overlapA[i]!.x;
    const ya = overlapA[i]!.y;
    const yb = bInterp[i]!.y;
    let y: number;
    switch (op) {
      case 'subtract':
        y = ya - yb;
        break;
      case 'add':
        y = ya + yb;
        break;
      case 'multiply':
        y = ya * yb;
        break;
      case 'divide':
        if (Math.abs(yb) < 1e-12) continue;
        y = ya / yb;
        break;
    }
    if (Number.isFinite(y)) out.push({ x, y });
  }
  return out;
}

/**
 * Parse pasted spreadsheet / CSV / TSV / Origin / Python numeric columns (`x, y [, yErr [, xErr]]`).
 */
export function parseTabularCsvText(rawText: string): ParsedCsvSeries {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const rows: ParsedCsvRow[] = [];
  let xLabel: string | undefined;
  let yLabel: string | undefined;
  let hasYErr = false;
  let hasXErr = false;
  let skippedLines = 0;
  let sawFirstDataRow = false;

  const splitCols = (line: string): string[] => {
    // Trimming a TSV line first would shift a missing leading column into X.
    const separator = ['\t', ',', ';'].find((sep) => line.includes(sep));
    const cells = separator ? line.split(separator) : line.trim().split(/\s+/);
    return cells.map((c) => c.trim().replace(/^"|"$/g, '').trim());
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed && !line.includes('\t')) continue;
    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('%')) {
      skippedLines++;
      continue;
    }

    const cols = splitCols(line);
    if (!cols[0] || !cols[1]) {
      skippedLines++;
      continue;
    }

    const x = Number(cols[0]);
    const y = Number(cols[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      // Treat first non-numeric multi-column row before data as column header
      if (!sawFirstDataRow && !xLabel && cols[0] && cols[1]) {
        xLabel = cols[0];
        yLabel = cols[1];
      } else {
        skippedLines++;
      }
      continue;
    }

    sawFirstDataRow = true;
    const row: ParsedCsvRow = { x, y };
    if (cols.length >= 3 && cols[2] !== '') {
      const ye = Number(cols[2]);
      if (Number.isFinite(ye) && ye >= 0) {
        row.yErr = ye;
        if (ye > 0) hasYErr = true;
      }
    }
    if (cols.length >= 4 && cols[3] !== '') {
      const xe = Number(cols[3]);
      if (Number.isFinite(xe) && xe >= 0) {
        row.xErr = xe;
        if (xe > 0) hasXErr = true;
      }
    }
    rows.push(row);
  }

  return { rows, xLabel, yLabel, hasYErr, hasXErr, skippedLines };
}
