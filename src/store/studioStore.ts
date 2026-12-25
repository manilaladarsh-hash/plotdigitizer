import { create } from 'zustand';
import {
  computeDatasetStats,
  detectOutliersMad,
  differentiateDataset,
  fitCurve,
  integrateDataset,
} from '../core/analysis/index.ts';
import {
  computeMeasurement,
  dataToPixel,
  getAxisBounds,
  pixelToData,
  projectDataPoint,
  recalibrateDataset,
  solveAxisSystem,
} from '../core/calibration/index.ts';
import {
  applyBoxMask,
  applyBrushMask,
  applyPolygonMask,
  createMask,
  decodeMaskRle,
  encodeMaskRle,
  invertMask,
  rgbToLab,
} from '../core/cv/index.ts';
import {
  applyImageEditsToCanvas,
  loadImageFromDataUrl,
} from '../core/io/index.ts';
import { generateSampleImage } from '../samples/index.ts';
import type { LoadedImagePayload, SampleId } from '../types/contracts.ts';
import type {
  AxisBreakSegment,
  AxisSystem,
  CalibrationPin,
  ColorbarCalibration,
  CurveFitResult,
  Dataset,
  DatasetStats,
  DerivativePoint,
  DigitizedPoint,
  ExtractionParams,
  FitModelType,
  HeatmapLineProfile,
  HeatmapSampleGrid,
  ImageEditState,
  IntegrationResult,
  MeasurementItem,
  MeasurementKind,
  PixelPoint,
  PlotType,
  PointOrigin,
  ProjectDocument,
  RectPx,
  RgbColor,
  SortOrder,
  ThemeMode,
} from '../types/domain.ts';
import type {
  AutoCalibrateResult,
  DetectedPlotBox,
  ErrorBarDetectionItem,
  ExtractedCandidatePoint,
  GridRemovalResult,
  InkCheckReport,
  PaletteSwatch,
} from '../types/worker.ts';
import {
  createDefaultAxisSystem,
  createDefaultDataset,
  createId,
  createInitialProject,
  DEFAULT_COLORBAR_DRAFT,
  DEFAULT_EXTRACTION_PARAMS,
  DEFAULT_IMAGE_EDITS,
  getPlotTypeMeta,
  HOMOGRAPHY_CORNER_SPECS,
  SERIES_PALETTE,
  type ColorbarDraft,
  type InspectorTab,
  type StudioModal,
  type StudioTool,
} from './constants.ts';

const HISTORY_LIMIT = 60;
const THEME_STORAGE_KEY = 'plotdigitizer-theme';
const AUTOSAVE_STORAGE_KEY = 'pd_autosave_v1';
const AUTOSAVE_IMAGE_STORAGE_KEY = 'pd_autosave_img_v1';
const AUTOSAVE_MAX_IMAGE_CHARS = 2_500_000;

export interface DetectedPlotBoxOffer {
  x1: PixelPoint;
  x2: PixelPoint;
  y1: PixelPoint;
  y2: PixelPoint;
  ocrResult?: AutoCalibrateResult;
  selectedPanelIndex?: number;
  hasConfidentOcr?: boolean;
}

export interface PostCommitBanner {
  datasetName: string;
  count: number;
}

interface SavedSessionPayload {
  savedAtIso: string;
  title: string;
  project: ProjectDocument;
  imageStoredSeparately?: boolean;
  omittedLargeImage?: boolean;
}

export interface HistorySnapshot {
  actionLabel?: string;
  axisSystems: AxisSystem[];
  activeAxisSystemId: string;
  datasets: Dataset[];
  activeDatasetId: string;
  measurements: MeasurementItem[];
  imageEdits: ImageEditState;
  extractionParams: ExtractionParams;
  maskRle: Array<[number, number]> | null;
  maskWidth: number;
  maskHeight: number;
  gridCleanedDataUrl: string | null;
}

export interface ToastNotice {
  text: string;
  tone: 'info' | 'verified' | 'warn' | 'error';
}

export interface StudioState {
  // Theme (synced by App.tsx to document.documentElement.dataset.theme)
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;

  // Core serializable project document
  project: ProjectDocument;

  // Unified Undo / Redo (depth >= 50 covering axes, datasets, masks, measurements, image edits)
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];
  canUndo: boolean;
  canRedo: boolean;
  lastUndoLabel: string | null;
  lastRedoLabel: string | null;
  pushHistorySnapshot: (label?: string) => void;
  undo: () => void;
  redo: () => void;

  // Runtime image / canvas state
  sourceImageElement: HTMLImageElement | null;
  processedCanvas: HTMLCanvasElement | null;
  processedImageData: ImageData | null;
  gridCleanedDataUrl: string | null;
  imageVersion: number;

  // Active workspace tools, viewport & inspector navigation
  activeTool: StudioTool;
  activeInspectorTab: InspectorTab;
  zoom: number;
  panX: number;
  panY: number;
  fitRequestTick: number;
  magneticSnap: boolean;
  extendedCrosshair: boolean;
  showGridOverlay: boolean;
  showVerificationOverlay: boolean;
  showMaskOverlay: boolean;
  loupeZoom: 4 | 8 | 16;
  brushRadiusPx: number;
  wandToleranceDeltaE: number;

  // Selection & live optical telemetry
  cursorPx: PixelPoint | null;
  cursorRgb: RgbColor | null;
  cursorSnapPx: PixelPoint | null;
  lastSnapKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';
  setLastSnapKind: (k: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none') => void;
  selectedPinId: string | null;
  selectedPointId: string | null;
  selectedPointIds: string[];

  // Mask & CV live preview state
  maskBuffer: Uint8Array | null;
  maskVersion: number;
  livePreviewEnabled: boolean;
  previewPoints: ExtractedCandidatePoint[];
  previewMatchedPixels: number;
  previewWarnings: string[];
  previewDurationMs: number | null;
  isCvBusy: boolean;
  cvStatusMessage: string | null;
  autoPalette: PaletteSwatch[];
  detectedBackgroundRgb: RgbColor | null;
  guidedWaypoints: PixelPoint[];
  guidedPreviewPath: PixelPoint[];
  guidedPreviewPoints: PixelPoint[];
  inkCheckReport: InkCheckReport | null;

  // Heatmap & colorbar state
  colorbarDraft: ColorbarDraft;
  heatmapGrid: HeatmapSampleGrid | null;
  heatmapProfile: HeatmapLineProfile | null;
  heatmapLineDraft: {
    start: PixelPoint | null;
    end: PixelPoint | null;
    numSamples: number;
  };

  // Measurements state
  measureKind: MeasurementKind;
  activeMeasureVertices: PixelPoint[];

  // Bottom drawer, curve fitting & calculus state
  drawerOpen: boolean;
  drawerHeightPx: number;
  fitModel: FitModelType;
  fitPolyDegree: number;
  fitWeighted: boolean;
  fitCustomFormula: string;
  showFitBand: boolean;
  showResiduals: boolean;
  activeCurveFit: CurveFitResult | null;
  datasetFits: Record<string, CurveFitResult>;
  activeIntegration: IntegrationResult | null;
  activeDerivative: DerivativePoint[] | null;
  activeStats: DatasetStats | null;

  // Modals & notifications
  activeModal: StudioModal;
  pendingPdfFile: File | null;
  toast: ToastNotice | null;
  quickGuideOpen: boolean;
  setQuickGuideOpen: (v: boolean) => void;
  postCommitBanner: PostCommitBanner | null;
  clearPostCommitBanner: () => void;

  // Smart Assisted Calibration offer (fresh uncalibrated image)
  detectedPlotBoxOffer: DetectedPlotBoxOffer | null;
  setDetectedPlotBoxOffer: (offer: DetectedPlotBoxOffer | null) => void;
  dismissDetectedPlotBoxOffer: () => void;

  // Quota-safe localStorage session recovery
  hasSavedSession: boolean;
  savedSessionTitle: string | null;
  restoreSavedSession: () => Promise<void>;
  dismissSavedSession: () => void;

  // Spatial Canvas UI chrome state (floating inspector, slide-over sheet, command palette, loupe)
  inspectorOpen: boolean;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  dataSheetOpen: boolean;
  setDataSheetOpen: (open: boolean) => void;
  toggleDataSheet: () => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  loupePinned: boolean;
  setLoupePinned: (pinned: boolean) => void;
  toggleLoupePinned: () => void;
  loupeFollowCursor: boolean;
  setLoupeFollowCursor: (v: boolean) => void;
  toggleLoupeFollowCursor: () => void;
  autoErrorBarsOnManual: boolean;
  setAutoErrorBarsOnManual: (v: boolean) => void;

  // Core loading API (contract with ui-portal & App.tsx)
  loadImage: (
    payload: LoadedImagePayload,
    options?: { suggestedAxis?: AxisSystem; title?: string },
  ) => void;
  loadSample: (sampleId: SampleId) => void;
  loadProject: (project: ProjectDocument) => Promise<void>;
  clearImage: () => void;

  // Project & viewport actions
  setProjectTitle: (title: string) => void;
  setActiveTool: (tool: StudioTool) => void;
  setActiveInspectorTab: (tab: InspectorTab) => void;
  setViewport: (zoom: number, panX: number, panY: number) => void;
  requestFitToView: () => void;
  toggleMagneticSnap: () => void;
  toggleExtendedCrosshair: () => void;
  toggleGridOverlay: () => void;
  toggleVerificationOverlay: () => void;
  toggleMaskOverlay: () => void;
  setLoupeZoom: (zoom: 4 | 8 | 16) => void;
  setBrushRadiusPx: (radius: number) => void;
  setWandToleranceDeltaE: (tol: number) => void;
  setCursorTelemetry: (
    px: PixelPoint | null,
    rgb: RgbColor | null,
    snap?: PixelPoint | null,
  ) => void;
  setSelectedPinId: (id: string | null) => void;
  setSelectedPointId: (id: string | null) => void;
  setSelectedPointIds: (ids: string[]) => void;
  clearSelectedPoints: () => void;
  deleteSelectedPoints: () => void;
  toggleExcludeSelectedPoints: () => void;
  erasePointsWithinRadius: (
    px: number,
    py: number,
    radiusPx: number,
    recordHistory?: boolean,
  ) => number;
  commitMultiSeriesExtraction: (
    entries: Array<{
      name: string;
      colorHex: string;
      points: ExtractedCandidatePoint[];
    }>,
  ) => void;

  // Axis system & calibration actions
  selectAxisSystem: (axisId: string) => void;
  addAxisSystem: (plotType: PlotType, sharedXAxisId?: string) => void;
  addDualYAxis: () => void;
  deleteAxisSystem: (axisId: string) => void;
  updateAxisSystem: (
    axisId: string,
    updater: (axis: AxisSystem) => AxisSystem,
    recordHistory?: boolean,
    historyLabel?: string,
  ) => void;
  placeCalibrationPinAt: (px: number, py: number) => void;
  moveCalibrationPin: (
    pinId: string,
    px: number,
    py: number,
    recordHistory?: boolean,
  ) => void;
  updateCalibrationPinValues: (
    pinId: string,
    patch: Partial<Pick<CalibrationPin, 'valX' | 'valY' | 'valZ' | 'rawInputX' | 'rawInputY' | 'px' | 'py'>>,
  ) => void;
  removeCalibrationPin: (pinId: string) => void;
  clearCalibrationPins: () => void;
  addAxisBreak: (axisDir: 'x' | 'y', segment?: Partial<AxisBreakSegment>) => void;
  updateAxisBreak: (
    axisDir: 'x' | 'y',
    breakId: string,
    patch: Partial<AxisBreakSegment>,
  ) => void;
  removeAxisBreak: (axisDir: 'x' | 'y', breakId: string) => void;
  applyDetectedPlotBox: (detected?: DetectedPlotBox) => void;
  applyOcrCalibration: (
    result: AutoCalibrateResult,
    options?: { openPopoverIfIncomplete?: boolean },
  ) => boolean;
  setupAllDetectedPanels: (results: AutoCalibrateResult[]) => number;

  // Dataset & point actions
  selectDataset: (datasetId: string) => void;
  addDataset: (name?: string) => void;
  addNextSeriesAndExtract: () => void;
  createDerivedSeries: (
    name: string,
    rows: Array<{
      x: number;
      y: number;
      yErrPlus?: number;
      yErrMinus?: number;
      xErrPlus?: number;
      xErrMinus?: number;
    }>,
    options?: {
      origin?: PointOrigin;
      replaceActive?: boolean;
      historyLabel?: string;
      axisSystemId?: string;
    },
  ) => number;
  autoFlagOutliers: (threshold?: number) => number;
  updateDataset: (
    datasetId: string,
    patch: Partial<Omit<Dataset, 'id' | 'points'>>,
    recordHistory?: boolean,
  ) => void;
  deleteDataset: (datasetId: string) => void;
  clearDatasetPoints: (datasetId?: string) => void;
  sortDatasetPoints: (order: SortOrder, datasetId?: string) => void;
  addManualPoint: (px: number, py: number) => string;
  undoLastPoint: () => void;
  moveDigitizedPoint: (
    pointId: string,
    px: number,
    py: number,
    recordHistory?: boolean,
  ) => void;
  updateDigitizedPointFields: (
    pointId: string,
    patch: Partial<DigitizedPoint>,
  ) => void;
  toggleExcludePoint: (pointId: string, reason?: string) => void;
  deleteDigitizedPoint: (pointId: string) => void;
  updatePointErrorBarPx: (
    pointId: string,
    edge: 'yTopPy' | 'yBottomPy' | 'xLeftPx' | 'xRightPx',
    pixelCoord: number,
    recordHistory?: boolean,
  ) => void;
  applyErrorBarDetections: (
    items: ErrorBarDetectionItem[],
    options?: { recordHistory?: boolean; silent?: boolean },
  ) => void;
  selectAdjacentPoint: (delta: -1 | 1) => void;

  // Mask & CV actions
  applyMaskBoxRect: (rect: RectPx, erase?: boolean) => void;
  applyMaskBrushStroke: (
    from: PixelPoint,
    to: PixelPoint,
    erase?: boolean,
    recordHistory?: boolean,
  ) => void;
  applyMaskBrushSegments: (
    segments: Array<{ from: PixelPoint; to: PixelPoint }>,
    erase?: boolean,
    recordHistory?: boolean,
  ) => void;
  applyMaskPolygonPoints: (polygon: PixelPoint[], erase?: boolean) => void;
  invertCurrentMask: () => void;
  clearCurrentMask: () => void;
  autoMaskPlotBox: () => void;
  replaceMaskBuffer: (mask: Uint8Array, recordHistory?: boolean) => void;
  updateExtractionParams: (
    updater: (prev: ExtractionParams) => ExtractionParams,
  ) => void;
  setPrimarySwatch: (rgb: RgbColor) => void;
  toggleColorSwatch: (rgb: RgbColor) => void;
  setLivePreviewEnabled: (enabled: boolean) => void;
  setPreviewResult: (result: {
    points: ExtractedCandidatePoint[];
    matchedPixelCount: number;
    warnings: string[];
    durationMs: number;
  }) => void;
  clearPreviewPoints: () => void;
  commitPreviewPoints: (replaceExisting?: boolean) => DigitizedPoint[];
  setCvBusy: (busy: boolean, message?: string | null) => void;
  setPaletteResult: (swatches: PaletteSwatch[], bg: RgbColor) => void;
  addGuidedWaypoint: (pt: PixelPoint) => void;
  undoGuidedWaypoint: () => void;
  clearGuidedTrace: () => void;
  setGuidedPreview: (path: PixelPoint[], points: PixelPoint[]) => void;
  commitGuidedTrace: () => void;
  setInkCheckReport: (report: InkCheckReport | null) => void;

  // Colorbar & Heatmap actions
  updateColorbarDraft: (patch: Partial<ColorbarDraft>) => void;
  setCalibratedColorbar: (colorbar: ColorbarCalibration) => void;
  setHeatmapGrid: (grid: HeatmapSampleGrid | null) => void;
  setHeatmapProfile: (profile: HeatmapLineProfile | null) => void;
  setHeatmapLineDraft: (
    patch: Partial<{ start: PixelPoint | null; end: PixelPoint | null; numSamples: number }>,
  ) => void;
  commitHeatmapProfileToDataset: () => void;

  // Measurement actions
  setMeasureKind: (kind: MeasurementKind) => void;
  addMeasureVertex: (pt: PixelPoint) => void;
  finishMeasurement: () => void;
  cancelMeasurement: () => void;
  updateMeasurementLabel: (id: string, label: string) => void;
  deleteMeasurement: (id: string) => void;

  // Non-destructive image edits
  updateImageEdits: (patch: Partial<ImageEditState>) => void;
  resetImageEdits: () => void;
  applyGridRemovalResult: (result: GridRemovalResult) => void;

  // Analysis & Data drawer actions
  setDrawerOpen: (open: boolean) => void;
  setDrawerHeightPx: (height: number) => void;
  setFitModel: (model: FitModelType) => void;
  setFitPolyDegree: (degree: number) => void;
  setFitWeighted: (weighted: boolean) => void;
  setFitCustomFormula: (formula: string) => void;
  setShowFitBand: (show: boolean) => void;
  setShowResiduals: (show: boolean) => void;
  recomputeActiveAnalysis: () => void;

  // Modal & toast actions
  openModal: (modal: Exclude<StudioModal, null>) => void;
  closeModal: () => void;
  openPdfWithFile: (file: File) => void;
  setPendingPdfFile: (file: File | null) => void;
  showToast: (text: string, tone?: ToastNotice['tone']) => void;
  clearToast: () => void;
}

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage restriction
  }
  return 'light';
}

