import type {
  CurveFitResult,
  DigitizedPoint,
  FitModelType,
  FitParameter,
} from '../../types/domain.ts';
import { compileCustomFormula } from './formulaParser.ts';

interface FitDatum {
  id: string;
  x: number;
  y: number;
  /** Weight = 1 / sigma^2 (1 for unweighted OLS) */
  w: number;
}

interface FitDomainBounds {
  xMin: number;
  xMax: number;
  xSpan: number;
}

interface NonlinearModelSpec {
  paramNames: string[];
  evalFn(x: number, p: readonly number[]): number;
  jacobianRow(x: number, p: readonly number[]): number[];
  initialGuesses(data: readonly FitDatum[]): number[][];
  formatEquation(p: readonly number[]): string;
  formatLatex?(p: readonly number[]): string;
  clampParams?(p: number[], bounds: FitDomainBounds): number[];
}

function approxT975(dof: number): number {
  if (dof <= 0) return 1.96;
  if (dof === 1) return 12.706;
  if (dof === 2) return 4.303;
  if (dof === 3) return 3.182;
  if (dof === 4) return 2.776;
  if (dof === 5) return 2.571;
  if (dof <= 8) return 2.306;
  if (dof <= 12) return 2.179;
  if (dof <= 20) return 2.086;
  if (dof <= 30) return 2.042;
  return 1.96 + 2.4 / dof;
}

function evalBandHalfWidth(jRow: readonly number[], cov: readonly (readonly number[])[] | null, tCrit: number): number {
  if (!cov) return Number.NaN;
  const m = jRow.length;
  let variance = 0;
  for (let a = 0; a < m; a++) {
    const ja = jRow[a] ?? 0;
    const row = cov[a];
    if (!row || !Number.isFinite(ja)) continue;
    for (let b = 0; b < m; b++) {
      const jb = jRow[b] ?? 0;
      const c = row[b] ?? 0;
      if (Number.isFinite(jb) && Number.isFinite(c)) {
        variance += ja * c * jb;
      }
    }
  }
  if (!Number.isFinite(variance) || variance < 0) return 0;
  return tCrit * Math.sqrt(variance);
}

function fmtCoeff(v: number): string {
  if (!Number.isFinite(v)) return 'NaN';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 1e-3 && abs < 1e5) return Number(v.toPrecision(5)).toString();
  return v.toExponential(4);
}

function fmtSigned(v: number, first = false): string {
  const absStr = fmtCoeff(Math.abs(v));
  if (first) return v < 0 ? `-${absStr}` : absStr;
  return v < 0 ? ` - ${absStr}` : ` + ${absStr}`;
}

/**
 * Solve linear system Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r]![col]!);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-18) return null;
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
 * Invert an m x m matrix via Gauss-Jordan elimination with partial pivoting.
 */
function invertMatrix(A: number[][]): number[][] | null {
  const n = A.length;
  const aug = A.map((row, i) => {
    const idRow = new Array<number>(n).fill(0);
    idRow[i] = 1;
    return [...row, ...idRow];
  });

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(aug[r]![col]!);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-18) return null;
    if (pivotRow !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivotRow]!;
      aug[pivotRow] = tmp;
    }
    const pivot = aug[col]![col]!;
    for (let c = 0; c < 2 * n; c++) {
      aug[col]![c] = aug[col]![c]! / pivot;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = aug[r]![col]!;
      for (let c = 0; c < 2 * n; c++) {
        aug[r]![c] = aug[r]![c]! - f * aug[col]![c]!;
      }
    }
  }

  return aug.map((row) => row.slice(n));
}

/**
 * Householder QR least squares solver for overdetermined m x p system X * beta ≈ y.
 * Returns parameter vector beta and R^-1 for exact covariance computation.
 */
function solveQrLeastSquares(
  X: number[][],
  y: number[],
): { beta: number[]; covUnscaled: number[][] | null } | null {
  const m = X.length;
  const p = X[0]?.length ?? 0;
  if (m < p || p === 0) return null;

  const R = X.map((row) => row.slice());
  const qty = y.slice();

  for (let k = 0; k < p; k++) {
    let norm2 = 0;
    for (let i = k; i < m; i++) {
      const v = R[i]![k]!;
      norm2 += v * v;
    }
    const norm = Math.sqrt(norm2);
    if (norm < 1e-15) return null;

    const rkk = R[k]![k]!;
    const alpha = rkk >= 0 ? -norm : norm;
    const v = new Array<number>(m - k);
    v[0] = rkk - alpha;
    let vNorm2 = v[0]! * v[0]!;
    for (let i = k + 1; i < m; i++) {
      const val = R[i]![k]!;
      v[i - k] = val;
      vNorm2 += val * val;
    }
    if (vNorm2 < 1e-30) continue;

    for (let j = k; j < p; j++) {
      let dot = 0;
      for (let i = k; i < m; i++) {
        dot += v[i - k]! * R[i]![j]!;
      }
      const scale = (2 * dot) / vNorm2;
      for (let i = k; i < m; i++) {
        R[i]![j] = R[i]![j]! - scale * v[i - k]!;
      }
    }

    let dotY = 0;
    for (let i = k; i < m; i++) {
      dotY += v[i - k]! * qty[i]!;
    }
    const scaleY = (2 * dotY) / vNorm2;
    for (let i = k; i < m; i++) {
      qty[i] = qty[i]! - scaleY * v[i - k]!;
    }
  }

  // Back-substitute upper triangular R[0..p-1][0..p-1]
  const beta = new Array<number>(p).fill(0);
  for (let i = p - 1; i >= 0; i--) {
    let sum = qty[i]!;
    for (let j = i + 1; j < p; j++) {
      sum -= R[i]![j]! * beta[j]!;
    }
    const diag = R[i]![i]!;
    if (Math.abs(diag) < 1e-15) return null;
    beta[i] = sum / diag;
  }

  // Compute (R^T R)^-1 = R^-1 (R^-1)^T
  const rMat = R.slice(0, p).map((row) => row.slice(0, p));
  const rInv = invertMatrix(rMat);
  let covUnscaled: number[][] | null = null;
  if (rInv) {
    covUnscaled = Array.from({ length: p }, (_, r) =>
      Array.from({ length: p }, (_, c) => {
        let s = 0;
        for (let k = 0; k < p; k++) {
          s += rInv[r]![k]! * rInv[c]![k]!;
        }
        return s;
      }),
    );
  }
  return { beta, covUnscaled };
}

function fitLinearExact(data: readonly FitDatum[]): {
  params: number[];
  stdErrors: number[];
  covMatrix: number[][] | null;
  evalFn: (x: number) => number;
  jacobianAt: (x: number) => number[];
  equationText: string;
  latexEquation: string;
} {
  const X = data.map((d) => {
    const sw = Math.sqrt(d.w);
    return [d.x * sw, sw];
  });
  const y = data.map((d) => d.y * Math.sqrt(d.w));
  const solved = solveQrLeastSquares(X, y);
  const a = solved?.beta[0] ?? 0;
  const b = solved?.beta[1] ?? (data.reduce((acc, d) => acc + d.y, 0) / Math.max(1, data.length));

  let sse = 0;
  for (const d of data) {
    const r = d.y - (a * d.x + b);
    sse += d.w * r * r;
  }
  const dof = data.length - 2;
  const s2 = dof > 0 ? sse / dof : 0;
  const cov = solved?.covUnscaled ?? null;
  const covMatrix =
    cov && dof > 0 ? cov.map((row) => row.map((v) => s2 * v)) : null;
  const seA = covMatrix ? Math.sqrt(Math.max(0, covMatrix[0]![0]!)) : 0;
  const seB = covMatrix ? Math.sqrt(Math.max(0, covMatrix[1]![1]!)) : 0;

  return {
    params: [a, b],
    stdErrors: [seA, seB],
    covMatrix,
    evalFn: (x: number) => a * x + b,
    jacobianAt: (x: number) => [x, 1],
    equationText: `y = ${fmtSigned(a, true)}*x${fmtSigned(b)}`,
    latexEquation: `y = ${fmtSigned(a, true)}\\,x${fmtSigned(b)}`,
  };
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let res = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) {
    res = (res * (n - i + 1)) / i;
  }
  return res;
}

