import { isWasmReady, wasm_pchip_eval } from '../../wasm/bridge.ts';

export interface XYPoint {
  x: number;
  y: number;
}

/**
 * Deduplicate identical x-coordinates (averaging y) and return strictly increasing x knots.
 */
function prepareSortedKnots(points: Array<{ x: number; y: number }>): XYPoint[] {
  const valid = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .slice()
    .sort((a, b) => a.x - b.x);

  if (valid.length <= 1) return valid.map((p) => ({ x: p.x, y: p.y }));

  const knots: XYPoint[] = [];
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
    knots.push({ x: x0, y: ySum / count });
    i = j;
  }
  return knots;
}

function findInterval(knots: readonly XYPoint[], qx: number): number {
  const n = knots.length;
  if (qx <= knots[0]!.x) return 0;
  if (qx >= knots[n - 1]!.x) return n - 2;
  let lo = 0;
  let hi = n - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const xMid = knots[mid]!.x;
    const xNext = knots[mid + 1]!.x;
    if (qx >= xMid && qx <= xNext) return mid;
    if (qx < xMid) {
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return Math.max(0, Math.min(n - 2, lo));
}

function computeNaturalCubicSplineMoments(knots: readonly XYPoint[]): number[] {
  const n = knots.length;
  const M = new Array<number>(n).fill(0);
  if (n <= 2) return M;

  const h = new Array<number>(n - 1);
  const delta = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const hi = knots[i + 1]!.x - knots[i]!.x;
    h[i] = hi;
    delta[i] = (knots[i + 1]!.y - knots[i]!.y) / hi;
  }

  // Strictly diagonally dominant tridiagonal system for interior moments M[1..n-2]
  // h[i-1]*M[i-1] + 2*(h[i-1] + h[i])*M[i] + h[i]*M[i+1] = 6*(delta[i] - delta[i-1])
  const m = n - 2;
  const sub = new Array<number>(m).fill(0);
  const diag = new Array<number>(m).fill(0);
  const sup = new Array<number>(m).fill(0);
  const rhs = new Array<number>(m).fill(0);

  for (let k = 0; k < m; k++) {
    const i = k + 1;
    const hPrev = h[i - 1]!;
    const hCurr = h[i]!;
    sub[k] = hPrev;
    diag[k] = 2 * (hPrev + hCurr);
    sup[k] = hCurr;
    rhs[k] = 6 * (delta[i]! - delta[i - 1]!);
  }

  // Thomas algorithm (forward sweep)
  for (let k = 1; k < m; k++) {
    const w = sub[k]! / diag[k - 1]!;
    diag[k] = diag[k]! - w * sup[k - 1]!;
    rhs[k] = rhs[k]! - w * rhs[k - 1]!;
  }

  // Back substitution
  M[n - 2] = rhs[m - 1]! / diag[m - 1]!;
  for (let k = m - 2; k >= 0; k--) {
    M[k + 1] = (rhs[k]! - sup[k]! * M[k + 2]!) / diag[k]!;
  }

  return M;
}

function clampEndpointSlope(d: number, d0: number, d1: number): number {
  if (Math.sign(d) !== Math.sign(d0)) return 0;
  if (Math.sign(d0) !== Math.sign(d1) && Math.abs(d) > 3 * Math.abs(d0)) {
    return 3 * d0;
  }
  return d;
}

function computePchipSlopes(knots: readonly XYPoint[]): number[] {
  const n = knots.length;
  const d = new Array<number>(n).fill(0);
  if (n < 2) return d;

  const h = new Array<number>(n - 1);
  const delta = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const hi = knots[i + 1]!.x - knots[i]!.x;
    h[i] = hi;
    delta[i] = (knots[i + 1]!.y - knots[i]!.y) / hi;
  }

  if (n === 2) {
    d[0] = delta[0]!;
    d[1] = delta[0]!;
    return d;
  }

  // Interior slopes: Fritsch-Carlson weighted harmonic mean
  for (let k = 1; k < n - 1; k++) {
    const dPrev = delta[k - 1]!;
    const dCurr = delta[k]!;
    if (dPrev === 0 || dCurr === 0 || Math.sign(dPrev) !== Math.sign(dCurr)) {
      d[k] = 0;
    } else {
      const hPrev = h[k - 1]!;
      const hCurr = h[k]!;
      const w1 = 2 * hCurr + hPrev;
      const w2 = hCurr + 2 * hPrev;
      d[k] = (w1 + w2) / (w1 / dPrev + w2 / dCurr);
    }
  }

  // Non-centered three-point shape-preserving endpoint slopes (Moler / SciPy PCHIP)
  const h0 = h[0]!;
  const h1 = h[1]!;
  const d0Raw = ((2 * h0 + h1) * delta[0]! - h0 * delta[1]!) / (h0 + h1);
  d[0] = clampEndpointSlope(d0Raw, delta[0]!, delta[1]!);

  const hLast = h[n - 2]!;
  const hPrevLast = h[n - 3]!;
  const dnRaw =
    ((2 * hLast + hPrevLast) * delta[n - 2]! - hLast * delta[n - 3]!) / (hLast + hPrevLast);
  d[n - 1] = clampEndpointSlope(dnRaw, delta[n - 2]!, delta[n - 3]!);

  return d;
}