let lastPersistedImageDataUrl: string | null = null;
let lastPersistedImageOk = false;

function readSavedSessionPayload(): SavedSessionPayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSessionPayload>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.project ||
      parsed.project.app !== 'PlotDigitizer' ||
      !Array.isArray(parsed.project.axisSystems) ||
      !Array.isArray(parsed.project.datasets)
    ) {
      return null;
    }

    // Backwards-compatible image rehydration:
    // 1. Legacy `pd_autosave_v1` payloads embed `project.imageDataUrl` directly.
    // 2. New split payloads store large `imageDataUrl` separately in `pd_autosave_img_v1`.
    let project = parsed.project;
    let omittedLargeImage = Boolean(parsed.omittedLargeImage);
    const hasEmbeddedImage =
      typeof project.imageDataUrl === 'string' && project.imageDataUrl.length > 0;
    if (!hasEmbeddedImage && !omittedLargeImage) {
      try {
        const separateImg = window.localStorage.getItem(AUTOSAVE_IMAGE_STORAGE_KEY);
        if (typeof separateImg === 'string' && separateImg.length > 0) {
          project = { ...project, imageDataUrl: separateImg };
        } else if (parsed.imageStoredSeparately) {
          omittedLargeImage = true;
        }
      } catch {
        omittedLargeImage = true;
      }
    }

    const hasImage =
      typeof project.imageDataUrl === 'string' && project.imageDataUrl.length > 0;
    const hasWork =
      project.axisSystems.some((a) => a.pins.length > 0) ||
      project.datasets.some((d) => d.points.length > 0);
    if (!hasImage && !hasWork) return null;
    return {
      savedAtIso:
        typeof parsed.savedAtIso === 'string'
          ? parsed.savedAtIso
          : new Date().toISOString(),
      title:
        typeof parsed.title === 'string' && parsed.title.trim().length > 0
          ? parsed.title
          : project.title || 'Untitled digitization',
      project,
      imageStoredSeparately: parsed.imageStoredSeparately,
      omittedLargeImage: omittedLargeImage || !hasImage,
    };
  } catch {
    return null;
  }
}

