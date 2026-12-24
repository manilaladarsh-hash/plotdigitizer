import {
  AlertCircle,
  CheckCircle2,
  Crosshair,
  Grid3x3,
  Plus,
  Scan,
  Trash2,
} from 'lucide-react';
import { useId, useMemo } from 'react';
import { parseAxisInput } from '../../../core/calibration/index.ts';
import { useCVActions } from '../../../hooks/useCVWorker.tsx';
import {
  getPinShortLabel,
  getPlotTypeMeta,
  PLOT_TYPE_LIST,
} from '../../../store/constants.ts';
import { getActiveAxis, useStudioStore } from '../../../store/studioStore.ts';
import type {
  AxisScaleType,
  CalibrationModel,
  CalibrationPin,
  PlotType,
} from '../../../types/domain.ts';
import { DisclosureSection, SegmentedControl } from '../../common/index.ts';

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

function getFriendlyPinLabel(pin: CalibrationPin, index: number): string {
  switch (pin.role) {
    case 'x1':
      return 'Left X (X1)';
    case 'x2':
      return 'Right X (X2)';
    case 'y1':
      return 'Bottom Y (Y1)';
    case 'y2':
      return 'Top Y (Y2)';
    default:
      return getPinShortLabel(pin, index);
  }
}

function getPinInputAriaLabel(
  pin: CalibrationPin,
  index: number,
  axisLabel: string,
): string {
  const shortLabel = getPinShortLabel(pin, index);
  switch (pin.role) {
    case 'x1':
      return `Left ${shortLabel} ${axisLabel} value`;
    case 'x2':
      return `Right ${shortLabel} ${axisLabel} value`;
    case 'y1':
      return `Bottom ${shortLabel} ${axisLabel} value`;
    case 'y2':
      return `Top ${shortLabel} ${axisLabel} value`;
    default:
      return `${shortLabel} ${axisLabel} value`;
  }
}

const SCALE_OPTIONS: Array<{ value: AxisScaleType; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'log10', label: 'Log10' },
  { value: 'ln', label: 'Natural log (ln)' },
  { value: 'log2', label: 'Log2' },
  { value: 'symlog', label: 'SymLog' },
  { value: 'date', label: 'Date / time' },
  { value: 'reciprocal', label: 'Reciprocal (1/x)' },
  { value: 'power', label: 'Power (x^p)' },
];

