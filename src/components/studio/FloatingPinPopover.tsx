import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Trash2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { parseAxisInput } from '../../core/calibration/index.ts';
import { getPinShortLabel, getPlotTypeMeta } from '../../store/constants.ts';
import { getActiveAxis, useStudioStore } from '../../store/studioStore.ts';
import type { CalibrationPin } from '../../types/domain.ts';

const POPOVER_W = 264;
const POPOVER_H = 224;

function getPinHumanTitle(pin: CalibrationPin, index: number): string {
  switch (pin.role) {
    case 'x1':
      return 'Left X axis (X1)';
    case 'x2':
      return 'Right X axis (X2)';
    case 'y1':
      return 'Bottom Y axis (Y1)';
    case 'y2':
      return 'Top Y axis (Y2)';
    case 'corner': {
      const labels = [
        'Corner 1 (Bottom-Left)',
        'Corner 2 (Bottom-Right)',
        'Corner 3 (Top-Right)',
        'Corner 4 (Top-Left)',
      ];
      return labels[index] ?? `Corner ${index + 1}`;
    }
    case 'barBase':
      return 'Bar baseline';
    case 'barTop':
      return 'Bar top reference';
    case 'polarOrigin':
      return 'Polar center';
    case 'polarP1':
      return 'Polar reference 1 (P1)';
    case 'polarP2':
      return 'Polar reference 2 (P2)';
    case 'ternaryA':
      return 'Ternary vertex A (100%)';
    case 'ternaryB':
      return 'Ternary vertex B (100%)';
    case 'ternaryC':
      return 'Ternary vertex C (100%)';
    case 'mapA':
      return 'Scale bar start (S1)';
    case 'mapB':
      return 'Scale bar end (S2)';
    case 'pieCenter':
      return 'Pie chart center';
    case 'pieStart':
      return 'Pie start angle (0 deg)';
    case 'radarCenter':
      return 'Radar chart center';
    case 'radarTip':
      return 'Radar spoke 1 tip';
    case 'circularPen0':
      return 'Pen arc inner (0)';
    case 'circularPen1':
      return 'Pen arc middle (1)';
    case 'circularPen2':
      return 'Pen arc outer (2)';
    case 'circularRim1':
      return 'Outer rim point 1';
    case 'circularRim2':
      return 'Outer rim point 2';
  }
}

function pinUsesX(pin: CalibrationPin): boolean {
  return (
    pin.role === 'x1' ||
    pin.role === 'x2' ||
    pin.role === 'corner' ||
    pin.role === 'polarP1' ||
    pin.role === 'polarP2'
  );
}

function pinUsesY(pin: CalibrationPin): boolean {
  return (
    pin.role === 'y1' ||
    pin.role === 'y2' ||
    pin.role === 'corner' ||
    pin.role === 'barBase' ||
    pin.role === 'barTop' ||
    pin.role === 'polarP1' ||
    pin.role === 'polarP2'
  );
}

function formatPinRaw(val: number | undefined, raw: string | undefined): string {
  if (raw !== undefined) return raw;
  if (val !== undefined && Number.isFinite(val)) return String(val);
  return '';
}

