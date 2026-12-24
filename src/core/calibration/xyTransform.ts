/**
 * XY (and Heatmap spatial) Coordinate Calibration Engine:
 * - Classic 6-DOF affine / tilted 4-point XY (with WPD noRotation orthogonal mode)
 * - Direct 4+ point 8-DOF planar homography (Normalized DLT + LM refinement)
 * - Piecewise broken axes (AxisBreakSegment) with exact forward & inverse partitioning
 * - Dual-Y sharedXAxisId inheritance
 * - Automatic negative-log axis detection (preserving sign!)
 */

import type {
  AxisBreakSegment,
  AxisScaleConfig,
  AxisSystem,
  CalibratedCoordinate,
  CalibrationPin,
  Matrix3x3,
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
import {
  applyHomography,
  computeRmsPixelError,
  invert3x3,
  solveHomographyDetailed,
} from './homography.ts';

interface SolvedBreakSegment {
  alpha: number;
  beta: number;
  baseMin: number;
  baseMax: number;
  lo: number;
  hi: number;
}

export interface SolvedXYModel {
  kind: 'affine' | 'homography';
  xScale: AxisScaleConfig;
  yScale: AxisScaleConfig;
  /** 2x2 affine S, translation F, inverse T = S^-1 (present when kind === 'affine') */
  S?: [number, number, number, number];
  F?: [number, number];
  T?: [number, number, number, number];
  /** 3x3 homography H (pixel -> scaled) and Hinv (scaled -> pixel) (present when kind === 'homography') */
  H?: Matrix3x3;
  Hinv?: Matrix3x3;
  xBreaks: SolvedBreakSegment[];
  yBreaks: SolvedBreakSegment[];
  srcPins: PixelPoint[];
  scaledDstPins: Array<{ x: number; y: number }>;
  rawDataXValues: number[];
  rawDataYValues: number[];
  rmsPixelError: number;
  orthogonalityErrorDeg?: number;
  perspectiveKeystone?: number;
  conditionNumber?: number;
  warnings: string[];
}

export function getPinScalarX(pin: CalibrationPin, scale: AxisScaleConfig): number | null {
  if (pin.valX !== undefined && Number.isFinite(pin.valX)) return pin.valX;
  if (pin.rawInputX) return parseAxisInput(pin.rawInputX, scale);
  return null;
}

export function getPinScalarY(pin: CalibrationPin, scale: AxisScaleConfig): number | null {
  if (pin.valY !== undefined && Number.isFinite(pin.valY)) return pin.valY;
  if (pin.rawInputY) return parseAxisInput(pin.rawInputY, scale);
  // Defensive fallback for y1/y2 pins whose value was stored in valX
  if (
    (pin.role === 'y1' || pin.role === 'y2') &&
    pin.valX !== undefined &&
    Number.isFinite(pin.valX)
  ) {
    return pin.valX;
  }
  if ((pin.role === 'y1' || pin.role === 'y2') && pin.rawInputX) {
    return parseAxisInput(pin.rawInputX, scale);
  }
  return null;
}

/**
 * Resolve Dual-Y `sharedXAxisId` inheritance cleanly (with cycle guard).
 */
export function resolveEffectiveXYAxis(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): {
  effectivePins: CalibrationPin[];
  xScale: AxisScaleConfig;
  yScale: AxisScaleConfig;
  xBreakSegments: AxisBreakSegment[];
  yBreakSegments: AxisBreakSegment[];
  inheritedParent?: AxisSystem;
} {
  let effectivePins = [...axis.pins];
  let xScale = axis.xScale;
  const yScale = axis.yScale;
  let xBreakSegments = axis.breaks?.x ?? [];
  const yBreakSegments = axis.breaks?.y ?? [];
  let inheritedParent: AxisSystem | undefined;

  if (axis.sharedXAxisId && allAxes && allAxes.length > 0) {
    const visited = new Set<string>([axis.id]);
    let curId: string | undefined = axis.sharedXAxisId;
    while (curId && !visited.has(curId)) {
      visited.add(curId);
      const found = allAxes.find((a) => a.id === curId);
      if (!found) break;
      inheritedParent = found;
      curId = found.sharedXAxisId;
    }

    if (inheritedParent) {
      const hasOwnX =
        effectivePins.some((p) => p.role === 'x1') &&
        effectivePins.some((p) => p.role === 'x2');

      if (!hasOwnX) {
        const parentX1 = inheritedParent.pins.find((p) => p.role === 'x1');
        const parentX2 = inheritedParent.pins.find((p) => p.role === 'x2');
        if (parentX1 && parentX2) {
          effectivePins = [
            ...effectivePins.filter((p) => p.role !== 'x1' && p.role !== 'x2'),
            parentX1,
            parentX2,
          ];
          xScale = inheritedParent.xScale;
          if (xBreakSegments.length === 0 && inheritedParent.breaks?.x?.length) {
            xBreakSegments = inheritedParent.breaks.x;
          }
        } else {
          // Parent might be a corner-pin homography: synthesize x1/x2 from corners with distinct X
          const parentCorners = inheritedParent.pins.filter(
            (p) => p.role === 'corner' && p.valX !== undefined,
          );
          if (parentCorners.length >= 2) {
            let bestPair: [CalibrationPin, CalibrationPin] | null = null;
            let maxSpan = -1;
            for (let i = 0; i < parentCorners.length; i++) {
              for (let j = i + 1; j < parentCorners.length; j++) {
                const a = parentCorners[i]!;
                const b = parentCorners[j]!;
                const span = Math.abs((a.valX ?? 0) - (b.valX ?? 0));
                if (span > maxSpan) {
                  maxSpan = span;
                  bestPair = [a, b];
                }
              }
            }
            if (bestPair && maxSpan > 0) {
              effectivePins = [
                ...effectivePins.filter((p) => p.role !== 'x1' && p.role !== 'x2'),
                { ...bestPair[0], role: 'x1' },
                { ...bestPair[1], role: 'x2' },
              ];
              xScale = inheritedParent.xScale;
            }
          }
        }
      }
    }
  }

  return {
    effectivePins,
    xScale,
    yScale,
    xBreakSegments,
    yBreakSegments,
    inheritedParent,
  };
}

function solveBreaks(
  segments: AxisBreakSegment[],
  scale: AxisScaleConfig,
  baseRange: [number, number],
  mapPixelToBase: (px: number, py: number) => number | null,
): { breaks: SolvedBreakSegment[]; warnings: string[]; extraValues: number[] } {
  const warnings: string[] = [];
  const extraValues: number[] = [];
  if (segments.length === 0) {
    return { breaks: [], warnings, extraValues };
  }

  const rawList: Array<{
    alpha: number;
    beta: number;
    baseMin: number;
    baseMax: number;
  }> = [
    {
      alpha: 0,
      beta: 1,
      baseMin: Math.min(baseRange[0], baseRange[1]),
      baseMax: Math.max(baseRange[0], baseRange[1]),
    },
  ];

  for (const seg of segments) {
    const v1 =
      Number.isFinite(seg.v1)
        ? seg.v1
        : seg.rawV1
          ? parseAxisInput(seg.rawV1, scale)
          : null;
    const v2 =
      Number.isFinite(seg.v2)
        ? seg.v2
        : seg.rawV2
          ? parseAxisInput(seg.rawV2, scale)
          : null;
    if (v1 === null || v2 === null) {
      warnings.push(`Axis break "${seg.id}" has invalid data endpoints.`);
      continue;
    }
    const sv1 = forwardScale(v1, scale);
    const sv2 = forwardScale(v2, scale);
    if (!Number.isFinite(sv1) || !Number.isFinite(sv2) || Math.abs(sv2 - sv1) < 1e-15) {
      warnings.push(`Axis break "${seg.id}" has out-of-domain or identical scaled values.`);
      continue;
    }

    const r1 = mapPixelToBase(seg.p1.px, seg.p1.py);
    const r2 = mapPixelToBase(seg.p2.px, seg.p2.py);
    if (r1 === null || r2 === null || Math.abs(r2 - r1) < 1e-12) {
      warnings.push(`Axis break "${seg.id}" has degenerate pixel span.`);
      continue;
    }

    const beta = (sv2 - sv1) / (r2 - r1);
    const alpha = sv1 - beta * r1;
    rawList.push({
      alpha,
      beta,
      baseMin: Math.min(r1, r2),
      baseMax: Math.max(r1, r2),
    });
    extraValues.push(v1, v2);
  }

  if (rawList.length <= 1) {
    return { breaks: [], warnings, extraValues };
  }

  rawList.sort((a, b) => (a.baseMin + a.baseMax) / 2 - (b.baseMin + b.baseMax) / 2);

  const solved: SolvedBreakSegment[] = rawList.map((seg) => ({
    ...seg,
    lo: Number.NEGATIVE_INFINITY,
    hi: Number.POSITIVE_INFINITY,
  }));

  for (let i = 1; i < solved.length; i++) {
    const prev = solved[i - 1]!;
    const curr = solved[i]!;
    const mid = (prev.baseMax + curr.baseMin) / 2;
    prev.hi = mid;
    curr.lo = mid;
  }

  return { breaks: solved, warnings, extraValues };
}

function applyBreakForward(uBase: number, breaks: SolvedBreakSegment[]): number {
  if (breaks.length === 0) return uBase;
  for (let i = 0; i < breaks.length; i++) {
    const seg = breaks[i]!;
    if (uBase >= seg.lo && (uBase < seg.hi || i === breaks.length - 1)) {
      return seg.alpha + seg.beta * uBase;
    }
  }
  const last = breaks[breaks.length - 1]!;
  return last.alpha + last.beta * uBase;
}

function applyBreakInverse(uBroken: number, breaks: SolvedBreakSegment[]): number {
  if (breaks.length === 0) return uBroken;

  let bestU = uBroken;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestInnerDist = Number.POSITIVE_INFINITY;

  for (const seg of breaks) {
    if (Math.abs(seg.beta) < 1e-15) continue;
    const uCand = (uBroken - seg.alpha) / seg.beta;
    let dist = 0;
    if (uCand < seg.lo) dist = seg.lo - uCand;
    else if (uCand > seg.hi) dist = uCand - seg.hi;

    let innerDist = 0;
    if (uCand < seg.baseMin) innerDist = seg.baseMin - uCand;
    else if (uCand > seg.baseMax) innerDist = uCand - seg.baseMax;

    if (
      dist < bestDist - 1e-12 ||
      (Math.abs(dist - bestDist) <= 1e-12 && innerDist < bestInnerDist)
    ) {
      bestDist = dist;
      bestInnerDist = innerDist;
      bestU = uCand;
    }
  }

  return bestU;
}

function compute2x2ConditionNumber(
  a00: number,
  a01: number,
  a10: number,
  a11: number,
): number {
  // Exact SVD of 2x2 matrix via M^T M eigenvalues
  const g00 = a00 * a00 + a10 * a10;
  const g01 = a00 * a01 + a10 * a11;
  const g11 = a01 * a01 + a11 * a11;
  const tr = g00 + g11;
  const diff = g00 - g11;
  const disc = Math.sqrt(Math.max(0, diff * diff + 4 * g01 * g01));
  const lamMax = (tr + disc) / 2;
  const lamMin = Math.max(0, (tr - disc) / 2);
  if (lamMin <= 1e-18) return Number.POSITIVE_INFINITY;
  return Math.sqrt(lamMax / lamMin);
}

/**
 * Solve 3x3 normal equations for least-squares 2D affine mapping from N >= 3 corner points.
 */
function solveAffineLeastSquares(
  src: PixelPoint[],
  dst: Array<{ x: number; y: number }>,
): {
  S: [number, number, number, number];
  F: [number, number];
  T: [number, number, number, number];
  rmsPixelError: number;
} | null {
  const n = src.length;
  if (n < 3 || n !== dst.length) return null;

  let mpx = 0;
  let mpy = 0;
  let mux = 0;
  let muy = 0;
  for (let i = 0; i < n; i++) {
    mpx += src[i]!.px;
    mpy += src[i]!.py;
    mux += dst[i]!.x;
    muy += dst[i]!.y;
  }
  mpx /= n;
  mpy /= n;
  mux /= n;
  muy /= n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxu = 0;
  let syu = 0;
  let sxv = 0;
  let syv = 0;

  for (let i = 0; i < n; i++) {
    const dx = src[i]!.px - mpx;
    const dy = src[i]!.py - mpy;
    const du = dst[i]!.x - mux;
    const dv = dst[i]!.y - muy;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
    sxu += dx * du;
    syu += dy * du;
    sxv += dx * dv;
    syv += dy * dv;
  }

  const det = sxx * syy - sxy * sxy;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12 * Math.max(1, sxx * syy)) {
    return null;
  }

  const s00 = (syy * sxu - sxy * syu) / det;
  const s01 = (-sxy * sxu + sxx * syu) / det;
  const s10 = (syy * sxv - sxy * syv) / det;
  const s11 = (-sxy * sxv + sxx * syv) / det;

  const detS = s00 * s11 - s01 * s10;
  const scaleS = Math.max(Math.abs(s00), Math.abs(s01), Math.abs(s10), Math.abs(s11));
  if (!Number.isFinite(detS) || scaleS === 0 || Math.abs(detS) < 1e-14 * scaleS * scaleS) {
    return null;
  }

  const F: [number, number] = [
    mux - s00 * mpx - s01 * mpy,
    muy - s10 * mpx - s11 * mpy,
  ];
  const T: [number, number, number, number] = [
    s11 / detS,
    -s01 / detS,
    -s10 / detS,
    s00 / detS,
  ];

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const ux = dst[i]!.x - F[0];
    const uy = dst[i]!.y - F[1];
    const pxHat = T[0] * ux + T[1] * uy;
    const pyHat = T[2] * ux + T[3] * uy;
    sumSq += (pxHat - src[i]!.px) ** 2 + (pyHat - src[i]!.py) ** 2;
  }

  return {
    S: [s00, s01, s10, s11],
    F,
    T,
    rmsPixelError: Math.sqrt(sumSq / n),
  };
}

