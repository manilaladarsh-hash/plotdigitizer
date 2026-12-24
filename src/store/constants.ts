import type {
  AxisScaleConfig,
  AxisSystem,
  CalibrationPin,
  CalibrationPinRole,
  ColorbarScaleType,
  Dataset,
  ExtractionParams,
  ImageEditState,
  LineDashStyle,
  MarkerShape,
  MeasurementKind,
  PixelPoint,
  PlotType,
  ProjectDocument,
} from '../types/domain.ts';

export type StudioTool =
  | 'pan'
  | 'calibrate'
  | 'colorbar'
  | 'manual-point'
  | 'erase-points'
  | 'mask-box'
  | 'mask-brush'
  | 'mask-lasso'
  | 'mask-wand'
  | 'mask-eraser'
  | 'guided-trace'
  | 'error-bars'
  | 'measure'
  | 'heatmap-line'
  | 'template-box'
  | 'eyedropper';

export type InspectorTab =
  | 'calibrate'
  | 'extract'
  | 'heatmap'
  | 'datasets'
  | 'measure';

export type StudioModal =
  | 'export'
  | 'pdf'
  | 'shortcuts'
  | 'imageEdits'
  | 'samples'
  | 'importData'
  | null;

export interface SeriesStylePreset {
  color: string;
  markerShape: MarkerShape;
  lineDash: LineDashStyle;
  label: string;
}

/** WCAG-audited Okabe-Ito + Paul Tol Bright/Muted (all >= 3.27:1 on Optical Plate, color + shape + dash redundancy) */
export const SERIES_PALETTE: SeriesStylePreset[] = [
  { color: '#0072B2', markerShape: 'circle', lineDash: 'solid', label: 'Okabe-Ito blue' },
  { color: '#D55E00', markerShape: 'square', lineDash: 'dashed', label: 'Vermilion' },
  { color: '#009E73', markerShape: 'triangle', lineDash: 'dash-dot', label: 'Bluish green' },
  { color: '#AA3377', markerShape: 'diamond', lineDash: 'dotted', label: 'Paul Tol magenta' },
  { color: '#14191D', markerShape: 'cross', lineDash: 'solid', label: 'Carbon graphite' },
  { color: '#332288', markerShape: 'plus', lineDash: 'dashed', label: 'Indigo' },
  { color: '#882255', markerShape: 'triangle-down', lineDash: 'dash-dot', label: 'Wine' },
  { color: '#117733', markerShape: 'star', lineDash: 'dotted', label: 'Forest green' },
];

export interface PinTemplateSpec {
  role: CalibrationPinRole;
  shortLabel: string;
  description: string;
  defaultValX?: number;
  defaultValY?: number;
}

export interface PlotTypeMeta {
  value: PlotType;
  label: string;
  summary: string;
  minPins: number;
  pinSpecs: PinTemplateSpec[];
}

