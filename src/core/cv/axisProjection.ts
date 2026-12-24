/**
 * Coordinate projection bridge for CV routines (`sampleHeatmapGridSync`,
 * `sampleHeatmapLineSync`, data-step extraction) delegating directly to the
 * single-source-of-truth Calibration Engine (`../calibration/index.ts`).
 */

import type { AxisSystem, PixelPoint } from '../../types/domain.ts';
import { dataToPixel, pixelToData } from '../calibration/index.ts';

/** Project pixel (px, py) -> calibrated data (x, y) */
export function projectPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): { x: number; y: number } | null {
  const coord = pixelToData(axis, px, py);
  if (!coord) return null;
  return { x: coord.x, y: coord.y };
}

/** Project calibrated data (x, y) -> pixel (px, py) */
export function projectDataToPixel(
  axis: AxisSystem,
  x: number,
  y: number,
): PixelPoint | null {
  return dataToPixel(axis, x, y);
}