function fitPolynomialExact(
  data: readonly FitDatum[],
  degree: number,
): {
  params: number[];
  stdErrors: number[];
  covMatrix: number[][] | null;
  evalFn: (x: number) => number;
  jacobianAt: (x: number) => number[];
  equationText: string;
  latexEquation: string;
} {
  const d = Math.max(1, Math.min(6, Math.min(degree, data.length - 1)));
  const p = d + 1;

  // Center and scale x to u = (x - xMean) / xScale for rock-solid QR conditioning
  const xMean = data.reduce((acc, pt) => acc + pt.x, 0) / data.length;
  let xSpan = 0;
  for (const pt of data) {
    const dist = Math.abs(pt.x - xMean);
    if (dist > xSpan) xSpan = dist;
  }
  const xScale = xSpan > 1e-12 ? xSpan : 1;

  const X = data.map((pt) => {
    const sw = Math.sqrt(pt.w);
    const u = (pt.x - xMean) / xScale;
    const row = new Array<number>(p);
    row[0] = sw;
    for (let k = 1; k < p; k++) {
      row[k] = row[k - 1]! * u;
    }
    return row;
  });
  const y = data.map((pt) => pt.y * Math.sqrt(pt.w));
  const solved = solveQrLeastSquares(X, y);
  const uCoeffs = solved?.beta ?? new Array<number>(p).fill(0);

  // Transform polynomial from u = (x - xMean)/xScale back to monomial x^j via linear map T: c = T * uCoeffs
  // u^k = (1/xScale^k) * sum_{j=0}^k binom(k, j) * (-xMean)^(k-j) * x^j
  const T: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  for (let k = 0; k < p; k++) {
    const invScaleK = Math.pow(xScale, -k);
    for (let j = 0; j <= k; j++) {
      T[j]![k] = invScaleK * binomial(k, j) * Math.pow(-xMean, k - j);
    }
  }

  const params = new Array<number>(p).fill(0);
  for (let j = 0; j < p; j++) {
    let s = 0;
    for (let k = 0; k < p; k++) {
      s += T[j]![k]! * uCoeffs[k]!;
    }
    params[j] = s;
  }

  // Evaluate in scaled coordinates for maximal numerical precision
  const evalFn = (x: number): number => {
    const u = (x - xMean) / xScale;
    let res = 0;
    for (let k = p - 1; k >= 0; k--) {
      res = res * u + uCoeffs[k]!;
    }
    return res;
  };

  let sse = 0;
  for (const pt of data) {
    const r = pt.y - evalFn(pt.x);
    sse += pt.w * r * r;
  }
  const dof = data.length - p;
  const s2 = dof > 0 ? sse / dof : 0;

  const stdErrors = new Array<number>(p).fill(0);
  let covUFull: number[][] | null = null;
  if (solved?.covUnscaled && dof > 0) {
    const covU = solved.covUnscaled;
    covUFull = covU.map((row) => row.map((v) => s2 * v));
    for (let j = 0; j < p; j++) {
      let variance = 0;
      for (let k = 0; k < p; k++) {
        for (let l = 0; l < p; l++) {
          variance += T[j]![k]! * covU[k]![l]! * T[j]![l]!;
        }
      }
      stdErrors[j] = Math.sqrt(Math.max(0, s2 * variance));
    }
  }

  // Evaluate Jacobian in well-conditioned scaled coordinate u to pair directly with covUFull
  const jacobianAt = (x: number): number[] => {
    const u = (x - xMean) / xScale;
    const row = new Array<number>(p);
    row[0] = 1;
    for (let k = 1; k < p; k++) {
      row[k] = row[k - 1]! * u;
    }
    return row;
  };

  const terms: string[] = [];
  const latexTerms: string[] = [];
  for (let j = d; j >= 0; j--) {
    const coeff = params[j]!;
    const signStr = fmtSigned(coeff, terms.length === 0);
    if (j === 0) {
      terms.push(signStr);
      latexTerms.push(signStr);
    } else if (j === 1) {
      terms.push(`${signStr}*x`);
      latexTerms.push(`${signStr}\\,x`);
    } else {
      terms.push(`${signStr}*x^${j}`);
      latexTerms.push(`${signStr}\\,x^{${j}}`);
    }
  }

  return {
    params,
    stdErrors,
    covMatrix: covUFull,
    evalFn,
    jacobianAt,
    equationText: `y = ${terms.join('')}`,
    latexEquation: `y = ${latexTerms.join('')}`,
  };
}

function computeSse(
  data: readonly FitDatum[],
  evalFn: (x: number, p: readonly number[]) => number,
  params: readonly number[],
): number {
  let sse = 0;
  for (const d of data) {
    const yHat = evalFn(d.x, params);
    if (!Number.isFinite(yHat)) return Number.POSITIVE_INFINITY;
    const r = d.y - yHat;
    sse += d.w * r * r;
  }
  return sse;
}

function runLevenbergMarquardt(
  data: readonly FitDatum[],
  spec: NonlinearModelSpec,
  initial: readonly number[],
  bounds: FitDomainBounds,
  maxIterations = 300,
): {
  params: number[];
  sse: number;
  converged: boolean;
  iterations: number;
  stdErrors: number[];
  covMatrix: number[][] | null;
} {
  const m = initial.length;
  let params = spec.clampParams ? spec.clampParams(initial.slice(), bounds) : initial.slice();
  let sse = computeSse(data, spec.evalFn, params);
  let lambda = 1e-3;
  let converged = false;
  let iter = 0;

  for (iter = 1; iter <= maxIterations; iter++) {
    const jtj: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
    const jtr: number[] = new Array<number>(m).fill(0);

    for (const d of data) {
      const yHat = spec.evalFn(d.x, params);
      const r = d.y - yHat;
      const w = d.w;
      const row = spec.jacobianRow(d.x, params);
      for (let a = 0; a < m; a++) {
        const ja = row[a] ?? 0;
        if (!Number.isFinite(ja)) continue;
        jtr[a] = jtr[a]! + w * ja * r;
        for (let b = a; b < m; b++) {
          const jb = row[b] ?? 0;
          if (!Number.isFinite(jb)) continue;
          jtj[a]![b] = jtj[a]![b]! + w * ja * jb;
        }
      }
    }
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < a; b++) {
        jtj[a]![b] = jtj[b]![a]!;
      }
    }

    let gradInf = 0;
    const rNorm = Math.sqrt(Math.max(sse, 0));
    let maxCosGrad = 0;
    let hasActiveCol = false;
    for (let a = 0; a < m; a++) {
      const g = Math.abs(jtr[a]!);
      if (g > gradInf) gradInf = g;
      const colNorm = Math.sqrt(Math.max(jtj[a]![a]!, 0));
      if (colNorm > 1e-15) {
        hasActiveCol = true;
        const denom = colNorm * rNorm;
        const cosG = denom > 1e-30 ? g / denom : 0;
        if (cosG > maxCosGrad) maxCosGrad = cosG;
      }
    }
    if (gradInf < 1e-12 || (hasActiveCol && rNorm > 0 && maxCosGrad < 1e-10)) {
      converged = true;
      break;
    }

    let accepted = false;
    for (let attempt = 0; attempt < 18; attempt++) {
      const damped = jtj.map((row, a) => {
        const copy = row.slice();
        const diag = Math.max(Math.abs(copy[a]!), 1e-8);
        copy[a] = copy[a]! + lambda * diag;
        return copy;
      });
      const step = solveLinear(damped, jtr);
      if (!step) {
        lambda = Math.min(lambda * 10, 1e14);
        continue;
      }

      const candidateRaw = params.map((v, idx) => v + step[idx]!);
      const candidate = spec.clampParams ? spec.clampParams(candidateRaw, bounds) : candidateRaw;
      const candSse = computeSse(data, spec.evalFn, candidate);

      if (Number.isFinite(candSse) && candSse < sse) {
        const relImprove = (sse - candSse) / Math.max(sse, 1e-18);
        let maxRelStep = 0;
        for (let a = 0; a < m; a++) {
          const rel = Math.abs(candidate[a]! - params[a]!) / (1 + Math.abs(params[a]!));
          if (rel > maxRelStep) maxRelStep = rel;
        }
        params = candidate;
        sse = candSse;
        lambda = Math.max(lambda / 3, 1e-12);
        accepted = true;
        if (relImprove < 1e-12 || maxRelStep < 1e-10 || sse < 1e-28) {
          converged = true;
        }
        break;
      } else {
        lambda = Math.min(lambda * 5, 1e14);
      }
    }

    if (converged || !accepted) {
      if (!accepted && (sse < 1e-20 || (hasActiveCol && maxCosGrad < 1e-6))) {
        converged = true;
      }
      break;
    }
  }

  // Compute covariance-derived parameter standard errors at converged solution
  const jtj: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  for (const d of data) {
    const w = d.w;
    const row = spec.jacobianRow(d.x, params);
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) {
        jtj[a]![b] = jtj[a]![b]! + w * (row[a] ?? 0) * (row[b] ?? 0);
      }
    }
  }
  const dof = data.length - m;
  const s2 = dof > 0 ? sse / dof : 0;
  const inv = invertMatrix(jtj);
  const stdErrors = new Array<number>(m).fill(0);
  let covMatrix: number[][] | null = null;
  if (inv && dof > 0) {
    covMatrix = inv.map((row) => row.map((v) => s2 * v));
    for (let a = 0; a < m; a++) {
      stdErrors[a] = Math.sqrt(Math.max(0, covMatrix[a]![a]!));
    }
  }

  return { params, sse, converged, iterations: iter, stdErrors, covMatrix };
}

