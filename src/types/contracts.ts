/**
 * PlotDigitizer Frozen Cross-Module Contracts (Phase 2 Step 0)
 * Defines exact exported barrel signatures across the 5 parallel Phase 2 workers:
 *   1. core-calibration -> src/core/calibration/index.ts
 *   2. core-cv          -> src/core/cv/index.ts & src/workers/cvClient.ts
 *   3. core-data        -> src/core/analysis/index.ts, src/core/export/index.ts,
 *                          src/core/io/index.ts, src/samples/index.ts
 *   4. ui-studio        -> src/store/studioStore.ts & src/components/studio/StudioWorkspace.tsx
 *   5. ui-portal        -> src/components/portal/PortalPage.tsx & src/components/common/index.ts
 */

import type {
  AxisScaleConfig,
  AxisSystem,
  CalibratedCoordinate,
  CalibrationQuality,
  ColorFilterConfig,
  ColorbarCalibration,
  ColorbarScaleType,
  CsvExportOptions,
  CurveFitResult,
  Dataset,
  DatasetStats,
  DerivativePoint,
  DigitizedPoint,
  ExtractionParams,
  FitModelType,
  GridLineOverlay,
  HeatmapLineProfile,
  HeatmapSampleGrid,
  ImageEditState,
  IntegrationResult,
  LabColor,
  Matrix3x3,
  MeasurementItem,
  OklabColor,
  PixelPoint,
  PlotType,
  ProjectDocument,
  RectPx,
  RgbColor,
  SourceImageMeta,
  WpdProjectJson,
} from './domain.ts';
import type {
  AutoCalibrateResult,
  AxisOcrAxisFit,
  DetectedPlotBox,
  ErrorBarDetectionItem,
  ExtractedCandidatePoint,
  GridRemovalResult,
  GuidedTraceResult,
  InkCheckReport,
  InkClassificationResult,
  PaletteSwatch,
} from './worker.ts';

/* ============================================================================
 * 1. core-calibration (src/core/calibration/index.ts)
 * ============================================================================ */

export interface CalibrationBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface CalibrationModuleContract {
  /** Scale bijections (linear, pos/neg log10, ln, log2, symlog, date, reciprocal, power) */
  forwardScale(value: number, config: AxisScaleConfig): number;
  inverseScale(scaled: number, config: AxisScaleConfig): number;
  parseAxisInput(raw: string, config: AxisScaleConfig): number | null;
  formatAxisValue(value: number, config: AxisScaleConfig, precision?: number): string;

  /** Solve calibration parameters (populates homography/quality on returned AxisSystem) */
  solveAxisSystem(
    axis: AxisSystem,
    allAxes?: AxisSystem[],
  ): AxisSystem;

  /** Universal bi-directional transforms for ALL 10 plot types (zero unimplemented stubs!) */
  pixelToData(
    axis: AxisSystem,
    px: number,
    py: number,
    allAxes?: AxisSystem[],
  ): CalibratedCoordinate | null;

  dataToPixel(
    axis: AxisSystem,
    x: number,
    y: number,
    z?: number,
    allAxes?: AxisSystem[],
  ): PixelPoint | null;

  /** Returns calibrated data-space bounds (preserving negative log signs!) */
  getAxisBounds(axis: AxisSystem, allAxes?: AxisSystem[]): CalibrationBounds | null;

  /** Generates warped/calibrated major & minor coordinate grid polylines in pixel space */
  generateGridOverlay(
    axis: AxisSystem,
    imageWidth: number,
    imageHeight: number,
    allAxes?: AxisSystem[],
  ): GridLineOverlay[];

  /** Direct 8-DOF Normalized DLT + optional LM refinement homography */
  solveHomography(
    srcPoints: PixelPoint[],
    dstPoints: Array<{ x: number; y: number }>,
  ): { H: Matrix3x3; Hinv: Matrix3x3; rmsPixelError: number } | null;

  /** Recalculate all digitized points in a dataset when axis calibration changes */
  recalibrateDataset(
    dataset: Dataset,
    axis: AxisSystem,
    allAxes?: AxisSystem[],
  ): Dataset;