const xySolveCache = new WeakMap<
  AxisSystem,
  { key: string; result: { model: SolvedXYModel | null; warnings: string[] } }
>();

function buildXYCacheKey(axis: AxisSystem, allAxes?: AxisSystem[]): string {
  const pinSig = axis.pins
    .map((p) => `${p.role}:${p.px},${p.py},${p.valX ?? ''},${p.valY ?? ''},${p.rawInputX ?? ''},${p.rawInputY ?? ''}`)
    .join('|');
  const breakSig = axis.breaks
    ? `bx:${axis.breaks.x.map((b) => `${b.p1.px},${b.p1.py},${b.p2.px},${b.p2.py},${b.v1},${b.v2}`).join(';')}|by:${axis.breaks.y.map((b) => `${b.p1.px},${b.p1.py},${b.p2.px},${b.p2.py},${b.v1},${b.v2}`).join(';')}`
    : '';
  const scaleSig = `${axis.calibrationModel}:${axis.noRotation ? 1 : 0}:${axis.xScale.type}:${axis.xScale.logNegative ?? ''}:${axis.xScale.linthresh ?? ''}:${axis.xScale.linscale ?? ''}:${axis.xScale.exponent ?? ''}:${axis.yScale.type}:${axis.yScale.logNegative ?? ''}:${axis.yScale.linthresh ?? ''}:${axis.yScale.linscale ?? ''}:${axis.yScale.exponent ?? ''}`;
  let parentSig = '';
  if (axis.sharedXAxisId && allAxes) {
    const parent = allAxes.find((a) => a.id === axis.sharedXAxisId);
    if (parent) {
      parentSig = `|parent:${parent.id}:${parent.xScale.type}:${parent.xScale.logNegative ?? ''}:${parent.pins.map((p) => `${p.role}:${p.px},${p.py},${p.valX ?? ''}`).join(',')}`;
    }
  }
  const hSig = axis.homography ? `|h:${axis.homography[0]},${axis.homography[8]}` : '';
  return `${scaleSig}|${pinSig}|${breakSig}${parentSig}${hSig}`;
}