export const PLOT_TYPE_LIST: PlotTypeMeta[] = [
  {
    value: 'xy',
    label: '2D XY plot',
    summary: 'Cartesian axes with linear, log, symlog, date, broken axes, and homography deskew.',
    minPins: 4,
    pinSpecs: [
      { role: 'x1', shortLabel: 'X1', description: 'First point on X axis', defaultValX: 0 },
      { role: 'x2', shortLabel: 'X2', description: 'Second point on X axis', defaultValX: 10 },
      { role: 'y1', shortLabel: 'Y1', description: 'First point on Y axis', defaultValY: 0 },
      { role: 'y2', shortLabel: 'Y2', description: 'Second point on Y axis', defaultValY: 10 },
    ],
  },
  {
    value: 'heatmap',
    label: '2D heatmap / colorbar',
    summary: 'Spatial XY calibration paired with a calibrated perceptual colorbar lookup table.',
    minPins: 4,
    pinSpecs: [
      { role: 'x1', shortLabel: 'X1', description: 'First point on X axis', defaultValX: 0 },
      { role: 'x2', shortLabel: 'X2', description: 'Second point on X axis', defaultValX: 10 },
      { role: 'y1', shortLabel: 'Y1', description: 'First point on Y axis', defaultValY: 0 },
      { role: 'y2', shortLabel: 'Y2', description: 'Second point on Y axis', defaultValY: 10 },
    ],
  },
  {
    value: 'bar',
    label: 'Bar / histogram',
    summary: 'Single value axis with non-zero baseline audit and grouped bar support.',
    minPins: 2,
    pinSpecs: [
      { role: 'barBase', shortLabel: 'Base', description: 'Baseline reference point', defaultValY: 0 },
      { role: 'barTop', shortLabel: 'Top', description: 'Known value reference point', defaultValY: 100 },
    ],
  },
  {
    value: 'polar',
    label: 'Polar diagram',
    summary: 'Origin plus two radial/angular reference points with dual-angle validation.',
    minPins: 3,
    pinSpecs: [
      { role: 'polarOrigin', shortLabel: 'Origin', description: 'Center origin (r = 0)', defaultValX: 0, defaultValY: 0 },
      { role: 'polarP1', shortLabel: 'P1', description: 'First radial/angle reference', defaultValX: 1, defaultValY: 0 },
      { role: 'polarP2', shortLabel: 'P2', description: 'Second radial/angle reference', defaultValX: 1, defaultValY: 90 },
    ],
  },
  {
    value: 'ternary',
    label: 'Ternary diagram',
    summary: 'Exact 3-vertex barycentric solver supporting non-equilateral triangles.',
    minPins: 3,
    pinSpecs: [
      { role: 'ternaryA', shortLabel: 'A', description: 'Vertex A (100% component A)' },
      { role: 'ternaryB', shortLabel: 'B', description: 'Vertex B (100% component B)' },
      { role: 'ternaryC', shortLabel: 'C', description: 'Vertex C (100% component C)' },
    ],
  },
  {
    value: 'map',
    label: 'Map / scale bar',
    summary: 'Scale bar calibration for physical distances, polylines, and unsigned areas.',
    minPins: 2,
    pinSpecs: [
      { role: 'mapA', shortLabel: 'S1', description: 'Scale bar start endpoint' },
      { role: 'mapB', shortLabel: 'S2', description: 'Scale bar end endpoint' },
    ],
  },
  {
    value: 'image',
    label: 'Image pixel space',
    summary: 'Direct pixel coordinate metrology without axis rescaling.',
    minPins: 0,
    pinSpecs: [],
  },
  {
    value: 'pie',
    label: 'Pie / donut chart',
    summary: 'Elliptical and donut wedge calibration returning angle and percentage.',
    minPins: 2,
    pinSpecs: [
      { role: 'pieCenter', shortLabel: 'Center', description: 'Pie chart center' },
      { role: 'pieStart', shortLabel: 'Start', description: 'Zero-degree perimeter reference' },
    ],
  },
  {
    value: 'radar',
    label: 'Radar / spider chart',
    summary: 'Multi-spoke radial axis calibration with optional per-spoke limits.',
    minPins: 2,
    pinSpecs: [
      { role: 'radarCenter', shortLabel: 'Center', description: 'Radar center (minimum value)' },
      { role: 'radarTip', shortLabel: 'Spoke 1', description: 'Tip of spoke 1 (maximum value)' },
    ],
  },
  {
    value: 'circular-chart',
    label: 'Circular chart recorder',
    summary: 'Curved pen-arm arc and outer rim calibration for time-series chart disks.',
    minPins: 5,
    pinSpecs: [
      { role: 'circularPen0', shortLabel: 'Pen 0', description: 'Pen arc inner point' },
      { role: 'circularPen1', shortLabel: 'Pen 1', description: 'Pen arc mid point' },
      { role: 'circularPen2', shortLabel: 'Pen 2', description: 'Pen arc outer rim point' },
      { role: 'circularRim1', shortLabel: 'Rim 1', description: 'Second outer rim point' },
      { role: 'circularRim2', shortLabel: 'Rim 2', description: 'Third outer rim point' },
    ],
  },
];

