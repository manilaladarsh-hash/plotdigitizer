import { Scan, Upload, X } from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type JSX,
} from 'react';
import './studio.css';
import { CVWorkerProvider, useCVActions } from '../../hooks/useCVWorker.tsx';
import { useFileIngestion } from '../../hooks/useFileIngestion.ts';
import { useStudioShortcuts } from '../../hooks/useStudioShortcuts.ts';
import {
  getPlotTypeMeta,
  HOMOGRAPHY_CORNER_SPECS,
  type StudioTool,
} from '../../store/constants.ts';
import { getActiveAxis, useStudioStore } from '../../store/studioStore.ts';
import type { AxisSystem } from '../../types/domain.ts';
import { CanvasStage } from './CanvasStage.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { DataVerificationDrawer } from './DataVerificationDrawer.tsx';
import { FloatingLoupe } from './FloatingLoupe.tsx';
import { FloatingPinPopover } from './FloatingPinPopover.tsx';
import { FloatingPointPopover } from './FloatingPointPopover.tsx';
import { FloatingToolDock } from './FloatingToolDock.tsx';
import { InspectorPanel } from './InspectorPanel.tsx';
import { TopFloatingBar } from './TopFloatingBar.tsx';
import { WelcomeStage } from './WelcomeStage.tsx';

const QuickGuideModal = lazy(() =>
  import('./QuickGuideModal.tsx').then((m) => ({ default: m.QuickGuideModal })),
);
const ExportModal = lazy(() =>
  import('./modals/ExportModal.tsx').then((m) => ({ default: m.ExportModal })),
);
const ImageEditModal = lazy(() =>
  import('./modals/ImageEditModal.tsx').then((m) => ({ default: m.ImageEditModal })),
);
const ImportDataModal = lazy(() =>
  import('./modals/ImportDataModal.tsx').then((m) => ({ default: m.ImportDataModal })),
);
const PdfCropModal = lazy(() =>
  import('./modals/PdfCropModal.tsx').then((m) => ({ default: m.PdfCropModal })),
);
const SamplePickerModal = lazy(() =>
  import('./modals/SamplePickerModal.tsx').then((m) => ({ default: m.SamplePickerModal })),
);
const ShortcutSheet = lazy(() =>
  import('./modals/ShortcutSheet.tsx').then((m) => ({ default: m.ShortcutSheet })),
);

function formatOfferTick(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 1e-12) return '0';
  const rounded = Number(value.toPrecision(4));
  if (Math.abs(rounded) >= 1e5 || (Math.abs(rounded) > 0 && Math.abs(rounded) < 1e-3)) {
    return rounded.toExponential().replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  return String(rounded);
}

function getStepPrompt(tool: StudioTool, axis: AxisSystem): string | null {
  if (tool === 'calibrate') {
    if (axis.plotType === 'image') return null;
    const isHomography =
      (axis.plotType === 'xy' || axis.plotType === 'heatmap') &&
      axis.calibrationModel === 'homography';
    if (isHomography) {
      const placedCorners = axis.pins.filter((p) => p.role === 'corner').length;
      const nextCorner = HOMOGRAPHY_CORNER_SPECS[placedCorners];
      if (nextCorner) {
        return `Click ${nextCorner.shortLabel} (${nextCorner.description.toLowerCase()}), or drag any pin to refine`;
      }
      return 'All 4 homography corners placed. Click any pin to edit values or drag to refine.';
    }

    const meta = getPlotTypeMeta(axis.plotType);
    const specs =
      axis.sharedXAxisId && axis.plotType === 'xy'
        ? meta.pinSpecs.filter((sp) => sp.role === 'y1' || sp.role === 'y2')
        : meta.pinSpecs;
    const missing = specs.find(
      (sp) => !axis.pins.some((p) => p.role === sp.role),
    );
    if (missing) {
      if (missing.role === 'x1') {
        return 'Click the left tick on the X axis (X1), or drag any pin to adjust.';
      }
      if (missing.role === 'x2') {
        return 'Click the right tick on the X axis (X2), or drag any pin to adjust.';
      }
      if (missing.role === 'y1') {
        return 'Click the bottom tick on the Y axis (Y1), or drag any pin to adjust.';
      }
      if (missing.role === 'y2') {
        return 'Click the top tick on the Y axis (Y2), or drag any pin to adjust.';
      }
      return `Click ${missing.shortLabel} (${missing.description.toLowerCase()}), or drag any pin to refine.`;
    }
    return 'Click any pin to edit its coordinate value, or drag to refine.';
  }

  switch (tool) {
    case 'heatmap-line':
      return 'Drag across the heatmap to sample a 1D intensity profile cut.';
    case 'guided-trace':
      return 'Click waypoints along the curve for shortest-path tracing, then commit.';
    case 'colorbar':
      return 'Drag from Zmin to Zmax along the figure colorbar strip.';
    case 'mask-lasso':
      return 'Click polygon vertices around the curve region, then double-click to close.';
    case 'measure':
      return 'Click vertices on the figure to measure; double-click or press Enter to finish.';
    case 'template-box':
      return 'Drag a tight rectangle around one reference marker symbol.';
    case 'eyedropper':
      return 'Click directly on any curve to pick its color and preview points.';
    case 'erase-points':
      return 'Swipe over stray points to erase them. Press Ctrl+Z to undo a stroke.';
    default:
      return null;
  }
}

