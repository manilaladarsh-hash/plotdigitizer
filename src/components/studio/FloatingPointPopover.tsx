import { Trash2, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
} from 'react';
import { getActiveAxis, getActiveDataset, useStudioStore } from '../../store/studioStore.ts';

const POPOVER_W = 256;
const POPOVER_H = 198;

function formatEditableCoord(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e-4 && abs < 1e7) {
    return String(Number(v.toPrecision(6)));
  }
  return v.toExponential(4);
}

export function FloatingPointPopover() {
  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const selectedPointId = useStudioStore((s) => s.selectedPointId);
  const selectedPinId = useStudioStore((s) => s.selectedPinId);
  const setSelectedPointId = useStudioStore((s) => s.setSelectedPointId);
  const zoom = useStudioStore((s) => s.zoom);
  const panX = useStudioStore((s) => s.panX);
  const panY = useStudioStore((s) => s.panY);

  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);

  const updateDigitizedPointFields = useStudioStore(
    (s) => s.updateDigitizedPointFields,
  );
  const toggleExcludePoint = useStudioStore((s) => s.toggleExcludePoint);
  const deleteDigitizedPoint = useStudioStore((s) => s.deleteDigitizedPoint);

  const uid = useId();
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const activeDataset = useMemo(
    () =>
      datasets.find((d) => d.id === activeDatasetId) ??
      getActiveDataset(useStudioStore.getState()),
    [datasets, activeDatasetId],
  );

  const pointIndex = useMemo(
    () =>
      selectedPointId
        ? activeDataset.points.findIndex((p) => p.id === selectedPointId)
        : -1,
    [activeDataset.points, selectedPointId],
  );

  const point = pointIndex >= 0 ? activeDataset.points[pointIndex] ?? null : null;

  const axis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeDataset.axisSystemId) ??
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeDataset.axisSystemId, activeAxisSystemId],
  );

  const [draftX, setDraftX] = useState('');
  const [draftY, setDraftY] = useState('');

  useEffect(() => {
    if (!point) return;
    setDraftX(formatEditableCoord(point.x));
    setDraftY(formatEditableCoord(point.y));
  }, [point?.id, point?.x, point?.y]);

  useEffect(() => {
    if (!point || dataSheetOpen || selectedPinId) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const state = useStudioStore.getState();
      if (state.commandPaletteOpen || state.activeModal !== null || state.quickGuideOpen) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setSelectedPointId(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [point, dataSheetOpen, selectedPinId, setSelectedPointId]);

  if (!processedCanvas || !point || dataSheetOpen || selectedPinId) return null;

  const xLabel =
    axis.plotType === 'polar'
      ? 'Radius (r)'
      : axis.xScale.label.trim() || 'X';
  const yLabel =
    axis.plotType === 'polar'
      ? `Angle (${axis.polarAngleUnit ?? 'deg'})`
      : axis.yScale.label.trim() || 'Y';

  const commitCoords = () => {
    const parsedX = Number(draftX.trim());
    const parsedY = Number(draftY.trim());
    const patch: { x?: number; y?: number } = {};
    if (Number.isFinite(parsedX) && Math.abs(parsedX - point.x) > 1e-12) {
      patch.x = parsedX;
    }
    if (Number.isFinite(parsedY) && Math.abs(parsedY - point.y) > 1e-12) {
      patch.y = parsedY;
    }
    if (patch.x !== undefined || patch.y !== undefined) {
      updateDigitizedPointFields(point.id, patch);
    } else {
      setDraftX(formatEditableCoord(point.x));
      setDraftY(formatEditableCoord(point.y));
    }
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitCoords();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSelectedPointId(null);
    }
  };

  const sx = point.px * zoom + panX;
  const sy = point.py * zoom + panY;

  const rightBound =
    inspectorOpen && viewport.w >= 1024 ? viewport.w - 344 : viewport.w - 16;
  const minLeft = 16;
  const maxLeft = Math.max(minLeft, rightBound - POPOVER_W);

  const preferRight = sx + 20 + POPOVER_W <= rightBound;
  const rawLeft = preferRight ? sx + 20 : sx - POPOVER_W - 20;
  const clampedLeft = Math.max(minLeft, Math.min(maxLeft, rawLeft));

  const minTop = viewport.w <= 960 ? 112 : 68;
  const bottomClearance = viewport.w <= 768 ? 118 : 78;
  const maxTop = Math.max(minTop, viewport.h - POPOVER_H - bottomClearance);
  const clampedTop = Math.max(minTop, Math.min(maxTop, sy - 36));

  return (
    <div
      role="dialog"
      aria-label={`Edit point ${pointIndex + 1} in ${activeDataset.name}`}
      className="studio-point-popover glass-popover flex flex-col gap-2.5"
      style={{ left: Math.round(clampedLeft), top: Math.round(clampedTop) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Header: series color dot + point index + close */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: activeDataset.color }}
          />
          <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)] tabular-nums">
            Point #{pointIndex + 1}
          </span>
          {point.excluded && (
            <span className="rams-badge rams-badge-warn">Excluded</span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setSelectedPointId(null)}
          aria-label="Close point editor"
          className="rams-icon-btn h-6 w-6"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Editable calibrated (x, y) fields */}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${uid}-x`}
            className="truncate text-[11px] font-medium text-[var(--ink-secondary)]"
          >
            {xLabel}
          </label>
          <input
            id={`${uid}-x`}
            type="text"
            inputMode="decimal"
            value={draftX}
            onChange={(e) => setDraftX(e.target.value)}
            onBlur={commitCoords}
            onKeyDown={onInputKeyDown}
            className="rams-input rams-input-sm"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${uid}-y`}
            className="truncate text-[11px] font-medium text-[var(--ink-secondary)]"
          >
            {yLabel}
          </label>
          <input
            id={`${uid}-y`}
            type="text"
            inputMode="decimal"
            value={draftY}
            onChange={(e) => setDraftY(e.target.value)}
            onBlur={commitCoords}
            onKeyDown={onInputKeyDown}
            className="rams-input rams-input-sm"
          />
        </div>
      </div>

      {/* Exclude from fit switch + Delete button */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
        <label
          htmlFor={`${uid}-exclude`}
          className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-[var(--ink-secondary)] select-none"
        >
          <input
            id={`${uid}-exclude`}
            type="checkbox"
            checked={point.excluded}
            onChange={() => toggleExcludePoint(point.id, 'Excluded from fit')}
            className="rams-switch"
          />
          <span>Exclude from fit</span>
        </label>

        <button
          type="button"
          onClick={() => deleteDigitizedPoint(point.id)}
          aria-label="Delete point"
          className="rams-btn-ghost rams-btn-sm h-7 px-2 text-[var(--status-error)] hover:bg-[var(--status-error-bg)]"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Delete</span>
        </button>
      </div>

      <div className="flex items-center justify-between text-[10.5px] text-[var(--ink-tertiary)]">
        <span>Drag or use arrow keys to nudge</span>
        <kbd className="rams-kbd">Del</kbd>
      </div>
    </div>
  );
}
