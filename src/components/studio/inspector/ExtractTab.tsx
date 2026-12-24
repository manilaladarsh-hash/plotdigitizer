import {
  AlertTriangle,
  Check,
  CircleDot,
  Crosshair,
  MoveVertical,
  Pipette,
  Plus,
  RefreshCw,
  Sparkles,
  Spline,
  SquareDashed,
  Table2,
  Undo2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { deltaE76, rgbToLab } from '../../../core/cv/index.ts';
import { useCVActions } from '../../../hooks/useCVWorker.tsx';
import { getActiveDataset, useStudioStore } from '../../../store/studioStore.ts';
import type {
  ColorSpaceMetric,
  DigitizedPoint,
  ExtractionAlgorithm,
  RgbColor,
} from '../../../types/domain.ts';
import type { PaletteSwatch } from '../../../types/worker.ts';
import { DisclosureSection, SegmentedControl } from '../../common/index.ts';

type ExtractMode = 'curve' | 'scatter' | 'manual';
type AlgorithmOptionValue = ExtractionAlgorithm | 'guided-trace';
type PointDensityPreset = 'sparse' | 'balanced' | 'dense';

const POINT_DENSITY_PRESETS: Record<PointDensityPreset, { dxPx: number; dyPx: number }> = {
  sparse: { dxPx: 24, dyPx: 24 },
  balanced: { dxPx: 8, dyPx: 8 },
  dense: { dxPx: 3, dyPx: 3 },
};

function getPointDensityPreset(dxPx: number, dyPx: number): PointDensityPreset {
  const avg = (dxPx + dyPx) / 2;
  if (avg >= 16) return 'sparse';
  if (avg <= 5) return 'dense';
  return 'balanced';
}

function isMarkerAlgorithm(algorithm: ExtractionAlgorithm): boolean {
  return (
    algorithm === 'blob-markers' ||
    algorithm === 'marker-finder' ||
    algorithm === 'template-matcher'
  );
}

function formatCompactCoord(v: number): string {
  if (!Number.isFinite(v)) return '--';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e5 || abs < 1e-3) return v.toExponential(2);
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 10) return v.toFixed(2);
  return Number(v.toPrecision(3)).toString();
}

