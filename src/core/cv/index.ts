/**
 * PlotDigitizer Core Computer Vision Module Barrel (`src/core/cv/index.ts`)
 * Exports every function of `CVModuleContract` plus helper routines used by `cvWorker`.
 */

import type { CVModuleContract } from '../../types/contracts.ts';
import type {
  AutoCalibrateResult,
  AxisOcrAxisFit,
  DetectedTickLabel,
} from '../../types/worker.ts';
import {
  colorDistance,
  deltaE2000,
  deltaE76,
  deltaHsv,
  deltaOklab,
  deltaRgb,
  estimateBackgroundRgb,
  extractPaletteSync,
  rgbToHex,
  rgbToLab,
  rgbToOklab,
  SRGB_TO_LINEAR,
} from './colorSpace.ts';
import {
  applyBoxMask,
  applyBrushMask,
  applyPolygonMask,
  createMask,
  decodeMaskRle,
  encodeMaskRle,
  invertMask,
  magicWandMask,
} from './maskOps.ts';
import { runExtractionSync } from './extractors.ts';
import { guidedTraceSync, traceSkeletonCurves, zhangSuenThin } from './skeletonTracer.ts';
import { snapMarkerSync } from './markerSnap.ts';
import { detectBoxPlotsSync, detectErrorBarsSync } from './errorBars.ts';
import {
  calibrateColorbarSync,
  lookupColorbarValue,
  sampleHeatmapGridSync,
  sampleHeatmapLineSync,
} from './heatmapColorbar.ts';
import {
  detectLegendBoxesSync,
  detectPlotBoxSync,
  expandToEnclosingSpineBox,
  removeGridSync,
  runInkCheckSync,
} from './autoAxesAndGrid.ts';
import { classifyInkAtPointSync } from './inkClassifier.ts';
import {
  BITMAP_5X7_FONT,
  classifyGlyphPatch,
  extractGlyphTopology,
  getGlyphTemplates,
  normalizeGlyphPatch,
} from './glyphTemplates.ts';
import {
  autoCalibrateWithOcrSync,
  buildAutoCalibrateSummary,
  detectPlotPanelsSync,
  ocrAxisTicksSync,
} from './tickOcr.ts';

export type { DetectedTickLabel, AxisOcrAxisFit, AutoCalibrateResult };

export {
  // Color spaces & palette
  SRGB_TO_LINEAR,
  rgbToLab,
  rgbToOklab,
  deltaE76,
  deltaE2000,
  deltaOklab,
  deltaHsv,
  deltaRgb,
  rgbToHex,
  colorDistance,
  estimateBackgroundRgb,
  extractPaletteSync,

  // Mask ops (zero XOR holes)
  createMask,
  applyBoxMask,
  applyBrushMask,
  applyPolygonMask,
  invertMask,
  magicWandMask,
  encodeMaskRle,
  decodeMaskRle,

  // Extractors & skeleton/guided tracer
  runExtractionSync,
  zhangSuenThin,
  traceSkeletonCurves,
  guidedTraceSync,

  // Marker snapping & error bars / box plots
  snapMarkerSync,
  detectErrorBarsSync,
  detectBoxPlotsSync,

  // Heatmap colorbar calibration & sampling
  calibrateColorbarSync,
  lookupColorbarValue,
  sampleHeatmapGridSync,
  sampleHeatmapLineSync,

  // Plot-box detection, legend detection, grid removal & QA ink-check
  detectPlotBoxSync,
  expandToEnclosingSpineBox,
  detectLegendBoxesSync,
  removeGridSync,
  runInkCheckSync,

  // Smart 1-click ink feature classification
  classifyInkAtPointSync,

  // Local offline scientific tick-label OCR & multi-panel detection
  BITMAP_5X7_FONT,
  getGlyphTemplates,
  normalizeGlyphPatch,
  extractGlyphTopology,
  classifyGlyphPatch,
  detectPlotPanelsSync,
  ocrAxisTicksSync,
  autoCalibrateWithOcrSync,
  buildAutoCalibrateSummary,
};

/** Compile-time contract verification against frozen `CVModuleContract` */
export const CV_MODULE: CVModuleContract = {
  rgbToLab,
  rgbToOklab,
  deltaE76,
  deltaE2000,
  deltaOklab,
  colorDistance,
  createMask,
  applyBoxMask,
  applyBrushMask,
  applyPolygonMask,
  invertMask,
  encodeMaskRle,
  decodeMaskRle,
  runExtractionSync,
  extractPaletteSync,
  detectPlotBoxSync,
  detectPlotPanelsSync,
  ocrAxisTicksSync,
  snapMarkerSync,
  guidedTraceSync,
  detectErrorBarsSync,
  calibrateColorbarSync,
  lookupColorbarValue,
  sampleHeatmapGridSync,
  sampleHeatmapLineSync,
  removeGridSync,
  runInkCheckSync,
  classifyInkAtPointSync,
};