function writeAutosaveProject(project: ProjectDocument): boolean {
  if (typeof window === 'undefined' || !project.imageDataUrl) return false;
  const title = project.title || 'Untitled digitization';

  // Persist the multi-MB `imageDataUrl` ONLY when the image itself changes,
  // keeping routine edit autosaves to ~5 KB (<0.2 ms JSON.stringify).
  if (project.imageDataUrl !== lastPersistedImageDataUrl) {
    const imageTooLarge = project.imageDataUrl.length > AUTOSAVE_MAX_IMAGE_CHARS;
    if (imageTooLarge) {
      try {
        window.localStorage.removeItem(AUTOSAVE_IMAGE_STORAGE_KEY);
      } catch {
        // Ignore storage error
      }
      lastPersistedImageDataUrl = project.imageDataUrl;
      lastPersistedImageOk = false;
    } else {
      try {
        window.localStorage.setItem(AUTOSAVE_IMAGE_STORAGE_KEY, project.imageDataUrl);
        lastPersistedImageDataUrl = project.imageDataUrl;
        lastPersistedImageOk = true;
      } catch {
        // A legacy save may fit by itself but leave no space for a second image.
        // Replace it atomically in its original format and retry splitting next edit.
        if (readSavedSessionPayload()?.project.imageDataUrl === project.imageDataUrl) {
          try {
            const payload: SavedSessionPayload = {
              savedAtIso: new Date().toISOString(), title, project,
            };
            window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(payload));
            return true;
          } catch {
            return false; // Keep the last recoverable save.
          }
        }
        try {
          window.localStorage.removeItem(AUTOSAVE_IMAGE_STORAGE_KEY);
        } catch {
          // Ignore storage error
        }
        lastPersistedImageDataUrl = project.imageDataUrl;
        lastPersistedImageOk = false;
      }
    }
  }

  const { imageDataUrl: _omittedImage, ...projectWithoutImage } = project;
  const persistMeta = (imageAvailable: boolean): boolean => {
    try {
      const payload: SavedSessionPayload = {
        savedAtIso: new Date().toISOString(),
        title,
        project: projectWithoutImage,
        imageStoredSeparately: imageAvailable ? true : undefined,
        omittedLargeImage: imageAvailable ? undefined : true,
      };
      window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  if (persistMeta(lastPersistedImageOk)) {
    return true;
  }
  // If localStorage is near quota because of the stored image, evict image so calibration/points still save
  if (lastPersistedImageOk) {
    try {
      window.localStorage.removeItem(AUTOSAVE_IMAGE_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
    lastPersistedImageOk = false;
    return persistMeta(false);
  }
  return false;
}

const INITIAL_SAVED_SUMMARY = (() => {
  const saved = readSavedSessionPayload();
  return saved ? { title: saved.title } : null;
})();

function stripExtension(name: string): string {
  return name.replace(/\.[^/.]+$/, '') || 'Untitled digitization';
}

function formatOcrPinValue(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 1e-12) return '0';
  const rounded = Number(value.toPrecision(6));
  if (Math.abs(rounded) >= 1e6 || (Math.abs(rounded) > 0 && Math.abs(rounded) < 1e-3)) {
    return rounded.toExponential().replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  return String(rounded);
}

function createCanvasFromImageData(imageData: ImageData): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.putImageData(imageData, 0, 0);
  }
  return canvas;
}

function createSnapshot(state: StudioState, actionLabel?: string): HistorySnapshot {
  const maskWidth = state.processedImageData?.width ?? 0;
  const maskHeight = state.processedImageData?.height ?? 0;
  return {
    actionLabel,
    axisSystems: structuredClone(state.project.axisSystems),
    activeAxisSystemId: state.project.activeAxisSystemId,
    datasets: structuredClone(state.project.datasets),
    activeDatasetId: state.project.activeDatasetId,
    measurements: structuredClone(state.project.measurements),
    imageEdits: structuredClone(state.project.imageEdits),
    extractionParams: structuredClone(state.project.extractionParams),
    maskRle: state.maskBuffer ? encodeMaskRle(state.maskBuffer) : null,
    maskWidth,
    maskHeight,
    gridCleanedDataUrl: state.gridCleanedDataUrl,
  };
}

function solveAllAndRecalibrate(
  axisSystems: AxisSystem[],
  datasets: Dataset[],
  measurements: MeasurementItem[],
): {
  axisSystems: AxisSystem[];
  datasets: Dataset[];
  measurements: MeasurementItem[];
} {
  // First pass solves primary axes; second pass ensures Dual-Y linked axes see solved primary X
  const firstPass = axisSystems.map((ax) => solveAxisSystem(ax, axisSystems));
  const solvedAxes = firstPass.map((ax) => solveAxisSystem(ax, firstPass));
  const axisMap = new Map(solvedAxes.map((ax) => [ax.id, ax]));

  const nextDatasets = datasets.map((ds) => {
    const ax = axisMap.get(ds.axisSystemId);
    if (!ax) return ds;
    const recalibrated = recalibrateDataset(ds, ax, solvedAxes);
    // Also update calibrated error bars when raw pixel endpoints exist
    const pointsWithErrors = recalibrated.points.map((pt) =>
      pt.origin === 'imported' ? pt : recomputePointErrorBars(pt, ax, solvedAxes),
    );
    return { ...recalibrated, points: pointsWithErrors };
  });

  const nextMeasurements = measurements.map((m) => {
    const ax = axisMap.get(m.axisSystemId);
    if (!ax) return m;
    return computeMeasurement(
      {
        id: m.id,
        axisSystemId: m.axisSystemId,
        kind: m.kind,
        label: m.label,
        vertices: m.vertices,
        unit: m.unit,
      },
      ax,
      solvedAxes,
    );
  });

  return {
    axisSystems: solvedAxes,
    datasets: nextDatasets,
    measurements: nextMeasurements,
  };
}

function recomputePointErrorBars(
  pt: DigitizedPoint,
  axis: AxisSystem,
  allAxes: AxisSystem[],
): DigitizedPoint {
  if (!pt.errPx || !axis.quality.isValid) return pt;
  const next = { ...pt };
  const center = pixelToData(axis, pt.px, pt.py, allAxes);
  if (!center) return pt;

  if (pt.errPx.yTopPy !== undefined) {
    const topCoord = pixelToData(axis, pt.px, pt.errPx.yTopPy, allAxes);
    if (topCoord && Number.isFinite(topCoord.y)) {
      const diff = topCoord.y - center.y;
      if (diff >= 0) next.yErrPlus = diff;
      else next.yErrMinus = Math.abs(diff);
    }
  }
  if (pt.errPx.yBottomPy !== undefined) {
    const botCoord = pixelToData(axis, pt.px, pt.errPx.yBottomPy, allAxes);
    if (botCoord && Number.isFinite(botCoord.y)) {
      const diff = botCoord.y - center.y;
      if (diff <= 0) next.yErrMinus = Math.abs(diff);
      else next.yErrPlus = diff;
    }
  }
  if (pt.errPx.xRightPx !== undefined) {
    const rightCoord = pixelToData(axis, pt.errPx.xRightPx, pt.py, allAxes);
    if (rightCoord && Number.isFinite(rightCoord.x)) {
      const diff = rightCoord.x - center.x;
      if (diff >= 0) next.xErrPlus = diff;
      else next.xErrMinus = Math.abs(diff);
    }
  }
  if (pt.errPx.xLeftPx !== undefined) {
    const leftCoord = pixelToData(axis, pt.errPx.xLeftPx, pt.py, allAxes);
    if (leftCoord && Number.isFinite(leftCoord.x)) {
      const diff = leftCoord.x - center.x;
      if (diff <= 0) next.xErrMinus = Math.abs(diff);
      else next.xErrPlus = diff;
    }
  }
  return next;
}

function computeAnalysisBundle(
  dataset: Dataset | undefined,
  fitModel: FitModelType,
  fitPolyDegree: number,
  fitWeighted = false,
  fitCustomFormula = 'a * exp(-b * x) + c',
): {
  stats: DatasetStats | null;
  fit: CurveFitResult | null;
  integration: IntegrationResult | null;
  derivative: DerivativePoint[] | null;
} {
  if (!dataset || dataset.points.length === 0) {
    return { stats: null, fit: null, integration: null, derivative: null };
  }
  const stats = computeDatasetStats(dataset.points);
  const included = dataset.points.filter((p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y));

  let fit: CurveFitResult | null = null;
  let integration: IntegrationResult | null = null;
  let derivative: DerivativePoint[] | null = null;

  const minPtsForModel =
    fitModel === 'linear' || fitModel === 'custom'
      ? 2
      : fitModel === 'polynomial'
        ? Math.max(2, fitPolyDegree + 1)
        : fitModel === 'exponential' || fitModel === 'power'
          ? 3
          : fitModel === 'pseudo-voigt' || fitModel === 'double-exp' || fitModel === 'damped-sine'
            ? 5
            : 4;

  if (included.length >= minPtsForModel) {
    try {
      fit = fitCurve(dataset.points, fitModel, {
        degree: fitPolyDegree,
        weighted: fitWeighted,
        customFormula: fitCustomFormula,
        sampleCount: 160,
      });
    } catch {
      fit = null;
    }
  }

  if (included.length >= 2) {
    try {
      integration = integrateDataset(dataset.points);
    } catch {
      integration = null;
    }
  }

  if (included.length >= 3) {
    try {
      derivative = differentiateDataset(dataset.points, {
        method: included.length >= 5 ? 'savitzky-golay' : 'central',
        windowSize: 5,
      });
    } catch {
      derivative = null;
    }
  }

  return { stats, fit, integration, derivative };
}

function sortPointsList(points: DigitizedPoint[], order: SortOrder): DigitizedPoint[] {
  const copy = [...points];
  switch (order) {
    case 'raw':
      return copy;
    case 'x-asc':
      return copy.sort((a, b) => a.x - b.x);
    case 'x-desc':
      return copy.sort((a, b) => b.x - a.x);
    case 'y-asc':
      return copy.sort((a, b) => a.y - b.y);
    case 'y-desc':
      return copy.sort((a, b) => b.y - a.y);
    case 'nearest-neighbor': {
      if (copy.length <= 2) return copy;
      const remaining = [...copy];
      remaining.sort((a, b) => a.px - b.px);
      const first = remaining.shift()!;
      const ordered: DigitizedPoint[] = [first];
      while (remaining.length > 0) {
        const last = ordered[ordered.length - 1]!;
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const cand = remaining[i]!;
          const d = (cand.px - last.px) ** 2 + (cand.py - last.py) ** 2;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        ordered.push(remaining.splice(bestIdx, 1)[0]!);
      }
      return ordered;
    }
  }
}

export function getActiveAxis(state: StudioState): AxisSystem {
  return (
    state.project.axisSystems.find((a) => a.id === state.project.activeAxisSystemId) ??
    state.project.axisSystems[0]!
  );
}

export function getActiveDataset(state: StudioState): Dataset {
  return (
    state.project.datasets.find((d) => d.id === state.project.activeDatasetId) ??
    state.project.datasets[0]!
  );
}

function sameColor(a: RgbColor, b: RgbColor): boolean {
  return (
    Math.abs(a.r - b.r) <= 3 &&
    Math.abs(a.g - b.g) <= 3 &&
    Math.abs(a.b - b.b) <= 3
  );
}

export const useStudioStore = create<StudioState>((set, get) => ({
  theme: getInitialTheme(),
  setTheme: (theme) => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage error
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
    }
    set({ theme });
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
    get().setTheme(next);
  },

  project: createInitialProject(),

  undoStack: [],
  redoStack: [],
  canUndo: false,
  canRedo: false,
  lastUndoLabel: null,
  lastRedoLabel: null,

  pushHistorySnapshot: (label = 'Edit') => {
    const state = get();
    const snap = createSnapshot(state, label);
    const nextUndo = [...state.undoStack, snap];
    if (nextUndo.length > HISTORY_LIMIT) {
      nextUndo.splice(0, nextUndo.length - HISTORY_LIMIT);
    }
    set({
      undoStack: nextUndo,
      redoStack: [],
      canUndo: nextUndo.length > 0,
      canRedo: false,
      lastUndoLabel: nextUndo[nextUndo.length - 1]?.actionLabel ?? null,
      lastRedoLabel: null,
    });
  },

  undo: () => {
    const state = get();
    if (state.undoStack.length === 0) return;
    const prevSnap = state.undoStack[state.undoStack.length - 1]!;
    const undoneLabel = prevSnap.actionLabel ?? 'Edit';
    const currentSnap = createSnapshot(state, undoneLabel);
    const nextUndo = state.undoStack.slice(0, -1);
    const nextRedo = [...state.redoStack, currentSnap].slice(-HISTORY_LIMIT);

    const restoredMask =
      prevSnap.maskRle && prevSnap.maskWidth > 0 && prevSnap.maskHeight > 0
        ? decodeMaskRle(prevSnap.maskRle, prevSnap.maskWidth, prevSnap.maskHeight)
        : state.processedImageData
          ? createMask(state.processedImageData.width, state.processedImageData.height)
          : null;

    const editsChanged =
      JSON.stringify(prevSnap.imageEdits) !== JSON.stringify(state.project.imageEdits) ||
      prevSnap.gridCleanedDataUrl !== state.gridCleanedDataUrl;

    let processedCanvas = state.processedCanvas;
    let processedImageData = state.processedImageData;
    let imageVersion = state.imageVersion;

    if (editsChanged && state.sourceImageElement && !prevSnap.gridCleanedDataUrl) {
      const rendered = applyImageEditsToCanvas(state.sourceImageElement, prevSnap.imageEdits);
      processedCanvas = rendered.canvas;
      processedImageData = rendered.imageData;
      imageVersion += 1;
    }

    const activeDs = prevSnap.datasets.find((d) => d.id === prevSnap.activeDatasetId);
    const analysis = computeAnalysisBundle(activeDs, state.fitModel, state.fitPolyDegree);
    const nextFits = { ...state.datasetFits };
    if (activeDs && analysis.fit) {
      nextFits[activeDs.id] = analysis.fit;
    }

    set({
      undoStack: nextUndo,
      redoStack: nextRedo,
      canUndo: nextUndo.length > 0,
      canRedo: nextRedo.length > 0,
      lastUndoLabel: nextUndo[nextUndo.length - 1]?.actionLabel ?? null,
      lastRedoLabel: undoneLabel,
      postCommitBanner: null,
      selectedPointIds: [],
      project: {
        ...state.project,
        updatedAtIso: new Date().toISOString(),
        axisSystems: prevSnap.axisSystems,
        activeAxisSystemId: prevSnap.activeAxisSystemId,
        datasets: prevSnap.datasets,
        activeDatasetId: prevSnap.activeDatasetId,
        measurements: prevSnap.measurements,
        imageEdits: prevSnap.imageEdits,
        extractionParams: prevSnap.extractionParams,
      },
      maskBuffer: restoredMask,
      maskVersion: state.maskVersion + 1,
      gridCleanedDataUrl: prevSnap.gridCleanedDataUrl,
      processedCanvas,
      processedImageData,
      imageVersion,
      activeStats: analysis.stats,
      activeCurveFit: analysis.fit,
      datasetFits: nextFits,
      activeIntegration: analysis.integration,
      activeDerivative: analysis.derivative,
      toast: { text: `Undid: ${undoneLabel}`, tone: 'info' },
    });

    // If gridCleanedDataUrl was restored, asynchronously reload its canvas pixels
    if (editsChanged && prevSnap.gridCleanedDataUrl) {
      void loadImageFromDataUrl(prevSnap.gridCleanedDataUrl, state.project.imageMeta?.name).then(
        (payload) => {
          const canvas = createCanvasFromImageData(payload.imageData);
          set((s) => ({
            processedCanvas: canvas,
            processedImageData: payload.imageData,
            imageVersion: s.imageVersion + 1,
          }));
        },
      );
    }
  },

  redo: () => {
    const state = get();
    if (state.redoStack.length === 0) return;
    const nextSnap = state.redoStack[state.redoStack.length - 1]!;
    const redoneLabel = nextSnap.actionLabel ?? 'Edit';
    const currentSnap = createSnapshot(state, redoneLabel);
    const nextRedo = state.redoStack.slice(0, -1);
    const nextUndo = [...state.undoStack, currentSnap].slice(-HISTORY_LIMIT);

    const restoredMask =
      nextSnap.maskRle && nextSnap.maskWidth > 0 && nextSnap.maskHeight > 0
        ? decodeMaskRle(nextSnap.maskRle, nextSnap.maskWidth, nextSnap.maskHeight)
        : state.processedImageData
          ? createMask(state.processedImageData.width, state.processedImageData.height)
          : null;

    const editsChanged =
      JSON.stringify(nextSnap.imageEdits) !== JSON.stringify(state.project.imageEdits) ||
      nextSnap.gridCleanedDataUrl !== state.gridCleanedDataUrl;

    let processedCanvas = state.processedCanvas;
    let processedImageData = state.processedImageData;
    let imageVersion = state.imageVersion;

    if (editsChanged && state.sourceImageElement && !nextSnap.gridCleanedDataUrl) {
      const rendered = applyImageEditsToCanvas(state.sourceImageElement, nextSnap.imageEdits);
      processedCanvas = rendered.canvas;
      processedImageData = rendered.imageData;
      imageVersion += 1;
    }

    const activeDs = nextSnap.datasets.find((d) => d.id === nextSnap.activeDatasetId);
    const analysis = computeAnalysisBundle(activeDs, state.fitModel, state.fitPolyDegree);
    const nextFits = { ...state.datasetFits };
    if (activeDs && analysis.fit) {
      nextFits[activeDs.id] = analysis.fit;
    }

    set({
      undoStack: nextUndo,
      redoStack: nextRedo,
      canUndo: nextUndo.length > 0,
      canRedo: nextRedo.length > 0,
      lastUndoLabel: redoneLabel,
      lastRedoLabel: nextRedo[nextRedo.length - 1]?.actionLabel ?? null,
      postCommitBanner: null,
      selectedPointIds: [],
      project: {
        ...state.project,
        updatedAtIso: new Date().toISOString(),
        axisSystems: nextSnap.axisSystems,
        activeAxisSystemId: nextSnap.activeAxisSystemId,
        datasets: nextSnap.datasets,
        activeDatasetId: nextSnap.activeDatasetId,
        measurements: nextSnap.measurements,
        imageEdits: nextSnap.imageEdits,
        extractionParams: nextSnap.extractionParams,
      },
      maskBuffer: restoredMask,
      maskVersion: state.maskVersion + 1,
      gridCleanedDataUrl: nextSnap.gridCleanedDataUrl,
      processedCanvas,
      processedImageData,
      imageVersion,
      activeStats: analysis.stats,
      activeCurveFit: analysis.fit,
      datasetFits: nextFits,
      activeIntegration: analysis.integration,
      activeDerivative: analysis.derivative,
      toast: { text: `Redid: ${redoneLabel}`, tone: 'info' },
    });

    if (editsChanged && nextSnap.gridCleanedDataUrl) {
      void loadImageFromDataUrl(nextSnap.gridCleanedDataUrl, state.project.imageMeta?.name).then(
        (payload) => {
          const canvas = createCanvasFromImageData(payload.imageData);
          set((s) => ({
            processedCanvas: canvas,
            processedImageData: payload.imageData,
            imageVersion: s.imageVersion + 1,
          }));
        },
      );
    }
  },

  sourceImageElement: null,
  processedCanvas: null,
  processedImageData: null,
  gridCleanedDataUrl: null,
  imageVersion: 0,

  activeTool: 'calibrate',
  activeInspectorTab: 'calibrate',
  zoom: 1,
  panX: 0,
  panY: 0,
  fitRequestTick: 0,
  magneticSnap: true,
  extendedCrosshair: false,
  showGridOverlay: true,
  showVerificationOverlay: false,
  showMaskOverlay: true,
  loupeZoom: 8,
  brushRadiusPx: 14,
  wandToleranceDeltaE: 14,

  cursorPx: null,
  cursorRgb: null,
  cursorSnapPx: null,
  lastSnapKind: 'none',
  setLastSnapKind: (lastSnapKind) => set({ lastSnapKind }),
  selectedPinId: null,
  selectedPointId: null,
  selectedPointIds: [],

  maskBuffer: null,
  maskVersion: 0,
  livePreviewEnabled: false,
  previewPoints: [],
  previewMatchedPixels: 0,
  previewWarnings: [],
  previewDurationMs: null,
  isCvBusy: false,
  cvStatusMessage: null,
  autoPalette: [],
  detectedBackgroundRgb: null,
  guidedWaypoints: [],
  guidedPreviewPath: [],
  guidedPreviewPoints: [],
  inkCheckReport: null,

  colorbarDraft: { ...DEFAULT_COLORBAR_DRAFT },
  heatmapGrid: null,
  heatmapProfile: null,
  heatmapLineDraft: { start: null, end: null, numSamples: 120 },

  measureKind: 'distance',
  activeMeasureVertices: [],

  drawerOpen: false,
  drawerHeightPx: 256,
  fitModel: 'linear',
  fitPolyDegree: 2,
  fitWeighted: false,
  fitCustomFormula: 'a * exp(-b * x) + c',
  showFitBand: true,
  showResiduals: false,
  activeCurveFit: null,
  datasetFits: {},
  activeIntegration: null,
  activeDerivative: null,
  activeStats: null,

  activeModal: null,
  pendingPdfFile: null,
  toast: null,
  quickGuideOpen: false,
  setQuickGuideOpen: (quickGuideOpen) => set({ quickGuideOpen }),
  postCommitBanner: null,
  clearPostCommitBanner: () => set({ postCommitBanner: null }),

  detectedPlotBoxOffer: null,
  setDetectedPlotBoxOffer: (detectedPlotBoxOffer) =>
    set((s) => ({
      detectedPlotBoxOffer,
      toast:
        detectedPlotBoxOffer && s.toast?.text.startsWith('Loaded ')
          ? null
          : s.toast,
    })),
  dismissDetectedPlotBoxOffer: () => set({ detectedPlotBoxOffer: null }),

  hasSavedSession: INITIAL_SAVED_SUMMARY !== null,
  savedSessionTitle: INITIAL_SAVED_SUMMARY?.title ?? null,
  restoreSavedSession: async () => {
    const saved = readSavedSessionPayload();
    if (!saved) {
      set({ hasSavedSession: false, savedSessionTitle: null });
      get().showToast('Saved session is no longer available.', 'warn');
      return;
    }
    try {
      await get().loadProject(saved.project);
      if (saved.omittedLargeImage || !saved.project.imageDataUrl) {
        get().showToast(
          `Restored calibration and points for ${saved.title}. Drop the original image to view it on canvas.`,
          'info',
        );
      } else {
        get().showToast(`Restored session: ${saved.title}`, 'verified');
      }
    } catch {
      get().showToast('Could not restore the saved session.', 'error');
    }
  },
  dismissSavedSession: () => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(AUTOSAVE_STORAGE_KEY);
        window.localStorage.removeItem(AUTOSAVE_IMAGE_STORAGE_KEY);
      } catch {
        // Ignore storage error
      }
    }
    lastPersistedImageDataUrl = null;
    lastPersistedImageOk = false;
    set({ hasSavedSession: false, savedSessionTitle: null });
  },

  inspectorOpen: typeof window === 'undefined' ? true : window.innerWidth >= 1024,
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),

  dataSheetOpen: false,
  setDataSheetOpen: (dataSheetOpen) => set({ dataSheetOpen }),
  toggleDataSheet: () => set((s) => ({ dataSheetOpen: !s.dataSheetOpen })),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),

  loupePinned: false,
  setLoupePinned: (loupePinned) => set({ loupePinned }),
  toggleLoupePinned: () => set((s) => ({ loupePinned: !s.loupePinned })),

  loupeFollowCursor: true,
  setLoupeFollowCursor: (loupeFollowCursor) =>
    set((s) => ({
      loupeFollowCursor,
      loupePinned: loupeFollowCursor ? false : s.loupePinned,
    })),
  toggleLoupeFollowCursor: () =>
    set((s) => {
      const next = !s.loupeFollowCursor;
      return {
        loupeFollowCursor: next,
        loupePinned: next ? false : s.loupePinned,
      };
    }),

  autoErrorBarsOnManual: false,
  setAutoErrorBarsOnManual: (autoErrorBarsOnManual) => set({ autoErrorBarsOnManual }),

  loadImage: (payload, options) => {
    const now = new Date().toISOString();
    const { imageData, dataUrl, meta } = payload;
    const processedCanvas = createCanvasFromImageData(imageData);
    const mask = createMask(imageData.width, imageData.height);

    const rawAxis = options?.suggestedAxis
      ? {
          ...structuredClone(options.suggestedAxis),
          imageHeightPx: imageData.height,
        }
      : createDefaultAxisSystem('xy', 'Primary XY', undefined, imageData.height);
    const solvedAxis = solveAxisSystem(rawAxis, [rawAxis]);
    const defaultDataset = createDefaultDataset(solvedAxis.id, 0, 'Series 1');

    const colorbarDraft: ColorbarDraft = solvedAxis.colorbar
      ? {
          start: { ...solvedAxis.colorbar.start },
          end: { ...solvedAxis.colorbar.end },
          swathWidthPx: solvedAxis.colorbar.swathWidthPx,
          zMin: solvedAxis.colorbar.zMin,
          zMax: solvedAxis.colorbar.zMax,
          zCenter: solvedAxis.colorbar.zCenter,
          scale: solvedAxis.colorbar.scale,
          linthresh: solvedAxis.colorbar.linthresh ?? 0.05,
          colorSpace: solvedAxis.colorbar.colorSpace,
          label: solvedAxis.colorbar.label,
          unit: solvedAxis.colorbar.unit ?? '',
          maxDeltaE: solvedAxis.colorbar.maxDeltaE,
        }
      : {
          ...DEFAULT_COLORBAR_DRAFT,
          start: { px: Math.round(imageData.width * 0.9), py: Math.round(imageData.height * 0.85) },
          end: { px: Math.round(imageData.width * 0.9), py: Math.round(imageData.height * 0.15) },
        };

    const nextInspectorTab: InspectorTab = solvedAxis.quality.isValid
      ? solvedAxis.plotType === 'heatmap'
        ? 'heatmap'
        : 'extract'
      : 'calibrate';

    const nextTool: StudioTool = solvedAxis.quality.isValid ? 'pan' : 'calibrate';

    const nextProject: ProjectDocument = {
      schemaVersion: '1.0.0',
      app: 'PlotDigitizer',
      title: options?.title ?? stripExtension(meta.name),
      createdAtIso: now,
      updatedAtIso: now,
      imageMeta: meta,
      imageEdits: { ...DEFAULT_IMAGE_EDITS },
      imageDataUrl: dataUrl,
      axisSystems: [solvedAxis],
      activeAxisSystemId: solvedAxis.id,
      datasets: [defaultDataset],
      activeDatasetId: defaultDataset.id,
      measurements: [],
      extractionParams: structuredClone(get().project.extractionParams),
    };

    const nextVersion = get().imageVersion + 1;

    set((s) => ({
      project: nextProject,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      lastUndoLabel: null,
      lastRedoLabel: null,
      sourceImageElement: null,
      processedCanvas,
      processedImageData: imageData,
      gridCleanedDataUrl: null,
      imageVersion: nextVersion,
      maskBuffer: mask,
      maskVersion: s.maskVersion + 1,
      activeTool: nextTool,
      activeInspectorTab: nextInspectorTab,
      fitRequestTick: s.fitRequestTick + 1,
      cursorSnapPx: null,
      lastSnapKind: 'none',
      selectedPinId: null,
      selectedPointId: null,
      selectedPointIds: [],
      livePreviewEnabled: false,
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      autoPalette: [],
      detectedBackgroundRgb: null,
      guidedWaypoints: [],
      guidedPreviewPath: [],
      guidedPreviewPoints: [],
      inkCheckReport: null,
      colorbarDraft,
      heatmapGrid: null,
      heatmapProfile: null,
      heatmapLineDraft: { start: null, end: null, numSamples: 120 },
      activeMeasureVertices: [],
      activeCurveFit: null,
      datasetFits: {},
      activeIntegration: null,
      activeDerivative: null,
      activeStats: null,
      postCommitBanner: null,
      detectedPlotBoxOffer: null,
      inspectorOpen:
        typeof window !== 'undefined' && window.innerWidth < 1024 ? false : true,
      dataSheetOpen: false,
      commandPaletteOpen: false,
      toast: {
        text: `Loaded ${nextProject.title} (${imageData.width} x ${imageData.height} px)`,
        tone: 'verified',
      },
    }));

    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => {
        if (get().imageVersion === nextVersion) {
          set({ sourceImageElement: img });
        }
      };
      img.src = dataUrl;
    }
  },

  loadSample: (sampleId) => {
    const generated = generateSampleImage(sampleId);
    const { definition, dataUrl, imageData } = generated;
    const meta = {
      name: `${definition.id}.png`,
      width: imageData.width,
      height: imageData.height,
      mimeType: 'image/png',
      loadedAtIso: new Date().toISOString(),
    };
    get().loadImage(
      { dataUrl, imageData, meta },
      {
        suggestedAxis: definition.suggestedAxisSystem,
        title: definition.title,
      },
    );

    const sampleExtraction = structuredClone(DEFAULT_EXTRACTION_PARAMS);
    if (sampleId === 'loglog-errorbars') {
      sampleExtraction.algorithm = 'blob-markers';
      sampleExtraction.detectErrorBars = true;
    } else if (sampleId === 'grouped-bars') {
      sampleExtraction.algorithm = 'bar-smart';
      sampleExtraction.detectErrorBars = false;
    } else if (sampleId === 'ternary-phase') {
      sampleExtraction.algorithm = 'blob-markers';
      sampleExtraction.detectErrorBars = false;
    } else {
      sampleExtraction.algorithm = 'skeleton-ridge';
      sampleExtraction.detectErrorBars = false;
    }

    set((s) => ({
      project: {
        ...s.project,
        extractionParams: sampleExtraction,
      },
    }));
  },

  loadProject: async (incoming) => {
    const cloned = structuredClone(incoming);
    if (cloned.axisSystems.length === 0) {
      const fallback = createDefaultAxisSystem('xy', 'Primary XY');
      cloned.axisSystems = [fallback];
      cloned.activeAxisSystemId = fallback.id;
    }
    if (cloned.datasets.length === 0) {
      const ds = createDefaultDataset(cloned.activeAxisSystemId, 0);
      cloned.datasets = [ds];
      cloned.activeDatasetId = ds.id;
    }

    let sourceEl: HTMLImageElement | null = null;
    let processedCanvas: HTMLCanvasElement | null = null;
    let processedImageData: ImageData | null = null;
    let maskBuffer: Uint8Array | null = null;

    if (cloned.imageDataUrl) {
      const loaded = await loadImageFromDataUrl(
        cloned.imageDataUrl,
        cloned.imageMeta?.name ?? 'project-figure.png',
      );
      if (typeof Image !== 'undefined') {
        sourceEl = await new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = loaded.dataUrl;
        });
      }
      if (sourceEl) {
        const rendered = applyImageEditsToCanvas(sourceEl, cloned.imageEdits);
        processedCanvas = rendered.canvas;
        processedImageData = rendered.imageData;
      } else {
        processedCanvas = createCanvasFromImageData(loaded.imageData);
        processedImageData = loaded.imageData;
      }
      maskBuffer = createMask(processedImageData.width, processedImageData.height);
      cloned.axisSystems = cloned.axisSystems.map((ax) => ({
        ...ax,
        imageHeightPx: processedImageData?.height ?? ax.imageHeightPx,
      }));
    }

    const solved = solveAllAndRecalibrate(
      cloned.axisSystems,
      cloned.datasets,
      cloned.measurements,
    );
    cloned.axisSystems = solved.axisSystems;
    cloned.datasets = solved.datasets;
    cloned.measurements = solved.measurements;

    const activeDs = cloned.datasets.find((d) => d.id === cloned.activeDatasetId);
    const analysis = computeAnalysisBundle(activeDs, get().fitModel, get().fitPolyDegree);
    const fits: Record<string, CurveFitResult> = {};
    if (activeDs && analysis.fit) {
      fits[activeDs.id] = analysis.fit;
    }

    set((s) => ({
      project: cloned,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      lastUndoLabel: null,
      lastRedoLabel: null,
      sourceImageElement: sourceEl,
      processedCanvas,
      processedImageData,
      gridCleanedDataUrl: null,
      imageVersion: s.imageVersion + 1,
      maskBuffer,
      maskVersion: s.maskVersion + 1,
      fitRequestTick: s.fitRequestTick + 1,
      selectedPinId: null,
      selectedPointId: null,
      selectedPointIds: [],
      livePreviewEnabled: false,
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      guidedWaypoints: [],
      guidedPreviewPath: [],
      guidedPreviewPoints: [],
      inkCheckReport: null,
      heatmapGrid: null,
      heatmapProfile: null,
      activeStats: analysis.stats,
      activeCurveFit: analysis.fit,
      datasetFits: fits,
      activeIntegration: analysis.integration,
      activeDerivative: analysis.derivative,
      postCommitBanner: null,
      detectedPlotBoxOffer: null,
      drawerOpen: (activeDs?.points.length ?? 0) > 0,
      inspectorOpen:
        typeof window !== 'undefined' && window.innerWidth < 1024 ? false : s.inspectorOpen,
      commandPaletteOpen: false,
      toast: { text: `Opened project ${cloned.title}`, tone: 'verified' },
    }));
  },

  clearImage: () =>
    set((s) => ({
      project: createInitialProject(),
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      lastUndoLabel: null,
      lastRedoLabel: null,
      sourceImageElement: null,
      processedCanvas: null,
      processedImageData: null,
      gridCleanedDataUrl: null,
      imageVersion: s.imageVersion + 1,
      maskBuffer: null,
      maskVersion: s.maskVersion + 1,
      activeTool: 'calibrate',
      activeInspectorTab: 'calibrate',
      zoom: 1,
      panX: 0,
      panY: 0,
      cursorPx: null,
      cursorRgb: null,
      cursorSnapPx: null,
      lastSnapKind: 'none',
      selectedPinId: null,
      selectedPointId: null,
      selectedPointIds: [],
      livePreviewEnabled: false,
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      isCvBusy: false,
      cvStatusMessage: null,
      autoPalette: [],
      detectedBackgroundRgb: null,
      guidedWaypoints: [],
      guidedPreviewPath: [],
      guidedPreviewPoints: [],
      inkCheckReport: null,
      colorbarDraft: { ...DEFAULT_COLORBAR_DRAFT },
      heatmapGrid: null,
      heatmapProfile: null,
      heatmapLineDraft: { start: null, end: null, numSamples: 120 },
      activeMeasureVertices: [],
      drawerOpen: false,
      dataSheetOpen: false,
      commandPaletteOpen: false,
      postCommitBanner: null,
      detectedPlotBoxOffer: null,
      activeCurveFit: null,
      datasetFits: {},
      activeIntegration: null,
      activeDerivative: null,
      activeStats: null,
      activeModal: null,
      pendingPdfFile: null,
      toast: null,
    })),

  setProjectTitle: (title) =>
    set((s) => ({
      project: { ...s.project, title, updatedAtIso: new Date().toISOString() },
    })),

  setActiveTool: (activeTool) =>
    set((s) => {
      let activeInspectorTab = s.activeInspectorTab;
      if (activeTool === 'calibrate') activeInspectorTab = 'calibrate';
      else if (activeTool === 'colorbar' || activeTool === 'heatmap-line')
        activeInspectorTab = 'heatmap';
      else if (activeTool === 'measure') activeInspectorTab = 'measure';
      else if (
        activeTool === 'manual-point' ||
        activeTool === 'mask-box' ||
        activeTool === 'mask-brush' ||
        activeTool === 'mask-lasso' ||
        activeTool === 'mask-wand' ||
        activeTool === 'mask-eraser' ||
        activeTool === 'guided-trace' ||
        activeTool === 'template-box' ||
        activeTool === 'eyedropper'
      ) {
        activeInspectorTab = 'extract';
      }
      return {
        activeTool,
        activeInspectorTab,
        ...(activeTool !== 'manual-point'
          ? { cursorSnapPx: null, lastSnapKind: 'none' as const }
          : {}),
      };
    }),

  setActiveInspectorTab: (activeInspectorTab) => set({ activeInspectorTab }),

  setViewport: (zoom, panX, panY) =>
    set({
      zoom: Math.max(0.2, Math.min(32, zoom)),
      panX,
      panY,
    }),

  requestFitToView: () => set((s) => ({ fitRequestTick: s.fitRequestTick + 1 })),
  toggleMagneticSnap: () => set((s) => ({ magneticSnap: !s.magneticSnap })),
  toggleExtendedCrosshair: () => set((s) => ({ extendedCrosshair: !s.extendedCrosshair })),
  toggleGridOverlay: () => set((s) => ({ showGridOverlay: !s.showGridOverlay })),
  toggleVerificationOverlay: () =>
    set((s) => ({ showVerificationOverlay: !s.showVerificationOverlay })),
  toggleMaskOverlay: () => set((s) => ({ showMaskOverlay: !s.showMaskOverlay })),
  setLoupeZoom: (loupeZoom) => set({ loupeZoom }),
  setBrushRadiusPx: (brushRadiusPx) =>
    set({ brushRadiusPx: Math.max(2, Math.min(80, brushRadiusPx)) }),
  setWandToleranceDeltaE: (wandToleranceDeltaE) =>
    set({ wandToleranceDeltaE: Math.max(1, Math.min(60, wandToleranceDeltaE)) }),

  setCursorTelemetry: (cursorPx, cursorRgb, cursorSnapPx = null) =>
    set((s) => {
      const samePx =
        s.cursorPx === cursorPx ||
        (s.cursorPx !== null &&
          cursorPx !== null &&
          s.cursorPx.px === cursorPx.px &&
          s.cursorPx.py === cursorPx.py);
      const sameRgb =
        s.cursorRgb === cursorRgb ||
        (s.cursorRgb !== null &&
          cursorRgb !== null &&
          s.cursorRgb.r === cursorRgb.r &&
          s.cursorRgb.g === cursorRgb.g &&
          s.cursorRgb.b === cursorRgb.b);
      const sameSnap =
        s.cursorSnapPx === cursorSnapPx ||
        (s.cursorSnapPx !== null &&
          cursorSnapPx !== null &&
          s.cursorSnapPx.px === cursorSnapPx.px &&
          s.cursorSnapPx.py === cursorSnapPx.py);
      const nextSnapKind =
        cursorPx === null || cursorSnapPx === null ? 'none' : s.lastSnapKind;
      if (samePx && sameRgb && sameSnap && s.lastSnapKind === nextSnapKind) {
        return s;
      }
      return {
        cursorPx,
        cursorRgb,
        cursorSnapPx,
        lastSnapKind: nextSnapKind,
      };
    }),
  setSelectedPinId: (selectedPinId) =>
    set((s) => ({
      selectedPinId,
      selectedPointIds: selectedPinId ? [] : s.selectedPointIds,
    })),
  setSelectedPointId: (selectedPointId) =>
    set((s) => ({
      selectedPointId,
      selectedPointIds: selectedPointId ? [] : s.selectedPointIds,
    })),
  setSelectedPointIds: (ids) => {
    const unique = Array.from(new Set(ids));
    set((s) => ({
      selectedPointIds: unique,
      selectedPointId: unique.length > 0 ? null : s.selectedPointId,
      selectedPinId: unique.length > 0 ? null : s.selectedPinId,
    }));
  },
  clearSelectedPoints: () => set({ selectedPointIds: [] }),

  deleteSelectedPoints: () => {
    const state = get();
    if (state.selectedPointIds.length === 0) return;
    const idSet = new Set(state.selectedPointIds);
    let matchCount = 0;
    for (const ds of state.project.datasets) {
      for (const pt of ds.points) {
        if (idSet.has(pt.id)) matchCount += 1;
      }
    }
    if (matchCount === 0) {
      set({ selectedPointIds: [] });
      return;
    }
    const countLabel = `${matchCount} ${matchCount === 1 ? 'point' : 'points'}`;
    get().pushHistorySnapshot(`Delete ${countLabel}`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) => ({
          ...d,
          points: d.points.filter((pt) => !idSet.has(pt.id)),
        })),
      },
      selectedPointIds: [],
      selectedPointId:
        s.selectedPointId && idSet.has(s.selectedPointId) ? null : s.selectedPointId,
      toast: { text: `Deleted ${countLabel}.`, tone: 'info' },
    }));
    get().recomputeActiveAnalysis();
  },

  toggleExcludeSelectedPoints: () => {
    const state = get();
    if (state.selectedPointIds.length === 0) return;
    const idSet = new Set(state.selectedPointIds);
    let matchCount = 0;
    let hasIncluded = false;
    for (const ds of state.project.datasets) {
      for (const pt of ds.points) {
        if (idSet.has(pt.id)) {
          matchCount += 1;
          if (!pt.excluded) hasIncluded = true;
        }
      }
    }
    if (matchCount === 0) {
      set({ selectedPointIds: [] });
      return;
    }
    const shouldExclude = hasIncluded;
    const countLabel = `${matchCount} ${matchCount === 1 ? 'point' : 'points'}`;
    get().pushHistorySnapshot(`Toggle exclude on ${countLabel}`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) => ({
          ...d,
          points: d.points.map((pt) =>
            idSet.has(pt.id)
              ? {
                  ...pt,
                  excluded: shouldExclude,
                  excludeReason: shouldExclude ? 'Excluded by user' : undefined,
                }
              : pt,
          ),
        })),
      },
      toast: {
        text: shouldExclude
          ? `Excluded ${countLabel} from fit.`
          : `Included ${countLabel} in fit.`,
        tone: 'info',
      },
    }));
    get().recomputeActiveAnalysis();
  },

  erasePointsWithinRadius: (px, py, radiusPx, recordHistory = false) => {
    const state = get();
    if (radiusPx <= 0) return 0;
    const r2 = radiusPx * radiusPx;
    const removedIds = new Set<string>();
    for (const ds of state.project.datasets) {
      if (!ds.visible) continue;
      for (const pt of ds.points) {
        const dx = pt.px - px;
        const dy = pt.py - py;
        if (dx * dx + dy * dy <= r2) {
          removedIds.add(pt.id);
        }
      }
    }
    if (removedIds.size === 0) return 0;
    if (recordHistory) {
      get().pushHistorySnapshot('Erase points');
    }
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.visible
            ? { ...d, points: d.points.filter((pt) => !removedIds.has(pt.id)) }
            : d,
        ),
      },
      selectedPointId:
        s.selectedPointId && removedIds.has(s.selectedPointId)
          ? null
          : s.selectedPointId,
      selectedPointIds: s.selectedPointIds.filter((id) => !removedIds.has(id)),
    }));
    get().recomputeActiveAnalysis();
    return removedIds.size;
  },

  commitMultiSeriesExtraction: (entries) => {
    const state = get();
    const validEntries = entries.filter((entry) => entry.points.length > 0);
    if (validEntries.length === 0) {
      get().showToast('No curve points detected to trace.', 'warn');
      return;
    }

    const axis = getActiveAxis(state);
    const curveCount = validEntries.length;
    const curveLabel = `${curveCount} ${curveCount === 1 ? 'curve' : 'curves'}`;
    get().pushHistorySnapshot(`Trace ${curveLabel}`);

    const canReplaceEmptyInitial =
      state.project.datasets.length === 1 &&
      state.project.datasets[0]!.points.length === 0;

    const existingDatasets = canReplaceEmptyInitial ? [] : state.project.datasets;
    const usedNames = new Set(existingDatasets.map((d) => d.name));
    let totalPoints = 0;

    const createdDatasets: Dataset[] = validEntries.map((entry, idx) => {
      const styleIdx = existingDatasets.length + idx;
      const preset = SERIES_PALETTE[styleIdx % SERIES_PALETTE.length]!;

      let resolvedName = entry.name.trim() || `Series ${styleIdx + 1}`;
      if (usedNames.has(resolvedName)) {
        let suffix = styleIdx + 1;
        while (usedNames.has(`Series ${suffix}`)) {
          suffix += 1;
        }
        resolvedName = `Series ${suffix}`;
      }
      usedNames.add(resolvedName);

      const points: DigitizedPoint[] = entry.points.map((cand) => {
        const coord = pixelToData(axis, cand.px, cand.py, state.project.axisSystems);
        let lowerValue: number | undefined;
        if (cand.lowerPy !== undefined) {
          const lowerCoord = pixelToData(
            axis,
            cand.px,
            cand.lowerPy,
            state.project.axisSystems,
          );
          if (lowerCoord) lowerValue = lowerCoord.y;
        }
        return {
          id: createId('pt'),
          px: cand.px,
          py: cand.py,
          x: coord?.x ?? cand.px,
          y: coord?.y ?? cand.py,
          z: coord?.z ?? null,
          origin: cand.origin,
          areaPx: cand.areaPx,
          moment: cand.moment,
          lowerValue,
          label: cand.label,
          confidenceDeltaE: cand.confidenceDeltaE,
          excluded: false,
        };
      });

      totalPoints += points.length;

      return {
        id: createId('ds'),
        name: resolvedName,
        axisSystemId: axis.id,
        color: entry.colorHex || preset.color,
        markerShape: preset.markerShape,
        lineDash: preset.lineDash,
        visible: true,
        uncertaintyType: 'unspecified',
        points,
      };
    });

    const nextDatasets = [...existingDatasets, ...createdDatasets];
    const firstCreated = createdDatasets[0]!;
    const bannerTargetName =
      createdDatasets.length === 1
        ? firstCreated.name
        : `${createdDatasets.length} series`;

    set({
      project: {
        ...state.project,
        updatedAtIso: new Date().toISOString(),
        datasets: nextDatasets,
        activeDatasetId: firstCreated.id,
      },
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      livePreviewEnabled: false,
      selectedPinId: null,
      selectedPointId: null,
      selectedPointIds: [],
      postCommitBanner: {
        datasetName: bannerTargetName,
        count: totalPoints,
      },
      drawerOpen: true,
      toast: {
        text: `Traced ${curveLabel} (${totalPoints} ${totalPoints === 1 ? 'point' : 'points'}).`,
        tone: 'verified',
      },
    });
    get().recomputeActiveAnalysis();
  },

  selectAxisSystem: (axisId) =>
    set((s) => {
      if (!s.project.axisSystems.some((a) => a.id === axisId)) return s;
      return {
        project: { ...s.project, activeAxisSystemId: axisId },
        selectedPinId: null,
      };
    }),

  addAxisSystem: (plotType, sharedXAxisId) => {
    get().pushHistorySnapshot(sharedXAxisId ? 'Add Dual-Y axis' : 'Add axis system');
    set((s) => {
      const idx = s.project.axisSystems.length + 1;
      const meta = getPlotTypeMeta(plotType);
      const name = sharedXAxisId
        ? `Secondary Y (${idx})`
        : `${meta.label} ${idx}`;
      const newAxis = solveAxisSystem(
        createDefaultAxisSystem(
          plotType,
          name,
          sharedXAxisId,
          s.processedImageData?.height,
        ),
        s.project.axisSystems,
      );
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          axisSystems: [...s.project.axisSystems, newAxis],
          activeAxisSystemId: newAxis.id,
        },
        activeInspectorTab: 'calibrate',
        activeTool: 'calibrate',
        selectedPinId: null,
        toast: { text: `Added axis system: ${name}`, tone: 'info' },
      };
    });
  },

  addDualYAxis: () => {
    const active = getActiveAxis(get());
    get().addAxisSystem('xy', active.plotType === 'xy' ? active.id : undefined);
  },

  deleteAxisSystem: (axisId) => {
    const state = get();
    if (state.project.axisSystems.length <= 1) return;
    get().pushHistorySnapshot('Delete axis system');
    set((s) => {
      const remaining = s.project.axisSystems.filter((a) => a.id !== axisId);
      const fallbackId = remaining[0]!.id;
      const nextActive =
        s.project.activeAxisSystemId === axisId
          ? fallbackId
          : s.project.activeAxisSystemId;
      const reboundDatasets = s.project.datasets.map((d) =>
        d.axisSystemId === axisId ? { ...d, axisSystemId: fallbackId } : d,
      );
      const solved = solveAllAndRecalibrate(
        remaining,
        reboundDatasets,
        s.project.measurements,
      );
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          axisSystems: solved.axisSystems,
          activeAxisSystemId: nextActive,
          datasets: solved.datasets,
          measurements: solved.measurements,
        },
        selectedPinId: null,
      };
    });
    get().recomputeActiveAnalysis();
  },

  updateAxisSystem: (axisId, updater, recordHistory = true, historyLabel = 'Update calibration') => {
    if (recordHistory) get().pushHistorySnapshot(historyLabel);
    set((s) => {
      const updatedAxes = s.project.axisSystems.map((ax) =>
        ax.id === axisId ? updater(ax) : ax,
      );
      const solved = solveAllAndRecalibrate(
        updatedAxes,
        s.project.datasets,
        s.project.measurements,
      );
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          axisSystems: solved.axisSystems,
          datasets: solved.datasets,
          measurements: solved.measurements,
        },
      };
    });
    get().recomputeActiveAnalysis();
  },

  placeCalibrationPinAt: (px, py) => {
    const state = get();
    const axis = getActiveAxis(state);
    if (axis.plotType === 'image') return;

    const isHomographyXY =
      (axis.plotType === 'xy' || axis.plotType === 'heatmap') &&
      axis.calibrationModel === 'homography';

    let newPin: CalibrationPin | null = null;

    if (isHomographyXY) {
      const cornerCount = axis.pins.filter((p) => p.role === 'corner').length;
      const spec = HOMOGRAPHY_CORNER_SPECS[cornerCount];
      newPin = {
        id: createId('pin'),
        role: 'corner',
        px,
        py,
        valX: spec?.defaultValX ?? cornerCount * 5,
        valY: spec?.defaultValY ?? 0,
        rawInputX: String(spec?.defaultValX ?? cornerCount * 5),
        rawInputY: String(spec?.defaultValY ?? 0),
      };
    } else {
      const meta = getPlotTypeMeta(axis.plotType);
      // Skip X1/X2 if Dual-Y inherits X from sharedXAxisId
      const requiredSpecs =
        axis.sharedXAxisId && axis.plotType === 'xy'
          ? meta.pinSpecs.filter((sp) => sp.role === 'y1' || sp.role === 'y2')
          : meta.pinSpecs;

      const missing = requiredSpecs.find(
        (sp) => !axis.pins.some((existing) => existing.role === sp.role),
      );
      if (missing) {
        newPin = {
          id: createId('pin'),
          role: missing.role,
          px,
          py,
          valX: missing.defaultValX,
          valY: missing.defaultValY,
          rawInputX: missing.defaultValX !== undefined ? String(missing.defaultValX) : undefined,
          rawInputY: missing.defaultValY !== undefined ? String(missing.defaultValY) : undefined,
        };
      } else if (axis.plotType === 'xy' || axis.plotType === 'heatmap') {
        // Extra corner point upgrades user to overdetermined homography if desired
        newPin = {
          id: createId('pin'),
          role: 'corner',
          px,
          py,
          valX: 0,
          valY: 0,
          rawInputX: '0',
          rawInputY: '0',
        };
      }
    }

    if (!newPin) {
      get().showToast(
        'All calibration pins for this plot type are placed. Drag existing pins to refine.',
        'info',
      );
      return;
    }

    const pinToAdd = newPin;
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        pins: [...ax.pins, pinToAdd],
      }),
      true,
      'Place calibration pin',
    );
    set({
      selectedPinId: pinToAdd.id,
      selectedPointId: null,
      detectedPlotBoxOffer: null,
    });
  },

  moveCalibrationPin: (pinId, px, py, recordHistory = false) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        pins: ax.pins.map((p) => (p.id === pinId ? { ...p, px, py } : p)),
      }),
      recordHistory,
      'Move calibration pin',
    );
  },

  updateCalibrationPinValues: (pinId, patch) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        pins: ax.pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)),
      }),
      true,
      'Edit pin value',
    );
  },

  removeCalibrationPin: (pinId) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        pins: ax.pins.filter((p) => p.id !== pinId),
      }),
      true,
      'Remove calibration pin',
    );
    if (get().selectedPinId === pinId) {
      set({ selectedPinId: null });
    }
  },

  clearCalibrationPins: () => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({ ...ax, pins: [] }),
      true,
      'Clear calibration pins',
    );
    set({ selectedPinId: null });
  },

  addAxisBreak: (axisDir, segment) => {
    const axis = getActiveAxis(get());
    const w = get().processedImageData?.width ?? 600;
    const h = get().processedImageData?.height ?? 400;
    const newBreak: AxisBreakSegment = {
      id: createId('brk'),
      p1: segment?.p1 ?? (axisDir === 'x' ? { px: w * 0.55, py: h * 0.85 } : { px: w * 0.12, py: h * 0.45 }),
      p2: segment?.p2 ?? (axisDir === 'x' ? { px: w * 0.9, py: h * 0.85 } : { px: w * 0.12, py: h * 0.12 }),
      v1: segment?.v1 ?? 100,
      v2: segment?.v2 ?? 200,
      rawV1: segment?.rawV1 ?? '100',
      rawV2: segment?.rawV2 ?? '200',
    };
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        breaks: {
          x: axisDir === 'x' ? [...(ax.breaks?.x ?? []), newBreak] : ax.breaks?.x ?? [],
          y: axisDir === 'y' ? [...(ax.breaks?.y ?? []), newBreak] : ax.breaks?.y ?? [],
        },
      }),
      true,
    );
  },

  updateAxisBreak: (axisDir, breakId, patch) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        breaks: {
          x:
            axisDir === 'x'
              ? (ax.breaks?.x ?? []).map((b) => (b.id === breakId ? { ...b, ...patch } : b))
              : ax.breaks?.x ?? [],
          y:
            axisDir === 'y'
              ? (ax.breaks?.y ?? []).map((b) => (b.id === breakId ? { ...b, ...patch } : b))
              : ax.breaks?.y ?? [],
        },
      }),
      true,
    );
  },

  removeAxisBreak: (axisDir, breakId) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        breaks: {
          x:
            axisDir === 'x'
              ? (ax.breaks?.x ?? []).filter((b) => b.id !== breakId)
              : ax.breaks?.x ?? [],
          y:
            axisDir === 'y'
              ? (ax.breaks?.y ?? []).filter((b) => b.id !== breakId)
              : ax.breaks?.y ?? [],
        },
      }),
      true,
    );
  },

  applyDetectedPlotBox: (detected) => {
    const state = get();
    const proposedPins = detected?.proposedPins ?? state.detectedPlotBoxOffer;
    if (!proposedPins) return;
    const axis = getActiveAxis(state);
    const existingX1 = axis.pins.find((p) => p.role === 'x1');
    const existingX2 = axis.pins.find((p) => p.role === 'x2');
    const existingY1 = axis.pins.find((p) => p.role === 'y1');
    const existingY2 = axis.pins.find((p) => p.role === 'y2');

    const pins: CalibrationPin[] = [
      {
        id: existingX1?.id ?? createId('pin'),
        role: 'x1',
        px: proposedPins.x1.px,
        py: proposedPins.x1.py,
        valX: existingX1?.valX ?? 0,
        rawInputX: existingX1?.rawInputX ?? '0',
      },
      {
        id: existingX2?.id ?? createId('pin'),
        role: 'x2',
        px: proposedPins.x2.px,
        py: proposedPins.x2.py,
        valX: existingX2?.valX ?? 10,
        rawInputX: existingX2?.rawInputX ?? '10',
      },
      {
        id: existingY1?.id ?? createId('pin'),
        role: 'y1',
        px: proposedPins.y1.px,
        py: proposedPins.y1.py,
        valY: existingY1?.valY ?? 0,
        rawInputY: existingY1?.rawInputY ?? '0',
      },
      {
        id: existingY2?.id ?? createId('pin'),
        role: 'y2',
        px: proposedPins.y2.px,
        py: proposedPins.y2.py,
        valY: existingY2?.valY ?? 10,
        rawInputY: existingY2?.rawInputY ?? '10',
      },
    ];

    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        plotType: ax.plotType === 'heatmap' ? 'heatmap' : 'xy',
        calibrationModel: 'affine',
        pins,
      }),
      true,
      'Apply detected axes',
    );
    set({
      detectedPlotBoxOffer: null,
      selectedPinId: pins[0]!.id,
      selectedPointId: null,
      activeTool: 'calibrate',
      activeInspectorTab: 'calibrate',
    });
    get().showToast(
      detected
        ? `Axes placed (${Math.round(detected.confidence * 100)}% match). Enter X1 and press Enter to step through.`
        : '4 axis pins placed. Enter X1 and press Enter to step through.',
      'verified',
    );
  },

  applyOcrCalibration: (result, options) => {
    const openPopoverIfIncomplete = options?.openPopoverIfIncomplete ?? true;
    const state = get();
    const axis = getActiveAxis(state);
    const proposed = result.plotBox?.proposedPins ?? state.detectedPlotBoxOffer;
    const xFit = result.xFit;
    const yFit = result.yFit;

    if (!xFit && !yFit && !proposed) {
      return false;
    }

    const existingX1 = axis.pins.find((p) => p.role === 'x1');
    const existingX2 = axis.pins.find((p) => p.role === 'x2');
    const existingY1 = axis.pins.find((p) => p.role === 'y1');
    const existingY2 = axis.pins.find((p) => p.role === 'y2');

    const pins: CalibrationPin[] = [];

    if (xFit) {
      pins.push(
        {
          id: existingX1?.id ?? createId('pin'),
          role: 'x1',
          px: xFit.p1.px,
          py: xFit.p1.py,
          valX: xFit.v1,
          rawInputX: formatOcrPinValue(xFit.v1),
        },
        {
          id: existingX2?.id ?? createId('pin'),
          role: 'x2',
          px: xFit.p2.px,
          py: xFit.p2.py,
          valX: xFit.v2,
          rawInputX: formatOcrPinValue(xFit.v2),
        },
      );
    } else if (proposed) {
      pins.push(
        {
          id: existingX1?.id ?? createId('pin'),
          role: 'x1',
          px: proposed.x1.px,
          py: proposed.x1.py,
          valX: existingX1?.valX ?? 0,
          rawInputX: existingX1?.rawInputX ?? '0',
        },
        {
          id: existingX2?.id ?? createId('pin'),
          role: 'x2',
          px: proposed.x2.px,
          py: proposed.x2.py,
          valX: existingX2?.valX ?? 10,
          rawInputX: existingX2?.rawInputX ?? '10',
        },
      );
    }

    if (yFit) {
      pins.push(
        {
          id: existingY1?.id ?? createId('pin'),
          role: 'y1',
          px: yFit.p1.px,
          py: yFit.p1.py,
          valY: yFit.v1,
          rawInputY: formatOcrPinValue(yFit.v1),
        },
        {
          id: existingY2?.id ?? createId('pin'),
          role: 'y2',
          px: yFit.p2.px,
          py: yFit.p2.py,
          valY: yFit.v2,
          rawInputY: formatOcrPinValue(yFit.v2),
        },
      );
    } else if (proposed) {
      pins.push(
        {
          id: existingY1?.id ?? createId('pin'),
          role: 'y1',
          px: proposed.y1.px,
          py: proposed.y1.py,
          valY: existingY1?.valY ?? 0,
          rawInputY: existingY1?.rawInputY ?? '0',
        },
        {
          id: existingY2?.id ?? createId('pin'),
          role: 'y2',
          px: proposed.y2.px,
          py: proposed.y2.py,
          valY: existingY2?.valY ?? 10,
          rawInputY: existingY2?.rawInputY ?? '10',
        },
      );
    }

    if (pins.length === 0) {
      return false;
    }

    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        plotType: ax.plotType === 'heatmap' ? 'heatmap' : 'xy',
        calibrationModel: 'affine',
        xScale: xFit
          ? {
              ...ax.xScale,
              type: xFit.scale,
              logNegative: xFit.scale === 'log10' ? xFit.v1 < 0 && xFit.v2 < 0 : false,
            }
          : ax.xScale,
        yScale: yFit
          ? {
              ...ax.yScale,
              type: yFit.scale,
              logNegative: yFit.scale === 'log10' ? yFit.v1 < 0 && yFit.v2 < 0 : false,
            }
          : ax.yScale,
        pins,
      }),
      true,
      'Auto-calibrate axes',
    );

    const solvedAxis = getActiveAxis(get());

    if (xFit && yFit && solvedAxis.quality.isValid) {
      const summaryText =
        result.summary?.trim() ||
        `X ${formatOcrPinValue(xFit.v1)}..${formatOcrPinValue(xFit.v2)} (${xFit.scale}), Y ${formatOcrPinValue(yFit.v1)}..${formatOcrPinValue(yFit.v2)} (${yFit.scale})`;
      set({
        detectedPlotBoxOffer: null,
        selectedPinId: null,
        selectedPointId: null,
        activeTool: 'pan',
        activeInspectorTab:
          solvedAxis.plotType === 'heatmap' ? 'heatmap' : 'extract',
      });
      get().showToast(`Calibrated automatically: ${summaryText}`, 'verified');
      return true;
    }

    if (xFit || yFit) {
      const firstMissingPin = !xFit
        ? pins.find((p) => p.role === 'x1') ?? pins[0] ?? null
        : pins.find((p) => p.role === 'y1') ?? pins[0] ?? null;
      set({
        detectedPlotBoxOffer: null,
        selectedPinId: openPopoverIfIncomplete ? (firstMissingPin?.id ?? null) : null,
        selectedPointId: null,
        activeTool: 'calibrate',
        activeInspectorTab: 'calibrate',
      });
      get().showToast(
        xFit
          ? 'Read X axis automatically. Confirm Y1 and Y2 to finish calibration.'
          : 'Read Y axis automatically. Confirm X1 and X2 to finish calibration.',
        'info',
      );
      return false;
    }

    const x1Pin = pins.find((p) => p.role === 'x1') ?? pins[0] ?? null;
    set({
      detectedPlotBoxOffer: null,
      selectedPinId: openPopoverIfIncomplete ? (x1Pin?.id ?? null) : null,
      selectedPointId: null,
      activeTool: 'calibrate',
      activeInspectorTab: 'calibrate',
    });
    get().showToast(
      result.plotBox
        ? `Axes placed (${Math.round(result.plotBox.confidence * 100)}% match). Enter X1 and press Enter to step through.`
        : '4 axis pins placed. Enter X1 and press Enter to step through.',
      'verified',
    );
    return false;
  },

  setupAllDetectedPanels: (results) => {
    const validResults = results.filter((r) => r && (r.plotBox || r.xFit || r.yFit));
    if (validResults.length === 0) return 0;

    const state = get();
    get().pushHistorySnapshot(`Setup ${validResults.length} panels`);
    const imgH = state.processedImageData?.height;

    const builtAxes: AxisSystem[] = validResults.map((res, idx) => {
      const ax = createDefaultAxisSystem('xy', `Panel ${idx + 1}`, undefined, imgH);
      const proposed = res.plotBox?.proposedPins;
      const xFit = res.xFit;
      const yFit = res.yFit;
      const pins: CalibrationPin[] = [];

      if (xFit) {
        pins.push(
          { id: createId('pin'), role: 'x1', px: xFit.p1.px, py: xFit.p1.py, valX: xFit.v1, rawInputX: formatOcrPinValue(xFit.v1) },
          { id: createId('pin'), role: 'x2', px: xFit.p2.px, py: xFit.p2.py, valX: xFit.v2, rawInputX: formatOcrPinValue(xFit.v2) },
        );
      } else if (proposed) {
        pins.push(
          { id: createId('pin'), role: 'x1', px: proposed.x1.px, py: proposed.x1.py },
          { id: createId('pin'), role: 'x2', px: proposed.x2.px, py: proposed.x2.py },
        );
      }

      if (yFit) {
        pins.push(
          { id: createId('pin'), role: 'y1', px: yFit.p1.px, py: yFit.p1.py, valY: yFit.v1, rawInputY: formatOcrPinValue(yFit.v1) },
          { id: createId('pin'), role: 'y2', px: yFit.p2.px, py: yFit.p2.py, valY: yFit.v2, rawInputY: formatOcrPinValue(yFit.v2) },
        );
      } else if (proposed) {
        pins.push(
          { id: createId('pin'), role: 'y1', px: proposed.y1.px, py: proposed.y1.py },
          { id: createId('pin'), role: 'y2', px: proposed.y2.px, py: proposed.y2.py },
        );
      }

      return {
        ...ax,
        xScale: xFit
          ? {
              ...ax.xScale,
              type: xFit.scale,
              logNegative: xFit.scale === 'log10' ? xFit.v1 < 0 && xFit.v2 < 0 : false,
            }
          : ax.xScale,
        yScale: yFit
          ? {
              ...ax.yScale,
              type: yFit.scale,
              logNegative: yFit.scale === 'log10' ? yFit.v1 < 0 && yFit.v2 < 0 : false,
            }
          : ax.yScale,
        pins,
      };
    });

    const isDefaultEmptySingle =
      state.project.axisSystems.length === 1 &&
      state.project.axisSystems[0]!.pins.length === 0;

    const nextAxesRaw = isDefaultEmptySingle
      ? builtAxes
      : [...state.project.axisSystems, ...builtAxes];

    const firstPanelId = builtAxes[0]!.id;
    const nextDatasetsRaw = isDefaultEmptySingle
      ? state.project.datasets.map((d) => ({ ...d, axisSystemId: firstPanelId }))
      : state.project.datasets;

    const solved = solveAllAndRecalibrate(
      nextAxesRaw,
      nextDatasetsRaw,
      state.project.measurements,
    );

    // New panels are appended in detection order. Keep unread pins value-less
    // so the solver cannot verify a frame until its actual scales are entered.
    const panels = solved.axisSystems.slice(-builtAxes.length);
    const incomplete = panels.filter((a) => !a.quality.isValid);
    const pending = incomplete[0];
    const missingPin = pending?.pins.find((p) =>
      p.role === 'x1' || p.role === 'x2' ? p.valX === undefined : p.valY === undefined,
    );
    const summary = `Created ${panels.length} panels (${panels.length - incomplete.length}/${panels.length} verified).`;

    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        axisSystems: solved.axisSystems,
        activeAxisSystemId: pending?.id ?? firstPanelId,
        datasets: solved.datasets,
        measurements: solved.measurements,
      },
      detectedPlotBoxOffer: null,
      selectedPinId: missingPin?.id ?? null,
      selectedPointId: null,
      activeTool: pending ? 'calibrate' : 'pan',
      activeInspectorTab: pending ? 'calibrate' : 'extract',
      ...(pending ? { inspectorOpen: true, dataSheetOpen: false } : {}),
      toast: {
        text: pending
          ? `${summary} Confirm axis values for ${incomplete.map((a) => a.name).join(', ')} in Calibrate.`
          : `${summary} Switch panels anytime in Calibrate.`,
        tone: pending ? 'info' : 'verified',
      },
    }));
    get().recomputeActiveAnalysis();
    return builtAxes.length;
  },

  createDerivedSeries: (name, rows, options) => {
    const cleanRows = rows.filter((r) => Number.isFinite(r.x) && Number.isFinite(r.y));
    if (cleanRows.length === 0) return 0;

    const state = get();
    // CSV overlays target the selected panel. Analysis follows the source dataset
    // even when the user has independently selected another panel.
    const axisId = options?.axisSystemId ?? (options?.origin === 'imported'
      ? state.project.activeAxisSystemId
      : getActiveDataset(state).axisSystemId);
    const axis =
      state.project.axisSystems.find((a) => a.id === axisId) ?? getActiveAxis(state);
    const origin: PointOrigin = options?.origin ?? 'interpolated';
    const historyLabel = options?.historyLabel ?? `Create ${name}`;

    const points = cleanRows.map((row) =>
      projectDataPoint(
        { ...row, id: createId('pt'), px: 0, py: 0, origin, excluded: false },
        axis,
        state.project.axisSystems,
      ),
    );

    get().pushHistorySnapshot(historyLabel);

    if (options?.replaceActive) {
      const activeDs = getActiveDataset(state);
      set((s) => ({
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: s.project.datasets.map((d) =>
            d.id === activeDs.id ? { ...d, points } : d,
          ),
        },
        selectedPointId: null,
        selectedPointIds: [],
      }));
    } else {
      const ds = createDefaultDataset(axis.id, state.project.datasets.length, name);
      ds.points = points;
      set((s) => ({
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: [...s.project.datasets, ds],
          activeDatasetId: ds.id,
        },
        selectedPointId: null,
        selectedPointIds: [],
      }));
    }

    get().recomputeActiveAnalysis();
    return points.length;
  },

  autoFlagOutliers: (threshold = 3.5) => {
    const state = get();
    const ds = getActiveDataset(state);
    const outlierIds = detectOutliersMad(ds.points, threshold);
    if (outlierIds.length === 0) {
      get().showToast('No stray outliers found in this series.', 'info');
      return 0;
    }
    const idSet = new Set(outlierIds);
    get().pushHistorySnapshot(`Flag ${outlierIds.length} outliers`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === ds.id
            ? {
                ...d,
                points: d.points.map((p) =>
                  idSet.has(p.id)
                    ? { ...p, excluded: true, excludeReason: 'Auto-flagged outlier (MAD)' }
                    : p,
                ),
              }
            : d,
        ),
      },
      toast: {
        text: `Flagged ${outlierIds.length} stray ${outlierIds.length === 1 ? 'outlier' : 'outliers'} (excluded from fit & export). Press Ctrl+Z to undo.`,
        tone: 'verified',
      },
    }));
    get().recomputeActiveAnalysis();
    return outlierIds.length;
  },

  selectDataset: (datasetId) => {
    set((s) => {
      if (!s.project.datasets.some((d) => d.id === datasetId)) return s;
      return {
        project: { ...s.project, activeDatasetId: datasetId },
        selectedPointId: null,
        selectedPointIds: [],
        postCommitBanner: null,
      };
    });
    get().recomputeActiveAnalysis();
  },

  addDataset: (name) => {
    get().pushHistorySnapshot(name ? `Add ${name}` : 'Add series');
    set((s) => {
      const ds = createDefaultDataset(
        s.project.activeAxisSystemId,
        s.project.datasets.length,
        name,
      );
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: [...s.project.datasets, ds],
          activeDatasetId: ds.id,
        },
        selectedPointId: null,
        postCommitBanner: null,
      };
    });
    get().recomputeActiveAnalysis();
  },

  addNextSeriesAndExtract: () => {
    const state = get();
    const existingNames = new Set(state.project.datasets.map((d) => d.name));
    let n = state.project.datasets.length + 1;
    while (existingNames.has(`Series ${n}`)) {
      n += 1;
    }
    const nextName = `Series ${n}`;
    get().pushHistorySnapshot(`Add ${nextName}`);
    const ds = createDefaultDataset(
      state.project.activeAxisSystemId,
      state.project.datasets.length,
      nextName,
    );
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: [...s.project.datasets, ds],
        activeDatasetId: ds.id,
      },
      selectedPointId: null,
      selectedPinId: null,
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      livePreviewEnabled: false,
      activeInspectorTab: 'extract',
      inspectorOpen: true,
      dataSheetOpen: false,
      postCommitBanner: null,
      toast: {
        text: `Ready for ${nextName}: click a curve color or pick a curve on the image.`,
        tone: 'info',
      },
    }));
    get().recomputeActiveAnalysis();
  },

  updateDataset: (datasetId, patch, recordHistory = true) => {
    if (recordHistory) get().pushHistorySnapshot('Update series');
    set((s) => {
      const updated = s.project.datasets.map((d) =>
        d.id === datasetId ? { ...d, ...patch } : d,
      );
      const axisChanged = patch.axisSystemId !== undefined;
      const finalDatasets = axisChanged
        ? solveAllAndRecalibrate(
            s.project.axisSystems,
            updated,
            s.project.measurements,
          ).datasets
        : updated;
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: finalDatasets,
        },
      };
    });
    get().recomputeActiveAnalysis();
  },

  deleteDataset: (datasetId) => {
    const state = get();
    if (state.project.datasets.length <= 1) return;
    get().pushHistorySnapshot('Delete series');
    set((s) => {
      const remaining = s.project.datasets.filter((d) => d.id !== datasetId);
      const nextActive =
        s.project.activeDatasetId === datasetId
          ? remaining[0]!.id
          : s.project.activeDatasetId;
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: remaining,
          activeDatasetId: nextActive,
        },
        selectedPointId: null,
        selectedPointIds: [],
      };
    });
    get().recomputeActiveAnalysis();
  },

  clearDatasetPoints: (datasetId) => {
    const targetId = datasetId ?? get().project.activeDatasetId;
    get().pushHistorySnapshot('Clear series points');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === targetId ? { ...d, points: [] } : d,
        ),
      },
      selectedPointId: null,
      selectedPointIds: [],
    }));
    get().recomputeActiveAnalysis();
  },

  sortDatasetPoints: (order, datasetId) => {
    const targetId = datasetId ?? get().project.activeDatasetId;
    get().pushHistorySnapshot('Sort points');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === targetId ? { ...d, points: sortPointsList(d.points, order) } : d,
        ),
      },
    }));
  },

  addManualPoint: (px, py) => {
    const state = get();
    const dataset = getActiveDataset(state);
    const axis =
      state.project.axisSystems.find((a) => a.id === dataset.axisSystemId) ??
      getActiveAxis(state);
    const coord = pixelToData(axis, px, py, state.project.axisSystems);

    const pt: DigitizedPoint = {
      id: createId('pt'),
      px,
      py,
      x: coord?.x ?? px,
      y: coord?.y ?? py,
      z: coord?.z ?? null,
      origin: 'manual',
      excluded: false,
    };

    get().pushHistorySnapshot('Add point');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === dataset.id ? { ...d, points: [...d.points, pt] } : d,
        ),
      },
      selectedPointId: null,
      selectedPointIds: [],
      drawerOpen: true,
    }));
    get().recomputeActiveAnalysis();
    return pt.id;
  },

  undoLastPoint: () => {
    const state = get();
    const dataset = getActiveDataset(state);
    if (dataset.points.length === 0) return;

    get().pushHistorySnapshot('Remove last point');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === dataset.id ? { ...d, points: d.points.slice(0, -1) } : d,
        ),
      },
      selectedPointId: null,
      selectedPointIds: [],
      toast: { text: 'Removed last point.', tone: 'info' },
    }));
    get().recomputeActiveAnalysis();
  },

  moveDigitizedPoint: (pointId, px, py, recordHistory = false) => {
    if (recordHistory) get().pushHistorySnapshot('Move point');
    set((s) => {
      const activeDs = getActiveDataset(s);
      const axis =
        s.project.axisSystems.find((a) => a.id === activeDs.axisSystemId) ??
        getActiveAxis(s);
      const coord = pixelToData(axis, px, py, s.project.axisSystems);
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: s.project.datasets.map((d) => {
            if (d.id !== activeDs.id) return d;
            return {
              ...d,
              points: d.points.map((pt) => {
                if (pt.id !== pointId) return pt;
                const moved: DigitizedPoint = {
                  ...pt,
                  px,
                  py,
                  x: coord?.x ?? px,
                  y: coord?.y ?? py,
                  z: coord?.z ?? pt.z,
                };
                return recomputePointErrorBars(moved, axis, s.project.axisSystems);
              }),
            };
          }),
        },
      };
    });
    get().recomputeActiveAnalysis();
  },

  updateDigitizedPointFields: (pointId, patch) => {
    get().pushHistorySnapshot('Edit point');
    set((s) => {
      const activeDs = getActiveDataset(s);
      const axis =
        s.project.axisSystems.find((a) => a.id === activeDs.axisSystemId) ??
        getActiveAxis(s);
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: s.project.datasets.map((d) =>
            d.id === s.project.activeDatasetId
              ? {
                  ...d,
                  points: d.points.map((pt) => {
                    if (pt.id !== pointId) return pt;
                    const updated: DigitizedPoint = { ...pt, ...patch };
                    if (
                      (patch.x !== undefined || patch.y !== undefined) &&
                      patch.px === undefined &&
                      patch.py === undefined &&
                      axis.quality.isValid &&
                      Number.isFinite(updated.x) &&
                      Number.isFinite(updated.y)
                    ) {
                      const projected = dataToPixel(
                        axis,
                        updated.x,
                        updated.y,
                        updated.z ?? undefined,
                        s.project.axisSystems,
                      );
                      if (
                        projected &&
                        Number.isFinite(projected.px) &&
                        Number.isFinite(projected.py)
                      ) {
                        updated.px = projected.px;
                        updated.py = projected.py;
                      }
                    }
                    return updated;
                  }),
                }
              : d,
          ),
        },
      };
    });
    get().recomputeActiveAnalysis();
  },

  toggleExcludePoint: (pointId, reason) => {
    get().pushHistorySnapshot('Toggle point exclusion');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === s.project.activeDatasetId
            ? {
                ...d,
                points: d.points.map((pt) =>
                  pt.id === pointId
                    ? {
                        ...pt,
                        excluded: !pt.excluded,
                        excludeReason: !pt.excluded ? reason ?? 'Excluded by user' : undefined,
                      }
                    : pt,
                ),
              }
            : d,
        ),
      },
    }));
    get().recomputeActiveAnalysis();
  },

  deleteDigitizedPoint: (pointId) => {
    get().pushHistorySnapshot('Delete point');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === s.project.activeDatasetId
            ? { ...d, points: d.points.filter((pt) => pt.id !== pointId) }
            : d,
        ),
      },
      selectedPointId: s.selectedPointId === pointId ? null : s.selectedPointId,
    }));
    get().recomputeActiveAnalysis();
  },

  updatePointErrorBarPx: (pointId, edge, pixelCoord, recordHistory = false) => {
    if (recordHistory) get().pushHistorySnapshot('Adjust error bar');
    set((s) => {
      const ds = getActiveDataset(s);
      const axis =
        s.project.axisSystems.find((a) => a.id === ds.axisSystemId) ??
        getActiveAxis(s);
      return {
        project: {
          ...s.project,
          updatedAtIso: new Date().toISOString(),
          datasets: s.project.datasets.map((d) => {
            if (d.id !== ds.id) return d;
            return {
              ...d,
              points: d.points.map((pt) => {
                if (pt.id !== pointId) return pt;
                const updated: DigitizedPoint = {
                  ...pt,
                  errMirrored: false,
                  errPx: {
                    ...pt.errPx,
                    [edge]: pixelCoord,
                  },
                };
                return recomputePointErrorBars(updated, axis, s.project.axisSystems);
              }),
            };
          }),
        },
      };
    });
  },

  applyErrorBarDetections: (items, options) => {
    const recordHistory = options?.recordHistory ?? true;
    const silent = options?.silent ?? false;
    const validItems = items.filter(
      (it) =>
        it.yTopPy !== undefined ||
        it.yBottomPy !== undefined ||
        it.xLeftPx !== undefined ||
        it.xRightPx !== undefined,
    );
    if (validItems.length === 0) {
      if (!silent) {
        get().showToast('No error bars detected on active dataset points.', 'warn');
      }
      return;
    }
    const itemMap = new Map(validItems.map((it) => [it.pointId, it]));
    if (recordHistory) {
      get().pushHistorySnapshot(`Detect ${validItems.length} error bars`);
    }
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) => {
          const hasAny = d.points.some((pt) => itemMap.has(pt.id));
          if (!hasAny) return d;
          const axis =
            s.project.axisSystems.find((a) => a.id === d.axisSystemId) ??
            getActiveAxis(s);
          return {
            ...d,
            points: d.points.map((pt) => {
              const hit = itemMap.get(pt.id);
              if (!hit) return pt;
              const nextPt: DigitizedPoint = {
                ...pt,
                errMirrored: hit.mirrored,
                errPx: {
                  yTopPy: hit.yTopPy,
                  yBottomPy: hit.yBottomPy,
                  xLeftPx: hit.xLeftPx,
                  xRightPx: hit.xRightPx,
                },
              };
              return recomputePointErrorBars(nextPt, axis, s.project.axisSystems);
            }),
          };
        }),
      },
      ...(silent
        ? {}
        : {
            toast: {
              text: `Detected error bars for ${validItems.length} point${validItems.length === 1 ? '' : 's'}.`,
              tone: 'verified' as const,
            },
          }),
    }));
  },

  selectAdjacentPoint: (delta) => {
    const state = get();
    const ds = getActiveDataset(state);
    if (ds.points.length === 0) return;
    const idx = ds.points.findIndex((p) => p.id === state.selectedPointId);
    const nextIdx =
      idx === -1
        ? delta > 0
          ? 0
          : ds.points.length - 1
        : (idx + delta + ds.points.length) % ds.points.length;
    const pt = ds.points[nextIdx];
    if (pt) set({ selectedPointId: pt.id });
  },

  applyMaskBoxRect: (rect, erase = false) => {
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    get().pushHistorySnapshot(erase ? 'Erase box mask' : 'Apply box mask');
    const mask = state.maskBuffer
      ? new Uint8Array(state.maskBuffer)
      : createMask(img.width, img.height);
    applyBoxMask(mask, img.width, img.height, rect, erase);
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  applyMaskBrushStroke: (from, to, erase = false, recordHistory = false) => {
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    if (recordHistory) get().pushHistorySnapshot(erase ? 'Erase mask' : 'Paint mask');
    const mask = state.maskBuffer
      ? new Uint8Array(state.maskBuffer)
      : createMask(img.width, img.height);
    applyBrushMask(mask, img.width, img.height, from, to, state.brushRadiusPx, erase);
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  applyMaskBrushSegments: (segments, erase = false, recordHistory = false) => {
    if (segments.length === 0) return;
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    if (recordHistory) get().pushHistorySnapshot(erase ? 'Erase mask' : 'Paint mask');
    const mask = state.maskBuffer
      ? new Uint8Array(state.maskBuffer)
      : createMask(img.width, img.height);
    const radius = state.brushRadiusPx;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      applyBrushMask(mask, img.width, img.height, seg.from, seg.to, radius, erase);
    }
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  applyMaskPolygonPoints: (polygon, erase = false) => {
    const state = get();
    const img = state.processedImageData;
    if (!img || polygon.length < 3) return;
    get().pushHistorySnapshot(erase ? 'Erase lasso mask' : 'Apply lasso mask');
    const mask = state.maskBuffer
      ? new Uint8Array(state.maskBuffer)
      : createMask(img.width, img.height);
    applyPolygonMask(mask, img.width, img.height, polygon, erase);
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  invertCurrentMask: () => {
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    get().pushHistorySnapshot('Invert mask');
    const mask = state.maskBuffer
      ? new Uint8Array(state.maskBuffer)
      : createMask(img.width, img.height);
    invertMask(mask);
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  clearCurrentMask: () => {
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    get().pushHistorySnapshot('Clear mask');
    const mask = createMask(img.width, img.height);
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  autoMaskPlotBox: () => {
    const state = get();
    const img = state.processedImageData;
    if (!img) return;
    const axis = getActiveAxis(state);
    const bounds = getAxisBounds(axis, state.project.axisSystems);
    if (!bounds) {
      get().showToast('Calibrate axes first to auto-mask the plot box.', 'warn');
      return;
    }
    const xs = axis.pins.map((p) => p.px);
    const ys = axis.pins.map((p) => p.py);
    if (xs.length < 2 || ys.length < 2) return;
    const margin = state.project.extractionParams.plotBoxMarginPx;
    const minX = Math.max(0, Math.floor(Math.min(...xs) + margin));
    const maxX = Math.min(img.width, Math.ceil(Math.max(...xs) - margin));
    const minY = Math.max(0, Math.floor(Math.min(...ys) + margin));
    const maxY = Math.min(img.height, Math.ceil(Math.max(...ys) - margin));

    if (maxX <= minX || maxY <= minY) return;

    get().pushHistorySnapshot('Auto-mask plot box');
    const mask = createMask(img.width, img.height);
    applyBoxMask(
      mask,
      img.width,
      img.height,
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      false,
    );
    set((s) => ({
      maskBuffer: mask,
      maskVersion: s.maskVersion + 1,
      showMaskOverlay: true,
      toast: { text: 'Applied mask to calibrated plot box.', tone: 'verified' },
    }));
  },

  replaceMaskBuffer: (mask, recordHistory = true) => {
    if (recordHistory) get().pushHistorySnapshot('Update selection mask');
    set((s) => ({ maskBuffer: mask, maskVersion: s.maskVersion + 1 }));
  },

  updateExtractionParams: (updater) =>
    set((s) => {
      const prev = s.project.extractionParams;
      const next = updater(prev);
      const onlyDetectErrorBarsChanged =
        prev.detectErrorBars !== next.detectErrorBars &&
        prev.algorithm === next.algorithm &&
        prev.dxPx === next.dxPx &&
        prev.dyPx === next.dyPx &&
        prev.stepUnit === next.stepUnit &&
        prev.dxData === next.dxData &&
        prev.xMinData === next.xMinData &&
        prev.xMaxData === next.xMaxData &&
        prev.interpolationMethod === next.interpolationMethod &&
        prev.minBlobAreaPx === next.minBlobAreaPx &&
        prev.maxBlobAreaPx === next.maxBlobAreaPx &&
        prev.minCircularity === next.minCircularity &&
        prev.templateThreshold === next.templateThreshold &&
        prev.maxDashGapPx === next.maxDashGapPx &&
        prev.smoothWindow === next.smoothWindow &&
        prev.clipToPlotBox === next.clipToPlotBox &&
        prev.plotBoxMarginPx === next.plotBoxMarginPx &&
        prev.colorFilter === next.colorFilter &&
        prev.templateBox === next.templateBox &&
        prev.customXValues === next.customXValues &&
        prev.seedPoint === next.seedPoint;
      return {
        project: {
          ...s.project,
          extractionParams: next,
        },
        ...(onlyDetectErrorBarsChanged
          ? {}
          : {
              previewPoints: [],
              previewMatchedPixels: 0,
              previewWarnings: [],
              previewDurationMs: null,
            }),
      };
    }),

  setPrimarySwatch: (rgb) =>
    set((s) => ({
      project: {
        ...s.project,
        extractionParams: {
          ...s.project.extractionParams,
          colorFilter: {
            ...s.project.extractionParams.colorFilter,
            swatches: [rgb],
          },
        },
      },
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
    })),

  toggleColorSwatch: (rgb) =>
    set((s) => {
      const current = s.project.extractionParams.colorFilter.swatches;
      const exists = current.some((c) => sameColor(c, rgb));
      let next: RgbColor[];
      if (exists && current.length > 1) {
        next = current.filter((c) => !sameColor(c, rgb));
      } else if (!exists) {
        next = [...current, rgb];
      } else {
        next = current;
      }
      return {
        project: {
          ...s.project,
          extractionParams: {
            ...s.project.extractionParams,
            colorFilter: {
              ...s.project.extractionParams.colorFilter,
              swatches: next,
            },
          },
        },
        previewPoints: [],
        previewMatchedPixels: 0,
        previewWarnings: [],
        previewDurationMs: null,
      };
    }),

  setLivePreviewEnabled: (livePreviewEnabled) =>
    set(() => ({
      livePreviewEnabled,
      ...(livePreviewEnabled
        ? {}
        : {
            previewPoints: [],
            previewMatchedPixels: 0,
            previewWarnings: [],
            previewDurationMs: null,
          }),
    })),

  setPreviewResult: (result) =>
    set((s) => ({
      previewPoints: result.points,
      previewMatchedPixels: result.matchedPixelCount,
      previewWarnings: result.warnings,
      previewDurationMs: result.durationMs,
      postCommitBanner: result.points.length > 0 ? null : s.postCommitBanner,
    })),

  clearPreviewPoints: () =>
    set({
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
    }),

  commitPreviewPoints: (replaceExisting = false) => {
    const state = get();
    if (state.previewPoints.length === 0) return [];
    const ds = getActiveDataset(state);
    const axis =
      state.project.axisSystems.find((a) => a.id === ds.axisSystemId) ??
      getActiveAxis(state);

    const converted: DigitizedPoint[] = state.previewPoints.map((cand) => {
      const coord = pixelToData(axis, cand.px, cand.py, state.project.axisSystems);
      let lowerValue: number | undefined;
      if (cand.lowerPy !== undefined) {
        const lowerCoord = pixelToData(axis, cand.px, cand.lowerPy, state.project.axisSystems);
        if (lowerCoord) lowerValue = lowerCoord.y;
      }
      return {
        id: createId('pt'),
        px: cand.px,
        py: cand.py,
        x: coord?.x ?? cand.px,
        y: coord?.y ?? cand.py,
        z: coord?.z ?? null,
        origin: cand.origin,
        areaPx: cand.areaPx,
        moment: cand.moment,
        lowerValue,
        label: cand.label,
        confidenceDeltaE: cand.confidenceDeltaE,
        excluded: false,
      };
    });

    const countLabel = `${converted.length} ${converted.length === 1 ? 'point' : 'points'}`;
    get().pushHistorySnapshot(`Commit ${countLabel}`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === ds.id
            ? { ...d, points: replaceExisting ? converted : [...d.points, ...converted] }
            : d,
        ),
      },
      previewPoints: [],
      previewMatchedPixels: 0,
      previewWarnings: [],
      previewDurationMs: null,
      postCommitBanner: { datasetName: ds.name, count: converted.length },
      drawerOpen: true,
      toast: {
        text: `Committed ${countLabel} to ${ds.name}.`,
        tone: 'verified',
      },
    }));
    get().recomputeActiveAnalysis();
    return converted;
  },

  setCvBusy: (isCvBusy, cvStatusMessage = null) => set({ isCvBusy, cvStatusMessage }),

  setPaletteResult: (autoPalette, detectedBackgroundRgb) =>
    set((s) => {
      const currentSwatches = s.project.extractionParams.colorFilter.swatches;
      const firstChromatic = autoPalette.find((sw) => {
        if (sw.role !== 'chromatic') return false;
        const lab = rgbToLab(sw.rgb);
        const chroma = Math.hypot(lab.a, lab.b);
        return lab.L <= 90 && chroma >= 14 && !(lab.L < 22 && chroma < 18);
      });
      const shouldAutoPick =
        currentSwatches.length === 1 &&
        currentSwatches[0]?.r === 0 &&
        currentSwatches[0]?.g === 114 &&
        currentSwatches[0]?.b === 178 &&
        firstChromatic !== undefined;
      return {
        autoPalette,
        detectedBackgroundRgb,
        project: shouldAutoPick
          ? {
              ...s.project,
              extractionParams: {
                ...s.project.extractionParams,
                colorFilter: {
                  ...s.project.extractionParams.colorFilter,
                  swatches: [firstChromatic.rgb],
                  threshold: Math.max(8, Math.round(firstChromatic.suggestedDeltaE)),
                },
              },
            }
          : s.project,
      };
    }),

  addGuidedWaypoint: (pt) =>
    set((s) => ({ guidedWaypoints: [...s.guidedWaypoints, pt] })),

  undoGuidedWaypoint: () =>
    set((s) => ({
      guidedWaypoints: s.guidedWaypoints.slice(0, -1),
      guidedPreviewPath: s.guidedWaypoints.length <= 2 ? [] : s.guidedPreviewPath,
      guidedPreviewPoints: s.guidedWaypoints.length <= 2 ? [] : s.guidedPreviewPoints,
    })),

  clearGuidedTrace: () =>
    set({
      guidedWaypoints: [],
      guidedPreviewPath: [],
      guidedPreviewPoints: [],
    }),

  setGuidedPreview: (guidedPreviewPath, guidedPreviewPoints) =>
    set({ guidedPreviewPath, guidedPreviewPoints }),

  commitGuidedTrace: () => {
    const state = get();
    if (state.guidedPreviewPoints.length === 0) return;
    const ds = getActiveDataset(state);
    const axis =
      state.project.axisSystems.find((a) => a.id === ds.axisSystemId) ??
      getActiveAxis(state);
    const pts: DigitizedPoint[] = state.guidedPreviewPoints.map((p) => {
      const coord = pixelToData(axis, p.px, p.py, state.project.axisSystems);
      return {
        id: createId('pt'),
        px: p.px,
        py: p.py,
        x: coord?.x ?? p.px,
        y: coord?.y ?? p.py,
        z: coord?.z ?? null,
        origin: 'guided-trace',
        excluded: false,
      };
    });
    const countLabel = `${pts.length} ${pts.length === 1 ? 'point' : 'points'}`;
    get().pushHistorySnapshot(`Commit ${countLabel}`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: s.project.datasets.map((d) =>
          d.id === ds.id ? { ...d, points: [...d.points, ...pts] } : d,
        ),
      },
      guidedWaypoints: [],
      guidedPreviewPath: [],
      guidedPreviewPoints: [],
      postCommitBanner: { datasetName: ds.name, count: pts.length },
      drawerOpen: true,
      toast: {
        text: `Committed ${countLabel} to ${ds.name}.`,
        tone: 'verified',
      },
    }));
    get().recomputeActiveAnalysis();
  },

  setInkCheckReport: (inkCheckReport) => set({ inkCheckReport }),

  updateColorbarDraft: (patch) =>
    set((s) => ({ colorbarDraft: { ...s.colorbarDraft, ...patch } })),

  setCalibratedColorbar: (colorbar) => {
    const axis = getActiveAxis(get());
    get().updateAxisSystem(
      axis.id,
      (ax) => ({
        ...ax,
        plotType: ax.plotType === 'xy' ? 'heatmap' : ax.plotType,
        colorbar,
      }),
      true,
    );
    get().showToast(
      colorbar.isMonotonic
        ? `Colorbar calibrated (${colorbar.colorSpace.toUpperCase()}, 256 LUT stops).`
        : 'Colorbar calibrated with monotonicity warnings. Inspect LUT audit.',
      colorbar.isMonotonic ? 'verified' : 'warn',
    );
  },

  setHeatmapGrid: (heatmapGrid) => set({ heatmapGrid }),
  setHeatmapProfile: (heatmapProfile) => set({ heatmapProfile }),
  setHeatmapLineDraft: (patch) =>
    set((s) => ({ heatmapLineDraft: { ...s.heatmapLineDraft, ...patch } })),

  commitHeatmapProfileToDataset: () => {
    const state = get();
    const profile = state.heatmapProfile;
    if (!profile || profile.samples.length === 0) return;
    const axis = getActiveAxis(state);
    get().pushHistorySnapshot('Add heatmap slice');
    const newDs = createDefaultDataset(
      axis.id,
      state.project.datasets.length,
      `Heatmap slice ${state.project.datasets.length + 1}`,
    );
    newDs.points = profile.samples
      .filter((sm) => sm.z !== null)
      .map((sm) => ({
        id: createId('pt'),
        px: sm.px,
        py: sm.py,
        x: sm.distanceData,
        y: sm.z ?? 0,
        z: sm.z,
        origin: 'heatmap-slice',
        excluded: sm.outOfGamut,
        excludeReason: sm.outOfGamut ? 'Out of colorbar gamut' : undefined,
        confidenceDeltaE: sm.deltaE,
      }));
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        datasets: [...s.project.datasets, newDs],
        activeDatasetId: newDs.id,
      },
      drawerOpen: true,
      toast: {
        text: `Added 1D heatmap slice (${newDs.points.length} samples) as ${newDs.name}.`,
        tone: 'verified',
      },
    }));
    get().recomputeActiveAnalysis();
  },

  setMeasureKind: (measureKind) => set({ measureKind, activeMeasureVertices: [] }),

  addMeasureVertex: (pt) => {
    const state = get();
    const nextVerts = [...state.activeMeasureVertices, pt];
    const autoFinishCount =
      state.measureKind === 'distance' || state.measureKind === 'circle'
        ? 2
        : state.measureKind === 'angle'
          ? 3
          : null;

    if (autoFinishCount !== null && nextVerts.length >= autoFinishCount) {
      set({ activeMeasureVertices: nextVerts });
      get().finishMeasurement();
    } else {
      set({ activeMeasureVertices: nextVerts });
    }
  },

  finishMeasurement: () => {
    const state = get();
    const verts = state.activeMeasureVertices;
    const minVerts =
      state.measureKind === 'area' || state.measureKind === 'angle' ? 3 : 2;
    if (verts.length < minVerts) {
      set({ activeMeasureVertices: [] });
      return;
    }
    const axis = getActiveAxis(state);
    const label = `${state.measureKind[0]!.toUpperCase()}${state.measureKind.slice(1)} ${state.project.measurements.length + 1}`;
    const unit =
      axis.plotType === 'map'
        ? axis.mapUnit ?? 'units'
        : axis.plotType === 'image'
          ? 'px'
          : axis.xScale.unit || 'units';

    const computed = computeMeasurement(
      {
        id: createId('msr'),
        axisSystemId: axis.id,
        kind: state.measureKind,
        label,
        vertices: verts,
        unit,
      },
      axis,
      state.project.axisSystems,
    );

    get().pushHistorySnapshot(`Add ${state.measureKind} measurement`);
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        measurements: [...s.project.measurements, computed],
      },
      activeMeasureVertices: [],
    }));
  },

  cancelMeasurement: () => set({ activeMeasureVertices: [] }),

  updateMeasurementLabel: (id, label) => {
    get().pushHistorySnapshot('Rename measurement');
    set((s) => ({
      project: {
        ...s.project,
        measurements: s.project.measurements.map((m) =>
          m.id === id ? { ...m, label } : m,
        ),
      },
    }));
  },

  deleteMeasurement: (id) => {
    get().pushHistorySnapshot('Delete measurement');
    set((s) => ({
      project: {
        ...s.project,
        measurements: s.project.measurements.filter((m) => m.id !== id),
      },
    }));
  },

  updateImageEdits: (patch) => {
    const state = get();
    const nextEdits: ImageEditState = {
      ...state.project.imageEdits,
      ...patch,
    };
    get().pushHistorySnapshot('Edit image');

    let processedCanvas = state.processedCanvas;
    let processedImageData = state.processedImageData;
    let maskBuffer = state.maskBuffer;

    if (state.sourceImageElement) {
      const rendered = applyImageEditsToCanvas(state.sourceImageElement, nextEdits);
      processedCanvas = rendered.canvas;
      processedImageData = rendered.imageData;
      if (
        !maskBuffer ||
        maskBuffer.length !== rendered.imageData.width * rendered.imageData.height
      ) {
        maskBuffer = createMask(rendered.imageData.width, rendered.imageData.height);
      }
    }

    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        imageEdits: nextEdits,
      },
      gridCleanedDataUrl: patch.gridRemoved === false ? null : s.gridCleanedDataUrl,
      processedCanvas,
      processedImageData,
      maskBuffer,
      imageVersion: s.imageVersion + 1,
      maskVersion: s.maskVersion + 1,
    }));
  },

  resetImageEdits: () => {
    get().updateImageEdits({ ...DEFAULT_IMAGE_EDITS });
    set({ gridCleanedDataUrl: null });
  },

  applyGridRemovalResult: (result) => {
    const clamped = new Uint8ClampedArray(result.cleanedRgba);
    const imgData = new ImageData(clamped, result.width, result.height);
    const canvas = createCanvasFromImageData(imgData);
    const cleanedDataUrl = canvas ? canvas.toDataURL('image/png') : null;

    get().pushHistorySnapshot('Remove grid lines');
    set((s) => ({
      project: {
        ...s.project,
        updatedAtIso: new Date().toISOString(),
        imageEdits: {
          ...s.project.imageEdits,
          gridRemoved: true,
        },
      },
      processedCanvas: canvas,
      processedImageData: imgData,
      gridCleanedDataUrl: cleanedDataUrl,
      imageVersion: s.imageVersion + 1,
      toast: {
        text: `Removed grid lines (${result.removedPixelCount.toLocaleString()} pixels inpainted, tilt ${result.detectedAngleDeg.toFixed(1)} deg).`,
        tone: 'verified',
      },
    }));
  },

  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setDrawerHeightPx: (drawerHeightPx) =>
    set({ drawerHeightPx: Math.max(160, Math.min(520, drawerHeightPx)) }),

  setFitModel: (fitModel) => {
    set({ fitModel });
    get().recomputeActiveAnalysis();
  },

  setFitPolyDegree: (fitPolyDegree) => {
    set({ fitPolyDegree: Math.max(1, Math.min(6, fitPolyDegree)) });
    get().recomputeActiveAnalysis();
  },

  setFitWeighted: (fitWeighted) => {
    set({ fitWeighted });
    get().recomputeActiveAnalysis();
  },

  setFitCustomFormula: (fitCustomFormula) => {
    set({ fitCustomFormula });
    if (get().fitModel === 'custom') {
      get().recomputeActiveAnalysis();
    }
  },

  setShowFitBand: (showFitBand) => set({ showFitBand }),

  setShowResiduals: (showResiduals) => set({ showResiduals }),

  recomputeActiveAnalysis: () => {
    const state = get();
    const ds = getActiveDataset(state);
    const analysis = computeAnalysisBundle(
      ds,
      state.fitModel,
      state.fitPolyDegree,
      state.fitWeighted,
      state.fitCustomFormula,
    );
    const nextFits = { ...state.datasetFits };
    if (ds) {
      if (analysis.fit) {
        nextFits[ds.id] = analysis.fit;
      } else {
        delete nextFits[ds.id];
      }
    }
    set({
      activeStats: analysis.stats,
      activeCurveFit: analysis.fit,
      datasetFits: nextFits,
      activeIntegration: analysis.integration,
      activeDerivative: analysis.derivative,
    });
  },

  openModal: (activeModal) => set({ activeModal }),
  closeModal: () => set({ activeModal: null }),
  openPdfWithFile: (file) => set({ pendingPdfFile: file, activeModal: 'pdf' }),
  setPendingPdfFile: (pendingPdfFile) => set({ pendingPdfFile }),
  showToast: (text, tone = 'info') => set({ toast: { text, tone } }),
  clearToast: () => set({ toast: null }),
}));

// Quota-safe debounced localStorage auto-save so accidental refresh never loses work
if (typeof window !== 'undefined') {
  let autosaveTimer: number | null = null;
  let lastSavedProject: ProjectDocument | null = null;

  const flushAutosave = () => {
    if (autosaveTimer !== null) {
      window.clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
    const state = useStudioStore.getState();
    const proj = state.project;
    if (!proj.imageDataUrl || proj === lastSavedProject) return;
    if (writeAutosaveProject(proj)) {
      lastSavedProject = proj;
      const nextTitle = proj.title || 'Untitled digitization';
      if (!state.hasSavedSession || state.savedSessionTitle !== nextTitle) {
        useStudioStore.setState({
          hasSavedSession: true,
          savedSessionTitle: nextTitle,
        });
      }
    }
  };

  useStudioStore.subscribe((state, prevState) => {
    if (state.project === prevState.project) return;
    if (!state.project.imageDataUrl) return;
    if (autosaveTimer !== null) {
      window.clearTimeout(autosaveTimer);
    }
    autosaveTimer = window.setTimeout(flushAutosave, 900);
  });

  window.addEventListener('pagehide', flushAutosave);
}
