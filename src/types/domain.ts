/**
 * PlotDigitizer Frozen Core Domain Schema (Phase 2 Step 0)
 * Covers all 10 plot calibration modes (full WPD v5.5.1 parity + 2D Heatmap & Homography),
 * non-destructive image edits, perceptual CV extraction, statistical analysis, and WPD [4,2] interop.
 */

export type ThemeMode = 'light' | 'dark';

export type PlotType =
  | 'xy'
  | 'bar'
  | 'polar'
  | 'ternary'
  | 'map'
  | 'image'
  | 'pie'
  | 'radar'
  | 'circular-chart'
  | 'heatmap';

export type AxisScaleType =
  | 'linear'
  | 'log10'
  | 'ln'
  | 'log2'
  | 'symlog'
  | 'date'
  | 'reciprocal'
  | 'power';

export type CalibrationModel = 'affine' | 'homography';

export type MarkerShape =
  | 'circle'
  | 'square'
  | 'triangle'
  | 'diamond'
  | 'cross'
  | 'plus'
  | 'triangle-down'
  | 'star';

export type LineDashStyle = 'solid' | 'dashed' | 'dash-dot' | 'dotted';

export interface PixelPoint {
  px: number;
  py: number;
}

export interface RectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface LabColor {
  L: number;
  a: number;
  b: number;
}

export interface OklabColor {
  L: number;
  a: number;
  b: number;
}

export interface AxisScaleConfig {
  type: AxisScaleType;
  label: string;
  unit?: string;
  /** Strictly negative log axis support (e.g., [-1000, -1]) */
  logNegative?: boolean;
  /** SymLog linear zone threshold (|v| <= linthresh is linear) */
  linthresh?: number;
  /** SymLog linear compression factor */
  linscale?: number;
  /** Power scale exponent p in sgn(v) * |v|^p */
  exponent?: number;
  /** Date formatting pattern (e.g., 'yyyy-mm-dd' or 'yyyy-mm-dd hh:ii:ss') */
  dateFormat?: string;
}

/** Piecewise broken-axis segment on XY axes (WPD v5.5.1 parity) */
export interface AxisBreakSegment {
  id: string;
  p1: PixelPoint;
  p2: PixelPoint;
  v1: number;
  v2: number;
  rawV1?: string;
  rawV2?: string;
}

export type CalibrationPinRole =
  | 'x1'
  | 'x2'
  | 'y1'
  | 'y2'
  | 'corner'
  | 'barBase'
  | 'barTop'
  | 'polarOrigin'
  | 'polarP1'
  | 'polarP2'
  | 'ternaryA'
  | 'ternaryB'
  | 'ternaryC'
  | 'mapA'
  | 'mapB'
  | 'pieCenter'
  | 'pieStart'
  | 'radarCenter'
  | 'radarTip'
  | 'circularPen0'
  | 'circularPen1'
  | 'circularPen2'
  | 'circularRim1'
  | 'circularRim2';

export interface CalibrationPin {
  id: string;
  role: CalibrationPinRole;
  px: number;
  py: number;
  /** Primary numeric data coordinate (epoch ms for dates) */
  valX?: number;
  /** Secondary numeric data coordinate (Y for corners/polar theta/circular value) */
  valY?: number;
  /** Optional third coordinate */
  valZ?: number;
  rawInputX?: string;
  rawInputY?: string;
}

/** Row-major 3x3 matrix */
export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export interface CalibrationQuality {
  isValid: boolean;
  orthogonalityErrorDeg?: number;
  perspectiveKeystone?: number;
  rmsPixelError?: number;
  rmsRelativeError?: number;
  conditionNumber?: number;
  warnings: string[];
}

export type ColorbarScaleType = 'linear' | 'log10' | 'symlog' | 'twoSlope';

export interface ColorbarCalibration {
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
  lutOklab: Array<[number, number, number]>;
  lutLab: Array<[number, number, number]>;
  lutRgb: Array<[number, number, number]>;
  isMonotonic: boolean;
  warnings: string[];
}

export interface PieEllipseConfig {
  /** Semi-minor / semi-major ratio (1 = circle) */
  ratio: number;
  /** Major axis tilt in radians */
  tiltRad: number;
  /** Inner donut hole radius fraction [0, 1) */
  innerFraction: number;
}

export interface RadarSpokeRange {
  label?: string;
  min: number;
  max: number;
}

export interface CircularChartConfig {
  startTimeMs: number;
  /** Full 360-deg rotation duration in ms (e.g., 86400000 for 1 day, 604800000 for 1 week) */
  rotationDurationMs: number;
  rotationDirection: 'cw' | 'ccw';
  rMin: number;
  rMax: number;
  /** Optional pen arc center override; auto-computed from circularPen0..2 */
  penSide?: 1 | -1;
}

