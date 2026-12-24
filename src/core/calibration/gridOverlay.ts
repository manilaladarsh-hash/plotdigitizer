/**
 * Warped / calibrated major & minor coordinate grid overlay generator
 * across ALL 10 plot types (XY affine/homography, Bar, Polar, Ternary,
 * Map, Image, Pie, Radar, Circular Chart, Heatmap).
 */

import type {
  AxisScaleConfig,
  AxisSystem,
  GridLineOverlay,
  PixelPoint,
} from '../../types/domain.ts';
import {
  formatAxisValue,
  forwardScale,
  inverseScale,
} from './scales.ts';
import {
  getXYAxisBounds,
  solveXYModel,
  xyDataToPixel,
} from './xyTransform.ts';
import { barDataToPixel, solveBarModel } from './bar.ts';
import { polarDataToPixel, solvePolarModel } from './polar.ts';
import { solveTernaryModel, ternaryDataToPixel } from './ternary.ts';
import {
  circularChartDataToPixel,
  pieDataToPixel,
  radarDataToPixel,
  solveCircularChartModel,
  solvePieModel,
  solveRadarModel,
} from './pieRadarCircular.ts';
import {
  mapDataToPixel,
  solveMapModel,
} from './mapAndMeasure.ts';

const MAX_GRID_LINES = 220;

interface TickSpec {
  majors: number[];
  minors: number[];
}

/**
 * Paul Heckbert's "Nice Numbers for Graph Labels" algorithm.
 */
function niceStep(range: number, targetTicks: number): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const rough = range / Math.max(1, targetTicks);
  const exp = Math.floor(Math.log10(rough));
  const frac = rough / Math.pow(10, exp);
  let niceFrac: number;
  if (frac <= 1.5) niceFrac = 1;
  else if (frac <= 3) niceFrac = 2;
  else if (frac <= 7) niceFrac = 5;
  else niceFrac = 10;
  return niceFrac * Math.pow(10, exp);
}

function generateLinearTicks(min: number, max: number, targetMajor = 6): TickSpec {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return { majors: [], minors: [] };

  const step = niceStep(span, targetMajor);
  const start = Math.ceil((lo - 1e-12 * span) / step) * step;
  const majors: number[] = [];
  const minors: number[] = [];

  const maxTicks = 40;
  for (let i = 0; i <= maxTicks; i++) {
    const v = start + i * step;
    if (v > hi + 1e-9 * step) break;
    const clean = Math.abs(v) < 1e-12 * step ? 0 : Number(v.toPrecision(12));
    majors.push(clean);
  }

  // Add minor ticks halfway (or 1/5) when major count is modest
  const subDivs = majors.length <= 8 ? 2 : 1;
  if (subDivs > 1) {
    const minorStep = step / subDivs;
    const mStart = Math.ceil((lo - 1e-12 * span) / minorStep) * minorStep;
    for (let i = 0; i <= maxTicks * subDivs; i++) {
      const v = mStart + i * minorStep;
      if (v > hi + 1e-9 * minorStep) break;
      const isMajor = majors.some((m) => Math.abs(m - v) < 1e-7 * step);
      if (!isMajor) minors.push(Number(v.toPrecision(12)));
    }
  }

  return { majors, minors };
}

function generateLog10Ticks(min: number, max: number, isNegative: boolean): TickSpec {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const absLo = isNegative ? -hi : lo;
  const absHi = isNegative ? -lo : hi;
  if (absLo <= 0 || absHi <= 0 || absHi <= absLo) return { majors: [], minors: [] };

  const expMin = Math.floor(Math.log10(absLo));
  const expMax = Math.ceil(Math.log10(absHi));
  const decades = expMax - expMin;
  if (!Number.isFinite(decades) || decades > 30) return { majors: [], minors: [] };

  const stepExp = decades > 10 ? Math.ceil(decades / 8) : 1;
  const sign = isNegative ? -1 : 1;
  const majors: number[] = [];
  const minors: number[] = [];

  for (let e = expMin; e <= expMax; e += stepExp) {
    const base = Math.pow(10, e);
    const val = sign * base;
    if (val >= lo - 1e-12 * Math.abs(lo) && val <= hi + 1e-12 * Math.abs(hi)) {
      majors.push(val);
    }
    if (stepExp === 1 && decades <= 5) {
      for (let m = 2; m <= 9; m++) {
        const mv = sign * m * base;
        if (mv >= lo && mv <= hi) {
          minors.push(mv);
        }
      }
    }
  }
  majors.sort((a, b) => a - b);
  minors.sort((a, b) => a - b);
  return { majors, minors };
}