export const HOMOGRAPHY_CORNER_SPECS: PinTemplateSpec[] = [
  { role: 'corner', shortLabel: 'C1', description: 'Bottom-left known (X, Y) corner', defaultValX: 0, defaultValY: 0 },
  { role: 'corner', shortLabel: 'C2', description: 'Bottom-right known (X, Y) corner', defaultValX: 10, defaultValY: 0 },
  { role: 'corner', shortLabel: 'C3', description: 'Top-right known (X, Y) corner', defaultValX: 10, defaultValY: 10 },
  { role: 'corner', shortLabel: 'C4', description: 'Top-left known (X, Y) corner', defaultValX: 0, defaultValY: 10 },
];

export function getPlotTypeMeta(plotType: PlotType): PlotTypeMeta {
  return PLOT_TYPE_LIST.find((m) => m.value === plotType) ?? PLOT_TYPE_LIST[0]!;
}

export function getPinShortLabel(pin: CalibrationPin, index: number): string {
  switch (pin.role) {
    case 'x1':
      return 'X1';
    case 'x2':
      return 'X2';
    case 'y1':
      return 'Y1';
    case 'y2':
      return 'Y2';
    case 'corner':
      return `C${index + 1}`;
    case 'barBase':
      return 'Base';
    case 'barTop':
      return 'Top';
    case 'polarOrigin':
      return 'O';
    case 'polarP1':
      return 'P1';
    case 'polarP2':
      return 'P2';
    case 'ternaryA':
      return 'A';
    case 'ternaryB':
      return 'B';
    case 'ternaryC':
      return 'C';
    case 'mapA':
      return 'S1';
    case 'mapB':
      return 'S2';
    case 'pieCenter':
      return 'Center';
    case 'pieStart':
      return 'Start';
    case 'radarCenter':
      return 'Center';
    case 'radarTip':
      return 'Spoke 1';
    case 'circularPen0':
      return 'Pen 0';
    case 'circularPen1':
      return 'Pen 1';
    case 'circularPen2':
      return 'Pen 2';
    case 'circularRim1':
      return 'Rim 1';
    case 'circularRim2':
      return 'Rim 2';
  }
}

export const DEFAULT_IMAGE_EDITS: ImageEditState = {
  rotationDeg: 0,
  fineRotationDeg: 0,
  flipH: false,
  flipV: false,
  brightness: 0,
  contrast: 0,
  invert: false,
  grayscale: false,
  gridRemoved: false,
};

export const DEFAULT_EXTRACTION_PARAMS: ExtractionParams = {
  algorithm: 'skeleton-ridge',
  colorFilter: {
    mode: 'foreground',
    metric: 'lab76',
    swatches: [{ r: 0, g: 114, b: 178 }],
    threshold: 18,
  },
  dxPx: 8,
  dyPx: 8,
  stepUnit: 'px',
  interpolationMethod: 'pchip',
  minBlobAreaPx: 12,
  maxBlobAreaPx: 2500,
  minCircularity: 0.35,
  templateThreshold: 0.72,
  maxDashGapPx: 14,
  smoothWindow: 0,
  clipToPlotBox: true,
  plotBoxMarginPx: 4,
  detectErrorBars: false,
};

export interface ColorbarDraft {
  start: PixelPoint;
  end: PixelPoint;
  swathWidthPx: number;
  zMin: number;
  zMax: number;
  zCenter?: number;
  scale: ColorbarScaleType;
  linthresh: number;
  colorSpace: 'oklab' | 'lab76';
  label: string;
  unit: string;
  maxDeltaE: number;
}