/**
 * Solve full XY calibration model (affine 4-pt, affine corner LS, or 8-DOF homography + breaks).
 * Uses a signature-validated WeakMap cache so high-frequency callers (loupe, heatmap grids) run in O(1).
 */
export function solveXYModel(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): { model: SolvedXYModel | null; warnings: string[] } {
  const key = buildXYCacheKey(axis, allAxes);
  const cached = xySolveCache.get(axis);
  if (cached && cached.key === key) {
    return cached.result;
  }
  const result = solveXYModelUncached(axis, allAxes);
  xySolveCache.set(axis, { key, result });
  return result;
}

function solveXYModelUncached(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): { model: SolvedXYModel | null; warnings: string[] } {
  const warnings: string[] = [];
  const {
    effectivePins,
    xScale: rawXScale,
    yScale: rawYScale,
    xBreakSegments,
    yBreakSegments,
  } = resolveEffectiveXYAxis(axis, allAxes);

  // Collect candidate corner pins (for homography or multi-corner affine)
  const cornerPins = effectivePins.filter((p) => p.role === 'corner');
  const dualValPins =
    cornerPins.length >= 4
      ? cornerPins
      : effectivePins.filter(
          (p) =>
            (p.valX !== undefined || p.rawInputX !== undefined) &&
            (p.valY !== undefined || p.rawInputY !== undefined),
        );

  const wantHomography =
    axis.calibrationModel === 'homography' ||
    (axis.calibrationModel === 'affine' &&
      !effectivePins.some((p) => p.role === 'x1') &&
      cornerPins.length >= 4 &&
      axis.homography !== undefined);

  if (wantHomography) {
    if (dualValPins.length < 4) {
      // Allow pre-computed homography without pins if explicitly populated
      if (axis.homography) {
        const Hinv = axis.inverseHomography ?? invert3x3(axis.homography);
        if (Hinv) {
          return {
            model: {
              kind: 'homography',
              xScale: rawXScale,
              yScale: rawYScale,
              H: axis.homography,
              Hinv,
              xBreaks: [],
              yBreaks: [],
              srcPins: [],
              scaledDstPins: [],
              rawDataXValues: [],
              rawDataYValues: [],
              rmsPixelError: 0,
              warnings,
            },
            warnings,
          };
        }
      }
      warnings.push('Homography calibration requires at least 4 corner pins with both X and Y values.');
      return { model: null, warnings };
    }

    const rawXs: number[] = [];
    const rawYs: number[] = [];
    const validPins: Array<{ pin: CalibrationPin; vx: number; vy: number }> = [];

    for (const pin of dualValPins) {
      const vx = getPinScalarX(pin, rawXScale);
      const vy = getPinScalarY(pin, rawYScale);
      if (vx === null || vy === null) {
        warnings.push(`Corner pin "${pin.id}" is missing valid X or Y value.`);
        continue;
      }
      rawXs.push(vx);
      rawYs.push(vy);
      validPins.push({ pin, vx, vy });
    }

    // Include break endpoint values in sign resolution
    for (const b of xBreakSegments) {
      if (Number.isFinite(b.v1)) rawXs.push(b.v1);
      if (Number.isFinite(b.v2)) rawXs.push(b.v2);
    }
    for (const b of yBreakSegments) {
      if (Number.isFinite(b.v1)) rawYs.push(b.v1);
      if (Number.isFinite(b.v2)) rawYs.push(b.v2);
    }

    if (validPins.length < 4) {
      warnings.push('At least 4 valid corner pins are required for homography calibration.');
      return { model: null, warnings };
    }

    const resX = resolveScaleConfig(rawXScale, rawXs);
    const resY = resolveScaleConfig(rawYScale, rawYs);
    if (resX.error) warnings.push(resX.error);
    if (resY.error) warnings.push(resY.error);
    if (resX.error || resY.error) return { model: null, warnings };

    const xScale = resX.config;
    const yScale = resY.config;

    if (xScale.type === 'reciprocal' && Math.min(...rawXs) < 0 && Math.max(...rawXs) > 0) {
      warnings.push('Reciprocal X scale spans zero (discontinuity at x = 0).');
    }
    if (yScale.type === 'reciprocal' && Math.min(...rawYs) < 0 && Math.max(...rawYs) > 0) {
      warnings.push('Reciprocal Y scale spans zero (discontinuity at y = 0).');
    }

    const srcPins: PixelPoint[] = [];
    const scaledDst: Array<{ x: number; y: number }> = [];
    for (const item of validPins) {
      const sx = forwardScale(item.vx, xScale);
      const sy = forwardScale(item.vy, yScale);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
        warnings.push(`Corner pin "${item.pin.id}" falls outside axis scale domain.`);
        return { model: null, warnings };
      }
      srcPins.push({ px: item.pin.px, py: item.pin.py });
      scaledDst.push({ x: sx, y: sy });
    }

    const solved = solveHomographyDetailed(srcPins, scaledDst);
    if (!solved) {
      warnings.push('Calibration corners are collinear or numerically degenerate; cannot solve homography.');
      return { model: null, warnings };
    }

    const { H, Hinv, rmsPixelError, conditionNumber } = solved;

    // Check projective denominator sign consistency (horizon crossing) & perspective keystone
    const ws = srcPins.map((p) => H[6] * p.px + H[7] * p.py + H[8]);
    const minW = Math.min(...ws);
    const maxW = Math.max(...ws);
    if (minW * maxW <= 0) {
      warnings.push('Projective horizon intersects the calibrated region; check corner pin ordering.');
      return { model: null, warnings };
    }

    const absWs = ws.map((w) => Math.abs(w));
    const meanAbsW = absWs.reduce((a, b) => a + b, 0) / absWs.length;
    const perspectiveKeystone =
      meanAbsW > 1e-15 ? (Math.max(...absWs) - Math.min(...absWs)) / meanAbsW : 0;

    if (perspectiveKeystone > 0.05) {
      warnings.push(
        `Perspective keystone distortion detected (${(perspectiveKeystone * 100).toFixed(1)}%); 8-DOF homography correction active.`,
      );
    }

    // Estimate local orthogonality deviation at quad centroid
    const sxVals = scaledDst.map((d) => d.x);
    const syVals = scaledDst.map((d) => d.y);
    const cxData = (Math.min(...sxVals) + Math.max(...sxVals)) / 2;
    const cyData = (Math.min(...syVals) + Math.max(...syVals)) / 2;
    const dxStep = (Math.max(...sxVals) - Math.min(...sxVals)) * 0.01 || 1;
    const dyStep = (Math.max(...syVals) - Math.min(...syVals)) * 0.01 || 1;
    const pC = applyHomography(Hinv, cxData, cyData);
    const pX = applyHomography(Hinv, cxData + dxStep, cyData);
    const pY = applyHomography(Hinv, cxData, cyData + dyStep);
    let orthogonalityErrorDeg: number | undefined;
    if (pC && pX && pY) {
      const vx1 = pX.x - pC.x;
      const vy1 = pX.y - pC.y;
      const vx2 = pY.x - pC.x;
      const vy2 = pY.y - pC.y;
      const l1 = Math.hypot(vx1, vy1);
      const l2 = Math.hypot(vx2, vy2);
      if (l1 > 1e-9 && l2 > 1e-9) {
        const cosA = Math.max(-1, Math.min(1, (vx1 * vx2 + vy1 * vy2) / (l1 * l2)));
        orthogonalityErrorDeg = Math.abs(90 - (Math.acos(cosA) * 180) / Math.PI);
      }
    }

    const xBreaksRes = solveBreaks(
      xBreakSegments,
      xScale,
      [Math.min(...sxVals), Math.max(...sxVals)],
      (px, py) => applyHomography(H, px, py)?.x ?? null,
    );
    const yBreaksRes = solveBreaks(
      yBreakSegments,
      yScale,
      [Math.min(...syVals), Math.max(...syVals)],
      (px, py) => applyHomography(H, px, py)?.y ?? null,
    );
    warnings.push(...xBreaksRes.warnings, ...yBreaksRes.warnings);

    if (rmsPixelError > 2.0) {
      warnings.push(
        `High homography RMS reprojection error (${rmsPixelError.toFixed(2)} px); inspect calibration pin placement.`,
      );
    }

    return {
      model: {
        kind: 'homography',
        xScale,
        yScale,
        H,
        Hinv,
        xBreaks: xBreaksRes.breaks,
        yBreaks: yBreaksRes.breaks,
        srcPins,
        scaledDstPins: scaledDst,
        rawDataXValues: [...validPins.map((v) => v.vx), ...xBreaksRes.extraValues],
        rawDataYValues: [...validPins.map((v) => v.vy), ...yBreaksRes.extraValues],
        rmsPixelError,
        orthogonalityErrorDeg,
        perspectiveKeystone,
        conditionNumber,
        warnings,
      },
      warnings,
    };
  }

  // --- Classic 6-DOF Affine XY Mode ---
  const pinX1 = effectivePins.find((p) => p.role === 'x1');
  const pinX2 = effectivePins.find((p) => p.role === 'x2');
  const pinY1 = effectivePins.find((p) => p.role === 'y1');
  const pinY2 = effectivePins.find((p) => p.role === 'y2');

  if (!pinX1 || !pinX2 || !pinY1 || !pinY2) {
    // Fallback: if 3+ corner pins exist in affine mode, fit least-squares affine
    if (cornerPins.length >= 3) {
      const validCorners: Array<{ pin: CalibrationPin; vx: number; vy: number }> = [];
      for (const pin of cornerPins) {
        const vx = getPinScalarX(pin, rawXScale);
        const vy = getPinScalarY(pin, rawYScale);
        if (vx !== null && vy !== null) validCorners.push({ pin, vx, vy });
      }
      if (validCorners.length >= 3) {
        const resX = resolveScaleConfig(rawXScale, validCorners.map((c) => c.vx));
        const resY = resolveScaleConfig(rawYScale, validCorners.map((c) => c.vy));
        if (resX.error) warnings.push(resX.error);
        if (resY.error) warnings.push(resY.error);
        if (resX.error || resY.error) return { model: null, warnings };

        const xScale = resX.config;
        const yScale = resY.config;
        const srcPins = validCorners.map((c) => ({ px: c.pin.px, py: c.pin.py }));
        const scaledDst = validCorners.map((c) => ({
          x: forwardScale(c.vx, xScale),
          y: forwardScale(c.vy, yScale),
        }));
        if (scaledDst.some((d) => !Number.isFinite(d.x) || !Number.isFinite(d.y))) {
          warnings.push('Corner pin values fall outside axis scale domain.');
          return { model: null, warnings };
        }
        const fit = solveAffineLeastSquares(srcPins, scaledDst);
        if (!fit) {
          warnings.push('Corner pins are collinear; cannot solve affine calibration.');
          return { model: null, warnings };
        }
        const sxVals = scaledDst.map((d) => d.x);
        const syVals = scaledDst.map((d) => d.y);
        const xBreaksRes = solveBreaks(
          xBreakSegments,
          xScale,
          [Math.min(...sxVals), Math.max(...sxVals)],
          (px, py) => fit.S[0] * px + fit.S[1] * py + fit.F[0],
        );
        const yBreaksRes = solveBreaks(
          yBreakSegments,
          yScale,
          [Math.min(...syVals), Math.max(...syVals)],
          (px, py) => fit.S[2] * px + fit.S[3] * py + fit.F[1],
        );
        warnings.push(...xBreaksRes.warnings, ...yBreaksRes.warnings);

        return {
          model: {
            kind: 'affine',
            xScale,
            yScale,
            S: fit.S,
            F: fit.F,
            T: fit.T,
            xBreaks: xBreaksRes.breaks,
            yBreaks: yBreaksRes.breaks,
            srcPins,
            scaledDstPins: scaledDst,
            rawDataXValues: [...validCorners.map((c) => c.vx), ...xBreaksRes.extraValues],
            rawDataYValues: [...validCorners.map((c) => c.vy), ...yBreaksRes.extraValues],
            rmsPixelError: fit.rmsPixelError,
            perspectiveKeystone: 0,
            warnings,
          },
          warnings,
        };
      }
    }

    warnings.push('XY affine calibration requires 4 pins (x1, x2, y1, y2).');
    return { model: null, warnings };
  }

  const vx1 = getPinScalarX(pinX1, rawXScale);
  const vx2 = getPinScalarX(pinX2, rawXScale);
  const vy1 = getPinScalarY(pinY1, rawYScale);
  const vy2 = getPinScalarY(pinY2, rawYScale);

  if (vx1 === null || vx2 === null || vy1 === null || vy2 === null) {
    warnings.push('All 4 XY calibration pins must have valid numeric or date values.');
    return { model: null, warnings };
  }

  const allXRaw = [
    vx1,
    vx2,
    ...xBreakSegments.flatMap((b) => [b.v1, b.v2]).filter((v) => Number.isFinite(v)),
  ];
  const allYRaw = [
    vy1,
    vy2,
    ...yBreakSegments.flatMap((b) => [b.v1, b.v2]).filter((v) => Number.isFinite(v)),
  ];

  const resX = resolveScaleConfig(rawXScale, allXRaw);
  const resY = resolveScaleConfig(rawYScale, allYRaw);
  if (resX.error) warnings.push(resX.error);
  if (resY.error) warnings.push(resY.error);
  if (resX.error || resY.error) return { model: null, warnings };

  const xScale = resX.config;
  const yScale = resY.config;

  if (xScale.type === 'reciprocal' && vx1 * vx2 < 0) {
    warnings.push('Reciprocal X scale spans zero (discontinuity at x = 0).');
  }
  if (yScale.type === 'reciprocal' && vy1 * vy2 < 0) {
    warnings.push('Reciprocal Y scale spans zero (discontinuity at y = 0).');
  }

  const sx1 = forwardScale(vx1, xScale);
  const sx2 = forwardScale(vx2, xScale);
  const sy1 = forwardScale(vy1, yScale);
  const sy2 = forwardScale(vy2, yScale);

  if (
    !Number.isFinite(sx1) ||
    !Number.isFinite(sx2) ||
    !Number.isFinite(sy1) ||
    !Number.isFinite(sy2)
  ) {
    warnings.push('Calibration pin values fall outside the configured axis scale domain.');
    return { model: null, warnings };
  }

  if (Math.abs(sx2 - sx1) < 1e-15) {
    warnings.push('X1 and X2 must have distinct calibrated values.');
    return { model: null, warnings };
  }
  if (Math.abs(sy2 - sy1) < 1e-15) {
    warnings.push('Y1 and Y2 must have distinct calibrated values.');
    return { model: null, warnings };
  }

  const dxX = pinX1.px - pinX2.px;
  const dyX = pinX1.py - pinX2.py;
  const dxY = pinY1.px - pinY2.px;
  const dyY = pinY1.py - pinY2.py;

  const lenX = Math.hypot(dxX, dyX);
  const lenY = Math.hypot(dxY, dyY);
  if (lenX < 1e-9 || lenY < 1e-9) {
    warnings.push('Calibration pins on the same axis cannot coincide.');
    return { model: null, warnings };
  }

  const detA = dxX * dyY - dxY * dyX;
  if (Math.abs(detA) < 1e-9 * lenX * lenY) {
    warnings.push('X and Y calibration axes are parallel or nearly collinear.');
    return { model: null, warnings };
  }

  // Unit-direction orthogonality & condition number
  const uxX = dxX / lenX;
  const uyX = dyX / lenX;
  const uxY = dxY / lenY;
  const uyY = dyY / lenY;
  const cosAngle = Math.max(-1, Math.min(1, uxX * uxY + uyX * uyY));
  const angleDeg = (Math.acos(cosAngle) * 180) / Math.PI;
  const orthogonalityErrorDeg = Math.abs(90 - angleDeg);
  const conditionNumber = compute2x2ConditionNumber(uxX, uxY, uyX, uyY);

  // S = D * A_px^-1
  const invDetA = 1 / detA;
  const dSx = sx1 - sx2;
  const dSy = sy1 - sy2;

  let s00 = dSx * dyY * invDetA;
  let s01 = -dSx * dxY * invDetA;
  let s10 = -dSy * dyX * invDetA;
  let s11 = dSy * dxX * invDetA;

  if (axis.noRotation) {
    if (Math.abs(s00 * s11) >= Math.abs(s01 * s10)) {
      const spanX = pinX2.px - pinX1.px;
      const spanY = pinY2.py - pinY1.py;
      if (Math.abs(spanX) < 1e-9 || Math.abs(spanY) < 1e-9) {
        warnings.push('Orthogonal noRotation mode requires non-zero horizontal X span and vertical Y span.');
        return { model: null, warnings };
      }
      s00 = (sx2 - sx1) / spanX;
      s01 = 0;
      s10 = 0;
      s11 = (sy2 - sy1) / spanY;
    } else {
      const spanX = pinX2.py - pinX1.py;
      const spanY = pinY2.px - pinY1.px;
      if (Math.abs(spanX) < 1e-9 || Math.abs(spanY) < 1e-9) {
        warnings.push('Rotated orthogonal noRotation mode requires non-zero axis spans.');
        return { model: null, warnings };
      }
      s00 = 0;
      s01 = (sx2 - sx1) / spanX;
      s10 = (sy2 - sy1) / spanY;
      s11 = 0;
    }
  } else if (orthogonalityErrorDeg > 2.0) {
    warnings.push(
      `Axes deviate from orthogonality by ${orthogonalityErrorDeg.toFixed(2)} deg; consider 4-corner Homography mode if the figure is photographed with perspective skew.`,
    );
  }

  const detS = s00 * s11 - s01 * s10;
  const maxS = Math.max(Math.abs(s00), Math.abs(s01), Math.abs(s10), Math.abs(s11));
  if (!Number.isFinite(detS) || maxS === 0 || Math.abs(detS) < 1e-14 * maxS * maxS) {
    warnings.push('Solved affine calibration matrix is singular.');
    return { model: null, warnings };
  }

  const F: [number, number] = [
    sx1 - s00 * pinX1.px - s01 * pinX1.py,
    sy1 - s10 * pinY1.px - s11 * pinY1.py,
  ];
  const T: [number, number, number, number] = [
    s11 / detS,
    -s01 / detS,
    -s10 / detS,
    s00 / detS,
  ];

  const xBreaksRes = solveBreaks(
    xBreakSegments,
    xScale,
    [sx1, sx2],
    (px, py) => s00 * px + s01 * py + F[0],
  );
  const yBreaksRes = solveBreaks(
    yBreakSegments,
    yScale,
    [sy1, sy2],
    (px, py) => s10 * px + s11 * py + F[1],
  );
  warnings.push(...xBreaksRes.warnings, ...yBreaksRes.warnings);

  // Measure pin residual (0 for exact tilted affine; non-zero if noRotation snapped tilted pins)
  let errSq = 0;
  const checkX = (pin: CalibrationPin, targetSx: number): void => {
    const u = s00 * pin.px + s01 * pin.py + F[0];
    const v = s10 * pin.px + s11 * pin.py + F[1];
    const pxHat = T[0] * (targetSx - F[0]) + T[1] * (v - F[1]);
    const pyHat = T[2] * (targetSx - F[0]) + T[3] * (v - F[1]);
    if (Number.isFinite(u)) {
      errSq += (pxHat - pin.px) ** 2 + (pyHat - pin.py) ** 2;
    }
  };
  const checkY = (pin: CalibrationPin, targetSy: number): void => {
    const u = s00 * pin.px + s01 * pin.py + F[0];
    const pxHat = T[0] * (u - F[0]) + T[1] * (targetSy - F[1]);
    const pyHat = T[2] * (u - F[0]) + T[3] * (targetSy - F[1]);
    errSq += (pxHat - pin.px) ** 2 + (pyHat - pin.py) ** 2;
  };
  checkX(pinX1, sx1);
  checkX(pinX2, sx2);
  checkY(pinY1, sy1);
  checkY(pinY2, sy2);
  const rmsPixelError = Math.sqrt(errSq / 4);

  return {
    model: {
      kind: 'affine',
      xScale,
      yScale,
      S: [s00, s01, s10, s11],
      F,
      T,
      xBreaks: xBreaksRes.breaks,
      yBreaks: yBreaksRes.breaks,
      srcPins: [
        { px: pinX1.px, py: pinX1.py },
        { px: pinX2.px, py: pinX2.py },
        { px: pinY1.px, py: pinY1.py },
        { px: pinY2.px, py: pinY2.py },
      ],
      scaledDstPins: [
        { x: sx1, y: s10 * pinX1.px + s11 * pinX1.py + F[1] },
        { x: sx2, y: s10 * pinX2.px + s11 * pinX2.py + F[1] },
        { x: s00 * pinY1.px + s01 * pinY1.py + F[0], y: sy1 },
        { x: s00 * pinY2.px + s01 * pinY2.py + F[0], y: sy2 },
      ],
      rawDataXValues: [vx1, vx2, ...xBreaksRes.extraValues],
      rawDataYValues: [vy1, vy2, ...yBreaksRes.extraValues],
      rmsPixelError,
      orthogonalityErrorDeg,
      perspectiveKeystone: 0,
      conditionNumber,
      warnings,
    },
    warnings,
  };
}