function generateDateTicks(minMs: number, maxMs: number, targetMajor = 6): TickSpec {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return { majors: [], minors: [] };

  const candidates = [
    1000,
    5000,
    10_000,
    30_000,
    60_000,
    5 * 60_000,
    15 * 60_000,
    30 * 60_000,
    3_600_000,
    6 * 3_600_000,
    12 * 3_600_000,
    86_400_000,
    7 * 86_400_000,
    30 * 86_400_000,
    90 * 86_400_000,
    365 * 86_400_000,
  ];
  const rough = span / Math.max(1, targetMajor);
  let step = candidates[candidates.length - 1]!;
  for (const c of candidates) {
    if (c >= rough) {
      step = c;
      break;
    }
  }
  if (rough > step) {
    step = niceStep(span, targetMajor);
  }

  const start = Math.ceil(lo / step) * step;
  const majors: number[] = [];
  for (let i = 0; i < 30; i++) {
    const v = start + i * step;
    if (v > hi + 1e-6 * step) break;
    majors.push(v);
  }
  return { majors, minors: [] };
}

function generateTicksForScale(
  min: number,
  max: number,
  scale: AxisScaleConfig,
  targetMajor = 6,
): TickSpec {
  switch (scale.type) {
    case 'log10':
      return generateLog10Ticks(min, max, Boolean(scale.logNegative));
    case 'log2': {
      const lo = Math.min(min, max);
      const hi = Math.max(min, max);
      const neg = Boolean(scale.logNegative);
      const absLo = neg ? -hi : lo;
      const absHi = neg ? -lo : hi;
      if (absLo <= 0 || absHi <= 0) return { majors: [], minors: [] };
      const eMin = Math.floor(Math.log2(absLo));
      const eMax = Math.ceil(Math.log2(absHi));
      const step = Math.max(1, Math.ceil((eMax - eMin) / 8));
      const sign = neg ? -1 : 1;
      const majors: number[] = [];
      for (let e = eMin; e <= eMax; e += step) {
        const v = sign * Math.pow(2, e);
        if (v >= lo && v <= hi) majors.push(v);
      }
      majors.sort((a, b) => a - b);
      return { majors, minors: [] };
    }
    case 'ln': {
      const lo = Math.min(min, max);
      const hi = Math.max(min, max);
      const neg = Boolean(scale.logNegative);
      const absLo = neg ? -hi : lo;
      const absHi = neg ? -lo : hi;
      if (absLo <= 0 || absHi <= 0) return { majors: [], minors: [] };
      const eMin = Math.floor(Math.log(absLo));
      const eMax = Math.ceil(Math.log(absHi));
      const step = Math.max(1, Math.ceil((eMax - eMin) / 8));
      const sign = neg ? -1 : 1;
      const majors: number[] = [];
      for (let e = eMin; e <= eMax; e += step) {
        const v = sign * Math.exp(e);
        if (v >= lo && v <= hi) majors.push(v);
      }
      majors.sort((a, b) => a - b);
      return { majors, minors: [] };
    }
    case 'symlog': {
      const linthresh = scale.linthresh && scale.linthresh > 0 ? scale.linthresh : 1;
      const lo = Math.min(min, max);
      const hi = Math.max(min, max);
      const majorSet = new Set<number>();
      if (lo <= 0 && hi >= 0) majorSet.add(0);
      if (lo <= linthresh && hi >= -linthresh) {
        if (-linthresh >= lo && -linthresh <= hi) majorSet.add(-linthresh);
        if (linthresh >= lo && linthresh <= hi) majorSet.add(linthresh);
      }
      if (hi > linthresh) {
        const pos = generateLog10Ticks(Math.max(lo, linthresh), hi, false);
        for (const v of pos.majors) majorSet.add(v);
      }
      if (lo < -linthresh) {
        const neg = generateLog10Ticks(lo, Math.min(hi, -linthresh), true);
        for (const v of neg.majors) majorSet.add(v);
      }
      return { majors: Array.from(majorSet).sort((a, b) => a - b), minors: [] };
    }
    case 'date':
      return generateDateTicks(min, max, targetMajor);
    case 'linear':
    case 'reciprocal':
    case 'power':
      return generateLinearTicks(min, max, targetMajor);
  }
}