/**
 * Interpolate a 1D curve using Linear, Fritsch-Carlson PCHIP (monotone Hermite),
 * or true non-uniform Natural Cubic Spline (with exact inclusive right-endpoint evaluation,
 * resolving WPD's uniform-knot and dropped-right-endpoint bugs).
 */
export function interpolateCurve(
  points: Array<{ x: number; y: number }>,
  queryX: number[],
  method: 'pchip' | 'cubic-spline' | 'linear',
): Array<{ x: number; y: number }> {
  const knots = prepareSortedKnots(points);
  const n = knots.length;
  if (n === 0 || queryX.length === 0) return [];
  if (n === 1) {
    const y0 = knots[0]!.y;
    return queryX.map((x) => ({ x, y: y0 }));
  }

  const xFirst = knots[0]!.x;
  const yFirst = knots[0]!.y;
  const xLast = knots[n - 1]!.x;
  const yLast = knots[n - 1]!.y;

  if (method === 'linear') {
    return queryX.map((qx) => {
      if (qx === xFirst) return { x: qx, y: yFirst };
      if (qx === xLast) return { x: qx, y: yLast };
      const i = findInterval(knots, qx);
      const p0 = knots[i]!;
      const p1 = knots[i + 1]!;
      const t = (qx - p0.x) / (p1.x - p0.x);
      return { x: qx, y: p0.y + t * (p1.y - p0.y) };
    });
  }

  if (method === 'pchip') {
    if (isWasmReady()) {
      const xs = new Float64Array(n);
      const ys = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = knots[i]!.x;
        ys[i] = knots[i]!.y;
      }
      const qArr = new Float64Array(queryX);
      const evaluated = wasm_pchip_eval(xs, ys, qArr);
      return queryX.map((qx, idx) => ({
        x: qx,
        y: qx === xFirst ? yFirst : qx === xLast ? yLast : evaluated[idx]!,
      }));
    }
    const slopes = computePchipSlopes(knots);
    return queryX.map((qx) => {
      if (qx === xFirst) return { x: qx, y: yFirst };
      if (qx === xLast) return { x: qx, y: yLast };
      const i = findInterval(knots, qx);
      const p0 = knots[i]!;
      const p1 = knots[i + 1]!;
      const hi = p1.x - p0.x;
      const s = (qx - p0.x) / hi;
      const s2 = s * s;
      const s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const y = h00 * p0.y + h10 * hi * slopes[i]! + h01 * p1.y + h11 * hi * slopes[i + 1]!;
      return { x: qx, y };
    });
  }

  // method === 'cubic-spline': True non-uniform Natural Cubic Spline
  const M = computeNaturalCubicSplineMoments(knots);
  return queryX.map((qx) => {
    if (qx === xFirst) return { x: qx, y: yFirst };
    if (qx === xLast) return { x: qx, y: yLast };
    const i = findInterval(knots, qx);
    const p0 = knots[i]!;
    const p1 = knots[i + 1]!;
    const hi = p1.x - p0.x;
    const mi = M[i]!;
    const mNext = M[i + 1]!;
    const t = qx - p0.x;
    const a = p0.y;
    const b = (p1.y - p0.y) / hi - (hi / 6) * (2 * mi + mNext);
    const c = mi / 2;
    const d = (mNext - mi) / (6 * hi);
    const y = a + t * (b + t * (c + t * d));
    return { x: qx, y };
  });
}