function safeExp(v: number): number {
  return Math.exp(Math.max(-500, Math.min(500, v)));
}

function estimatePeakHeuristic(sorted: readonly FitDatum[]): {
  baseline: number;
  amplitude: number;
  center: number;
  smoothedCenter: number;
  centroidCenter: number;
  fwhm: number;
  yMin: number;
  yMax: number;
  xMin: number;
  xMax: number;
  xSpan: number;
} {
  const n = sorted.length;
  const xMin = sorted[0]!.x;
  const xMax = sorted[n - 1]!.x;
  const xSpan = Math.max(xMax - xMin, 1e-6);

  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 0; i < n; i++) {
    const y = sorted[i]!.y;
    if (y < yMin) {
      yMin = y;
      minIdx = i;
    }
    if (y > yMax) {
      yMax = y;
      maxIdx = i;
    }
  }

  const edgeCount = Math.max(1, Math.floor(n * 0.12));
  const edgeYs: number[] = [];
  for (let i = 0; i < edgeCount; i++) {
    edgeYs.push(sorted[i]!.y);
    edgeYs.push(sorted[n - 1 - i]!.y);
  }
  edgeYs.sort((a, b) => a - b);
  const baseline = edgeYs[Math.floor(edgeYs.length / 2)] ?? yMin;

  const posHeight = yMax - baseline;
  const negDepth = baseline - yMin;
  const isPositive = posHeight >= negDepth;
  const peakIdx = isPositive ? maxIdx : minIdx;
  const amplitude = isPositive ? posHeight || 1 : -(negDepth || 1);
  const center = sorted[peakIdx]!.x;

  // 5-point moving-median smoothed peak center (resistant to isolated outlier spikes)
  let smoothedCenter = center;
  let bestSmoothedDev = -1;
  const halfWin = n >= 7 ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    const winYs: number[] = [];
    for (let j = lo; j <= hi; j++) winYs.push(sorted[j]!.y);
    winYs.sort((a, b) => a - b);
    const med = winYs[Math.floor(winYs.length / 2)]!;
    const dev = isPositive ? med - baseline : baseline - med;
    if (dev > bestSmoothedDev) {
      bestSmoothedDev = dev;
      smoothedCenter = sorted[i]!.x;
    }
  }

  // Top-quartile intensity-weighted x-centroid (resistant to small high-y outlier clusters)
  const deviations = sorted.map((pt) => ({
    x: pt.x,
    w: Math.max(0, isPositive ? pt.y - baseline : baseline - pt.y),
  }));
  const sortedW = deviations.map((d) => d.w).sort((a, b) => a - b);
  const q75 = sortedW[Math.floor(0.75 * (sortedW.length - 1))] ?? 0;
  let sumWX = 0;
  let sumW = 0;
  for (const d of deviations) {
    if (d.w >= q75 && d.w > 0) {
      sumWX += d.w * d.x;
      sumW += d.w;
    }
  }
  const centroidCenter = sumW > 0 ? sumWX / sumW : smoothedCenter;

  const halfLevel = baseline + 0.5 * amplitude;

  let leftX = xMin;
  for (let i = peakIdx; i > 0; i--) {
    const yCurr = sorted[i]!.y;
    const yPrev = sorted[i - 1]!.y;
    if ((isPositive && yPrev <= halfLevel) || (!isPositive && yPrev >= halfLevel)) {
      const denom = yCurr - yPrev;
      const frac = Math.abs(denom) > 1e-12 ? (halfLevel - yPrev) / denom : 0.5;
      leftX = sorted[i - 1]!.x + frac * (sorted[i]!.x - sorted[i - 1]!.x);
      break;
    }
  }

  let rightX = xMax;
  for (let i = peakIdx; i < n - 1; i++) {
    const yCurr = sorted[i]!.y;
    const yNext = sorted[i + 1]!.y;
    if ((isPositive && yNext <= halfLevel) || (!isPositive && yNext >= halfLevel)) {
      const denom = yCurr - yNext;
      const frac = Math.abs(denom) > 1e-12 ? (halfLevel - yNext) / denom : 0.5;
      rightX = sorted[i + 1]!.x - frac * (sorted[i + 1]!.x - sorted[i]!.x);
      break;
    }
  }

  const rawFwhm = rightX - leftX;
  const fwhm = rawFwhm > 1e-6 * xSpan ? rawFwhm : 0.25 * xSpan;
  return {
    baseline,
    amplitude,
    center,
    smoothedCenter,
    centroidCenter,
    fwhm,
    yMin,
    yMax,
    xMin,
    xMax,
    xSpan,
  };
}

/**
 * Coarse 2D variable-projection scan over (center, width) returning the top global
 * peak initial guesses for Gaussian or Lorentzian shapes (immune to outlier spikes).
 */
function buildPeakVariableProjectionGuesses(
  sorted: readonly FitDatum[],
  basisFn: (x: number, center: number, width: number) => number,
  extraCenters: readonly number[],
  xMin: number,
  xSpan: number,
): number[][] {
  const centers: number[] = [];
  for (let k = 1; k <= 9; k++) {
    centers.push(xMin + (k / 10) * xSpan);
  }
  for (const c of extraCenters) {
    if (Number.isFinite(c)) centers.push(c);
  }
  const widthFractions = [0.05, 0.12, 0.22, 0.4];

  const scored: Array<{ params: number[]; sse: number }> = [];
  for (const c of centers) {
    for (const wf of widthFractions) {
      const w = Math.max(1e-4 * xSpan, wf * xSpan);
      const g = sorted.map((d) => basisFn(d.x, c, w));
      const vp = solveLinearBasisProjection(sorted, g);
      if (vp && Number.isFinite(vp.A) && Number.isFinite(vp.c) && Math.abs(vp.A) > 1e-12) {
        scored.push({ params: [vp.A, c, w, vp.c], sse: vp.sse });
      }
    }
  }
  scored.sort((a, b) => a.sse - b.sse);

  // Pick up to 3 distinct best centers from the VP scan
  const picked: number[][] = [];
  for (const item of scored) {
    const c = item.params[1]!;
    if (picked.every((p) => Math.abs(p[1]! - c) > 0.08 * xSpan)) {
      picked.push(item.params);
      if (picked.length >= 3) break;
    }
  }
  return picked;
}

/**
 * Solve linear variable projection y ≈ A * g(x) + c for a given basis evaluation g(x).
 */
function solveLinearBasisProjection(
  data: readonly FitDatum[],
  gValues: readonly number[],
): { A: number; c: number; sse: number } | null {
  const n = data.length;
  let sumG = 0;
  let sumG2 = 0;
  let sumY = 0;
  let sumGY = 0;
  for (let i = 0; i < n; i++) {
    const g = gValues[i]!;
    const y = data[i]!.y;
    if (!Number.isFinite(g)) return null;
    sumG += g;
    sumG2 += g * g;
    sumY += y;
    sumGY += g * y;
  }
  const det = n * sumG2 - sumG * sumG;
  if (Math.abs(det) < 1e-18) return null;
  const A = (n * sumGY - sumG * sumY) / det;
  const c = (sumG2 * sumY - sumG * sumGY) / det;
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i]!.y - (A * gValues[i]! + c);
    sse += r * r;
  }
  return { A, c, sse };
}

