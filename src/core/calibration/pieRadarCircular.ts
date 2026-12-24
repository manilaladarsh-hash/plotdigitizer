/**
 * Pie / Donut (`pie`), Radar / Spider (`radar`), and Circular Chart Recorder (`circular-chart`)
 * calibration engines with exact bi-directional `pixelToData` and `dataToPixel` transforms.
 */

import type {
  AxisScaleConfig,
  AxisSystem,
  CalibratedCoordinate,
  PixelPoint,
} from '../../types/domain.ts';
import type { CalibrationBounds } from '../../types/contracts.ts';
import { formatAxisValue } from './scales.ts';
import { wrap2Pi } from './polar.ts';

const TWO_PI = 2 * Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface CircleFitResult {
  cx: number;
  cy: number;
  radius: number;
}

/**
 * Exact circumcircle through 3 non-collinear points using determinant formulation.
 * Returns null if points are collinear or degenerate.
 */
export function getCircleFrom3Pts(
  p1: PixelPoint,
  p2: PixelPoint,
  p3: PixelPoint,
): CircleFitResult | null {
  const x1 = p1.px;
  const y1 = p1.py;
  const x2 = p2.px;
  const y2 = p2.py;
  const x3 = p3.px;
  const y3 = p3.py;

  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  const scale =
    Math.hypot(x2 - x1, y2 - y1) * Math.hypot(x3 - x2, y3 - y2) +
    Math.hypot(x1 - x3, y1 - y3);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-9 * Math.max(1, scale)) {
    return null;
  }

  const s1 = x1 * x1 + y1 * y1;
  const s2 = x2 * x2 + y2 * y2;
  const s3 = x3 * x3 + y3 * y3;

  const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / d;
  const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / d;
  const radius = Math.hypot(x1 - cx, y1 - cy);

  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(radius) || radius <= 0) {
    return null;
  }
  return { cx, cy, radius };
}

/* ============================================================================
 * 1. Pie / Donut Axes (`pie`)
 * ============================================================================ */

export interface SolvedPieModel {
  center: PixelPoint;
  start: PixelPoint;
  direction: 'cw' | 'ccw';
  dirSign: 1 | -1;
  a: number;
  b: number;
  tiltRad: number;
  cosTilt: number;
  sinTilt: number;
  innerFraction: number;
  startAngleRad: number;
  warnings: string[];
}

export function solvePieModel(
  axis: AxisSystem,
): { model: SolvedPieModel | null; warnings: string[] } {
  const warnings: string[] = [];
  const centerPin = axis.pins.find((p) => p.role === 'pieCenter');
  const startPin = axis.pins.find((p) => p.role === 'pieStart');

  if (!centerPin || !startPin) {
    warnings.push('Pie calibration requires 2 pins (pieCenter and pieStart).');
    return { model: null, warnings };
  }

  const ratio = axis.pieEllipse?.ratio ?? 1;
  const tiltRad = axis.pieEllipse?.tiltRad ?? 0;
  const innerFraction = axis.pieEllipse?.innerFraction ?? 0;

  if (!Number.isFinite(ratio) || ratio <= 1e-6) {
    warnings.push('Pie ellipse aspect ratio must be strictly positive.');
    return { model: null, warnings };
  }
  if (!Number.isFinite(tiltRad)) {
    warnings.push('Pie ellipse tilt angle must be finite.');
    return { model: null, warnings };
  }
  if (!Number.isFinite(innerFraction) || innerFraction < 0 || innerFraction >= 1) {
    warnings.push('Pie inner donut hole fraction must be in [0, 1).');
    return { model: null, warnings };
  }

  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);
  const dx = startPin.px - centerPin.px;
  const dy = startPin.py - centerPin.py;
  const uStartPrime = dx * cosTilt + dy * sinTilt;
  const vStartPrime = -dx * sinTilt + dy * cosTilt;

  const a = Math.hypot(uStartPrime, vStartPrime / ratio);
  const b = ratio * a;
  if (!Number.isFinite(a) || a < 1e-9 || b < 1e-9) {
    warnings.push('Pie start pin cannot coincide with the pie center.');
    return { model: null, warnings };
  }

  const uStart = uStartPrime / a;
  const vStart = vStartPrime / b;
  const startAngleRad = Math.atan2(vStart, uStart);
  const direction: 'cw' | 'ccw' = axis.pieDirection ?? 'cw';
  // Canvas +y down => atan2(v, u) increases clockwise
  const dirSign: 1 | -1 = direction === 'cw' ? 1 : -1;

  return {
    model: {
      center: { px: centerPin.px, py: centerPin.py },
      start: { px: startPin.px, py: startPin.py },
      direction,
      dirSign,
      a,
      b,
      tiltRad,
      cosTilt,
      sinTilt,
      innerFraction,
      startAngleRad,
      warnings,
    },
    warnings,
  };
}

