import type { DerivativePoint, DigitizedPoint, IntegrationResult } from '../../types/domain.ts';

interface CleanXY {
  x: number;
  y: number;
}

function getSortedIncluded(points: DigitizedPoint[]): CleanXY[] {
  const valid = points
    .filter((p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => a.x - b.x);

  if (valid.length <= 1) return valid;

  // Average exact duplicate x coordinates so quadrature and derivatives remain well-posed
  const deduped: CleanXY[] = [];
  let i = 0;
  while (i < valid.length) {
    const x0 = valid[i]!.x;
    let ySum = valid[i]!.y;
    let count = 1;
    let j = i + 1;
    while (j < valid.length && Math.abs(valid[j]!.x - x0) <= 1e-12 * Math.max(1, Math.abs(x0))) {
      ySum += valid[j]!.y;
      count += 1;
      j += 1;
    }
    deduped.push({ x: x0, y: ySum / count });
    i = j;
  }
  return deduped;
}

function simpsonUnequalPair(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const h0 = x1 - x0;
  const h1 = x2 - x1;
  if (h0 <= 0 || h1 <= 0) {
    return 0.5 * (y0 + y1) * h0 + 0.5 * (y1 + y2) * h1;
  }
  const hSum = h0 + h1;
  const c0 = 2 - h1 / h0;
  const c1 = (hSum * hSum) / (h0 * h1);
  const c2 = 2 - h0 / h1;
  return (hSum / 6) * (c0 * y0 + c1 * y1 + c2 * y2);
}

/**
 * Exact quadratic integral over the last interval [x1, x2] using points (x0, y0), (x1, y1), (x2, y2).
 */
function simpsonLastInterval(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const h0 = x1 - x0;
  const h1 = x2 - x1;
  if (h0 <= 0 || h1 <= 0) return 0.5 * (y1 + y2) * h1;
  const hSum = h0 + h1;
  const alpha = (2 * h1 * h1 + 3 * h0 * h1) / (6 * hSum);
  const beta = (h1 * h1 + 3 * h0 * h1) / (6 * h0);
  const eta = (h1 * h1 * h1) / (6 * h0 * hSum);
  return alpha * y2 + beta * y1 - eta * y0;
}

/**
 * Exact quadratic integral over the first interval [x0, x1] using points (x0, y0), (x1, y1), (x2, y2).
 */
function simpsonFirstInterval(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const h0 = x1 - x0;
  const h1 = x2 - x1;
  if (h0 <= 0 || h1 <= 0) return 0.5 * (y0 + y1) * h0;
  const hSum = h0 + h1;
  const alpha = (2 * h0 * h0 + 3 * h0 * h1) / (6 * hSum);
  const beta = (h0 * h0 + 3 * h0 * h1) / (6 * h1);
  const eta = (h0 * h0 * h0) / (6 * h1 * hSum);
  return alpha * y0 + beta * y1 - eta * y2;
}

/**
 * Compute numerical definite integral via Trapezoidal rule and unequal-interval Composite Simpson's rule.
 */
export function integrateDataset(points: DigitizedPoint[]): IntegrationResult {
  const pts = getSortedIncluded(points);
  const n = pts.length;
  if (n === 0) {
    return {
      trapezoidal: 0,
      simpson: 0,
      xMin: Number.NaN,
      xMax: Number.NaN,
      nIntervals: 0,
      cumulative: [],
    };
  }
  if (n === 1) {
    return {
      trapezoidal: 0,
      simpson: 0,
      xMin: pts[0]!.x,
      xMax: pts[0]!.x,
      nIntervals: 0,
      cumulative: [{ x: pts[0]!.x, area: 0 }],
    };
  }

  let trap = 0;
  const cumulative: Array<{ x: number; area: number }> = [{ x: pts[0]!.x, area: 0 }];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    trap += 0.5 * (p0.y + p1.y) * (p1.x - p0.x);
    cumulative.push({ x: p1.x, area: trap });
  }

  const nIntervals = n - 1;
  let simpson = 0;
  if (nIntervals === 1) {
    simpson = trap;
  } else if (nIntervals % 2 === 0) {
    for (let i = 0; i < n - 2; i += 2) {
      simpson += simpsonUnequalPair(
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
        pts[i + 2]!.x,
        pts[i + 2]!.y,
      );
    }
  } else {
    // Symmetric average of left-odd and right-odd unequal-interval composite Simpson
    // (matches SciPy's simpson rule: exact for cubics on uniform grids and quadratics on arbitrary grids)
    let leftRule = simpsonFirstInterval(
      pts[0]!.x,
      pts[0]!.y,
      pts[1]!.x,
      pts[1]!.y,
      pts[2]!.x,
      pts[2]!.y,
    );
    for (let i = 1; i < n - 2; i += 2) {
      leftRule += simpsonUnequalPair(
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
        pts[i + 2]!.x,
        pts[i + 2]!.y,
      );
    }

    let rightRule = 0;
    for (let i = 0; i < n - 3; i += 2) {
      rightRule += simpsonUnequalPair(
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
        pts[i + 2]!.x,
        pts[i + 2]!.y,
      );
    }
    rightRule += simpsonLastInterval(
      pts[n - 3]!.x,
      pts[n - 3]!.y,
      pts[n - 2]!.x,
      pts[n - 2]!.y,
      pts[n - 1]!.x,
      pts[n - 1]!.y,
    );
    simpson = 0.5 * (leftRule + rightRule);
  }

  return {
    trapezoidal: trap,
    simpson,
    xMin: pts[0]!.x,
    xMax: pts[n - 1]!.x,
    nIntervals,
    cumulative,
  };
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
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
      const factor = M[r]![col]! / pivot;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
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

function differentiateCentral(pts: readonly CleanXY[]): DerivativePoint[] {
  const n = pts.length;
  if (n === 0) return [];
  if (n === 1) {
    return [{ x: pts[0]!.x, y: pts[0]!.y, dydx: 0, d2ydx2: 0 }];
  }
  if (n === 2) {
    const slope = (pts[1]!.y - pts[0]!.y) / (pts[1]!.x - pts[0]!.x);
    return [
      { x: pts[0]!.x, y: pts[0]!.y, dydx: slope, d2ydx2: 0 },
      { x: pts[1]!.x, y: pts[1]!.y, dydx: slope, d2ydx2: 0 },
    ];
  }

  const out: DerivativePoint[] = new Array<DerivativePoint>(n);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      const x0 = pts[0]!.x;
      const x1 = pts[1]!.x;
      const x2 = pts[2]!.x;
      const h0 = x1 - x0;
      const h1 = x2 - x1;
      const hSum = h0 + h1;
      const dydx =
        (-(2 * h0 + h1) / (h0 * hSum)) * pts[0]!.y +
        (hSum / (h0 * h1)) * pts[1]!.y -
        (h0 / (h1 * hSum)) * pts[2]!.y;
      const d2ydx2 = (2 / hSum) * ((pts[2]!.y - pts[1]!.y) / h1 - (pts[1]!.y - pts[0]!.y) / h0);
      out[0] = { x: x0, y: pts[0]!.y, dydx, d2ydx2 };
    } else if (i === n - 1) {
      const x0 = pts[n - 3]!.x;
      const x1 = pts[n - 2]!.x;
      const x2 = pts[n - 1]!.x;
      const h0 = x1 - x0;
      const h1 = x2 - x1;
      const hSum = h0 + h1;
      const dydx =
        (h1 / (h0 * hSum)) * pts[n - 3]!.y -
        (hSum / (h0 * h1)) * pts[n - 2]!.y +
        ((h0 + 2 * h1) / (h1 * hSum)) * pts[n - 1]!.y;
      const d2ydx2 =
        (2 / hSum) * ((pts[n - 1]!.y - pts[n - 2]!.y) / h1 - (pts[n - 2]!.y - pts[n - 3]!.y) / h0);
      out[n - 1] = { x: x2, y: pts[n - 1]!.y, dydx, d2ydx2 };
    } else {
      const h0 = pts[i]!.x - pts[i - 1]!.x;
      const h1 = pts[i + 1]!.x - pts[i]!.x;
      const hSum = h0 + h1;
      const dydx =
        (-h1 / (h0 * hSum)) * pts[i - 1]!.y +
        ((h1 - h0) / (h0 * h1)) * pts[i]!.y +
        (h0 / (h1 * hSum)) * pts[i + 1]!.y;
      const d2ydx2 =
        (2 / hSum) * ((pts[i + 1]!.y - pts[i]!.y) / h1 - (pts[i]!.y - pts[i - 1]!.y) / h0);
      out[i] = { x: pts[i]!.x, y: pts[i]!.y, dydx, d2ydx2 };
    }
  }
  return out;
}