export function FloatingPinPopover() {
  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const selectedPinId = useStudioStore((s) => s.selectedPinId);
  const setSelectedPinId = useStudioStore((s) => s.setSelectedPinId);
  const zoom = useStudioStore((s) => s.zoom);
  const panX = useStudioStore((s) => s.panX);
  const panY = useStudioStore((s) => s.panY);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const updateCalibrationPinValues = useStudioStore((s) => s.updateCalibrationPinValues);
  const moveCalibrationPin = useStudioStore((s) => s.moveCalibrationPin);
  const removeCalibrationPin = useStudioStore((s) => s.removeCalibrationPin);
  const updateAxisSystem = useStudioStore((s) => s.updateAxisSystem);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const setInspectorOpen = useStudioStore((s) => s.setInspectorOpen);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);

  const uid = useId();
  const primaryInputRef = useRef<HTMLInputElement | null>(null);
  const secondaryInputRef = useRef<HTMLInputElement | null>(null);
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

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const pinIndex = useMemo(
    () =>
      selectedPinId
        ? activeAxis.pins.findIndex((p) => p.id === selectedPinId)
        : -1,
    [activeAxis.pins, selectedPinId],
  );

  const pin = pinIndex >= 0 ? activeAxis.pins[pinIndex] ?? null : null;

  const [draftX, setDraftX] = useState('');
  const [draftY, setDraftY] = useState('');

  // Reset drafts and focus input cleanly whenever the selected pin changes
  useEffect(() => {
    if (!pin) return;
    setDraftX(formatPinRaw(pin.valX, pin.rawInputX));
    setDraftY(formatPinRaw(pin.valY, pin.rawInputY));
    const frame = window.requestAnimationFrame(() => {
      primaryInputRef.current?.focus();
      primaryInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pin?.id]);

  if (!processedCanvas || !pin || dataSheetOpen) return null;

  const hasX = pinUsesX(pin);
  const hasY = pinUsesY(pin);
  const isMapPin = pin.role === 'mapA' || pin.role === 'mapB';
  const isXyLike = activeAxis.plotType === 'xy' || activeAxis.plotType === 'heatmap';
  const shortLabel = getPinShortLabel(pin, pinIndex);
  const humanTitle = getPinHumanTitle(pin, pinIndex);

  const plotMeta = getPlotTypeMeta(activeAxis.plotType);
  const requiredPins =
    activeAxis.sharedXAxisId && activeAxis.plotType === 'xy'
      ? 2
      : plotMeta.minPins;
  const hasNextPin = pinIndex + 1 < activeAxis.pins.length;
  const isLastCalibrationPin =
    !hasNextPin && requiredPins > 0 && activeAxis.pins.length >= requiredPins;

  const xLabel =
    activeAxis.plotType === 'polar'
      ? 'Radius (r)'
      : activeAxis.xScale.label || 'X value';
  const yLabel =
    activeAxis.plotType === 'polar'
      ? `Angle (${activeAxis.polarAngleUnit ?? 'deg'})`
      : activeAxis.yScale.label || 'Y value';

  const commitField = (field: 'x' | 'y', raw: string) => {
    const scaleCfg = field === 'x' ? activeAxis.xScale : activeAxis.yScale;
    const trimmed = raw.trim();
    const parsed =
      trimmed.length === 0
        ? null
        : isXyLike
          ? parseAxisInput(trimmed, scaleCfg)
          : Number.isFinite(Number(trimmed))
            ? Number(trimmed)
            : null;

    if (field === 'x') {
      const nextVal = parsed ?? undefined;
      if (pin.rawInputX === raw && pin.valX === nextVal) return;
      updateCalibrationPinValues(pin.id, {
        rawInputX: raw,
        valX: nextVal,
      });
    } else {
      const nextVal = parsed ?? undefined;
      if (pin.rawInputY === raw && pin.valY === nextVal) return;
      updateCalibrationPinValues(pin.id, {
        rawInputY: raw,
        valY: nextVal,
      });
    }
  };

  const commitAndAdvance = () => {
    if (hasX) commitField('x', draftX);
    if (hasY) commitField('y', draftY);
    const nextPin = activeAxis.pins[pinIndex + 1];
    if (nextPin) {
      setSelectedPinId(nextPin.id);
    } else if (isLastCalibrationPin) {
      const solved = getActiveAxis(useStudioStore.getState());
      if (isXyLike && !solved.quality.isValid) {
        const missing = solved.pins.find((p) =>
          (pinUsesX(p) && p.valX === undefined) || (pinUsesY(p) && p.valY === undefined),
        );
        setSelectedPinId(missing?.id ?? pin.id);
        useStudioStore.getState().showToast('Check the axis values before extracting.', 'warn');
        return;
      }
      setSelectedPinId(null);
      setActiveInspectorTab(
        activeAxis.plotType === 'heatmap' ? 'heatmap' : 'extract',
      );
      setActiveTool('pan');
      if (viewport.w >= 1024) {
        setInspectorOpen(true);
      }
    } else {
      setSelectedPinId(null);
    }
  };

  const onInputKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    field: 'x' | 'y' | 'map',
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (field === 'x' && hasY && secondaryInputRef.current) {
        secondaryInputRef.current.focus();
        secondaryInputRef.current.select();
        return;
      }
      commitAndAdvance();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSelectedPinId(null);
    }
  };

  // Compute pin screen coordinates and clamp popover gracefully inside safe canvas area
  const sx = pin.px * zoom + panX;
  const sy = pin.py * zoom + panY;

  const rightBound =
    inspectorOpen && viewport.w >= 1024 ? viewport.w - 344 : viewport.w - 16;
  const minLeft = 16;
  const maxLeft = Math.max(minLeft, rightBound - POPOVER_W);

  const preferRight = sx + 22 + POPOVER_W <= rightBound;
  const rawLeft = preferRight ? sx + 22 : sx - POPOVER_W - 22;
  const clampedLeft = Math.max(minLeft, Math.min(maxLeft, rawLeft));

  const minTop = viewport.w <= 960 ? 112 : 68;
  const bottomClearance = viewport.w <= 768 ? 118 : 78;
  const maxTop = Math.max(minTop, viewport.h - POPOVER_H - bottomClearance);
  const clampedTop = Math.max(minTop, Math.min(maxTop, sy - 38));

  const nudge = (dx: number, dy: number) => {
    moveCalibrationPin(pin.id, pin.px + dx, pin.py + dy, true);
  };

  return (
    <div
      role="dialog"
      aria-label={`Edit calibration pin ${shortLabel}`}
      className="studio-pin-popover glass-popover flex flex-col gap-2.5"
      style={{ left: Math.round(clampedLeft), top: Math.round(clampedTop) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Header: Plain human pin title + pixel coordinates + actions */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            <span className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
              {humanTitle}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums text-[var(--ink-tertiary)]">
            {Math.round(pin.px)}, {Math.round(pin.py)} px
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => removeCalibrationPin(pin.id)}
            aria-label={`Remove pin ${shortLabel}`}
            title="Remove pin (Del)"
            className="rams-icon-btn h-6 w-6 text-[var(--ink-secondary)] hover:text-[var(--status-error)]"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setSelectedPinId(null)}
            aria-label="Close pin editor"
            title="Close (Esc)"
            className="rams-icon-btn h-6 w-6"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Inline numeric coordinate inputs */}
      {(hasX || hasY) && (
        <div className="flex flex-col gap-1.5">
          <div className={`grid gap-2 ${hasX && hasY ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {hasX && (
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={`${uid}-x`}
                  className="truncate text-[11px] font-medium text-[var(--ink-secondary)]"
                >
                  {xLabel}
                </label>
                <input
                  ref={primaryInputRef}
                  id={`${uid}-x`}
                  type="text"
                  inputMode="decimal"
                  value={draftX}
                  onChange={(e) => {
                    setDraftX(e.target.value);
                    commitField('x', e.target.value);
                  }}
                  onKeyDown={(e) => onInputKeyDown(e, 'x')}
                  placeholder={activeAxis.xScale.type === 'date' ? '2025-01-01' : '0'}
                  className="rams-input rams-input-sm"
                />
              </div>
            )}

            {hasY && (
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={`${uid}-y`}
                  className="truncate text-[11px] font-medium text-[var(--ink-secondary)]"
                >
                  {yLabel}
                </label>
                <input
                  ref={hasX ? secondaryInputRef : primaryInputRef}
                  id={`${uid}-y`}
                  type="text"
                  inputMode="decimal"
                  value={draftY}
                  onChange={(e) => {
                    setDraftY(e.target.value);
                    commitField('y', e.target.value);
                  }}
                  onKeyDown={(e) => onInputKeyDown(e, 'y')}
                  placeholder={activeAxis.yScale.type === 'date' ? '2025-01-01' : '0'}
                  className="rams-input rams-input-sm"
                />
              </div>
            )}
          </div>
          <span className="text-[10.5px] text-[var(--ink-tertiary)]">
            {hasNextPin
              ? 'Press Enter to advance'
              : isLastCalibrationPin
                ? 'Press Enter to finish and extract'
                : 'Press Enter to save value'}
          </span>
        </div>
      )}

      {isMapPin && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${uid}-maplen`}
            className="text-[11px] font-medium text-[var(--ink-secondary)]"
          >
            Scale bar length ({activeAxis.mapUnit || 'units'})
          </label>
          <input
            ref={primaryInputRef}
            id={`${uid}-maplen`}
            type="number"
            step="any"
            value={activeAxis.mapScaleLength ?? 100}
            onChange={(e) =>
              updateAxisSystem(activeAxis.id, (ax) => ({
                ...ax,
                mapScaleLength: Number(e.target.value) || 1,
              }))
            }
            onKeyDown={(e) => onInputKeyDown(e, 'map')}
            className="rams-input rams-input-sm"
          />
          <span className="text-[10.5px] text-[var(--ink-tertiary)]">
            Press Enter to advance
          </span>
        </div>
      )}

      {!hasX && !hasY && !isMapPin && (
        <p className="m-0 text-[11px] leading-snug text-[var(--ink-secondary)]">
          Position reference pin precisely with drag or 1 px nudge controls.
        </p>
      )}

      {/* 1px precision nudge pad + Enter advance CTA */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
        <div
          role="group"
          aria-label="Nudge pin by 1 pixel"
          className="inline-flex items-center gap-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-0.5"
        >
          <button
            type="button"
            onClick={() => nudge(-1, 0)}
            aria-label="Nudge pin left 1 pixel"
            title="Left 1 px"
            className="rams-icon-btn h-6 w-6"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => nudge(0, -1)}
            aria-label="Nudge pin up 1 pixel"
            title="Up 1 px"
            className="rams-icon-btn h-6 w-6"
          >
            <ArrowUp className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => nudge(0, 1)}
            aria-label="Nudge pin down 1 pixel"
            title="Down 1 px"
            className="rams-icon-btn h-6 w-6"
          >
            <ArrowDown className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => nudge(1, 0)}
            aria-label="Nudge pin right 1 pixel"
            title="Right 1 px"
            className="rams-icon-btn h-6 w-6"
          >
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={commitAndAdvance}
          className={
            isLastCalibrationPin
              ? 'rams-btn-accent rams-btn-sm'
              : 'rams-btn-primary rams-btn-sm'
          }
        >
          <Check className="h-3 w-3" aria-hidden="true" />
          <span>
            {hasNextPin
              ? 'Next'
              : isLastCalibrationPin
                ? 'Finish & extract'
                : 'Done'}
          </span>
        </button>
      </div>
    </div>
  );
}
