import { Check, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { parseTabularCsvText } from '../../../core/analysis/index.ts';
import { getActiveAxis, useStudioStore } from '../../../store/studioStore.ts';

function formatPreviewVal(v: number): string {
  if (!Number.isFinite(v)) return '--';
  if (Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3) return v.toExponential(2);
  return Number(v.toPrecision(4)).toString();
}

export function ImportDataModal() {
  const closeModal = useStudioStore((s) => s.closeModal);
  const createDerivedSeries = useStudioStore((s) => s.createDerivedSeries);
  const showToast = useStudioStore((s) => s.showToast);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);

  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [seriesName, setSeriesName] = useState('Reference data');
  const [rawText, setRawText] = useState('');
  const [nameEdited, setNameEdited] = useState(false);

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const parsed = useMemo(() => parseTabularCsvText(rawText), [rawText]);

  const xRange = useMemo(() => {
    if (parsed.rows.length === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    for (const r of parsed.rows) {
      if (r.x < min) min = r.x;
      if (r.x > max) max = r.x;
    }
    return { min, max };
  }, [parsed.rows]);

  const handleLoadFile = async (file: File) => {
    try {
      const text = await file.text();
      setRawText(text);
      if (!nameEdited) {
        const clean = file.name.replace(/\.[^/.]+$/, '').trim();
        if (clean) setSeriesName(clean);
      }
    } catch {
      showToast('Could not read the selected CSV/TSV file.', 'error');
    }
  };

  const handleImport = () => {
    if (parsed.rows.length === 0) {
      showToast('Paste or load at least one valid X, Y row first.', 'warn');
      return;
    }
    const finalName = seriesName.trim() || parsed.yLabel || 'Reference data';
    const count = createDerivedSeries(
      finalName,
      parsed.rows.map((r) => ({
        x: r.x,
        y: r.y,
        yErrPlus: r.yErr,
        yErrMinus: r.yErr,
        xErrPlus: r.xErr,
        xErrMinus: r.xErr,
      })),
      {
        origin: 'imported',
        historyLabel: `Overlay CSV (${finalName})`,
      },
    );
    closeModal();
    if (!activeAxis.quality.isValid) {
      setDataSheetOpen(true);
      showToast(
        `Imported ${count} rows into "${finalName}". Calibrate axes to project points onto the figure.`,
        'info',
      );
    } else {
      showToast(
        `Overlaid ${count} rows from "${finalName}" directly onto the calibrated figure.`,
        'verified',
      );
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      className="fixed inset-0 z-[50] flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-[6px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Overlay CSV or pasted data
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
              Paste columns from Excel, Origin, or Python to plot your own data directly on top of the calibrated figure.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close import CSV dialog"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4 text-[12px]">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[180px] flex-1 space-y-1">
              <label htmlFor={`${uid}-name`} className="block font-medium text-[var(--ink-secondary)]">
                Series name
              </label>
              <input
                id={`${uid}-name`}
                type="text"
                value={seriesName}
                onChange={(e) => {
                  setNameEdited(true);
                  setSeriesName(e.target.value);
                }}
                placeholder="e.g. LBCO experimental"
                className="rams-input rams-input-sm w-full"
              />
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rams-btn-subtle rams-btn-sm"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Load .csv / .tsv file</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,.dat"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleLoadFile(file);
                e.target.value = '';
              }}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${uid}-paste`} className="font-medium text-[var(--ink-secondary)]">
                Columns: X, Y [, ±Y error [, ±X error]]
              </label>
              <span className="text-[11px] text-[var(--ink-tertiary)]">
                Tab, comma, semicolon, or space separated
              </span>
            </div>
            <textarea
              id={`${uid}-paste`}
              rows={7}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={`x, y, y_err\n0.16, 13.24, 0.004\n0.19, 13.31, 0.005\n0.22, 13.34, 0.004`}
              className="font-code w-full resize-y rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 text-[12px] leading-relaxed text-[var(--ink-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Live Parsed Summary */}
          <div className="rounded-[10px] bg-[var(--bg-subtle)] px-3.5 py-2.5 tabular-nums">
            {parsed.rows.length === 0 ? (
              <div className="flex items-center gap-2 text-[var(--ink-secondary)]">
                <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Paste numeric X, Y rows above to preview how they map onto {activeAxis.name}.</span>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rams-badge rams-badge-verified">
                    {parsed.rows.length} {parsed.rows.length === 1 ? 'row' : 'rows'} parsed
                  </span>
                  {xRange && (
                    <span className="rams-badge">
                      X: {formatPreviewVal(xRange.min)} to {formatPreviewVal(xRange.max)}
                    </span>
                  )}
                  {parsed.hasYErr && <span className="rams-badge">±Y error bars</span>}
                  {parsed.hasXErr && <span className="rams-badge">±X error bars</span>}
                  {!activeAxis.quality.isValid && (
                    <span className="rams-badge text-[var(--status-warn)]">
                      Axes not calibrated yet
                    </span>
                  )}
                </div>

                <div className="overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                  <table className="w-full border-collapse text-right text-[11px]">
                    <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 text-[var(--ink-secondary)]">
                      <tr>
                        <th className="px-2.5 py-1 font-medium">{parsed.xLabel || 'X'}</th>
                        <th className="px-2.5 py-1 font-medium">{parsed.yLabel || 'Y'}</th>
                        {parsed.hasYErr && <th className="px-2.5 py-1 font-medium">±Y</th>}
                        {parsed.hasXErr && <th className="px-2.5 py-1 font-medium">±X</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)]">
                      {parsed.rows.slice(0, 4).map((r, idx) => (
                        <tr key={idx}>
                          <td className="px-2.5 py-1 text-[var(--ink-primary)]">{formatPreviewVal(r.x)}</td>
                          <td className="px-2.5 py-1 text-[var(--ink-primary)]">{formatPreviewVal(r.y)}</td>
                          {parsed.hasYErr && (
                            <td className="px-2.5 py-1 text-[var(--ink-secondary)]">
                              {r.yErr !== undefined ? formatPreviewVal(r.yErr) : '--'}
                            </td>
                          )}
                          {parsed.hasXErr && (
                            <td className="px-2.5 py-1 text-[var(--ink-secondary)]">
                              {r.xErr !== undefined ? formatPreviewVal(r.xErr) : '--'}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-hairline)] px-6 py-3.5">
          <button
            type="button"
            onClick={closeModal}
            className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={parsed.rows.length === 0}
            onClick={handleImport}
            className="rams-btn-primary rams-btn-sm px-4"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Overlay on figure ({parsed.rows.length})</span>
          </button>
        </div>
      </div>
    </div>
  );
}
