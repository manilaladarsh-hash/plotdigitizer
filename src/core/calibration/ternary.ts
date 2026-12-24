/**
 * Ternary Diagram Axis Calibration Engine (`ternary`):
 * Fixes Automeris / WPD v5.5.1's ignored-vertex-C bug!
 * Solves the exact 3-vertex affine barycentric linear system using ALL 3 vertices A, B, C:
 *   [ xA  xB  xC ] [ wA ]   [ px ]
 *   [ yA  yB  yC ] [ wB ] = [ py ]
 *   [  1   1   1 ] [ wC ]   [  1 ]
 * Exact for arbitrary non-equilateral, stretched, sheared, or rotated triangles.
 * Supports `ccw`/`cw` orientation, `rangeSum` (1 or 100), out-of-simplex warning,
 * and exact `dataToPixel(a, b, c)` inverse.
 */

import type {
  AxisSystem,
  CalibratedCoordinate,
  PixelPoint,
} from '../../types/domain.ts';
import type { CalibrationBounds } from '../../types/contracts.ts';
import { formatAxisValue } from './scales.ts';

export interface SolvedTernaryModel {
  pA: PixelPoint;
  pB: PixelPoint;
  pC: PixelPoint;
  /** Twice the signed triangle area: (xB - xA)(yC - yA) - (xC - xA)(yB - yA) */
  det: number;
  orientation: 'ccw' | 'cw';
  rangeSum: 1 | 100;
  sideAB: number;
  sideBC: number;
  sideCA: number;
  aspectRatio: number;
  conditionNumber: number;
  warnings: string[];
}

export function solveTernaryModel(
  axis: AxisSystem,
): { model: SolvedTernaryModel | null; warnings: string[] } {
  const warnings: string[] = [];

  const pinA = axis.pins.find((p) => p.role === 'ternaryA');
  const pinB = axis.pins.find((p) => p.role === 'ternaryB');
  const pinC = axis.pins.find((p) => p.role === 'ternaryC');

  if (!pinA || !pinB || !pinC) {
    warnings.push('Ternary calibration requires 3 vertex pins (ternaryA, ternaryB, ternaryC).');
    return { model: null, warnings };
  }

  const pA: PixelPoint = { px: pinA.px, py: pinA.py };
  const pB: PixelPoint = { px: pinB.px, py: pinB.py };
  const pC: PixelPoint = { px: pinC.px, py: pinC.py };

  const sideAB = Math.hypot(pB.px - pA.px, pB.py - pA.py);
  const sideBC = Math.hypot(pC.px - pB.px, pC.py - pB.py);
  const sideCA = Math.hypot(pA.px - pC.px, pA.py - pC.py);
  const minSide = Math.min(sideAB, sideBC, sideCA);
  const maxSide = Math.max(sideAB, sideBC, sideCA);

  if (minSide < 1e-6) {
    warnings.push('Ternary vertices cannot coincide.');
    return { model: null, warnings };
  }

  const det = (pB.px - pA.px) * (pC.py - pA.py) - (pC.px - pA.px) * (pB.py - pA.py);
  const twiceArea = Math.abs(det);
  if (!Number.isFinite(det) || twiceArea < 1e-6 * maxSide * maxSide) {
    warnings.push('Ternary vertices A, B, C are collinear or degenerate.');
    return { model: null, warnings };
  }

  const aspectRatio = maxSide / minSide;
  // Geometric conditioning: ratio of max side squared to area (equilateral ~ 2.309)
  const conditionNumber = (maxSide * maxSide) / twiceArea;

  if (conditionNumber > 20) {
    warnings.push(
      `Ternary calibration triangle is severely skewed/flat (condition index ${conditionNumber.toFixed(1)}); verify vertex placement.`,
    );
  }

  const orientation: 'ccw' | 'cw' = axis.ternaryOrientation ?? 'ccw';
  const rangeSum: 1 | 100 = axis.ternaryRangeSum === 100 ? 100 : 1;

  return {
    model: {
      pA,
      pB,
      pC,
      det,
      orientation,
      rangeSum,
      sideAB,
      sideBC,
      sideCA,
      aspectRatio,
      conditionNumber,
      warnings,
    },
    warnings,
  };
}

export function ternaryPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveTernaryModel(axis);
  if (!model) return null;

  const { pA, pB, pC, det, orientation, rangeSum } = model;

  const wA = ((pB.px - px) * (pC.py - py) - (pC.px - px) * (pB.py - py)) / det;
  const wB = ((pC.px - px) * (pA.py - py) - (pA.px - px) * (pC.py - py)) / det;
  const wC = 1 - wA - wB;

  if (!Number.isFinite(wA) || !Number.isFinite(wB) || !Number.isFinite(wC)) {
    return null;
  }

  // Orientation mapping (WPD parity: ccw -> (wA, wB, wC), cw -> cyclic (wC, wA, wB))
  const aFrac = orientation === 'cw' ? wC : wA;
  const bFrac = orientation === 'cw' ? wA : wB;
  const cFrac = orientation === 'cw' ? wB : wC;

  const a = aFrac * rangeSum;
  const b = bFrac * rangeSum;
  const c = cFrac * rangeSum;

  const outOfSimplex = wA < -1e-6 || wB < -1e-6 || wC < -1e-6;
  const suffix = rangeSum === 100 ? '%' : '';
  const fmtCfg = { type: 'linear' as const, label: '' };
  const formatted = `A: ${formatAxisValue(a, fmtCfg, 4)}${suffix}, B: ${formatAxisValue(b, fmtCfg, 4)}${suffix}, C: ${formatAxisValue(c, fmtCfg, 4)}${suffix}`;

  return {
    x: a,
    y: b,
    z: c,
    formatted,
    ...(outOfSimplex
      ? { warning: 'Point lies outside the calibrated ternary simplex (negative component).' }
      : {}),
  };
}

/**
 * Exact 3-vertex barycentric inverse: (a, b, c?) -> PixelPoint.
 * If c (z) is omitted, infers c = rangeSum - a - b.
 */
export function ternaryDataToPixel(
  axis: AxisSystem,
  a: number,
  b: number,
  c?: number,
): PixelPoint | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const { model } = solveTernaryModel(axis);
  if (!model) return null;

  const { pA, pB, pC, orientation, rangeSum } = model;
  const cVal = c !== undefined && Number.isFinite(c) ? c : rangeSum - a - b;

  const aFrac = a / rangeSum;
  const bFrac = b / rangeSum;
  const cFrac = cVal / rangeSum;

  // Invert orientation cyclic permutation
  const wA = orientation === 'cw' ? bFrac : aFrac;
  const wB = orientation === 'cw' ? cFrac : bFrac;
  const wC = orientation === 'cw' ? aFrac : cFrac;

  const px = wA * pA.px + wB * pB.px + wC * pC.px;
  const py = wA * pA.py + wB * pB.py + wC * pC.py;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getTernaryAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solveTernaryModel(axis);
  if (!model) return null;
  return {
    xMin: 0,
    xMax: model.rangeSum,
    yMin: 0,
    yMax: model.rangeSum,
  };
}