const EXPONENTIAL_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'k', 'c'],
  evalFn: (x, p) => p[0]! * safeExp(p[1]! * x) + p[2]!,
  jacobianRow: (x, p) => {
    const e = safeExp(p[1]! * x);
    return [e, p[0]! * x * e, 1];
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const xMin = sorted[0]!.x;
    const xMax = sorted[sorted.length - 1]!.x;
    const span = Math.max(xMax - xMin, 1e-6);
    const guesses: number[][] = [];

    // 1. Variable projection scan over candidate rates k
    const kCandidates = [
      -8 / span,
      -4 / span,
      -2 / span,
      -1 / span,
      -0.4 / span,
      -0.15 / span,
      0.15 / span,
      0.4 / span,
      1 / span,
      2 / span,
      4 / span,
      8 / span,
    ];
    let bestVp: { A: number; k: number; c: number; sse: number } | null = null;
    for (const k of kCandidates) {
      // Shift exponent relative to xMin to prevent overflow before translating A back
      const g = sorted.map((d) => safeExp(k * (d.x - xMin)));
      const vp = solveLinearBasisProjection(sorted, g);
      if (vp && (!bestVp || vp.sse < bestVp.sse)) {
        const A = vp.A * safeExp(-k * xMin);
        if (Number.isFinite(A)) {
          bestVp = { A, k, c: vp.c, sse: vp.sse };
        }
      }
    }
    if (bestVp) {
      guesses.push([bestVp.A, bestVp.k, bestVp.c]);
    }

    // 2. Direct log-linear guess assuming c = 0 (exact for pure exponentials)
    const allPos = sorted.every((d) => d.y > 0);
    const allNeg = sorted.every((d) => d.y < 0);
    if (allPos || allNeg) {
      const sign = allPos ? 1 : -1;
      const logData = sorted.map((d) => ({ id: d.id, x: d.x, y: Math.log(sign * d.y), w: 1 }));
      const lin = fitLinearExact(logData);
      const k = lin.params[0]!;
      const A = sign * safeExp(lin.params[1]!);
      if (Number.isFinite(A) && Number.isFinite(k)) {
        guesses.push([A, k, 0]);
      }
    }

    if (guesses.length === 0) {
      const yFirst = sorted[0]!.y;
      const yLast = sorted[sorted.length - 1]!.y;
      guesses.push([yFirst - yLast || 1, -1 / span, yLast]);
    }
    return guesses;
  },
  formatEquation: (p) => `y = ${fmtSigned(p[0]!, true)}*exp(${fmtCoeff(p[1]!)}*x)${fmtSigned(p[2]!)}`,
  formatLatex: (p) => `y = ${fmtSigned(p[0]!, true)}\\,e^{${fmtCoeff(p[1]!)}\\,x}${fmtSigned(p[2]!)}`,
};

const POWER_SPEC: NonlinearModelSpec = {
  paramNames: ['a', 'b'],
  evalFn: (x, p) => {
    if (x <= 0) return x === 0 && p[1]! > 0 ? 0 : Number.NaN;
    return p[0]! * Math.pow(x, p[1]!);
  },
  jacobianRow: (x, p) => {
    if (x <= 0) return [0, 0];
    const xb = Math.pow(x, p[1]!);
    return [xb, p[0]! * xb * Math.log(x)];
  },
  initialGuesses: (data) => {
    const pos = data.filter((d) => d.x > 0 && d.y !== 0);
    const guesses: number[][] = [];
    if (pos.length >= 2) {
      const posY = pos.filter((d) => d.y > 0);
      const negY = pos.filter((d) => d.y < 0);
      const group = posY.length >= negY.length ? posY : negY;
      const sign = posY.length >= negY.length ? 1 : -1;
      if (group.length >= 2) {
        const logData = group.map((d) => ({
          id: d.id,
          x: Math.log(d.x),
          y: Math.log(sign * d.y),
          w: 1,
        }));
        const lin = fitLinearExact(logData);
        const b = lin.params[0]!;
        const a = sign * safeExp(lin.params[1]!);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          guesses.push([a, b]);
        }
      }
    }
    guesses.push([1, 1], [1, -1]);
    return guesses;
  },
  formatEquation: (p) => `y = ${fmtSigned(p[0]!, true)}*x^(${fmtCoeff(p[1]!)})`,
  formatLatex: (p) => `y = ${fmtSigned(p[0]!, true)}\\,x^{${fmtCoeff(p[1]!)}}`,
};

const GAUSSIAN_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'mu', 'sigma', 'y0'],
  evalFn: (x, p) => {
    const z = (x - p[1]!) / p[2]!;
    return p[0]! * safeExp(-0.5 * z * z) + p[3]!;
  },
  jacobianRow: (x, p) => {
    const sigma = p[2]!;
    const dx = x - p[1]!;
    const z = dx / sigma;
    const e = safeExp(-0.5 * z * z);
    const A = p[0]!;
    return [e, A * e * (dx / (sigma * sigma)), A * e * ((dx * dx) / (sigma * sigma * sigma)), 1];
  },
  clampParams: (p, bounds) => {
    const out = p.slice();
    const minWidth = Math.max(1e-6, 1e-4 * bounds.xSpan);
    const maxWidth = Math.max(1e-3, 1.5 * bounds.xSpan);
    out[1] = Math.max(
      bounds.xMin - 0.5 * bounds.xSpan,
      Math.min(bounds.xMax + 0.5 * bounds.xSpan, out[1]!),
    );
    out[2] = Math.max(minWidth, Math.min(maxWidth, Math.abs(out[2]!)));
    return out;
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const h = estimatePeakHeuristic(sorted);
    const sigma = Math.max(h.fwhm / 2.354820045, 1e-4 * h.xSpan);
    const vpGuesses = buildPeakVariableProjectionGuesses(
      sorted,
      (x, mu, s) => {
        const z = (x - mu) / s;
        return safeExp(-0.5 * z * z);
      },
      [h.smoothedCenter, h.centroidCenter, h.center],
      h.xMin,
      h.xSpan,
    );
    return [
      ...vpGuesses,
      [h.amplitude, h.smoothedCenter, 0.15 * h.xSpan, h.baseline],
      [h.amplitude, h.centroidCenter, 0.15 * h.xSpan, h.baseline],
      [h.amplitude, h.center, sigma, h.baseline],
      [h.yMax, h.smoothedCenter, sigma, 0],
    ];
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)}*exp(-(x - ${fmtCoeff(p[1]!)})^2 / (2*${fmtCoeff(p[2]!)}^2))${fmtSigned(p[3]!)}`,
  formatLatex: (p) =>
    `y = ${fmtSigned(p[0]!, true)}\\,\\exp\\!\\left(-\\frac{(x - ${fmtCoeff(p[1]!)})^2}{2(${fmtCoeff(p[2]!)})^2}\\right)${fmtSigned(p[3]!)}`,
};

const LORENTZIAN_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'x0', 'gamma', 'y0'],
  evalFn: (x, p) => {
    const u = (x - p[1]!) / p[2]!;
    return p[0]! / (1 + u * u) + p[3]!;
  },
  jacobianRow: (x, p) => {
    const gamma = p[2]!;
    const dx = x - p[1]!;
    const u = dx / gamma;
    const denom = 1 + u * u;
    const denom2 = denom * denom;
    const A = p[0]!;
    return [1 / denom, (2 * A * u) / (gamma * denom2), (2 * A * u * u) / (gamma * denom2), 1];
  },
  clampParams: (p, bounds) => {
    const out = p.slice();
    const minWidth = Math.max(1e-6, 1e-4 * bounds.xSpan);
    const maxWidth = Math.max(1e-3, 1.5 * bounds.xSpan);
    out[1] = Math.max(
      bounds.xMin - 0.5 * bounds.xSpan,
      Math.min(bounds.xMax + 0.5 * bounds.xSpan, out[1]!),
    );
    out[2] = Math.max(minWidth, Math.min(maxWidth, Math.abs(out[2]!)));
    return out;
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const h = estimatePeakHeuristic(sorted);
    const gamma = Math.max(h.fwhm / 2, 1e-4 * h.xSpan);
    const vpGuesses = buildPeakVariableProjectionGuesses(
      sorted,
      (x, x0, g) => {
        const u = (x - x0) / g;
        return 1 / (1 + u * u);
      },
      [h.smoothedCenter, h.centroidCenter, h.center],
      h.xMin,
      h.xSpan,
    );
    return [
      ...vpGuesses,
      [h.amplitude, h.smoothedCenter, 0.15 * h.xSpan, h.baseline],
      [h.amplitude, h.centroidCenter, 0.15 * h.xSpan, h.baseline],
      [h.amplitude, h.center, gamma, h.baseline],
      [h.yMax, h.smoothedCenter, gamma, 0],
    ];
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)} / (1 + ((x - ${fmtCoeff(p[1]!)}) / ${fmtCoeff(p[2]!)})^2)${fmtSigned(p[3]!)}`,
  formatLatex: (p) =>
    `y = \\frac{${fmtSigned(p[0]!, true)}}{1 + \\left(\\frac{x - ${fmtCoeff(p[1]!)}}{${fmtCoeff(p[2]!)}}\\right)^2}${fmtSigned(p[3]!)}`,
};

