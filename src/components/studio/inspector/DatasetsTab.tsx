import {
  Eye,
  EyeOff,
  FileSpreadsheet,
  Filter,
  Plus,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import {
  combineTwoSeries,
  transformSeriesSingle,
  type SingleSeriesTransformOp,
  type TwoSeriesCombineOp,
} from '../../../core/analysis/index.ts';
import { SERIES_PALETTE } from '../../../store/constants.ts';
import { getActiveDataset, useStudioStore } from '../../../store/studioStore.ts';
import type {
  LineDashStyle,
  MarkerShape,
  SortOrder,
  UncertaintyType,
} from '../../../types/domain.ts';
import { DisclosureSection } from '../../common/index.ts';

const MARKER_OPTIONS: Array<{ value: MarkerShape; label: string }> = [
  { value: 'circle', label: 'Circle' },
  { value: 'square', label: 'Square' },
  { value: 'triangle', label: 'Triangle up' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'cross', label: 'Cross (X)' },
  { value: 'plus', label: 'Plus (+)' },
  { value: 'triangle-down', label: 'Triangle down' },
  { value: 'star', label: 'Star' },
];

const DASH_OPTIONS: Array<{ value: LineDashStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dash-dot', label: 'Dash-dot' },
  { value: 'dotted', label: 'Dotted' },
];

const UNCERTAINTY_OPTIONS: Array<{ value: UncertaintyType; label: string }> = [
  { value: 'unspecified', label: 'Unspecified' },
  { value: 'sd', label: 'Standard deviation (SD)' },
  { value: 'se', label: 'Standard error (SE)' },
  { value: 'ci95', label: '95% confidence interval' },
  { value: 'measurement', label: 'Instrument uncertainty' },
];

const QUICK_TRANSFORMS: Array<{ op: SingleSeriesTransformOp; label: string; title: string }> = [
  { op: 'normalize-01', label: 'Norm 0–1', title: 'Scale Y to [0, 1]' },
  { op: 'normalize-peak', label: 'Norm peak', title: 'Divide Y by max(|Y|)' },
  { op: 'baseline-linear', label: 'Baseline sub', title: 'Subtract straight line between endpoints' },
  { op: 'y-over-x', label: 'y / x', title: 'Divide Y by X (e.g. 1/(T₁T) from 1/T₁ vs T)' },
  { op: 'inv-x', label: 'vs 1/x', title: 'Plot Y against 1/X (Arrhenius)' },
  { op: 'ln-y', label: 'ln(y)', title: 'Natural logarithm of positive Y values' },
  { op: 'savgol-smooth', label: 'Smooth', title: 'Savitzky-Golay cubic smoothing copy' },
];

export function DatasetsTab() {
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const selectDataset = useStudioStore((s) => s.selectDataset);
  const addDataset = useStudioStore((s) => s.addDataset);
  const updateDataset = useStudioStore((s) => s.updateDataset);
  const deleteDataset = useStudioStore((s) => s.deleteDataset);
  const clearDatasetPoints = useStudioStore((s) => s.clearDatasetPoints);
  const sortDatasetPoints = useStudioStore((s) => s.sortDatasetPoints);
  const createDerivedSeries = useStudioStore((s) => s.createDerivedSeries);
  const autoFlagOutliers = useStudioStore((s) => s.autoFlagOutliers);
  const activeStats = useStudioStore((s) => s.activeStats);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const openModal = useStudioStore((s) => s.openModal);
  const showToast = useStudioStore((s) => s.showToast);

  const uid = useId();
  const activeDataset = useMemo(
    () =>
      datasets.find((d) => d.id === activeDatasetId) ??
      getActiveDataset(useStudioStore.getState()),
    [datasets, activeDatasetId],
  );
  const totalPoints = useMemo(
    () => datasets.reduce((sum, d) => sum + d.points.length, 0),
    [datasets],
  );
  const otherDatasets = useMemo(
    () => datasets.filter((d) => d.id !== activeDataset.id && d.points.length >= 2),
    [datasets, activeDataset.id],
  );

  const [mathOpen, setMathOpen] = useState(false);
  const [combineTargetId, setCombineTargetId] = useState<string>('');
  const [combineOp, setCombineOp] = useState<TwoSeriesCombineOp>('subtract');
  const [scaleYRaw, setScaleYRaw] = useState('1');
  const [offsetYRaw, setOffsetYRaw] = useState('0');

  const resolvedCombineTarget =
    otherDatasets.find((d) => d.id === combineTargetId) ?? otherDatasets[0] ?? null;

  const handleSingleTransform = (op: SingleSeriesTransformOp) => {
    if (activeDataset.points.length < 2) {
      showToast('Extract at least 2 points before transforming a series.', 'warn');
      return;
    }
    const scaleY = Number(scaleYRaw);
    const offsetY = Number(offsetYRaw);
    const { points, suffix } = transformSeriesSingle(activeDataset.points, op, {
      scaleY: Number.isFinite(scaleY) ? scaleY : 1,
      offsetY: Number.isFinite(offsetY) ? offsetY : 0,
      windowSize: 7,
    });
    if (points.length === 0) {
      showToast('No valid points remained after this transform (check signs/zeros).', 'warn');
      return;
    }
    const name = `${activeDataset.name} (${suffix})`;
    const count = createDerivedSeries(name, points, {
      origin: 'interpolated',
      historyLabel: `Transform series (${suffix})`,
      axisSystemId: activeDataset.axisSystemId,
    });
    showToast(`Created "${name}" (${count} points).`, 'verified');
  };

  const handleCombineTwoSeries = () => {
    if (!resolvedCombineTarget) return;
    const pts = combineTwoSeries(activeDataset.points, resolvedCombineTarget.points, combineOp);
    if (pts.length === 0) {
      showToast('The two series do not share an overlapping X range.', 'warn');
      return;
    }
    const opSymbol =
      combineOp === 'subtract' ? '−' : combineOp === 'add' ? '+' : combineOp === 'divide' ? '/' : '×';
    const name = `${activeDataset.name} ${opSymbol} ${resolvedCombineTarget.name}`;
    const count = createDerivedSeries(name, pts, {
      origin: 'interpolated',
      historyLabel: `Series math (${opSymbol})`,
      axisSystemId: activeDataset.axisSystemId,
    });
    showToast(`Created "${name}" (${count} PCHIP-aligned points).`, 'verified');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12px]">
        {/* Friendly Empty State / Step Hint */}
        {totalPoints === 0 ? (
          <div className="mb-3 space-y-2 rounded-[10px] bg-[var(--bg-subtle)] p-3">
            <div className="font-medium text-[var(--ink-primary)]">
              No curves extracted yet
            </div>
            <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
              Pick a curve color in Extract to trace automatically, or overlay your own CSV data.
            </p>
            <button
              type="button"
              onClick={() => setActiveInspectorTab('extract')}
              className="rams-btn-primary rams-btn-sm w-full"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Go to Extract</span>
            </button>
          </div>
        ) : (
          <p className="mb-2.5 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
            Rename, transform, compare, or overlay CSV series before opening Data &amp; Fit.
          </p>
        )}

        {/* Airy Apple-style Series List */}
        <div className="space-y-1 pb-3">
          {datasets.map((ds) => {
            const active = ds.id === activeDataset.id;
            return (
              <div
                key={ds.id}
                onClick={() => selectDataset(ds.id)}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 transition-surface ${
                  active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
                    style={{ backgroundColor: ds.color }}
                  />
                  <span
                    className={`truncate text-[12.5px] ${
                      active
                        ? 'font-semibold text-[var(--ink-primary)]'
                        : 'font-medium text-[var(--ink-primary)]'
                    }`}
                  >
                    {ds.name}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                  <span className="rams-badge">{ds.points.length}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateDataset(ds.id, { visible: !ds.visible }, false);
                    }}
                    aria-label={ds.visible ? `Hide ${ds.name}` : `Show ${ds.name}`}
                    className="rams-icon-btn h-6 w-6"
                  >
                    {ds.visible ? (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <EyeOff
                        className="h-3.5 w-3.5 text-[var(--ink-tertiary)]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <hr className="rams-divider" />

        {/* Active Series Essentials */}
        <div className="space-y-3 py-3">
          <div className="space-y-1.5">
            <label htmlFor={`${uid}-dsname`} className="block text-[var(--ink-secondary)]">
              Series name
            </label>
            <input
              id={`${uid}-dsname`}
              type="text"
              value={activeDataset.name}
              onChange={(e) =>
                updateDataset(activeDataset.id, { name: e.target.value }, false)
              }
              className="rams-input rams-input-sm"
            />
          </div>

          {/* Colorblind-safe tactile circular palette */}
          <div className="space-y-1.5">
            <span className="block text-[var(--ink-secondary)]">Series color</span>
            <div className="flex flex-wrap gap-2">
              {SERIES_PALETTE.map((preset) => {
                const selected =
                  activeDataset.color.toLowerCase() === preset.color.toLowerCase();
                return (
                  <button
                    key={preset.color}
                    type="button"
                    onClick={() =>
                      updateDataset(activeDataset.id, {
                        color: preset.color,
                        markerShape: preset.markerShape,
                        lineDash: preset.lineDash,
                      })
                    }
                    aria-label={`Set series color to ${preset.label}`}
                    aria-pressed={selected}
                    title={`${preset.label} (${preset.markerShape}, ${preset.lineDash})`}
                    className={`h-6 w-6 rounded-full border transition-interactive ${
                      selected
                        ? 'scale-110 border-transparent ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                        : 'border-[var(--border-strong)] hover:scale-105'
                    }`}
                    style={{ backgroundColor: preset.color }}
                  />
                );
              })}
            </div>
          </div>

          {/* Sort, Clear & Delete */}
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Sort series points"
              defaultValue=""
              onChange={(e) => {
                if (!e.target.value) return;
                sortDatasetPoints(e.target.value as SortOrder, activeDataset.id);
                e.target.value = '';
              }}
              className="rams-select rams-select-sm flex-1"
            >
              <option value="" disabled>
                Sort points...
              </option>
              <option value="x-asc">X ascending</option>
              <option value="x-desc">X descending</option>
              <option value="y-asc">Y ascending</option>
              <option value="y-desc">Y descending</option>
              <option value="nearest-neighbor">Nearest neighbor path</option>
            </select>

            <button
              type="button"
              onClick={() => clearDatasetPoints(activeDataset.id)}
              disabled={activeDataset.points.length === 0}
              className="rams-btn-subtle rams-btn-sm text-[var(--ink-secondary)]"
            >
              Clear
            </button>

            {datasets.length > 1 && (
              <button
                type="button"
                onClick={() => deleteDataset(activeDataset.id)}
                aria-label={`Delete ${activeDataset.name}`}
                title="Delete series"
                className="rams-icon-btn h-[28px] w-[28px] text-[var(--status-error)] hover:bg-[var(--status-error-bg)]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Progressive Disclosure: Transform & Series Algebra */}
        <DisclosureSection
          title="Transform & series math"
          summary="New copy"
          open={mathOpen}
          onOpenChange={setMathOpen}
        >
          {mathOpen && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TRANSFORMS.map((t) => (
                <button
                  key={t.op}
                  type="button"
                  title={t.title}
                  disabled={activeDataset.points.length < 2}
                  onClick={() => handleSingleTransform(t.op)}
                  className="rams-btn-subtle rams-btn-sm h-7 px-2 text-[11px]"
                >
                  {t.label}
                </button>
              ))}
              <button
                type="button"
                title="Auto-exclude erratic points via local MAD"
                disabled={activeDataset.points.length < 5}
                onClick={() => autoFlagOutliers(3.5)}
                className="rams-btn-subtle rams-btn-sm h-7 px-2 text-[11px]"
              >
                <Filter className="h-3 w-3" aria-hidden="true" />
                <span>Flag outliers</span>
              </button>
            </div>

            {/* Linear Scale & Offset */}
            <div className="space-y-1.5">
              <span className="block text-[11px] text-[var(--ink-secondary)]">
                Scale &amp; shift Y (a·y + b)
              </span>
              <div className="flex items-center gap-1.5 tabular-nums">
                <input
                  type="text"
                  aria-label="Y scale multiplier"
                  value={scaleYRaw}
                  onChange={(e) => setScaleYRaw(e.target.value)}
                  placeholder="a"
                  className="rams-input rams-input-sm w-16 text-right"
                />
                <span className="text-[var(--ink-tertiary)]">· y +</span>
                <input
                  type="text"
                  aria-label="Y offset"
                  value={offsetYRaw}
                  onChange={(e) => setOffsetYRaw(e.target.value)}
                  placeholder="b"
                  className="rams-input rams-input-sm w-16 text-right"
                />
                <button
                  type="button"
                  disabled={activeDataset.points.length < 1}
                  onClick={() => handleSingleTransform('scale-offset')}
                  className="rams-btn-subtle rams-btn-sm flex-1"
                >
                  Apply
                </button>
              </div>
            </div>

            {/* Two-Series Algebra (A op B via PCHIP alignment) */}
            {otherDatasets.length > 0 && (
              <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5">
                <span className="block text-[11px] text-[var(--ink-secondary)]">
                  Compare two series (PCHIP aligned)
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Two-series math operation"
                    value={combineOp}
                    onChange={(e) => setCombineOp(e.target.value as TwoSeriesCombineOp)}
                    className="rams-select rams-select-sm w-20"
                  >
                    <option value="subtract">A − B</option>
                    <option value="divide">A / B</option>
                    <option value="add">A + B</option>
                    <option value="multiply">A × B</option>
                  </select>
                  <select
                    aria-label="Second series B"
                    value={resolvedCombineTarget?.id ?? ''}
                    onChange={(e) => setCombineTargetId(e.target.value)}
                    className="rams-select rams-select-sm min-w-0 flex-1"
                  >
                    {otherDatasets.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={activeDataset.points.length < 1 || !resolvedCombineTarget}
                  onClick={handleCombineTwoSeries}
                  className="rams-btn-subtle rams-btn-sm w-full"
                >
                  Create derived series
                </button>
              </div>
            )}
          </div>
          )}
        </DisclosureSection>

        {/* Progressive Disclosure: Marker, Axis Binding & Summary Stats */}
        <DisclosureSection
          title="Style, axis & summary"
          summary={activeDataset.markerShape}
          defaultOpen={false}
        >
          <div className="space-y-3 pt-1">
            <div className="space-y-1">
              <label htmlFor={`${uid}-dsaxis`} className="block text-[var(--ink-secondary)]">
                Bound axis system
              </label>
              <select
                id={`${uid}-dsaxis`}
                value={activeDataset.axisSystemId}
                onChange={(e) =>
                  updateDataset(activeDataset.id, { axisSystemId: e.target.value }, true)
                }
                className="rams-select rams-select-sm w-full"
              >
                {axisSystems.map((ax) => (
                  <option key={ax.id} value={ax.id}>
                    {ax.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-marker`} className="block text-[var(--ink-secondary)]">
                  Marker shape
                </label>
                <select
                  id={`${uid}-marker`}
                  value={activeDataset.markerShape}
                  onChange={(e) =>
                    updateDataset(activeDataset.id, {
                      markerShape: e.target.value as MarkerShape,
                    })
                  }
                  className="rams-select rams-select-sm w-full"
                >
                  {MARKER_OPTIONS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-dash`} className="block text-[var(--ink-secondary)]">
                  Line style
                </label>
                <select
                  id={`${uid}-dash`}
                  value={activeDataset.lineDash}
                  onChange={(e) =>
                    updateDataset(activeDataset.id, {
                      lineDash: e.target.value as LineDashStyle,
                    })
                  }
                  className="rams-select rams-select-sm w-full"
                >
                  {DASH_OPTIONS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor={`${uid}-unc`} className="block text-[var(--ink-secondary)]">
                Error bar uncertainty
              </label>
              <select
                id={`${uid}-unc`}
                value={activeDataset.uncertaintyType}
                onChange={(e) =>
                  updateDataset(activeDataset.id, {
                    uncertaintyType: e.target.value as UncertaintyType,
                  })
                }
                className="rams-select rams-select-sm w-full"
              >
                {UNCERTAINTY_OPTIONS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>

            {activeStats && (
              <div className="space-y-1 rounded-[10px] bg-[var(--bg-subtle)] px-2.5 py-2 text-[11.5px] tabular-nums">
                <div className="flex justify-between">
                  <span className="text-[var(--ink-secondary)]">Included / excluded</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {activeStats.nIncluded} / {activeStats.nExcluded}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-secondary)]">X range</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {activeStats.xMin.toPrecision(3)} to {activeStats.xMax.toPrecision(3)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-secondary)]">Y range</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {activeStats.yMin.toPrecision(3)} to {activeStats.yMax.toPrecision(3)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-secondary)]">Y mean / SD</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {activeStats.yMean.toPrecision(3)} ± {activeStats.yStdDev.toPrecision(3)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--ink-secondary)]">Monotonic X</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {activeStats.isMonotonicX ? 'Yes' : 'No'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </DisclosureSection>
      </div>

      {/* Sticky Quiet Footer */}
      <div className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-hairline)] px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => addDataset()}
          className="rams-btn-primary rams-btn-sm flex-1"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Add series</span>
        </button>
        <button
          type="button"
          onClick={() => openModal('importData')}
          title="Overlay external CSV or pasted data on the calibrated figure"
          className="rams-btn-subtle rams-btn-sm px-2.5"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
          <span>CSV</span>
        </button>
        <button
          type="button"
          onClick={() => setDataSheetOpen(true)}
          className="rams-btn-subtle rams-btn-sm px-2.5"
        >
          <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Fit</span>
        </button>
      </div>
    </div>
  );
}