export function CalibrateTab() {
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const selectAxisSystem = useStudioStore((s) => s.selectAxisSystem);
  const updateAxisSystem = useStudioStore((s) => s.updateAxisSystem);
  const updateCalibrationPinValues = useStudioStore((s) => s.updateCalibrationPinValues);
  const removeCalibrationPin = useStudioStore((s) => s.removeCalibrationPin);
  const clearCalibrationPins = useStudioStore((s) => s.clearCalibrationPins);
  const addDualYAxis = useStudioStore((s) => s.addDualYAxis);
  const deleteAxisSystem = useStudioStore((s) => s.deleteAxisSystem);
  const addAxisBreak = useStudioStore((s) => s.addAxisBreak);
  const updateAxisBreak = useStudioStore((s) => s.updateAxisBreak);
  const removeAxisBreak = useStudioStore((s) => s.removeAxisBreak);
  const selectedPinId = useStudioStore((s) => s.selectedPinId);
  const setSelectedPinId = useStudioStore((s) => s.setSelectedPinId);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const showGridOverlay = useStudioStore((s) => s.showGridOverlay);
  const toggleGridOverlay = useStudioStore((s) => s.toggleGridOverlay);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);
  const detectedPlotBoxOffer = useStudioStore((s) => s.detectedPlotBoxOffer);

  const { runAutoCalibrateWithOcr, runSetupAllPanels } = useCVActions();

  const detectedPanels = detectedPlotBoxOffer?.ocrResult?.panels ?? [];
  const selectedPanelIndex = detectedPlotBoxOffer?.selectedPanelIndex ?? 0;

  const uid = useId();
  const axis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const plotMeta = getPlotTypeMeta(axis.plotType);
  const isXyLike = axis.plotType === 'xy' || axis.plotType === 'heatmap';
  const primaryXyCandidates = axisSystems.filter(
    (a) =>
      a.id !== axis.id &&
      (a.plotType === 'xy' || a.plotType === 'heatmap') &&
      !a.sharedXAxisId,
  );

  const breakCount = (axis.breaks?.x.length ?? 0) + (axis.breaks?.y.length ?? 0);
  const scaleSummary = isXyLike
    ? `${axis.xScale.type} / ${axis.yScale.type}${breakCount > 0 ? `, ${breakCount} brk` : ''}`
    : axis.name;

  const handlePinNumericChange = (
    pinId: string,
    field: 'x' | 'y',
    raw: string,
  ) => {
    const scaleCfg = field === 'x' ? axis.xScale : axis.yScale;
    const parsed = isXyLike
      ? parseAxisInput(raw, scaleCfg)
      : Number.isFinite(Number(raw))
        ? Number(raw)
        : null;
    if (field === 'x') {
      updateCalibrationPinValues(pinId, {
        rawInputX: raw,
        valX: parsed ?? undefined,
      });
    } else {
      updateCalibrationPinValues(pinId, {
        rawInputY: raw,
        valY: parsed ?? undefined,
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12px]">
        {/* Primary Essentials */}
        <div className="space-y-3 pb-3">
          {/* Highlighted Auto-Detect Quick Start when uncalibrated */}
          {!axis.quality.isValid && axis.plotType !== 'image' && (
            <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] p-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void runAutoCalibrateWithOcr({
                      autoApply: true,
                      panelIndex: detectedPlotBoxOffer?.selectedPanelIndex,
                    })
                  }
                  disabled={isCvBusy}
                  className="rams-btn-primary rams-btn-sm flex-1 justify-center"
                >
                  <Scan className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Auto-detect axes</span>
                </button>
                <button
                  type="button"
                  onClick={toggleGridOverlay}
                  aria-pressed={showGridOverlay}
                  aria-label="Toggle calibrated coordinate grid overlay"
                  title="Toggle coordinate grid"
                  className={`rams-icon-btn h-[28px] w-[28px] ${
                    showGridOverlay ? 'is-active' : 'bg-[var(--bg-surface)]'
                  }`}
                >
                  <Grid3x3 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                Automatically locates axes, reads tick numbers, and detects linear or log scales.
              </p>
              {detectedPanels.length > 1 && (
                <div className="space-y-1.5 pt-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      Detected panel
                    </span>
                    <div
                      role="group"
                      aria-label="Detected plot panels"
                      className="inline-flex items-center gap-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] p-0.5 ring-1 ring-[var(--border-hairline)]"
                    >
                      {detectedPanels.map((_, idx) => {
                        const active = idx === selectedPanelIndex;
                        return (
                          <button
                            key={idx}
                            type="button"
                            disabled={isCvBusy}
                            aria-pressed={active}
                            onClick={() =>
                              void runAutoCalibrateWithOcr({
                                silent: true,
                                panelIndex: idx,
                              })
                            }
                            className={`h-6 rounded-[var(--radius-pill)] px-2 text-[11px] whitespace-nowrap transition-surface ${
                              active
                                ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                                : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            Panel {idx + 1}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isCvBusy}
                    onClick={() => void runSetupAllPanels()}
                    className="rams-btn-subtle rams-btn-sm w-full bg-[var(--bg-surface)] text-[11.5px]"
                  >
                    Setup all {detectedPanels.length} panels at once
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Plot Type Selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`${uid}-plottype`}
                className="text-[12px] font-medium text-[var(--ink-secondary)]"
              >
                Plot type
              </label>
              {axisSystems.length > 1 && (
                <select
                  aria-label="Active axis system"
                  value={axis.id}
                  onChange={(e) => selectAxisSystem(e.target.value)}
                  className="rams-select rams-select-sm h-6 max-w-[132px] py-0 pr-6 pl-2 text-[11px]"
                >
                  {axisSystems.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <select
              id={`${uid}-plottype`}
              value={axis.plotType}
              onChange={(e) => {
                const nextType = e.target.value as PlotType;
                updateAxisSystem(axis.id, (ax) => ({
                  ...ax,
                  plotType: nextType,
                  pins: [],
                  sharedXAxisId: undefined,
                }));
                setActiveTool('calibrate');
              }}
              className="rams-select w-full"
            >
              {PLOT_TYPE_LIST.map((pt) => (
                <option key={pt.value} value={pt.value}>
                  {PLAIN_PLOT_TYPE_LABELS[pt.value] ?? pt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Flat Figure vs Tilted Photo Transform Toggle (XY & Heatmap) */}
          {isXyLike && (
            <div className="space-y-1.5">
              <span className="block text-[12px] font-medium text-[var(--ink-secondary)]">
                Figure geometry
              </span>
              <SegmentedControl<CalibrationModel>
                size="sm"
                variant="pill"
                ariaLabel="Coordinate transform model"
                className="w-full [&_.pd-segmented-item]:flex-auto [&_.pd-segmented-item]:px-1.5 [&_.pd-segmented-item]:text-[11px]"
                value={axis.calibrationModel}
                onChange={(m) =>
                  updateAxisSystem(axis.id, (ax) => ({
                    ...ax,
                    calibrationModel: m,
                    pins:
                      m === 'homography' && ax.pins.every((p) => p.role !== 'corner')
                        ? []
                        : ax.pins,
                  }))
                }
                options={[
                  { value: 'affine', label: 'Flat figure (4-pt)' },
                  { value: 'homography', label: 'Tilted photo (Perspective)' },
                ]}
              />
            </div>
          )}

          {/* Compact Auto-Detect + Grid Overlay Row when already calibrated */}
          {axis.quality.isValid && axis.plotType !== 'image' && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void runAutoCalibrateWithOcr({
                    autoApply: true,
                    panelIndex: detectedPlotBoxOffer?.selectedPanelIndex,
                  })
                }
                disabled={isCvBusy}
                className="rams-btn-subtle rams-btn-sm flex-1 justify-center"
              >
                <Scan className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                <span>Auto-detect axes</span>
              </button>
              <button
                type="button"
                onClick={toggleGridOverlay}
                aria-pressed={showGridOverlay}
                aria-label="Toggle calibrated coordinate grid overlay"
                title="Toggle coordinate grid"
                className={`rams-icon-btn h-[28px] w-[28px] ${
                  showGridOverlay ? 'is-active' : 'bg-[var(--bg-subtle)]'
                }`}
              >
                <Grid3x3 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Interactive Pin List */}
          {axis.plotType !== 'image' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-[var(--ink-primary)]">Reference pins</span>
                  <span className="rams-badge">
                    {axis.pins.length}/{plotMeta.minPins}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveTool('calibrate')}
                    className="rams-btn-ghost rams-btn-sm h-6 px-2 text-[11.5px] text-[var(--accent)]"
                  >
                    Place
                  </button>
                  {axis.pins.length > 0 && (
                    <button
                      type="button"
                      onClick={clearCalibrationPins}
                      className="rams-btn-ghost rams-btn-sm h-6 px-1.5 text-[11.5px] text-[var(--ink-secondary)]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {axis.pins.length === 0 ? (
                <div className="rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                  No axis pins placed yet. Click Auto-detect axes above, or click {plotMeta.minPins} known tick marks directly on the figure.
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="m-0 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                    Click any pin badge on the figure to edit its value, or drag to fine-tune.
                  </p>
                  <div className="space-y-1">
                    {axis.pins.map((pin, idx) => {
                      const selected = pin.id === selectedPinId;
                      const friendlyLabel = getFriendlyPinLabel(pin, idx);
                      const isStandardAxisPin =
                        pin.role === 'x1' ||
                        pin.role === 'x2' ||
                        pin.role === 'y1' ||
                        pin.role === 'y2';
                      const showX =
                        pin.role === 'x1' ||
                        pin.role === 'x2' ||
                        pin.role === 'corner' ||
                        pin.role === 'polarP1' ||
                        pin.role === 'polarP2';
                      const showY =
                        pin.role === 'y1' ||
                        pin.role === 'y2' ||
                        pin.role === 'corner' ||
                        pin.role === 'barBase' ||
                        pin.role === 'barTop' ||
                        pin.role === 'polarP1' ||
                        pin.role === 'polarP2';

                      return (
                        <div
                          key={pin.id}
                          onClick={() => setSelectedPinId(pin.id)}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-[10px] px-2 py-1.5 tabular-nums transition-surface ${
                            selected
                              ? 'bg-[var(--accent-soft)]'
                              : 'hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <span
                            title={`Pixel (${pin.px.toFixed(1)}, ${pin.py.toFixed(1)})`}
                            className={`inline-flex h-5 shrink-0 items-center justify-center rounded-[6px] px-1.5 text-[11px] font-semibold whitespace-nowrap ${
                              isStandardAxisPin ? 'min-w-[86px]' : ''
                            } ${
                              selected
                                ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                                : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                            }`}
                          >
                            {friendlyLabel}
                          </span>

                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            {showX && (
                              <input
                                type="text"
                                aria-label={getPinInputAriaLabel(
                                  pin,
                                  idx,
                                  axis.plotType === 'polar' ? 'radius' : 'X',
                                )}
                                value={
                                  pin.rawInputX ??
                                  (pin.valX !== undefined ? String(pin.valX) : '')
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedPinId(pin.id);
                                }}
                                onChange={(e) =>
                                  handlePinNumericChange(pin.id, 'x', e.target.value)
                                }
                                placeholder={axis.plotType === 'polar' ? 'r' : 'X'}
                                className="rams-input rams-input-sm min-w-0 flex-1 text-right"
                              />
                            )}
                            {showY && (
                              <input
                                type="text"
                                aria-label={getPinInputAriaLabel(
                                  pin,
                                  idx,
                                  axis.plotType === 'polar' ? 'angle' : 'Y',
                                )}
                                value={
                                  pin.rawInputY ??
                                  (pin.valY !== undefined ? String(pin.valY) : '')
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedPinId(pin.id);
                                }}
                                onChange={(e) =>
                                  handlePinNumericChange(pin.id, 'y', e.target.value)
                                }
                                placeholder={axis.plotType === 'polar' ? 'deg' : 'Y'}
                                className="rams-input rams-input-sm min-w-0 flex-1 text-right"
                              />
                            )}
                            {!showX && !showY && (
                              <span className="truncate text-[11.5px] text-[var(--ink-secondary)]">
                                {pin.px.toFixed(0)}, {pin.py.toFixed(0)} px
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCalibrationPin(pin.id);
                            }}
                            aria-label={`Remove pin ${friendlyLabel}`}
                            className="rams-icon-btn h-6 w-6 text-[var(--ink-secondary)] hover:text-[var(--status-error)]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Mode-specific essential fields for non-XY plot types */}
          {axis.plotType === 'bar' && (
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Orientation</span>
                <SegmentedControl<'vertical' | 'horizontal'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Bar orientation"
                  value={axis.barOrientation ?? 'vertical'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, barOrientation: v }))
                  }
                  options={[
                    { value: 'vertical', label: 'Vertical' },
                    { value: 'horizontal', label: 'Horizontal' },
                  ]}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Value scale</span>
                <SegmentedControl<'linear' | 'log10'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Bar value scale"
                  value={axis.yScale.type === 'log10' ? 'log10' : 'linear'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      yScale: { ...ax.yScale, type: v },
                    }))
                  }
                  options={[
                    { value: 'linear', label: 'Linear' },
                    { value: 'log10', label: 'Log10' },
                  ]}
                />
              </div>
            </div>
          )}

          {axis.plotType === 'polar' && (
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Direction</span>
                <SegmentedControl<'ccw' | 'cw'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Polar rotation direction"
                  value={axis.polarDirection ?? 'ccw'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, polarDirection: v }))
                  }
                  options={[
                    { value: 'ccw', label: 'CCW' },
                    { value: 'cw', label: 'CW' },
                  ]}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Angle unit</span>
                <SegmentedControl<'deg' | 'rad'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Polar angle unit"
                  value={axis.polarAngleUnit ?? 'deg'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, polarAngleUnit: v }))
                  }
                  options={[
                    { value: 'deg', label: 'Degrees' },
                    { value: 'rad', label: 'Radians' },
                  ]}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Radial scale</span>
                <SegmentedControl<'linear' | 'log10'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Polar radial scale"
                  value={axis.polarRadialScale ?? 'linear'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, polarRadialScale: v }))
                  }
                  options={[
                    { value: 'linear', label: 'Linear' },
                    { value: 'log10', label: 'Log10' },
                  ]}
                />
              </div>
            </div>
          )}

          {axis.plotType === 'ternary' && (
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Range sum</span>
                <SegmentedControl<'1' | '100'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Ternary range sum"
                  value={String(axis.ternaryRangeSum ?? 100) as '1' | '100'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      ternaryRangeSum: v === '1' ? 1 : 100,
                    }))
                  }
                  options={[
                    { value: '1', label: '0 to 1' },
                    { value: '100', label: '0 to 100%' },
                  ]}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink-secondary)]">Orientation</span>
                <SegmentedControl<'ccw' | 'cw'>
                  size="sm"
                  variant="pill"
                  ariaLabel="Ternary orientation"
                  value={axis.ternaryOrientation ?? 'ccw'}
                  onChange={(v) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, ternaryOrientation: v }))
                  }
                  options={[
                    { value: 'ccw', label: 'CCW' },
                    { value: 'cw', label: 'CW' },
                  ]}
                />
              </div>
            </div>
          )}

          {axis.plotType === 'map' && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div className="space-y-1">
                <label htmlFor={`${uid}-maplen`} className="block text-[var(--ink-secondary)]">
                  Scale bar length
                </label>
                <input
                  id={`${uid}-maplen`}
                  type="number"
                  step="any"
                  value={axis.mapScaleLength ?? 100}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      mapScaleLength: Number(e.target.value) || 1,
                    }))
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-mapunit`} className="block text-[var(--ink-secondary)]">
                  Physical unit
                </label>
                <input
                  id={`${uid}-mapunit`}
                  type="text"
                  value={axis.mapUnit ?? 'um'}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({ ...ax, mapUnit: e.target.value }), false)
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>
          )}

          {axis.plotType === 'pie' && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div className="space-y-1">
                <label htmlFor={`${uid}-pieratio`} className="block text-[var(--ink-secondary)]">
                  Ellipse ratio
                </label>
                <input
                  id={`${uid}-pieratio`}
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={axis.pieEllipse?.ratio ?? 1}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      pieEllipse: {
                        ratio: Number(e.target.value) || 1,
                        tiltRad: ax.pieEllipse?.tiltRad ?? 0,
                        innerFraction: ax.pieEllipse?.innerFraction ?? 0,
                      },
                    }))
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-pieinner`} className="block text-[var(--ink-secondary)]">
                  Inner hole frac
                </label>
                <input
                  id={`${uid}-pieinner`}
                  type="number"
                  step="0.05"
                  min="0"
                  max="0.95"
                  value={axis.pieEllipse?.innerFraction ?? 0}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      pieEllipse: {
                        ratio: ax.pieEllipse?.ratio ?? 1,
                        tiltRad: ax.pieEllipse?.tiltRad ?? 0,
                        innerFraction: Number(e.target.value) || 0,
                      },
                    }))
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>
          )}

          {axis.plotType === 'radar' && (
            <div className="grid grid-cols-3 gap-1.5 pt-0.5">
              <div className="space-y-1">
                <label htmlFor={`${uid}-spokes`} className="block text-[var(--ink-secondary)]">
                  Spokes
                </label>
                <input
                  id={`${uid}-spokes`}
                  type="number"
                  min={3}
                  max={360}
                  value={axis.radarSpokes ?? 6}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      radarSpokes: Math.max(3, Number(e.target.value) || 6),
                    }))
                  }
                  className="rams-input rams-input-sm px-1.5"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-rmin`} className="block text-[var(--ink-secondary)]">
                  Min
                </label>
                <input
                  id={`${uid}-rmin`}
                  type="number"
                  step="any"
                  value={axis.radarMin ?? 0}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      radarMin: Number(e.target.value) || 0,
                    }))
                  }
                  className="rams-input rams-input-sm px-1.5"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-rmax`} className="block text-[var(--ink-secondary)]">
                  Max
                </label>
                <input
                  id={`${uid}-rmax`}
                  type="number"
                  step="any"
                  value={axis.radarMax ?? 100}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      radarMax: Number(e.target.value) || 100,
                    }))
                  }
                  className="rams-input rams-input-sm px-1.5"
                />
              </div>
            </div>
          )}

          {axis.plotType === 'circular-chart' && axis.circularChart && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div className="space-y-1">
                <label htmlFor={`${uid}-cmin`} className="block text-[var(--ink-secondary)]">
                  Inner value
                </label>
                <input
                  id={`${uid}-cmin`}
                  type="number"
                  step="any"
                  value={axis.circularChart.rMin}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      circularChart: ax.circularChart
                        ? { ...ax.circularChart, rMin: Number(e.target.value) || 0 }
                        : undefined,
                    }))
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-cmax`} className="block text-[var(--ink-secondary)]">
                  Outer value
                </label>
                <input
                  id={`${uid}-cmax`}
                  type="number"
                  step="any"
                  value={axis.circularChart.rMax}
                  onChange={(e) =>
                    updateAxisSystem(axis.id, (ax) => ({
                      ...ax,
                      circularChart: ax.circularChart
                        ? { ...ax.circularChart, rMax: Number(e.target.value) || 100 }
                        : undefined,
                    }))
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>
          )}

          {/* Calm Calibration Status Row */}
          <div className="space-y-1.5">
            <div
              className={`flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 tabular-nums ${
                axis.quality.isValid
                  ? 'bg-[var(--status-verified-bg)] text-[var(--status-verified)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                {axis.quality.isValid ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]"
                    aria-hidden="true"
                  />
                )}
                <span>{axis.quality.isValid ? 'Calibrated' : 'Awaiting pins'}</span>
              </div>
              <span className="text-[11.5px] font-medium">
                {axis.quality.isValid
                  ? axis.quality.rmsPixelError !== undefined
                    ? `${axis.quality.rmsPixelError.toFixed(2)} px RMS`
                    : 'Locked'
                  : `${axis.pins.length} of ${plotMeta.minPins} set`}
              </span>
            </div>

            {axis.quality.warnings.length > 0 && axis.pins.length > 0 && (
              <ul className="space-y-1 pl-1 text-[11.5px] text-[var(--status-warn)]">
                {axis.quality.warnings.map((w, i) => (
                  <li key={i} className="leading-snug">
                    {w}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Progressive Disclosure: Scales, Units, Dual-Y & Broken-Axis Segments */}
        <DisclosureSection
          title="Axis scales, units & breaks"
          summary={scaleSummary}
          defaultOpen={false}
        >
          <div className="space-y-3 pt-1">
            {/* Axis name & Dual-Y controls */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <label htmlFor={`${uid}-name`} className="text-[var(--ink-secondary)]">
                  Axis name
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={addDualYAxis}
                    className="rams-btn-ghost rams-btn-sm h-6 px-2 text-[11px] text-[var(--ink-primary)]"
                  >
                    + Dual-Y
                  </button>
                  {axisSystems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => deleteAxisSystem(axis.id)}
                      aria-label="Delete active axis system"
                      title="Delete axis system"
                      className="rams-icon-btn h-6 w-6 text-[var(--status-error)] hover:bg-[var(--status-error-bg)]"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              <input
                id={`${uid}-name`}
                type="text"
                value={axis.name}
                onChange={(e) =>
                  updateAxisSystem(axis.id, (ax) => ({ ...ax, name: e.target.value }), false)
                }
                className="rams-input rams-input-sm"
              />
            </div>

            {isXyLike && (
              <>
                {/* X & Y Scale Types */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5">
                    <label htmlFor={`${uid}-xscale`} className="block text-[var(--ink-secondary)]">
                      X scale
                    </label>
                    <select
                      id={`${uid}-xscale`}
                      value={axis.xScale.type}
                      onChange={(e) =>
                        updateAxisSystem(axis.id, (ax) => ({
                          ...ax,
                          xScale: { ...ax.xScale, type: e.target.value as AxisScaleType },
                        }))
                      }
                      className="rams-select rams-select-sm w-full"
                    >
                      {SCALE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {axis.xScale.type === 'log10' && (
                      <label className="flex cursor-pointer items-center justify-between gap-2 text-[11.5px] text-[var(--ink-secondary)]">
                        <span>Negative log</span>
                        <input
                          type="checkbox"
                          checked={Boolean(axis.xScale.logNegative)}
                          onChange={(e) =>
                            updateAxisSystem(axis.id, (ax) => ({
                              ...ax,
                              xScale: { ...ax.xScale, logNegative: e.target.checked },
                            }))
                          }
                          className="rams-switch"
                        />
                      </label>
                    )}
                    {axis.xScale.type === 'symlog' && (
                      <input
                        type="number"
                        step="any"
                        aria-label="X symlog linear threshold"
                        value={axis.xScale.linthresh ?? 1}
                        onChange={(e) =>
                          updateAxisSystem(axis.id, (ax) => ({
                            ...ax,
                            xScale: { ...ax.xScale, linthresh: Number(e.target.value) || 1 },
                          }))
                        }
                        placeholder="linthresh"
                        className="rams-input rams-input-sm"
                      />
                    )}
                    {axis.xScale.type === 'power' && (
                      <input
                        type="number"
                        step="0.1"
                        aria-label="X power exponent"
                        value={axis.xScale.exponent ?? 2}
                        onChange={(e) =>
                          updateAxisSystem(axis.id, (ax) => ({
                            ...ax,
                            xScale: { ...ax.xScale, exponent: Number(e.target.value) || 1 },
                          }))
                        }
                        placeholder="exponent"
                        className="rams-input rams-input-sm"
                      />
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`${uid}-yscale`} className="block text-[var(--ink-secondary)]">
                      Y scale
                    </label>
                    <select
                      id={`${uid}-yscale`}
                      value={axis.yScale.type}
                      onChange={(e) =>
                        updateAxisSystem(axis.id, (ax) => ({
                          ...ax,
                          yScale: { ...ax.yScale, type: e.target.value as AxisScaleType },
                        }))
                      }
                      className="rams-select rams-select-sm w-full"
                    >
                      {SCALE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {axis.yScale.type === 'log10' && (
                      <label className="flex cursor-pointer items-center justify-between gap-2 text-[11.5px] text-[var(--ink-secondary)]">
                        <span>Negative log</span>
                        <input
                          type="checkbox"
                          checked={Boolean(axis.yScale.logNegative)}
                          onChange={(e) =>
                            updateAxisSystem(axis.id, (ax) => ({
                              ...ax,
                              yScale: { ...ax.yScale, logNegative: e.target.checked },
                            }))
                          }
                          className="rams-switch"
                        />
                      </label>
                    )}
                    {axis.yScale.type === 'symlog' && (
                      <input
                        type="number"
                        step="any"
                        aria-label="Y symlog linear threshold"
                        value={axis.yScale.linthresh ?? 1}
                        onChange={(e) =>
                          updateAxisSystem(axis.id, (ax) => ({
                            ...ax,
                            yScale: { ...ax.yScale, linthresh: Number(e.target.value) || 1 },
                          }))
                        }
                        placeholder="linthresh"
                        className="rams-input rams-input-sm"
                      />
                    )}
                    {axis.yScale.type === 'power' && (
                      <input
                        type="number"
                        step="0.1"
                        aria-label="Y power exponent"
                        value={axis.yScale.exponent ?? 2}
                        onChange={(e) =>
                          updateAxisSystem(axis.id, (ax) => ({
                            ...ax,
                            yScale: { ...ax.yScale, exponent: Number(e.target.value) || 1 },
                          }))
                        }
                        placeholder="exponent"
                        className="rams-input rams-input-sm"
                      />
                    )}
                  </div>
                </div>

                {/* Labels & Units */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-xlabel`} className="block text-[var(--ink-secondary)]">
                      X label
                    </label>
                    <input
                      id={`${uid}-xlabel`}
                      type="text"
                      value={axis.xScale.label}
                      onChange={(e) =>
                        updateAxisSystem(
                          axis.id,
                          (ax) => ({ ...ax, xScale: { ...ax.xScale, label: e.target.value } }),
                          false,
                        )
                      }
                      placeholder="X"
                      className="rams-input rams-input-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-xunit`} className="block text-[var(--ink-secondary)]">
                      X unit
                    </label>
                    <input
                      id={`${uid}-xunit`}
                      type="text"
                      value={axis.xScale.unit ?? ''}
                      onChange={(e) =>
                        updateAxisSystem(
                          axis.id,
                          (ax) => ({ ...ax, xScale: { ...ax.xScale, unit: e.target.value } }),
                          false,
                        )
                      }
                      placeholder="eV, K, s"
                      className="rams-input rams-input-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-ylabel`} className="block text-[var(--ink-secondary)]">
                      Y label
                    </label>
                    <input
                      id={`${uid}-ylabel`}
                      type="text"
                      value={axis.yScale.label}
                      onChange={(e) =>
                        updateAxisSystem(
                          axis.id,
                          (ax) => ({ ...ax, yScale: { ...ax.yScale, label: e.target.value } }),
                          false,
                        )
                      }
                      placeholder="Y"
                      className="rams-input rams-input-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-yunit`} className="block text-[var(--ink-secondary)]">
                      Y unit
                    </label>
                    <input
                      id={`${uid}-yunit`}
                      type="text"
                      value={axis.yScale.unit ?? ''}
                      onChange={(e) =>
                        updateAxisSystem(
                          axis.id,
                          (ax) => ({ ...ax, yScale: { ...ax.yScale, unit: e.target.value } }),
                          false,
                        )
                      }
                      placeholder="a.u., mT"
                      className="rams-input rams-input-sm"
                    />
                  </div>
                </div>

                {/* Orthogonal Switch */}
                {axis.calibrationModel === 'affine' && (
                  <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-[var(--ink-primary)]">
                    <span>Force orthogonal axes</span>
                    <input
                      type="checkbox"
                      checked={Boolean(axis.noRotation)}
                      onChange={(e) =>
                        updateAxisSystem(axis.id, (ax) => ({
                          ...ax,
                          noRotation: e.target.checked,
                        }))
                      }
                      className="rams-switch"
                    />
                  </label>
                )}

                {/* Dual-Y Shared X */}
                {primaryXyCandidates.length > 0 && axis.plotType === 'xy' && (
                  <div className="space-y-1">
                    <label htmlFor={`${uid}-sharedx`} className="block text-[var(--ink-secondary)]">
                      Dual-Y shared X axis
                    </label>
                    <select
                      id={`${uid}-sharedx`}
                      value={axis.sharedXAxisId ?? ''}
                      onChange={(e) =>
                        updateAxisSystem(axis.id, (ax) => ({
                          ...ax,
                          sharedXAxisId: e.target.value || undefined,
                        }))
                      }
                      className="rams-select rams-select-sm w-full"
                    >
                      <option value="">Independent X axis</option>
                      {primaryXyCandidates.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          Share X from {cand.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Broken-Axis Segments */}
                <div className="space-y-1.5 pt-0.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--ink-secondary)]">Broken-axis segments</span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => addAxisBreak('x')}
                        className="rams-btn-subtle rams-btn-sm h-6 px-2 text-[11px]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>X</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => addAxisBreak('y')}
                        className="rams-btn-subtle rams-btn-sm h-6 px-2 text-[11px]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Y</span>
                      </button>
                    </div>
                  </div>

                  {(['x', 'y'] as const).map((dir) =>
                    (axis.breaks?.[dir] ?? []).map((seg, i) => (
                      <div
                        key={seg.id}
                        className="flex items-center gap-1.5 rounded-[8px] bg-[var(--bg-subtle)] px-2 py-1 tabular-nums"
                      >
                        <span className="w-7 text-[11px] font-semibold text-[var(--accent)]">
                          {dir.toUpperCase()}B{i + 1}
                        </span>
                        <input
                          type="number"
                          step="any"
                          aria-label={`${dir.toUpperCase()} break ${i + 1} start value`}
                          value={seg.v1}
                          onChange={(e) =>
                            updateAxisBreak(dir, seg.id, {
                              v1: Number(e.target.value),
                              rawV1: e.target.value,
                            })
                          }
                          className="rams-input rams-input-sm h-6 w-16 bg-[var(--bg-surface)] px-1.5"
                        />
                        <span className="text-[11px] text-[var(--ink-tertiary)]">to</span>
                        <input
                          type="number"
                          step="any"
                          aria-label={`${dir.toUpperCase()} break ${i + 1} end value`}
                          value={seg.v2}
                          onChange={(e) =>
                            updateAxisBreak(dir, seg.id, {
                              v2: Number(e.target.value),
                              rawV2: e.target.value,
                            })
                          }
                          className="rams-input rams-input-sm h-6 w-16 bg-[var(--bg-surface)] px-1.5"
                        />
                        <button
                          type="button"
                          onClick={() => removeAxisBreak(dir, seg.id)}
                          aria-label={`Remove ${dir.toUpperCase()} break ${i + 1}`}
                          className="rams-icon-btn ml-auto h-6 w-6 text-[var(--ink-secondary)] hover:text-[var(--status-error)]"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    )),
                  )}
                </div>
              </>
            )}

            {/* Geometric Quality Diagnostics */}
            {(axis.quality.rmsPixelError !== undefined ||
              axis.quality.orthogonalityErrorDeg !== undefined ||
              axis.quality.perspectiveKeystone !== undefined) && (
              <div className="space-y-1 rounded-[10px] bg-[var(--bg-subtle)] px-2.5 py-2 text-[11.5px] tabular-nums">
                {axis.quality.rmsPixelError !== undefined && (
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-secondary)]">RMS residual</span>
                    <span className="font-medium text-[var(--ink-primary)]">
                      {axis.quality.rmsPixelError.toFixed(3)} px
                    </span>
                  </div>
                )}
                {axis.quality.orthogonalityErrorDeg !== undefined && (
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Orthogonality skew</span>
                    <span className="font-medium text-[var(--ink-primary)]">
                      {axis.quality.orthogonalityErrorDeg.toFixed(2)} deg
                    </span>
                  </div>
                )}
                {axis.quality.perspectiveKeystone !== undefined && (
                  <div className="flex justify-between">
                    <span className="text-[var(--ink-secondary)]">Keystone factor</span>
                    <span className="font-medium text-[var(--ink-primary)]">
                      {axis.quality.perspectiveKeystone.toFixed(3)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </DisclosureSection>
      </div>

      {/* Sticky Quiet Footer */}
      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-hairline)] px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setActiveTool('calibrate')}
          className="rams-btn-subtle rams-btn-sm flex-1"
        >
          <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Place pins</span>
        </button>
        {axis.quality.isValid && (
          <button
            type="button"
            onClick={() => setActiveInspectorTab(axis.plotType === 'heatmap' ? 'heatmap' : 'extract')}
            className="rams-btn-primary rams-btn-sm flex-1"
          >
            {axis.plotType === 'heatmap' ? 'Open Heatmap' : 'Extract curves'}
          </button>
        )}
      </div>
    </div>
  );
}
