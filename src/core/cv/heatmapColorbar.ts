/**
 * 2D Heatmap Colorbar Calibration, Perceptual Oklab/CIELAB LUT Inverse Lookup,
 * Non-Monotonicity / Self-Collision Audit, 2D Grid Sampling, and 1D Line-Profile Extraction.
 */

import type {
  AxisSystem,
  ColorbarCalibration,
  ColorbarScaleType,
  HeatmapLineProfile,
  HeatmapSampleGrid,
  PixelPoint,
  RgbColor,
} from '../../types/domain.ts';
import { projectDataToPixel, projectPixelToData } from './axisProjection.ts';
import { rgbToLab, rgbToOklab } from './colorSpace.ts';

function sampleBilinearRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  px: number,
  py: number,
): RgbColor | null {
  if (px < 0 || py < 0 || px >= width || py >= height) return null;
  // Pixel-center convention: pixel index i has center at i + 0.5
  const fx = Math.max(0, Math.min(width - 1, px - 0.5));
  const fy = Math.max(0, Math.min(height - 1, py - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  const o00 = (y0 * width + x0) * 4;
  const o10 = (y0 * width + x1) * 4;
  const o01 = (y1 * width + x0) * 4;
  const o11 = (y1 * width + x1) * 4;

  return {
    r: rgba[o00]! * w00 + rgba[o10]! * w10 + rgba[o01]! * w01 + rgba[o11]! * w11,
    g:
      rgba[o00 + 1]! * w00 +
      rgba[o10 + 1]! * w10 +
      rgba[o01 + 1]! * w01 +
      rgba[o11 + 1]! * w11,
    b:
      rgba[o00 + 2]! * w00 +
      rgba[o10 + 2]! * w10 +
      rgba[o01 + 2]! * w01 +
      rgba[o11 + 2]! * w11,
  };
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 === 1
    ? values[mid]!
    : 0.5 * (values[mid - 1]! + values[mid]!);
}

function forwardColorbarScale(
  z: number,
  scale: ColorbarScaleType,
  linthresh = 1,
): number {
  switch (scale) {
    case 'linear':
    case 'twoSlope':
      return z;
    case 'log10':
      return z > 0 ? Math.log10(z) : z < 0 ? -Math.log10(-z) : Number.NaN;
    case 'symlog': {
      const lt = Math.max(1e-12, Math.abs(linthresh));
      if (Math.abs(z) <= lt) return z / lt;
      return Math.sign(z) * (1 + Math.log10(Math.abs(z) / lt));
    }
  }
}

function mapTToZ(t: number, colorbar: ColorbarCalibration): number {
  const clamped = Math.max(0, Math.min(1, t));
  const { zMin, zMax, scale, zCenter, linthresh } = colorbar;

  if (scale === 'linear') {
    return zMin + clamped * (zMax - zMin);
  }

  if (scale === 'twoSlope') {
    const mid = zCenter !== undefined ? zCenter : 0.5 * (zMin + zMax);
    if (clamped <= 0.5) {
      return zMin + (clamped / 0.5) * (mid - zMin);
    }
    return mid + ((clamped - 0.5) / 0.5) * (zMax - mid);
  }

  if (scale === 'log10') {
    if (zMin > 0 && zMax > 0) {
      const lMin = Math.log10(zMin);
      const lMax = Math.log10(zMax);
      return Math.pow(10, lMin + clamped * (lMax - lMin));
    }
    if (zMin < 0 && zMax < 0) {
      const lMin = Math.log10(-zMin);
      const lMax = Math.log10(-zMax);
      return -Math.pow(10, lMin + clamped * (lMax - lMin));
    }
    return zMin + clamped * (zMax - zMin);
  }

  // symlog
  const lt = Math.max(1e-12, Math.abs(linthresh ?? 1));
  const sMin = forwardColorbarScale(zMin, 'symlog', lt);
  const sMax = forwardColorbarScale(zMax, 'symlog', lt);
  const s = sMin + clamped * (sMax - sMin);
  if (Math.abs(s) <= 1) return s * lt;
  return Math.sign(s) * lt * Math.pow(10, Math.abs(s) - 1);
}

/**
 * Sample a 256-entry Oklab & CIELAB LUT along a colorbar swath,
 * averaging/taking robust median across the inner 60% of `swathWidthPx`,
 * and audit for luminance monotonicity & perceptual self-collisions.
 */
export function calibrateColorbarSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: {
    id: string;
    start: PixelPoint;
    end: PixelPoint;
    swathWidthPx: number;
    zMin: number;
    zMax: number;
    zCenter?: number;
    scale: ColorbarScaleType;
    linthresh?: number;
    colorSpace: 'oklab' | 'lab76';
    label: string;
    unit?: string;
    maxDeltaE: number;
  },
): ColorbarCalibration {
  const N = 256;
  const dx = config.end.px - config.start.px;
  const dy = config.end.py - config.start.py;
  const len = Math.hypot(dx, dy);
  const nx = len > 1e-6 ? -dy / len : 0;
  const ny = len > 1e-6 ? dx / len : 1;

  // Inner 60% swath avoids colorbar black border frame & tick marks
  const innerHalf = Math.max(0, 0.3 * Math.max(1, config.swathWidthPx));
  const swathSamples = Math.max(1, Math.min(15, Math.round(innerHalf * 2) + 1));

  const lutRgb: Array<[number, number, number]> = new Array(N);
  const lutLab: Array<[number, number, number]> = new Array(N);
  const lutOklab: Array<[number, number, number]> = new Array(N);

  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const cx = config.start.px + t * dx;
    const cy = config.start.py + t * dy;

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];

    if (swathSamples === 1 || innerHalf < 0.5) {
      const rgb = sampleBilinearRgb(rgba, width, height, cx, cy) ?? {
        r: 0,
        g: 0,
        b: 0,
      };
      rs.push(rgb.r);
      gs.push(rgb.g);
      bs.push(rgb.b);
    } else {
      for (let s = 0; s < swathSamples; s++) {
        const u = (s / (swathSamples - 1)) * 2 - 1; // [-1, 1]
        const sx = cx + u * innerHalf * nx;
        const sy = cy + u * innerHalf * ny;
        const rgb = sampleBilinearRgb(rgba, width, height, sx, sy);
        if (rgb) {
          rs.push(rgb.r);
          gs.push(rgb.g);
          bs.push(rgb.b);
        }
      }
    }

    const r = medianOf(rs);
    const g = medianOf(gs);
    const b = medianOf(bs);

    const lab = rgbToLab({ r, g, b });
    const oklab = rgbToOklab({ r, g, b });

    lutRgb[i] = [r, g, b];
    lutLab[i] = [lab.L, lab.a, lab.b];
    lutOklab[i] = [oklab.L, oklab.a, oklab.b];
  }

  // Detect & repair outer border-stroke / white-margin discontinuities in the outer ~2.5%
  // (up to 6 stops at each end) without altering unbordered smooth colorbars.
  const scaleMul = config.colorSpace === 'oklab' ? 100 : 1;
  const activeLut = config.colorSpace === 'oklab' ? lutOklab : lutLab;
  const stopDist = (i: number, j: number): number => {
    const a = activeLut[i]!;
    const b = activeLut[j]!;
    return scaleMul * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  };

  const interiorSteps: number[] = [];
  for (let i = 8; i < N - 9; i++) {
    interiorSteps.push(stopDist(i, i + 1));
  }
  interiorSteps.sort((a, b) => a - b);
  const medStep = interiorSteps[interiorSteps.length >> 1] ?? 0.5;
  const p90Step = interiorSteps[Math.floor(interiorSteps.length * 0.9)] ?? 1.0;
  const borderJumpThresh = Math.max(3.0, p90Step * 4.0, medStep * 5.0);
  const fringeThresh = Math.max(1.8, p90Step * 2.4, medStep * 3.0);
  const maxTrim = 6;

  // Scan outward from interior toward t=0
  let cleanStart = 0;
  for (let i = maxTrim; i >= 1; i--) {
    if (stopDist(i - 1, i) > borderJumpThresh) {
      cleanStart = i;
      // Step past 1-stop anti-aliasing fringe right beside the border stroke if present
      if (cleanStart < maxTrim && stopDist(cleanStart, cleanStart + 1) > fringeThresh) {
        cleanStart++;
      }
      break;
    }
  }
  if (cleanStart > 0 && cleanStart + 4 < N) {
    const refA = lutRgb[cleanStart]!;
    const refB = lutRgb[cleanStart + 4]!;
    const sr = (refA[0] - refB[0]) / 4;
    const sg = (refA[1] - refB[1]) / 4;
    const sb = (refA[2] - refB[2]) / 4;
    for (let i = cleanStart - 1; i >= 0; i--) {
      const steps = cleanStart - i;
      const r = Math.max(0, Math.min(255, refA[0] + sr * steps));
      const g = Math.max(0, Math.min(255, refA[1] + sg * steps));
      const b = Math.max(0, Math.min(255, refA[2] + sb * steps));
      const lab = rgbToLab({ r, g, b });
      const oklab = rgbToOklab({ r, g, b });
      lutRgb[i] = [r, g, b];
      lutLab[i] = [lab.L, lab.a, lab.b];
      lutOklab[i] = [oklab.L, oklab.a, oklab.b];
    }
  }

  // Scan outward from interior toward t=1
  let cleanEnd = N - 1;
  for (let i = N - 1 - maxTrim; i <= N - 2; i++) {
    if (stopDist(i, i + 1) > borderJumpThresh) {
      cleanEnd = i;
      if (cleanEnd > N - 1 - maxTrim && stopDist(cleanEnd - 1, cleanEnd) > fringeThresh) {
        cleanEnd--;
      }
      break;
    }
  }
  if (cleanEnd < N - 1 && cleanEnd - 4 >= 0) {
    const refA = lutRgb[cleanEnd]!;
    const refB = lutRgb[cleanEnd - 4]!;
    const sr = (refA[0] - refB[0]) / 4;
    const sg = (refA[1] - refB[1]) / 4;
    const sb = (refA[2] - refB[2]) / 4;
    for (let i = cleanEnd + 1; i < N; i++) {
      const steps = i - cleanEnd;
      const r = Math.max(0, Math.min(255, refA[0] + sr * steps));
      const g = Math.max(0, Math.min(255, refA[1] + sg * steps));
      const b = Math.max(0, Math.min(255, refA[2] + sb * steps));
      const lab = rgbToLab({ r, g, b });
      const oklab = rgbToOklab({ r, g, b });
      lutRgb[i] = [r, g, b];
      lutLab[i] = [lab.L, lab.a, lab.b];
      lutOklab[i] = [oklab.L, oklab.a, oklab.b];
    }
  }

  // Perceptual Audit: Luminance monotonicity + Self-collision / non-injectivity check
  const warnings: string[] = [];

  // 1. Check luminance monotonicity (sampled at 32 evenly spaced stops to ignore 1-px noise)
  const Lvals: number[] = [];
  let minL = Infinity;
  let maxL = -Infinity;
  for (let k = 0; k < 32; k++) {
    const idx = Math.round((k / 31) * (N - 1));
    const L = activeLut[idx]![0] * scaleMul;
    Lvals.push(L);
    if (L < minL) minL = L;
    if (L > maxL) maxL = L;
  }

  let incSteps = 0;
  let decSteps = 0;
  let maxUp = 0;
  let maxDown = 0;
  for (let k = 1; k < Lvals.length; k++) {
    const d = Lvals[k]! - Lvals[k - 1]!;
    if (d > 1.2) {
      incSteps++;
      maxUp += d;
    } else if (d < -1.2) {
      decSteps++;
      maxDown += -d;
    }
  }

  const lRange = maxL - minL;
  const hasLuminanceReversal =
    incSteps >= 2 &&
    decSteps >= 2 &&
    Math.min(maxUp, maxDown) > Math.max(6, 0.14 * lRange);

  // Diverging colormaps (twoSlope) naturally peak/valley once in the middle; still note rainbow oscillations
  let signFlips = 0;
  let lastSign = 0;
  for (let k = 1; k < Lvals.length; k++) {
    const d = Lvals[k]! - Lvals[k - 1]!;
    if (Math.abs(d) < 1.5) continue;
    const s = d > 0 ? 1 : -1;
    if (lastSign !== 0 && s !== lastSign) signFlips++;
    lastSign = s;
  }

  const isLuminanceMonotonic = !hasLuminanceReversal;
  if (hasLuminanceReversal) {
    if (config.scale === 'twoSlope' && signFlips === 1) {
      warnings.push(
        'Diverging luminance profile detected (consistent with two-slope colormap); verify center value.',
      );
    } else {
      warnings.push(
        'Non-monotonic luminance detected (e.g. rainbow/jet colormap): lightness reversals can introduce perceptual artifacts.',
      );
    }
  }

  // 2. Check perceptual self-collision (non-injective / cyclic colormap)
  let minCollisionDist = Infinity;
  let collI = -1;
  let collJ = -1;
  const minIndexSep = Math.round(N * 0.12); // >= 12% apart along colorbar
  for (let i = 0; i < N; i += 2) {
    const pi = activeLut[i]!;
    for (let j = i + minIndexSep; j < N; j += 2) {
      const pj = activeLut[j]!;
      const d =
        scaleMul *
        Math.hypot(pi[0] - pj[0], pi[1] - pj[1], pi[2] - pj[2]);
      if (d < minCollisionDist) {
        minCollisionDist = d;
        collI = i;
        collJ = j;
      }
    }
  }

  const hasSelfCollision = minCollisionDist < 6.0;
  if (hasSelfCollision) {
    const t1 = (collI / (N - 1)).toFixed(2);
    const t2 = (collJ / (N - 1)).toFixed(2);
    warnings.push(
      `Colormap self-collision detected (dE=${minCollisionDist.toFixed(1)} between t=${t1} and t=${t2}): ambiguous Z inversion possible.`,
    );
  }

  // 3. Check degenerate / flat colorbar
  const firstP = activeLut[0]!;
  const lastP = activeLut[N - 1]!;
  const endToEndDist =
    scaleMul *
    Math.hypot(
      firstP[0] - lastP[0],
      firstP[1] - lastP[1],
      firstP[2] - lastP[2],
    );
  if (endToEndDist < 4 && !hasSelfCollision && lRange < 4) {
    warnings.push(
      'Colorbar exhibits very low color contrast; check start/end endpoints.',
    );
  }

  const isMonotonic = isLuminanceMonotonic && !hasSelfCollision;

  return {
    id: config.id,
    start: config.start,
    end: config.end,
    swathWidthPx: config.swathWidthPx,
    zMin: config.zMin,
    zMax: config.zMax,
    zCenter: config.zCenter,
    scale: config.scale,
    linthresh: config.linthresh,
    colorSpace: config.colorSpace,
    label: config.label,
    unit: config.unit,
    maxDeltaE: config.maxDeltaE,
    lutOklab,
    lutLab,
    lutRgb,
    isMonotonic,
    warnings,
  };
}