  /** Compute positive geometric measurement (distance, polyline, angle, unsigned area, circle) */
  computeMeasurement(
    item: Omit<MeasurementItem, 'pixelValue' | 'calibratedValue' | 'perimeterPx' | 'calibratedPerimeter'>,
    axis: AxisSystem,
    allAxes?: AxisSystem[],
  ): MeasurementItem;

  /** Compute calibration diagnostics & warnings */
  evaluateCalibrationQuality(axis: AxisSystem, allAxes?: AxisSystem[]): CalibrationQuality;
}

/* ============================================================================
 * 2. core-cv & Web Worker Client (src/core/cv/index.ts, src/workers/cvClient.ts)
 * ============================================================================ */

export interface CVModuleContract {
  rgbToLab(rgb: RgbColor): LabColor;
  rgbToOklab(rgb: RgbColor): OklabColor;
  deltaE76(a: LabColor, b: LabColor): number;
  deltaE2000(a: LabColor, b: LabColor): number;
  deltaOklab(a: OklabColor, b: OklabColor): number;
  colorDistance(pixel: RgbColor, target: RgbColor, metric: ColorFilterConfig['metric']): number;

  /** Pure Uint8Array union/subtract mask helpers (zero XOR holes) */
  createMask(width: number, height: number): Uint8Array;
  applyBoxMask(mask: Uint8Array, width: number, height: number, rect: RectPx, erase?: boolean): void;
  applyBrushMask(
    mask: Uint8Array,
    width: number,
    height: number,
    from: PixelPoint,
    to: PixelPoint,
    radiusPx: number,
    erase?: boolean,
  ): void;
  applyPolygonMask(
    mask: Uint8Array,
    width: number,
    height: number,
    polygon: PixelPoint[],
    erase?: boolean,
  ): void;
  invertMask(mask: Uint8Array): void;
  encodeMaskRle(mask: Uint8Array): Array<[number, number]>;
  decodeMaskRle(rle: Array<[number, number]>, width: number, height: number): Uint8Array;

  /** Synchronous core routines (invoked inside cvWorker & Vitest unit tests) */
  runExtractionSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    mask: Uint8Array | null,
    params: ExtractionParams,
    axisSystem: AxisSystem,
    plotBoxPolygon?: PixelPoint[],
  ): { points: ExtractedCandidatePoint[]; matchedPixelCount: number; warnings: string[] };

  extractPaletteSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    mask?: Uint8Array | null,
    maxColors?: number,
  ): { swatches: PaletteSwatch[]; backgroundRgb: RgbColor };

  detectPlotBoxSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
  ): DetectedPlotBox | null;

  detectPlotPanelsSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
  ): DetectedPlotBox[];

  ocrAxisTicksSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    plotBox: DetectedPlotBox,
  ): { xFit: AxisOcrAxisFit | null; yFit: AxisOcrAxisFit | null; summary: string };

  snapMarkerSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    cursor: PixelPoint,
    radiusPx: number,
    colorFilter?: ColorFilterConfig,
  ): { snapped: PixelPoint | null; featureKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none'; confidence: number };

  guidedTraceSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    waypoints: PixelPoint[],
    targetColor: RgbColor,
    bgColor: RgbColor,
    stepPx: number,
    searchRadiusPx?: number,
  ): GuidedTraceResult;

  detectErrorBarsSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    points: Array<{ id: string; px: number; py: number }>,
    markerRadiusPx: number,
    maxWhiskerPx: number,
    detectHorizontal?: boolean,
  ): ErrorBarDetectionItem[];

  calibrateColorbarSync(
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
  ): ColorbarCalibration;

  lookupColorbarValue(
    rgb: RgbColor,
    colorbar: ColorbarCalibration,
  ): { z: number | null; deltaE: number; outOfGamut: boolean };

  sampleHeatmapGridSync(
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
  ): HeatmapSampleGrid;

  sampleHeatmapLineSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    axisSystem: AxisSystem,
    colorbar: ColorbarCalibration,
    startPx: PixelPoint,
    endPx: PixelPoint,
    numSamples: number,
  ): HeatmapLineProfile;

  removeGridSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    maxTiltDeg?: number,
    plotBox?: RectPx,
  ): GridRemovalResult;

  runInkCheckSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    points: Array<{ id: string; px: number; py: number }>,
    colorFilter: ColorFilterConfig,
    plotBox?: RectPx,
  ): InkCheckReport;

  classifyInkAtPointSync(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    clickPx: PixelPoint,
    colorFilter?: ColorFilterConfig,
  ): InkClassificationResult;
}