function isWithinMargin(p: PixelPoint, width: number, height: number): boolean {
  const mx = Math.max(width, 100) * 2;
  const my = Math.max(height, 100) * 2;
  return (
    Number.isFinite(p.px) &&
    Number.isFinite(p.py) &&
    p.px >= -mx &&
    p.px <= width + mx &&
    p.py >= -my &&
    p.py <= height + my
  );
}

function generateXYGrid(
  axis: AxisSystem,
  imageWidth: number,
  imageHeight: number,
  allAxes?: AxisSystem[],
): GridLineOverlay[] {
  const { model } = solveXYModel(axis, allAxes);
  const bounds = getXYAxisBounds(axis, allAxes);
  if (!model || !bounds) return [];

  const xTicks = generateTicksForScale(bounds.xMin, bounds.xMax, model.xScale, 6);
  const yTicks = generateTicksForScale(bounds.yMin, bounds.yMax, model.yScale, 6);

  const sxMin = forwardScale(bounds.xMin, model.xScale);
  const sxMax = forwardScale(bounds.xMax, model.xScale);
  const syMin = forwardScale(bounds.yMin, model.yScale);
  const syMax = forwardScale(bounds.yMax, model.yScale);
  if (
    !Number.isFinite(sxMin) ||
    !Number.isFinite(sxMax) ||
    !Number.isFinite(syMin) ||
    !Number.isFinite(syMax)
  ) {
    return [];
  }

  const samples =
    model.kind === 'homography' || model.xBreaks.length > 0 || model.yBreaks.length > 0
      ? 24
      : 4;

  const lines: GridLineOverlay[] = [];

  const emitXLine = (xVal: number, kind: 'major' | 'minor'): void => {
    if (lines.length >= MAX_GRID_LINES) return;
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const sy = syMin + t * (syMax - syMin);
      const yVal = inverseScale(sy, model.yScale);
      const p = xyDataToPixel(axis, xVal, yVal, allAxes);
      if (p && isWithinMargin(p, imageWidth, imageHeight)) {
        pts.push(p);
      }
    }
    if (pts.length >= 2) {
      lines.push({
        kind,
        axis: 'x',
        value: xVal,
        label: kind === 'major' ? formatAxisValue(xVal, model.xScale) : undefined,
        polyline: pts,
      });
    }
  };

  const emitYLine = (yVal: number, kind: 'major' | 'minor'): void => {
    if (lines.length >= MAX_GRID_LINES) return;
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const sx = sxMin + t * (sxMax - sxMin);
      const xVal = inverseScale(sx, model.xScale);
      const p = xyDataToPixel(axis, xVal, yVal, allAxes);
      if (p && isWithinMargin(p, imageWidth, imageHeight)) {
        pts.push(p);
      }
    }
    if (pts.length >= 2) {
      lines.push({
        kind,
        axis: 'y',
        value: yVal,
        label: kind === 'major' ? formatAxisValue(yVal, model.yScale) : undefined,
        polyline: pts,
      });
    }
  };

  for (const x of xTicks.majors) emitXLine(x, 'major');
  for (const x of xTicks.minors) emitXLine(x, 'minor');
  for (const y of yTicks.majors) emitYLine(y, 'major');
  for (const y of yTicks.minors) emitYLine(y, 'minor');

  return lines;
}

