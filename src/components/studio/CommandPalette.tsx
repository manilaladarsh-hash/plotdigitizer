import {
  Activity,
  Axis3d,
  BookOpen,
  Check,
  CircleDot,
  Copy,
  Crosshair,
  Download,
  Eraser,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  Filter,
  Frame,
  Grid3x3,
  History,
  Keyboard,
  Layers,
  Magnet,
  Maximize2,
  Moon,
  MoveVertical,
  PanelRight,
  Pin,
  Pipette,
  Plus,
  Scan,
  Search,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Sun,
  Table2,
  Undo2,
  Wand2,
  Wrench,
  ZoomIn,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from 'react';
import { findBestCurveFit, transformSeriesSingle } from '../../core/analysis/index.ts';
import {
  exportCsv,
  exportWpdTarArchive,
  generateMatlabScript,
  generatePythonMatplotlib,
} from '../../core/export/index.ts';
import { useCVActions } from '../../hooks/useCVWorker.tsx';
import { SAMPLE_CATALOG } from '../../samples/index.ts';
import { PLOT_TYPE_LIST, type StudioTool } from '../../store/constants.ts';
import { getActiveAxis, getActiveDataset, useStudioStore } from '../../store/studioStore.ts';
import type { FitModelType, PlotType } from '../../types/domain.ts';

const PLAIN_PLOT_TYPE_LABELS: Record<PlotType, string> = {
  xy: '2D X-Y chart',
  heatmap: '2D Heatmap / Color map',
  bar: 'Bar / Histogram',
  polar: 'Polar chart',
  ternary: 'Ternary diagram',
  map: 'Map / Scale bar',
  pie: 'Pie / Donut chart',
  radar: 'Radar / Spider chart',
  'circular-chart': 'Circular recorder',
  image: 'Image measurements',
};

const FIT_MODEL_LABELS: Record<FitModelType, string> = {
  linear: 'Linear',
  polynomial: 'Polynomial',
  exponential: 'Exponential',
  power: 'Power law',
  gaussian: 'Gaussian peak',
  lorentzian: 'Lorentzian peak',
  'pseudo-voigt': 'Pseudo-Voigt peak',
  'stretched-exp': 'Stretched exp (KWW)',
  'double-exp': 'Double exponential',
  'damped-sine': 'Damped cosine',
  logistic: 'Logistic sigmoid',
  custom: 'Custom formula',
};

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  keywords: string;
  shortcut?: string;
  icon: ComponentType<{ className?: string }>;
  disabled?: boolean;
  run: () => void;
}

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'plotdigitizer-data'
  );
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function scoreSubsequence(q: string, text: string): number {
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let ti = 0; ti < text.length && qi < q.length; ti++) {
    if (text[ti] === q[qi]) {
      qi++;
      streak++;
      score += 1 + streak;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : 0;
}

function scoreAction(query: string, action: PaletteAction): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const label = action.label.toLowerCase();
  const group = action.group.toLowerCase();
  const subtitle = (action.subtitle ?? '').toLowerCase();
  const keywords = action.keywords.toLowerCase();
  const combined = `${label} ${keywords} ${group} ${subtitle}`;

  if (label === q) return 400;
  if (label.startsWith(q)) return 320;
  const labelIdx = label.indexOf(q);
  if (labelIdx !== -1) return 260 - Math.min(60, labelIdx);

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    if (tokens.every((tok) => label.includes(tok))) return 220;
    if (tokens.every((tok) => `${label} ${keywords}`.includes(tok))) return 170;
    if (tokens.every((tok) => combined.includes(tok))) return 120;
    return 0;
  }

  const kwIdx = keywords.indexOf(q);
  if (kwIdx !== -1) return 150 - Math.min(30, kwIdx);

  const subIdx = subtitle.indexOf(q);
  if (subIdx !== -1) return 100 - Math.min(30, subIdx);

  if (group.includes(q)) return 80;

  // Compact subsequence match strictly on the action label (never noisy long summaries)
  const labelSubseq = scoreSubsequence(q, label);
  if (labelSubseq > 0) return 30 + Math.min(40, labelSubseq);

  return 0;
}