export interface CVWorkerClientContract {
  setImage(imageData: ImageData): Promise<void>;
  updateMask(mask: Uint8Array): Promise<void>;
  clearMask(): Promise<void>;
  runExtraction(
    params: ExtractionParams,
    axisSystem: AxisSystem,
    options?: { plotBoxPolygon?: PixelPoint[]; isPreview?: boolean },
  ): Promise<{ points: ExtractedCandidatePoint[]; matchedPixelCount: number; warnings: string[]; durationMs: number }>;
  guidedTrace(
    waypoints: PixelPoint[],
    targetColor: RgbColor,
    bgColor: RgbColor,
    stepPx: number,
  ): Promise<GuidedTraceResult>;
  extractPalette(maxColors?: number, useMask?: boolean): Promise<{ swatches: PaletteSwatch[]; backgroundRgb: RgbColor }>;
  detectPlotBox(): Promise<DetectedPlotBox | null>;
  removeGrid(maxTiltDeg?: number, plotBox?: RectPx): Promise<GridRemovalResult>;
  snapMarker(cursor: PixelPoint, radiusPx: number, colorFilter?: ColorFilterConfig): Promise<{
    snapped: PixelPoint | null;
    featureKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';
    confidence: number;
  }>;
  detectErrorBars(
    points: Array<{ id: string; px: number; py: number }>,
    markerRadiusPx: number,
    maxWhiskerPx: number,
    detectHorizontal?: boolean,
  ): Promise<ErrorBarDetectionItem[]>;
  calibrateColorbar(config: Parameters<CVModuleContract['calibrateColorbarSync']>[3]): Promise<ColorbarCalibration>;
  sampleHeatmapGrid(
    axisSystem: AxisSystem,
    colorbar: ColorbarCalibration,
    nx: number,
    ny: number,
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
  ): Promise<HeatmapSampleGrid>;
  sampleHeatmapLine(
    axisSystem: AxisSystem,
    colorbar: ColorbarCalibration,
    startPx: PixelPoint,
    endPx: PixelPoint,
    numSamples: number,
  ): Promise<HeatmapLineProfile>;
  magicWandMask(
    seed: PixelPoint,
    toleranceDeltaE: number,
    mode: 'add' | 'subtract',
  ): Promise<{ mask: Uint8Array; affectedPixels: number }>;
  runInkCheck(
    points: Array<{ id: string; px: number; py: number }>,
    colorFilter: ColorFilterConfig,
    plotBox?: RectPx,
  ): Promise<InkCheckReport>;
  classifyInkAtPoint(
    clickPx: PixelPoint,
    colorFilter?: ColorFilterConfig,
  ): Promise<InkClassificationResult>;
  autoCalibrateWithOcr(panelIndex?: number): Promise<AutoCalibrateResult>;
  dispose(): void;
}

/* ============================================================================
 * 3. core-data (analysis, export, io, samples)
 * ============================================================================ */

export interface AnalysisModuleContract {
  computeDatasetStats(points: DigitizedPoint[]): DatasetStats;
  fitCurve(
    points: DigitizedPoint[],
    model: FitModelType,
    options?: {
      degree?: number;
      sampleCount?: number;
      weighted?: boolean;
      customFormula?: string;
    },
  ): CurveFitResult;
  integrateDataset(points: DigitizedPoint[]): IntegrationResult;
  differentiateDataset(
    points: DigitizedPoint[],
    options?: { method?: 'central' | 'savitzky-golay'; windowSize?: 5 | 7 | 9 | 11 },
  ): DerivativePoint[];
  interpolateCurve(
    points: Array<{ x: number; y: number }>,
    queryX: number[],
    method: 'pchip' | 'cubic-spline' | 'linear',
  ): Array<{ x: number; y: number }>;
}