export function xyPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
  allAxes?: AxisSystem[],
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveXYModel(axis, allAxes);
  if (!model) return null;

  let uBase: number;
  let vBase: number;

  if (model.kind === 'homography' && model.H) {
    const mapped = applyHomography(model.H, px, py);
    if (!mapped) return null;
    uBase = mapped.x;
    vBase = mapped.y;
  } else if (model.S && model.F) {
    uBase = model.S[0] * px + model.S[1] * py + model.F[0];
    vBase = model.S[2] * px + model.S[3] * py + model.F[1];
  } else {
    return null;
  }

  const uScaled = applyBreakForward(uBase, model.xBreaks);
  const vScaled = applyBreakForward(vBase, model.yBreaks);

  const x = inverseScale(uScaled, model.xScale);
  const y = inverseScale(vScaled, model.yScale);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const formatted = `${formatAxisValue(x, model.xScale)}, ${formatAxisValue(y, model.yScale)}`;
  return { x, y, formatted };
}

export function xyDataToPixel(
  axis: AxisSystem,
  x: number,
  y: number,
  allAxes?: AxisSystem[],
): PixelPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { model } = solveXYModel(axis, allAxes);
  if (!model) return null;

  const uScaled = forwardScale(x, model.xScale);
  const vScaled = forwardScale(y, model.yScale);
  if (!Number.isFinite(uScaled) || !Number.isFinite(vScaled)) return null;

  const uBase = applyBreakInverse(uScaled, model.xBreaks);
  const vBase = applyBreakInverse(vScaled, model.yBreaks);

  if (model.kind === 'homography' && model.Hinv) {
    const mapped = applyHomography(model.Hinv, uBase, vBase);
    if (!mapped) return null;
    return { px: mapped.x, py: mapped.y };
  }

  if (model.T && model.F) {
    const du = uBase - model.F[0];
    const dv = vBase - model.F[1];
    const px = model.T[0] * du + model.T[1] * dv;
    const py = model.T[2] * du + model.T[3] * dv;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    return { px, py };
  }

  return null;
}