const LOGISTIC_SPEC: NonlinearModelSpec = {
  paramNames: ['L', 'k', 'x0', 'y0'],
  evalFn: (x, p) => {
    const e = safeExp(-p[1]! * (x - p[2]!));
    return p[3]! + p[0]! / (1 + e);
  },
  jacobianRow: (x, p) => {
    const dx = x - p[2]!;
    const e = safeExp(-p[1]! * dx);
    const inv = 1 / (1 + e);
    const dSig = e * inv * inv;
    const L = p[0]!;
    return [inv, L * dx * dSig, -L * p[1]! * dSig, 1];
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const n = sorted.length;
    const xMin = sorted[0]!.x;
    const xMax = sorted[n - 1]!.x;
    const span = Math.max(xMax - xMin, 1e-6);

    const kEdge = Math.max(1, Math.floor(n * 0.15));
    let yLeft = 0;
    let yRight = 0;
    for (let i = 0; i < kEdge; i++) {
      yLeft += sorted[i]!.y;
      yRight += sorted[n - 1 - i]!.y;
    }
    yLeft /= kEdge;
    yRight /= kEdge;

    const increasing = yRight >= yLeft;
    const y0 = Math.min(yLeft, yRight);
    const L = Math.max(Math.abs(yRight - yLeft), 1e-6);
    const midY = y0 + 0.5 * L;

    let x0 = 0.5 * (xMin + xMax);
    for (let i = 0; i < n - 1; i++) {
      const yA = sorted[i]!.y;
      const yB = sorted[i + 1]!.y;
      if ((yA <= midY && yB >= midY) || (yA >= midY && yB <= midY)) {
        const denom = yB - yA;
        const frac = Math.abs(denom) > 1e-12 ? (midY - yA) / denom : 0.5;
        x0 = sorted[i]!.x + frac * (sorted[i + 1]!.x - sorted[i]!.x);
        break;
      }
    }

    const dir = increasing ? 1 : -1;
    return [
      [L, (dir * 6) / span, x0, y0],
      [L, (dir * 15) / span, x0, y0],
      [L, (dir * 2) / span, x0, y0],
    ];
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[3]!, true)} + ${fmtCoeff(p[0]!)} / (1 + exp(${fmtCoeff(-p[1]!)}*(x - ${fmtCoeff(p[2]!)})))`,
  formatLatex: (p) =>
    `y = ${fmtSigned(p[3]!, true)} + \\frac{${fmtCoeff(p[0]!)}}{1 + e^{${fmtCoeff(-p[1]!)}(x - ${fmtCoeff(p[2]!)})}}`,
};

const LN2 = Math.LN2;

/**
 * Pseudo-Voigt peak: y = A * [eta * L(x; x0, gamma) + (1 - eta) * G(x; x0, gamma)] + y0
 * Standard spectroscopy lineshape (XRD, NMR/NQR, Raman, XPS) with shared HWHM gamma (FWHM = 2*gamma).
 */
const PSEUDO_VOIGT_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'x0', 'gamma', 'eta', 'y0'],
  evalFn: (x, p) => {
    const u = (x - p[1]!) / p[2]!;
    const u2 = u * u;
    const L = 1 / (1 + u2);
    const G = safeExp(-LN2 * u2);
    const eta = p[3]!;
    return p[0]! * (eta * L + (1 - eta) * G) + p[4]!;
  },
  jacobianRow: (x, p) => {
    const A = p[0]!;
    const x0 = p[1]!;
    const g = p[2]!;
    const eta = p[3]!;
    const dx = x - x0;
    const u = dx / g;
    const u2 = u * u;
    const inv1 = 1 / (1 + u2);
    const G = safeExp(-LN2 * u2);
    const mix = eta * inv1 + (1 - eta) * G;
    const dLdu = -2 * u * inv1 * inv1;
    const dGdu = -2 * LN2 * u * G;
    const dMixDu = eta * dLdu + (1 - eta) * dGdu;
    return [
      mix,
      A * dMixDu * (-1 / g),
      A * dMixDu * (-u / g),
      A * (inv1 - G),
      1,
    ];
  },
  clampParams: (p, bounds) => {
    const out = p.slice();
    const minW = Math.max(1e-6, 1e-4 * bounds.xSpan);
    const maxW = Math.max(1e-3, 1.5 * bounds.xSpan);
    out[1] = Math.max(
      bounds.xMin - 0.5 * bounds.xSpan,
      Math.min(bounds.xMax + 0.5 * bounds.xSpan, out[1]!),
    );
    out[2] = Math.max(minW, Math.min(maxW, Math.abs(out[2]!)));
    out[3] = Math.max(0, Math.min(1, out[3]!));
    return out;
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const h = estimatePeakHeuristic(sorted);
    const gamma = Math.max(h.fwhm / 2, 1e-4 * h.xSpan);
    const vp = buildPeakVariableProjectionGuesses(
      sorted,
      (x, x0, g) => {
        const u = (x - x0) / g;
        const u2 = u * u;
        return 0.5 / (1 + u2) + 0.5 * safeExp(-LN2 * u2);
      },
      [h.smoothedCenter, h.centroidCenter, h.center],
      h.xMin,
      h.xSpan,
    );
    return [
      ...vp.map((g) => [g[0]!, g[1]!, g[2]!, 0.5, g[3]!]),
      [h.amplitude, h.smoothedCenter, gamma, 0.5, h.baseline],
      [h.amplitude, h.smoothedCenter, gamma, 0.2, h.baseline],
      [h.amplitude, h.smoothedCenter, gamma, 0.85, h.baseline],
    ];
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)}*[${fmtCoeff(p[3]!)}*L + ${fmtCoeff(1 - p[3]!)}*G](x0=${fmtCoeff(p[1]!)}, FWHM=${fmtCoeff(2 * p[2]!)})` +
    fmtSigned(p[4]!),
  formatLatex: (p) =>
    `y = ${fmtSigned(p[0]!, true)}\\left[${fmtCoeff(p[3]!)}\\,L(x; ${fmtCoeff(p[1]!)}, ${fmtCoeff(p[2]!)}) + ${fmtCoeff(1 - p[3]!)}\\,G(x; ${fmtCoeff(p[1]!)}, ${fmtCoeff(p[2]!)})\\right]${fmtSigned(p[4]!)}`,
};

/**
 * Stretched Exponential (Kohlrausch-Williams-Watts / KWW):
 * y = A * exp(-((x - xShift) / tau)^beta) + y0 (with x >= 0, shift = 0).
 * Widely used for NQR/NMR spin-lattice relaxation 1/T1 and glassy dynamics.
 */