function generatePolarGrid(axis: AxisSystem): GridLineOverlay[] {
  const { model } = solvePolarModel(axis);
  if (!model) return [];

  const lines: GridLineOverlay[] = [];
  const rMin = model.originAnchoredLinear
    ? 0
    : model.radialScale === 'linear'
      ? Math.min(0, model.r1, model.r2)
      : Math.min(model.r1, model.r2);
  const rMax = Math.max(model.r1, model.r2);

  const rScaleCfg: AxisScaleConfig = { type: model.radialScale, label: 'r' };
  const rTicks = generateTicksForScale(rMin, rMax, rScaleCfg, 5);

  const fullAngle = (model.angleUnit === 'deg' ? 360 : 2 * Math.PI) * model.angularScale;
  const thetaStart = model.signedSectorMode
    ? model.theta1Rad * (model.angleUnit === 'deg' ? 180 / Math.PI : 1)
    : 0;
  const thetaEnd = model.signedSectorMode
    ? (model.theta2Rad ?? model.theta1Rad) * (model.angleUnit === 'deg' ? 180 / Math.PI : 1)
    : fullAngle;

  const ringSteps = 72;
  for (const r of rTicks.majors) {
    if (r <= 0 && model.radialScale === 'log10') continue;
    if (r === 0) continue;
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= ringSteps; i++) {
      const theta = thetaStart + (i / ringSteps) * (thetaEnd - thetaStart);
      const p = polarDataToPixel(axis, r, theta);
      if (p) pts.push(p);
    }
    if (pts.length >= 2) {
      lines.push({
        kind: 'major',
        axis: 'radial',
        value: r,
        label: formatAxisValue(r, rScaleCfg),
        polyline: pts,
      });
    }
  }

  const numSpokes = 12;
  const innerR = model.radialScale === 'log10' ? rMin : Math.max(0, rMin);
  for (let i = 0; i < numSpokes; i++) {
    const theta = thetaStart + (i / numSpokes) * (thetaEnd - thetaStart);
    const pStart = polarDataToPixel(axis, innerR, theta);
    const pEnd = polarDataToPixel(axis, rMax, theta);
    if (pStart && pEnd) {
      lines.push({
        kind: i % 3 === 0 ? 'major' : 'minor',
        axis: 'angular',
        value: theta,
        label:
          i % 3 === 0
            ? `${formatAxisValue(theta, { type: 'linear', label: '' }, 3)}${model.angleUnit === 'deg' ? ' deg' : ' rad'}`
            : undefined,
        polyline: [pStart, pEnd],
      });
    }
  }

  return lines;
}

function generateTernaryGrid(axis: AxisSystem): GridLineOverlay[] {
  const { model } = solveTernaryModel(axis);
  if (!model) return [];

  const S = model.rangeSum;
  const lines: GridLineOverlay[] = [];

  // Outer simplex boundary
  const vA = ternaryDataToPixel(axis, S, 0, 0);
  const vB = ternaryDataToPixel(axis, 0, S, 0);
  const vC = ternaryDataToPixel(axis, 0, 0, S);
  if (vA && vB && vC) {
    lines.push({
      kind: 'major',
      axis: 'ternary',
      value: 0,
      polyline: [vA, vB, vC, vA],
    });
  }

  const fractions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  for (const f of fractions) {
    const kind: 'major' | 'minor' = Math.round(f * 10) % 2 === 0 ? 'major' : 'minor';
    const val = f * S;
    const rem = (1 - f) * S;

    // Constant A = val (B goes 0 -> rem, C goes rem -> 0)
    const a1 = ternaryDataToPixel(axis, val, 0, rem);
    const a2 = ternaryDataToPixel(axis, val, rem, 0);
    if (a1 && a2) {
      lines.push({
        kind,
        axis: 'ternary',
        value: val,
        label: kind === 'major' ? `${val}` : undefined,
        polyline: [a1, a2],
      });
    }

    // Constant B = val
    const b1 = ternaryDataToPixel(axis, 0, val, rem);
    const b2 = ternaryDataToPixel(axis, rem, val, 0);
    if (b1 && b2) {
      lines.push({ kind, axis: 'ternary', value: val, polyline: [b1, b2] });
    }

    // Constant C = val
    const c1 = ternaryDataToPixel(axis, 0, rem, val);
    const c2 = ternaryDataToPixel(axis, rem, 0, val);
    if (c1 && c2) {
      lines.push({ kind, axis: 'ternary', value: val, polyline: [c1, c2] });
    }
  }

  return lines;
}