/**
 * Returns calibrated XY data-space bounds preserving negative log signs!
 */
export function getXYAxisBounds(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): CalibrationBounds | null {
  const { model } = solveXYModel(axis, allAxes);
  if (!model) return null;
  if (model.rawDataXValues.length === 0 || model.rawDataYValues.length === 0) {
    return null;
  }

  return {
    xMin: Math.min(...model.rawDataXValues),
    xMax: Math.max(...model.rawDataXValues),
    yMin: Math.min(...model.rawDataYValues),
    yMax: Math.max(...model.rawDataYValues),
  };
}

/**
 * Re-export helper for computing relative residual across homography pins.
 */
export function computeXYRmsRelativeError(model: SolvedXYModel): number | undefined {
  if (model.scaledDstPins.length === 0) return undefined;

  if (model.kind === 'homography' && model.H && model.Hinv) {
    const xs = model.scaledDstPins.map((d) => d.x);
    const ys = model.scaledDstPins.map((d) => d.y);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    const normSpan = Math.hypot(spanX, spanY);
    if (normSpan < 1e-15) return undefined;

    let sumSq = 0;
    for (let i = 0; i < model.srcPins.length; i++) {
      const p = model.srcPins[i]!;
      const q = model.scaledDstPins[i]!;
      const mapped = applyHomography(model.H, p.px, p.py);
      if (!mapped) return undefined;
      sumSq += ((mapped.x - q.x) ** 2 + (mapped.y - q.y) ** 2) / (normSpan * normSpan);
    }
    return Math.sqrt(sumSq / model.srcPins.length);
  }

  // For affine, compute pixel error divided by average axis pixel span
  if (model.srcPins.length >= 2) {
    const pxs = model.srcPins.map((p) => p.px);
    const pys = model.srcPins.map((p) => p.py);
    const diag = Math.hypot(Math.max(...pxs) - Math.min(...pxs), Math.max(...pys) - Math.min(...pys));
    if (diag > 1e-9) {
      return model.rmsPixelError / diag;
    }
  }

  return undefined;
}

export { computeRmsPixelError };
