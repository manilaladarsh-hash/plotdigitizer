/**
 * Bar Chart Axis Calibration Engine (`bar`):
 * - Supports vertical & horizontal bars, aligned or rotated
 * - Supports linear, log10 (positive & negative), and all other AxisScaleConfig types
 * - Emits non-zero baseline audit warnings for linear bar scales
 * - Implements BOTH exact `pixelToData` and exact `dataToPixel` inverse!
 */

import type {
  AxisScaleConfig,
  AxisSystem,
  CalibratedCoordinate,
  CalibrationPin,
  PixelPoint,
} from '../../types/domain.ts';
import type { CalibrationBounds } from '../../types/contracts.ts';
import {
  formatAxisValue,
  forwardScale,
  inverseScale,
  parseAxisInput,
  resolveScaleConfig,
} from './scales.ts';

export interface SolvedBarModel {
  orientation: 'vertical' | 'horizontal';
  valueScale: AxisScaleConfig;
  p1: PixelPoint;
  p2: PixelPoint;
  d1: number;
  d2: number;
  s1: number;
  s2: number;
  /** Axis pixel length L = ||p2 - p1|| */
  axisLengthPx: number;
  /** Unit vector along calibrated value axis */
  ev: { x: number; y: number };
  /** Orthonormal unit vector along category axis */
  ec: { x: number; y: number };
  /** Reference category origin coordinate (p1.px for vertical, p1.py for horizontal) */
  catOrigin: number;
  orthogonalityErrorDeg: number;
  nonZeroBaselineWarning: boolean;
  warnings: string[];
}

function getBarPinValue(
  pin: CalibrationPin,
  orientation: 'vertical' | 'horizontal',
  scale: AxisScaleConfig,
): number | null {
  if (orientation === 'horizontal') {
    if (pin.valX !== undefined && Number.isFinite(pin.valX)) return pin.valX;
    if (pin.rawInputX) return parseAxisInput(pin.rawInputX, scale);
    if (pin.valY !== undefined && Number.isFinite(pin.valY)) return pin.valY;
    if (pin.rawInputY) return parseAxisInput(pin.rawInputY, scale);
    return null;
  }
  if (pin.valY !== undefined && Number.isFinite(pin.valY)) return pin.valY;
  if (pin.rawInputY) return parseAxisInput(pin.rawInputY, scale);
  if (pin.valX !== undefined && Number.isFinite(pin.valX)) return pin.valX;
  if (pin.rawInputX) return parseAxisInput(pin.rawInputX, scale);
  return null;
}

