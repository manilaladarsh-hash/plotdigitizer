/**
 * PlotDigitizer Calibration & Geometry Engine Public Barrel (`src/core/calibration/index.ts`).
 * Implements every method of `CalibrationModuleContract` in `src/types/contracts.ts`.
 */

import type {
  AxisSystem,
  CalibratedCoordinate,
  Dataset,
  DigitizedPoint,
  PixelPoint,
} from '../../types/domain.ts';
import type {
  CalibrationBounds,
  CalibrationModuleContract,
} from '../../types/contracts.ts';

import {
  formatAxisValue,
  forwardScale,
  inverseScale,
  parseAxisInput,
} from './scales.ts';
import { solveHomography } from './homography.ts';
import {
  getXYAxisBounds,
  solveXYModel,
  xyDataToPixel,
  xyPixelToData,
} from './xyTransform.ts';
import {
  barDataToPixel,
  barPixelToData,
  getBarAxisBounds,
  solveBarModel,
} from './bar.ts';
import {
  getPolarAxisBounds,
  polarDataToPixel,
  polarPixelToData,
} from './polar.ts';
import {
  getTernaryAxisBounds,
  ternaryDataToPixel,
  ternaryPixelToData,
} from './ternary.ts';
import {
  computeMeasurement,
  getImageAxisBounds,
  getMapAxisBounds,
  imageDataToPixel,
  imagePixelToData,
  mapDataToPixel,
  mapPixelToData,
} from './mapAndMeasure.ts';
import {
  circularChartDataToPixel,
  circularChartPixelToData,
  getCircularChartAxisBounds,
  getPieAxisBounds,
  getRadarAxisBounds,
  pieDataToPixel,
  piePixelToData,
  radarDataToPixel,
  radarPixelToData,
} from './pieRadarCircular.ts';
import { generateGridOverlay } from './gridOverlay.ts';
import { evaluateCalibrationQuality } from './quality.ts';

/**
 * Solve calibration parameters for any AxisSystem and return an updated immutable copy
 * with populated homography matrices, resolved negative-log flags, and quality diagnostics.
 */
export function solveAxisSystem(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): AxisSystem {
  let updated: AxisSystem = { ...axis };

  if (axis.plotType === 'xy' || axis.plotType === 'heatmap') {
    const { model } = solveXYModel(axis, allAxes);
    if (model) {
      updated = {
        ...updated,
        xScale: model.xScale,
        yScale: model.yScale,
        homography: model.kind === 'homography' ? model.H : undefined,
        inverseHomography: model.kind === 'homography' ? model.Hinv : undefined,
      };
    } else {
      updated = {
        ...updated,
        homography: undefined,
        inverseHomography: undefined,
      };
    }
  } else if (axis.plotType === 'bar') {
    const { model } = solveBarModel(axis);
    if (model) {
      updated =
        model.orientation === 'horizontal'
          ? { ...updated, xScale: model.valueScale }
          : { ...updated, yScale: model.valueScale };
    }
  }

  const quality = evaluateCalibrationQuality(updated, allAxes);
  return {
    ...updated,
    quality,
  };
}

/**
 * Universal pixel -> calibrated data transform across ALL 10 plot types.
 */
export function pixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
  allAxes?: AxisSystem[],
): CalibratedCoordinate | null {
  switch (axis.plotType) {
    case 'xy':
      return xyPixelToData(axis, px, py, allAxes);
    case 'heatmap': {
      const xy = xyPixelToData(axis, px, py, allAxes);
      if (xy) return { ...xy, z: null };
      if (axis.pins.some((p) => p.role === 'mapA') && axis.pins.some((p) => p.role === 'mapB')) {
        const mapped = mapPixelToData(axis, px, py);
        return mapped ? { ...mapped, z: null } : null;
      }
      if (axis.pins.length === 0) {
        const img = imagePixelToData(px, py);
        return img ? { ...img, z: null } : null;
      }
      return null;
    }
    case 'bar':
      return barPixelToData(axis, px, py);
    case 'polar':
      return polarPixelToData(axis, px, py);
    case 'ternary':
      return ternaryPixelToData(axis, px, py);
    case 'map':
      return mapPixelToData(axis, px, py);
    case 'image':
      return imagePixelToData(px, py);
    case 'pie':
      return piePixelToData(axis, px, py);
    case 'radar':
      return radarPixelToData(axis, px, py);
    case 'circular-chart':
      return circularChartPixelToData(axis, px, py);
  }
}