export function CommandPalette() {
  const open = useStudioStore((s) => s.commandPaletteOpen);
  const setOpen = useStudioStore((s) => s.setCommandPaletteOpen);
  const theme = useStudioStore((s) => s.theme);
  const hasImage = useStudioStore((s) => Boolean(s.project.imageDataUrl));
  const previewCount = useStudioStore((s) => s.previewPoints.length);
  const guidedCount = useStudioStore((s) => s.guidedPreviewPoints.length);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const loupePinned = useStudioStore((s) => s.loupePinned);
  const loupeFollowCursor = useStudioStore((s) => s.loupeFollowCursor);
  const activePointCount = useStudioStore((s) => getActiveDataset(s).points.length);
  const hasSavedSession = useStudioStore((s) => s.hasSavedSession);

  const cv = useCVActions();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const store = () => useStudioStore.getState();

    const switchTool = (tool: StudioTool) => {
      store().setActiveTool(tool);
    };

    const setPointDensity = (
      label: 'Sparse' | 'Balanced' | 'Dense',
      stepPx: number,
    ) => {
      const s = store();
      s.updateExtractionParams((p) => ({
        ...p,
        dxPx: stepPx,
        dyPx: stepPx,
      }));
      s.setActiveInspectorTab('extract');
      s.showToast(`Point density set to ${label} (${stepPx} px step).`, 'info');
    };

    const runFit = (model: FitModelType) => {
      const s = store();
      s.setFitModel(model);
      if (!s.showVerificationOverlay) s.toggleVerificationOverlay();
      s.setDataSheetOpen(true);
    };

    const runAutoBestFit = () => {
      const s = store();
      const ds = getActiveDataset(s);
      const included = ds.points.filter((p) => !p.excluded);
      if (included.length < 2) {
        s.showToast('Add at least 2 points to auto-find the best curve fit.', 'warn');
        return;
      }
      try {
        const result = findBestCurveFit(ds.points);
        const best = result?.best;
        if (!best) {
          s.showToast('Could not match a curve model to the current points.', 'warn');
          return;
        }
        if (best.model === 'polynomial' && best.degree) {
          s.setFitPolyDegree(best.degree);
        }
        s.setFitModel(best.model);
        if (!s.showVerificationOverlay) s.toggleVerificationOverlay();
        s.setDataSheetOpen(true);
        const label = FIT_MODEL_LABELS[best.model] ?? best.model;
        s.showToast(`Best match: ${label} (R² ${best.rSquared.toFixed(4)}).`, 'verified');
      } catch (err) {
        s.showToast(
          err instanceof Error ? err.message : 'Auto-fit could not evaluate this curve.',
          'warn',
        );
      }
    };

    const quickCopyCsv = () => {
      const s = store();
      const csv = exportCsv(s.project.datasets, s.project.axisSystems, {
        includeUncertainty: true,
        sanitizeFormulas: true,
      });
      void navigator.clipboard
        .writeText(csv)
        .then(() => {
          useStudioStore.getState().showToast('Copied CSV to clipboard.', 'verified');
        })
        .catch(() => {
          useStudioStore.getState().showToast('Clipboard copy unavailable.', 'warn');
        });
    };

    const quickExportCsv = () => {
      const s = store();
      const csv = exportCsv(s.project.datasets, s.project.axisSystems, {
        includeUncertainty: true,
        sanitizeFormulas: true,
      });
      const filename = `${slugifyTitle(s.project.title)}.csv`;
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
      s.showToast(`Downloaded ${filename}.`, 'verified');
    };

    const quickExportPython = () => {
      const s = store();
      const code = generatePythonMatplotlib(
        s.project.datasets,
        s.project.axisSystems,
        s.datasetFits,
      );
      const filename = `${slugifyTitle(s.project.title)}.py`;
      downloadBlob(new Blob([code], { type: 'text/x-python;charset=utf-8' }), filename);
      s.showToast(`Downloaded ${filename}.`, 'verified');
    };

    const quickExportMatlab = () => {
      const s = store();
      const code = generateMatlabScript(
        s.project.datasets,
        s.project.axisSystems,
        s.datasetFits,
      );
      const filename = `${slugifyTitle(s.project.title)}.m`;
      downloadBlob(new Blob([code], { type: 'text/plain;charset=utf-8' }), filename);
      s.showToast(`Downloaded ${filename}.`, 'verified');
    };

    const quickExportWpdTar = () => {
      const s = store();
      void exportWpdTarArchive(s.project, { gzip: true })
        .then((bytes) => {
          const filename = `${slugifyTitle(s.project.title)}.tar.gz`;
          downloadBlob(new Blob([bytes.slice()], { type: 'application/gzip' }), filename);
          useStudioStore.getState().showToast(`Downloaded ${filename}.`, 'verified');
        })
        .catch((err: unknown) => {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'WPD archive export failed.',
              'error',
            );
        });
    };

    const list: PaletteAction[] = [
      // Computer Vision & Extraction
      {
        id: 'extract-mode-manual',
        group: 'Extraction and vision',
        label: 'Extract mode: Manual clicking (magnetic snap)',
        subtitle: 'Click points yourself with magnetic snap and live magnifier',
        keywords: 'extract mode manual clicking magnetic snap point digitize crosshair',
        shortcut: 'P',
        icon: Crosshair,
        disabled: !hasImage,
        run: () => {
          const s = store();
          s.setActiveInspectorTab('extract');
          s.setInspectorOpen(true);
          s.setActiveTool('manual-point');
        },
      },
      {
        id: 'extract-mode-scatter',
        group: 'Extraction and vision',
        label: 'Extract mode: Scatter dots & error bars',
        subtitle: 'Detect discrete dots and markers with automatic error bars',
        keywords: 'extract mode scatter dots markers symbols error bars blob',
        icon: CircleDot,
        disabled: !hasImage,
        run: () => {
          const s = store();
          s.updateExtractionParams((p) => ({
            ...p,
            algorithm: 'blob-markers',
          }));
          s.setActiveTool('pan');
          s.setActiveInspectorTab('extract');
          s.setInspectorOpen(true);
        },
      },
      {
        id: 'extract-mode-curve',
        group: 'Extraction and vision',
        label: 'Extract mode: Continuous curve',
        subtitle: 'Trace solid, dashed, or crossing lines automatically',
        keywords: 'extract mode continuous curve line trace skeleton ridge',
        icon: Spline,
        disabled: !hasImage,
        run: () => {
          const s = store();
          s.updateExtractionParams((p) => ({
            ...p,
            algorithm: 'skeleton-ridge',
          }));
          s.setActiveTool('pan');
          s.setActiveInspectorTab('extract');
          s.setInspectorOpen(true);
        },
      },
      {
        id: 'manual-undo-last-point',
        group: 'Extraction and vision',
        label: 'Undo last manual point',
        subtitle: 'Remove the most recently placed point from the active series',
        keywords: 'undo last manual point remove delete backspace recent',
        shortcut: 'Backspace',
        icon: Undo2,
        disabled: !hasImage || activePointCount === 0,
        run: () => store().undoLastPoint(),
      },
      {
        id: 'cv-full-auto-digitize',
        group: 'Extraction and vision',
        label: '1-click full auto-digitize (Calibrate + Extract)',
        subtitle: 'Read axes, linear or log scales, and extract curves in one step',
        keywords: '1-click full auto digitize calibrate extract ocr magic automatic one click',
        icon: Sparkles,
        disabled: !hasImage,
        run: () => void cv.runFullAutoDigitize(),
      },
      {
        id: 'cv-auto-calibrate-ocr',
        group: 'Extraction and vision',
        label: 'Auto-calibrate & read tick numbers (Local OCR)',
        subtitle: 'Locate axes, read tick labels locally, and detect linear or log10 scales',
        keywords: 'auto calibrate read tick numbers local ocr axes scale linear log10 detect',
        icon: Scan,
        disabled: !hasImage,
        run: () => void cv.runAutoCalibrateWithOcr({ autoApply: true }),
      },
      {
        id: 'cv-auto-box',
        group: 'Extraction and vision',
        label: 'Auto-detect axes',
        subtitle: 'Find the X and Y axis frame and read tick values automatically',
        keywords: 'auto detect axes plot box calibrate frame ocr',
        icon: Frame,
        disabled: !hasImage,
        run: () => void cv.runAutoCalibrateWithOcr({ autoApply: true }),
      },
      {
        id: 'cv-setup-all-panels',
        group: 'Extraction and vision',
        label: 'Setup all detected panels (multi-panel)',
        subtitle: 'Create independent calibrated axis systems for every subplot at once',
        keywords: 'setup all detected panels multi panel subplot calibrate stacked figure',
        icon: Layers,
        disabled: !hasImage,
        run: () => void cv.runSetupAllPanels(),
      },
      {
        id: 'cv-pick-curve',
        group: 'Extraction and vision',
        label: 'Pick curve on image',
        subtitle: 'Click directly on any curve to sample its color and preview',
        keywords: 'pick curve on image eyedropper sample color click trace pipette',
        icon: Pipette,
        disabled: !hasImage,
        run: () => {
          const s = store();
          s.setActiveInspectorTab('extract');
          s.setInspectorOpen(true);
          s.setActiveTool('eyedropper');
        },
      },
      {
        id: 'cv-trace-all-curves',
        group: 'Extraction and vision',
        label: 'Trace all curves (multi-series)',
        subtitle: 'Extract every detected chromatic curve into color-matched series in one click',
        keywords: 'trace all curves multi series extract all colors automatic batch digitize multiple',
        icon: Sparkles,
        disabled: !hasImage,
        run: () => void cv.runTraceAllCurves(),
      },
      {
        id: 'cv-next-curve',
        group: 'Extraction and vision',
        label: 'Trace another curve',
        subtitle: 'Create a new series and start tracing the next curve',
        keywords: 'trace another curve add new series next multi curve extract',
        icon: Plus,
        disabled: !hasImage,
        run: () => store().addNextSeriesAndExtract(),
      },
      {
        id: 'cv-erase-stray-points',
        group: 'Extraction and vision',
        label: 'Erase stray points (brush)',
        subtitle: 'Swipe across the figure to remove stray digitized points cleanly',
        keywords: 'erase stray points brush swipe delete remove outliers clean noise eraser tool',
        icon: Eraser,
        disabled: !hasImage,
        run: () => switchTool('erase-points'),
      },
      {
        id: 'density-sparse',
        group: 'Extraction and vision',
        label: 'Point density: Sparse',
        subtitle: 'Coarse spacing (24 px step) for fewer, cleaner points',
        keywords: 'point density sparse coarse low resolution fewer points step dx dy 24',
        icon: SlidersHorizontal,
        disabled: !hasImage,
        run: () => setPointDensity('Sparse', 24),
      },
      {
        id: 'density-balanced',
        group: 'Extraction and vision',
        label: 'Point density: Balanced',
        subtitle: 'Default balanced spacing (8 px step) for everyday curves',
        keywords: 'point density balanced medium default normal resolution step dx dy 8',
        icon: SlidersHorizontal,
        disabled: !hasImage,
        run: () => setPointDensity('Balanced', 8),
      },
      {
        id: 'density-dense',
        group: 'Extraction and vision',
        label: 'Point density: Dense',
        subtitle: 'High-resolution spacing (3 px step) for sharp peaks and fine detail',
        keywords: 'point density dense fine high resolution more points detailed step dx dy 3',
        icon: SlidersHorizontal,
        disabled: !hasImage,
        run: () => setPointDensity('Dense', 3),
      },
      {
        id: 'cv-run-extract',
        group: 'Extraction and vision',
        label: 'Run extraction',
        subtitle: 'Preview candidate points on active series',
        keywords: 'run extraction auto trace curve cv',
        icon: Sparkles,
        disabled: !hasImage,
        run: () => {
          const s = store();
          const willAutoTrigger =
            !s.livePreviewEnabled || s.activeInspectorTab !== 'extract';
          s.setActiveInspectorTab('extract');
          s.setInspectorOpen(true);
          s.setLivePreviewEnabled(true);
          if (!willAutoTrigger) {
            void cv.runExtractionNow(false);
          }
        },
      },
      {
        id: 'cv-commit-preview',
        group: 'Extraction and vision',
        label: 'Commit preview',
        subtitle:
          previewCount > 0
            ? `Commit ${previewCount} previewed points`
            : guidedCount > 0
              ? `Commit ${guidedCount} guided-trace points`
              : 'Commit active extraction preview',
        keywords: 'commit preview accept save points',
        shortcut: 'Enter',
        icon: Check,
        disabled: !hasImage || (previewCount === 0 && guidedCount === 0),
        run: () => {
          const s = store();
          if (s.guidedPreviewPoints.length > 0) s.commitGuidedTrace();
          else if (s.previewPoints.length > 0) void cv.commitAndOptionallyDetectErrorBars();
        },
      },
      {
        id: 'cv-remove-grid',
        group: 'Extraction and vision',
        label: 'Remove grid lines',
        subtitle: 'Erase faint background grid lines behind curves',
        keywords: 'remove grid lines clean background',
        icon: Grid3x3,
        disabled: !hasImage,
        run: () => void cv.runRemoveGrid(),
      },
      {
        id: 'cv-error-bars',
        group: 'Extraction and vision',
        label: 'Auto error bars',
        subtitle: 'Detect vertical and horizontal uncertainty bars',
        keywords: 'auto detect error bars whiskers uncertainty',
        icon: MoveVertical,
        disabled: !hasImage,
        run: () => void cv.runDetectErrorBars(),
      },
      {
        id: 'cv-ink-check',
        group: 'Extraction and vision',
        label: 'Run Ink Check audit',
        subtitle: 'Verify extracted points align with curve ink on the figure',
        keywords: 'ink check verify audit accuracy',
        icon: Wand2,
        disabled: !hasImage,
        run: () => void cv.runInkCheck(),
      },
      {
        id: 'cv-auto-mask',
        group: 'Extraction and vision',
        label: 'Auto-mask plot box',
        subtitle: 'Restrict extraction inside the calibrated axes box',
        keywords: 'mask plot box interior region',
        icon: Frame,
        disabled: !hasImage,
        run: () => store().autoMaskPlotBox(),
      },

      // Curve Fitting
      {
        id: 'fit-auto-best',
        group: 'Curve fitting',
        label: 'Auto-find best fit',
        subtitle: 'Test all curve models and apply the highest-accuracy match',
        keywords: 'auto find best fit automatic curve model regression recommend',
        icon: Sparkles,
        disabled: !hasImage,
        run: runAutoBestFit,
      },
      {
        id: 'fit-gaussian',
        group: 'Curve fitting',
        label: 'Fit Gaussian',
        subtitle: 'Bell-shaped Gaussian peak model',
        keywords: 'fit gaussian peak curve model',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('gaussian'),
      },
      {
        id: 'fit-lorentzian',
        group: 'Curve fitting',
        label: 'Fit Lorentzian',
        subtitle: 'Nonlinear Lorentzian resonance peak',
        keywords: 'fit lorentzian peak resonance curve',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('lorentzian'),
      },
      {
        id: 'fit-pseudo-voigt',
        group: 'Curve fitting',
        label: 'Fit Pseudo-Voigt peak',
        subtitle: 'Lorentzian + Gaussian lineshape for XRD, NMR/NQR, Raman',
        keywords: 'fit pseudo voigt peak spectroscopy xrd nmr nqr raman fwhm',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('pseudo-voigt'),
      },
      {
        id: 'fit-stretched-exp',
        group: 'Curve fitting',
        label: 'Fit Stretched exponential (KWW)',
        subtitle: 'Relaxation decay y = A*exp(-(x/tau)^beta) + y0',
        keywords: 'fit stretched exponential kww relaxation t1 beta tau decay',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('stretched-exp'),
      },
      {
        id: 'fit-double-exp',
        group: 'Curve fitting',
        label: 'Fit Double exponential',
        subtitle: 'Two-component exponential decay or growth',
        keywords: 'fit double bi exponential two component relaxation decay',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('double-exp'),
      },
      {
        id: 'fit-damped-sine',
        group: 'Curve fitting',
        label: 'Fit Damped cosine oscillation',
        subtitle: 'Decaying sinusoidal ringdown A*exp(-gamma*x)*cos(omega*x+phi)+y0',
        keywords: 'fit damped sine cosine oscillation ringdown rabi spin echo',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('damped-sine'),
      },
      {
        id: 'fit-custom',
        group: 'Curve fitting',
        label: 'Fit Custom formula (Arrhenius, Curie-Weiss, Hill...)',
        subtitle: 'Type any safe algebraic formula f(x; a, b, c) to fit via LM',
        keywords: 'fit custom formula equation expression arrhenius curie weiss hill user defined',
        icon: Sparkles,
        disabled: !hasImage,
        run: () => runFit('custom'),
      },
      {
        id: 'analysis-flag-outliers',
        group: 'Curve fitting',
        label: 'Auto-flag stray outliers (MAD)',
        subtitle: 'Automatically exclude erratic spikes from fits and exports',
        keywords: 'auto flag stray outliers mad clean filter exclude noise spikes',
        icon: Filter,
        disabled: !hasImage || activePointCount < 5,
        run: () => {
          store().autoFlagOutliers(3.5);
        },
      },
      {
        id: 'analysis-normalize-01',
        group: 'Curve fitting',
        label: 'Normalize series to [0, 1]',
        subtitle: 'Create a normalized copy of the active series',
        keywords: 'normalize series scale 0 1 transform math',
        icon: SlidersHorizontal,
        disabled: !hasImage || activePointCount < 2,
        run: () => {
          const s = store();
          const ds = getActiveDataset(s);
          const { points, suffix } = transformSeriesSingle(ds.points, 'normalize-01');
          s.createDerivedSeries(`${ds.name} (${suffix})`, points, {
            origin: 'interpolated',
            historyLabel: 'Normalize series',
          });
          s.showToast(`Created normalized copy of ${ds.name}.`, 'verified');
        },
      },
      {
        id: 'analysis-smooth-sg',
        group: 'Curve fitting',
        label: 'Smooth series (Savitzky-Golay)',
        subtitle: 'Create a cubic Savitzky-Golay smoothed copy preserving peak heights',
        keywords: 'smooth series savitzky golay filter denoise copy',
        icon: Spline,
        disabled: !hasImage || activePointCount < 5,
        run: () => {
          const s = store();
          const ds = getActiveDataset(s);
          const { points, suffix } = transformSeriesSingle(ds.points, 'savgol-smooth', {
            windowSize: 7,
          });
          s.createDerivedSeries(`${ds.name} (${suffix})`, points, {
            origin: 'interpolated',
            historyLabel: 'Smooth series (SG-7)',
          });
          s.showToast(`Created smoothed copy of ${ds.name}.`, 'verified');
        },
      },
      {
        id: 'fit-linear',
        group: 'Curve fitting',
        label: 'Fit Linear',
        subtitle: 'Ordinary least-squares straight line',
        keywords: 'fit linear line slope intercept regression',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('linear'),
      },
      {
        id: 'fit-power',
        group: 'Curve fitting',
        label: 'Fit Power law',
        subtitle: 'Power-law scaling y = a * x^b',
        keywords: 'fit power law scaling loglog',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('power'),
      },
      {
        id: 'fit-exponential',
        group: 'Curve fitting',
        label: 'Fit Exponential',
        subtitle: 'Exponential growth or decay',
        keywords: 'fit exponential decay relaxation',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('exponential'),
      },
      {
        id: 'fit-polynomial',
        group: 'Curve fitting',
        label: 'Fit Polynomial',
        subtitle: 'Polynomial regression curve',
        keywords: 'fit polynomial quadratic cubic',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('polynomial'),
      },
      {
        id: 'fit-logistic',
        group: 'Curve fitting',
        label: 'Fit Logistic sigmoid',
        subtitle: 'Sigmoidal transition model',
        keywords: 'fit logistic sigmoid transition',
        icon: Activity,
        disabled: !hasImage,
        run: () => runFit('logistic'),
      },

      // Export & Project
      {
        id: 'export-copy-csv',
        group: 'Export and project',
        label: 'Copy CSV to clipboard',
        subtitle: 'Copy extracted points ready to paste into spreadsheets',
        keywords: 'copy csv clipboard excel sheets spreadsheet paste table',
        icon: Copy,
        disabled: !hasImage,
        run: quickCopyCsv,
      },
      {
        id: 'export-dialog',
        group: 'Export and project',
        label: 'Open Export dialog',
        subtitle: 'Preview and configure all 13 export formats',
        keywords: 'export dialog download copy code table',
        icon: Download,
        disabled: !hasImage,
        run: () => store().openModal('export'),
      },
      ...(hasSavedSession
        ? [
            {
              id: 'project-restore-session',
              group: 'Export and project',
              label: 'Restore previous session',
              subtitle: 'Recover your last auto-saved figure, axes, and curves',
              keywords: 'restore previous session recover autosave resume last work',
              icon: History,
              run: () => void store().restoreSavedSession(),
            },
          ]
        : []),
      {
        id: 'export-csv',
        group: 'Export and project',
        label: 'Export CSV',
        subtitle: 'Download formula-safe comma-separated table',
        keywords: 'export csv table spreadsheet download',
        icon: Download,
        disabled: !hasImage,
        run: quickExportCsv,
      },
      {
        id: 'export-python',
        group: 'Export and project',
        label: 'Export Python',
        subtitle: 'Download Matplotlib reproduction script (.py)',
        keywords: 'export python matplotlib script code',
        icon: Download,
        disabled: !hasImage,
        run: quickExportPython,
      },
      {
        id: 'export-matlab',
        group: 'Export and project',
        label: 'Export MATLAB',
        subtitle: 'Download MATLAB plotting script (.m)',
        keywords: 'export matlab script code',
        icon: Download,
        disabled: !hasImage,
        run: quickExportMatlab,
      },
      {
        id: 'export-wpd-tar',
        group: 'Export and project',
        label: 'Export WPD .tar',
        subtitle: 'Download WebPlotDigitizer v4.2 archive (.tar.gz)',
        keywords: 'export wpd tar archive webplotdigitizer project',
        icon: Download,
        disabled: !hasImage,
        run: quickExportWpdTar,
      },
      {
        id: 'project-import-csv',
        group: 'Export and project',
        label: 'Overlay CSV / paste reference data',
        subtitle: 'Plot your own experimental CSV or Excel rows directly on the figure',
        keywords: 'overlay csv paste reference data import excel origin compare experimental',
        icon: FileSpreadsheet,
        disabled: !hasImage,
        run: () => store().openModal('importData'),
      },
      {
        id: 'project-image-edits',
        group: 'Export and project',
        label: 'Crop, straighten & adjust image',
        subtitle: 'Interactive crop box, fine deskew rotation, auto-contrast, invert, grid removal',
        keywords: 'image edits crop straighten deskew rotate flip brightness contrast auto enhance invert',
        icon: SlidersHorizontal,
        disabled: !hasImage,
        run: () => store().openModal('imageEdits'),
      },
      {
        id: 'project-new',
        group: 'Export and project',
        label: 'New Figure',
        subtitle: 'Clear canvas and return to Welcome Stage',
        keywords: 'new figure blank clear reset welcome',
        icon: FilePlus2,
        disabled: !hasImage,
        run: () => store().clearImage(),
      },
      {
        id: 'project-samples-modal',
        group: 'Export and project',
        label: 'Browse 8 specimens',
        subtitle: 'Open gallery of all calibrated test figures',
        keywords: 'samples specimens gallery examples',
        icon: Layers,
        run: () => store().openModal('samples'),
      },

      // View & Workspace
      {
        id: 'view-inspector',
        group: 'View and workspace',
        label: inspectorOpen ? 'Hide Inspector' : 'Show Inspector',
        subtitle: 'Toggle floating right inspector sidebar',
        keywords: 'toggle inspector sidebar panel',
        shortcut: 'I',
        icon: PanelRight,
        disabled: !hasImage,
        run: () => store().toggleInspector(),
      },
      {
        id: 'view-data-sheet',
        group: 'View and workspace',
        label: dataSheetOpen ? 'Hide Data & Fit' : 'Show Data & Fit',
        subtitle: 'Toggle slide-over coordinate table and verification chart',
        keywords: 'toggle data table fit chart sheet drawer',
        shortcut: 'Tab',
        icon: Table2,
        disabled: !hasImage,
        run: () => store().toggleDataSheet(),
      },
      {
        id: 'view-theme',
        group: 'View and workspace',
        label: theme === 'light' ? 'Switch to Dark theme' : 'Switch to Light theme',
        subtitle: 'Toggle Apple Light and Graphite Dark appearance',
        keywords: 'toggle theme light dark mode appearance',
        icon: theme === 'light' ? Moon : Sun,
        run: () => store().toggleTheme(),
      },
      {
        id: 'view-loupe-follow',
        group: 'View and workspace',
        label: 'Toggle cursor-following magnifier',
        subtitle: loupeFollowCursor
          ? 'Magnifier floats near your pointer during precision tools'
          : 'Enable floating zoom lens that follows your cursor',
        keywords: 'toggle cursor following magnifier loupe zoom lens pointer',
        icon: ZoomIn,
        disabled: !hasImage,
        run: () => store().toggleLoupeFollowCursor(),
      },
      {
        id: 'view-loupe',
        group: 'View and workspace',
        label: loupePinned ? 'Unpin Loupe' : 'Pin Loupe',
        subtitle: 'Keep precision optical magnifier visible in corner',
        keywords: 'pin loupe magnifier zoom optical',
        icon: Pin,
        disabled: !hasImage,
        run: () => store().toggleLoupePinned(),
      },
      {
        id: 'view-fit',
        group: 'View and workspace',
        label: 'Fit figure to viewport',
        subtitle: 'Center and scale figure cleanly on canvas',
        keywords: 'fit view reset zoom center',
        shortcut: '0',
        icon: Maximize2,
        disabled: !hasImage,
        run: () => store().requestFitToView(),
      },
      {
        id: 'view-grid-overlay',
        group: 'View and workspace',
        label: 'Toggle Grid overlay',
        subtitle: 'Show calibrated coordinate grid lines on figure',
        keywords: 'toggle grid overlay coordinate lines',
        icon: Grid3x3,
        disabled: !hasImage,
        run: () => store().toggleGridOverlay(),
      },
      {
        id: 'view-fit-overlay',
        group: 'View and workspace',
        label: 'Toggle Fit overlay',
        subtitle: 'Project fitted curve back onto the figure',
        keywords: 'toggle fit verification overlay curve',
        shortcut: 'O',
        icon: Eye,
        disabled: !hasImage,
        run: () => store().toggleVerificationOverlay(),
      },
      {
        id: 'view-snap',
        group: 'View and workspace',
        label: 'Toggle Magnetic snap',
        subtitle: 'Snap manual point clicks to nearest marker center',
        keywords: 'toggle magnetic snap marker center',
        shortcut: 'S',
        icon: Magnet,
        disabled: !hasImage,
        run: () => store().toggleMagneticSnap(),
      },
      {
        id: 'view-quick-guide',
        group: 'View and workspace',
        label: 'Open 30-second quick guide',
        subtitle: 'Quick visual walkthrough of calibrate, trace, and export',
        keywords: 'open 30 second quick guide tutorial help onboarding start',
        icon: BookOpen,
        run: () => store().setQuickGuideOpen(true),
      },
      {
        id: 'view-shortcuts',
        group: 'View and workspace',
        label: 'Keyboard shortcuts',
        subtitle: 'View complete keyboard reference',
        keywords: 'keyboard shortcuts help keys',
        shortcut: '?',
        icon: Keyboard,
        run: () => store().openModal('shortcuts'),
      },

      // Tools
      ...(
        [
          { id: 'pan', label: 'Tool: Select and pan', shortcut: 'V', kw: 'pan hand select move' },
          { id: 'calibrate', label: 'Tool: Calibrate axes', shortcut: 'A', kw: 'calibrate pins axes' },
          { id: 'manual-point', label: 'Tool: Manual point', shortcut: 'P', kw: 'manual point click digitize' },
          { id: 'mask-box', label: 'Tool: Box mask', shortcut: 'B', kw: 'box rectangle mask region' },
          { id: 'mask-brush', label: 'Tool: Brush mask', shortcut: 'M', kw: 'brush paint mask' },
          { id: 'mask-lasso', label: 'Tool: Lasso mask', shortcut: 'L', kw: 'lasso polygon mask' },
          { id: 'mask-wand', label: 'Tool: Magic wand', shortcut: 'W', kw: 'magic wand cielab mask' },
          { id: 'mask-eraser', label: 'Tool: Mask eraser', shortcut: 'E', kw: 'eraser remove mask' },
          { id: 'guided-trace', label: 'Tool: Guided trace', shortcut: 'T', kw: 'guided trace shortest path dijkstra' },
          { id: 'error-bars', label: 'Tool: Error bars', shortcut: 'R', kw: 'error bars caps drag' },
          { id: 'colorbar', label: 'Tool: Colorbar strip', shortcut: 'C', kw: 'colorbar heatmap lut' },
          { id: 'heatmap-line', label: 'Tool: 1D heatmap cut', kw: 'heatmap line cut slice profile' },
          { id: 'measure', label: 'Tool: Measure', shortcut: 'D', kw: 'measure distance angle area circle' },
          { id: 'eyedropper', label: 'Tool: Sample curve color', kw: 'eyedropper pipette color sample' },
          { id: 'template-box', label: 'Tool: Marker template box', kw: 'template box ncc matcher symbol' },
        ] as Array<{ id: StudioTool; label: string; shortcut?: string; kw: string }>
      ).map((t) => ({
        id: `tool-${t.id}`,
        group: 'Tools',
        label: t.label,
        keywords: `tool ${t.kw}`,
        shortcut: t.shortcut,
        icon: Wrench,
        disabled: !hasImage,
        run: () => switchTool(t.id),
      })),

      // Plot Types (all 10 + Dual-Y)
      {
        id: 'plot-dual-y',
        group: 'Plot types',
        label: 'Add Dual-Y axis (shared X)',
        subtitle: 'Add a secondary vertical axis linked to the primary X axis',
        keywords: 'plot type dual y secondary axis',
        icon: Axis3d,
        disabled: !hasImage,
        run: () => {
          const s = store();
          s.addDualYAxis();
          s.setInspectorOpen(true);
        },
      },
      ...PLOT_TYPE_LIST.map((pt) => {
        const plainLabel = PLAIN_PLOT_TYPE_LABELS[pt.value] ?? pt.label;
        return {
          id: `plot-${pt.value}`,
          group: 'Plot types',
          label: `Switch plot type: ${plainLabel}`,
          subtitle: pt.summary,
          keywords: `plot type switch mode ${plainLabel} ${pt.label} ${pt.value}`,
          icon: Axis3d,
          disabled: !hasImage,
          run: () => {
            const s = store();
            const active = getActiveAxis(s);
            s.updateAxisSystem(active.id, (ax) => ({
              ...ax,
              plotType: pt.value,
              pins: [],
              sharedXAxisId: undefined,
            }));
            s.setActiveTool('calibrate');
            s.setActiveInspectorTab('calibrate');
            s.setInspectorOpen(true);
          },
        };
      }),

      // All 8 Specimens
      ...SAMPLE_CATALOG.map((sample) => ({
        id: `sample-${sample.id}`,
        group: 'Specimens',
        label: `Load specimen: ${sample.title}`,
        subtitle: sample.summary,
        keywords: `load sample specimen ${sample.id} ${sample.title} ${sample.plotType}`,
        icon: Layers,
        run: () => {
          store().loadSample(sample.id);
        },
      })),
    ];

    return list;
  }, [
    hasImage,
    previewCount,
    guidedCount,
    inspectorOpen,
    dataSheetOpen,
    theme,
    loupePinned,
    loupeFollowCursor,
    activePointCount,
    hasSavedSession,
    cv,
  ]);

  const filtered = useMemo(() => {
    const scored = actions
      .filter((a) => !a.disabled || query.trim().length > 0)
      .map((action) => ({
        action,
        score: scoreAction(query, action),
      }))
      .filter((item) => item.score > 0);

    if (query.trim().length > 0) {
      scored.sort((a, b) => {
        const aDisabled = Boolean(a.action.disabled);
        const bDisabled = Boolean(b.action.disabled);
        if (aDisabled !== bDisabled) {
          return aDisabled ? 1 : -1;
        }
        return b.score - a.score;
      });
    }
    return scored.map((s) => s.action);
  }, [actions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-cmd-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, open]);

  if (!open) return null;

  const executeAction = (action: PaletteAction | undefined) => {
    if (!action || action.disabled) return;
    setOpen(false);
    action.run();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setSelectedIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeAction(filtered[selectedIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  // Group items when query is empty for calm scannability; flat ranked list when searching
  const showGroups = query.trim().length === 0;
  let lastGroup = '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="studio-cmd-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="studio-cmd-shell glass-island-strong">
        {/* Search header */}
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-hairline)] px-4">
          <Search
            className="h-4 w-4 shrink-0 text-[var(--ink-tertiary)]"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search tools, specimens, curve fits, plot types, or exports..."
            aria-label="Search commands"
            className="studio-cmd-input"
          />
          <kbd className="rams-kbd">Esc</kbd>
        </div>

        {/* Results list */}
        <div
          ref={listRef}
          role="listbox"
          aria-label="Available commands"
          className="studio-scroll min-h-0 flex-1 overflow-y-auto p-2"
        >
          {filtered.length === 0 ? (
            <div className="px-4 py-10 text-center text-[13px] text-[var(--ink-tertiary)]">
              No matching commands found.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === selectedIndex;
              const renderGroupHeader = showGroups && item.group !== lastGroup;
              if (renderGroupHeader) lastGroup = item.group;

              return (
                <div key={item.id}>
                  {renderGroupHeader && (
                    <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-medium text-[var(--ink-tertiary)] first:pt-1">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={item.disabled}
                    data-cmd-index={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => executeAction(item)}
                    className={`studio-cmd-row ${
                      isSelected ? 'studio-cmd-row-selected' : ''
                    } ${item.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isSelected
                            ? 'text-[var(--accent)]'
                            : 'text-[var(--ink-secondary)]'
                        }`}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium text-[var(--ink-primary)]">
                          {item.label}
                        </span>
                        {item.subtitle && (
                          <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                            {item.subtitle}
                          </span>
                        )}
                      </span>
                    </span>

                    {item.shortcut && (
                      <kbd className="rams-kbd shrink-0">{item.shortcut}</kbd>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Quiet navigation footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-hairline)] px-4 py-2 text-[11px] text-[var(--ink-tertiary)]">
          <span className="inline-flex items-center gap-2">
            <kbd className="rams-kbd">Up</kbd>
            <kbd className="rams-kbd">Down</kbd>
            <span>Navigate</span>
          </span>
          <span className="inline-flex items-center gap-2">
            <kbd className="rams-kbd">Enter</kbd>
            <span>Run command</span>
          </span>
        </div>
      </div>
    </div>
  );
}