export function piePixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solvePieModel(axis);
  if (!model) return null;

  const dx = px - model.center.px;
  const dy = py - model.center.py;
  const u = (dx * model.cosTilt + dy * model.sinTilt) / model.a;
  const v = (-dx * model.sinTilt + dy * model.cosTilt) / model.b;
  const rUnit = Math.hypot(u, v);

  const psi = rUnit < 1e-12 ? model.startAngleRad : Math.atan2(v, u);
  const deltaRad = wrap2Pi(model.dirSign * (psi - model.startAngleRad));
  const angleDeg = deltaRad * RAD_TO_DEG;
  const percent = angleDeg / 3.6;

  let warning: string | undefined;
  if (model.innerFraction > 0 && rUnit < model.innerFraction - 1e-6) {
    warning = 'Point lies inside the inner donut hole.';
  }

  return {
    x: angleDeg,
    y: rUnit,
    z: percent,
    formatted: `${angleDeg.toFixed(2)} deg (${percent.toFixed(2)}%)`,
    ...(warning ? { warning } : {}),
  };
}

/**
 * Exact elliptical/donut pie inverse: (angleDeg, radiusFrac = 1) -> PixelPoint.
 */
export function pieDataToPixel(
  axis: AxisSystem,
  angleDeg: number,
  radiusFrac = 1,
): PixelPoint | null {
  if (!Number.isFinite(angleDeg) || !Number.isFinite(radiusFrac)) return null;
  const { model } = solvePieModel(axis);
  if (!model) return null;

  const psi = model.startAngleRad + model.dirSign * (angleDeg * DEG_TO_RAD);
  const uPrime = model.a * radiusFrac * Math.cos(psi);
  const vPrime = model.b * radiusFrac * Math.sin(psi);

  const px = model.center.px + uPrime * model.cosTilt - vPrime * model.sinTilt;
  const py = model.center.py + uPrime * model.sinTilt + vPrime * model.cosTilt;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getPieAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solvePieModel(axis);
  if (!model) return null;
  return {
    xMin: 0,
    xMax: 360,
    yMin: model.innerFraction,
    yMax: 1,
  };
}

/* ============================================================================
 * 2. Radar / Spider Axes (`radar`)
 * ============================================================================ */

export interface SolvedRadarModel {
  center: PixelPoint;
  tip: PixelPoint;
  radiusPx: number;
  startAngleRad: number;
  spokes: number;
  direction: 'cw' | 'ccw';
  dirSign: 1 | -1;
  ranges: Array<{ label?: string; min: number; max: number }>;
  warnings: string[];
}

export function solveRadarModel(
  axis: AxisSystem,
): { model: SolvedRadarModel | null; warnings: string[] } {
  const warnings: string[] = [];
  const centerPin = axis.pins.find((p) => p.role === 'radarCenter');
  const tipPin = axis.pins.find((p) => p.role === 'radarTip');

  if (!centerPin || !tipPin) {
    warnings.push('Radar calibration requires 2 pins (radarCenter and radarTip).');
    return { model: null, warnings };
  }

  const radiusPx = Math.hypot(tipPin.px - centerPin.px, tipPin.py - centerPin.py);
  if (!Number.isFinite(radiusPx) || radiusPx < 1e-9) {
    warnings.push('Radar spoke tip cannot coincide with the radar center.');
    return { model: null, warnings };
  }

  const spokes = Math.round(axis.radarSpokes ?? 6);
  if (!Number.isFinite(spokes) || spokes < 3 || spokes > 360) {
    warnings.push('Radar chart requires between 3 and 360 spokes.');
    return { model: null, warnings };
  }

  const defaultMin = axis.radarMin ?? 0;
  const defaultMax =
    axis.radarMax ?? tipPin.valY ?? tipPin.valX ?? 100;
  if (!Number.isFinite(defaultMin) || !Number.isFinite(defaultMax) || defaultMax === defaultMin) {
    warnings.push('Radar chart requires distinct finite min and max scale bounds.');
    return { model: null, warnings };
  }

  const ranges: Array<{ label?: string; min: number; max: number }> = [];
  for (let i = 0; i < spokes; i++) {
    const custom = axis.radarSpokeRanges?.[i];
    const min = custom?.min ?? defaultMin;
    const max = custom?.max ?? defaultMax;
    if (!Number.isFinite(min) || !Number.isFinite(max) || max === min) {
      warnings.push(`Radar spoke ${i + 1} has invalid range [${min}, ${max}].`);
      return { model: null, warnings };
    }
    ranges.push({ label: custom?.label, min, max });
  }

  const startAngleRad = Math.atan2(tipPin.py - centerPin.py, tipPin.px - centerPin.px);
  const direction: 'cw' | 'ccw' = axis.radarDirection ?? 'cw';
  // Canvas +y down => increasing atan2 is clockwise
  const dirSign: 1 | -1 = direction === 'cw' ? 1 : -1;

  return {
    model: {
      center: { px: centerPin.px, py: centerPin.py },
      tip: { px: tipPin.px, py: tipPin.py },
      radiusPx,
      startAngleRad,
      spokes,
      direction,
      dirSign,
      ranges,
      warnings,
    },
    warnings,
  };
}