function StudioWorkspaceInner(): JSX.Element {
  useStudioShortcuts();

  const theme = useStudioStore((s) => s.theme);
  const hasImage = useStudioStore((s) => Boolean(s.project.imageDataUrl));
  const hasProcessedCanvas = useStudioStore((s) => s.processedCanvas !== null);
  const hasProcessedImageData = useStudioStore((s) => s.processedImageData !== null);
  const imageVersion = useStudioStore((s) => s.imageVersion);
  const activeTool = useStudioStore((s) => s.activeTool);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);

  const detectedPlotBoxOffer = useStudioStore((s) => s.detectedPlotBoxOffer);
  const applyDetectedPlotBox = useStudioStore((s) => s.applyDetectedPlotBox);
  const applyOcrCalibration = useStudioStore((s) => s.applyOcrCalibration);
  const dismissDetectedPlotBoxOffer = useStudioStore(
    (s) => s.dismissDetectedPlotBoxOffer,
  );
  const quickGuideOpen = useStudioStore((s) => s.quickGuideOpen);

  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const activeModal = useStudioStore((s) => s.activeModal);
  const pendingPdfFile = useStudioStore((s) => s.pendingPdfFile);
  const closeModal = useStudioStore((s) => s.closeModal);
  const toast = useStudioStore((s) => s.toast);
  const clearToast = useStudioStore((s) => s.clearToast);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);
  const cvStatusMessage = useStudioStore((s) => s.cvStatusMessage);

  const { runAutoCalibrateWithOcr, runFullAutoDigitize, runSetupAllPanels } = useCVActions();
  const ingestFile = useFileIngestion();
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);
  const lastAssistedImageVersionRef = useRef<number>(-1);

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  // Quiet background Smart Auto-Calibrate (plot box + local tick OCR + multi-panel) for fresh uncalibrated figures
  useEffect(() => {
    if (!hasProcessedImageData) return;
    if (lastAssistedImageVersionRef.current === imageVersion) return;

    const state = useStudioStore.getState();
    const axis = getActiveAxis(state);
    if (
      axis.quality.isValid ||
      axis.pins.length > 0 ||
      (axis.plotType !== 'xy' && axis.plotType !== 'heatmap')
    ) {
      lastAssistedImageVersionRef.current = imageVersion;
      return;
    }

    lastAssistedImageVersionRef.current = imageVersion;
    void runAutoCalibrateWithOcr({ silent: true });
  }, [imageVersion, hasProcessedImageData, runAutoCalibrateWithOcr]);

  // Keyboard support for multi-point marquee selection (Delete / Backspace / Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const state = useStudioStore.getState();
      if (
        state.selectedPointIds.length === 0 ||
        state.commandPaletteOpen ||
        state.activeModal !== null ||
        state.quickGuideOpen
      ) {
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        state.deleteSelectedPoints();
      } else if (e.key === 'Escape' && !state.selectedPinId && !state.selectedPointId) {
        e.preventDefault();
        state.clearSelectedPoints();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Reset drag veil cleanly if the OS drag ends or the window loses focus
  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, []);

  // Auto-dismiss transient floating toast pill
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => clearToast(), 3800);
    return () => window.clearTimeout(timer);
  }, [toast, clearToast]);

  const hasDraggedFiles = (e: DragEvent<HTMLDivElement>): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    if (dragDepthRef.current === 1) {
      setIsDraggingFile(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFile(false);
    const file = e.dataTransfer.files[0];
    if (file) {
      void ingestFile(file);
    }
  };

  const stepPrompt = useMemo(
    () => (hasProcessedCanvas ? getStepPrompt(activeTool, activeAxis) : null),
    [hasProcessedCanvas, activeTool, activeAxis],
  );

  const showAssistOffer =
    hasProcessedCanvas &&
    detectedPlotBoxOffer !== null &&
    !dataSheetOpen &&
    activeAxis.pins.length === 0;

  const offerOcr = detectedPlotBoxOffer?.ocrResult ?? null;
  const offerPanels = offerOcr?.panels ?? [];
  const activeOfferPanelIndex = detectedPlotBoxOffer?.selectedPanelIndex ?? 0;
  const hasConfidentOfferOcr = Boolean(
    detectedPlotBoxOffer?.hasConfidentOcr && offerOcr?.xFit && offerOcr?.yFit,
  );

  const hasToastBanner = Boolean((isCvBusy && cvStatusMessage) || toast);

  return (
    <div
      data-theme={theme}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="studio-root studio-spatial-root"
    >
      {/* Layer 0: Full-Bleed Infinite Spatial Canvas */}
      <CanvasStage />

      {/* Layer 10: Airy Apple-Minimal Welcome Stage when empty */}
      {!hasImage && <WelcomeStage />}

      {/* Layer 20: Floating Top Frosted Islands */}
      <TopFloatingBar />

      {/* Layer 10: Smart Assisted Calibration Floating Offer Banner */}
      {showAssistOffer && (
        <div
          role="region"
          aria-label="Automatic axis detection offer"
          style={{
            maxWidth: 'min(736px, calc(100vw - 24px))',
            ...(offerPanels.length > 1 ? { borderRadius: 16 } : {}),
          }}
          className={`studio-assist-banner glass-pill ${
            hasToastBanner ? 'studio-assist-banner-offset' : ''
          }`}
        >
          {hasConfidentOfferOcr && offerOcr?.xFit && offerOcr?.yFit ? (
            <>
              <span className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-primary)] tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Scan
                    className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <span>Axes &amp; values read:</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="font-medium">
                    X {formatOfferTick(offerOcr.xFit.v1)}..{formatOfferTick(offerOcr.xFit.v2)}
                  </span>
                  {offerOcr.xFit.scale === 'log10' && (
                    <span className="rounded-[var(--radius-pill)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--accent)]">
                      log
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="font-medium">
                    Y {formatOfferTick(offerOcr.yFit.v1)}..{formatOfferTick(offerOcr.yFit.v2)}
                  </span>
                  {offerOcr.yFit.scale === 'log10' && (
                    <span className="rounded-[var(--radius-pill)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--accent)]">
                      log
                    </span>
                  )}
                </span>
              </span>

              {offerPanels.length > 1 && (
                <div
                  role="group"
                  aria-label="Detected plot panels"
                  className="inline-flex items-center gap-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-subtle)] p-0.5"
                >
                  {offerPanels.map((_, idx) => {
                    const isSelected = idx === activeOfferPanelIndex;
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={isCvBusy}
                        aria-pressed={isSelected}
                        onClick={() =>
                          void runAutoCalibrateWithOcr({
                            silent: true,
                            panelIndex: idx,
                          })
                        }
                        className={`h-6 rounded-[var(--radius-pill)] px-2 text-[11px] whitespace-nowrap transition-surface ${
                          isSelected
                            ? 'bg-[var(--bg-surface)] font-semibold text-[var(--ink-primary)] shadow-[var(--shadow-segment)]'
                            : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        Panel {idx + 1}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-1">
                <button
                  type="button"
                  disabled={isCvBusy}
                  onClick={() => void runFullAutoDigitize()}
                  className="rams-btn-accent rams-btn-sm rounded-[var(--radius-pill)] px-3"
                >
                  Auto-calibrate &amp; extract
                </button>
                <button
                  type="button"
                  disabled={isCvBusy}
                  onClick={() => applyOcrCalibration(offerOcr)}
                  className="rams-btn-subtle rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
                >
                  Apply axes
                </button>
                {offerPanels.length > 1 && (
                  <button
                    type="button"
                    disabled={isCvBusy}
                    onClick={() => void runSetupAllPanels()}
                    className="rams-btn-subtle rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
                  >
                    Setup all {offerPanels.length} panels
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    dismissDetectedPlotBoxOffer();
                    setActiveTool('calibrate');
                  }}
                  className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] text-[var(--ink-secondary)]"
                >
                  Manual
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
                <Scan
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span>Axes detected automatically</span>
              </span>

              {offerPanels.length > 1 && (
                <div
                  role="group"
                  aria-label="Detected plot panels"
                  className="inline-flex items-center gap-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-subtle)] p-0.5"
                >
                  {offerPanels.map((_, idx) => {
                    const isSelected = idx === activeOfferPanelIndex;
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={isCvBusy}
                        aria-pressed={isSelected}
                        onClick={() =>
                          void runAutoCalibrateWithOcr({
                            silent: true,
                            panelIndex: idx,
                          })
                        }
                        className={`h-6 rounded-[var(--radius-pill)] px-2 text-[11px] whitespace-nowrap transition-surface ${
                          isSelected
                            ? 'bg-[var(--bg-surface)] font-semibold text-[var(--ink-primary)] shadow-[var(--shadow-segment)]'
                            : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        Panel {idx + 1}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (offerOcr && (offerOcr.xFit || offerOcr.yFit)) {
                      applyOcrCalibration(offerOcr);
                    } else {
                      applyDetectedPlotBox();
                    }
                  }}
                  className="rams-btn-accent rams-btn-sm rounded-[var(--radius-pill)] px-3"
                >
                  Apply 4 pins
                </button>
                {offerPanels.length > 1 && (
                  <button
                    type="button"
                    disabled={isCvBusy}
                    onClick={() => void runSetupAllPanels()}
                    className="rams-btn-subtle rams-btn-sm rounded-[var(--radius-pill)] px-2.5"
                  >
                    Setup all {offerPanels.length}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    dismissDetectedPlotBoxOffer();
                    setActiveTool('calibrate');
                  }}
                  className="rams-btn-ghost rams-btn-sm rounded-[var(--radius-pill)] text-[var(--ink-secondary)]"
                >
                  Place manually
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Layer 10: Quiet Contextual Step Prompt (only when placing pins / drawing cut / trace) */}
      {stepPrompt && !showAssistOffer && !toast && !isCvBusy && !dataSheetOpen && (
        <div
          role="status"
          aria-live="polite"
          className="studio-step-prompt glass-pill"
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
          />
          <span className="truncate">{stepPrompt}</span>
        </div>
      )}

      {/* Layer 70: Floating CV Busy / Transient Status Pill */}
      {(isCvBusy && cvStatusMessage) || toast ? (
        <div
          role="status"
          aria-live="polite"
          className="studio-toast-pill glass-pill"
        >
          {isCvBusy && cvStatusMessage ? (
            <>
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
              />
              <span className="truncate">{cvStatusMessage}</span>
            </>
          ) : toast ? (
            <>
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  toast.tone === 'verified'
                    ? 'bg-[var(--status-verified)]'
                    : toast.tone === 'warn'
                      ? 'bg-[var(--status-warn)]'
                      : toast.tone === 'error'
                        ? 'bg-[var(--status-error)]'
                        : 'bg-[var(--accent)]'
                }`}
              />
              <span className="truncate">{toast.text}</span>
              <button
                type="button"
                onClick={clearToast}
                aria-label="Dismiss notification"
                className="rams-icon-btn h-5 w-5 rounded-[var(--radius-pill)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {/* Layer 40: Contextual On-Canvas Pin & Point Popovers */}
      <FloatingPinPopover />
      <FloatingPointPopover />

      {/* Layer 20: Auto-Appearing Floating Precision Loupe */}
      <FloatingLoupe />

      {/* Layer 20: Floating Bottom-Center Figma Tool Dock & Bottom-Left Zoom Pill */}
      <FloatingToolDock />

      {/* Layer 20: Floating Collapsible Right Inspector (owned by spatial-panels) */}
      <InspectorPanel />

      {/* Layer 22 / 30: Floating Data & Fit Pill / Slide-Over Sheet (owned by spatial-panels) */}
      <DataVerificationDrawer />

      {/* Layer 60: Spotlight Command Palette */}
      <CommandPalette />

      {/* Full-Window OS Drag-and-Drop Apple Frosted Veil */}
      {isDraggingFile && (
        <div
          aria-live="polite"
          onDragOver={handleDragOver}
          onDrop={(e) => {
            e.stopPropagation();
            handleDrop(e);
          }}
          className="studio-drop-veil"
        >
          <div className="studio-drop-veil-frame">
            <div className="glass-island-strong flex max-w-md flex-col items-center gap-2.5 px-8 py-7 text-center shadow-[var(--shadow-popover)]">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent)]">
                <Upload className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="text-[0.9375rem] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                Drop figure, PDF, or WebPlotDigitizer archive to open
              </div>
              <p className="m-0 text-[12.5px] text-[var(--ink-secondary)]">
                PNG, JPG, WebP, SVG, PDF, or .tar / .json project. Stays local in your browser.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Layer 50: Floating Architectural Modals (lazy-loaded on demand) */}
      <Suspense fallback={null}>
        {quickGuideOpen && <QuickGuideModal />}
        {activeModal === 'export' && <ExportModal />}
        {activeModal === 'pdf' && (
          <PdfCropModal file={pendingPdfFile} onClose={closeModal} />
        )}
        {activeModal === 'samples' && <SamplePickerModal />}
        {activeModal === 'imageEdits' && <ImageEditModal />}
        {activeModal === 'importData' && <ImportDataModal />}
        {activeModal === 'shortcuts' && <ShortcutSheet />}
      </Suspense>
    </div>
  );
}

export function StudioWorkspace(_props?: {
  onNavigateHome?: () => void;
}): JSX.Element {
  return (
    <CVWorkerProvider>
      <StudioWorkspaceInner />
    </CVWorkerProvider>
  );
}