export const DEFAULT_COLORBAR_DRAFT: ColorbarDraft = {
  start: { px: 680, py: 420 },
  end: { px: 680, py: 80 },
  swathWidthPx: 12,
  zMin: 0,
  zMax: 1,
  scale: 'linear',
  linthresh: 0.05,
  colorSpace: 'oklab',
  label: 'Intensity',
  unit: 'arb. u.',
  maxDeltaE: 14,
};

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createDefaultScale(label: string): AxisScaleConfig {
  return {
    type: 'linear',
    label,
    unit: '',
    logNegative: false,
    linthresh: 1,
    linscale: 1,
    exponent: 2,
    dateFormat: 'yyyy-mm-dd',
  };
}

export function createDefaultAxisSystem(
  plotType: PlotType = 'xy',
  name = 'Primary XY',
  sharedXAxisId?: string,
  imageHeightPx?: number,
): AxisSystem {
  return {
    id: createId('axis'),
    name,
    plotType,
    calibrationModel: 'affine',
    noRotation: false,
    pins: [],
    xScale: createDefaultScale(plotType === 'polar' ? 'Radius' : 'X'),
    yScale: createDefaultScale(plotType === 'polar' ? 'Angle' : 'Y'),
    breaks: { x: [], y: [] },
    sharedXAxisId,
    barOrientation: 'vertical',
    barRotated: false,
    polarDirection: 'ccw',
    polarAngleUnit: 'deg',
    polarRadialScale: 'linear',
    ternaryOrientation: 'ccw',
    ternaryRangeSum: 100,
    mapScaleLength: 100,
    mapUnit: 'um',
    mapOriginLocation: 'bottom-left',
    imageHeightPx,
    pieDirection: 'cw',
    pieEllipse: { ratio: 1, tiltRad: 0, innerFraction: 0 },
    radarSpokes: 6,
    radarDirection: 'cw',
    radarMin: 0,
    radarMax: 100,
    circularChart: {
      startTimeMs: Date.UTC(2026, 0, 1, 0, 0, 0),
      rotationDurationMs: 86_400_000,
      rotationDirection: 'cw',
      rMin: 0,
      rMax: 100,
    },
    quality: {
      isValid: plotType === 'image',
      warnings: plotType === 'image' ? [] : ['Place calibration pins on the figure to lock coordinates.'],
    },
  };
}

export function createDefaultDataset(
  axisSystemId: string,
  index = 0,
  name?: string,
): Dataset {
  const preset = SERIES_PALETTE[index % SERIES_PALETTE.length]!;
  return {
    id: createId('ds'),
    name: name ?? `Series ${index + 1}`,
    axisSystemId,
    color: preset.color,
    markerShape: preset.markerShape,
    lineDash: preset.lineDash,
    visible: true,
    uncertaintyType: 'unspecified',
    points: [],
  };
}

export function createInitialProject(): ProjectDocument {
  const now = new Date().toISOString();
  const axis = createDefaultAxisSystem('xy', 'Primary XY');
  const dataset = createDefaultDataset(axis.id, 0, 'Series 1');
  return {
    schemaVersion: '1.0.0',
    app: 'PlotDigitizer',
    title: 'Untitled digitization',
    createdAtIso: now,
    updatedAtIso: now,
    imageMeta: null,
    imageEdits: { ...DEFAULT_IMAGE_EDITS },
    axisSystems: [axis],
    activeAxisSystemId: axis.id,
    datasets: [dataset],
    activeDatasetId: dataset.id,
    measurements: [],
    extractionParams: structuredClone(DEFAULT_EXTRACTION_PARAMS),
  };
}

export const MEASUREMENT_KIND_OPTIONS: Array<{ value: MeasurementKind; label: string }> = [
  { value: 'distance', label: 'Distance' },
  { value: 'polyline', label: 'Polyline' },
  { value: 'angle', label: 'Angle' },
  { value: 'area', label: 'Area' },
  { value: 'circle', label: 'Circle' },
];
