import type { DatasetStats, DigitizedPoint } from '../../types/domain.ts';

function sortedQuantile(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0] ?? Number.NaN;
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  const vLo = sorted[lo] ?? 0;
  const vHi = sorted[hi] ?? vLo;
  return vLo + frac * (vHi - vLo);
}

/**
 * Compute robust descriptive statistics on digitized points, respecting `excluded` flags.
 */
export function computeDatasetStats(points: DigitizedPoint[]): DatasetStats {
  const nTotal = points.length;
  let nExcluded = 0;
  const included: DigitizedPoint[] = [];

  for (const pt of points) {
    if (pt.excluded) {
      nExcluded += 1;
      continue;
    }
    if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      included.push(pt);
    }
  }

  const nIncluded = included.length;
  if (nIncluded === 0) {
    return {
      nTotal,
      nIncluded: 0,
      nExcluded,
      xMin: Number.NaN,
      xMax: Number.NaN,
      yMin: Number.NaN,
      yMax: Number.NaN,
      yMean: Number.NaN,
      yMedian: Number.NaN,
      yStdDev: Number.NaN,
      yIqr: Number.NaN,
      isMonotonicX: true,
    };
  }

  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  let ySum = 0;
  const ys: number[] = new Array<number>(nIncluded);

  let nonDecreasing = true;
  let nonIncreasing = true;
  let prevX = included[0]!.x;

  for (let i = 0; i < nIncluded; i++) {
    const pt = included[i]!;
    if (pt.x < xMin) xMin = pt.x;
    if (pt.x > xMax) xMax = pt.x;
    if (pt.y < yMin) yMin = pt.y;
    if (pt.y > yMax) yMax = pt.y;
    ySum += pt.y;
    ys[i] = pt.y;
    if (i > 0) {
      if (pt.x < prevX) nonDecreasing = false;
      if (pt.x > prevX) nonIncreasing = false;
      prevX = pt.x;
    }
  }

  const yMean = ySum / nIncluded;
  let sumSq = 0;
  for (let i = 0; i < nIncluded; i++) {
    const diff = (ys[i] ?? 0) - yMean;
    sumSq += diff * diff;
  }
  const yStdDev = nIncluded > 1 ? Math.sqrt(sumSq / (nIncluded - 1)) : 0;

  ys.sort((a, b) => a - b);
  const yMedian = sortedQuantile(ys, 0.5);
  const q1 = sortedQuantile(ys, 0.25);
  const q3 = sortedQuantile(ys, 0.75);
  const yIqr = q3 - q1;

  return {
    nTotal,
    nIncluded,
    nExcluded,
    xMin,
    xMax,
    yMin,
    yMax,
    yMean,
    yMedian,
    yStdDev,
    yIqr,
    isMonotonicX: nonDecreasing || nonIncreasing,
  };
}
