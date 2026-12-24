import { Check, Copy, Ruler, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MEASUREMENT_KIND_OPTIONS } from '../../../store/constants.ts';
import { useStudioStore } from '../../../store/studioStore.ts';
import type { MeasurementKind } from '../../../types/domain.ts';

export function MeasureTab() {
  const measureKind = useStudioStore((s) => s.measureKind);
  const setMeasureKind = useStudioStore((s) => s.setMeasureKind);
  const activeMeasureVertices = useStudioStore((s) => s.activeMeasureVertices);
  const finishMeasurement = useStudioStore((s) => s.finishMeasurement);
  const cancelMeasurement = useStudioStore((s) => s.cancelMeasurement);
  const measurements = useStudioStore((s) => s.project.measurements);
  const updateMeasurementLabel = useStudioStore((s) => s.updateMeasurementLabel);
  const deleteMeasurement = useStudioStore((s) => s.deleteMeasurement);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const showToast = useStudioStore((s) => s.showToast);

  const modeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const copyTimerRef = useRef<number | null>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleModeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % MEASUREMENT_KIND_OPTIONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex =
        (index - 1 + MEASUREMENT_KIND_OPTIONS.length) % MEASUREMENT_KIND_OPTIONS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = MEASUREMENT_KIND_OPTIONS.length - 1;
    }
    if (nextIndex !== -1) {
      event.preventDefault();
      const target = MEASUREMENT_KIND_OPTIONS[nextIndex];
      if (target) {
        setMeasureKind(target.value);
        setActiveTool('measure');
        modeRefs.current[nextIndex]?.focus();
      }
    }
  };

  const copyMeasurementsCsv = async () => {
    const header = 'label,kind,calibrated_value,unit,pixel_value,calibrated_perimeter';
    const rows = measurements.map((m) =>
      [
        `"${m.label.replace(/"/g, '""')}"`,
        m.kind,
        m.calibratedValue !== undefined ? m.calibratedValue.toPrecision(6) : '',
        m.unit,
        m.pixelValue.toFixed(2),
        m.calibratedPerimeter !== undefined ? m.calibratedPerimeter.toPrecision(6) : '',
      ].join(','),
    );
    try {
      await navigator.clipboard.writeText([header, ...rows].join('\n'));
      setCopiedCsv(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCsv(false), 1800);
      showToast('Copied measurements as CSV.', 'verified');
    } catch {
      showToast('Clipboard write unavailable.', 'warn');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 text-[12px]">
        {/* Measurement Mode Selector */}
        <div className="space-y-2.5 pb-3.5">
          <span className="block font-medium text-[var(--ink-primary)]">
            Measurement type
          </span>
          <div
            role="radiogroup"
            aria-label="Geometric measurement mode"
            className="flex w-full items-stretch gap-0.5 rounded-[8px] bg-[var(--bg-subtle)] p-0.5"
          >
            {MEASUREMENT_KIND_OPTIONS.map((opt, index) => {
              const checked = measureKind === opt.value;
              return (
                <button
                  key={opt.value}
                  ref={(el) => {
                    modeRefs.current[index] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => {
                    setMeasureKind(opt.value as MeasurementKind);
                    setActiveTool('measure');
                  }}
                  onKeyDown={(e) => handleModeKeyDown(e, index)}
                  className={`flex flex-auto cursor-pointer items-center justify-center rounded-[6px] px-1.5 py-1 text-[11px] leading-tight whitespace-nowrap transition-interactive select-none ${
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
          <p className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
            {measureKind === 'distance' &&
              'Click two points on the figure to measure calibrated distance.'}
            {measureKind === 'polyline' &&
              'Click points along a path, then double-click or press Finish.'}
            {measureKind === 'angle' &&
              'Click three points (start, corner vertex, end) to measure the interior angle.'}
            {measureKind === 'area' &&
              'Click around a shape to measure its enclosed area and perimeter.'}
            {measureKind === 'circle' &&
              'Click the circle center then a point on its edge for radius and area.'}
          </p>

          {activeMeasureVertices.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-[10px] bg-[var(--accent-soft)] px-3 py-2 tabular-nums">
              <span className="font-medium text-[var(--ink-primary)]">
                {activeMeasureVertices.length} points placed
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={finishMeasurement}
                  className="rams-btn-accent rams-btn-sm h-6 px-2.5 text-[11px]"
                >
                  Finish
                </button>
                <button
                  type="button"
                  onClick={cancelMeasurement}
                  className="rams-btn-ghost rams-btn-sm h-6 px-2 text-[11px] text-[var(--ink-secondary)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        <hr className="rams-divider" />

        {/* Recorded Measurements List */}
        <div className="space-y-2 pt-3">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--ink-primary)]">Recorded</span>
            <span className="rams-badge">{measurements.length}</span>
          </div>

          {measurements.length === 0 ? (
            <div className="rounded-[10px] bg-[var(--bg-subtle)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              Click two points on the figure to measure distance, angle, or area.
            </div>
          ) : (
            <div className="space-y-1.5">
              {measurements.map((m) => (
                <div
                  key={m.id}
                  className="space-y-1 rounded-[10px] px-2.5 py-2 tabular-nums transition-surface hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <input
                      type="text"
                      aria-label={`Measurement label for ${m.label}`}
                      value={m.label}
                      onChange={(e) => updateMeasurementLabel(m.id, e.target.value)}
                      className="h-6 min-w-0 flex-1 rounded-[6px] border border-transparent bg-transparent px-1 font-medium text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)] focus:outline-none"
                    />
                    <span className="rams-badge text-[10.5px]">{m.kind}</span>
                    <button
                      type="button"
                      onClick={() => deleteMeasurement(m.id)}
                      aria-label={`Delete measurement ${m.label}`}
                      className="rams-icon-btn h-6 w-6 text-[var(--ink-secondary)] hover:text-[var(--status-error)]"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex items-baseline justify-between px-1">
                    <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                      {m.calibratedValue !== undefined
                        ? `${m.calibratedValue.toPrecision(5)} ${m.unit}`
                        : `${m.pixelValue.toFixed(2)} px`}
                    </span>
                    <span className="text-[11px] text-[var(--ink-secondary)]">
                      {m.pixelValue.toFixed(1)} px
                    </span>
                  </div>
                  {m.calibratedPerimeter !== undefined && (
                    <div className="px-1 text-[11px] text-[var(--ink-secondary)]">
                      Perimeter: {m.calibratedPerimeter.toPrecision(4)} {m.unit}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Sticky Quiet Footer */}
      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-hairline)] px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setActiveTool('measure')}
          className="rams-btn-primary rams-btn-sm flex-1"
        >
          <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Measure on figure</span>
        </button>
        <button
          type="button"
          onClick={() => void copyMeasurementsCsv()}
          disabled={measurements.length === 0}
          className={`rams-btn-subtle rams-btn-sm px-3 ${
            copiedCsv ? 'bg-[var(--status-verified-bg)] text-[var(--status-verified)]' : ''
          }`}
        >
          {copiedCsv ? (
            <Check className="h-3 w-3 text-[var(--status-verified)]" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{copiedCsv ? 'Copied' : 'Copy CSV'}</span>
        </button>
      </div>
    </div>
  );
}
