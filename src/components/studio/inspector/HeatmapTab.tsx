import { Download, LineChart, Pipette } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { getAxisBounds } from '../../../core/calibration/index.ts';
import { exportHeatmapCsv } from '../../../core/export/index.ts';
import { useCVActions } from '../../../hooks/useCVWorker.tsx';
import { getActiveAxis, useStudioStore } from '../../../store/studioStore.ts';
import type { ColorbarScaleType } from '../../../types/domain.ts';
import { DisclosureSection, SegmentedControl } from '../../common/index.ts';

function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function HeatmapTab() {
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const colorbarDraft = useStudioStore((s) => s.colorbarDraft);
  const updateColorbarDraft = useStudioStore((s) => s.updateColorbarDraft);
  const heatmapGrid = useStudioStore((s) => s.heatmapGrid);
  const heatmapProfile = useStudioStore((s) => s.heatmapProfile);
  const heatmapLineDraft = useStudioStore((s) => s.heatmapLineDraft);
  const setHeatmapLineDraft = useStudioStore((s) => s.setHeatmapLineDraft);
  const commitHeatmapProfileToDataset = useStudioStore((s) => s.commitHeatmapProfileToDataset);
  const activeTool = useStudioStore((s) => s.activeTool);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);

  const { runCalibrateColorbar, runSampleHeatmapGrid } = useCVActions();

  const uid = useId();
  const axis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const [nx, setNx] = useState(40);
  const [ny, setNy] = useState(40);
  const [xMin, setXMin] = useState(0);
  const [xMax, setXMax] = useState(10);
  const [yMin, setYMin] = useState(0);
  const [yMax, setYMax] = useState(10);

  useEffect(() => {
    const bounds = getAxisBounds(axis, axisSystems);
    if (bounds) {
      setXMin(bounds.xMin);
      setXMax(bounds.xMax);
      setYMin(bounds.yMin);
      setYMax(bounds.yMax);
    }
  }, [axis, axisSystems]);

  const lutGradientCss = useMemo(() => {
    const lut = axis.colorbar?.lutRgb;
    if (!lut || lut.length < 2) return null;
    const stops: string[] = [];
    const count = 24;
    for (let i = 0; i <= count; i++) {
      const idx = Math.min(lut.length - 1, Math.round((i / count) * (lut.length - 1)));
      const [r, g, b] = lut[idx]!;
      stops.push(`rgb(${r}, ${g}, ${b}) ${Math.round((i / count) * 100)}%`);
    }
    return `linear-gradient(to right, ${stops.join(', ')})`;
  }, [axis.colorbar]);

  const profileSvgPath = useMemo(() => {
    if (!heatmapProfile || heatmapProfile.samples.length < 2) return null;
    const valid = heatmapProfile.samples.filter((s) => s.z !== null);
    if (valid.length < 2) return null;
    const minD = valid[0]!.distanceData;
    const maxD = valid[valid.length - 1]!.distanceData || minD + 1;
    const zs = valid.map((s) => s.z as number);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const zSpan = maxZ - minZ || 1;
    const dSpan = maxD - minD || 1;
    const w = 264;
    const h = 62;
    const pts = valid.map((s) => {
      const px = ((s.distanceData - minD) / dSpan) * w;
      const py = h - 5 - (((s.z as number) - minZ) / zSpan) * (h - 10);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    });
    return { d: `M ${pts.join(' L ')}`, minZ, maxZ };
  }, [heatmapProfile]);

  const advancedSummary = `${colorbarDraft.colorSpace === 'oklab' ? 'Oklab' : 'CIELAB'}, ${nx} x ${ny} grid`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12px]">
        {/* Top Essentials */}
        <div className="space-y-3.5 pb-3.5">
          {/* Plain-English 1-Line Step Hint */}
          <p className="rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
            Drag across the colorbar, enter min and max values, then slice or grid the map.
          </p>

          {/* Drag Colorbar Strip Toggle */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--ink-primary)]">Colorbar range</span>
              <button
                type="button"
                onClick={() =>
                  setActiveTool(activeTool === 'colorbar' ? 'pan' : 'colorbar')
                }
                aria-pressed={activeTool === 'colorbar'}
                className={`rams-btn-sm inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[11.5px] font-medium transition-surface ${
                  activeTool === 'colorbar'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <Pipette className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Drag colorbar strip</span>
              </button>
            </div>

            {/* Z min / Z max pair */}
            <div className="grid grid-cols-2 gap-2 tabular-nums">
              <div className="space-y-1">
                <label htmlFor={`${uid}-zmin`} className="block text-[var(--ink-secondary)]">
                  Min value (Z min)
                </label>
                <input
                  id={`${uid}-zmin`}
                  type="number"
                  step="any"
                  value={colorbarDraft.zMin}
                  onChange={(e) => updateColorbarDraft({ zMin: Number(e.target.value) })}
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-zmax`} className="block text-[var(--ink-secondary)]">
                  Max value (Z max)
                </label>
                <input
                  id={`${uid}-zmax`}
                  type="number"
                  step="any"
                  value={colorbarDraft.zMax}
                  onChange={(e) => updateColorbarDraft({ zMax: Number(e.target.value) })}
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>

            {/* Live Rendered Colorbar LUT Gradient Strip */}
            {axis.colorbar && lutGradientCss && (
              <div className="space-y-1.5 rounded-[10px] bg-[var(--bg-subtle)] p-2.5 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-[var(--ink-primary)]">
                    {axis.colorbar.label}
                  </span>
                  <span
                    className={
                      axis.colorbar.isMonotonic
                        ? 'rams-badge rams-badge-verified'
                        : 'rams-badge rams-badge-warn'
                    }
                  >
                    {axis.colorbar.isMonotonic ? 'Monotonic' : 'Non-monotonic'}
                  </span>
                </div>
                <div
                  className="h-4 w-full rounded-[6px] border border-[var(--border-hairline)]"
                  style={{ background: lutGradientCss }}
                  aria-label="Sampled colorbar gradient"
                />
                <div className="flex justify-between text-[11px] text-[var(--ink-secondary)]">
                  <span>{axis.colorbar.zMin}</span>
                  <span>{axis.colorbar.zMax}</span>
                </div>
                {axis.colorbar.warnings.map((w, idx) => (
                  <div key={idx} className="text-[11px] text-[var(--status-warn)]">
                    {w}
                  </div>
                ))}
              </div>
            )}
          </div>

          <hr className="rams-divider" />

          {/* 1D Line Cut Profile + Mini Live Sparkline */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--ink-primary)]">1D slice profile</span>
              <button
                type="button"
                onClick={() =>
                  setActiveTool(activeTool === 'heatmap-line' ? 'pan' : 'heatmap-line')
                }
                aria-pressed={activeTool === 'heatmap-line'}
                className={`rams-btn-sm inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[11.5px] font-medium transition-surface ${
                  activeTool === 'heatmap-line'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <LineChart className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Draw 1D cut</span>
              </button>
            </div>

            {profileSvgPath && heatmapProfile ? (
              <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] p-2.5">
                <svg
                  viewBox="0 0 264 62"
                  className="h-16 w-full rounded-[6px] bg-[var(--bg-surface)]"
                  aria-label="1D heatmap intensity cut preview"
                >
                  <path
                    d={profileSvgPath.d}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <div className="flex items-center justify-between gap-2 tabular-nums">
                  <span className="text-[11px] text-[var(--ink-secondary)]">
                    {profileSvgPath.minZ.toPrecision(3)} to {profileSvgPath.maxZ.toPrecision(3)}
                  </span>
                  <button
                    type="button"
                    onClick={commitHeatmapProfileToDataset}
                    className="rams-btn-accent rams-btn-sm h-6 px-2.5 text-[11px]"
                  >
                    Save slice
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                Drag across the calibrated heatmap to sample a live 1D intensity profile.
              </p>
            )}
          </div>

          {/* Sampled 2D Grid Summary */}
          {heatmapGrid && (
            <div className="space-y-2 rounded-[10px] bg-[var(--bg-subtle)] p-2.5 tabular-nums">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-[var(--ink-primary)]">2D matrix grid</span>
                <span className="text-[var(--ink-secondary)]">
                  {heatmapGrid.nx} x {heatmapGrid.ny} ({heatmapGrid.outOfGamutCount} OOG)
                </span>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      'heatmap-matrix.csv',
                      exportHeatmapCsv(heatmapGrid, 'matrix'),
                    )
                  }
                  className="rams-btn-ghost rams-btn-sm flex-1 bg-[var(--bg-surface)]"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Matrix CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      'heatmap-long.csv',
                      exportHeatmapCsv(heatmapGrid, 'long'),
                    )
                  }
                  className="rams-btn-ghost rams-btn-sm flex-1 bg-[var(--bg-surface)]"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Long CSV</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Progressive Disclosure: Advanced LUT & Grid Settings */}
        <DisclosureSection
          title="Advanced LUT & grid settings"
          summary={advancedSummary}
          defaultOpen={false}
        >
          <div className="space-y-3 pt-1 tabular-nums">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-cbscale`} className="block text-[var(--ink-secondary)]">
                  Scale
                </label>
                <select
                  id={`${uid}-cbscale`}
                  value={colorbarDraft.scale}
                  onChange={(e) =>
                    updateColorbarDraft({ scale: e.target.value as ColorbarScaleType })
                  }
                  className="rams-select rams-select-sm w-full"
                >
                  <option value="linear">Linear</option>
                  <option value="log10">Log10</option>
                  <option value="symlog">SymLog</option>
                  <option value="twoSlope">Diverging two-slope</option>
                </select>
              </div>

              <div className="space-y-1">
                <span className="block text-[var(--ink-secondary)]">Color space</span>
                <SegmentedControl<'oklab' | 'lab76'>
                  size="sm"
                  variant="pill"
                  fullWidth
                  ariaLabel="Colorbar LUT color space"
                  value={colorbarDraft.colorSpace}
                  onChange={(v) => updateColorbarDraft({ colorSpace: v })}
                  options={[
                    { value: 'oklab', label: 'Oklab' },
                    { value: 'lab76', label: 'CIELAB' },
                  ]}
                />
              </div>
            </div>

            {colorbarDraft.scale === 'twoSlope' && (
              <div className="space-y-1">
                <label htmlFor={`${uid}-zcenter`} className="block text-[var(--ink-secondary)]">
                  Diverging center Z
                </label>
                <input
                  id={`${uid}-zcenter`}
                  type="number"
                  step="any"
                  value={colorbarDraft.zCenter ?? 0}
                  onChange={(e) => updateColorbarDraft({ zCenter: Number(e.target.value) })}
                  className="rams-input rams-input-sm"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-cblabel`} className="block text-[var(--ink-secondary)]">
                  Z quantity label
                </label>
                <input
                  id={`${uid}-cblabel`}
                  type="text"
                  value={colorbarDraft.label}
                  onChange={(e) => updateColorbarDraft({ label: e.target.value })}
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-linesamp`} className="block text-[var(--ink-secondary)]">
                  1D slice samples
                </label>
                <input
                  id={`${uid}-linesamp`}
                  type="number"
                  min={10}
                  max={600}
                  value={heatmapLineDraft.numSamples}
                  onChange={(e) =>
                    setHeatmapLineDraft({
                      numSamples: Math.max(10, Number(e.target.value) || 100),
                    })
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-swath`} className="block text-[var(--ink-secondary)]">
                  Swath width (px)
                </label>
                <input
                  id={`${uid}-swath`}
                  type="number"
                  min={2}
                  max={60}
                  value={colorbarDraft.swathWidthPx}
                  onChange={(e) =>
                    updateColorbarDraft({
                      swathWidthPx: Math.max(2, Number(e.target.value) || 8),
                    })
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-maxde`} className="block text-[var(--ink-secondary)]">
                  Gamut max dE
                </label>
                <input
                  id={`${uid}-maxde`}
                  type="number"
                  min={2}
                  max={80}
                  value={colorbarDraft.maxDeltaE}
                  onChange={(e) =>
                    updateColorbarDraft({
                      maxDeltaE: Math.max(2, Number(e.target.value) || 14),
                    })
                  }
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-nx`} className="block text-[var(--ink-secondary)]">
                  Grid columns (Nx)
                </label>
                <input
                  id={`${uid}-nx`}
                  type="number"
                  min={2}
                  max={400}
                  value={nx}
                  onChange={(e) => setNx(Math.max(2, Number(e.target.value) || 20))}
                  className="rams-input rams-input-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${uid}-ny`} className="block text-[var(--ink-secondary)]">
                  Grid rows (Ny)
                </label>
                <input
                  id={`${uid}-ny`}
                  type="number"
                  min={2}
                  max={400}
                  value={ny}
                  onChange={(e) => setNy(Math.max(2, Number(e.target.value) || 20))}
                  className="rams-input rams-input-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="any"
                aria-label="Heatmap grid X minimum"
                value={xMin}
                onChange={(e) => setXMin(Number(e.target.value))}
                placeholder="X min"
                className="rams-input rams-input-sm"
              />
              <input
                type="number"
                step="any"
                aria-label="Heatmap grid X maximum"
                value={xMax}
                onChange={(e) => setXMax(Number(e.target.value))}
                placeholder="X max"
                className="rams-input rams-input-sm"
              />
              <input
                type="number"
                step="any"
                aria-label="Heatmap grid Y minimum"
                value={yMin}
                onChange={(e) => setYMin(Number(e.target.value))}
                placeholder="Y min"
                className="rams-input rams-input-sm"
              />
              <input
                type="number"
                step="any"
                aria-label="Heatmap grid Y maximum"
                value={yMax}
                onChange={(e) => setYMax(Number(e.target.value))}
                placeholder="Y max"
                className="rams-input rams-input-sm"
              />
            </div>

            {heatmapGrid && (
              <div className="flex gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      'heatmap-matrix.csv',
                      exportHeatmapCsv(heatmapGrid, 'matrix'),
                    )
                  }
                  className="rams-btn-subtle rams-btn-sm flex-1"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Matrix CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      'heatmap-long.csv',
                      exportHeatmapCsv(heatmapGrid, 'long'),
                    )
                  }
                  className="rams-btn-subtle rams-btn-sm flex-1"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span>Long CSV</span>
                </button>
              </div>
            )}
          </div>
        </DisclosureSection>
      </div>

      {/* Sticky Quiet Footer */}
      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-hairline)] px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => void runCalibrateColorbar()}
          disabled={isCvBusy}
          className="rams-btn-subtle rams-btn-sm flex-1"
        >
          Calibrate colorbar
        </button>
        <button
          type="button"
          onClick={() => void runSampleHeatmapGrid(nx, ny, xMin, xMax, yMin, yMax)}
          disabled={isCvBusy || !axis.colorbar}
          className="rams-btn-primary rams-btn-sm flex-1"
        >
          Sample 2D grid
        </button>
      </div>
    </div>
  );
}