function generateRadarGrid(axis: AxisSystem): GridLineOverlay[] {
  const { model } = solveRadarModel(axis);
  if (!model) return [];

  const lines: GridLineOverlay[] = [];

  // Radial spokes
  for (let i = 0; i < model.spokes; i++) {
    const range = model.ranges[i]!;
    const pMin = radarDataToPixel(axis, i + 1, range.min);
    const pMax = radarDataToPixel(axis, i + 1, range.max);
    if (pMin && pMax) {
      lines.push({
        kind: 'major',
        axis: 'spoke',
        value: i + 1,
        label: range.label ?? `${i + 1}`,
        polyline: [pMin, pMax],
      });
    }
  }

  // Concentric web rings at 25%, 50%, 75%, 100%
  const levels = [0.25, 0.5, 0.75, 1.0];
  for (const frac of levels) {
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= model.spokes; i++) {
      const idx = i % model.spokes;
      const range = model.ranges[idx]!;
      const val = range.min + frac * (range.max - range.min);
      const p = radarDataToPixel(axis, idx + 1, val);
      if (p) pts.push(p);
    }
    if (pts.length >= 3) {
      const refRange = model.ranges[0]!;
      const refVal = refRange.min + frac * (refRange.max - refRange.min);
      lines.push({
        kind: frac === 1.0 || frac === 0.5 ? 'major' : 'minor',
        axis: 'radial',
        value: refVal,
        label: formatAxisValue(refVal, { type: 'linear', label: '' }, 3),
        polyline: pts,
      });
    }
  }

  return lines;
}

function generatePieGrid(axis: AxisSystem): GridLineOverlay[] {
  const { model } = solvePieModel(axis);
  if (!model) return [];

  const lines: GridLineOverlay[] = [];
  const ringSteps = 72;

  const emitEllipse = (radiusFrac: number, kind: 'major' | 'minor'): void => {
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= ringSteps; i++) {
      const p = pieDataToPixel(axis, (i / ringSteps) * 360, radiusFrac);
      if (p) pts.push(p);
    }
    if (pts.length >= 3) {
      lines.push({ kind, axis: 'radial', value: radiusFrac, polyline: pts });
    }
  };

  emitEllipse(1.0, 'major');
  if (model.innerFraction > 0) {
    emitEllipse(model.innerFraction, 'major');
  }

  for (let deg = 0; deg < 360; deg += 45) {
    const pIn = pieDataToPixel(axis, deg, model.innerFraction);
    const pOut = pieDataToPixel(axis, deg, 1.0);
    if (pIn && pOut) {
      lines.push({
        kind: deg % 90 === 0 ? 'major' : 'minor',
        axis: 'angular',
        value: deg,
        label: deg % 90 === 0 ? `${deg} deg` : undefined,
        polyline: [pIn, pOut],
      });
    }
  }

  return lines;
}

function generateBarGrid(
  axis: AxisSystem,
  imageWidth: number,
  imageHeight: number,
): GridLineOverlay[] {
  const { model } = solveBarModel(axis);
  if (!model) return [];

  const ticks = generateTicksForScale(
    Math.min(model.d1, model.d2),
    Math.max(model.d1, model.d2),
    model.valueScale,
    6,
  );
  const lines: GridLineOverlay[] = [];
  const catMin = 0;
  const catMax = model.orientation === 'vertical' ? imageWidth : imageHeight;
  const gridAxis = model.orientation === 'vertical' ? 'y' : 'x';

  const emit = (val: number, kind: 'major' | 'minor'): void => {
    const p1 =
      model.orientation === 'vertical'
        ? barDataToPixel(axis, catMin, val)
        : barDataToPixel(axis, val, catMin);
    const p2 =
      model.orientation === 'vertical'
        ? barDataToPixel(axis, catMax, val)
        : barDataToPixel(axis, val, catMax);
    if (p1 && p2) {
      lines.push({
        kind,
        axis: gridAxis,
        value: val,
        label: kind === 'major' ? formatAxisValue(val, model.valueScale) : undefined,
        polyline: [p1, p2],
      });
    }
  };

  for (const v of ticks.majors) emit(v, 'major');
  for (const v of ticks.minors) emit(v, 'minor');
  return lines;
}

