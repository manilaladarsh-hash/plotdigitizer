/**
 * Polar Coordinate Axis Calibration Engine (`polar`):
 * Fixes BOTH Automeris / WPD v5.5.1 defects:
 * 1. Properly uses `theta2` (P2.valY) to calibrate angular scale / partial sectors
 *    and detect angular distortion instead of discarding theta2.
 * 2. Gracefully handles `R1 == R2` (both pins on the same circle) via origin-anchored
 *    radial scaling (origin = r = 0 for linear polar plots) instead of dividing by zero.
 * 3. Implements BOTH exact `pixelToData` AND exact `dataToPixel` inverse!
 */

import type {
  AxisScaleConfig,
  AxisSystem,
  CalibratedCoordinate,
  PixelPoint,
} from '../../types/domain.ts';
import type { CalibrationBounds } from '../../types/contracts.ts';
import { formatAxisValue, parseAxisInput } from './scales.ts';

const TWO_PI = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Geometric CCW azimuth in [0, 2*pi) for canvas coordinates (+y downward). */
export function canvasAzimuthCcw(dx: number, dy: number): number {
  const a = Math.atan2(-dy, dx);
  const w = a < 0 ? a + TWO_PI : a;
  return w >= TWO_PI ? 0 : w;
}

export function wrap2Pi(rad: number): number {
  const m = rad % TWO_PI;
  const w = m < 0 ? m + TWO_PI : m;
  return w >= TWO_PI - 1e-14 ? 0 : w;
}

export interface SolvedPolarModel {
  origin: PixelPoint;
  direction: 'ccw' | 'cw';
  dirSign: 1 | -1;
  angleUnit: 'deg' | 'rad';
  radialScale: 'linear' | 'log10';
  R1: number;
  R2: number;
  r1: number;
  r2: number;
  sr1: number;
  sr2: number;
  /** True when R1 ~= R2 and r1 == r2 > 0 on a linear scale (origin anchored at r = 0) */
  originAnchoredLinear: boolean;
  /** Reference pixel azimuth of P1 (CCW radians) */
  phi1: number;
  /** Reference data angle of P1 (radians) */
  theta1Rad: number;
  /** Reference data angle of P2 (radians) if supplied */
  theta2Rad: number | null;
  /** Angular scale factor d(theta_data) / d(phi_pixel); 1 for standard 360-deg plots */
  angularScale: number;
  /** Whether signed negative angle sector mode is active (e.g., [-60, +60] deg) */
  signedSectorMode: boolean;
  /** Half-span of pixel angle sweep (used to center signed sector branch cut) */
  sectorMidDeltaPhi: number;
  warnings: string[];
}