/**
 * Universal calibrated data -> pixel inverse transform across ALL 10 plot types.
 * Zero unimplemented stubs!
 */
export function dataToPixel(
  axis: AxisSystem,
  x: number,
  y: number,
  z?: number,
  allAxes?: AxisSystem[],
): PixelPoint | null {
  switch (axis.plotType) {
    case 'xy':
      return xyDataToPixel(axis, x, y, allAxes);
    case 'heatmap': {
      const xy = xyDataToPixel(axis, x, y, allAxes);
      if (xy) return xy;
      if (axis.pins.some((p) => p.role === 'mapA') && axis.pins.some((p) => p.role === 'mapB')) {
        return mapDataToPixel(axis, x, y);
      }
      if (axis.pins.length === 0) {
        return imageDataToPixel(x, y);
      }
      return null;
    }
    case 'bar':
      return barDataToPixel(axis, x, y);
    case 'polar':
      return polarDataToPixel(axis, x, y);
    case 'ternary':
      return ternaryDataToPixel(axis, x, y, z);
    case 'map':
      return mapDataToPixel(axis, x, y);
    case 'image':
      return imageDataToPixel(x, y);
    case 'pie':
      return pieDataToPixel(axis, x, y);
    case 'radar':
      return radarDataToPixel(axis, x, y);
    case 'circular-chart':
      return circularChartDataToPixel(axis, x, y);
  }
}

/**
 * Returns calibrated data-space bounds (strictly preserving negative log signs).
 */
export function getAxisBounds(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): CalibrationBounds | null {
  switch (axis.plotType) {
    case 'xy':
      return getXYAxisBounds(axis, allAxes);
    case 'heatmap': {
      const xy = getXYAxisBounds(axis, allAxes);
      if (xy) return xy;
      if (axis.pins.some((p) => p.role === 'mapA') && axis.pins.some((p) => p.role === 'mapB')) {
        return getMapAxisBounds(axis);
      }
      return axis.pins.length === 0 ? getImageAxisBounds(axis) : null;
    }
    case 'bar':
      return getBarAxisBounds(axis);
    case 'polar':
      return getPolarAxisBounds(axis);
    case 'ternary':
      return getTernaryAxisBounds(axis);
    case 'map':
      return getMapAxisBounds(axis);
    case 'image':
      return getImageAxisBounds(axis);
    case 'pie':
      return getPieAxisBounds(axis);
    case 'radar':
      return getRadarAxisBounds(axis);
    case 'circular-chart':
      return getCircularChartAxisBounds(axis);
  }
}

/** Project data-space measurements and uncertainty endpoints without changing their values. */
export function projectDataPoint(
  pt: DigitizedPoint,
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): DigitizedPoint {
  const project = (x: number, y: number) =>
    dataToPixel(axis, x, y, pt.z ?? undefined, allAxes);
  const pixel = axis.quality.isValid ? project(pt.x, pt.y) : null;
  if (!pixel) return { ...pt, px: 0, py: 0, errPx: undefined };

  const errPx: NonNullable<DigitizedPoint['errPx']> = {};
  if (pt.yErrPlus && pt.yErrPlus > 0) {
    const top = project(pt.x, pt.y + pt.yErrPlus);
    if (top) errPx.yTopPy = top.py;
  }
  if (pt.yErrMinus && pt.yErrMinus > 0) {
    const bottom = project(pt.x, pt.y - pt.yErrMinus);
    if (bottom) errPx.yBottomPy = bottom.py;
  }
  if (pt.xErrMinus && pt.xErrMinus > 0) {
    const left = project(pt.x - pt.xErrMinus, pt.y);
    if (left) errPx.xLeftPx = left.px;
  }
  if (pt.xErrPlus && pt.xErrPlus > 0) {
    const right = project(pt.x + pt.xErrPlus, pt.y);
    if (right) errPx.xRightPx = right.px;
  }
  return { ...pt, ...pixel, errPx: Object.keys(errPx).length ? errPx : undefined };
}

/**
 * Recalculate all digitized points (and pixel-anchored error bars & box plots)
 * in a dataset when its axis calibration changes.
 */
