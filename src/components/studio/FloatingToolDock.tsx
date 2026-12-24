import {
  Activity,
  Axis3d,
  Brush,
  Check,
  Copy,
  Crosshair,
  Eraser,
  Eye,
  Grid3x3,
  Keyboard,
  Lasso,
  Magnet,
  Maximize2,
  Minus,
  MoreHorizontal,
  MousePointer2,
  MoveVertical,
  Palette,
  Pipette,
  Plus,
  Ruler,
  ScanSearch,
  Sparkles,
  Spline,
  SquareDashedMousePointer,
  Table2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { pixelToData } from '../../core/calibration/index.ts';
import { lookupColorbarValue } from '../../core/cv/index.ts';
import { exportCsv } from '../../core/export/index.ts';
import { useCVActions } from '../../hooks/useCVWorker.tsx';
import type { StudioTool } from '../../store/constants.ts';
import {
  getActiveAxis,
  getActiveDataset,
  useStudioStore,
} from '../../store/studioStore.ts';

interface CoreToolButton {
  id: string;
  shortLabel: string;
  label: string;
  description: string;
  shortcut?: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}

const SECONDARY_TOOLS = new Set<StudioTool>([
  'colorbar',
  'measure',
  'mask-brush',
  'mask-lasso',
  'mask-wand',
  'mask-eraser',
  'guided-trace',
  'error-bars',
  'heatmap-line',
  'eyedropper',
  'template-box',
]);

const LOUPE_AUTO_TOOLS = new Set<StudioTool>([
  'calibrate',
  'manual-point',
  'colorbar',
  'error-bars',
  'measure',
  'guided-trace',
  'eyedropper',
  'heatmap-line',
]);

function formatLiveCoord(v: number): string {
  if (!Number.isFinite(v)) return '--';
  if (Math.abs(v) < 1e-12) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e5 || abs < 1e-3) return v.toExponential(2);
  if (abs >= 100) return v.toFixed(0);
  if (abs >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function zoomViewportAroundCenter(targetZoom: number) {
  const state = useStudioStore.getState();
  if (!state.processedCanvas) return;
  const cx = typeof window !== 'undefined' ? window.innerWidth / 2 : 640;
  const cy = typeof window !== 'undefined' ? window.innerHeight / 2 : 400;
  const nextZoom = Math.max(0.2, Math.min(32, targetZoom));
  const imgX = (cx - state.panX) / state.zoom;
  const imgY = (cy - state.panY) / state.zoom;
  state.setViewport(nextZoom, cx - imgX * nextZoom, cy - imgY * nextZoom);
}

export function FloatingToolDock() {
  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const activeTool = useStudioStore((s) => s.activeTool);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const setInspectorOpen = useStudioStore((s) => s.setInspectorOpen);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);
  const setLivePreviewEnabled = useStudioStore((s) => s.setLivePreviewEnabled);
  const previewPoints = useStudioStore((s) => s.previewPoints);
  const guidedPreviewPoints = useStudioStore((s) => s.guidedPreviewPoints);
  const clearPreviewPoints = useStudioStore((s) => s.clearPreviewPoints);
  const clearGuidedTrace = useStudioStore((s) => s.clearGuidedTrace);
  const extractionParams = useStudioStore((s) => s.project.extractionParams);
  const updateExtractionParams = useStudioStore((s) => s.updateExtractionParams);
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const selectedPointIds = useStudioStore((s) => s.selectedPointIds);
  const toggleExcludeSelectedPoints = useStudioStore(
    (s) => s.toggleExcludeSelectedPoints,
  );
  const deleteSelectedPoints = useStudioStore((s) => s.deleteSelectedPoints);
  const clearSelectedPoints = useStudioStore((s) => s.clearSelectedPoints);
  const postCommitBanner = useStudioStore((s) => s.postCommitBanner);
  const clearPostCommitBanner = useStudioStore((s) => s.clearPostCommitBanner);
  const addNextSeriesAndExtract = useStudioStore((s) => s.addNextSeriesAndExtract);
  const showToast = useStudioStore((s) => s.showToast);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);

  const cursorPx = useStudioStore((s) => s.cursorPx);
  const cursorRgb = useStudioStore((s) => s.cursorRgb);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);

  const zoom = useStudioStore((s) => s.zoom);
  const requestFitToView = useStudioStore((s) => s.requestFitToView);
  const loupePinned = useStudioStore((s) => s.loupePinned);
  const toggleLoupePinned = useStudioStore((s) => s.toggleLoupePinned);
  const loupeFollowCursor = useStudioStore((s) => s.loupeFollowCursor);

  const magneticSnap = useStudioStore((s) => s.magneticSnap);
  const toggleMagneticSnap = useStudioStore((s) => s.toggleMagneticSnap);
  const autoErrorBarsOnManual = useStudioStore((s) => s.autoErrorBarsOnManual);
  const setAutoErrorBarsOnManual = useStudioStore((s) => s.setAutoErrorBarsOnManual);
  const undoLastPoint = useStudioStore((s) => s.undoLastPoint);
  const showGridOverlay = useStudioStore((s) => s.showGridOverlay);
  const toggleGridOverlay = useStudioStore((s) => s.toggleGridOverlay);
  const showVerificationOverlay = useStudioStore((s) => s.showVerificationOverlay);
  const toggleVerificationOverlay = useStudioStore((s) => s.toggleVerificationOverlay);
  const extendedCrosshair = useStudioStore((s) => s.extendedCrosshair);
  const toggleExtendedCrosshair = useStudioStore((s) => s.toggleExtendedCrosshair);
  const openModal = useStudioStore((s) => s.openModal);

  const { runExtractionNow, commitAndOptionallyDetectErrorBars } = useCVActions();

  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const activeDataset = useMemo(
    () =>
      datasets.find((d) => d.id === activeDatasetId) ??
      getActiveDataset(useStudioStore.getState()),
    [datasets, activeDatasetId],
  );

  const cursorInsideFigure =
    processedCanvas !== null &&
    cursorPx !== null &&
    cursorPx.px >= 0 &&
    cursorPx.py >= 0 &&
    cursorPx.px <= processedCanvas.width &&
    cursorPx.py <= processedCanvas.height;

  const liveCalibrated = useMemo(() => {
    if (!cursorInsideFigure || !cursorPx || !activeAxis.quality.isValid) return null;
    return pixelToData(activeAxis, cursorPx.px, cursorPx.py, axisSystems);
  }, [cursorInsideFigure, cursorPx, activeAxis, axisSystems]);

  const liveZProbe = useMemo(() => {
    if (!cursorInsideFigure || !cursorRgb || !activeAxis.colorbar) return null;
    return lookupColorbarValue(cursorRgb, activeAxis.colorbar);
  }, [cursorInsideFigure, cursorRgb, activeAxis.colorbar]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  if (!processedCanvas || dataSheetOpen) return null;

  const isMaskActive = activeTool.startsWith('mask-');
  const isSecondaryActive = SECONDARY_TOOLS.has(activeTool);

  const coreTools: CoreToolButton[] = [
    {
      id: 'pan',
      shortLabel: 'Select',
      label: 'Select & pan',
      description: 'Click a curve to trace, drag to pan, or Shift + drag to select points',
      shortcut: 'V',
      icon: MousePointer2,
      active: activeTool === 'pan',
      onClick: () => setActiveTool('pan'),
    },
    {
      id: 'calibrate',
      shortLabel: 'Calibrate',
      label: 'Calibrate axes',
      description: 'Click 4 known tick marks to lock axis coordinates',
      shortcut: 'A',
      icon: Axis3d,
      active: activeTool === 'calibrate',
      onClick: () => setActiveTool('calibrate'),
    },
    {
      id: 'manual-point',
      shortLabel: 'Point',
      label: 'Add manual point',
      description: 'Click individual data markers to digitize by hand',
      shortcut: 'P',
      icon: Crosshair,
      active: activeTool === 'manual-point',
      onClick: () => setActiveTool('manual-point'),
    },
    {
      id: 'auto-extract',
      shortLabel: 'Trace',
      label: 'Auto-extract curve',
      description: 'Trace curve pixels automatically using color match',
      icon: Sparkles,
      active: previewPoints.length > 0 || isCvBusy,
      disabled: isCvBusy,
      onClick: () => {
        const s = useStudioStore.getState();
        const willAutoTrigger =
          !s.livePreviewEnabled || s.activeInspectorTab !== 'extract';
        setActiveInspectorTab('extract');
        setInspectorOpen(true);
        setLivePreviewEnabled(true);
        if (!willAutoTrigger) {
          void runExtractionNow(false);
        }
      },
    },
    {
      id: 'mask',
      shortLabel: 'Mask',
      label: 'Mask region',
      description: 'Draw a box to limit curve extraction to one area',
      shortcut: 'B',
      icon: SquareDashedMousePointer,
      active: isMaskActive,
      onClick: () => setActiveTool('mask-box'),
    },
    {
      id: 'erase-points',
      shortLabel: 'Erase',
      label: 'Erase stray points',
      description: 'Swipe across committed points to remove them cleanly',
      icon: Eraser,
      active: activeTool === 'erase-points',
      onClick: () => setActiveTool('erase-points'),
    },
  ];

  const selectSecondary = (tool: StudioTool) => {
    setActiveTool(tool);
    setMoreOpen(false);
  };

  const handleCopyPostCommitCsv = async () => {
    const state = useStudioStore.getState();
    const ds = getActiveDataset(state);
    if (!ds || ds.points.length === 0) return;
    const csv = exportCsv([ds], state.project.axisSystems);
    try {
      await navigator.clipboard.writeText(csv);
      setCopiedCsv(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedCsv(false);
        copiedTimerRef.current = null;
      }, 1800);
    } catch {
      showToast('Clipboard access blocked. Use Export to download CSV.', 'warn');
    }
  };

  const activeDatasetPointCount = activeDataset.points.length;

  const hasGuidedPreview = guidedPreviewPoints.length > 0;
  const hasCvPreview = previewPoints.length > 0;
  const hasActivePreview = hasCvPreview || hasGuidedPreview;
  const activePreviewCount = hasGuidedPreview
    ? guidedPreviewPoints.length
    : previewPoints.length;
  const showPreviewErrorBarToggle =
    !hasGuidedPreview && extractionParams.algorithm === 'blob-markers';
  const showSelectionBar =
    selectedPointIds.length > 0 && !hasActivePreview;
  const showManualModeBar =
    activeTool === 'manual-point' && !hasActivePreview && !showSelectionBar;
  const showPostCommitBar =
    postCommitBanner !== null &&
    !hasActivePreview &&
    !showSelectionBar &&
    !showManualModeBar;

  const liveReadoutNode = (() => {
    if (!cursorInsideFigure || !cursorPx) return null;
    if (!activeAxis.quality.isValid || activeAxis.plotType === 'image' || !liveCalibrated) {
      return (
        <span className="inline-flex items-center gap-1.5">
          <span className="text-[var(--ink-tertiary)]">px</span>
          <span className="font-medium text-[var(--ink-primary)]">
            {Math.round(cursorPx.px)}, {Math.round(cursorPx.py)}
          </span>
        </span>
      );
    }

    if (activeAxis.plotType === 'polar') {
      return (
        <span className="inline-flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">r</span>
            <span className="font-medium text-[var(--ink-primary)]">
              {formatLiveCoord(liveCalibrated.x)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">ang</span>
            <span className="font-medium text-[var(--ink-primary)]">
              {formatLiveCoord(liveCalibrated.y)}
            </span>
          </span>
        </span>
      );
    }

    if (activeAxis.plotType === 'ternary') {
      return (
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">A</span>
            <span className="font-medium text-[var(--ink-primary)]">
              {formatLiveCoord(liveCalibrated.x)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">B</span>
            <span className="font-medium text-[var(--ink-primary)]">
              {formatLiveCoord(liveCalibrated.y)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">C</span>
            <span className="font-medium text-[var(--ink-primary)]">
              {formatLiveCoord(liveCalibrated.z ?? 0)}
            </span>
          </span>
        </span>
      );
    }

    if (
      activeAxis.xScale.type === 'date' ||
      activeAxis.yScale.type === 'date'
    ) {
      return (
        <span className="truncate font-medium text-[var(--ink-primary)]">
          {liveCalibrated.formatted}
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-2.5">
        <span className="inline-flex items-center gap-1">
          <span className="text-[var(--ink-tertiary)]">x</span>
          <span className="font-medium text-[var(--ink-primary)]">
            {formatLiveCoord(liveCalibrated.x)}
          </span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="text-[var(--ink-tertiary)]">y</span>
          <span className="font-medium text-[var(--ink-primary)]">
            {formatLiveCoord(liveCalibrated.y)}
          </span>
        </span>
        {activeAxis.colorbar && liveZProbe && liveZProbe.z !== null && (
          <span className="inline-flex items-center gap-1">
            <span className="text-[var(--ink-tertiary)]">z</span>
            <span className="font-medium text-[var(--accent)]">
              {formatLiveCoord(liveZProbe.z)}
            </span>
          </span>
        )}
      </span>
    );
  })();

  return (
    <>
      {/* Live Extraction Preview Commit Bar (with inline + Error bars toggle for scatter markers) */}
      {hasActivePreview && (
        <div
          role="region"
          aria-label="Live extraction preview actions"
          className="studio-preview-bar glass-pill tabular-nums"
        >
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
            />
            <span>
              {activePreviewCount}{' '}
              {activePreviewCount === 1 ? 'point' : 'points'} previewed
            </span>
          </span>

          {showPreviewErrorBarToggle && (
            <button
              type="button"
              onClick={() =>
                updateExtractionParams((p) => ({
                  ...p,
                  detectErrorBars: !p.detectErrorBars,
                }))
              }
              aria-pressed={extractionParams.detectErrorBars}
              className={`studio-inline-toggle ${
                extractionParams.detectErrorBars ? 'is-on' : ''
              }`}
            >
              <MoveVertical className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>+ Error bars</span>
            </button>
          )}

          <button
            type="button"
            disabled={isCvBusy}
            onClick={() => void commitAndOptionallyDetectErrorBars()}
            className="rams-btn-accent rams-btn-sm rounded-[var(--radius-pill)] px-3"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Commit</span>
            <kbd aria-hidden="true" className="studio-commit-kbd">
              Enter
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => {
              if (hasGuidedPreview) clearGuidedTrace();
              else clearPreviewPoints();
            }}
            className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] text-[var(--ink-secondary)]"
          >
            Discard
          </button>
        </div>
      )}

      {/* Multi-Point Marquee Selection Contextual Action Bar */}
      {showSelectionBar && (
        <div
          role="region"
          aria-label="Selected points actions"
          className="studio-selection-bar glass-pill tabular-nums"
        >
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
            />
            <span>
              {selectedPointIds.length}{' '}
              {selectedPointIds.length === 1 ? 'point' : 'points'} selected
            </span>
          </span>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={toggleExcludeSelectedPoints}
              className="rams-btn-subtle rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
            >
              Exclude
            </button>
            <button
              type="button"
              onClick={deleteSelectedPoints}
              className="rams-btn-accent rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={clearSelectedPoints}
              className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] px-2.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Dedicated Floating Manual Point Mode Bar */}
      {showManualModeBar && (
        <div
          role="region"
          aria-label="Manual point mode controls"
          className="studio-manual-bar glass-pill tabular-nums"
        >
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
            />
            <span>
              Manual mode · {activeDatasetPointCount}{' '}
              {activeDatasetPointCount === 1 ? 'pt' : 'pts'}
            </span>
          </span>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={toggleMagneticSnap}
              aria-pressed={magneticSnap}
              className={`studio-inline-toggle ${magneticSnap ? 'is-on' : ''}`}
            >
              <Magnet className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Snap: {magneticSnap ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoErrorBarsOnManual(!autoErrorBarsOnManual)}
              aria-pressed={autoErrorBarsOnManual}
              className={`studio-inline-toggle ${
                autoErrorBarsOnManual ? 'is-on' : ''
              }`}
            >
              <MoveVertical className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Error bars: {autoErrorBarsOnManual ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              disabled={activeDatasetPointCount === 0}
              onClick={undoLastPoint}
              className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] px-2.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Undo last</span>
              <kbd
                aria-hidden="true"
                className="rams-kbd hidden sm:inline-flex"
              >
                Backspace
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setActiveTool('pan')}
              className="rams-btn-primary rams-btn-sm rounded-[var(--radius-pill)] px-3"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Helpful Post-Commit Follow-Up Bar right above the dock */}
      {showPostCommitBar && (
        <div
          role="region"
          aria-label="Saved points next steps"
          className="studio-postcommit-bar glass-pill tabular-nums"
        >
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-[var(--status-verified)]"
            />
            <span>
              Saved {postCommitBanner.count}{' '}
              {postCommitBanner.count === 1 ? 'point' : 'points'} to{' '}
              {postCommitBanner.datasetName}
            </span>
          </span>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => {
                clearPostCommitBanner();
                setDataSheetOpen(true);
              }}
              className="rams-btn-primary rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
            >
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>View data &amp; fit</span>
            </button>

            <button
              type="button"
              onClick={addNextSeriesAndExtract}
              className="rams-btn-subtle rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Trace another curve</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyPostCommitCsv()}
              className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] px-2.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              {copiedCsv ? (
                <>
                  <Check
                    className="h-3.5 w-3.5 text-[var(--status-verified)]"
                    aria-hidden="true"
                  />
                  <span className="text-[var(--status-verified)]">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy CSV</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={clearPostCommitBanner}
              aria-label="Dismiss saved points bar"
              className="rams-icon-btn h-6 w-6 rounded-[var(--radius-pill)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Bottom-Left Compact Zoom, Loupe & Live Coordinate Readout Cluster */}
      <div className="studio-bottom-left-cluster">
        <div
          role="group"
          aria-label="Viewport zoom and loupe controls"
          className="studio-zoom-wrap glass-pill tabular-nums"
        >
          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={() => zoomViewportAroundCenter(zoom / 1.25)}
              aria-label="Zoom out"
              className="rams-icon-btn h-7 w-7 rounded-[var(--radius-pill)]"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="top"
              data-align="left"
            >
              <span className="rams-tooltip-head">
                <span>Zoom out</span>
                <kbd className="rams-kbd">-</kbd>
              </span>
              <span className="rams-tooltip-desc">Step magnification down</span>
            </span>
          </span>

          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={() => zoomViewportAroundCenter(1)}
              aria-label="Reset zoom to 100 percent"
              className="rams-btn-ghost h-7 rounded-[var(--radius-pill)] px-2 text-[12px] font-medium text-[var(--ink-primary)]"
            >
              {Math.round(zoom * 100)}%
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="top"
              data-align="left"
            >
              <span className="rams-tooltip-head">
                <span>Actual size (100%)</span>
              </span>
              <span className="rams-tooltip-desc">
                View figure at native pixel scale
              </span>
            </span>
          </span>

          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={() => zoomViewportAroundCenter(zoom * 1.25)}
              aria-label="Zoom in"
              className="rams-icon-btn h-7 w-7 rounded-[var(--radius-pill)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="top"
              data-align="left"
            >
              <span className="rams-tooltip-head">
                <span>Zoom in</span>
                <kbd className="rams-kbd">+</kbd>
              </span>
              <span className="rams-tooltip-desc">Step magnification up</span>
            </span>
          </span>

          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={requestFitToView}
              aria-label="Fit figure to viewport"
              className="rams-btn-ghost h-7 rounded-[var(--radius-pill)] px-2 text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <Maximize2 className="h-3 w-3 hidden sm:inline-block" aria-hidden="true" />
              <span>Fit</span>
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="top"
              data-align="left"
            >
              <span className="rams-tooltip-head">
                <span>Zoom to fit</span>
                <kbd className="rams-kbd">0</kbd>
              </span>
              <span className="rams-tooltip-desc">
                Center the whole figure in view
              </span>
            </span>
          </span>

          <span aria-hidden="true" className="studio-topbar-divider" />

          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={toggleLoupePinned}
              aria-pressed={loupePinned}
              aria-label={loupePinned ? 'Unpin precision loupe' : 'Pin precision loupe'}
              className={`rams-icon-btn h-7 w-7 rounded-[var(--radius-pill)] ${
                loupePinned ? 'is-active' : ''
              }`}
            >
              <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="top"
              data-align="right"
            >
              <span className="rams-tooltip-head">
                <span>
                  {loupePinned ? 'Return loupe to cursor' : 'Dock loupe to corner'}
                </span>
              </span>
              <span className="rams-tooltip-desc">
                {loupePinned
                  ? 'Let the magnifier follow your pointer in precision tools'
                  : 'Pin the 8x magnifier to the bottom-left corner'}
              </span>
            </span>
          </span>
        </div>

        {liveReadoutNode && (
          <div
            aria-label="Live cursor coordinates"
            className={`studio-coords-pill glass-pill tabular-nums ${
              loupePinned || (!loupeFollowCursor && LOUPE_AUTO_TOOLS.has(activeTool))
                ? 'studio-coords-hide-compact'
                : ''
            }`}
          >
            {liveReadoutNode}
          </div>
        )}
      </div>

      {/* Bottom-Center Floating Figma Tool Dock */}
      <nav
        aria-label="Canvas tool dock"
        className="studio-dock-wrap"
      >
        <div className="studio-dock-pill glass-pill">
          {coreTools.map((tool) => {
            const Icon = tool.icon;
            const ariaTitle = tool.shortcut
              ? `${tool.label} (${tool.shortcut})`
              : tool.label;
            return (
              <span key={tool.id} className="rams-tooltip-host">
                <button
                  type="button"
                  onClick={tool.onClick}
                  disabled={tool.disabled}
                  aria-label={ariaTitle}
                  aria-pressed={tool.active}
                  className={`studio-dock-btn ${
                    tool.active ? 'studio-dock-btn-active' : ''
                  }`}
                >
                  <Icon
                    className="h-[15px] w-[15px] shrink-0"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span className="studio-dock-label">{tool.shortLabel}</span>
                  {tool.active && <span aria-hidden="true" className="studio-dock-dot" />}
                </button>
                <span
                  role="tooltip"
                  className="rams-tooltip"
                  data-pos="top"
                  data-align="center"
                >
                  <span className="rams-tooltip-head">
                    <span>{tool.label}</span>
                    {tool.shortcut && <kbd className="rams-kbd">{tool.shortcut}</kbd>}
                  </span>
                  <span className="rams-tooltip-desc">{tool.description}</span>
                </span>
              </span>
            );
          })}

          <span aria-hidden="true" className="studio-topbar-divider" />

          {/* Secondary tools & overlays More popover */}
          <div className="relative" ref={moreRef}>
            <span className="rams-tooltip-host">
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                aria-label="More tools and overlays"
                className={`studio-dock-btn ${
                  moreOpen || isSecondaryActive ? 'studio-dock-btn-active' : ''
                }`}
              >
                <MoreHorizontal
                  className="h-[15px] w-[15px] shrink-0"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <span className="studio-dock-label">More</span>
                {isSecondaryActive && <span aria-hidden="true" className="studio-dock-dot" />}
              </button>
              {!moreOpen && (
                <span
                  role="tooltip"
                  className="rams-tooltip"
                  data-pos="top"
                  data-align="right"
                >
                  <span className="rams-tooltip-head">
                    <span>More tools &amp; overlays</span>
                  </span>
                  <span className="rams-tooltip-desc">
                    Colorbar, measure, masks, guided trace, error bars, and grid
                  </span>
                </span>
              )}
            </span>

            {moreOpen && (
              <div
                role="menu"
                aria-label="Secondary tools and display overlays"
                className="glass-popover studio-more-popover absolute bottom-[calc(100%+10px)] right-0 z-[var(--z-popover)] w-60 p-1.5"
              >
                <div className="px-2.5 pb-1 pt-1 text-[11px] font-medium text-[var(--ink-tertiary)]">
                  Precision tools
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('colorbar')}
                  className={`studio-menu-item ${
                    activeTool === 'colorbar' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Colorbar strip</span>
                  </span>
                  <kbd className="rams-kbd">C</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('measure')}
                  className={`studio-menu-item ${
                    activeTool === 'measure' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Measure</span>
                  </span>
                  <kbd className="rams-kbd">D</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('mask-brush')}
                  className={`studio-menu-item ${
                    activeTool === 'mask-brush' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Brush className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Brush mask</span>
                  </span>
                  <kbd className="rams-kbd">M</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('mask-lasso')}
                  className={`studio-menu-item ${
                    activeTool === 'mask-lasso' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Lasso className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Lasso mask</span>
                  </span>
                  <kbd className="rams-kbd">L</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('mask-wand')}
                  className={`studio-menu-item ${
                    activeTool === 'mask-wand' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Magic wand</span>
                  </span>
                  <kbd className="rams-kbd">W</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('mask-eraser')}
                  className={`studio-menu-item ${
                    activeTool === 'mask-eraser' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Mask eraser</span>
                  </span>
                  <kbd className="rams-kbd">E</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('guided-trace')}
                  className={`studio-menu-item ${
                    activeTool === 'guided-trace' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Spline className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Guided trace</span>
                  </span>
                  <kbd className="rams-kbd">T</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('error-bars')}
                  className={`studio-menu-item ${
                    activeTool === 'error-bars' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <MoveVertical className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Error bars</span>
                  </span>
                  <kbd className="rams-kbd">R</kbd>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('heatmap-line')}
                  className={`studio-menu-item ${
                    activeTool === 'heatmap-line' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>1D heatmap cut</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => selectSecondary('eyedropper')}
                  className={`studio-menu-item ${
                    activeTool === 'eyedropper' ? 'studio-menu-item-active' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Pipette className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sample curve color</span>
                  </span>
                </button>

                <hr className="rams-divider my-1.5" />

                <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-[var(--ink-tertiary)]">
                  Snapping and overlays
                </div>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={magneticSnap}
                  onClick={toggleMagneticSnap}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Magnet className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Magnetic snap</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="rams-kbd">S</kbd>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${
                        magneticSnap ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showGridOverlay}
                  onClick={toggleGridOverlay}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Grid3x3 className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Grid overlay</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${
                      showGridOverlay ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                    }`}
                  />
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showVerificationOverlay}
                  onClick={toggleVerificationOverlay}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Eye className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Fit overlay</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="rams-kbd">O</kbd>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${
                        showVerificationOverlay
                          ? 'bg-[var(--accent)]'
                          : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={extendedCrosshair}
                  onClick={toggleExtendedCrosshair}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Crosshair className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Extended crosshair</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <kbd className="rams-kbd">\</kbd>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${
                        extendedCrosshair ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  </span>
                </button>

                <hr className="rams-divider my-1.5" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false);
                    openModal('shortcuts');
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Keyboard className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Keyboard shortcuts</span>
                  </span>
                  <kbd className="rams-kbd">?</kbd>
                </button>
              </div>
            )}
          </div>
        </div>
      </nav>
    </>
  );
}
