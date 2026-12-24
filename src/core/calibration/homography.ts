/**
 * Pure TypeScript 8-DOF Planar Homography Engine:
 * - Scale-adaptive Hartley isotropic / anisotropic normalization
 * - Normalized Direct Linear Transform (DLT)
 * - Pure-TS Jacobi symmetric eigendecomposition on A^T A (9x9)
 * - Scale-invariant exact 3x3 adjugate matrix inverse
 * - Analytical-Jacobian damped Levenberg-Marquardt symmetric reprojection refinement (N >= 4)
 */

import type { Matrix3x3, PixelPoint } from '../../types/domain.ts';
import { isWasmReady, wasm_invert_3x3 } from '../../wasm/bridge.ts';

export interface HomographySolveResult {
  H: Matrix3x3;
  Hinv: Matrix3x3;
  rmsPixelError: number;
  conditionNumber: number;
}

export function multiply3x3(A: Matrix3x3, B: Matrix3x3): Matrix3x3 {
  return [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],

    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],

    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
}

/**
 * Row- and column-equilibrated exact 3x3 adjugate inverse.
 * Equilibrates rows and columns to O(1) before computing cofactors and determinant so
 * matrices spanning extreme coordinate scales (e.g. epoch ms ~ 1e12 vs nm ~ 1e-9)
 * remain full float64 precision and are never falsely rejected as singular.
 */
export function invert3x3(M: Matrix3x3): Matrix3x3 | null {
  if (isWasmReady()) {
    const inv = wasm_invert_3x3(new Float64Array(M));
    if (inv.length === 9) {
      return [
        inv[0]!, inv[1]!, inv[2]!,
        inv[3]!, inv[4]!, inv[5]!,
        inv[6]!, inv[7]!, inv[8]!,
      ];
    }
    return null;
  }
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(M[i]!)) return null;
  }

  // Row equilibration
  const r0 = Math.max(Math.abs(M[0]), Math.abs(M[1]), Math.abs(M[2]));
  const r1 = Math.max(Math.abs(M[3]), Math.abs(M[4]), Math.abs(M[5]));
  const r2 = Math.max(Math.abs(M[6]), Math.abs(M[7]), Math.abs(M[8]));
  if (r0 === 0 || r1 === 0 || r2 === 0) return null;

  const s00 = M[0] / r0, s01 = M[1] / r0, s02 = M[2] / r0;
  const s10 = M[3] / r1, s11 = M[4] / r1, s12 = M[5] / r1;
  const s20 = M[6] / r2, s21 = M[7] / r2, s22 = M[8] / r2;

  // Column equilibration
  const c0 = Math.max(Math.abs(s00), Math.abs(s10), Math.abs(s20));
  const c1 = Math.max(Math.abs(s01), Math.abs(s11), Math.abs(s21));
  const c2 = Math.max(Math.abs(s02), Math.abs(s12), Math.abs(s22));
  if (c0 === 0 || c1 === 0 || c2 === 0) return null;

  const m0 = s00 / c0, m1 = s01 / c1, m2 = s02 / c2;
  const m3 = s10 / c0, m4 = s11 / c1, m5 = s12 / c2;
  const m6 = s20 / c0, m7 = s21 / c1, m8 = s22 / c2;

  const cof00 = m4 * m8 - m5 * m7;
  const cof01 = -(m3 * m8 - m5 * m6);
  const cof02 = m3 * m7 - m4 * m6;

  const cof10 = -(m1 * m8 - m2 * m7);
  const cof11 = m0 * m8 - m2 * m6;
  const cof12 = -(m0 * m7 - m1 * m6);

  const cof20 = m1 * m5 - m2 * m4;
  const cof21 = -(m0 * m5 - m2 * m3);
  const cof22 = m0 * m4 - m1 * m3;

  const det = m0 * cof00 + m1 * cof01 + m2 * cof02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-15) {
    return null;
  }

  const invDet = 1 / det;
  // M^-1 = D_c^-1 * S^-1 * D_r^-1
  const out: Matrix3x3 = [
    (cof00 * invDet) / (c0 * r0), (cof10 * invDet) / (c0 * r1), (cof20 * invDet) / (c0 * r2),
    (cof01 * invDet) / (c1 * r0), (cof11 * invDet) / (c1 * r1), (cof21 * invDet) / (c1 * r2),
    (cof02 * invDet) / (c2 * r0), (cof12 * invDet) / (c2 * r1), (cof22 * invDet) / (c2 * r2),
  ];
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(out[i]!)) return null;
  }
  return out;
}