/**
 * Invert an RGB color through a calibrated colorbar LUT via continuous
 * piecewise-linear projection in 3D Oklab or CIELAB space.
 */
export function lookupColorbarValue(
  rgb: RgbColor,
  colorbar: ColorbarCalibration,
): { z: number | null; deltaE: number; outOfGamut: boolean } {
  const isOklab = colorbar.colorSpace === 'oklab';
  const lut = isOklab ? colorbar.lutOklab : colorbar.lutLab;
  const n = lut.length;
  if (n === 0) {
    return { z: null, deltaE: Infinity, outOfGamut: true };
  }

  const q = isOklab ? rgbToOklab(rgb) : rgbToLab(rgb);
  const q0 = q.L;
  const q1 = q.a;
  const q2 = q.b;
  const scaleMul = isOklab ? 100 : 1;

  if (n === 1) {
    const p = lut[0]!;
    const d = scaleMul * Math.hypot(q0 - p[0], q1 - p[1], q2 - p[2]);
    const outOfGamut = d > colorbar.maxDeltaE;
    return {
      z: outOfGamut ? null : mapTToZ(0, colorbar),
      deltaE: d,
      outOfGamut,
    };
  }

  let bestDistSq = Infinity;
  let bestT = 0;

  for (let i = 0; i < n - 1; i++) {
    const a = lut[i]!;
    const b = lut[i + 1]!;
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const vz = b[2] - a[2];
    const wx = q0 - a[0];
    const wy = q1 - a[1];
    const wz = q2 - a[2];

    const vLen2 = vx * vx + vy * vy + vz * vz;
    let u = 0;
    if (vLen2 > 1e-14) {
      u = (wx * vx + wy * vy + wz * vz) / vLen2;
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
    }

    const dx = wx - u * vx;
    const dy = wy - u * vy;
    const dz = wz - u * vz;
    const d2 = dx * dx + dy * dy + dz * dz;

    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestT = (i + u) / (n - 1);
    }
  }

  const deltaE = scaleMul * Math.sqrt(bestDistSq);
  const outOfGamut = deltaE > colorbar.maxDeltaE;
  return {
    z: outOfGamut ? null : mapTToZ(bestT, colorbar),
    deltaE,
    outOfGamut,
  };
}