export function recalibrateDataset(
  dataset: Dataset,
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): Dataset {
  const nextPoints: DigitizedPoint[] = dataset.points.map((pt) => {
    if (pt.origin === 'imported') return projectDataPoint(pt, axis, allAxes);
    const coord = pixelToData(axis, pt.px, pt.py, allAxes);
    if (!coord) return pt;

    const updated: DigitizedPoint = {
      ...pt,
      x: coord.x,
      y: coord.y,
      ...(coord.z !== undefined && coord.z !== null ? { z: coord.z } : {}),
    };

    // Recalibrate pixel-anchored error bars if present
    if (pt.errPx) {
      const { yTopPy, yBottomPy, xLeftPx, xRightPx } = pt.errPx;

      if (yTopPy !== undefined || yBottomPy !== undefined) {
        const yVals: number[] = [];
        if (yTopPy !== undefined) {
          const c = pixelToData(axis, pt.px, yTopPy, allAxes);
          if (c) yVals.push(c.y);
        }
        if (yBottomPy !== undefined) {
          const c = pixelToData(axis, pt.px, yBottomPy, allAxes);
          if (c) yVals.push(c.y);
        }
        if (yVals.length === 2) {
          const yHigh = Math.max(yVals[0]!, yVals[1]!);
          const yLow = Math.min(yVals[0]!, yVals[1]!);
          updated.yErrPlus = Math.max(0, yHigh - coord.y);
          updated.yErrMinus = Math.max(0, coord.y - yLow);
        } else if (yVals.length === 1) {
          const v = yVals[0]!;
          if (v >= coord.y) {
            updated.yErrPlus = v - coord.y;
          } else {
            updated.yErrMinus = coord.y - v;
          }
        }
      }

      if (xLeftPx !== undefined || xRightPx !== undefined) {
        const xVals: number[] = [];
        if (xLeftPx !== undefined) {
          const c = pixelToData(axis, xLeftPx, pt.py, allAxes);
          if (c) xVals.push(c.x);
        }
        if (xRightPx !== undefined) {
          const c = pixelToData(axis, xRightPx, pt.py, allAxes);
          if (c) xVals.push(c.x);
        }
        if (xVals.length === 2) {
          const xHigh = Math.max(xVals[0]!, xVals[1]!);
          const xLow = Math.min(xVals[0]!, xVals[1]!);
          updated.xErrPlus = Math.max(0, xHigh - coord.x);
          updated.xErrMinus = Math.max(0, coord.x - xLow);
        } else if (xVals.length === 1) {
          const v = xVals[0]!;
          if (v >= coord.x) {
            updated.xErrPlus = v - coord.x;
          } else {
            updated.xErrMinus = coord.x - v;
          }
        }
      }
    }

    // Recalibrate pixel-anchored box-plot geometry if present
    if (pt.boxPlot) {
      const bp = pt.boxPlot;
      const pick = (p: PixelPoint): number | null => {
        const c = pixelToData(axis, p.px, p.py, allAxes);
        if (!c) return null;
        return bp.orientation === 'x' ? c.x : c.y;
      };
      const q1 = pick(bp.q1Px);
      const median = pick(bp.medianPx);
      const q3 = pick(bp.q3Px);
      const whiskerLow = bp.whiskerLowPx ? pick(bp.whiskerLowPx) : undefined;
      const whiskerHigh = bp.whiskerHighPx ? pick(bp.whiskerHighPx) : undefined;
      if (q1 !== null && median !== null && q3 !== null) {
        updated.boxPlot = {
          ...bp,
          q1,
          median,
          q3,
          ...(whiskerLow !== null && whiskerLow !== undefined ? { whiskerLow } : {}),
          ...(whiskerHigh !== null && whiskerHigh !== undefined ? { whiskerHigh } : {}),
        };
      }
    }

    return updated;
  });

  return {
    ...dataset,
    points: nextPoints,
  };
}

export {
  forwardScale,
  inverseScale,
  parseAxisInput,
  formatAxisValue,
  solveHomography,
  generateGridOverlay,
  computeMeasurement,
  evaluateCalibrationQuality,
};

export type { CalibrationBounds, CalibrationModuleContract };

/** Compile-time verified implementation of CalibrationModuleContract */
export const calibrationModule: CalibrationModuleContract = {
  forwardScale,
  inverseScale,
  parseAxisInput,
  formatAxisValue,
  solveAxisSystem,
  pixelToData,
  dataToPixel,
  getAxisBounds,
  generateGridOverlay,
  solveHomography,
  recalibrateDataset,
  computeMeasurement,
  evaluateCalibrationQuality,
};
