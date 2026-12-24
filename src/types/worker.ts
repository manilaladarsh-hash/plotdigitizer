/**
 * PlotDigitizer Frozen Web Worker RPC Protocol (Phase 2 Step 0)
 * All heavy CV, segmentation, guided trace, grid removal, template matching,
 * and heatmap sampling run off-thread using Transferable buffers.
 */

import type {
  AxisSystem,
  BoxPlotGeometry,
  ColorFilterConfig,
  ColorbarCalibration,
  ColorbarScaleType,
  ExtractionParams,
  HeatmapLineProfile,
  HeatmapSampleGrid,
  PixelPoint,
  RectPx,
  RgbColor,
} from './domain.ts';

export interface PaletteSwatch {
  rgb: RgbColor;
  hex: string;
  pixelCount: number;
  role: 'background' | 'chromatic' | 'neutral';
  suggestedDeltaE: number;
}

export interface DetectedPlotBox {
  rect: RectPx;
  confidence: number;
  proposedPins: {
    x1: PixelPoint;
    x2: PixelPoint;
    y1: PixelPoint;
    y2: PixelPoint;
  };
}

export interface DetectedTickLabel {
  axis: 'x' | 'y';
  px: number;
  py: number;
  rawText: string;
  value: number;
  confidence: number;
  isInlier: boolean;
}

export interface AxisOcrAxisFit {
  scale: 'linear' | 'log10';
  confidence: number;
  inlierCount: number;
  p1: PixelPoint;
  v1: number;
  p2: PixelPoint;
  v2: number;
  ticks: DetectedTickLabel[];
}

export interface AutoCalibrateResult {
  plotBox: DetectedPlotBox | null;
  panels: DetectedPlotBox[];
  xFit: AxisOcrAxisFit | null;
  yFit: AxisOcrAxisFit | null;
  summary: string;
}

export interface ExtractedCandidatePoint {
  px: number;
  py: number;
  origin: 'auto' | 'interpolated' | 'guided-trace';
  areaPx?: number;
  moment?: number;
  lowerPy?: number;
  label?: string;
  confidenceDeltaE?: number;
}

export interface ErrorBarDetectionItem {
  pointId: string;
  px: number;
  py: number;
  yTopPy?: number;
  yBottomPy?: number;
  xLeftPx?: number;
  xRightPx?: number;
  mirrored: boolean;
  confidence: number;
}

export interface GuidedTraceResult {
  rawPath: PixelPoint[];
  resampledPoints: PixelPoint[];
  totalLengthPx: number;
}

export interface InkCheckReport {
  inkExplainedRatio: number;
  offInkPointIds: string[];
  jumpPointIds: string[];
  unexplainedRegions: RectPx[];
  warnings: string[];
}

export interface InkClassificationResult {
  kind: 'scatter-marker' | 'curve' | 'bar' | 'background';
  suggestedAlgorithm: 'blob-markers' | 'skeleton-ridge' | 'bar-smart';
  componentPixelCount: number;
  bboxWidth: number;
  bboxHeight: number;
  suggestedMinBlobAreaPx?: number;
  suggestedMaxBlobAreaPx?: number;
  suggestedColor: RgbColor;
}

export interface GridRemovalResult {
  /** Cleaned RGBA buffer transferred back to main thread */
  cleanedRgba: ArrayBuffer;
  width: number;
  height: number;
  detectedAngleDeg: number;
  xSpacingPx?: number;
  ySpacingPx?: number;
  removedPixelCount: number;
}