export interface ExportModuleContract {
  exportCsv(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
    options?: CsvExportOptions,
  ): string;
  exportTsv(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
    options?: CsvExportOptions,
  ): string;
  exportHeatmapCsv(grid: HeatmapSampleGrid, format: 'matrix' | 'long'): string;
  exportXlsx(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
    heatmapGrid?: HeatmapSampleGrid | null,
  ): Promise<Uint8Array>;
  exportMatBinary(datasets: Dataset[], axisSystems: AxisSystem[]): Uint8Array;
  generatePythonMatplotlib(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
    fits?: Record<string, CurveFitResult>,
  ): string;
  generateMatlabScript(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
    fits?: Record<string, CurveFitResult>,
  ): string;
  generateRScript(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
  ): string;
  generateLatexPgfplots(
    datasets: Dataset[],
    axisSystems: AxisSystem[],
  ): string;
  generateOriginAscii(datasets: Dataset[], axisSystems: AxisSystem[]): string;
  serializeProjectJson(project: ProjectDocument): string;
  deserializeProjectJson(raw: string): ProjectDocument;
  exportWpdJson(project: ProjectDocument): WpdProjectJson;
  importWpdJson(raw: unknown): ProjectDocument;
  exportWpdTarArchive(
    project: ProjectDocument,
    options?: { gzip?: boolean },
  ): Promise<Uint8Array>;
  importWpdTarArchive(bytes: Uint8Array): Promise<ProjectDocument>;
}

export interface LoadedImagePayload {
  dataUrl: string;
  imageData: ImageData;
  meta: SourceImageMeta;
}

export interface PdfDocumentHandle {
  pageCount: number;
  fileName: string;
  renderPageThumbnail(pageNumber: number, maxWidthPx?: number): Promise<string>;
  renderPageForCrop(pageNumber: number, dpi: 150 | 300 | 600): Promise<{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
  }>;
  cropRenderedPage(
    pageCanvas: HTMLCanvasElement,
    cropRect: RectPx,
    pageNumber: number,
    dpi: 150 | 300 | 600,
  ): LoadedImagePayload;
  dispose(): Promise<void>;
}

export interface IOModuleContract {
  loadImageFromFile(file: File): Promise<LoadedImagePayload>;
  loadImageFromDataUrl(dataUrl: string, name?: string): Promise<LoadedImagePayload>;
  loadImageFromClipboard(event: ClipboardEvent): Promise<LoadedImagePayload | null>;
  openPdfFile(file: File): Promise<PdfDocumentHandle>;
  applyImageEditsToCanvas(
    source: HTMLImageElement | HTMLCanvasElement,
    edits: ImageEditState,
  ): { canvas: HTMLCanvasElement; imageData: ImageData };
}

export type SampleId =
  | 'xy-multicurve'
  | 'loglog-errorbars'
  | 'skewed-photo'
  | 'heatmap-spectroscopy'
  | 'grouped-bars'
  | 'polar-pattern'
  | 'ternary-phase'
  | 'dual-panel-inset';

export interface SamplePlotDefinition {
  id: SampleId;
  title: string;
  summary: string;
  plotType: PlotType;
  width: number;
  height: number;
  /** Pre-populated suggested calibration pins and ground-truth reference series */
  suggestedAxisSystem: AxisSystem;
  groundTruthSeries: Array<{
    name: string;
    color: string;
    points: Array<{ x: number; y: number; z?: number; yErrPlus?: number; yErrMinus?: number }>;
  }>;
}

export interface SamplesModuleContract {
  SAMPLE_CATALOG: SamplePlotDefinition[];
  generateSampleImage(sampleId: SampleId): {
    definition: SamplePlotDefinition;
    dataUrl: string;
    imageData: ImageData;
  };
}