export function solvePolarModel(
  axis: AxisSystem,
): { model: SolvedPolarModel | null; warnings: string[] } {
  const warnings: string[] = [];

  const originPin = axis.pins.find((p) => p.role === 'polarOrigin');
  const p1Pin = axis.pins.find((p) => p.role === 'polarP1');
  const p2Pin = axis.pins.find((p) => p.role === 'polarP2');

  if (!originPin || !p1Pin || !p2Pin) {
    warnings.push('Polar calibration requires 3 pins (polarOrigin, polarP1, polarP2).');
    return { model: null, warnings };
  }

  const direction: 'ccw' | 'cw' = axis.polarDirection ?? 'ccw';
  const dirSign: 1 | -1 = direction === 'cw' ? -1 : 1;
  const angleUnit: 'deg' | 'rad' = axis.polarAngleUnit ?? 'deg';
  const radialScale: 'linear' | 'log10' =
    axis.polarRadialScale ?? (axis.xScale.type === 'log10' ? 'log10' : 'linear');

  const rScaleCfg: AxisScaleConfig = {
    type: radialScale,
    label: axis.xScale.label || 'r',
  };
  const thetaScaleCfg: AxisScaleConfig = {
    type: 'linear',
    label: axis.yScale.label || 'theta',
  };

  const r1 =
    p1Pin.valX !== undefined && Number.isFinite(p1Pin.valX)
      ? p1Pin.valX
      : p1Pin.rawInputX
        ? parseAxisInput(p1Pin.rawInputX, rScaleCfg)
        : null;
  const r2 =
    p2Pin.valX !== undefined && Number.isFinite(p2Pin.valX)
      ? p2Pin.valX
      : p2Pin.rawInputX
        ? parseAxisInput(p2Pin.rawInputX, rScaleCfg)
        : null;
  const theta1Raw =
    p1Pin.valY !== undefined && Number.isFinite(p1Pin.valY)
      ? p1Pin.valY
      : p1Pin.rawInputY
        ? parseAxisInput(p1Pin.rawInputY, thetaScaleCfg)
        : null;
  const theta2Raw =
    p2Pin.valY !== undefined && Number.isFinite(p2Pin.valY)
      ? p2Pin.valY
      : p2Pin.rawInputY
        ? parseAxisInput(p2Pin.rawInputY, thetaScaleCfg)
        : null;

  if (r1 === null || r2 === null || theta1Raw === null) {
    warnings.push('Polar pins P1 and P2 require valid radial values and at least theta1.');
    return { model: null, warnings };
  }

  if (radialScale === 'log10' && (r1 <= 0 || r2 <= 0)) {
    warnings.push('Logarithmic polar radial scale requires strictly positive r1 and r2.');
    return { model: null, warnings };
  }

  const R1 = Math.hypot(p1Pin.px - originPin.px, p1Pin.py - originPin.py);
  const R2 = Math.hypot(p2Pin.px - originPin.px, p2Pin.py - originPin.py);
  if (R1 < 1e-9 || R2 < 1e-9) {
    warnings.push('Polar reference pins P1 and P2 cannot coincide with the origin.');
    return { model: null, warnings };
  }

  const sr1 = radialScale === 'log10' ? Math.log10(r1) : r1;
  const sr2 = radialScale === 'log10' ? Math.log10(r2) : r2;

  const samePixelRadius = Math.abs(R2 - R1) <= 1e-6 * Math.max(R1, R2);
  const sameDataRadius = Math.abs(sr2 - sr1) <= 1e-12 * Math.max(1, Math.abs(sr1), Math.abs(sr2));

  let originAnchoredLinear = false;
  if (samePixelRadius) {
    if (radialScale === 'linear' && sameDataRadius && r1 > 0) {
      originAnchoredLinear = true;
    } else if (radialScale === 'log10') {
      warnings.push(
        'Logarithmic polar scale requires P1 and P2 at distinct radii from the origin (R1 != R2).',
      );
      return { model: null, warnings };
    } else {
      warnings.push(
        'Polar pins P1 and P2 have identical pixel radius (R1 == R2) but conflicting radial values.',
      );
      return { model: null, warnings };
    }
  } else if (sameDataRadius) {
    if (radialScale === 'linear' && r1 > 0) {
      // Both pins placed at equal data radius with slight pixel radius mismatch -> average radius with origin = 0
      originAnchoredLinear = true;
      const aspectDiff = Math.abs(R2 - R1) / Math.max(R1, R2);
      if (aspectDiff > 0.02) {
        warnings.push(
          `Polar pins have equal data radius (${r1}) but pixel radii differ by ${(aspectDiff * 100).toFixed(1)}% (possible elliptical aspect distortion).`,
        );
      }
    } else {
      warnings.push('Polar pins P1 and P2 must have distinct radial values when R1 != R2.');
      return { model: null, warnings };
    }
  }

  const toRad = angleUnit === 'deg' ? DEG_TO_RAD : 1;
  const theta1Rad = theta1Raw * toRad;
  const theta2Rad = theta2Raw !== null ? theta2Raw * toRad : null;

  const phi1 = canvasAzimuthCcw(p1Pin.px - originPin.px, p1Pin.py - originPin.py);
  const phi2 = canvasAzimuthCcw(p2Pin.px - originPin.px, p2Pin.py - originPin.py);
  const deltaPhiDir = wrap2Pi(dirSign * (phi2 - phi1));

  let angularScale = 1;
  let signedSectorMode = false;
  let sectorMidDeltaPhi = Math.PI;

  const onSameRay = deltaPhiDir < 1e-6 || TWO_PI - deltaPhiDir < 1e-6;
  if (!onSameRay && theta2Rad !== null) {
    const rawDeltaTheta = theta2Rad - theta1Rad;
    if (Math.abs(rawDeltaTheta) < 1e-9) {
      warnings.push('Polar P1 and P2 lie on distinct rays but share identical theta values; using standard 1:1 angular scale.');
      angularScale = 1;
    } else if (rawDeltaTheta > 0) {
      angularScale = rawDeltaTheta / deltaPhiDir;
      if (theta1Rad < 0 || theta2Rad < 0) {
        signedSectorMode = true;
        sectorMidDeltaPhi = deltaPhiDir / 2;
      }
    } else {
      // Negative raw delta: check if wrap-around in active rotation direction (e.g. 350 -> 10 deg)
      const wrappedDeltaTheta = wrap2Pi(rawDeltaTheta);
      if (wrappedDeltaTheta > 1e-9) {
        angularScale = wrappedDeltaTheta / deltaPhiDir;
      }
    }

    if (Math.abs(angularScale - 1) > 0.02) {
      warnings.push(
        `Non-unity polar angular scale factor (${angularScale.toFixed(4)}) calibrated from theta1/theta2.`,
      );
    }
  }

  // If originAnchoredLinear with slight R1/R2 difference, use mean pixel radius for r1
  const effectiveR1 = originAnchoredLinear ? (R1 + R2) / 2 : R1;

  return {
    model: {
      origin: { px: originPin.px, py: originPin.py },
      direction,
      dirSign,
      angleUnit,
      radialScale,
      R1: effectiveR1,
      R2,
      r1,
      r2,
      sr1,
      sr2,
      originAnchoredLinear,
      phi1,
      theta1Rad,
      theta2Rad,
      angularScale,
      signedSectorMode,
      sectorMidDeltaPhi,
      warnings,
    },
    warnings,
  };
}