/**
 * Generalized local polynomial Savitzky-Golay derivative (exact on both uniform
 * and non-uniform grids, degree 3 cubic smoothing for windows 5/7/9/11).
 */
function differentiateSavitzkyGolay(pts: readonly CleanXY[], windowSize: number): DerivativePoint[] {
  const n = pts.length;
  if (n < 4) return differentiateCentral(pts);

  const W = Math.min(n, Math.max(5, windowSize));
  const half = Math.floor(W / 2);
  const degree = Math.min(3, W - 1);
  const m = degree + 1;

  const out: DerivativePoint[] = new Array<DerivativePoint>(n);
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
      out[i] = { x: xi, y: pts[i]!.y, dydx: 0, d2ydx2: 0 };
      continue;
    }

    // Assemble normal equations (V^T V) c = V^T y in scaled local coordinate u = (x - xi) / scale
    const ata: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
    const aty: number[] = new Array<number>(m).fill(0);

    for (let j = start; j <= end; j++) {
      const u = (pts[j]!.x - xi) / scale;
      const yj = pts[j]!.y;
      const powers = new Array<number>(m);
      powers[0] = 1;
      for (let p = 1; p < m; p++) {
        powers[p] = powers[p - 1]! * u;
      }
      for (let r = 0; r < m; r++) {
        aty[r] = aty[r]! + powers[r]! * yj;
        for (let c = 0; c < m; c++) {
          ata[r]![c] = ata[r]![c]! + powers[r]! * powers[c]!;
        }
      }
    }

    const coeffs = solveLinearSystem(ata, aty);
    if (!coeffs) {
      const fallback = differentiateCentral(pts);
      return fallback;
    }

    const dydx = (coeffs[1] ?? 0) / scale;
    const d2ydx2 = (2 * (coeffs[2] ?? 0)) / (scale * scale);
    out[i] = { x: xi, y: pts[i]!.y, dydx, d2ydx2 };
  }

  return out;
}

/**
 * Compute first (dy/dx) and second (d2y/dx2) numerical derivatives using
 * non-uniform central divided differences or Savitzky-Golay polynomial filtering.
 */
export function differentiateDataset(
  points: DigitizedPoint[],
  options?: { method?: 'central' | 'savitzky-golay'; windowSize?: 5 | 7 | 9 | 11 },
): DerivativePoint[] {
  const pts = getSortedIncluded(points);
  const method = options?.method ?? 'central';
  const windowSize = options?.windowSize ?? 5;
  if (method === 'savitzky-golay') {
    return differentiateSavitzkyGolay(pts, windowSize);
  }
  return differentiateCentral(pts);
}