export function radarPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveRadarModel(axis);
  if (!model) return null;

  const dx = px - model.center.px;
  const dy = py - model.center.py;
  const dist = Math.hypot(dx, dy);

  const angle = dist < 1e-12 ? model.startAngleRad : Math.atan2(dy, dx);
  const delta = wrap2Pi(model.dirSign * (angle - model.startAngleRad));
  const step = TWO_PI / model.spokes;
  const spokeIdx = Math.round(delta / step) % model.spokes;
  const spokeAngle = model.startAngleRad + model.dirSign * spokeIdx * step;

  // Orthogonal projection along the nearest spoke unit vector
  const frac = (dx * Math.cos(spokeAngle) + dy * Math.sin(spokeAngle)) / model.radiusPx;
  const range = model.ranges[spokeIdx]!;
  const value = range.min + frac * (range.max - range.min);
  if (!Number.isFinite(value)) return null;

  const spokeLabel = range.label ?? `Spoke ${spokeIdx + 1}`;
  const formattedVal = formatAxisValue(value, { type: 'linear', label: spokeLabel });

  return {
    x: spokeIdx + 1,
    y: value,
    formatted: `${spokeLabel}: ${formattedVal}`,
  };
}

/**
 * Exact radar inverse: (spoke1Based, value) -> PixelPoint.
 */
export function radarDataToPixel(
  axis: AxisSystem,
  spoke1Based: number,
  value: number,
): PixelPoint | null {
  if (!Number.isFinite(spoke1Based) || !Number.isFinite(value)) return null;
  const { model } = solveRadarModel(axis);
  if (!model) return null;

  const kFloat = spoke1Based - 1;
  const kIdx = ((Math.round(kFloat) % model.spokes) + model.spokes) % model.spokes;
  const range = model.ranges[kIdx]!;
  const frac = (value - range.min) / (range.max - range.min);

  const step = TWO_PI / model.spokes;
  const angle = model.startAngleRad + model.dirSign * kFloat * step;

  const px = model.center.px + frac * model.radiusPx * Math.cos(angle);
  const py = model.center.py + frac * model.radiusPx * Math.sin(angle);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getRadarAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solveRadarModel(axis);
  if (!model) return null;
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  for (const r of model.ranges) {
    if (r.min < yMin) yMin = r.min;
    if (r.max > yMax) yMax = r.max;
  }
  return {
    xMin: 1,
    xMax: model.spokes,
    yMin,
    yMax,
  };
}

/* ============================================================================
 * 3. Circular Chart Recorder Axes (`circular-chart`)
 * ============================================================================ */

export interface SolvedCircularChartModel {
  chartCenter: PixelPoint;
  rimRadiusPx: number;
  penCenter: PixelPoint;
  penRadiusPx: number;
  /** Distance D between chart center and pen arm pivot */
  pivotDistPx: number;
  /** Canvas-space azimuth atan2(y_pen - y_c, x_pen - x_c) at startTimeMs */
  psiPen0: number;
  /** Which side of (chartCenter -> penCenter) the pen arc bends toward (+1 or -1) */
  penSide: 1 | -1;
  /** Chart paper rotation sign in canvas azimuth (-1 for cw paper rotation, +1 for ccw) */
  rotSign: 1 | -1;
  rMinPx: number;
  rMaxPx: number;
  rMin: number;
  rMax: number;
  startTimeMs: number;
  rotationDurationMs: number;
  warnings: string[];
}