export interface AxisSystem {
  id: string;
  name: string;
  plotType: PlotType;
  calibrationModel: CalibrationModel;
  /** Snap XY axes strictly horizontal/vertical (WPD noRotation parity) */
  noRotation?: boolean;
  pins: CalibrationPin[];
  xScale: AxisScaleConfig;
  yScale: AxisScaleConfig;
  /** Piecewise broken-axis segments (XY) */
  breaks?: {
    x: AxisBreakSegment[];
    y: AxisBreakSegment[];
  };
  /** Dual-Y reference to inherit X pins from another AxisSystem */
  sharedXAxisId?: string;
  /** Bar-specific options */
  barOrientation?: 'vertical' | 'horizontal';
  barRotated?: boolean;
  /** Polar-specific options */
  polarDirection?: 'ccw' | 'cw';
  polarAngleUnit?: 'deg' | 'rad';
  polarRadialScale?: 'linear' | 'log10';
  /** Ternary-specific options */
  ternaryOrientation?: 'ccw' | 'cw';
  ternaryRangeSum?: 1 | 100;
  /** Map-specific options */
  mapScaleLength?: number;
  mapUnit?: string;
  mapOriginLocation?: 'top-left' | 'bottom-left';
  imageHeightPx?: number;
  /** Pie/Donut-specific options */
  pieDirection?: 'cw' | 'ccw';
  pieEllipse?: PieEllipseConfig;
  /** Radar-specific options */
  radarSpokes?: number;
  radarDirection?: 'cw' | 'ccw';
  radarMin?: number;
  radarMax?: number;
  radarSpokeRanges?: RadarSpokeRange[];
  /** Circular chart recorder options */
  circularChart?: CircularChartConfig;
  /** Heatmap colorbar calibration */
  colorbar?: ColorbarCalibration;
  /** Cached projective transform matrices (when calibrationModel === 'homography') */
  homography?: Matrix3x3;
  inverseHomography?: Matrix3x3;
  quality: CalibrationQuality;
}

export interface GridLineOverlay {
  kind: 'major' | 'minor';
  axis: 'x' | 'y' | 'radial' | 'angular' | 'ternary' | 'spoke';
  value: number;
  label?: string;
  polyline: PixelPoint[];
}

export interface CalibratedCoordinate {
  x: number;
  y: number;
  /** Optional 3rd coordinate (Ternary C, Heatmap Z, or Pie percent) */
  z?: number | null;
  /** Formatted live string for the optical loupe */
  formatted: string;
  /** Domain or out-of-simplex warning if applicable */
  warning?: string;
}

export type UncertaintyType =
  | 'unspecified'
  | 'sd'
  | 'se'
  | 'ci95'
  | 'measurement';

export type PointOrigin =
  | 'manual'
  | 'auto'
  | 'interpolated'
  | 'guided-trace'
  | 'heatmap-slice'
  | 'imported';

export interface BoxPlotGeometry {
  orientation: 'y' | 'x';
  q1Px: PixelPoint;
  medianPx: PixelPoint;
  q3Px: PixelPoint;
  whiskerLowPx?: PixelPoint;
  whiskerHighPx?: PixelPoint;
  q1: number;
  median: number;
  q3: number;
  whiskerLow?: number;
  whiskerHigh?: number;
}

export interface DigitizedPoint {
  id: string;
  px: number;
  py: number;
  /** Calibrated coordinates */
  x: number;
  y: number;
  /** Optional 3rd coordinate (Ternary C or Heatmap Z) */
  z?: number | null;
  /** Optional calibrated uncertainties (positive magnitudes) */
  xErrMinus?: number;
  xErrPlus?: number;
  yErrMinus?: number;
  yErrPlus?: number;
  /** Whether an error bar side was mirrored symmetrically as fallback */
  errMirrored?: boolean;
  /** Raw pixel endpoints for interactive error-bar cap dragging */
  errPx?: {
    yTopPy?: number;
    yBottomPy?: number;
    xLeftPx?: number;
    xRightPx?: number;
  };
  /** Optional box-plot data attached to point */
  boxPlot?: BoxPlotGeometry;
  /** Optional point-tuple/group indices for WPD parity */
  tupleIndex?: number;
  groupIndex?: number;
  /** Optional stacked area lower bound or bar base */
  lowerValue?: number;
  /** Optional blob metadata */
  areaPx?: number;
  moment?: number;
  origin: PointOrigin;
  excluded: boolean;
  excludeReason?: string;
  label?: string;
  confidenceDeltaE?: number;
}

export interface Dataset {
  id: string;
  name: string;
  axisSystemId: string;
  color: string;
  markerShape: MarkerShape;
  lineDash: LineDashStyle;
  visible: boolean;
  uncertaintyType: UncertaintyType;
  groupNames?: string[];
  points: DigitizedPoint[];
}