function countDistinctExtractableSeries(
  palette: PaletteSwatch[],
  backgroundRgb: RgbColor | null,
  includeInteriorDarkInk: boolean,
): number {
  const bgLab = backgroundRgb ? rgbToLab(backgroundRgb) : null;
  const kept: Array<{ lab: ReturnType<typeof rgbToLab>; hueDeg: number; chroma: number }> = [];
  let maxChromaticPixels = 0;

  for (const sw of palette) {
    if (sw.role === 'background') continue;
    const lab = rgbToLab(sw.rgb);
    const chroma = Math.hypot(lab.a, lab.b);
    const distBg = bgLab ? deltaE76(lab, bgLab) : 999;
    // Vivid chromatic curves / dot series
    if (lab.L > 90 || distBg < 14 || chroma < 14 || (lab.L < 22 && chroma < 18)) {
      continue;
    }
    const hueDeg = ((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360;
    const duplicate = kept.some((prev) => {
      if (deltaE76(lab, prev.lab) < 22) return true;
      const rawDiff = Math.abs(hueDeg - prev.hueDeg);
      const hueDiff = Math.min(rawDiff, 360 - rawDiff);
      return hueDiff < 20 && Math.abs(lab.L - prev.lab.L) < 22;
    });
    if (!duplicate) {
      kept.push({ lab, hueDeg, chroma });
      if (sw.pixelCount > maxChromaticPixels) {
        maxChromaticPixels = sw.pixelCount;
      }
      if (kept.length >= 5) break;
    }
  }

  // Count at most one genuine interior dark/black curve or dot series when palette is panel-scoped
  if (includeInteriorDarkInk && kept.length < 5) {
    const minDarkPixels =
      kept.length > 0 ? Math.max(80, Math.round(maxChromaticPixels * 0.12)) : 40;
    const hasInteriorDark = palette.some((sw) => {
      if (sw.role === 'background' || sw.pixelCount < minDarkPixels) return false;
      const lab = rgbToLab(sw.rgb);
      const chroma = Math.hypot(lab.a, lab.b);
      const distBg = bgLab ? deltaE76(lab, bgLab) : 100 - lab.L;
      return (
        lab.L < 42 &&
        chroma < 18 &&
        distBg >= 28 &&
        !kept.some((prev) => deltaE76(lab, prev.lab) < 22)
      );
    });
    if (hasInteriorDark) {
      return kept.length + 1;
    }
  }

  return kept.length;
}

const MODE_CARDS: Array<{
  value: ExtractMode;
  label: string;
  caption: string;
  title: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}> = [
  {
    value: 'curve',
    label: 'Curve',
    caption: 'Lines',
    title: 'Trace continuous solid, dashed, or crossing curves',
    icon: Spline,
  },
  {
    value: 'scatter',
    label: 'Scatter',
    caption: 'Dots',
    title: 'Detect discrete scatter markers and error bars',
    icon: CircleDot,
  },
  {
    value: 'manual',
    label: 'Manual',
    caption: 'Click',
    title: 'Click points yourself with magnetic snap and magnifier',
    icon: Crosshair,
  },
];

const ALGORITHM_OPTIONS: Array<{ value: AlgorithmOptionValue; label: string }> = [
  { value: 'skeleton-ridge', label: 'Trace continuous curve (handles crossings)' },
  { value: 'blob-markers', label: 'Detect scatter markers (dots & symbols)' },
  { value: 'x-step', label: 'Sample along X axis' },
  { value: 'x-step-interp', label: 'Sample along X axis (fill gaps)' },
  { value: 'y-step', label: 'Sample along Y axis' },
  { value: 'averaging-window', label: 'Average pixels on a grid' },
  { value: 'guided-trace', label: 'Click waypoints along curve' },
  { value: 'bar-smart', label: 'Measure bar heights' },
  { value: 'area-fill', label: 'Trace shaded area band' },
  { value: 'template-matcher', label: 'Match custom marker shape' },
  { value: 'pie-wedges', label: 'Measure pie slices' },
  { value: 'radar-vertices', label: 'Trace radar polygon' },
  { value: 'marker-finder', label: 'Detect overlapping scatter markers' },
  { value: 'custom-independents', label: 'Sample at specific X values' },
];

const METRIC_OPTIONS: Array<{ value: ColorSpaceMetric; label: string; max: number }> = [
  { value: 'lab76', label: 'CIELAB Delta-E 76', max: 100 },
  { value: 'ciede2000', label: 'CIEDE2000', max: 100 },
  { value: 'oklab', label: 'Oklab perceptual', max: 100 },
  { value: 'hsv', label: 'HSV cylindrical', max: 100 },
  { value: 'rgb', label: 'RGB Euclidean', max: 300 },
];

function rgbToHex(c: RgbColor): string {
  const h = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function isLightColor(c: RgbColor): boolean {
  const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  return lum > 0.62;
}

function isVeryLightColor(c: RgbColor): boolean {
  const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  return lum > 0.84;
}

function isDarkColor(c: RgbColor): boolean {
  const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  return lum < 0.26;
}

export function ExtractTab() {
  const params = useStudioStore((s) => s.project.extractionParams);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const detectedPlotBoxOffer = useStudioStore((s) => s.detectedPlotBoxOffer);
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const updateExtractionParams = useStudioStore((s) => s.updateExtractionParams);
  const setPrimarySwatch = useStudioStore((s) => s.setPrimarySwatch);
  const toggleColorSwatch = useStudioStore((s) => s.toggleColorSwatch);
  const autoPalette = useStudioStore((s) => s.autoPalette);
  const detectedBackgroundRgb = useStudioStore((s) => s.detectedBackgroundRgb);
  const livePreviewEnabled = useStudioStore((s) => s.livePreviewEnabled);
  const setLivePreviewEnabled = useStudioStore((s) => s.setLivePreviewEnabled);
  const previewPoints = useStudioStore((s) => s.previewPoints);
  const previewMatchedPixels = useStudioStore((s) => s.previewMatchedPixels);
  const previewDurationMs = useStudioStore((s) => s.previewDurationMs);
  const previewWarnings = useStudioStore((s) => s.previewWarnings);
  const addNextSeriesAndExtract = useStudioStore((s) => s.addNextSeriesAndExtract);
  const activeTool = useStudioStore((s) => s.activeTool);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const magneticSnap = useStudioStore((s) => s.magneticSnap);
  const toggleMagneticSnap = useStudioStore((s) => s.toggleMagneticSnap);
  const loupeFollowCursor = useStudioStore((s) => s.loupeFollowCursor);
  const toggleLoupeFollowCursor = useStudioStore((s) => s.toggleLoupeFollowCursor);
  const autoErrorBarsOnManual = useStudioStore((s) => s.autoErrorBarsOnManual);
  const setAutoErrorBarsOnManual = useStudioStore((s) => s.setAutoErrorBarsOnManual);
  const undoLastPoint = useStudioStore((s) => s.undoLastPoint);
  const selectedPointId = useStudioStore((s) => s.selectedPointId);
  const setSelectedPointId = useStudioStore((s) => s.setSelectedPointId);
  const deleteDigitizedPoint = useStudioStore((s) => s.deleteDigitizedPoint);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);
  const brushRadiusPx = useStudioStore((s) => s.brushRadiusPx);
  const setBrushRadiusPx = useStudioStore((s) => s.setBrushRadiusPx);
  const wandToleranceDeltaE = useStudioStore((s) => s.wandToleranceDeltaE);
  const setWandToleranceDeltaE = useStudioStore((s) => s.setWandToleranceDeltaE);
  const autoMaskPlotBox = useStudioStore((s) => s.autoMaskPlotBox);
  const invertCurrentMask = useStudioStore((s) => s.invertCurrentMask);
  const clearCurrentMask = useStudioStore((s) => s.clearCurrentMask);
  const showMaskOverlay = useStudioStore((s) => s.showMaskOverlay);
  const toggleMaskOverlay = useStudioStore((s) => s.toggleMaskOverlay);
  const guidedWaypoints = useStudioStore((s) => s.guidedWaypoints);
  const guidedPreviewPoints = useStudioStore((s) => s.guidedPreviewPoints);
  const undoGuidedWaypoint = useStudioStore((s) => s.undoGuidedWaypoint);
  const clearGuidedTrace = useStudioStore((s) => s.clearGuidedTrace);
  const commitGuidedTrace = useStudioStore((s) => s.commitGuidedTrace);
  const inkCheckReport = useStudioStore((s) => s.inkCheckReport);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);

  const {
    runExtractionNow,
    runTraceAllCurves,
    commitAndOptionallyDetectErrorBars,
    runRemoveGrid,
    runDetectErrorBars,
    runInkCheck,
    runExtractPalette,
  } = useCVActions();

  const uid = useId();
  const modeCardRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeDataset = useMemo(
    () =>
      datasets.find((d) => d.id === activeDatasetId) ??
      getActiveDataset(useStudioStore.getState()),
    [datasets, activeDatasetId],
  );

  const activeAxis = useMemo(
    () => axisSystems.find((a) => a.id === activeAxisSystemId) ?? axisSystems[0],
    [axisSystems, activeAxisSystemId],
  );

  const hasScopedPanelBox = Boolean(
    activeAxis?.quality.isValid || detectedPlotBoxOffer,
  );

  const activeUnappliedPanelNum =
    !activeAxis?.quality.isValid &&
    detectedPlotBoxOffer &&
    (detectedPlotBoxOffer.ocrResult?.panels.length ?? 0) > 1
      ? (detectedPlotBoxOffer.selectedPanelIndex ?? 0) + 1
      : null;

  const extractMode: ExtractMode = useMemo(() => {
    if (activeTool === 'manual-point') return 'manual';
    if (isMarkerAlgorithm(params.algorithm)) return 'scatter';
    return 'curve';
  }, [activeTool, params.algorithm]);

  const extractableSeriesCount = useMemo(
    () =>
      countDistinctExtractableSeries(
        autoPalette,
        detectedBackgroundRgb,
        hasScopedPanelBox,
      ),
    [autoPalette, detectedBackgroundRgb, hasScopedPanelBox],
  );

  const totalSavedPoints = useMemo(
    () => datasets.reduce((sum, ds) => sum + ds.points.length, 0),
    [datasets],
  );

  const recentManualPoints = useMemo(() => {
    const pts = activeDataset.points;
    const start = Math.max(0, pts.length - 6);
    const items: Array<{ point: DigitizedPoint; index: number }> = [];
    for (let i = pts.length - 1; i >= start; i--) {
      items.push({ point: pts[i]!, index: i });
    }
    return items;
  }, [activeDataset.points]);

  const pointDensity = getPointDensityPreset(params.dxPx, params.dyPx);

  const handlePointDensityChange = (preset: PointDensityPreset) => {
    const { dxPx, dyPx } = POINT_DENSITY_PRESETS[preset];
    updateExtractionParams((p) => ({
      ...p,
      dxPx,
      dyPx,
    }));
  };

  const handleModeChange = (nextMode: ExtractMode) => {
    if (nextMode === 'curve') {
      if (activeTool === 'manual-point' || isMarkerAlgorithm(params.algorithm)) {
        updateExtractionParams((p) => ({
          ...p,
          algorithm: 'skeleton-ridge',
        }));
      }
      setActiveTool('pan');
      return;
    }

    if (nextMode === 'scatter') {
      updateExtractionParams((p) => ({
        ...p,
        algorithm: 'blob-markers',
      }));
      setActiveTool('pan');
      return;
    }

    setActiveTool('manual-point');
  };

  const handleModeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % MODE_CARDS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + MODE_CARDS.length) % MODE_CARDS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = MODE_CARDS.length - 1;
    }
    if (nextIndex !== -1) {
      event.preventDefault();
      const target = MODE_CARDS[nextIndex];
      if (target) {
        handleModeChange(target.value);
        modeCardRefs.current[nextIndex]?.focus();
      }
    }
  };

  // Distinguish genuine 0-match preview completions from post-commit clears and unrelated CV tasks
  const [zeroMatchDetected, setZeroMatchDetected] = useState(false);
  const sawFreshZeroPreviewRef = useRef(false);
  const prevPreviewStateRef = useRef<{
    pointsRef: typeof previewPoints;
    count: number;
    durationMs: number | null;
    datasetCount: number;
  }>({
    pointsRef: previewPoints,
    count: previewPoints.length,
    durationMs: previewDurationMs,
    datasetCount: activeDataset.points.length,
  });

  useEffect(() => {
    const prev = prevPreviewStateRef.current;
    const datasetGrew = activeDataset.points.length > prev.datasetCount;
    const previewChanged =
      previewPoints !== prev.pointsRef || previewDurationMs !== prev.durationMs;
    const wasCommitOrClear =
      datasetGrew ||
      (prev.count > 0 &&
        previewPoints.length === 0 &&
        (previewDurationMs === null || previewDurationMs === prev.durationMs));

    if (previewDurationMs === null || previewPoints.length > 0 || wasCommitOrClear) {
      sawFreshZeroPreviewRef.current = false;
      setZeroMatchDetected(false);
    } else if (previewChanged && (previewMatchedPixels === 0 || previewPoints.length === 0)) {
      sawFreshZeroPreviewRef.current = true;
    }

    if (!isCvBusy && sawFreshZeroPreviewRef.current) {
      sawFreshZeroPreviewRef.current = false;
      setZeroMatchDetected(true);
    }

    prevPreviewStateRef.current = {
      pointsRef: previewPoints,
      count: previewPoints.length,
      durationMs: previewDurationMs,
      datasetCount: activeDataset.points.length,
    };
  }, [
    previewPoints,
    previewMatchedPixels,
    previewDurationMs,
    isCvBusy,
    activeDataset.points.length,
  ]);

  const metricSpec =
    METRIC_OPTIONS.find((m) => m.value === params.colorFilter.metric) ?? METRIC_OPTIONS[0]!;
  const primarySwatch = params.colorFilter.swatches[0] ?? { r: 0, g: 114, b: 178 };

  const tolPct = Math.max(
    0,
    Math.min(100, ((params.colorFilter.threshold - 1) / (metricSpec.max - 1)) * 100),
  );
  const brushPct = Math.max(0, Math.min(100, ((brushRadiusPx - 2) / 62) * 100));
  const wandPct = Math.max(0, Math.min(100, ((wandToleranceDeltaE - 2) / 48) * 100));

  const selectedAlgorithmValue: AlgorithmOptionValue =
    activeTool === 'guided-trace' ? 'guided-trace' : params.algorithm;

  const handleAlgorithmChange = (value: AlgorithmOptionValue) => {
    if (value === 'guided-trace') {
      setActiveTool('guided-trace');
      return;
    }
    if (activeTool === 'guided-trace' || activeTool === 'manual-point') {
      setActiveTool('pan');
    }
    updateExtractionParams((p) => ({
      ...p,
      algorithm: value,
    }));
  };

  const handleBroadenSensitivity = () => {
    const nextThreshold = Math.min(metricSpec.max, params.colorFilter.threshold + 10);
    updateExtractionParams((p) => ({
      ...p,
      colorFilter: {
        ...p.colorFilter,
        threshold: nextThreshold,
      },
    }));
    if (!livePreviewEnabled) {
      setLivePreviewEnabled(true);
    } else if (nextThreshold === params.colorFilter.threshold) {
      void runExtractionNow(false);
    }
  };

  const handleSwatchSelect = (
    rgb: RgbColor,
    suggestedDeltaE: number,
    shiftKey: boolean,
  ) => {
    const nextThreshold = Math.max(6, Math.round(suggestedDeltaE));
    const alreadySingleSelected =
      !shiftKey &&
      params.colorFilter.swatches.length === 1 &&
      Math.abs(params.colorFilter.swatches[0]!.r - rgb.r) <= 3 &&
      Math.abs(params.colorFilter.swatches[0]!.g - rgb.g) <= 3 &&
      Math.abs(params.colorFilter.swatches[0]!.b - rgb.b) <= 3;

    if (alreadySingleSelected && livePreviewEnabled) {
      if (previewPoints.length === 0) {
        void runExtractionNow(false);
      }
      return;
    }

    if (shiftKey) {
      toggleColorSwatch(rgb);
    } else {
      setPrimarySwatch(rgb);
      updateExtractionParams((p) => ({
        ...p,
        colorFilter: {
          ...p.colorFilter,
          threshold: nextThreshold,
        },
      }));
    }

    if (!livePreviewEnabled) {
      setLivePreviewEnabled(true);
    }
  };

  const showMultiCurveShortcut =
    extractMode !== 'manual' &&
    activeDataset.points.length > 0 &&
    previewPoints.length === 0 &&
    guidedPreviewPoints.length === 0 &&
    !zeroMatchDetected;

  const isScatterMode = extractMode === 'scatter';
  const isManualMode = extractMode === 'manual';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12px]">
        {/* 3-Way Visual Mode Switcher */}
        <div className="space-y-2 pb-3.5">
          <div className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
            How would you like to extract?
          </div>
          <div
            role="radiogroup"
            aria-label="Extraction mode"
            className="grid grid-cols-3 gap-1 rounded-[12px] bg-[var(--bg-subtle)] p-1"
          >
            {MODE_CARDS.map((card, index) => {
              const Icon = card.icon;
              const isSelected = extractMode === card.value;
              return (
                <button
                  key={card.value}
                  ref={(el) => {
                    modeCardRefs.current[index] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-label={card.label}
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  title={card.title}
                  onClick={() => handleModeChange(card.value)}
                  onKeyDown={(e) => handleModeKeyDown(e, index)}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[9px] px-1.5 py-2 text-center transition-interactive select-none ${
                    isSelected
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-segment)] ring-1 ring-[var(--accent)]/25'
                      : 'bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Icon
                    aria-hidden={true}
                    className={`h-4 w-4 shrink-0 ${
                      isSelected ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'
                    }`}
                  />
                  <span
                    className={`text-[11.5px] leading-tight whitespace-nowrap ${
                      isSelected ? 'font-semibold text-[var(--ink-primary)]' : 'font-medium'
                    }`}
                  >
                    {card.label}
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-[10px] leading-none text-[var(--ink-tertiary)]"
                  >
                    {card.caption}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* MODE 3: MANUAL DIGITIZING COCKPIT */}
        {isManualMode ? (
          <div className="space-y-3.5 pb-2">
            <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
              Click directly on data points in the figure. Hold Alt to place freely without snap.
            </p>

            {/* Precision Assist Switches */}
            <div className="space-y-2.5 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5">
              <label className="flex cursor-pointer items-center justify-between gap-2.5">
                <span className="min-w-0">
                  <span className="block font-medium text-[var(--ink-primary)]">
                    Magnetic snap
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--ink-secondary)]">
                    Lock onto dot centers &amp; curve ridges
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={magneticSnap}
                  onChange={toggleMagneticSnap}
                  className="rams-switch"
                />
              </label>

              <hr className="rams-divider" />

              <label className="flex cursor-pointer items-center justify-between gap-2.5">
                <span className="min-w-0">
                  <span className="block font-medium text-[var(--ink-primary)]">
                    Follow-cursor magnifier
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--ink-secondary)]">
                    Float live zoom lens near your pointer
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={loupeFollowCursor}
                  onChange={toggleLoupeFollowCursor}
                  className="rams-switch"
                />
              </label>

              <hr className="rams-divider" />

              <label className="flex cursor-pointer items-center justify-between gap-2.5">
                <span className="min-w-0">
                  <span className="block font-medium text-[var(--ink-primary)]">
                    Auto error bars on click
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--ink-secondary)]">
                    Measure whiskers right after each click
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={autoErrorBarsOnManual}
                  onChange={(e) => setAutoErrorBarsOnManual(e.target.checked)}
                  className="rams-switch"
                />
              </label>
            </div>

            {/* Quick Manual Actions */}
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={undoLastPoint}
                  disabled={activeDataset.points.length === 0}
                  title="Undo last placed point (Backspace)"
                  className="rams-btn-subtle rams-btn-sm justify-center"
                >
                  <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Undo last</span>
                </button>
                <button
                  type="button"
                  onClick={addNextSeriesAndExtract}
                  className="rams-btn-subtle rams-btn-sm justify-center"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>New series</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => void runDetectErrorBars()}
                disabled={activeDataset.points.length === 0 || isCvBusy}
                className="rams-btn-subtle rams-btn-sm w-full justify-center"
              >
                <MoveVertical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Detect all error bars</span>
              </button>
            </div>

            {/* Recent Points Mini-List */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--ink-primary)]">
                  Recent points
                </span>
                <span className="rams-badge tabular-nums">
                  {activeDataset.points.length} saved
                </span>
              </div>

              {recentManualPoints.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/50 px-3 py-4 text-center text-[11.5px] text-[var(--ink-secondary)]">
                  Click your first point on the figure.
                </div>
              ) : (
                <div className="space-y-1 rounded-[10px] bg-[var(--bg-subtle)] p-1.5">
                  {recentManualPoints.map(({ point, index }) => {
                    const isSelected = selectedPointId === point.id;
                    const hasErrorBars =
                      point.yErrPlus !== undefined ||
                      point.yErrMinus !== undefined ||
                      point.xErrPlus !== undefined ||
                      point.xErrMinus !== undefined;
                    return (
                      <div
                        key={point.id}
                        className={`flex items-center gap-1 rounded-[7px] px-1.5 py-1 transition-surface ${
                          isSelected
                            ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30'
                            : 'hover:bg-[var(--bg-surface)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedPointId(point.id)}
                          aria-label={`Highlight point #${index + 1} on figure`}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left tabular-nums"
                        >
                          <span className="w-7 shrink-0 text-[11px] font-semibold text-[var(--ink-tertiary)]">
                            #{index + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--ink-primary)]">
                            <span className="text-[var(--ink-tertiary)]">x </span>
                            <span className="font-medium">{formatCompactCoord(point.x)}</span>
                            <span className="ml-2 text-[var(--ink-tertiary)]">y </span>
                            <span className="font-medium">{formatCompactCoord(point.y)}</span>
                          </span>
                          {hasErrorBars && (
                            <span
                              title="Error bars measured"
                              className="shrink-0 text-[10.5px] font-semibold text-[var(--accent)]"
                            >
                              +/-
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteDigitizedPoint(point.id)}
                          aria-label={`Delete point #${index + 1}`}
                          title="Delete point"
                          className="rams-icon-btn h-6 w-6 shrink-0"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* MODES 1 & 2: CURVE & SCATTER AUTOMATIC EXTRACTION */
          <>
            <div className="space-y-3.5 pb-3.5">
              {/* Guided trace inline panel when active */}
              {(activeTool === 'guided-trace' || guidedWaypoints.length > 0) && (
                <div className="space-y-2 rounded-[10px] bg-[var(--accent-soft)] p-3">
                  <div className="flex items-center justify-between font-medium text-[var(--ink-primary)]">
                    <span>Click waypoints along curve</span>
                    <span className="tabular-nums font-semibold text-[var(--accent)]">
                      {guidedWaypoints.length} pts
                    </span>
                  </div>
                  <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                    Click sequential waypoints along a curve. Press Enter or Commit to save{' '}
                    {guidedPreviewPoints.length} traced points.
                  </p>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={undoGuidedWaypoint}
                      disabled={guidedWaypoints.length === 0}
                      className="rams-btn-subtle rams-btn-sm"
                    >
                      Undo
                    </button>
                    <button
                      type="button"
                      onClick={clearGuidedTrace}
                      className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={commitGuidedTrace}
                      disabled={guidedPreviewPoints.length === 0}
                      className="rams-btn-accent rams-btn-sm ml-auto"
                    >
                      Commit trace
                    </button>
                  </div>
                </div>
              )}

              {/* Detected Colors + 1-Click Picker */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-medium text-[var(--ink-primary)]">
                      {isScatterMode ? 'Dot color' : 'Curve color'}
                    </span>
                    {activeUnappliedPanelNum !== null && (
                      <span className="rams-badge shrink-0 tabular-nums">
                        Panel {activeUnappliedPanelNum}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <label
                      title="Custom target color"
                      className="rams-icon-btn relative h-7 w-7 cursor-pointer overflow-hidden"
                    >
                      <span
                        aria-hidden="true"
                        className="h-4 w-4 rounded-full border border-[var(--border-strong)]"
                        style={{
                          backgroundColor: rgbToHex(primarySwatch),
                          boxShadow: isDarkColor(primarySwatch)
                            ? 'inset 0 0 0 1px rgba(255, 255, 255, 0.28)'
                            : undefined,
                        }}
                      />
                      <input
                        type="color"
                        aria-label="Pick target RGB color"
                        value={rgbToHex(primarySwatch)}
                        onChange={(e) => {
                          setPrimarySwatch(hexToRgb(e.target.value));
                          if (!livePreviewEnabled) setLivePreviewEnabled(true);
                        }}
                        className="absolute inset-0 cursor-pointer opacity-0"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => void runExtractPalette()}
                      aria-label="Refresh detected figure palette"
                      title="Re-detect figure colors"
                      className="rams-icon-btn h-7 w-7"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {autoPalette.length === 0 ? (
                    <span className="text-[11.5px] text-[var(--ink-secondary)]">
                      {isScatterMode ? 'Detecting dot colors...' : 'Detecting curve colors...'}
                    </span>
                  ) : (
                    autoPalette.map((sw, idx) => {
                      const isActive = params.colorFilter.swatches.some(
                        (c) =>
                          Math.abs(c.r - sw.rgb.r) <= 3 &&
                          Math.abs(c.g - sw.rgb.g) <= 3 &&
                          Math.abs(c.b - sw.rgb.b) <= 3,
                      );
                      const lightSwatch = isLightColor(sw.rgb);
                      const veryLightSwatch = isVeryLightColor(sw.rgb);
                      const darkSwatch = isDarkColor(sw.rgb);
                      const swatchRimShadow = darkSwatch
                        ? 'inset 0 0 0 1.25px rgba(255, 255, 255, 0.30)'
                        : veryLightSwatch
                          ? 'inset 0 0 0 1px rgba(17, 18, 20, 0.16)'
                          : undefined;
                      return (
                        <button
                          key={`${sw.hex}-${idx}`}
                          type="button"
                          onClick={(e) =>
                            handleSwatchSelect(sw.rgb, sw.suggestedDeltaE, e.shiftKey)
                          }
                          aria-label={`Select color ${sw.hex} (${sw.role})`}
                          aria-pressed={isActive}
                          title={`${sw.hex} (${sw.role}, ${sw.pixelCount} px). Shift+click to combine.`}
                          className={`relative flex h-8 w-8 items-center justify-center rounded-full border transition-interactive ${
                            isActive
                              ? 'scale-105 border-transparent ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                              : 'border-[var(--border-strong)] hover:scale-105'
                          }`}
                          style={{
                            backgroundColor: sw.hex,
                            boxShadow: swatchRimShadow,
                          }}
                        >
                          {isActive && (
                            <Check
                              className={`h-3.5 w-3.5 ${
                                lightSwatch ? 'text-[#111214]' : 'text-[#ffffff]'
                              }`}
                              strokeWidth={2.75}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="space-y-1.5">
                  {!isScatterMode && extractableSeriesCount >= 2 && (
                    <button
                      type="button"
                      onClick={() => void runTraceAllCurves()}
                      disabled={isCvBusy}
                      title={
                        activeUnappliedPanelNum !== null
                          ? `Extract all ${extractableSeriesCount} detected curves in Panel ${activeUnappliedPanelNum}`
                          : `Extract all ${extractableSeriesCount} detected curves into separate series`
                      }
                      className="rams-btn-primary rams-btn-sm flex w-full items-center justify-center gap-1.5"
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Trace all curves</span>
                    </button>
                  )}

                  {isScatterMode && extractableSeriesCount >= 1 && (
                    <button
                      type="button"
                      onClick={() => void runTraceAllCurves()}
                      disabled={isCvBusy}
                      title={
                        activeUnappliedPanelNum !== null
                          ? `Detect all scatter dot series inside Panel ${activeUnappliedPanelNum}`
                          : `Detect all ${extractableSeriesCount} scatter dot series automatically`
                      }
                      className="rams-btn-primary rams-btn-sm flex w-full items-center justify-center gap-1.5"
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Detect all dot series</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setActiveTool(activeTool === 'eyedropper' ? 'pan' : 'eyedropper')
                    }
                    aria-pressed={activeTool === 'eyedropper'}
                    className={`rams-btn-sm flex w-full items-center justify-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[12px] font-medium transition-surface ${
                      activeTool === 'eyedropper'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/35'
                        : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Pipette className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{isScatterMode ? 'Pick dot on image' : 'Pick curve on image'}</span>
                  </button>
                </div>

                <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                  {isScatterMode
                    ? 'Click any single dot on the figure to detect all matching markers.'
                    : 'Click directly on any curve in the figure, pick a color, or trace all at once.'}
                </p>
              </div>

              {/* Scatter Mode: Prominent Include Error Bars Card */}
              {isScatterMode && (
                <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5">
                  <label className="flex cursor-pointer items-center justify-between gap-2.5">
                    <span className="min-w-0">
                      <span className="block font-medium text-[var(--ink-primary)]">
                        Include error bars
                      </span>
                      <span className="block text-[11px] leading-snug text-[var(--ink-secondary)]">
                        Automatically measure +/- error whiskers on commit
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={params.detectErrorBars}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({
                          ...p,
                          detectErrorBars: e.target.checked,
                        }))
                      }
                      className="rams-switch"
                    />
                  </label>

                  {activeDataset.points.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void runDetectErrorBars()}
                      disabled={isCvBusy}
                      className="rams-btn-subtle rams-btn-sm w-full justify-center bg-[var(--bg-surface)]"
                    >
                      <MoveVertical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Detect error bars now</span>
                    </button>
                  )}
                </div>
              )}

              {/* Contextual specialized inputs when selected from More methods */}
              {params.algorithm === 'x-step-interp' && (
                <div className="space-y-1">
                  <label htmlFor={`${uid}-interp`} className="block text-[var(--ink-secondary)]">
                    Gap-fill method
                  </label>
                  <select
                    id={`${uid}-interp`}
                    value={params.interpolationMethod ?? 'pchip'}
                    onChange={(e) =>
                      updateExtractionParams((p) => ({
                        ...p,
                        interpolationMethod: e.target.value as 'pchip' | 'cubic-spline' | 'linear',
                      }))
                    }
                    className="rams-select rams-select-sm w-full"
                  >
                    <option value="pchip">Smooth shape-preserving (PCHIP)</option>
                    <option value="cubic-spline">Natural cubic spline</option>
                    <option value="linear">Straight line segments</option>
                  </select>
                </div>
              )}

              {params.algorithm === 'custom-independents' && (
                <div className="space-y-1">
                  <label htmlFor={`${uid}-customx`} className="block text-[var(--ink-secondary)]">
                    Target X values (comma separated)
                  </label>
                  <input
                    id={`${uid}-customx`}
                    type="text"
                    defaultValue={(params.customXValues ?? []).join(', ')}
                    onBlur={(e) => {
                      const vals = e.target.value
                        .split(/[,\s]+/)
                        .map((s) => Number(s.trim()))
                        .filter((n) => Number.isFinite(n));
                      updateExtractionParams((p) => ({ ...p, customXValues: vals }));
                    }}
                    placeholder="0, 1, 2.5, 5, 10"
                    className="rams-input rams-input-sm"
                  />
                </div>
              )}

              {params.algorithm === 'template-matcher' && (
                <div className="space-y-2 tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveTool('template-box')}
                      className="rams-btn-subtle rams-btn-sm"
                    >
                      <SquareDashed className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Draw marker box</span>
                    </button>
                    <span className="text-[11.5px] text-[var(--ink-secondary)]">
                      {params.templateBox
                        ? `${params.templateBox.width} x ${params.templateBox.height} px`
                        : 'Not set'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor={`${uid}-ncc`} className="text-[var(--ink-secondary)]">
                      Match score
                    </label>
                    <input
                      id={`${uid}-ncc`}
                      type="number"
                      step="0.02"
                      min={0.3}
                      max={0.99}
                      value={params.templateThreshold}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({
                          ...p,
                          templateThreshold: Math.max(
                            0.3,
                            Math.min(0.99, Number(e.target.value) || 0.72),
                          ),
                        }))
                      }
                      className="rams-input rams-input-sm w-20 text-right"
                    />
                  </div>
                </div>
              )}

              {/* Curve Mode: Point Density 3-Way Segmented Switch */}
              {!isScatterMode && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <span className="font-medium text-[var(--ink-secondary)]">
                      Point density
                    </span>
                    <span className="text-[11px] text-[var(--ink-tertiary)]">
                      {params.dxPx} px step
                    </span>
                  </div>
                  <SegmentedControl<PointDensityPreset>
                    size="sm"
                    variant="pill"
                    fullWidth
                    ariaLabel="Point density"
                    value={pointDensity}
                    onChange={handlePointDensityChange}
                    options={[
                      { value: 'sparse', label: 'Sparse', title: 'Coarse spacing (24 px step)' },
                      { value: 'balanced', label: 'Balanced', title: 'Balanced spacing (8 px step)' },
                      { value: 'dense', label: 'Dense', title: 'High-resolution spacing (3 px step)' },
                    ]}
                  />
                </div>
              )}

              {/* Friendly Color Sensitivity Slider (Braun Signal Orange Progress Fill) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between tabular-nums">
                  <label
                    htmlFor={`${uid}-thresh`}
                    className="font-medium text-[var(--ink-secondary)]"
                  >
                    Color sensitivity
                  </label>
                  <span className="rams-badge font-semibold text-[var(--ink-primary)]">
                    {params.colorFilter.threshold}
                  </span>
                </div>
                <input
                  id={`${uid}-thresh`}
                  type="range"
                  min={1}
                  max={metricSpec.max}
                  value={params.colorFilter.threshold}
                  onChange={(e) =>
                    updateExtractionParams((p) => ({
                      ...p,
                      colorFilter: { ...p.colorFilter, threshold: Number(e.target.value) },
                    }))
                  }
                  style={{ '--range-pct': `${tolPct}%` } as CSSProperties}
                  className="rams-range"
                />
                <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                  <span>Strict</span>
                  <span>Broad</span>
                </div>
              </div>

              {/* Smart Zero-Match Recovery Card */}
              {zeroMatchDetected && (
                <div
                  role="status"
                  className="space-y-2 rounded-[10px] border border-[var(--status-warn)]/25 bg-[var(--status-warn-bg)] p-3"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]"
                      aria-hidden="true"
                    />
                    <p className="text-[11.5px] leading-snug text-[var(--ink-primary)]">
                      {isScatterMode
                        ? 'No pixels matched this color. Try broadening sensitivity or picking directly on a dot.'
                        : 'No pixels matched this color. Try broadening sensitivity or picking directly on the curve.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleBroadenSensitivity}
                      className="rams-btn-primary rams-btn-sm flex-1"
                    >
                      Broaden sensitivity (+10)
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTool('eyedropper')}
                      className="rams-btn-subtle rams-btn-sm bg-[var(--bg-surface)]"
                    >
                      Pick on image
                    </button>
                  </div>
                </div>
              )}

              {/* Active mask brush / wand slider when those tools are selected */}
              {(activeTool === 'mask-brush' || activeTool === 'mask-eraser') && (
                <div className="space-y-1.5 tabular-nums">
                  <div className="flex items-center justify-between">
                    <label htmlFor={`${uid}-brush`} className="text-[var(--ink-secondary)]">
                      Brush radius
                    </label>
                    <span className="font-medium text-[var(--ink-primary)]">{brushRadiusPx} px</span>
                  </div>
                  <input
                    id={`${uid}-brush`}
                    type="range"
                    min={2}
                    max={64}
                    value={brushRadiusPx}
                    onChange={(e) => setBrushRadiusPx(Number(e.target.value))}
                    style={{ '--range-pct': `${brushPct}%` } as CSSProperties}
                    className="rams-range"
                  />
                </div>
              )}

              {activeTool === 'mask-wand' && (
                <div className="space-y-1.5 tabular-nums">
                  <div className="flex items-center justify-between">
                    <label htmlFor={`${uid}-wand`} className="text-[var(--ink-secondary)]">
                      Wand sensitivity
                    </label>
                    <span className="font-medium text-[var(--ink-primary)]">
                      {wandToleranceDeltaE}
                    </span>
                  </div>
                  <input
                    id={`${uid}-wand`}
                    type="range"
                    min={2}
                    max={50}
                    value={wandToleranceDeltaE}
                    onChange={(e) => setWandToleranceDeltaE(Number(e.target.value))}
                    style={{ '--range-pct': `${wandPct}%` } as CSSProperties}
                    className="rams-range"
                  />
                </div>
              )}

              {/* Quiet Preview Telemetry Strip */}
              {(previewPoints.length > 0 || (previewWarnings.length > 0 && !zeroMatchDetected)) && (
                <div className="space-y-1 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2 tabular-nums">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-medium text-[var(--ink-primary)]">
                      {previewPoints.length} points previewed
                    </span>
                    <span className="text-[var(--ink-secondary)]">
                      {previewMatchedPixels.toLocaleString()} px
                      {previewDurationMs !== null ? ` (${Math.round(previewDurationMs)} ms)` : ''}
                    </span>
                  </div>
                  {previewWarnings.map((w, i) => (
                    <div key={i} className="text-[11px] text-[var(--status-warn)]">
                      {w}
                    </div>
                  ))}
                </div>
              )}

              {/* Post-Commit Multi-Series Shortcut */}
              {showMultiCurveShortcut && (
                <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] p-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11.5px] tabular-nums">
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {activeDataset.name}
                    </span>
                    <span className="shrink-0 text-[var(--ink-secondary)]">
                      {activeDataset.points.length}{' '}
                      {activeDataset.points.length === 1 ? 'pt' : 'pts'} saved
                    </span>
                  </div>
                  {datasets.length > 1 && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)] tabular-nums">
                      <span>{datasets.length} series total</span>
                      <span className="font-medium text-[var(--ink-primary)]">
                        {totalSavedPoints} {totalSavedPoints === 1 ? 'pt' : 'pts'}
                      </span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={addNextSeriesAndExtract}
                    className="rams-btn-subtle rams-btn-sm w-full bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>{isScatterMode ? 'Add another dot series' : 'Trace another curve'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Progressive Disclosure: Specialized Methods, Marker Sizing, Masks & Options */}
            <DisclosureSection
              title="More methods, masks & options"
              defaultOpen={false}
            >
              <div className="space-y-3 pt-1">
                {/* Specialized Algorithm Selector */}
                <div className="space-y-1.5">
                  <label
                    htmlFor={`${uid}-algo`}
                    className="block text-[var(--ink-secondary)]"
                  >
                    Algorithm
                  </label>
                  <select
                    id={`${uid}-algo`}
                    value={selectedAlgorithmValue}
                    onChange={(e) =>
                      handleAlgorithmChange(e.target.value as AlgorithmOptionValue)
                    }
                    className="rams-select rams-select-sm w-full pl-2 pr-6 text-[11px] tracking-[-0.01em]"
                  >
                    {ALGORITHM_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Marker Size & Roundness Bounds (Scatter / Marker algorithms) */}
                {(params.algorithm === 'blob-markers' || params.algorithm === 'marker-finder') && (
                  <div className="grid grid-cols-3 gap-1.5 tabular-nums">
                    <div className="space-y-1">
                      <label htmlFor={`${uid}-minarea`} className="block text-[var(--ink-secondary)]">
                        Min px
                      </label>
                      <input
                        id={`${uid}-minarea`}
                        type="number"
                        min={2}
                        value={params.minBlobAreaPx}
                        onChange={(e) =>
                          updateExtractionParams((p) => ({
                            ...p,
                            minBlobAreaPx: Math.max(2, Number(e.target.value) || 2),
                          }))
                        }
                        className="rams-input rams-input-sm px-1.5"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`${uid}-maxarea`} className="block text-[var(--ink-secondary)]">
                        Max px
                      </label>
                      <input
                        id={`${uid}-maxarea`}
                        type="number"
                        min={10}
                        value={params.maxBlobAreaPx}
                        onChange={(e) =>
                          updateExtractionParams((p) => ({
                            ...p,
                            maxBlobAreaPx: Math.max(10, Number(e.target.value) || 1000),
                          }))
                        }
                        className="rams-input rams-input-sm px-1.5"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`${uid}-circ`} className="block text-[var(--ink-secondary)]">
                        Roundness
                      </label>
                      <input
                        id={`${uid}-circ`}
                        type="number"
                        step="0.05"
                        min={0}
                        max={1}
                        value={params.minCircularity}
                        onChange={(e) =>
                          updateExtractionParams((p) => ({
                            ...p,
                            minCircularity: Math.max(0, Math.min(1, Number(e.target.value) || 0)),
                          }))
                        }
                        className="rams-input rams-input-sm px-1.5"
                      />
                    </div>
                  </div>
                )}

                {/* Foreground / Background Switch */}
                <div className="space-y-1.5">
                  <span className="block text-[var(--ink-secondary)]">Color matching</span>
                  <SegmentedControl<'foreground' | 'background'>
                    size="sm"
                    variant="pill"
                    ariaLabel="Color matching mode"
                    className="w-full [&_.pd-segmented-item]:flex-auto [&_.pd-segmented-item]:px-1.5 [&_.pd-segmented-item]:text-[11px]"
                    value={params.colorFilter.mode}
                    onChange={(mode) =>
                      updateExtractionParams((p) => ({
                        ...p,
                        colorFilter: { ...p.colorFilter, mode },
                      }))
                    }
                    options={[
                      { value: 'foreground', label: 'Foreground color' },
                      { value: 'background', label: 'Exclude background' },
                    ]}
                  />
                </div>

                {/* Color Space Metric */}
                <div className="space-y-1">
                  <label htmlFor={`${uid}-metric`} className="block text-[var(--ink-secondary)]">
                    Color space metric
                  </label>
                  <select
                    id={`${uid}-metric`}
                    value={params.colorFilter.metric}
                    onChange={(e) =>
                      updateExtractionParams((p) => ({
                        ...p,
                        colorFilter: {
                          ...p.colorFilter,
                          metric: e.target.value as ColorSpaceMetric,
                        },
                      }))
                    }
                    className="rams-select rams-select-sm w-full"
                  >
                    {METRIC_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Step X / Step Y & Dash Gap */}
                <div className="grid grid-cols-2 gap-2 tabular-nums">
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-dx`} className="block text-[var(--ink-secondary)]">
                      Step X (px)
                    </label>
                    <input
                      id={`${uid}-dx`}
                      type="number"
                      min={1}
                      max={200}
                      value={params.dxPx}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({
                          ...p,
                          dxPx: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="rams-input rams-input-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-dy`} className="block text-[var(--ink-secondary)]">
                      Step Y (px)
                    </label>
                    <input
                      id={`${uid}-dy`}
                      type="number"
                      min={1}
                      max={200}
                      value={params.dyPx}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({
                          ...p,
                          dyPx: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="rams-input rams-input-sm"
                    />
                  </div>
                </div>

                {params.algorithm === 'skeleton-ridge' && (
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <label htmlFor={`${uid}-gap`} className="text-[var(--ink-secondary)]">
                      Dash bridge gap (px)
                    </label>
                    <input
                      id={`${uid}-gap`}
                      type="number"
                      min={0}
                      max={80}
                      value={params.maxDashGapPx}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({
                          ...p,
                          maxDashGapPx: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="rams-input rams-input-sm w-20 text-right"
                    />
                  </div>
                )}

                {/* Tactile Switches */}
                <div className="space-y-2 pt-0.5">
                  <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink-primary)]">
                    <span>Clip to plot box</span>
                    <input
                      type="checkbox"
                      checked={params.clipToPlotBox}
                      onChange={(e) =>
                        updateExtractionParams((p) => ({ ...p, clipToPlotBox: e.target.checked }))
                      }
                      className="rams-switch"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink-primary)]">
                    <span>Live worker preview</span>
                    <input
                      type="checkbox"
                      checked={livePreviewEnabled}
                      onChange={(e) => setLivePreviewEnabled(e.target.checked)}
                      className="rams-switch"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink-primary)]">
                    <span>Show mask overlay</span>
                    <input
                      type="checkbox"
                      checked={showMaskOverlay}
                      onChange={toggleMaskOverlay}
                      className="rams-switch"
                    />
                  </label>
                </div>

                {/* Mask & Preprocessing Actions */}
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={autoMaskPlotBox}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Auto mask
                  </button>
                  <button
                    type="button"
                    onClick={invertCurrentMask}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Invert mask
                  </button>
                  <button
                    type="button"
                    onClick={clearCurrentMask}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Clear mask
                  </button>
                  <button
                    type="button"
                    onClick={() => void runRemoveGrid()}
                    disabled={isCvBusy}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Remove grid
                  </button>
                  <button
                    type="button"
                    onClick={() => void runDetectErrorBars()}
                    disabled={isCvBusy}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Auto error bars
                  </button>
                  <button
                    type="button"
                    onClick={() => void runInkCheck()}
                    disabled={isCvBusy}
                    className="rams-btn-subtle rams-btn-sm justify-start"
                  >
                    Ink check
                  </button>
                </div>

                {inkCheckReport && (
                  <div className="space-y-1 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] tabular-nums">
                    <div className="flex items-center justify-between font-medium">
                      <span>Ink explained</span>
                      <span
                        className={
                          inkCheckReport.inkExplainedRatio >= 0.75
                            ? 'text-[var(--status-verified)]'
                            : 'text-[var(--status-warn)]'
                        }
                      >
                        {Math.round(inkCheckReport.inkExplainedRatio * 100)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                      <span>Off-ink points</span>
                      <span className="font-medium text-[var(--ink-primary)]">
                        {inkCheckReport.offInkPointIds.length}
                      </span>
                    </div>
                    {inkCheckReport.warnings.map((w, idx) => (
                      <div key={idx} className="text-[11px] text-[var(--status-warn)]">
                        {w}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DisclosureSection>
          </>
        )}
      </div>

      {/* Sticky Quiet Footer */}
      {isManualMode ? (
        <div className="flex shrink-0 items-center border-t border-[var(--border-hairline)] px-3.5 py-2.5">
          <button
            type="button"
            onClick={() => setDataSheetOpen(true)}
            className="rams-btn-primary rams-btn-sm flex w-full items-center justify-center gap-1.5 tabular-nums"
          >
            <Table2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>View data &amp; fit ({activeDataset.points.length})</span>
          </button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-hairline)] px-3.5 py-2.5">
          <button
            type="button"
            onClick={() => void runExtractionNow(false)}
            disabled={isCvBusy}
            className="rams-btn-subtle rams-btn-sm px-3.5"
          >
            Run
          </button>
          <button
            type="button"
            onClick={() => void commitAndOptionallyDetectErrorBars()}
            disabled={previewPoints.length === 0 || isCvBusy}
            className={`${
              previewPoints.length > 0 ? 'rams-btn-accent' : 'rams-btn-primary'
            } rams-btn-sm flex flex-1 items-center justify-center gap-1.5 tabular-nums`}
          >
            <span>Commit ({previewPoints.length})</span>
            {previewPoints.length > 0 && (
              <kbd className="studio-commit-kbd font-sans">Enter</kbd>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
