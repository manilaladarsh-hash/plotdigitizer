import { Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import type { InspectorTab } from '../../store/constants.ts';
import { getActiveAxis, getActiveDataset, useStudioStore } from '../../store/studioStore.ts';
import { CalibrateTab } from './inspector/CalibrateTab.tsx';
import { DatasetsTab } from './inspector/DatasetsTab.tsx';
import { ExtractTab } from './inspector/ExtractTab.tsx';
import { HeatmapTab } from './inspector/HeatmapTab.tsx';
import { MeasureTab } from './inspector/MeasureTab.tsx';

const STANDARD_TAB_OPTIONS: Array<{ value: InspectorTab; label: string }> = [
  { value: 'calibrate', label: 'Calibrate' },
  { value: 'extract', label: 'Extract' },
  { value: 'datasets', label: 'Series' },
  { value: 'measure', label: 'Measure' },
];

const HEATMAP_TAB_OPTIONS: Array<{ value: InspectorTab; label: string }> = [
  { value: 'calibrate', label: 'Calibrate' },
  { value: 'extract', label: 'Extract' },
  { value: 'heatmap', label: 'Heatmap' },
  { value: 'datasets', label: 'Series' },
  { value: 'measure', label: 'Measure' },
];

export function InspectorPanel() {
  const imageDataUrl = useStudioStore((s) => s.project.imageDataUrl);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const setInspectorOpen = useStudioStore((s) => s.setInspectorOpen);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const activeInspectorTab = useStudioStore((s) => s.activeInspectorTab);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const selectDataset = useStudioStore((s) => s.selectDataset);
  const addDataset = useStudioStore((s) => s.addDataset);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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

  const isHeatmapPlot = activeAxis.plotType === 'heatmap';
  const visibleTabs = isHeatmapPlot ? HEATMAP_TAB_OPTIONS : STANDARD_TAB_OPTIONS;

  // Auto-switch away from Heatmap tab whenever active plot type is not a heatmap
  useEffect(() => {
    if (!isHeatmapPlot && activeInspectorTab === 'heatmap') {
      setActiveInspectorTab(activeAxis.quality.isValid ? 'extract' : 'calibrate');
    }
  }, [isHeatmapPlot, activeInspectorTab, activeAxis.quality.isValid, setActiveInspectorTab]);

  if (!imageDataUrl || !inspectorOpen) {
    return null;
  }

  const effectiveTab: InspectorTab =
    !isHeatmapPlot && activeInspectorTab === 'heatmap'
      ? activeAxis.quality.isValid
        ? 'extract'
        : 'calibrate'
      : activeInspectorTab;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % visibleTabs.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + visibleTabs.length) % visibleTabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = visibleTabs.length - 1;
    }
    if (nextIndex !== -1) {
      event.preventDefault();
      const target = visibleTabs[nextIndex];
      if (target) {
        setActiveInspectorTab(target.value);
        tabRefs.current[nextIndex]?.focus();
      }
    }
  };

  return (
    <aside
      aria-label="Precision metrology inspector"
      className={`glass-island fixed top-[66px] right-[14px] bottom-[68px] z-[20] flex w-[316px] max-w-[calc(100vw_-_28px)] flex-col overflow-hidden max-[960px]:top-[106px] [transition-property:bottom] duration-200 ease-[var(--ease-spatial)] ${
        dataSheetOpen ? 'lg:bottom-[calc(clamp(324px,43vh,432px)_+_24px)]' : ''
      }`}
      style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
    >
      {/* Compact Series Switcher Strip */}
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3 pb-2">
        <span
          aria-hidden="true"
          className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
          style={{ backgroundColor: activeDataset.color }}
        />

        <select
          aria-label="Active data series"
          value={activeDataset.id}
          onChange={(e) => selectDataset(e.target.value)}
          className="rams-select rams-select-sm min-w-0 flex-1 tabular-nums"
        >
          {datasets.map((ds) => (
            <option key={ds.id} value={ds.id}>
              {ds.name} ({ds.points.length} pts)
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => addDataset()}
          aria-label="Add new data series"
          title="Add series"
          className="rams-icon-btn h-7 w-7"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          aria-label="Hide inspector panel"
          title="Hide inspector (I)"
          className="rams-icon-btn h-7 w-7"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Primary Section Tabs (context-adaptive: 4 spacious tabs for standard plots, 5 for heatmaps) */}
      <div className="shrink-0 px-2.5 pb-2.5">
        <div
          role="radiogroup"
          aria-label="Inspector sections"
          className="flex w-full items-stretch gap-0.5 rounded-[8px] bg-[var(--bg-subtle)] p-0.5"
        >
          {visibleTabs.map((opt, index) => {
            const checked = effectiveTab === opt.value;
            return (
              <button
                key={opt.value}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                onClick={() => setActiveInspectorTab(opt.value)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                className={`flex cursor-pointer items-center justify-center rounded-[6px] py-1 leading-tight whitespace-nowrap transition-interactive select-none ${
                  isHeatmapPlot
                    ? 'flex-auto px-1.5 text-[11.5px]'
                    : 'flex-1 px-2 text-[12px]'
                } ${
                  checked
                    ? 'bg-[var(--bg-surface)] font-semibold text-[var(--ink-primary)] shadow-[var(--shadow-segment)]'
                    : 'bg-transparent font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <hr className="rams-divider shrink-0" />

      {/* Scrollable tab body + pinned sticky action footer inside each tab */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {effectiveTab === 'calibrate' && <CalibrateTab />}
        {effectiveTab === 'extract' && <ExtractTab />}
        {effectiveTab === 'heatmap' && isHeatmapPlot && <HeatmapTab />}
        {effectiveTab === 'datasets' && <DatasetsTab />}
        {effectiveTab === 'measure' && <MeasureTab />}
      </div>
    </aside>
  );
}