export type MeasurementKind = 'distance' | 'polyline' | 'angle' | 'area' | 'circle';

export interface MeasurementItem {
  id: string;
  axisSystemId: string;
  kind: MeasurementKind;
  label: string;
  vertices: PixelPoint[];
  pixelValue: number;
  calibratedValue?: number;
  perimeterPx?: number;
  calibratedPerimeter?: number;
  unit: string;
}

export type ColorSpaceMetric = 'lab76' | 'ciede2000' | 'oklab' | 'hsv' | 'rgb';

export interface ColorFilterConfig {
  mode: 'foreground' | 'background';
  metric: ColorSpaceMetric;
  swatches: RgbColor[];
  /** Threshold in active metric space (Delta-E 0-100, Oklab 0-100, HSV 0-100, RGB 0-442) */
  threshold: number;
}

export type ExtractionAlgorithm =
  | 'averaging-window'
  | 'x-step'
  | 'y-step'
  | 'x-step-interp'
  | 'custom-independents'
  | 'blob-markers'
  | 'marker-finder'
  | 'template-matcher'
  | 'skeleton-ridge'
  | 'area-fill'
  | 'bar-smart'
  | 'pie-wedges'
  | 'radar-vertices';

export interface ExtractionParams {
  algorithm: ExtractionAlgorithm;
  colorFilter: ColorFilterConfig;
  dxPx: number;
  dyPx: number;
  stepUnit: 'px' | 'data';
  dxData?: number;
  xMinData?: number;
  xMaxData?: number;
  customXValues?: number[];
  interpolationMethod?: 'pchip' | 'cubic-spline' | 'linear';
  minBlobAreaPx: number;
  maxBlobAreaPx: number;
  minCircularity: number;
  templateThreshold: number;
  templateBox?: RectPx;
  maxDashGapPx: number;
  smoothWindow: number;
  clipToPlotBox: boolean;
  plotBoxMarginPx: number;
  detectErrorBars: boolean;
  seedPoint?: PixelPoint;
}

export type FitModelType =
  | 'linear'
  | 'polynomial'
  | 'exponential'
  | 'power'
  | 'gaussian'
  | 'lorentzian'
  | 'pseudo-voigt'
  | 'stretched-exp'
  | 'double-exp'
  | 'damped-sine'
  | 'logistic'
  | 'custom';

export interface FitParameter {
  name: string;
  value: number;
  stdError: number;
}

export interface CurveFitResult {
  model: FitModelType;
  degree?: number;
  customFormula?: string;
  weighted?: boolean;
  equationText: string;
  latexEquation?: string;
  parameters: FitParameter[];
  rSquared: number;
  adjRSquared: number;
  rmse: number;
  aic: number;
  nIncluded: number;
  nExcluded: number;
  converged: boolean;
  iterations: number;
  curvePoints: Array<{ x: number; y: number }>;
  /** Pointwise 95% confidence band around the fitted curve */
  curveBand?: Array<{ x: number; yLow: number; yHigh: number }>;
  residuals: Array<{
    pointId: string;
    x: number;
    yObs: number;
    yFit: number;
    residual: number;
  }>;
}

export interface IntegrationResult {
  trapezoidal: number;
  simpson: number;
  xMin: number;
  xMax: number;
  nIntervals: number;
  cumulative: Array<{ x: number; area: number }>;
}

export interface DerivativePoint {
  x: number;
  y: number;
  dydx: number;
  d2ydx2: number;
}

export interface DatasetStats {
  nTotal: number;
  nIncluded: number;
  nExcluded: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  yMean: number;
  yMedian: number;
  yStdDev: number;
  yIqr: number;
  isMonotonicX: boolean;
}

export interface HeatmapSampleGrid {
  nx: number;
  ny: number;
  xValues: number[];
  yValues: number[];
  /** Row-major ny * nx values (null when out-of-gamut / masked) */
  zValues: Array<number | null>;
  deltaEValues: number[];
  outOfGamutCount: number;
}

export interface HeatmapLineProfile {
  startPx: PixelPoint;
  endPx: PixelPoint;
  samples: Array<{
    t: number;
    distanceData: number;
    px: number;
    py: number;
    x: number;
    y: number;
    z: number | null;
    deltaE: number;
    outOfGamut: boolean;
  }>;
}