const STRETCHED_EXP_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'tau', 'beta', 'y0'],
  evalFn: (x, p) => {
    if (x < 0) return Number.NaN;
    const tau = p[1]!;
    const beta = p[2]!;
    const u = x === 0 ? 0 : Math.pow(x / tau, beta);
    return p[0]! * safeExp(-u) + p[3]!;
  },
  jacobianRow: (x, p) => {
    if (x < 0) return [0, 0, 0, 1];
    const A = p[0]!;
    const tau = p[1]!;
    const beta = p[2]!;
    if (x === 0) return [1, 0, 0, 1];
    const ratio = x / tau;
    const u = Math.pow(ratio, beta);
    const e = safeExp(-u);
    return [
      e,
      A * e * (beta * u) / tau,
      -A * e * u * Math.log(ratio),
      1,
    ];
  },
  clampParams: (p, bounds) => {
    const out = p.slice();
    const minTau = Math.max(1e-7, 1e-4 * bounds.xSpan);
    const maxTau = Math.max(1e-2, 50 * Math.max(bounds.xMax, bounds.xSpan));
    out[1] = Math.max(minTau, Math.min(maxTau, Math.abs(out[1]!)));
    out[2] = Math.max(0.1, Math.min(5.0, out[2]!));
    return out;
  },
  initialGuesses: (data) => {
    const sorted = data.filter((d) => d.x >= 0).sort((a, b) => a.x - b.x);
    if (sorted.length < 2) return [[1, 1, 0.7, 0]];
    const xMax = Math.max(sorted[sorted.length - 1]!.x, 1e-6);
    const xSpan = Math.max(xMax - sorted[0]!.x, 1e-6);
    const tauFracs = [0.08, 0.2, 0.45, 0.9, 2.0];
    const betas = [0.45, 0.7, 1.0, 1.5];
    const scored: Array<{ params: number[]; sse: number }> = [];
    for (const tf of tauFracs) {
      const tau = Math.max(1e-6, tf * xSpan);
      for (const beta of betas) {
        const g = sorted.map((d) => safeExp(-Math.pow(d.x / tau, beta)));
        const vp = solveLinearBasisProjection(sorted, g);
        if (vp && Number.isFinite(vp.A) && Number.isFinite(vp.c)) {
          scored.push({ params: [vp.A, tau, beta, vp.c], sse: vp.sse });
        }
      }
    }
    scored.sort((a, b) => a.sse - b.sse);
    return scored.slice(0, 4).map((s) => s.params);
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)}*exp(-(x/${fmtCoeff(p[1]!)})^${fmtCoeff(p[2]!)})${fmtSigned(p[3]!)}`,
  formatLatex: (p) =>
    `y = ${fmtSigned(p[0]!, true)}\\,\\exp\\!\\left(-\\left(\\frac{x}{${fmtCoeff(p[1]!)}}\\right)^{${fmtCoeff(p[2]!)}}\\right)${fmtSigned(p[3]!)}`,
};

/**
 * Bi-exponential (two-component relaxation/growth):
 * y = A1 * exp(k1 * x) + A2 * exp(k2 * x) + y0
 */
const DOUBLE_EXP_SPEC: NonlinearModelSpec = {
  paramNames: ['A1', 'k1', 'A2', 'k2', 'y0'],
  evalFn: (x, p) => p[0]! * safeExp(p[1]! * x) + p[2]! * safeExp(p[3]! * x) + p[4]!,
  jacobianRow: (x, p) => {
    const e1 = safeExp(p[1]! * x);
    const e2 = safeExp(p[3]! * x);
    return [e1, p[0]! * x * e1, e2, p[2]! * x * e2, 1];
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const xMin = sorted[0]!.x;
    const xMax = sorted[sorted.length - 1]!.x;
    const span = Math.max(xMax - xMin, 1e-6);
    const yFirst = sorted[0]!.y;
    const yLast = sorted[sorted.length - 1]!.y;
    const amp = yFirst - yLast || 1;
    const dir = amp >= 0 ? -1 : 1;
    return [
      [0.6 * amp, (dir * 5) / span, 0.4 * amp, (dir * 0.8) / span, yLast],
      [0.5 * amp, (dir * 12) / span, 0.5 * amp, (dir * 1.5) / span, yLast],
      [0.7 * amp, (-dir * 1.2) / span, 0.3 * amp, (dir * 3) / span, yLast],
    ];
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)}*exp(${fmtCoeff(p[1]!)}*x)${fmtSigned(p[2]!)}*exp(${fmtCoeff(p[3]!)}*x)${fmtSigned(p[4]!)}`,
  formatLatex: (p) =>
    `y = ${fmtSigned(p[0]!, true)}\\,e^{${fmtCoeff(p[1]!)}\\,x}${fmtSigned(p[2]!)}\\,e^{${fmtCoeff(p[3]!)}\\,x}${fmtSigned(p[4]!)}`,
};

/**
 * Damped cosine oscillation:
 * y = A * exp(-gamma * x) * cos(omega * x + phi) + y0
 */
const DAMPED_SINE_SPEC: NonlinearModelSpec = {
  paramNames: ['A', 'gamma', 'omega', 'phi', 'y0'],
  evalFn: (x, p) => p[0]! * safeExp(-p[1]! * x) * Math.cos(p[2]! * x + p[3]!) + p[4]!,
  jacobianRow: (x, p) => {
    const A = p[0]!;
    const gamma = p[1]!;
    const omega = p[2]!;
    const phi = p[3]!;
    const e = safeExp(-gamma * x);
    const arg = omega * x + phi;
    const c = Math.cos(arg);
    const s = Math.sin(arg);
    return [
      e * c,
      -A * x * e * c,
      -A * x * e * s,
      -A * e * s,
      1,
    ];
  },
  clampParams: (p, bounds) => {
    const out = p.slice();
    out[1] = Math.max(-5 / bounds.xSpan, Math.min(20 / bounds.xSpan, out[1]!));
    out[2] = Math.max(1e-5 / bounds.xSpan, Math.abs(out[2]!));
    return out;
  },
  initialGuesses: (data) => {
    const sorted = data.slice().sort((a, b) => a.x - b.x);
    const n = sorted.length;
    const xMin = sorted[0]!.x;
    const xMax = sorted[n - 1]!.x;
    const span = Math.max(xMax - xMin, 1e-6);
    const yMean = sorted.reduce((acc, d) => acc + d.y, 0) / n;
    let yAmp = 0;
    for (const d of sorted) {
      yAmp = Math.max(yAmp, Math.abs(d.y - yMean));
    }
    if (yAmp < 1e-9) yAmp = 1;

    // Coarse DFT scan over frequency candidates (1 to 14 half-cycles across span)
    const freqs: Array<{ omega: number; power: number; phase: number }> = [];
    const maxCycles = Math.min(12, Math.max(3, Math.floor(n / 3)));
    for (let k = 1; k <= maxCycles * 4; k++) {
      const cycles = k * 0.25;
      const omega = (2 * Math.PI * cycles) / span;
      let re = 0;
      let im = 0;
      for (const d of sorted) {
        const y0 = d.y - yMean;
        const th = omega * d.x;
        re += y0 * Math.cos(th);
        im -= y0 * Math.sin(th);
      }
      freqs.push({ omega, power: re * re + im * im, phase: Math.atan2(im, re) });
    }
    freqs.sort((a, b) => b.power - a.power);

    const guesses: number[][] = [];
    for (const cand of freqs.slice(0, 3)) {
      guesses.push([yAmp, 0.5 / span, cand.omega, cand.phase, yMean]);
      guesses.push([yAmp, 2.0 / span, cand.omega, cand.phase, yMean]);
    }
    if (guesses.length === 0) {
      guesses.push([yAmp, 0.5 / span, (2 * Math.PI) / span, 0, yMean]);
    }
    return guesses;
  },
  formatEquation: (p) =>
    `y = ${fmtSigned(p[0]!, true)}*exp(${fmtCoeff(-p[1]!)}*x)*cos(${fmtCoeff(p[2]!)}*x${fmtSigned(p[3]!)})${fmtSigned(p[4]!)}`,
  formatLatex: (p) =>
    `y = ${fmtSigned(p[0]!, true)}\\,e^{${fmtCoeff(-p[1]!)}\\,x}\\cos\\!\\left(${fmtCoeff(p[2]!)}\\,x${fmtSigned(p[3]!)}\\right)${fmtSigned(p[4]!)}`,
};

