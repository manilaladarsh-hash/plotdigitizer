import {
  Activity,
  Check,
  ChevronUp,
  Copy,
  Filter,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  differentiateDataset,
  evaluateAtX,
  findBestCurveFit,
  findPeaks,
  resampleSeries,
  smoothSeriesSavitzkyGolay,
} from '../../core/analysis/index.ts';
import { exportCsv } from '../../core/export/index.ts';
import {
  getActiveAxis,
  getActiveDataset,
  useStudioStore,
} from '../../store/studioStore.ts';
import type {
  DigitizedPoint,
  FitModelType,
  MarkerShape,
} from '../../types/domain.ts';
import { SegmentedControl } from '../common/index.ts';

type SheetViewMode = 'split' | 'table' | 'chart';
type AnalysisLabMode = 'fit' | 'derivative' | 'integral' | 'peaks' | 'resample';

const VIEW_MODE_OPTIONS: Array<{ value: SheetViewMode; label: string }> = [
  { value: 'split', label: 'Split' },
  { value: 'table', label: 'Table' },
  { value: 'chart', label: 'Chart & Fit' },
];

const LAB_MODE_OPTIONS: Array<{ value: AnalysisLabMode; label: string }> = [
  { value: 'fit', label: 'Fit' },
  { value: 'derivative', label: 'dy/dx' },
  { value: 'integral', label: 'Integral' },
  { value: 'peaks', label: 'Peaks' },
  { value: 'resample', label: 'Resample' },
];

const FIT_MODEL_OPTIONS: Array<{ value: FitModelType; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'polynomial', label: 'Polynomial' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'power', label: 'Power law' },
  { value: 'gaussian', label: 'Gaussian peak' },
  { value: 'lorentzian', label: 'Lorentzian peak' },
  { value: 'pseudo-voigt', label: 'Pseudo-Voigt peak' },
  { value: 'stretched-exp', label: 'Stretched exp (KWW)' },
  { value: 'double-exp', label: 'Double exponential' },
  { value: 'damped-sine', label: 'Damped cosine' },
  { value: 'logistic', label: 'Logistic sigmoid' },
  { value: 'custom', label: 'Custom formula...' },
];

const CUSTOM_FORMULA_PRESETS: Array<{ label: string; formula: string }> = [
  { label: 'Arrhenius', formula: 'a * exp(-b / x) + c' },
  { label: 'Curie-Weiss', formula: 'a / (x - b) + c' },
  { label: 'Hill', formula: 'a / (1 + (x / b)^c) + d' },
];

function formatNum(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '';
  if (Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3) return v.toExponential(3);
  return Number(v.toPrecision(5)).toString();
}

function formatTickNum(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2) {
    return v.toExponential(0).replace('+', '');
  }
  return Number(v.toPrecision(3)).toString();
}

function formatOriginCompact(origin: DigitizedPoint['origin']): string {
  switch (origin) {
    case 'heatmap-slice':
      return 'slice';
    case 'guided-trace':
      return 'trace';
    case 'interpolated':
      return 'interp';
    case 'imported':
      return 'csv';
    default:
      return origin;
  }
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (Math.abs(max - min) < 1e-12) return [min - 1, min, min + 1];
  const span = max - min;
  const rawStep = span / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step =
    norm <= 1.5 ? mag : norm <= 3 ? 2 * mag : norm <= 7 ? 5 * mag : 10 * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6 && ticks.length < 12; v += step) {
    ticks.push(Math.abs(v) < 1e-12 ? 0 : v);
  }
  return ticks.length >= 2 ? ticks : [min, max];
}

function renderSvgMarker(
  shape: MarkerShape,
  cx: number,
  cy: number,
  color: string,
  excluded: boolean,
  selected: boolean,
) {
  const r = selected ? 4.6 : 3.2;
  const fill = excluded ? 'none' : color;
  const stroke = excluded ? 'var(--ink-secondary)' : color;
  switch (shape) {
    case 'circle':
      return <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth={1.3} />;
    case 'square':
      return (
        <rect
          x={cx - r}
          y={cy - r}
          width={r * 2}
          height={r * 2}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.3}
        />
      );
    case 'triangle':
      return (
        <polygon
          points={`${cx},${cy - r * 1.15} ${cx + r * 1.05},${cy + r * 0.9} ${cx - r * 1.05},${cy + r * 0.9}`}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.3}
        />
      );
    case 'triangle-down':
      return (
        <polygon
          points={`${cx},${cy + r * 1.15} ${cx + r * 1.05},${cy - r * 0.9} ${cx - r * 1.05},${cy - r * 0.9}`}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.3}
        />
      );
    case 'diamond':
      return (
        <polygon
          points={`${cx},${cy - r * 1.2} ${cx + r * 1.2},${cy} ${cx},${cy + r * 1.2} ${cx - r * 1.2},${cy}`}
          fill={fill}
          stroke={stroke}
          strokeWidth={1.3}
        />
      );
    case 'cross':
      return (
        <path
          d={`M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx + r},${cy - r} L${cx - r},${cy + r}`}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'plus':
      return (
        <path
          d={`M${cx - r * 1.15},${cy} L${cx + r * 1.15},${cy} M${cx},${cy - r * 1.15} L${cx},${cy + r * 1.15}`}
          stroke={stroke}
          strokeWidth={1.5}
        />
      );
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r * 1.25 : r * 0.55;
        const ang = (i * Math.PI) / 5 - Math.PI / 2;
        pts.push(
          `${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`,
        );
      }
      return <polygon points={pts.join(' ')} fill={fill} stroke={stroke} strokeWidth={1.2} />;
    }
  }
}