export function applyHomography(
  H: Matrix3x3,
  x: number,
  y: number,
): { x: number; y: number } | null {
  const w = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-15) return null;
  const ox = (H[0] * x + H[1] * y + H[2]) / w;
  const oy = (H[3] * x + H[4] * y + H[5]) / w;
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) return null;
  return { x: ox, y: oy };
}

function normalizeMatrixScale(H: Matrix3x3): Matrix3x3 {
  if (Math.abs(H[8]) > 1e-12) {
    const s = 1 / H[8];
    return [
      H[0] * s, H[1] * s, H[2] * s,
      H[3] * s, H[4] * s, H[5] * s,
      H[6] * s, H[7] * s, 1,
    ];
  }
  let normSq = 0;
  for (let i = 0; i < 9; i++) normSq += H[i]! * H[i]!;
  const s = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;
  return [
    H[0] * s, H[1] * s, H[2] * s,
    H[3] * s, H[4] * s, H[5] * s,
    H[6] * s, H[7] * s, H[8] * s,
  ];
}

interface NormalizationResult {
  T: Matrix3x3;
  Tinv: Matrix3x3;
  points: Array<{ x: number; y: number }>;
}

/**
 * Hartley isotropic normalization (mean distance sqrt(2)) when coordinate axes have
 * commensurate spread, switching smoothly to per-axis standardization when aspect
 * ratio exceeds 10x (e.g. Date ms vs small Y values) so DLT conditioning stays ~1.
 */
function normalizePoints2D(
  pts: Array<{ x: number; y: number }>,
): NormalizationResult | null {
  const n = pts.length;
  if (n < 4) return null;

  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;

  let sumSqX = 0;
  let sumSqY = 0;
  let meanDist = 0;
  for (let i = 0; i < n; i++) {
    const dx = pts[i]!.x - mx;
    const dy = pts[i]!.y - my;
    sumSqX += dx * dx;
    sumSqY += dy * dy;
    meanDist += Math.hypot(dx, dy);
  }
  meanDist /= n;
  if (!Number.isFinite(meanDist) || meanDist < 1e-15) return null;

  const rmsX = Math.sqrt(sumSqX / n);
  const rmsY = Math.sqrt(sumSqY / n);
  if (rmsX < 1e-15 || rmsY < 1e-15) return null;

  let sx: number;
  let sy: number;
  const aspect = Math.max(rmsX / rmsY, rmsY / rmsX);
  if (aspect <= 10) {
    // Classic Hartley isotropic scaling
    const s = Math.SQRT2 / meanDist;
    sx = s;
    sy = s;
  } else {
    // Anisotropic standardization for wildly mismatched axis units
    sx = 1 / rmsX;
    sy = 1 / rmsY;
  }

  const T: Matrix3x3 = [
    sx, 0, -sx * mx,
    0, sy, -sy * my,
    0, 0, 1,
  ];
  const Tinv: Matrix3x3 = [
    1 / sx, 0, mx,
    0, 1 / sy, my,
    0, 0, 1,
  ];

  const normalized = pts.map((p) => ({
    x: sx * (p.x - mx),
    y: sy * (p.y - my),
  }));

  return { T, Tinv, points: normalized };
}

/**
 * Pure TypeScript Jacobi eigendecomposition of an n x n real symmetric matrix.
 * Returns eigenvalues and corresponding column eigenvectors sorted ascending by eigenvalue.
 */