export function polarPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solvePolarModel(axis);
  if (!model) return null;

  const dx = px - model.origin.px;
  const dy = py - model.origin.py;
  const distPx = Math.hypot(dx, dy);

  let r: number;
  if (model.originAnchoredLinear) {
    r = (model.r1 / model.R1) * distPx;
  } else {
    const sr = model.sr1 + ((model.sr2 - model.sr1) / (model.R2 - model.R1)) * (distPx - model.R1);
    r = model.radialScale === 'log10' ? Math.pow(10, sr) : sr;
  }
  if (!Number.isFinite(r)) return null;

  const phi = distPx < 1e-12 ? model.phi1 : canvasAzimuthCcw(dx, dy);
  let deltaPhi = wrap2Pi(model.dirSign * (phi - model.phi1));

  if (model.signedSectorMode) {
    // Place branch cut opposite to the calibrated sector midpoint
    let shifted = deltaPhi - model.sectorMidDeltaPhi;
    while (shifted > Math.PI) shifted -= TWO_PI;
    while (shifted <= -Math.PI) shifted += TWO_PI;
    deltaPhi = shifted + model.sectorMidDeltaPhi;
  }

  let thetaRad = model.theta1Rad + model.angularScale * deltaPhi;
  if (!model.signedSectorMode && Math.abs(model.angularScale - 1) < 1e-9) {
    thetaRad = wrap2Pi(thetaRad);
  }

  const thetaOut = model.angleUnit === 'deg' ? thetaRad * RAD_TO_DEG : thetaRad;
  const unitSuffix = model.angleUnit === 'deg' ? ' deg' : ' rad';
  const rFormatted = formatAxisValue(r, { type: model.radialScale, label: 'r' });
  const tFormatted = formatAxisValue(thetaOut, { type: 'linear', label: 'theta' });

  return {
    x: r,
    y: thetaOut,
    formatted: `r: ${rFormatted}, theta: ${tFormatted}${unitSuffix}`,
  };
}

/**
 * Exact polar inverse: (r, theta) -> PixelPoint.
 */
export function polarDataToPixel(
  axis: AxisSystem,
  r: number,
  theta: number,
): PixelPoint | null {
  if (!Number.isFinite(r) || !Number.isFinite(theta)) return null;
  const { model } = solvePolarModel(axis);
  if (!model) return null;

  let distPx: number;
  if (model.originAnchoredLinear) {
    distPx = (r / model.r1) * model.R1;
  } else {
    if (model.radialScale === 'log10' && r <= 0) return null;
    const sr = model.radialScale === 'log10' ? Math.log10(r) : r;
    distPx = model.R1 + ((sr - model.sr1) / (model.sr2 - model.sr1)) * (model.R2 - model.R1);
  }
  if (!Number.isFinite(distPx)) return null;

  const thetaRad = model.angleUnit === 'deg' ? theta * DEG_TO_RAD : theta;
  const deltaPhi = (thetaRad - model.theta1Rad) / model.angularScale;
  const phi = model.phi1 + model.dirSign * deltaPhi;

  // Canvas coordinates: +x right, +y down -> y = y0 - R * sin(phi)
  const px = model.origin.px + distPx * Math.cos(phi);
  const py = model.origin.py - distPx * Math.sin(phi);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getPolarAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solvePolarModel(axis);
  if (!model) return null;

  const rMin = model.originAnchoredLinear
    ? 0
    : model.radialScale === 'linear'
      ? Math.min(0, model.r1, model.r2)
      : Math.min(model.r1, model.r2);
  const rMax = Math.max(model.r1, model.r2);

  const fullCircle = model.angleUnit === 'deg' ? 360 : TWO_PI;
  const yMin = model.signedSectorMode
    ? Math.min(
        model.theta1Rad * (model.angleUnit === 'deg' ? RAD_TO_DEG : 1),
        (model.theta2Rad ?? model.theta1Rad) * (model.angleUnit === 'deg' ? RAD_TO_DEG : 1),
      )
    : 0;
  const yMax = model.signedSectorMode
    ? Math.max(
        model.theta1Rad * (model.angleUnit === 'deg' ? RAD_TO_DEG : 1),
        (model.theta2Rad ?? model.theta1Rad) * (model.angleUnit === 'deg' ? RAD_TO_DEG : 1),
      )
    : fullCircle * model.angularScale;

  return { xMin: rMin, xMax: rMax, yMin, yMax };
}