function buildCustomFormulaSpec(formula: string): NonlinearModelSpec {
  const compiled = compileCustomFormula(formula);
  const m = compiled.paramNames.length;
  return {
    paramNames: compiled.paramNames,
    evalFn: (x, p) => compiled.evaluate(x, p),
    jacobianRow: (x, p) => {
      const row = new Array<number>(m);
      const base = compiled.evaluate(x, p);
      for (let i = 0; i < m; i++) {
        const pi = p[i]!;
        const eps = Math.max(1e-7, 1e-6 * Math.abs(pi));
        const pPlus = p.slice();
        const pMinus = p.slice();
        pPlus[i] = pi + eps;
        pMinus[i] = pi - eps;
        const fPlus = compiled.evaluate(x, pPlus);
        const fMinus = compiled.evaluate(x, pMinus);
        if (Number.isFinite(fPlus) && Number.isFinite(fMinus)) {
          row[i] = (fPlus - fMinus) / (2 * eps);
        } else if (Number.isFinite(fPlus) && Number.isFinite(base)) {
          row[i] = (fPlus - base) / eps;
        } else {
          row[i] = 0;
        }
      }
      return row;
    },
    initialGuesses: (data) => {
      const sorted = data.slice().sort((a, b) => a.x - b.x);
      const n = sorted.length;
      const xMin = sorted[0]!.x;
      const xMax = sorted[n - 1]!.x;
      const xMid = 0.5 * (xMin + xMax);
      const xSpan = Math.max(xMax - xMin, 1e-4);
      let yMin = Number.POSITIVE_INFINITY;
      let yMax = Number.NEGATIVE_INFINITY;
      for (const d of sorted) {
        if (d.y < yMin) yMin = d.y;
        if (d.y > yMax) yMax = d.y;
      }
      const ySpan = Math.max(yMax - yMin, 1e-4);
      const scaleGuess = compiled.paramNames.map((_, idx) => {
        if (idx === 0) return ySpan;
        if (idx === 1) return Math.abs(xMid) > 1e-4 ? xMid : xSpan * 0.5;
        if (idx === 2) return yMin;
        return 1;
      });
      const decayGuess = compiled.paramNames.map((_, idx) => {
        if (idx === 0) return ySpan;
        if (idx === 1) return 1 / xSpan;
        if (idx === 2) return yMin;
        return 0.5;
      });
      return [
        new Array<number>(m).fill(1),
        scaleGuess,
        decayGuess,
        new Array<number>(m).fill(0.25),
        compiled.paramNames.map((_, idx) => (idx % 2 === 0 ? 1 : -1)),
      ];
    },
    formatEquation: (p) => {
      const assigns = compiled.paramNames
        .map((name, idx) => `${name}=${fmtCoeff(p[idx]!)}`)
        .join(', ');
      return `y = ${compiled.source}  [${assigns}]`;
    },
    formatLatex: (p) => {
      const assigns = compiled.paramNames
        .map((name, idx) => `${name}=${fmtCoeff(p[idx]!)}`)
        .join(',\\; ');
      return `y = ${compiled.source},\\quad ${assigns}`;
    },
  };
}

function getNonlinearSpec(
  model: Exclude<FitModelType, 'linear' | 'polynomial' | 'custom'>,
): NonlinearModelSpec {
  switch (model) {
    case 'exponential':
      return EXPONENTIAL_SPEC;
    case 'power':
      return POWER_SPEC;
    case 'gaussian':
      return GAUSSIAN_SPEC;
    case 'lorentzian':
      return LORENTZIAN_SPEC;
    case 'pseudo-voigt':
      return PSEUDO_VOIGT_SPEC;
    case 'stretched-exp':
      return STRETCHED_EXP_SPEC;
    case 'double-exp':
      return DOUBLE_EXP_SPEC;
    case 'damped-sine':
      return DAMPED_SINE_SPEC;
    case 'logistic':
      return LOGISTIC_SPEC;
  }
}

/**
 * Fit scientific curve models using QR linear least squares (linear/polynomial)
 * or multi-start Levenberg-Marquardt nonlinear least squares (exponential, power,
 * gaussian, lorentzian, pseudo-voigt, stretched-exp, double-exp, damped-sine,
 * logistic, and custom formula expressions), with optional inverse-variance weighting
 * and pointwise 95% confidence bands.
 */
export function fitCurve(
  points: DigitizedPoint[],
  model: FitModelType,
  options?: {
    degree?: number;
    sampleCount?: number;
    weighted?: boolean;
    customFormula?: string;
  },
): CurveFitResult {
  const nExcluded = points.filter((p) => p.excluded).length;
  const wantWeighted = Boolean(options?.weighted);
  const rawIncluded: FitDatum[] = [];
  let hasAnyWeight = false;

  for (const pt of points) {
    if (!pt.excluded && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      if (model === 'power' && pt.x <= 0) continue;
      if (model === 'stretched-exp' && pt.x < 0) continue;
      let w = 1;
      if (wantWeighted) {
        const ep = pt.yErrPlus && pt.yErrPlus > 0 ? pt.yErrPlus : undefined;
        const em = pt.yErrMinus && pt.yErrMinus > 0 ? pt.yErrMinus : undefined;
        const sigma =
          ep !== undefined && em !== undefined
            ? 0.5 * (ep + em)
            : (ep ?? em);
        if (sigma && Number.isFinite(sigma) && sigma > 1e-12) {
          w = 1 / (sigma * sigma);
          hasAnyWeight = true;
        }
      }
      rawIncluded.push({ id: pt.id, x: pt.x, y: pt.y, w });
    }
  }

  // Normalize weights to mean 1 so numerical damping scales match unweighted OLS cleanly
  if (hasAnyWeight && rawIncluded.length > 0) {
    let wSum = 0;
    for (const d of rawIncluded) wSum += d.w;
    const wMean = wSum / rawIncluded.length;
    if (wMean > 0) {
      for (const d of rawIncluded) d.w /= wMean;
    }
  }

  const n = rawIncluded.length;
  const sampleCount = Math.max(2, options?.sampleCount ?? 200);
  const degree = model === 'polynomial' ? Math.max(1, Math.min(6, options?.degree ?? 2)) : undefined;
  const customFormula = model === 'custom' ? (options?.customFormula?.trim() || 'a * exp(-b * x) + c') : undefined;

  if (n < 2) {
    return {
      model,
      degree,
      customFormula,
      weighted: hasAnyWeight,
      equationText: 'Insufficient points for fit',
      parameters: [],
      rSquared: Number.NaN,
      adjRSquared: Number.NaN,
      rmse: Number.NaN,
      aic: Number.NaN,
      nIncluded: n,
      nExcluded,
      converged: false,
      iterations: 0,
      curvePoints: [],
      residuals: [],
    };
  }

  let paramNames: string[];
  let paramValues: number[];
  let stdErrors: number[];
  let covMatrix: number[][] | null = null;
  let evalFn: (x: number) => number;
  let jacobianAt: ((x: number) => number[]) | null = null;
  let equationText: string;
  let latexEquation: string;
  let converged = true;
  let iterations = 1;

  if (model === 'linear') {
    const res = fitLinearExact(rawIncluded);
    paramNames = ['a', 'b'];
    paramValues = res.params;
    stdErrors = res.stdErrors;
    covMatrix = res.covMatrix;
    evalFn = res.evalFn;
    jacobianAt = res.jacobianAt;
    equationText = res.equationText;
    latexEquation = res.latexEquation;
  } else if (model === 'polynomial') {
    const deg = degree ?? 2;
    const res = fitPolynomialExact(rawIncluded, deg);
    paramNames = res.params.map((_, idx) => `c${idx}`);
    paramValues = res.params;
    stdErrors = res.stdErrors;
    covMatrix = res.covMatrix;
    evalFn = res.evalFn;
    jacobianAt = res.jacobianAt;
    equationText = res.equationText;
    latexEquation = res.latexEquation;
  } else {
    let spec: NonlinearModelSpec;
    if (model === 'custom') {
      try {
        spec = buildCustomFormulaSpec(customFormula!);
      } catch (err) {
        return {
          model,
          customFormula,
          weighted: hasAnyWeight,
          equationText: err instanceof Error ? err.message : 'Invalid custom formula',
          parameters: [],
          rSquared: Number.NaN,
          adjRSquared: Number.NaN,
          rmse: Number.NaN,
          aic: Number.NaN,
          nIncluded: n,
          nExcluded,
          converged: false,
          iterations: 0,
          curvePoints: [],
          residuals: [],
        };
      }
    } else {
      spec = getNonlinearSpec(model);
    }

    paramNames = spec.paramNames;
    let dMin = Number.POSITIVE_INFINITY;
    let dMax = Number.NEGATIVE_INFINITY;
    for (const d of rawIncluded) {
      if (d.x < dMin) dMin = d.x;
      if (d.x > dMax) dMax = d.x;
    }
    const bounds: FitDomainBounds = {
      xMin: dMin,
      xMax: dMax,
      xSpan: Math.max(dMax - dMin, 1e-6),
    };
    const guesses = spec.initialGuesses(rawIncluded);

    // Evaluate all heuristic initial starts via LM and pick global best SSE
    let best: ReturnType<typeof runLevenbergMarquardt> | null = null;
    for (const guess of guesses) {
      const run = runLevenbergMarquardt(rawIncluded, spec, guess, bounds);
      if (!best || !Number.isFinite(best.sse) || run.sse < best.sse) {
        best = run;
      }
      if (best.converged && best.sse < 1e-18) break;
    }

    const winner = best!;
    paramValues = winner.params;
    stdErrors = winner.stdErrors;
    covMatrix = winner.covMatrix;
    converged = winner.converged;
    iterations = winner.iterations;
    evalFn = (x: number) => spec.evalFn(x, paramValues);
    jacobianAt = (x: number) => spec.jacobianRow(x, paramValues);
    equationText = spec.formatEquation(paramValues);
    latexEquation = spec.formatLatex ? spec.formatLatex(paramValues) : equationText;
  }

  // Goodness-of-fit metrics & residuals
  let wSum = 0;
  let yMean = 0;
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  for (const d of rawIncluded) {
    wSum += d.w;
    yMean += d.w * d.y;
    if (d.x < xMin) xMin = d.x;
    if (d.x > xMax) xMax = d.x;
  }
  yMean /= Math.max(wSum, 1e-30);

  let sse = 0;
  let sseUnweighted = 0;
  let sst = 0;
  const residuals: CurveFitResult['residuals'] = new Array(n);
  for (let i = 0; i < n; i++) {
    const d = rawIncluded[i]!;
    const yFit = evalFn(d.x);
    const residual = d.y - yFit;
    sse += d.w * residual * residual;
    sseUnweighted += residual * residual;
    const dy = d.y - yMean;
    sst += d.w * dy * dy;
    residuals[i] = {
      pointId: d.id,
      x: d.x,
      yObs: d.y,
      yFit,
      residual,
    };
  }

  const p = paramValues.length;
  const rSquared = sst > 1e-30 ? 1 - sse / sst : sse <= 1e-30 ? 1 : 0;
  const dof = n - p;
  const adjRSquared = dof > 0 && sst > 1e-30 ? 1 - ((1 - rSquared) * (n - 1)) / dof : rSquared;
  const rmse = Math.sqrt(sseUnweighted / n);
  const mseFloor = Math.max(1e-24 * (sst / n), 1e-28 * (sst / n + yMean * yMean), 1e-300);
  const aic = n * Math.log(Math.max(sse / n, mseFloor)) + 2 * (p + 1);
  const tCrit = approxT975(dof);

  const curvePoints: Array<{ x: number; y: number }> = [];
  const curveBand: Array<{ x: number; yLow: number; yHigh: number }> = [];
  const computePointSample = (x: number) => {
    const y = evalFn(x);
    if (!Number.isFinite(y)) return;
    curvePoints.push({ x, y });
    if (covMatrix && jacobianAt && dof > 0) {
      const half = evalBandHalfWidth(jacobianAt(x), covMatrix, tCrit);
      if (Number.isFinite(half) && half < Math.max(1e6, 100 * Math.max(1, rmse * 10))) {
        curveBand.push({ x, yLow: y - half, yHigh: y + half });
      }
    }
  };

  if (model === 'power' && xMin > 0 && xMax / xMin > 20) {
    const logMin = Math.log(xMin);
    const logMax = Math.log(xMax);
    for (let i = 0; i < sampleCount; i++) {
      const t = i / (sampleCount - 1);
      computePointSample(Math.exp(logMin + t * (logMax - logMin)));
    }
  } else {
    for (let i = 0; i < sampleCount; i++) {
      const t = i / (sampleCount - 1);
      computePointSample(xMin + t * (xMax - xMin));
    }
  }

  const parameters: FitParameter[] = paramNames.map((name, idx) => ({
    name,
    value: paramValues[idx]!,
    stdError: stdErrors[idx] ?? 0,
  }));

  return {
    model,
    degree,
    customFormula,
    weighted: hasAnyWeight,
    equationText,
    latexEquation,
    parameters,
    rSquared,
    adjRSquared,
    rmse,
    aic,
    nIncluded: n,
    nExcluded,
    converged,
    iterations,
    curvePoints,
    curveBand: curveBand.length === curvePoints.length ? curveBand : undefined,
    residuals,
  };
}