export function jacobiSymmetricEigen(
  matrix: Float64Array,
  n: number,
  maxSweeps = 120,
): { eigenvalues: number[]; eigenvectors: Float64Array[] } {
  const A = new Float64Array(matrix);
  // V stored column-major: V[col * n + row]
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    V[i * n + i] = 1;
  }

  let diagScale = 0;
  for (let i = 0; i < n; i++) {
    diagScale = Math.max(diagScale, Math.abs(A[i * n + i]!));
  }
  const tol = 1e-15 * Math.max(1, diagScale);

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let maxOff = 0;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = A[p * n + q]!;
        const absApq = Math.abs(apq);
        if (absApq > maxOff) maxOff = absApq;
        if (absApq <= tol) continue;

        const app = A[p * n + p]!;
        const aqq = A[q * n + q]!;
        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        // Update diagonal elements
        A[p * n + p] = app - t * apq;
        A[q * n + q] = aqq + t * apq;
        A[p * n + q] = 0;
        A[q * n + p] = 0;

        // Update off-diagonal rows/columns
        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const arp = A[r * n + p]!;
          const arq = A[r * n + q]!;
          const nrp = c * arp - s * arq;
          const nrq = s * arp + c * arq;
          A[r * n + p] = nrp;
          A[p * n + r] = nrp;
          A[r * n + q] = nrq;
          A[q * n + r] = nrq;
        }

        // Accumulate eigenvectors
        for (let r = 0; r < n; r++) {
          const vrp = V[p * n + r]!;
          const vrq = V[q * n + r]!;
          V[p * n + r] = c * vrp - s * vrq;
          V[q * n + r] = s * vrp + c * vrq;
        }
      }
    }
    if (maxOff <= tol) break;
  }

  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((i, j) => A[i * n + i]! - A[j * n + j]!);

  const eigenvalues: number[] = [];
  const eigenvectors: Float64Array[] = [];
  for (const idx of indices) {
    eigenvalues.push(A[idx * n + idx]!);
    const vec = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      vec[r] = V[idx * n + r]!;
    }
    eigenvectors.push(vec);
  }

  return { eigenvalues, eigenvectors };
}

/**
 * Solve linear system M x = b (n x n) via Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(M: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const A = new Float64Array(M);
  const rhs = new Float64Array(b);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col * n + col]!);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(A[row * n + col]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-18) return null;

    if (pivotRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = A[col * n + k]!;
        A[col * n + k] = A[pivotRow * n + k]!;
        A[pivotRow * n + k] = tmp;
      }
      const tmpR = rhs[col]!;
      rhs[col] = rhs[pivotRow]!;
      rhs[pivotRow] = tmpR;
    }

    const pivot = A[col * n + col]!;
    for (let row = col + 1; row < n; row++) {
      const factor = A[row * n + col]! / pivot;
      if (factor === 0) continue;
      for (let k = col + 1; k < n; k++) {
        A[row * n + k] = A[row * n + k]! - factor * A[col * n + k]!;
      }
      rhs[row] = rhs[row]! - factor * rhs[col]!;
    }
  }

  const x = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row]!;
    for (let k = row + 1; k < n; k++) {
      sum -= A[row * n + k]! * x[k]!;
    }
    const val = sum / A[row * n + row]!;
    if (!Number.isFinite(val)) return null;
    x[row] = val;
  }
  return x;
}

/**
 * Evaluate symmetric transfer error residuals in normalized coordinates:
 * r_fwd = pi(H p_i) - q_i,  r_bwd = pi(H^-1 q_i) - p_i.
 */