export function DataVerificationDrawer() {
  const theme = useStudioStore((s) => s.theme);
  const imageDataUrl = useStudioStore((s) => s.project.imageDataUrl);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);

  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const selectDataset = useStudioStore((s) => s.selectDataset);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);

  const selectedPointId = useStudioStore((s) => s.selectedPointId);
  const setSelectedPointId = useStudioStore((s) => s.setSelectedPointId);
  const updateDigitizedPointFields = useStudioStore((s) => s.updateDigitizedPointFields);
  const toggleExcludePoint = useStudioStore((s) => s.toggleExcludePoint);
  const deleteDigitizedPoint = useStudioStore((s) => s.deleteDigitizedPoint);
  const createDerivedSeries = useStudioStore((s) => s.createDerivedSeries);
  const autoFlagOutliers = useStudioStore((s) => s.autoFlagOutliers);

  const fitModel = useStudioStore((s) => s.fitModel);
  const setFitModel = useStudioStore((s) => s.setFitModel);
  const fitPolyDegree = useStudioStore((s) => s.fitPolyDegree);
  const setFitPolyDegree = useStudioStore((s) => s.setFitPolyDegree);
  const fitWeighted = useStudioStore((s) => s.fitWeighted);
  const setFitWeighted = useStudioStore((s) => s.setFitWeighted);
  const fitCustomFormula = useStudioStore((s) => s.fitCustomFormula);
  const setFitCustomFormula = useStudioStore((s) => s.setFitCustomFormula);
  const showFitBand = useStudioStore((s) => s.showFitBand);
  const setShowFitBand = useStudioStore((s) => s.setShowFitBand);
  const showResiduals = useStudioStore((s) => s.showResiduals);
  const setShowResiduals = useStudioStore((s) => s.setShowResiduals);
  const activeCurveFit = useStudioStore((s) => s.activeCurveFit);
  const activeIntegration = useStudioStore((s) => s.activeIntegration);
  const showVerificationOverlay = useStudioStore((s) => s.showVerificationOverlay);
  const toggleVerificationOverlay = useStudioStore((s) => s.toggleVerificationOverlay);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const setInspectorOpen = useStudioStore((s) => s.setInspectorOpen);
  const showToast = useStudioStore((s) => s.showToast);

  const [viewMode, setViewMode] = useState<SheetViewMode>('split');
  const [labMode, setLabMode] = useState<AnalysisLabMode>('fit');
  const [copiedCsv, setCopiedCsv] = useState(false);
  const [copiedLatex, setCopiedLatex] = useState(false);
  const [autoFitMatchLabel, setAutoFitMatchLabel] = useState<string | null>(null);
  const [evalQueryRaw, setEvalQueryRaw] = useState('');

  // Derivative lab controls
  const [derivOrder, setDerivOrder] = useState<1 | 2>(1);
  const [derivWindow, setDerivWindow] = useState<'central' | 5 | 7 | 9 | 11>(7);

  // Peak finder controls
  const [peakPromPct, setPeakPromPct] = useState(8);
  const [includeValleys, setIncludeValleys] = useState(false);

  // Resample & smooth controls
  const [resampleCount, setResampleCount] = useState(50);
  const [resampleMethod, setResampleMethod] = useState<'pchip' | 'cubic-spline' | 'linear'>('pchip');
  const [resampleSpacing, setResampleSpacing] = useState<'linear' | 'log10'>('linear');
  const [smoothWindow, setSmoothWindow] = useState<5 | 7 | 9 | 11>(7);

  const copyTimerRef = useRef<number | null>(null);
  const latexTimerRef = useRef<number | null>(null);
  const uid = useId();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (latexTimerRef.current !== null) window.clearTimeout(latexTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setAutoFitMatchLabel(null);
  }, [activeDatasetId]);

  const activeDataset = useMemo(
    () =>
      datasets.find((d) => d.id === activeDatasetId) ??
      getActiveDataset(useStudioStore.getState()),
    [datasets, activeDatasetId],
  );
  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeDataset.axisSystemId) ??
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeDataset.axisSystemId, activeAxisSystemId],
  );

  const isHeatmapSlice =
    activeDataset.points.length > 0 &&
    activeDataset.points.every((p) => p.origin === 'heatmap-slice');

  const xColHeader = isHeatmapSlice
    ? 'Slice dist.'
    : activeAxis.xScale.label || 'X';
  const yColHeader = isHeatmapSlice
    ? activeAxis.colorbar?.label || 'Intensity (Z)'
    : activeAxis.yScale.label || 'Y';

  const hasZColumn =
    !isHeatmapSlice &&
    (activeAxis.plotType === 'ternary' ||
      activeAxis.plotType === 'heatmap' ||
      activeDataset.points.some((p) => p.z !== undefined && p.z !== null));

  const hasYErrorBars = useMemo(
    () =>
      activeDataset.points.some(
        (p) => !p.excluded && ((p.yErrPlus ?? 0) > 0 || (p.yErrMinus ?? 0) > 0),
      ),
    [activeDataset.points],
  );

  const isStrongFit =
    activeCurveFit !== null &&
    Number.isFinite(activeCurveFit.rSquared) &&
    activeCurveFit.rSquared >= 0.9;
  const includedCount = activeDataset.points.filter((p) => !p.excluded).length;

  // Derived calculus, peaks, resample preview & point evaluator
  const derivativeData = useMemo(() => {
    if (labMode !== 'derivative' || includedCount < 3) return [];
    return differentiateDataset(
      activeDataset.points,
      derivWindow === 'central'
        ? { method: 'central' }
        : { method: 'savitzky-golay', windowSize: derivWindow },
    );
  }, [labMode, includedCount, activeDataset.points, derivWindow]);

  const detectedPeaks = useMemo(() => {
    if (labMode !== 'peaks' || includedCount < 3) return [];
    return findPeaks(activeDataset.points, {
      minProminenceFraction: peakPromPct / 100,
      includeValleys,
    });
  }, [labMode, includedCount, activeDataset.points, peakPromPct, includeValleys]);

  const resampledPreview = useMemo(() => {
    if (labMode !== 'resample' || includedCount < 2) return [];
    return resampleSeries(activeDataset.points, {
      count: resampleCount,
      method: resampleMethod,
      spacing: resampleSpacing,
    });
  }, [labMode, includedCount, activeDataset.points, resampleCount, resampleMethod, resampleSpacing]);

  const evalResult = useMemo(() => {
    if (evalQueryRaw.trim() === '' || includedCount === 0) return null;
    const qx = Number(evalQueryRaw);
    if (!Number.isFinite(qx)) return null;
    return evaluateAtX(activeDataset.points, qx, activeCurveFit);
  }, [evalQueryRaw, includedCount, activeDataset.points, activeCurveFit]);

  const chartModel = useMemo(() => {
    const visible = datasets.filter(
      (d) => d.visible && d.axisSystemId === activeAxis.id,
    );
    const pts = visible.flatMap((d) =>
      d.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    );
    if (pts.length === 0) return null;

    let xMin = Math.min(...pts.map((p) => p.x - (p.xErrMinus ?? 0)));
    let xMax = Math.max(...pts.map((p) => p.x + (p.xErrPlus ?? 0)));
    let yMin = Math.min(...pts.map((p) => p.y - (p.yErrMinus ?? 0)));
    let yMax = Math.max(...pts.map((p) => p.y + (p.yErrPlus ?? 0)));
    if (labMode === 'fit' && activeCurveFit) {
      for (const fp of activeCurveFit.curvePoints) {
        if (Number.isFinite(fp.y)) {
          yMin = Math.min(yMin, fp.y);
          yMax = Math.max(yMax, fp.y);
        }
      }
    }
    const xPad = (xMax - xMin || 1) * 0.06;
    const yPad = (yMax - yMin || 1) * 0.08;
    xMin -= xPad;
    xMax += xPad;
    yMin -= yPad;
    yMax += yPad;

    return {
      visible,
      xMin,
      xMax,
      yMin,
      yMax,
      xTicks: niceTicks(xMin, xMax, 5),
      yTicks: niceTicks(yMin, yMax, 4),
    };
  }, [datasets, activeAxis.id, activeCurveFit, labMode]);

  if (!imageDataUrl) {
    return null;
  }

  // Collapsed State (Default): Quiet bottom-right floating glass pill trigger
  if (!dataSheetOpen) {
    return (
      <button
        type="button"
        onClick={() => setDataSheetOpen(true)}
        aria-expanded={false}
        aria-label="Open Data and Fit sheet"
        className="glass-pill fixed right-[14px] bottom-[14px] z-[22] flex h-[40px] cursor-pointer items-center gap-2 border-0 px-3.5 text-[12.5px] font-medium text-[var(--ink-primary)] tabular-nums transition-interactive hover:-translate-y-0.5 hover:bg-[var(--bg-glass-strong)]"
      >
        <Activity className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
        <span className="font-semibold tracking-[-0.01em]">Data & Fit</span>
        <span className="rams-badge">{activeDataset.points.length} pts</span>
        {activeCurveFit && Number.isFinite(activeCurveFit.rSquared) && (
          <span
            className={
              isStrongFit ? 'rams-badge rams-badge-verified' : 'rams-badge'
            }
          >
            R² {activeCurveFit.rSquared.toFixed(3)}
          </span>
        )}
        <ChevronUp className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
      </button>
    );
  }

  const handleCopyCsv = async () => {
    const csv = exportCsv([activeDataset], axisSystems, { includeUncertainty: true });
    try {
      await navigator.clipboard.writeText(csv);
      setCopiedCsv(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCsv(false), 1800);
      showToast(`Copied ${activeDataset.points.length} rows as CSV.`, 'verified');
    } catch {
      showToast('Clipboard copy failed.', 'warn');
    }
  };

  const handleCopyLatex = async () => {
    if (!activeCurveFit) return;
    const tex = activeCurveFit.latexEquation ?? activeCurveFit.equationText;
    try {
      await navigator.clipboard.writeText(tex);
      setCopiedLatex(true);
      if (latexTimerRef.current !== null) window.clearTimeout(latexTimerRef.current);
      latexTimerRef.current = window.setTimeout(() => setCopiedLatex(false), 1800);
      showToast('Copied LaTeX equation to clipboard.', 'verified');
    } catch {
      showToast('Clipboard copy failed.', 'warn');
    }
  };

  const handleAutoFit = () => {
    if (includedCount < 2) {
      showToast('Add at least 2 points to auto-find a curve fit.', 'warn');
      return;
    }
    try {
      const result = findBestCurveFit(activeDataset.points);
      const best = result?.best;
      if (!best) {
        showToast('Could not match a curve model to the current points.', 'warn');
        return;
      }
      if (best.model === 'polynomial' && best.degree) {
        setFitPolyDegree(best.degree);
      }
      setFitModel(best.model);
      const modelLabel =
        FIT_MODEL_OPTIONS.find((m) => m.value === best.model)?.label ?? best.model;
      const matchTag =
        best.model === 'polynomial' && best.degree
          ? `Best match: ${modelLabel} (deg ${best.degree})`
          : `Best match: ${modelLabel}`;
      setAutoFitMatchLabel(matchTag);
      showToast(`${matchTag} (R² ${best.rSquared.toFixed(4)}).`, 'verified');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Auto-fit could not evaluate these points.',
        'warn',
      );
    }
  };

  const handleOpenExtract = () => {
    setActiveInspectorTab('extract');
    setInspectorOpen(true);
    setDataSheetOpen(false);
  };

  const handleSaveDerivativeSeries = () => {
    if (derivativeData.length < 2) return;
    const label = derivOrder === 1 ? 'dy/dx' : 'd²y/dx²';
    const count = createDerivedSeries(
      `${activeDataset.name} (${label})`,
      derivativeData.map((d) => ({
        x: d.x,
        y: derivOrder === 1 ? d.dydx : d.d2ydx2,
      })),
      { origin: 'interpolated', historyLabel: `Create ${label} series` },
    );
    showToast(`Saved ${count} points as "${activeDataset.name} (${label})".`, 'verified');
  };

  const handleSaveIntegralSeries = () => {
    if (!activeIntegration || activeIntegration.cumulative.length < 2) return;
    const count = createDerivedSeries(
      `${activeDataset.name} (∫y dx)`,
      activeIntegration.cumulative.map((c) => ({ x: c.x, y: c.area })),
      { origin: 'interpolated', historyLabel: 'Create cumulative integral series' },
    );
    showToast(`Saved ${count} points as cumulative integral series.`, 'verified');
  };

  const handleSaveResampled = () => {
    if (resampledPreview.length < 2) return;
    const count = createDerivedSeries(
      `${activeDataset.name} (${resampleCount} pts ${resampleMethod})`,
      resampledPreview,
      { origin: 'interpolated', historyLabel: 'Resample series' },
    );
    showToast(`Created resampled series with ${count} ${resampleSpacing} X-spaced points.`, 'verified');
  };

  const handleSaveSmoothed = () => {
    if (includedCount < 5) {
      showToast('Need at least 5 included points for Savitzky-Golay smoothing.', 'warn');
      return;
    }
    const smoothed = smoothSeriesSavitzkyGolay(activeDataset.points, smoothWindow);
    const count = createDerivedSeries(
      `${activeDataset.name} (SG-${smoothWindow})`,
      smoothed,
      { origin: 'interpolated', historyLabel: 'Smooth series (Savitzky-Golay)' },
    );
    showToast(`Created Savitzky-Golay smoothed series (${count} points).`, 'verified');
  };

  const commitNumericEdit = (
    pt: DigitizedPoint,
    field: 'x' | 'y' | 'z' | 'yErrPlus',
    raw: string,
  ) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    if (field === 'yErrPlus') {
      updateDigitizedPointFields(pt.id, {
        yErrPlus: Math.abs(num),
        yErrMinus: pt.yErrMinus ?? Math.abs(num),
      });
    } else if (field === 'y' && isHeatmapSlice) {
      updateDigitizedPointFields(pt.id, { y: num, z: num });
    } else {
      updateDigitizedPointFields(pt.id, { [field]: num });
    }
  };

  const svgW = 420;
  const svgH = labMode === 'fit' && showResiduals ? 132 : 184;
  const padL = 46;
  const padR = 12;
  const padT = 10;
  const padB = 24;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const toChartX = (x: number) =>
    chartModel
      ? padL + ((x - chartModel.xMin) / (chartModel.xMax - chartModel.xMin || 1)) * plotW
      : padL;
  const toChartY = (y: number) =>
    chartModel
      ? padT + plotH - ((y - chartModel.yMin) / (chartModel.yMax - chartModel.yMin || 1)) * plotH
      : padT;

  const resolveSeriesStroke = (hex: string) => {
    const lower = hex.toLowerCase();
    if (theme === 'dark' && (lower === '#000000' || lower === '#14191d' || lower === '#111214')) {
      return 'var(--ink-primary)';
    }
    return hex;
  };

  const showTable = viewMode === 'split' || viewMode === 'table';
  const showChart = viewMode === 'split' || viewMode === 'chart';

  // Helper to render a standalone 1D SVG curve (for Derivative or Cumulative Integral tabs)
  const renderDerivedSvg = (
    seriesPts: Array<{ x: number; y: number }>,
    ariaLabel: string,
    shadeToZero = false,
  ) => {
    if (seriesPts.length < 2) {
      return (
        <div className="flex h-44 items-center justify-center rounded-[12px] bg-[var(--bg-subtle)] p-4 text-[12px] text-[var(--ink-secondary)]">
          Add at least 3 included points to compute this view.
        </div>
      );
    }
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const p of seriesPts) {
      if (p.x < xMin) xMin = p.x;
      if (p.x > xMax) xMax = p.x;
      if (p.y < yMin) yMin = p.y;
      if (p.y > yMax) yMax = p.y;
    }
    if (shadeToZero) {
      yMin = Math.min(yMin, 0);
      yMax = Math.max(yMax, 0);
    }
    const xPad = (xMax - xMin || 1) * 0.05;
    const yPad = (yMax - yMin || 1) * 0.1;
    xMin -= xPad;
    xMax += xPad;
    yMin -= yPad;
    yMax += yPad;
    const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * plotW;
    const sy = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin || 1)) * plotH;
    const xTicks = niceTicks(xMin, xMax, 5);
    const yTicks = niceTicks(yMin, yMax, 4);
    const lineD = seriesPts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`)
      .join(' ');
    const zeroY = sy(0);
    const areaD =
      shadeToZero && seriesPts.length >= 2
        ? `${lineD} L${sx(seriesPts[seriesPts.length - 1]!.x).toFixed(1)},${zeroY.toFixed(1)} L${sx(seriesPts[0]!.x).toFixed(1)},${zeroY.toFixed(1)} Z`
        : '';

    return (
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="max-h-[214px] w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-plate)]"
        aria-label={ariaLabel}
      >
        {xTicks.map((xt) => {
          const x = sx(xt);
          return (
            <g key={`dxt-${xt}`}>
              <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="var(--border-hairline)" strokeWidth={0.75} />
              <line x1={x} y1={padT + plotH} x2={x} y2={padT + plotH + 4} stroke="var(--ink-primary)" strokeWidth={1} />
              <text x={x} y={padT + plotH + 16} textAnchor="middle" fontSize="11" fill="var(--ink-secondary)">
                {formatTickNum(xt)}
              </text>
            </g>
          );
        })}
        {yTicks.map((yt) => {
          const y = sy(yt);
          return (
            <g key={`dyt-${yt}`}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="var(--border-hairline)" strokeWidth={0.75} />
              <line x1={padL - 4} y1={y} x2={padL} y2={y} stroke="var(--ink-primary)" strokeWidth={1} />
              <text x={padL - 7} y={y + 3.5} textAnchor="end" fontSize="11" fill="var(--ink-secondary)">
                {formatTickNum(yt)}
              </text>
            </g>
          );
        })}
        {yMin <= 0 && yMax >= 0 && (
          <line
            x1={padL}
            y1={zeroY}
            x2={padL + plotW}
            y2={zeroY}
            stroke="var(--border-strong)"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}
        <path
          d={`M${padL},${padT} L${padL},${padT + plotH} L${padL + plotW},${padT + plotH}`}
          fill="none"
          stroke="var(--ink-primary)"
          strokeWidth={1.15}
        />
        {areaD && <path d={areaD} fill="var(--accent)" opacity={0.14} />}
        <path
          d={lineD}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  };

  return (
    <section
      aria-label="Data table and verification chart"
      className="glass-island-strong fixed right-[14px] bottom-[14px] left-[14px] z-[30] flex flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
      style={{
        height: 'clamp(324px, 43vh, 432px)',
        animation: 'rams-sheet-in 220ms var(--ease-spatial) both',
      }}
    >
      {/* Clean Sheet Header Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 text-[12px]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
            style={{ backgroundColor: activeDataset.color }}
          />
          <select
            aria-label="Active table dataset"
            value={activeDataset.id}
            onChange={(e) => selectDataset(e.target.value)}
            className="rams-select rams-select-sm max-w-[176px] tabular-nums"
          >
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.points.length})
              </option>
            ))}
          </select>

          <SegmentedControl<SheetViewMode>
            size="sm"
            variant="pill"
            ariaLabel="Data sheet view mode"
            value={viewMode}
            onChange={setViewMode}
            options={VIEW_MODE_OPTIONS}
          />

          <span className="hidden tabular-nums text-[var(--ink-secondary)] md:inline">
            {includedCount} / {activeDataset.points.length} included
          </span>

          {activeCurveFit && Number.isFinite(activeCurveFit.rSquared) && (
            <span
              title="Goodness of fit (1.000 = exact match)"
              className={`hidden tabular-nums lg:inline-flex ${
                isStrongFit ? 'rams-badge rams-badge-verified' : 'rams-badge'
              }`}
            >
              R² {activeCurveFit.rSquared.toFixed(4)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => autoFlagOutliers(3.5)}
            disabled={includedCount < 5}
            title="Automatically exclude erratic stray points using local median deviation"
            className="rams-btn-ghost rams-btn-sm hidden text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] md:inline-flex"
          >
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Flag outliers</span>
          </button>

          <label className="hidden cursor-pointer items-center gap-2 text-[12px] text-[var(--ink-secondary)] sm:flex">
            <span>Overlay fit</span>
            <input
              type="checkbox"
              checked={showVerificationOverlay}
              onChange={toggleVerificationOverlay}
              className="rams-switch"
            />
          </label>

          <button
            type="button"
            onClick={() => void handleCopyCsv()}
            disabled={activeDataset.points.length === 0}
            className={`rams-btn-subtle rams-btn-sm ${
              copiedCsv ? 'bg-[var(--status-verified-bg)] text-[var(--status-verified)]' : ''
            }`}
          >
            {copiedCsv ? (
              <Check
                className="h-3.5 w-3.5 text-[var(--status-verified)]"
                aria-hidden="true"
              />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{copiedCsv ? 'Copied' : 'Copy CSV'}</span>
          </button>

          <button
            type="button"
            onClick={() => setDataSheetOpen(false)}
            aria-label="Close Data and Fit sheet"
            title="Close Data & Fit (Tab)"
            className="rams-icon-btn h-7 w-7"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Spacious Sheet Body */}
      <div
        className={`grid min-h-0 flex-1 overflow-hidden ${
          viewMode === 'split'
            ? 'grid-cols-1 divide-y divide-[var(--border-hairline)] lg:grid-cols-[minmax(360px,0.88fr)_minmax(500px,1.32fr)] lg:divide-x lg:divide-y-0'
            : 'grid-cols-1'
        }`}
      >
        {/* Coordinate Table Pane */}
        {showTable && (
          <div className="studio-scroll min-h-0 overflow-auto text-[12px] tabular-nums">
            {activeDataset.points.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="max-w-xs text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                  No points extracted yet. Click a curve color in Extract to trace automatically.
                </p>
                <button
                  type="button"
                  onClick={handleOpenExtract}
                  className="rams-btn-primary rams-btn-sm"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Extract</span>
                </button>
              </div>
            ) : (
              <table className="w-full table-fixed border-collapse text-left">
                <colgroup>
                  <col className="w-[34px]" />
                  <col />
                  <col />
                  {hasZColumn && <col className="w-[76px]" />}
                  <col className="w-[62px]" />
                  <col className="w-[54px]" />
                  <col className="w-[44px]" />
                  <col className="w-[34px]" />
                </colgroup>
                <thead className="sticky top-0 z-10 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[11.5px] text-[var(--ink-secondary)]">
                  <tr className="h-8">
                    <th className="px-2 text-right font-medium">#</th>
                    <th title={xColHeader} className="px-2 text-right font-medium">
                      <span className="block truncate">{xColHeader}</span>
                    </th>
                    <th title={yColHeader} className="px-2 text-right font-medium">
                      <span className="block truncate">{yColHeader}</span>
                    </th>
                    {hasZColumn && <th className="px-2 text-right font-medium">Z</th>}
                    <th className="whitespace-nowrap px-2 text-right font-medium">± Y</th>
                    <th className="whitespace-nowrap px-1.5 font-medium">Origin</th>
                    <th
                      title="Exclude outlier from curve fit and exports"
                      className="whitespace-nowrap px-1.5 text-center font-medium"
                    >
                      Excl.
                    </th>
                    <th className="px-1 font-medium">
                      <span className="sr-only">Delete</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {activeDataset.points.map((pt, idx) => {
                    const selected = pt.id === selectedPointId;
                    return (
                      <tr
                        key={pt.id}
                        onClick={() => setSelectedPointId(pt.id)}
                        className={`h-8 transition-surface ${
                          selected
                            ? 'bg-[var(--accent-soft)]'
                            : pt.excluded
                              ? 'bg-[var(--bg-subtle)]/40 opacity-55'
                              : 'hover:bg-[var(--bg-subtle)]/65'
                        }`}
                      >
                        <td className="px-2 text-right text-[var(--ink-tertiary)]">{idx + 1}</td>
                        <td className="px-1">
                          <input
                            type="text"
                            aria-label={`Row ${idx + 1} X value`}
                            defaultValue={formatNum(pt.x)}
                            key={`${pt.id}-x-${pt.x}`}
                            onBlur={(e) => commitNumericEdit(pt, 'x', e.target.value)}
                            className="h-6 w-full rounded-[6px] border border-transparent bg-transparent px-1.5 text-right text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                          />
                        </td>
                        <td className="px-1">
                          <input
                            type="text"
                            aria-label={`Row ${idx + 1} Y value`}
                            defaultValue={formatNum(pt.y)}
                            key={`${pt.id}-y-${pt.y}`}
                            onBlur={(e) => commitNumericEdit(pt, 'y', e.target.value)}
                            className="h-6 w-full rounded-[6px] border border-transparent bg-transparent px-1.5 text-right text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                          />
                        </td>
                        {hasZColumn && (
                          <td className="px-1">
                            <input
                              type="text"
                              aria-label={`Row ${idx + 1} Z value`}
                              defaultValue={formatNum(pt.z)}
                              key={`${pt.id}-z-${pt.z ?? ''}`}
                              onBlur={(e) => commitNumericEdit(pt, 'z', e.target.value)}
                              className="h-6 w-full rounded-[6px] border border-transparent bg-transparent px-1.5 text-right text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                            />
                          </td>
                        )}
                        <td className="px-1">
                          <input
                            type="text"
                            aria-label={`Row ${idx + 1} Y error`}
                            defaultValue={formatNum(pt.yErrPlus ?? pt.yErrMinus)}
                            key={`${pt.id}-ye-${pt.yErrPlus ?? ''}`}
                            onBlur={(e) => commitNumericEdit(pt, 'yErrPlus', e.target.value)}
                            placeholder="0"
                            className="h-6 w-full rounded-[6px] border border-transparent bg-transparent px-1.5 text-right text-[var(--ink-secondary)] transition-surface hover:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                          />
                        </td>
                        <td
                          title={pt.origin}
                          className="truncate px-1.5 text-[11.5px] text-[var(--ink-secondary)]"
                        >
                          {formatOriginCompact(pt.origin)}
                        </td>
                        <td className="px-1 text-center">
                          <input
                            type="checkbox"
                            checked={pt.excluded}
                            aria-label={`Exclude row ${idx + 1} from analysis`}
                            onChange={() => toggleExcludePoint(pt.id)}
                            className="pd-check mx-auto"
                          />
                        </td>
                        <td className="px-1 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteDigitizedPoint(pt.id);
                            }}
                            aria-label={`Delete row ${idx + 1}`}
                            className="rams-icon-btn mx-auto h-6 w-6 text-[var(--ink-tertiary)] hover:text-[var(--status-error)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Verification Chart & Scientific Analysis Lab Pane */}
        {showChart && (
          <div className="studio-scroll flex min-h-0 flex-col overflow-y-auto px-4 py-2.5 text-[12px]">
            {/* Top Lab Mode Bar */}
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl<AnalysisLabMode>
                size="sm"
                variant="pill"
                ariaLabel="Analysis lab mode"
                value={labMode}
                onChange={setLabMode}
                options={LAB_MODE_OPTIONS}
              />

              {/* Mode-specific compact toolbar */}
              {labMode === 'fit' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    id={`${uid}-fitmodel`}
                    aria-label="Fit model"
                    value={fitModel}
                    onChange={(e) => {
                      setAutoFitMatchLabel(null);
                      setFitModel(e.target.value as FitModelType);
                    }}
                    className="rams-select rams-select-sm"
                  >
                    {FIT_MODEL_OPTIONS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>

                  {fitModel === 'polynomial' && (
                    <select
                      aria-label="Polynomial degree"
                      value={fitPolyDegree}
                      onChange={(e) => {
                        setAutoFitMatchLabel(null);
                        setFitPolyDegree(Number(e.target.value));
                      }}
                      className="rams-select rams-select-sm tabular-nums"
                    >
                      {[2, 3, 4, 5, 6].map((deg) => (
                        <option key={deg} value={deg}>
                          Deg {deg}
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={handleAutoFit}
                    disabled={includedCount < 2}
                    title="Test all curve models and pick the best match automatically"
                    className="rams-btn-subtle rams-btn-sm"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                    <span>Auto-fit</span>
                  </button>

                  {hasYErrorBars && (
                    <label
                      title="Weight least-squares residuals by 1 / sigma^2 from Y error bars"
                      className="flex cursor-pointer items-center gap-1.5 pl-1 text-[11.5px] text-[var(--ink-secondary)]"
                    >
                      <span>1/σ²</span>
                      <input
                        type="checkbox"
                        checked={fitWeighted}
                        onChange={(e) => setFitWeighted(e.target.checked)}
                        className="rams-switch"
                      />
                    </label>
                  )}

                  <label className="flex cursor-pointer items-center gap-1.5 pl-1 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>95% CI</span>
                    <input
                      type="checkbox"
                      checked={showFitBand}
                      onChange={(e) => setShowFitBand(e.target.checked)}
                      className="rams-switch"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center gap-1.5 pl-1 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>Residuals</span>
                    <input
                      type="checkbox"
                      checked={showResiduals}
                      onChange={(e) => setShowResiduals(e.target.checked)}
                      className="rams-switch"
                    />
                  </label>
                </div>
              )}

              {labMode === 'derivative' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <SegmentedControl<'1' | '2'>
                    size="sm"
                    variant="pill"
                    ariaLabel="Derivative order"
                    value={String(derivOrder) as '1' | '2'}
                    onChange={(v) => setDerivOrder(v === '1' ? 1 : 2)}
                    options={[
                      { value: '1', label: 'dy/dx' },
                      { value: '2', label: 'd²y/dx²' },
                    ]}
                  />
                  <select
                    aria-label="Differentiation smoothing window"
                    value={String(derivWindow)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDerivWindow(val === 'central' ? 'central' : (Number(val) as 5 | 7 | 9 | 11));
                    }}
                    className="rams-select rams-select-sm"
                  >
                    <option value="central">Central diff</option>
                    <option value="5">Savitzky-Golay 5</option>
                    <option value="7">Savitzky-Golay 7</option>
                    <option value="9">Savitzky-Golay 9</option>
                    <option value="11">Savitzky-Golay 11</option>
                  </select>
                  <button
                    type="button"
                    disabled={derivativeData.length < 2}
                    onClick={handleSaveDerivativeSeries}
                    className="rams-btn-subtle rams-btn-sm"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Save series</span>
                  </button>
                </div>
              )}

              {labMode === 'integral' && (
                <button
                  type="button"
                  disabled={!activeIntegration || activeIntegration.cumulative.length < 2}
                  onClick={handleSaveIntegralSeries}
                  className="rams-btn-subtle rams-btn-sm"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Save cumulative integral</span>
                </button>
              )}

              {labMode === 'peaks' && (
                <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
                  <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>Prominence</span>
                    <input
                      type="range"
                      min={2}
                      max={30}
                      value={peakPromPct}
                      onChange={(e) => setPeakPromPct(Number(e.target.value))}
                      className="w-20 accent-[var(--accent)]"
                    />
                    <span className="font-medium text-[var(--ink-primary)]">{peakPromPct}%</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--ink-secondary)]">
                    <span>Valleys</span>
                    <input
                      type="checkbox"
                      checked={includeValleys}
                      onChange={(e) => setIncludeValleys(e.target.checked)}
                      className="rams-switch"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Custom Formula Bar (only shown when Fit + Custom formula active) */}
            {labMode === 'fit' && fitModel === 'custom' && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="font-code text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  y =
                </span>
                <input
                  type="text"
                  aria-label="Custom fit formula"
                  value={fitCustomFormula}
                  onChange={(e) => setFitCustomFormula(e.target.value)}
                  placeholder="a * exp(-b / x) + c"
                  className="font-code rams-input rams-input-sm min-w-[200px] flex-1 text-[11.5px]"
                />
                {CUSTOM_FORMULA_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setFitCustomFormula(preset.formula)}
                    className="rams-btn-ghost rams-btn-sm h-6 rounded-full bg-[var(--bg-subtle)] px-2 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            {/* Main 2-Column Lab Layout */}
            <div
              className={`grid min-h-0 flex-1 grid-cols-1 gap-4 ${
                viewMode === 'chart'
                  ? 'md:grid-cols-[minmax(0,1.55fr)_316px]'
                  : 'xl:grid-cols-[minmax(0,1.15fr)_264px]'
              }`}
            >
              {/* Left: SVG Plot Canvas */}
              <div className="flex min-w-0 flex-col gap-1.5">
                {labMode === 'derivative' ? (
                  renderDerivedSvg(
                    derivativeData.map((d) => ({
                      x: d.x,
                      y: derivOrder === 1 ? d.dydx : d.d2ydx2,
                    })),
                    derivOrder === 1 ? 'First derivative plot' : 'Second derivative plot',
                  )
                ) : labMode === 'integral' ? (
                  renderDerivedSvg(
                    (activeIntegration?.cumulative ?? []).map((c) => ({
                      x: c.x,
                      y: c.area,
                    })),
                    'Cumulative integral plot',
                    true,
                  )
                ) : !chartModel ? (
                  <div className="flex h-44 flex-col items-center justify-center gap-2.5 rounded-[12px] bg-[var(--bg-subtle)] p-4 text-center">
                    <p className="max-w-xs text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                      No points extracted yet. Click a curve color in Extract to trace automatically.
                    </p>
                    <button
                      type="button"
                      onClick={handleOpenExtract}
                      className="rams-btn-primary rams-btn-sm"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open Extract</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <svg
                      viewBox={`0 0 ${svgW} ${svgH}`}
                      className={`w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-plate)] ${
                        labMode === 'fit' && showResiduals ? 'max-h-[156px]' : 'max-h-[214px]'
                      }`}
                      aria-label="Digitized data verification chart"
                    >
                      {chartModel.xTicks.map((xt) => {
                        const x = toChartX(xt);
                        return (
                          <g key={`xt-${xt}`}>
                            <line
                              x1={x}
                              y1={padT}
                              x2={x}
                              y2={padT + plotH}
                              stroke="var(--border-hairline)"
                              strokeWidth={0.75}
                            />
                            <line
                              x1={x}
                              y1={padT + plotH}
                              x2={x}
                              y2={padT + plotH + 4}
                              stroke="var(--ink-primary)"
                              strokeWidth={1}
                            />
                            <text
                              x={x}
                              y={padT + plotH + 16}
                              textAnchor="middle"
                              fontSize="11"
                              fill="var(--ink-secondary)"
                              fontFamily="var(--font-sans)"
                            >
                              {formatTickNum(xt)}
                            </text>
                          </g>
                        );
                      })}
                      {chartModel.yTicks.map((yt) => {
                        const y = toChartY(yt);
                        return (
                          <g key={`yt-${yt}`}>
                            <line
                              x1={padL}
                              y1={y}
                              x2={padL + plotW}
                              y2={y}
                              stroke="var(--border-hairline)"
                              strokeWidth={0.75}
                            />
                            <line
                              x1={padL - 4}
                              y1={y}
                              x2={padL}
                              y2={y}
                              stroke="var(--ink-primary)"
                              strokeWidth={1}
                            />
                            <text
                              x={padL - 7}
                              y={y + 3.5}
                              textAnchor="end"
                              fontSize="11"
                              fill="var(--ink-secondary)"
                              fontFamily="var(--font-sans)"
                            >
                              {formatTickNum(yt)}
                            </text>
                          </g>
                        );
                      })}

                      {/* Open axes frame */}
                      <path
                        d={`M${padL},${padT} L${padL},${padT + plotH} L${padL + plotW},${padT + plotH}`}
                        fill="none"
                        stroke="var(--ink-primary)"
                        strokeWidth={1.15}
                      />

                      {/* 95% Confidence Band Ribbon */}
                      {labMode === 'fit' &&
                        showFitBand &&
                        activeCurveFit?.curveBand &&
                        activeCurveFit.curveBand.length > 1 && (
                          <path
                            d={[
                              ...activeCurveFit.curveBand.map(
                                (b, i) =>
                                  `${i === 0 ? 'M' : 'L'}${toChartX(b.x).toFixed(1)},${Math.max(padT, Math.min(padT + plotH, toChartY(b.yHigh))).toFixed(1)}`,
                              ),
                              ...activeCurveFit.curveBand
                                .slice()
                                .reverse()
                                .map(
                                  (b) =>
                                    `L${toChartX(b.x).toFixed(1)},${Math.max(padT, Math.min(padT + plotH, toChartY(b.yLow))).toFixed(1)}`,
                                ),
                              'Z',
                            ].join(' ')}
                            fill="var(--accent)"
                            opacity={0.14}
                          />
                        )}

                      {/* Plotted series */}
                      {chartModel.visible.map((ds) => {
                        const strokeColor = resolveSeriesStroke(ds.color);
                        const inc = ds.points.filter(
                          (p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y),
                        );
                        const dPath = inc
                          .map(
                            (p, i) =>
                              `${i === 0 ? 'M' : 'L'}${toChartX(p.x).toFixed(1)},${toChartY(p.y).toFixed(1)}`,
                          )
                          .join(' ');
                        return (
                          <g key={ds.id}>
                            {inc.length > 1 && (
                              <path
                                d={dPath}
                                fill="none"
                                stroke={strokeColor}
                                strokeWidth={1.35}
                                opacity={0.68}
                              />
                            )}
                            {ds.points.map((pt) => {
                              if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
                              const cx = toChartX(pt.x);
                              const cy = toChartY(pt.y);
                              return (
                                <g
                                  key={pt.id}
                                  onClick={() => setSelectedPointId(pt.id)}
                                  className="cursor-pointer"
                                >
                                  {(pt.yErrPlus || pt.yErrMinus) && (
                                    <line
                                      x1={cx}
                                      y1={toChartY(pt.y + (pt.yErrPlus ?? 0))}
                                      x2={cx}
                                      y2={toChartY(pt.y - (pt.yErrMinus ?? 0))}
                                      stroke={strokeColor}
                                      strokeWidth={1}
                                    />
                                  )}
                                  {renderSvgMarker(
                                    ds.markerShape,
                                    cx,
                                    cy,
                                    strokeColor,
                                    pt.excluded,
                                    pt.id === selectedPointId,
                                  )}
                                </g>
                              );
                            })}
                          </g>
                        );
                      })}

                      {/* Curve fit overlay */}
                      {labMode === 'fit' &&
                        activeCurveFit &&
                        activeCurveFit.curvePoints.length > 1 && (
                          <path
                            d={activeCurveFit.curvePoints
                              .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
                              .map(
                                (p, i) =>
                                  `${i === 0 ? 'M' : 'L'}${toChartX(p.x).toFixed(1)},${toChartY(p.y).toFixed(1)}`,
                              )
                              .join(' ')}
                            fill="none"
                            stroke="var(--accent)"
                            strokeWidth={2}
                            strokeLinecap="round"
                          />
                        )}

                      {/* Peak markers & FWHM span bars in Peaks mode */}
                      {labMode === 'peaks' &&
                        detectedPeaks.map((pk, idx) => {
                          const px = toChartX(pk.refinedX);
                          const py = toChartY(pk.y);
                          const halfY = toChartY(pk.baseline + 0.5 * pk.height);
                          return (
                            <g key={`pk-${idx}`}>
                              <line
                                x1={px}
                                y1={padT}
                                x2={px}
                                y2={padT + plotH}
                                stroke="var(--accent)"
                                strokeDasharray="2.5 2.5"
                                strokeWidth={1}
                                opacity={0.65}
                              />
                              {pk.leftHalfX !== null && pk.rightHalfX !== null && (
                                <line
                                  x1={toChartX(pk.leftHalfX)}
                                  y1={halfY}
                                  x2={toChartX(pk.rightHalfX)}
                                  y2={halfY}
                                  stroke="var(--accent)"
                                  strokeWidth={2}
                                />
                              )}
                              <circle
                                cx={px}
                                cy={py}
                                r={4.2}
                                fill="var(--accent)"
                                stroke="var(--bg-plate)"
                                strokeWidth={1.3}
                              />
                            </g>
                          );
                        })}

                      {/* Resampled preview dots in Resample mode */}
                      {labMode === 'resample' &&
                        resampledPreview.map((rp, idx) => (
                          <circle
                            key={`rs-${idx}`}
                            cx={toChartX(rp.x)}
                            cy={toChartY(rp.y)}
                            r={2.2}
                            fill="var(--accent)"
                            opacity={0.85}
                          />
                        ))}
                    </svg>

                    {/* Synced residual subplot */}
                    {labMode === 'fit' &&
                      showResiduals &&
                      activeCurveFit &&
                      activeCurveFit.residuals.length > 0 && (
                        <svg
                          viewBox={`0 0 ${svgW} 50`}
                          className="max-h-[58px] w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-plate)]"
                          aria-label="Curve fit residuals plot"
                        >
                          {(() => {
                            const maxAbs = Math.max(
                              1e-9,
                              ...activeCurveFit.residuals.map((r) => Math.abs(r.residual)),
                            );
                            const midY = 25;
                            return (
                              <>
                                <line
                                  x1={padL}
                                  y1={midY}
                                  x2={padL + plotW}
                                  y2={midY}
                                  stroke="var(--border-strong)"
                                  strokeDasharray="3 3"
                                  strokeWidth={1}
                                />
                                <text
                                  x={padL - 7}
                                  y={midY + 3.5}
                                  textAnchor="end"
                                  fontSize="10.5"
                                  fill="var(--ink-secondary)"
                                  fontFamily="var(--font-sans)"
                                >
                                  0
                                </text>
                                {activeCurveFit.residuals.map((r) => {
                                  const rx = toChartX(r.x);
                                  const ry = midY - (r.residual / maxAbs) * 17;
                                  return (
                                    <g key={r.pointId}>
                                      <line
                                        x1={rx}
                                        y1={midY}
                                        x2={rx}
                                        y2={ry}
                                        stroke="var(--accent)"
                                        strokeWidth={1.1}
                                      />
                                      <circle cx={rx} cy={ry} r={2.2} fill="var(--accent)" />
                                    </g>
                                  );
                                })}
                              </>
                            );
                          })()}
                        </svg>
                      )}
                  </>
                )}
              </div>

              {/* Right: Context-Specific Parameter / Metrics / Tool Sheet */}
              <div className="min-w-0 space-y-2 tabular-nums">
                {labMode === 'fit' && (
                  <>
                    {autoFitMatchLabel && (
                      <div className="inline-flex items-center rounded-full bg-[var(--status-verified-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-verified)]">
                        {autoFitMatchLabel}
                      </div>
                    )}
                    {activeCurveFit && Number.isFinite(activeCurveFit.rSquared) ? (
                      <>
                        {/* Formula bar + Copy LaTeX */}
                        <div className="flex items-center gap-1">
                          <div
                            className="rams-formula-bar font-code studio-scroll min-w-0 flex-1 overflow-x-auto rounded-[9px] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--ink-primary)]"
                            title={activeCurveFit.equationText}
                          >
                            {activeCurveFit.equationText}
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopyLatex()}
                            title="Copy LaTeX equation"
                            aria-label="Copy LaTeX equation"
                            className="rams-btn-subtle rams-btn-sm h-6 shrink-0 px-2 text-[11px]"
                          >
                            {copiedLatex ? (
                              <Check className="h-3 w-3 text-[var(--status-verified)]" aria-hidden="true" />
                            ) : (
                              <span>TeX</span>
                            )}
                          </button>
                        </div>

                        {/* 2x2 Metrics Grid */}
                        <div className="grid grid-cols-2 gap-1 text-[11px]">
                          <div className="flex items-baseline justify-between rounded-[7px] bg-[var(--bg-subtle)]/75 px-2 py-1">
                            <span className="text-[var(--ink-secondary)]">R²</span>
                            <span
                              className={`font-semibold ${
                                isStrongFit
                                  ? 'text-[var(--status-verified)]'
                                  : 'text-[var(--ink-primary)]'
                              }`}
                            >
                              {activeCurveFit.rSquared.toFixed(4)}
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between rounded-[7px] bg-[var(--bg-subtle)]/75 px-2 py-1">
                            <span className="text-[var(--ink-secondary)]">Adj R²</span>
                            <span className="font-medium text-[var(--ink-primary)]">
                              {activeCurveFit.adjRSquared.toFixed(4)}
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between rounded-[7px] bg-[var(--bg-subtle)]/75 px-2 py-1">
                            <span className="text-[var(--ink-secondary)]">RMSE</span>
                            <span className="font-medium text-[var(--ink-primary)]">
                              {formatNum(activeCurveFit.rmse)}
                            </span>
                          </div>
                          {activeIntegration ? (
                            <div
                              className="flex items-baseline justify-between rounded-[7px] bg-[var(--bg-subtle)]/75 px-2 py-1"
                              title={`Trapezoidal ${formatNum(activeIntegration.trapezoidal)}, Simpson ${formatNum(activeIntegration.simpson)}`}
                            >
                              <span className="text-[var(--ink-secondary)]">Area</span>
                              <span className="font-medium text-[var(--ink-primary)]">
                                {formatNum(activeIntegration.simpson)}
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-baseline justify-between rounded-[7px] bg-[var(--bg-subtle)]/75 px-2 py-1">
                              <span className="text-[var(--ink-secondary)]">N</span>
                              <span className="font-medium text-[var(--ink-primary)]">
                                {includedCount}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Parameter Table */}
                        <div className="space-y-0.5 text-[11px]">
                          <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1fr)] gap-1.5 px-1 pb-0.5 font-medium text-[var(--ink-tertiary)]">
                            <span>Param</span>
                            <span className="text-right">Value</span>
                            <span className="text-right">± SE</span>
                          </div>
                          <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                            {activeCurveFit.parameters.map((param) => (
                              <div
                                key={param.name}
                                className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1fr)] gap-1.5 px-1 py-0.5"
                              >
                                <span className="truncate font-medium text-[var(--ink-secondary)]">
                                  {param.name}
                                </span>
                                <span className="truncate text-right font-medium text-[var(--ink-primary)]">
                                  {formatNum(param.value)}
                                </span>
                                <span className="truncate text-right text-[var(--ink-secondary)]">
                                  {formatNum(param.stdError)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] text-[var(--ink-secondary)]">
                        {activeCurveFit?.equationText && fitModel === 'custom'
                          ? activeCurveFit.equationText
                          : `Add more points to compute a ${fitModel} fit.`}
                      </div>
                    )}

                    {/* Inline Evaluate at X Lookup */}
                    {includedCount >= 2 && (
                      <div className="space-y-1.5 rounded-[10px] bg-[var(--bg-subtle)]/80 px-2.5 py-2 text-[11.5px]">
                        <div className="flex items-center gap-2">
                          <label
                            htmlFor={`${uid}-evalx`}
                            className="shrink-0 font-medium text-[var(--ink-secondary)]"
                          >
                            Evaluate X
                          </label>
                          <input
                            id={`${uid}-evalx`}
                            type="text"
                            value={evalQueryRaw}
                            onChange={(e) => setEvalQueryRaw(e.target.value)}
                            placeholder="Enter x..."
                            className="rams-input rams-input-sm h-6 min-w-0 flex-1 text-right text-[11.5px]"
                          />
                        </div>
                        {evalResult && (
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]">
                            <span className="text-[var(--ink-secondary)]">
                              PCHIP:{' '}
                              <strong className="font-semibold text-[var(--ink-primary)]">
                                {formatNum(evalResult.yInterp)}
                              </strong>
                            </span>
                            {evalResult.yFit !== null && (
                              <span className="text-[var(--ink-secondary)]">
                                Fit:{' '}
                                <strong className="font-semibold text-[var(--accent)]">
                                  {formatNum(evalResult.yFit)}
                                </strong>
                              </span>
                            )}
                            {evalResult.dydx !== null && (
                              <span className="text-[var(--ink-secondary)]">
                                Slope:{' '}
                                <strong className="font-medium text-[var(--ink-primary)]">
                                  {formatNum(evalResult.dydx)}
                                </strong>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                {labMode === 'derivative' && (
                  <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5 text-[11.5px]">
                    <div className="font-medium text-[var(--ink-primary)]">
                      {derivOrder === 1 ? 'First derivative (dy/dx)' : 'Second derivative (d²y/dx²)'}
                    </div>
                    {derivativeData.length > 0 ? (
                      <>
                        {(() => {
                          const vals = derivativeData.map((d) =>
                            derivOrder === 1 ? d.dydx : d.d2ydx2,
                          );
                          let maxI = 0;
                          let minI = 0;
                          for (let i = 1; i < vals.length; i++) {
                            if (vals[i]! > vals[maxI]!) maxI = i;
                            if (vals[i]! < vals[minI]!) minI = i;
                          }
                          return (
                            <div className="space-y-1">
                              <div className="flex justify-between">
                                <span className="text-[var(--ink-secondary)]">Max</span>
                                <span className="font-medium text-[var(--ink-primary)]">
                                  {formatNum(vals[maxI])} @ x={formatNum(derivativeData[maxI]!.x)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-[var(--ink-secondary)]">Min</span>
                                <span className="font-medium text-[var(--ink-primary)]">
                                  {formatNum(vals[minI])} @ x={formatNum(derivativeData[minI]!.x)}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-[var(--ink-secondary)]">Method</span>
                                <span className="font-medium text-[var(--ink-primary)]">
                                  {derivWindow === 'central'
                                    ? 'Non-uniform central'
                                    : `Savitzky-Golay (W=${derivWindow})`}
                                </span>
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    ) : (
                      <p className="text-[var(--ink-secondary)]">Need at least 3 included points.</p>
                    )}
                  </div>
                )}

                {labMode === 'integral' && (
                  <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5 text-[11.5px]">
                    <div className="font-medium text-[var(--ink-primary)]">Definite integral</div>
                    {activeIntegration && activeIntegration.nIntervals > 0 ? (
                      <div className="space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--ink-secondary)]">Simpson rule</span>
                          <span className="font-semibold text-[var(--accent)]">
                            {formatNum(activeIntegration.simpson)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[var(--ink-secondary)]">Trapezoidal</span>
                          <span className="font-medium text-[var(--ink-primary)]">
                            {formatNum(activeIntegration.trapezoidal)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[var(--ink-secondary)]">Domain</span>
                          <span className="font-medium text-[var(--ink-primary)]">
                            {formatNum(activeIntegration.xMin)} to {formatNum(activeIntegration.xMax)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[var(--ink-secondary)]">Intervals</span>
                          <span className="font-medium text-[var(--ink-primary)]">
                            {activeIntegration.nIntervals}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-[var(--ink-secondary)]">Need at least 2 included points.</p>
                    )}
                  </div>
                )}

                {labMode === 'peaks' && (
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--ink-primary)]">
                        Detected peaks &amp; FWHM
                      </span>
                      <span className="rams-badge">{detectedPeaks.length}</span>
                    </div>
                    {detectedPeaks.length === 0 ? (
                      <div className="rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2 text-[var(--ink-secondary)]">
                        No prominent peaks found. Lower the prominence slider or toggle Valleys.
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-[9px] border border-[var(--border-hairline)]">
                        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] gap-1 bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                          <span>x₀</span>
                          <span className="text-right">FWHM</span>
                          <span className="text-right">Area</span>
                        </div>
                        <div className="divide-y divide-[var(--border-hairline)]">
                          {detectedPeaks.slice(0, 6).map((pk, idx) => (
                            <div
                              key={idx}
                              title={`Peak y=${formatNum(pk.y)}, prominence=${formatNum(pk.prominence)}`}
                              className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] gap-1 px-2 py-1"
                            >
                              <span className="truncate font-semibold text-[var(--ink-primary)]">
                                {formatNum(pk.refinedX)}
                              </span>
                              <span className="truncate text-right text-[var(--ink-primary)]">
                                {pk.fwhm !== null ? formatNum(pk.fwhm) : '--'}
                              </span>
                              <span className="truncate text-right text-[var(--ink-secondary)]">
                                {formatNum(pk.area)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {labMode === 'resample' && (
                  <div className="space-y-2.5 rounded-[10px] bg-[var(--bg-subtle)] p-2.5 text-[11.5px]">
                    <div className="font-medium text-[var(--ink-primary)]">
                      Resample onto clean X grid
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        aria-label="Resample interpolation method"
                        value={resampleMethod}
                        onChange={(e) =>
                          setResampleMethod(
                            e.target.value as 'pchip' | 'cubic-spline' | 'linear',
                          )
                        }
                        className="rams-select rams-select-sm"
                      >
                        <option value="pchip">PCHIP (monotone)</option>
                        <option value="cubic-spline">Cubic spline</option>
                        <option value="linear">Linear</option>
                      </select>
                      <select
                        aria-label="Resample X spacing"
                        value={resampleSpacing}
                        onChange={(e) =>
                          setResampleSpacing(e.target.value as 'linear' | 'log10')
                        }
                        className="rams-select rams-select-sm"
                      >
                        <option value="linear">Linear X</option>
                        <option value="log10">Log10 X</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <label htmlFor={`${uid}-rscount`} className="text-[var(--ink-secondary)]">
                        Points
                      </label>
                      <input
                        id={`${uid}-rscount`}
                        type="number"
                        min={5}
                        max={1000}
                        value={resampleCount}
                        onChange={(e) =>
                          setResampleCount(Math.max(5, Math.min(1000, Number(e.target.value) || 50)))
                        }
                        className="rams-input rams-input-sm w-20 text-right"
                      />
                      <button
                        type="button"
                        disabled={resampledPreview.length < 2}
                        onClick={handleSaveResampled}
                        className="rams-btn-primary rams-btn-sm flex-1"
                      >
                        Save grid
                      </button>
                    </div>

                    <hr className="rams-divider" />

                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Savitzky-Golay smoothing window"
                        value={smoothWindow}
                        onChange={(e) => setSmoothWindow(Number(e.target.value) as 5 | 7 | 9 | 11)}
                        className="rams-select rams-select-sm w-24"
                      >
                        <option value={5}>SG W=5</option>
                        <option value={7}>SG W=7</option>
                        <option value={9}>SG W=9</option>
                        <option value={11}>SG W=11</option>
                      </select>
                      <button
                        type="button"
                        disabled={includedCount < 5}
                        onClick={handleSaveSmoothed}
                        className="rams-btn-subtle rams-btn-sm flex-1 bg-[var(--bg-surface)]"
                      >
                        Smooth copy
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