/** Non-destructive image edit operations (WPD v5.5.1 parity + provenance) */
export interface ImageEditState {
  rotationDeg: 0 | 90 | 180 | 270;
  /** Optional fine straighten / deskew angle in degrees [-45, 45] */
  fineRotationDeg?: number;
  flipH: boolean;
  flipV: boolean;
  /** Brightness offset in [-100, 100] */
  brightness: number;
  /** Contrast offset in [-100, 100] */
  contrast: number;
  invert: boolean;
  grayscale: boolean;
  gridRemoved: boolean;
  cropRect?: RectPx;
  /** Optional 4-corner perspective pre-deskew quad in original source pixel coordinates */
  perspectiveQuad?: [PixelPoint, PixelPoint, PixelPoint, PixelPoint];
}

export interface SourceImageMeta {
  name: string;
  width: number;
  height: number;
  mimeType: string;
  sha256?: string;
  sourcePdfPage?: number;
  sourcePdfDpi?: number;
  loadedAtIso: string;
}

export interface ProjectDocument {
  schemaVersion: '1.0.0';
  app: 'PlotDigitizer';
  title: string;
  createdAtIso: string;
  updatedAtIso: string;
  imageMeta: SourceImageMeta | null;
  imageEdits: ImageEditState;
  imageDataUrl?: string;
  axisSystems: AxisSystem[];
  activeAxisSystemId: string;
  datasets: Dataset[];
  activeDatasetId: string;
  measurements: MeasurementItem[];
  extractionParams: ExtractionParams;
}

export type ExportFormat =
  | 'csv'
  | 'tsv'
  | 'xlsx'
  | 'mat'
  | 'matlab-script'
  | 'python'
  | 'r'
  | 'latex'
  | 'origin'
  | 'json'
  | 'wpd-json'
  | 'wpd-tar'
  | 'svg';

export type SortOrder = 'raw' | 'x-asc' | 'x-desc' | 'y-asc' | 'y-desc' | 'nearest-neighbor';

export interface CsvExportOptions {
  delimiter?: ',' | '\t' | ';';
  decimalSeparator?: '.' | ',';
  precision?: number;
  includeExcluded?: boolean;
  includeMetadataComments?: boolean;
  includeUncertainty?: boolean;
  sanitizeFormulas?: boolean;
  sortOrder?: SortOrder;
}

/** Exact WebPlotDigitizer v5.5.1 / v4.2 project JSON interop schema */
export interface WpdProjectJson {
  version: [number, number];
  axesColl: Array<{
    name: string;
    type:
      | 'XYAxes'
      | 'BarAxes'
      | 'PolarAxes'
      | 'TernaryAxes'
      | 'MapAxes'
      | 'ImageAxes'
      | 'CircularChartRecorderAxes'
      | 'PieAxes'
      | 'RadarAxes';
    isLogX?: boolean;
    isLogY?: boolean;
    noRotation?: boolean;
    isLog?: boolean;
    isRotated?: boolean;
    isDegrees?: boolean;
    isClockwise?: boolean;
    isRange100?: boolean;
    isNormalOrientation?: boolean;
    scaleLength?: number;
    unitString?: string;
    originLocation?: 'top-left' | 'bottom-left';
    breaks?: {
      x?: Array<{ p1: { x: number; y: number }; p2: { x: number; y: number }; v1: string; v2: string }>;
      y?: Array<{ p1: { x: number; y: number }; p2: { x: number; y: number }; v1: string; v2: string }>;
    };
    metadata?: Record<string, unknown>;
    calibrationPoints: Array<{
      px: number;
      py: number;
      dx?: string | number | null;
      dy?: string | number | null;
      dz?: string | number | null;
    }>;
  }>;
  datasetColl: Array<{
    name: string;
    axesName: string;
    colorRGB?: [number, number, number, number];
    metadataKeys?: string[];
    groupNames?: string[];
    metadata?: Record<string, unknown>;
    data: Array<{
      x: number;
      y: number;
      value?: number[];
      manual?: boolean;
      interpolated?: boolean;
      tuple?: number;
      group?: number;
      metadata?: Record<string, unknown>;
      errorBars?: {
        x?: Array<{ x: number; y: number; mirrored?: boolean; manual?: boolean }>;
        y?: Array<{ x: number; y: number; mirrored?: boolean; manual?: boolean }>;
      };
      box?: {
        dir: 'x' | 'y';
        edges: Array<{ x: number; y: number }>;
        whiskers?: Array<{ x: number; y: number }>;
        half?: number;
      };
    }>;
    autoDetectionData?: {
      fgColor: [number, number, number];
      bgColor: [number, number, number];
      mask: Array<[number, number]>;
      colorDetectionMode: 'fg' | 'bg';
      colorDistance: number;
      ignoreGrid?: boolean;
      imageWidth: number;
      imageHeight: number;
      algorithm?: Record<string, unknown>;
    } | null;
  }>;
  measurementColl?: Array<{
    type: 'Distance' | 'Angle' | 'Area';
    name: string;
    axesName?: string;
    data: number[][];
  }>;
  misc?: Record<string, unknown>;
}