export function solveBarModel(
  axis: AxisSystem,
): { model: SolvedBarModel | null; warnings: string[] } {
  const warnings: string[] = [];

  const pinBase = axis.pins.find((p) => p.role === 'barBase');
  const pinTop = axis.pins.find((p) => p.role === 'barTop');
  if (!pinBase || !pinTop) {
    warnings.push('Bar calibration requires 2 pins (barBase and barTop).');
    return { model: null, warnings };
  }

  const rawDx = pinTop.px - pinBase.px;
  const rawDy = pinTop.py - pinBase.py;
  const rawLen = Math.hypot(rawDx, rawDy);
  if (rawLen < 1e-9) {
    warnings.push('Bar calibration pins cannot coincide.');
    return { model: null, warnings };
  }

  const orientation: 'vertical' | 'horizontal' =
    axis.barOrientation ?? (Math.abs(rawDy) >= Math.abs(rawDx) ? 'vertical' : 'horizontal');

  const rawScale = orientation === 'horizontal' ? axis.xScale : axis.yScale;
  const d1 = getBarPinValue(pinBase, orientation, rawScale);
  const d2 = getBarPinValue(pinTop, orientation, rawScale);
  if (d1 === null || d2 === null) {
    warnings.push('Bar calibration pins must have valid numeric values.');
    return { model: null, warnings };
  }

  const resolvedScale = resolveScaleConfig(rawScale, [d1, d2]);
  if (resolvedScale.error) {
    warnings.push(resolvedScale.error);
    return { model: null, warnings };
  }
  const valueScale = resolvedScale.config;

  const s1 = forwardScale(d1, valueScale);
  const s2 = forwardScale(d2, valueScale);
  if (!Number.isFinite(s1) || !Number.isFinite(s2) || Math.abs(s2 - s1) < 1e-15) {
    warnings.push('Bar calibration endpoints must have distinct valid scale values.');
    return { model: null, warnings };
  }

  // Compute deviation from ideal vertical/horizontal axis
  const idealAngleDeg =
    orientation === 'vertical'
      ? (Math.atan2(Math.abs(rawDx), Math.abs(rawDy)) * 180) / Math.PI
      : (Math.atan2(Math.abs(rawDy), Math.abs(rawDx)) * 180) / Math.PI;

  const p1: PixelPoint = { px: pinBase.px, py: pinBase.py };
  let p2: PixelPoint;
  if (axis.barRotated) {
    p2 = { px: pinTop.px, py: pinTop.py };
  } else if (orientation === 'vertical') {
    p2 = { px: pinBase.px, py: pinTop.py };
  } else {
    p2 = { px: pinTop.px, py: pinBase.py };
  }

  const dx = p2.px - p1.px;
  const dy = p2.py - p1.py;
  const axisLengthPx = Math.hypot(dx, dy);
  if (axisLengthPx < 1e-9) {
    warnings.push(
      `Bar pins have zero span along the ${orientation} value axis; enable rotated bar mode or separate pins.`,
    );
    return { model: null, warnings };
  }

  const ev = { x: dx / axisLengthPx, y: dy / axisLengthPx };
  // Choose orthonormal category vector pointing positively (+x for vertical, +y for horizontal)
  let ec: { x: number; y: number };
  if (orientation === 'vertical') {
    ec = -ev.y >= 0 ? { x: -ev.y, y: ev.x } : { x: ev.y, y: -ev.x };
  } else {
    ec = ev.x >= 0 ? { x: -ev.y, y: ev.x } : { x: ev.y, y: -ev.x };
  }
  const catOrigin = orientation === 'vertical' ? p1.px : p1.py;

  // Non-zero baseline audit warning for linear bar scales
  const minVal = Math.min(d1, d2);
  const maxVal = Math.max(d1, d2);
  const nonZeroBaselineWarning =
    valueScale.type === 'linear' &&
    Math.min(Math.abs(d1), Math.abs(d2)) > 1e-9 &&
    minVal * maxVal > 0;
  if (nonZeroBaselineWarning) {
    warnings.push(
      `Non-zero bar chart baseline detected (${formatAxisValue(d1, valueScale)} to ${formatAxisValue(d2, valueScale)}): truncated baselines visually distort bar length ratios.`,
    );
  }

  if (!axis.barRotated && idealAngleDeg > 2.0) {
    warnings.push(
      `Bar calibration pins are tilted by ${idealAngleDeg.toFixed(1)} deg from ${orientation}; axis was snapped orthogonally.`,
    );
  }

  return {
    model: {
      orientation,
      valueScale,
      p1,
      p2,
      d1,
      d2,
      s1,
      s2,
      axisLengthPx,
      ev,
      ec,
      catOrigin,
      orthogonalityErrorDeg: idealAngleDeg,
      nonZeroBaselineWarning,
      warnings,
    },
    warnings,
  };
}

export function barPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveBarModel(axis);
  if (!model) return null;

  const rx = px - model.p1.px;
  const ry = py - model.p1.py;
  const t = (rx * model.ev.x + ry * model.ev.y) / model.axisLengthPx;
  const scaledVal = model.s1 + t * (model.s2 - model.s1);
  const val = inverseScale(scaledVal, model.valueScale);
  if (!Number.isFinite(val)) return null;

  const catPos = model.catOrigin + (rx * model.ec.x + ry * model.ec.y);
  const formattedVal = formatAxisValue(val, model.valueScale);

  if (model.orientation === 'vertical') {
    return {
      x: catPos,
      y: val,
      formatted: `${formattedVal} (pos ${catPos.toFixed(1)} px)`,
    };
  }
  return {
    x: val,
    y: catPos,
    formatted: `${formattedVal} (pos ${catPos.toFixed(1)} px)`,
  };
}

/**
 * Exact bar inverse:
 * - vertical bar: (x = categoryPosPx, y = value) -> PixelPoint
 * - horizontal bar: (x = value, y = categoryPosPx) -> PixelPoint
 */
export function barDataToPixel(
  axis: AxisSystem,
  x: number,
  y: number,
): PixelPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { model } = solveBarModel(axis);
  if (!model) return null;

  const catPos = model.orientation === 'vertical' ? x : y;
  const val = model.orientation === 'vertical' ? y : x;

  const scaledVal = forwardScale(val, model.valueScale);
  if (!Number.isFinite(scaledVal)) return null;

  const t = (scaledVal - model.s1) / (model.s2 - model.s1);
  const alongAxis = t * model.axisLengthPx;
  const alongCat = catPos - model.catOrigin;

  const px = model.p1.px + alongCat * model.ec.x + alongAxis * model.ev.x;
  const py = model.p1.py + alongCat * model.ec.y + alongAxis * model.ev.y;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getBarAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solveBarModel(axis);
  if (!model) return null;

  const vMin = Math.min(model.d1, model.d2);
  const vMax = Math.max(model.d1, model.d2);
  if (model.orientation === 'vertical') {
    return {
      xMin: Math.min(model.p1.px, model.p2.px),
      xMax: Math.max(model.p1.px, model.p2.px),
      yMin: vMin,
      yMax: vMax,
    };
  }
  return {
    xMin: vMin,
    xMax: vMax,
    yMin: Math.min(model.p1.py, model.p2.py),
    yMax: Math.max(model.p1.py, model.p2.py),
  };
}