const AUTO_FIT_MODEL_ORDER: readonly FitModelType[] = [
  'linear',
  'polynomial',
  'exponential',
  'power',
  'gaussian',
  'lorentzian',
  'pseudo-voigt',
  'stretched-exp',
  'logistic',
];

const AIC_NEAR_TIE_THRESHOLD = 2;

function getModelParamCount(model: FitModelType): number {
  switch (model) {
    case 'linear':
    case 'power':
      return 2;
    case 'polynomial':
    case 'exponential':
      return 3;
    case 'gaussian':
    case 'lorentzian':
    case 'stretched-exp':
    case 'logistic':
      return 4;
    case 'pseudo-voigt':
    case 'double-exp':
    case 'damped-sine':
      return 5;
    case 'custom':
      return 3;
  }
}

/**
 * Automatically evaluate all applicable scientific curve models on included points
 * and select the most parsimonious best-fitting model by lowest AIC (breaking near-ties
 * within |ΔAIC| < 2 by fewer parameters and higher adjusted R²).
 *
 * Always safely falls back to linear fit when fewer than 4 valid included points exist
 * or when nonlinear candidates fail to converge. Never throws.
 */
export function findBestCurveFit(points: DigitizedPoint[]): {
  best: CurveFitResult;
  candidates: CurveFitResult[];
} {
  const safePoints = Array.isArray(points) ? points : [];
  const included = safePoints.filter(
    (pt) => !pt.excluded && Number.isFinite(pt.x) && Number.isFinite(pt.y),
  );

  const linearFit = fitCurve(safePoints, 'linear');
  if (included.length < 4) {
    return {
      best: linearFit,
      candidates: [linearFit],
    };
  }

  const allPositive = included.every((pt) => pt.x > 0 && pt.y > 0);
  const allNonNegX = included.every((pt) => pt.x >= 0);
  const n = included.length;
  const evaluated: CurveFitResult[] = [linearFit];

  for (const model of AUTO_FIT_MODEL_ORDER) {
    if (model === 'linear') continue;
    if (model === 'power' && !allPositive) continue;
    if (model === 'stretched-exp' && !allNonNegX) continue;
    // Require strictly positive degrees of freedom (n > p) so models cannot 0-DOF interpolate noise
    if (n <= getModelParamCount(model)) continue;

    try {
      const fit =
        model === 'polynomial'
          ? fitCurve(safePoints, 'polynomial', { degree: 2 })
          : fitCurve(safePoints, model);
      evaluated.push(fit);
    } catch {
      // Ignore candidate failure and continue evaluating remaining models
    }
  }

  const valid = evaluated.filter(
    (fit) =>
      fit.converged &&
      fit.nIncluded === n &&
      Number.isFinite(fit.rSquared) &&
      Number.isFinite(fit.adjRSquared) &&
      Number.isFinite(fit.aic),
  );

  if (valid.length === 0) {
    return {
      best: linearFit,
      candidates: [linearFit],
    };
  }

  const minAic = Math.min(...valid.map((fit) => fit.aic));
  const modelOrderIndex = (model: FitModelType): number => AUTO_FIT_MODEL_ORDER.indexOf(model);

  valid.sort((a, b) => {
    const aNearBest = a.aic - minAic < AIC_NEAR_TIE_THRESHOLD;
    const bNearBest = b.aic - minAic < AIC_NEAR_TIE_THRESHOLD;

    if (aNearBest !== bNearBest) {
      return aNearBest ? -1 : 1;
    }

    if (aNearBest && bNearBest) {
      if (a.parameters.length !== b.parameters.length) {
        return a.parameters.length - b.parameters.length;
      }
      if (b.adjRSquared !== a.adjRSquared) {
        return b.adjRSquared - a.adjRSquared;
      }
      if (a.aic !== b.aic) {
        return a.aic - b.aic;
      }
      return modelOrderIndex(a.model) - modelOrderIndex(b.model);
    }

    if (a.aic !== b.aic) {
      return a.aic - b.aic;
    }
    if (a.parameters.length !== b.parameters.length) {
      return a.parameters.length - b.parameters.length;
    }
    if (b.adjRSquared !== a.adjRSquared) {
      return b.adjRSquared - a.adjRSquared;
    }
    return modelOrderIndex(a.model) - modelOrderIndex(b.model);
  });

  return {
    best: valid[0]!,
    candidates: valid,
  };
}