function evalSymmetricCostAndJacobian(
  H: Matrix3x3,
  srcNorm: Array<{ x: number; y: number }>,
  dstNorm: Array<{ x: number; y: number }>,
  freeIndices: number[],
): {
  cost: number;
  JtJ: Float64Array;
  Jtr: Float64Array;
} | null {
  const G = invert3x3(H);
  if (!G) return null;

  const JtJ = new Float64Array(64);
  const Jtr = new Float64Array(8);
  const rowFwdX = new Float64Array(8);
  const rowFwdY = new Float64Array(8);
  const rowBwdX = new Float64Array(8);
  const rowBwdY = new Float64Array(8);

  let cost = 0;

  const accumulate = (jRow: Float64Array, residual: number): void => {
    cost += residual * residual;
    for (let a = 0; a < 8; a++) {
      const ja = jRow[a]!;
      Jtr[a] = Jtr[a]! + ja * residual;
      for (let b = a; b < 8; b++) {
        JtJ[a * 8 + b] = JtJ[a * 8 + b]! + ja * jRow[b]!;
      }
    }
  };

  for (let i = 0; i < srcNorm.length; i++) {
    const p = srcNorm[i]!;
    const q = dstNorm[i]!;

    // Forward projection: (u, v, w)^T = H * (px, py, 1)^T
    const u = H[0] * p.x + H[1] * p.y + H[2];
    const v = H[3] * p.x + H[4] * p.y + H[5];
    const w = H[6] * p.x + H[7] * p.y + H[8];
    if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return null;

    const invW = 1 / w;
    const fx = u * invW;
    const fy = v * invW;
    const rfx = fx - q.x;
    const rfy = fy - q.y;

    // Backward projection: (bx, by, bz)^T = G * (qx, qy, 1)^T
    const bx = G[0] * q.x + G[1] * q.y + G[2];
    const by = G[3] * q.x + G[4] * q.y + G[5];
    const bz = G[6] * q.x + G[7] * q.y + G[8];
    if (!Number.isFinite(bz) || Math.abs(bz) < 1e-12) return null;

    const invBz = 1 / bz;
    const gx = bx * invBz;
    const gy = by * invBz;
    const rbx = gx - p.x;
    const rby = gy - p.y;

    const pVec: [number, number, number] = [p.x, p.y, 1];
    const bVec: [number, number, number] = [bx, by, bz];

    for (let k = 0; k < 8; k++) {
      const m = freeIndices[k]!;
      const r = Math.floor(m / 3);
      const c = m % 3;

      // Forward partial derivative d(u/w, v/w) / d(h_m)
      const pc = pVec[c]!;
      if (r === 0) {
        rowFwdX[k] = pc * invW;
        rowFwdY[k] = 0;
      } else if (r === 1) {
        rowFwdX[k] = 0;
        rowFwdY[k] = pc * invW;
      } else {
        rowFwdX[k] = -fx * pc * invW;
        rowFwdY[k] = -fy * pc * invW;
      }

      // Backward partial derivative using d(G)/d(h_m) * q = -bVec[c] * G[:, r]
      const negBc = -bVec[c]!;
      const dbx = negBc * G[r]!;
      const dby = negBc * G[3 + r]!;
      const dbz = negBc * G[6 + r]!;
      rowBwdX[k] = (dbx - gx * dbz) * invBz;
      rowBwdY[k] = (dby - gy * dbz) * invBz;
    }

    accumulate(rowFwdX, rfx);
    accumulate(rowFwdY, rfy);
    accumulate(rowBwdX, rbx);
    accumulate(rowBwdY, rby);
  }

  // Mirror upper triangle of JtJ to lower triangle
  for (let a = 0; a < 8; a++) {
    for (let b = 0; b < a; b++) {
      JtJ[a * 8 + b] = JtJ[b * 8 + a]!;
    }
  }

  return { cost, JtJ, Jtr };
}

function evalSymmetricCostOnly(
  H: Matrix3x3,
  srcNorm: Array<{ x: number; y: number }>,
  dstNorm: Array<{ x: number; y: number }>,
): number {
  const G = invert3x3(H);
  if (!G) return Number.POSITIVE_INFINITY;

  let cost = 0;
  for (let i = 0; i < srcNorm.length; i++) {
    const p = srcNorm[i]!;
    const q = dstNorm[i]!;

    const w = H[6] * p.x + H[7] * p.y + H[8];
    if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return Number.POSITIVE_INFINITY;
    const rfx = (H[0] * p.x + H[1] * p.y + H[2]) / w - q.x;
    const rfy = (H[3] * p.x + H[4] * p.y + H[5]) / w - q.y;

    const bz = G[6] * q.x + G[7] * q.y + G[8];
    if (!Number.isFinite(bz) || Math.abs(bz) < 1e-12) return Number.POSITIVE_INFINITY;
    const rbx = (G[0] * q.x + G[1] * q.y + G[2]) / bz - p.x;
    const rby = (G[3] * q.x + G[4] * q.y + G[5]) / bz - p.y;

    cost += rfx * rfx + rfy * rfy + rbx * rbx + rby * rby;
  }
  return Number.isFinite(cost) ? cost : Number.POSITIVE_INFINITY;
}

/**
 * Damped Levenberg-Marquardt refinement of normalized homography H_tilde.
 * Fixes the largest-magnitude entry of H_tilde to avoid gauge/horizon singularities.
 */