function generateCircularChartGrid(axis: AxisSystem): GridLineOverlay[] {
  const { model } = solveCircularChartModel(axis);
  if (!model) return [];

  const lines: GridLineOverlay[] = [];
  const valTicks = generateLinearTicks(model.rMin, model.rMax, 5);

  // Concentric constant-value rings
  const ringSteps = 72;
  for (const v of valTicks.majors) {
    const pts: PixelPoint[] = [];
    for (let i = 0; i <= ringSteps; i++) {
      const t = model.startTimeMs + (i / ringSteps) * model.rotationDurationMs;
      const p = circularChartDataToPixel(axis, t, v);
      if (p) pts.push(p);
    }
    if (pts.length >= 3) {
      lines.push({
        kind: 'major',
        axis: 'radial',
        value: v,
        label: formatAxisValue(v, { type: 'linear', label: '' }),
        polyline: pts,
      });
    }
  }

  // Curved pen-arc constant-time lines
  const numTimeArcs = 12;
  const arcSamples = 20;
  for (let i = 0; i < numTimeArcs; i++) {
    const t = model.startTimeMs + (i / numTimeArcs) * model.rotationDurationMs;
    const pts: PixelPoint[] = [];
    for (let j = 0; j <= arcSamples; j++) {
      const v = model.rMin + (j / arcSamples) * (model.rMax - model.rMin);
      const p = circularChartDataToPixel(axis, t, v);
      if (p) pts.push(p);
    }
    if (pts.length >= 2) {
      lines.push({
        kind: i % 3 === 0 ? 'major' : 'minor',
        axis: 'angular',
        value: t,
        polyline: pts,
      });
    }
  }

  return lines;
}

function generateMapOrImageGrid(
  axis: AxisSystem,
  imageWidth: number,
  imageHeight: number,
): GridLineOverlay[] {
  if (imageWidth <= 0 || imageHeight <= 0) return [];
  const lines: GridLineOverlay[] = [];

  if (axis.plotType === 'map') {
    const { model } = solveMapModel(axis);
    if (!model) return [];
    const maxX = imageWidth * model.scalePerPx;
    const maxY = imageHeight * model.scalePerPx;
    const xTicks = generateLinearTicks(0, maxX, 6);
    const yTicks = generateLinearTicks(0, maxY, 6);

    for (const x of xTicks.majors) {
      const p1 = mapDataToPixel(axis, x, 0);
      const p2 = mapDataToPixel(axis, x, maxY);
      if (p1 && p2) {
        lines.push({
          kind: 'major',
          axis: 'x',
          value: x,
          label: `${formatAxisValue(x, { type: 'linear', label: '' })} ${model.unit}`.trim(),
          polyline: [p1, p2],
        });
      }
    }
    for (const y of yTicks.majors) {
      const p1 = mapDataToPixel(axis, 0, y);
      const p2 = mapDataToPixel(axis, maxX, y);
      if (p1 && p2) {
        lines.push({
          kind: 'major',
          axis: 'y',
          value: y,
          label: `${formatAxisValue(y, { type: 'linear', label: '' })} ${model.unit}`.trim(),
          polyline: [p1, p2],
        });
      }
    }
    return lines;
  }

  // Image axes
  const xTicks = generateLinearTicks(0, imageWidth, 6);
  const yTicks = generateLinearTicks(0, imageHeight, 6);
  for (const x of xTicks.majors) {
    lines.push({
      kind: 'major',
      axis: 'x',
      value: x,
      label: `${x}`,
      polyline: [{ px: x, py: 0 }, { px: x, py: imageHeight }],
    });
  }
  for (const y of yTicks.majors) {
    lines.push({
      kind: 'major',
      axis: 'y',
      value: y,
      label: `${y}`,
      polyline: [{ px: 0, py: y }, { px: imageWidth, py: y }],
    });
  }
  return lines;
}

/**
 * Generates warped/calibrated major & minor coordinate grid polylines in pixel space.
 */
export function generateGridOverlay(
  axis: AxisSystem,
  imageWidth: number,
  imageHeight: number,
  allAxes?: AxisSystem[],
): GridLineOverlay[] {
  switch (axis.plotType) {
    case 'xy':
      return generateXYGrid(axis, imageWidth, imageHeight, allAxes);
    case 'heatmap': {
      const xyGrid = generateXYGrid(axis, imageWidth, imageHeight, allAxes);
      if (xyGrid.length > 0) return xyGrid;
      return generateMapOrImageGrid(axis, imageWidth, imageHeight);
    }
    case 'bar':
      return generateBarGrid(axis, imageWidth, imageHeight);
    case 'polar':
      return generatePolarGrid(axis);
    case 'ternary':
      return generateTernaryGrid(axis);
    case 'radar':
      return generateRadarGrid(axis);
    case 'pie':
      return generatePieGrid(axis);
    case 'circular-chart':
      return generateCircularChartGrid(axis);
    case 'map':
    case 'image':
      return generateMapOrImageGrid(axis, imageWidth, imageHeight);
  }
}