/**
 * Sample a regular nx × ny 2D data-space grid from a calibrated heatmap image.
 */
export function sampleHeatmapGridSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  axisSystem: AxisSystem,
  colorbar: ColorbarCalibration,
  nx: number,
  ny: number,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): HeatmapSampleGrid {
  const cols = Math.max(1, Math.floor(nx));
  const rows = Math.max(1, Math.floor(ny));

  const xValues: number[] = new Array(cols);
  for (let c = 0; c < cols; c++) {
    xValues[c] = cols === 1 ? xMin : xMin + (c / (cols - 1)) * (xMax - xMin);
  }
  const yValues: number[] = new Array(rows);
  for (let r = 0; r < rows; r++) {
    yValues[r] = rows === 1 ? yMin : yMin + (r / (rows - 1)) * (yMax - yMin);
  }

  const total = rows * cols;
  const zValues: Array<number | null> = new Array(total);
  const deltaEValues: number[] = new Array(total);
  let outOfGamutCount = 0;

  for (let r = 0; r < rows; r++) {
    const y = yValues[r]!;
    for (let c = 0; c < cols; c++) {
      const x = xValues[c]!;
      const outIdx = r * cols + c;
      const pt = projectDataToPixel(axisSystem, x, y);
      if (!pt) {
        zValues[outIdx] = null;
        deltaEValues[outIdx] = Infinity;
        outOfGamutCount++;
        continue;
      }
      const rgb = sampleBilinearRgb(rgba, width, height, pt.px, pt.py);
      if (!rgb) {
        zValues[outIdx] = null;
        deltaEValues[outIdx] = Infinity;
        outOfGamutCount++;
        continue;
      }
      const looked = lookupColorbarValue(rgb, colorbar);
      zValues[outIdx] = looked.z;
      deltaEValues[outIdx] = looked.deltaE;
      if (looked.outOfGamut) outOfGamutCount++;
    }
  }

  return {
    nx: cols,
    ny: rows,
    xValues,
    yValues,
    zValues,
    deltaEValues,
    outOfGamutCount,
  };
}