function refineHomographyLM(
  Hinit: Matrix3x3,
  srcNorm: Array<{ x: number; y: number }>,
  dstNorm: Array<{ x: number; y: number }>,
  maxIter = 50,
): Matrix3x3 {
  // Choose gauge index with largest absolute magnitude
  let fixedIdx = 8;
  let maxEntry = Math.abs(Hinit[8]);
  for (let i = 0; i < 8; i++) {
    const a = Math.abs(Hinit[i]!);
    if (a > maxEntry) {
      maxEntry = a;
      fixedIdx = i;
    }
  }
  if (maxEntry < 1e-15) return Hinit;

  const scale = 1 / Hinit[fixedIdx]!;
  let H: Matrix3x3 = [
    Hinit[0] * scale, Hinit[1] * scale, Hinit[2] * scale,
    Hinit[3] * scale, Hinit[4] * scale, Hinit[5] * scale,
    Hinit[6] * scale, Hinit[7] * scale, Hinit[8] * scale,
  ];

  const freeIndices: number[] = [];
  for (let i = 0; i < 9; i++) {
    if (i !== fixedIdx) freeIndices.push(i);
  }

  let lambda = 1e-3;

  for (let iter = 0; iter < maxIter; iter++) {
    const evalRes = evalSymmetricCostAndJacobian(H, srcNorm, dstNorm, freeIndices);
    if (!evalRes) break;
    if (evalRes.cost < 1e-26) break;

    const { cost, JtJ, Jtr } = evalRes;

    // Check gradient norm
    let gradInf = 0;
    for (let k = 0; k < 8; k++) {
      gradInf = Math.max(gradInf, Math.abs(Jtr[k]!));
    }
    if (gradInf < 1e-13) break;

    let accepted = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const A = new Float64Array(JtJ);
      const rhs = new Float64Array(8);
      for (let k = 0; k < 8; k++) {
        const diag = A[k * 8 + k]!;
        A[k * 8 + k] = diag + lambda * Math.max(diag, 1e-6) + 1e-12;
        rhs[k] = -Jtr[k]!;
      }

      const delta = solveLinearSystem(A, rhs, 8);
      if (!delta) {
        lambda = Math.min(lambda * 10, 1e10);
        continue;
      }

      let stepNormSq = 0;
      const cand: Matrix3x3 = [...H];
      for (let k = 0; k < 8; k++) {
        const d = delta[k]!;
        stepNormSq += d * d;
        cand[freeIndices[k]!] = cand[freeIndices[k]!]! + d;
      }

      const candCost = evalSymmetricCostOnly(cand, srcNorm, dstNorm);
      if (candCost < cost) {
        const relImprovement = (cost - candCost) / Math.max(cost, 1e-24);
        H = cand;
        lambda = Math.max(lambda / 3, 1e-12);
        accepted = true;
        if (Math.sqrt(stepNormSq) < 1e-12 || relImprovement < 1e-13) {
          return H;
        }
        break;
      }

      lambda = Math.min(lambda * 5, 1e10);
    }

    if (!accepted) break;
  }

  return H;
}

/**
 * Compute RMS backward pixel reprojection error: sqrt(mean(||Hinv(dst_i) - src_i||^2)).
 */
export function computeRmsPixelError(
  Hinv: Matrix3x3,
  srcPoints: PixelPoint[],
  dstPoints: Array<{ x: number; y: number }>,
): number {
  const n = srcPoints.length;
  if (n === 0) return Number.NaN;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const src = srcPoints[i]!;
    const dst = dstPoints[i]!;
    const proj = applyHomography(Hinv, dst.x, dst.y);
    if (!proj) return Number.POSITIVE_INFINITY;
    const dx = proj.x - src.px;
    const dy = proj.y - src.py;
    sumSq += dx * dx + dy * dy;
  }
  return Math.sqrt(sumSq / n);
}

/**
 * Solve 8-DOF planar homography H mapping srcPoints (pixels) -> dstPoints (data/scaled)
 * via Normalized DLT (Hartley normalization + 9x9 Jacobi SVD) + LM refinement.
 */