export function solveCircularChartModel(
  axis: AxisSystem,
): { model: SolvedCircularChartModel | null; warnings: string[] } {
  const warnings: string[] = [];

  const p0 = axis.pins.find((p) => p.role === 'circularPen0');
  const p1 = axis.pins.find((p) => p.role === 'circularPen1');
  const p2 = axis.pins.find((p) => p.role === 'circularPen2');
  const p3 = axis.pins.find((p) => p.role === 'circularRim1');
  const p4 = axis.pins.find((p) => p.role === 'circularRim2');

  if (!p0 || !p1 || !p2 || !p3 || !p4) {
    warnings.push(
      'Circular chart calibration requires 5 pins (circularPen0, circularPen1, circularPen2, circularRim1, circularRim2).',
    );
    return { model: null, warnings };
  }

  const penCircle = getCircleFrom3Pts(p0, p1, p2);
  if (!penCircle) {
    warnings.push('Circular chart pen arc pins (Pen0, Pen1, Pen2) are collinear or degenerate.');
    return { model: null, warnings };
  }

  const rimCircle = getCircleFrom3Pts(p2, p3, p4);
  if (!rimCircle) {
    warnings.push('Circular chart rim pins (Pen2, Rim1, Rim2) are collinear or degenerate.');
    return { model: null, warnings };
  }

  const chartCenter: PixelPoint = { px: rimCircle.cx, py: rimCircle.cy };
  const penCenter: PixelPoint = { px: penCircle.cx, py: penCircle.cy };
  const pivotDistPx = Math.hypot(penCenter.px - chartCenter.px, penCenter.py - chartCenter.py);
  if (!Number.isFinite(pivotDistPx) || pivotDistPx < 1e-6) {
    warnings.push('Circular chart pen pivot coincides with chart center.');
    return { model: null, warnings };
  }

  const rMinPx = Math.hypot(p0.px - chartCenter.px, p0.py - chartCenter.py);
  const rMaxPx = Math.hypot(p2.px - chartCenter.px, p2.py - chartCenter.py);
  if (Math.abs(rMaxPx - rMinPx) < 1e-6) {
    warnings.push('Circular chart inner pen pin (Pen0) and outer rim pin (Pen2) must have distinct radii.');
    return { model: null, warnings };
  }

  const cfg = axis.circularChart;
  const startTimeMs = cfg?.startTimeMs ?? 0;
  const rotationDurationMs = cfg?.rotationDurationMs ?? 86_400_000;
  const rotationDirection = cfg?.rotationDirection ?? 'cw';
  const rMin = cfg?.rMin ?? p0.valY ?? p0.valX ?? 0;
  const rMax = cfg?.rMax ?? p2.valY ?? p2.valX ?? 100;

  if (!Number.isFinite(startTimeMs) || !Number.isFinite(rotationDurationMs) || rotationDurationMs <= 0) {
    warnings.push('Circular chart requires finite startTimeMs and strictly positive rotationDurationMs.');
    return { model: null, warnings };
  }
  if (!Number.isFinite(rMin) || !Number.isFinite(rMax) || rMin === rMax) {
    warnings.push('Circular chart requires distinct finite rMin and rMax values.');
    return { model: null, warnings };
  }

  const psiPen0 = Math.atan2(penCenter.py - chartCenter.py, penCenter.px - chartCenter.px);

  // Determine penSide via cross product of (penCenter - chartCenter) x (p1 - chartCenter)
  const crossP1 =
    (penCenter.px - chartCenter.px) * (p1.py - chartCenter.py) -
    (penCenter.py - chartCenter.py) * (p1.px - chartCenter.px);
  const crossP2 =
    (penCenter.px - chartCenter.px) * (p2.py - chartCenter.py) -
    (penCenter.py - chartCenter.py) * (p2.px - chartCenter.px);
  const refCross = Math.abs(crossP1) > 1e-9 ? crossP1 : crossP2;
  const penSide: 1 | -1 = cfg?.penSide ?? (refCross >= 0 ? 1 : -1);

  // When chart rotates CW under stationary pen, time labels advance CCW in canvas angle (-1)
  const rotSign: 1 | -1 = rotationDirection === 'cw' ? -1 : 1;

  return {
    model: {
      chartCenter,
      rimRadiusPx: rimCircle.radius,
      penCenter,
      penRadiusPx: penCircle.radius,
      pivotDistPx,
      psiPen0,
      penSide,
      rotSign,
      rMinPx,
      rMaxPx,
      rMin,
      rMax,
      startTimeMs,
      rotationDurationMs,
      warnings,
    },
    warnings,
  };
}