/**
 * Sample a 1D line cut profile across a calibrated heatmap image.
 */
export function sampleHeatmapLineSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  axisSystem: AxisSystem,
  colorbar: ColorbarCalibration,
  startPx: PixelPoint,
  endPx: PixelPoint,
  numSamples: number,
): HeatmapLineProfile {
  const n = Math.max(2, Math.floor(numSamples));
  const samples: HeatmapLineProfile['samples'] = new Array(n);

  let originData: { x: number; y: number } | null = null;

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const px = startPx.px + t * (endPx.px - startPx.px);
    const py = startPx.py + t * (endPx.py - startPx.py);

    const dataPt = projectPixelToData(axisSystem, px, py) ?? { x: px, y: py };
    if (i === 0) originData = dataPt;

    const distanceData = originData
      ? Math.hypot(dataPt.x - originData.x, dataPt.y - originData.y)
      : Math.hypot(px - startPx.px, py - startPx.py);

    const rgb = sampleBilinearRgb(rgba, width, height, px, py);
    const looked = rgb
      ? lookupColorbarValue(rgb, colorbar)
      : { z: null, deltaE: Infinity, outOfGamut: true };

    samples[i] = {
      t,
      distanceData,
      px,
      py,
      x: dataPt.x,
      y: dataPt.y,
      z: looked.z,
      deltaE: looked.deltaE,
      outOfGamut: looked.outOfGamut,
    };
  }

  return { startPx, endPx, samples };
}