export type CVWorkerRequest =
  | {
      type: 'SET_IMAGE';
      jobId: number;
      width: number;
      height: number;
      /** Transferred RGBA Uint8ClampedArray backing buffer */
      rgbaBuffer: ArrayBuffer;
    }
  | {
      type: 'UPDATE_MASK';
      jobId: number;
      /** Binary mask Uint8Array(width * height) buffer */
      maskBuffer: ArrayBuffer;
    }
  | {
      type: 'CLEAR_MASK';
      jobId: number;
    }
  | {
      type: 'RUN_EXTRACTION';
      jobId: number;
      params: ExtractionParams;
      axisSystem: AxisSystem;
      /** Optional calibrated plot-box polygon in image pixels for auto-clipping */
      plotBoxPolygon?: PixelPoint[];
      isPreview?: boolean;
    }
  | {
      type: 'GUIDED_TRACE';
      jobId: number;
      waypoints: PixelPoint[];
      targetColor: RgbColor;
      bgColor: RgbColor;
      stepPx: number;
      searchRadiusPx?: number;
    }
  | {
      type: 'EXTRACT_PALETTE';
      jobId: number;
      maxColors?: number;
      useMask?: boolean;
    }
  | {
      type: 'DETECT_PLOT_BOX';
      jobId: number;
    }
  | {
      type: 'REMOVE_GRID';
      jobId: number;
      maxTiltDeg?: number;
      plotBox?: RectPx;
    }
  | {
      type: 'SNAP_MARKER';
      jobId: number;
      cursor: PixelPoint;
      radiusPx: number;
      colorFilter?: ColorFilterConfig;
    }
  | {
      type: 'DETECT_ERROR_BARS';
      jobId: number;
      points: Array<{ id: string; px: number; py: number }>;
      markerRadiusPx: number;
      maxWhiskerPx: number;
      detectHorizontal?: boolean;
      axisAngleRad?: number;
    }
  | {
      type: 'DETECT_BOX_PLOTS';
      jobId: number;
      points: Array<{ id: string; px: number; py: number }>;
      orientation: 'y' | 'x';
    }
  | {
      type: 'CALIBRATE_COLORBAR';
      jobId: number;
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
    }
  | {
      type: 'SAMPLE_HEATMAP_GRID';
      jobId: number;
      axisSystem: AxisSystem;
      colorbar: ColorbarCalibration;
      nx: number;
      ny: number;
      xMin: number;
      xMax: number;
      yMin: number;
      yMax: number;
    }
  | {
      type: 'SAMPLE_HEATMAP_LINE';
      jobId: number;
      axisSystem: AxisSystem;
      colorbar: ColorbarCalibration;
      startPx: PixelPoint;
      endPx: PixelPoint;
      numSamples: number;
    }
  | {
      type: 'RUN_INK_CHECK';
      jobId: number;
      points: Array<{ id: string; px: number; py: number }>;
      colorFilter: ColorFilterConfig;
      plotBox?: RectPx;
    }
  | {
      type: 'MAGIC_WAND_MASK';
      jobId: number;
      seed: PixelPoint;
      toleranceDeltaE: number;
      mode: 'add' | 'subtract';
    }
  | {
      type: 'CLASSIFY_INK';
      jobId: number;
      clickPx: PixelPoint;
      colorFilter?: ColorFilterConfig;
    }
  | {
      type: 'OCR_AUTO_CALIBRATE';
      jobId: number;
      panelIndex?: number;
    };

export type CVWorkerResponse =
  | {
      type: 'ACK';
      jobId: number;
      durationMs: number;
    }
  | {
      type: 'EXTRACTION_RESULT';
      jobId: number;
      points: ExtractedCandidatePoint[];
      matchedPixelCount: number;
      isPreview: boolean;
      warnings: string[];
      durationMs: number;
    }
  | {
      type: 'GUIDED_TRACE_RESULT';
      jobId: number;
      result: GuidedTraceResult;
      durationMs: number;
    }
  | {
      type: 'PALETTE_RESULT';
      jobId: number;
      swatches: PaletteSwatch[];
      backgroundRgb: RgbColor;
      durationMs: number;
    }
  | {
      type: 'PLOT_BOX_RESULT';
      jobId: number;
      detected: DetectedPlotBox | null;
      durationMs: number;
    }
  | {
      type: 'GRID_REMOVAL_RESULT';
      jobId: number;
      result: GridRemovalResult;
      durationMs: number;
    }
  | {
      type: 'SNAP_MARKER_RESULT';
      jobId: number;
      snapped: PixelPoint | null;
      featureKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';
      confidence: number;
      durationMs: number;
    }
  | {
      type: 'ERROR_BARS_RESULT';
      jobId: number;
      items: ErrorBarDetectionItem[];
      durationMs: number;
    }
  | {
      type: 'BOX_PLOTS_RESULT';
      jobId: number;
      items: Array<{ pointId: string; boxPlot: BoxPlotGeometry | null }>;
      durationMs: number;
    }
  | {
      type: 'COLORBAR_RESULT';
      jobId: number;
      colorbar: ColorbarCalibration;
      durationMs: number;
    }
  | {
      type: 'HEATMAP_GRID_RESULT';
      jobId: number;
      grid: HeatmapSampleGrid;
      durationMs: number;
    }
  | {
      type: 'HEATMAP_LINE_RESULT';
      jobId: number;
      profile: HeatmapLineProfile;
      durationMs: number;
    }
  | {
      type: 'INK_CHECK_RESULT';
      jobId: number;
      report: InkCheckReport;
      durationMs: number;
    }
  | {
      type: 'MAGIC_WAND_RESULT';
      jobId: number;
      /** Updated mask buffer transferred back */
      maskBuffer: ArrayBuffer;
      affectedPixels: number;
      durationMs: number;
    }
  | {
      type: 'CLASSIFY_INK_RESULT';
      jobId: number;
      result: InkClassificationResult;
      durationMs: number;
    }
  | {
      type: 'OCR_AUTO_CALIBRATE_RESULT';
      jobId: number;
      result: AutoCalibrateResult;
      durationMs: number;
    }
  | {
      type: 'ERROR';
      jobId: number;
      message: string;
    };