export function circularChartPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveCircularChartModel(axis);
  if (!model) return null;

  const dx = px - model.chartCenter.px;
  const dy = py - model.chartCenter.py;
  const rPx = Math.hypot(dx, dy);

  const value =
    model.rMin +
    ((model.rMax - model.rMin) * (rPx - model.rMinPx)) / (model.rMaxPx - model.rMinPx);

  let warning: string | undefined;
  let gamma = 0;
  if (rPx > 1e-9) {
    const rawCos =
      (model.pivotDistPx * model.pivotDistPx +
        rPx * rPx -
        model.penRadiusPx * model.penRadiusPx) /
      (2 * model.pivotDistPx * rPx);
    if (rawCos < -1 - 1e-6 || rawCos > 1 + 1e-6) {
      warning = 'Point lies outside the physical reach of the calibrated circular recorder pen arm.';
    }
    const clampedCos = Math.max(-1, Math.min(1, rawCos));
    gamma = Math.acos(clampedCos);
  } else {
    warning = 'Point lies at chart center; pen-arc time angle is indeterminate.';
  }

  const psiPoint = rPx > 1e-9 ? Math.atan2(dy, dx) : model.psiPen0;
  const psiPivot = psiPoint - model.penSide * gamma;
  const deltaPsi = wrap2Pi(model.rotSign * (psiPivot - model.psiPen0));
  const timeMs = model.startTimeMs + model.rotationDurationMs * (deltaPsi / TWO_PI);

  if (!Number.isFinite(timeMs) || !Number.isFinite(value)) return null;

  const timeScaleCfg: AxisScaleConfig = {
    type: axis.xScale.type === 'date' ? 'date' : 'date',
    label: axis.xScale.label || 'Time',
    dateFormat: axis.xScale.dateFormat ?? 'yyyy-mm-dd hh:ii:ss',
  };
  const valScaleCfg: AxisScaleConfig = {
    type: 'linear',
    label: axis.yScale.label || 'Value',
  };

  return {
    x: timeMs,
    y: value,
    formatted: `${formatAxisValue(timeMs, timeScaleCfg)}, ${formatAxisValue(value, valScaleCfg)}`,
    ...(warning ? { warning } : {}),
  };
}

/**
 * Exact Circular Chart Recorder inverse: (timestampMs, value) -> PixelPoint.
 * Solves exact intersection of the rotated pen-arm circle with the value circle of radius rPx!
 */
export function circularChartDataToPixel(
  axis: AxisSystem,
  timestampMs: number,
  value: number,
): PixelPoint | null {
  if (!Number.isFinite(timestampMs) || !Number.isFinite(value)) return null;
  const { model } = solveCircularChartModel(axis);
  if (!model) return null;

  const rPx =
    model.rMinPx +
    ((value - model.rMin) / (model.rMax - model.rMin)) * (model.rMaxPx - model.rMinPx);
  if (!Number.isFinite(rPx)) return null;

  if (rPx <= 1e-9) {
    return { px: model.chartCenter.px, py: model.chartCenter.py };
  }

  const rawCos =
    (model.pivotDistPx * model.pivotDistPx +
      rPx * rPx -
      model.penRadiusPx * model.penRadiusPx) /
    (2 * model.pivotDistPx * rPx);
  const clampedCos = Math.max(-1, Math.min(1, rawCos));
  const gamma = Math.acos(clampedCos);

  const fracRot = (timestampMs - model.startTimeMs) / model.rotationDurationMs;
  const psiPivot = model.psiPen0 + model.rotSign * TWO_PI * fracRot;
  const psi = psiPivot + model.penSide * gamma;

  const px = model.chartCenter.px + rPx * Math.cos(psi);
  const py = model.chartCenter.py + rPx * Math.sin(psi);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function getCircularChartAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solveCircularChartModel(axis);
  if (!model) return null;
  return {
    xMin: model.startTimeMs,
    xMax: model.startTimeMs + model.rotationDurationMs,
    yMin: Math.min(model.rMin, model.rMax),
    yMax: Math.max(model.rMin, model.rMax),
  };
}