export function solveHomographyDetailed(
  srcPoints: PixelPoint[],
  dstPoints: Array<{ x: number; y: number }>,
): HomographySolveResult | null {
  const n = srcPoints.length;
  if (n < 4 || n !== dstPoints.length) return null;

  const src2D = srcPoints.map((p) => ({ x: p.px, y: p.py }));
  const normSrc = normalizePoints2D(src2D);
  const normDst = normalizePoints2D(dstPoints);
  if (!normSrc || !normDst) return null;

  // Build symmetric 9x9 Gram matrix G = A^T A directly from 2N DLT equations
  const G = new Float64Array(81);
  const r1 = new Float64Array(9);
  const r2 = new Float64Array(9);

  for (let i = 0; i < n; i++) {
    const p = normSrc.points[i]!;
    const q = normDst.points[i]!;

    // Row 1: [-x, -y, -1, 0, 0, 0, u*x, u*y, u]
    r1[0] = -p.x; r1[1] = -p.y; r1[2] = -1;
    r1[3] = 0;    r1[4] = 0;    r1[5] = 0;
    r1[6] = q.x * p.x; r1[7] = q.x * p.y; r1[8] = q.x;

    // Row 2: [0, 0, 0, -x, -y, -1, v*x, v*y, v]
    r2[0] = 0;    r2[1] = 0;    r2[2] = 0;
    r2[3] = -p.x; r2[4] = -p.y; r2[5] = -1;
    r2[6] = q.y * p.x; r2[7] = q.y * p.y; r2[8] = q.y;

    for (let a = 0; a < 9; a++) {
      const r1a = r1[a]!;
      const r2a = r2[a]!;
      for (let b = a; b < 9; b++) {
        G[a * 9 + b] = G[a * 9 + b]! + r1a * r1[b]! + r2a * r2[b]!;
      }
    }
  }
  for (let a = 0; a < 9; a++) {
    for (let b = 0; b < a; b++) {
      G[a * 9 + b] = G[b * 9 + a]!;
    }
  }

  const { eigenvalues, eigenvectors } = jacobiSymmetricEigen(G, 9);
  const lamMax = Math.max(0, eigenvalues[8]!);
  const lamSecond = Math.max(0, eigenvalues[1]!);

  // Rank deficiency / collinearity check: for valid homography, nullspace is 1-dimensional
  if (lamMax <= 1e-15 || lamSecond <= 1e-12 * lamMax) {
    return null;
  }

  const hVec = eigenvectors[0]!;
  let Htilde: Matrix3x3 = [
    hVec[0]!, hVec[1]!, hVec[2]!,
    hVec[3]!, hVec[4]!, hVec[5]!,
    hVec[6]!, hVec[7]!, hVec[8]!,
  ];

  if (!invert3x3(Htilde)) return null;

  // Run LM geometric refinement (exits immediately for exact 4-pt; refines noisy N >= 4)
  Htilde = refineHomographyLM(Htilde, normSrc.points, normDst.points);
  const HtildeInv = invert3x3(Htilde);
  if (!HtildeInv) return null;

  // Denormalize directly in O(1)-conditioned factor form:
  // H    = T_dst^-1 * H_tilde     * T_src
  // Hinv = T_src^-1 * H_tilde^-1  * T_dst
  const Hraw = multiply3x3(multiply3x3(normDst.Tinv, Htilde), normSrc.T);
  const HinvRaw = multiply3x3(multiply3x3(normSrc.Tinv, HtildeInv), normDst.T);
  const H = normalizeMatrixScale(Hraw);
  const Hinv = normalizeMatrixScale(HinvRaw);

  const rmsPixelError = computeRmsPixelError(Hinv, srcPoints, dstPoints);
  if (!Number.isFinite(rmsPixelError)) return null;

  // Condition number of the active 8D subspace of normalized DLT matrix
  const conditionNumber = Math.sqrt(lamMax / lamSecond);

  return { H, Hinv, rmsPixelError, conditionNumber };
}

/**
 * Contract-matching homography solver.
 */
export function solveHomography(
  srcPoints: PixelPoint[],
  dstPoints: Array<{ x: number; y: number }>,
): { H: Matrix3x3; Hinv: Matrix3x3; rmsPixelError: number } | null {
  const res = solveHomographyDetailed(srcPoints, dstPoints);
  if (!res) return null;
  return {
    H: res.H,
    Hinv: res.Hinv,
    rmsPixelError: res.rmsPixelError,
  };
}
