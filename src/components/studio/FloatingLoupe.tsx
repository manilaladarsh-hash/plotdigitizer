import { LocateFixed, Pin, PinOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { pixelToData } from '../../core/calibration/index.ts';
import { lookupColorbarValue, rgbToLab } from '../../core/cv/index.ts';
import type { StudioTool } from '../../store/constants.ts';
import { getActiveAxis, useStudioStore } from '../../store/studioStore.ts';

const LOUPE_DOCKED_SIZE = 148;
const LOUPE_FOLLOW_SIZE = 140;
const FOLLOW_CARD_W = 156;
const FOLLOW_CARD_H = 192;

const PRECISION_TOOLS = new Set<StudioTool>([
  'calibrate',
  'manual-point',
  'colorbar',
  'error-bars',
  'measure',
  'guided-trace',
  'eyedropper',
  'heatmap-line',
]);

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function formatCleanInt(v: number): string {
  const rounded = Math.round(v);
  return String(rounded === 0 ? 0 : rounded);
}

function formatCleanTenth(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  return (rounded === 0 ? 0 : rounded).toFixed(1);
}

function getSnapIndicatorLabel(
  kind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none',
): string {
  if (kind === 'marker') return 'Snapped to dot';
  if (kind === 'crossing') return 'Snapped to crossing';
  if (kind === 'corner') return 'Snapped to corner';
  return 'Snapped to curve';
}

export function FloatingLoupe() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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

  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const imageVersion = useStudioStore((s) => s.imageVersion);
  const activeTool = useStudioStore((s) => s.activeTool);
  const cursorPx = useStudioStore((s) => s.cursorPx);
  const cursorRgb = useStudioStore((s) => s.cursorRgb);
  const cursorSnapPx = useStudioStore((s) => s.cursorSnapPx);
  const lastSnapKind = useStudioStore((s) => s.lastSnapKind);
  const magneticSnap = useStudioStore((s) => s.magneticSnap);
  const zoom = useStudioStore((s) => s.zoom);
  const panX = useStudioStore((s) => s.panX);
  const panY = useStudioStore((s) => s.panY);
  const loupeZoom = useStudioStore((s) => s.loupeZoom);
  const setLoupeZoom = useStudioStore((s) => s.setLoupeZoom);
  const loupePinned = useStudioStore((s) => s.loupePinned);
  const toggleLoupePinned = useStudioStore((s) => s.toggleLoupePinned);
  const loupeFollowCursor = useStudioStore((s) => s.loupeFollowCursor);
  const toggleLoupeFollowCursor = useStudioStore((s) => s.toggleLoupeFollowCursor);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const theme = useStudioStore((s) => s.theme);

  const isPrecisionHover =
    processedCanvas !== null &&
    cursorPx !== null &&
    PRECISION_TOOLS.has(activeTool);

  const cursorNearFigure =
    processedCanvas !== null &&
    cursorPx !== null &&
    cursorPx.px >= -48 &&
    cursorPx.py >= -48 &&
    cursorPx.px <= processedCanvas.width + 48 &&
    cursorPx.py <= processedCanvas.height + 48;

  const isFollowMode =
    !loupePinned &&
    loupeFollowCursor &&
    isPrecisionHover &&
    cursorNearFigure &&
    viewport.w > 768;

  const isVisible =
    processedCanvas !== null &&
    !dataSheetOpen &&
    (loupePinned ||
      (viewport.w > 768 &&
        isPrecisionHover &&
        (!loupeFollowCursor || cursorNearFigure)));

  const loupeSize = isFollowMode ? LOUPE_FOLLOW_SIZE : LOUPE_DOCKED_SIZE;

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const calibrated = useMemo(() => {
    if (!cursorPx) return null;
    const samplePt =
      activeTool === 'manual-point' && magneticSnap && cursorSnapPx
        ? cursorSnapPx
        : cursorPx;
    return pixelToData(activeAxis, samplePt.px, samplePt.py, axisSystems);
  }, [activeAxis, axisSystems, cursorPx, cursorSnapPx, activeTool, magneticSnap]);

  const zProbe = useMemo(() => {
    if (!cursorRgb || !activeAxis.colorbar) return null;
    return lookupColorbarValue(cursorRgb, activeAxis.colorbar);
  }, [cursorRgb, activeAxis.colorbar]);

  const labValue = useMemo(() => {
    if (!cursorRgb) return null;
    return rgbToLab(cursorRgb);
  }, [cursorRgb]);

  const isSnapLocked =
    activeTool === 'manual-point' &&
    magneticSnap &&
    cursorSnapPx !== null;

  const snapLabel = isSnapLocked ? getSnapIndicatorLabel(lastSnapKind) : null;

  useEffect(() => {
    if (!isVisible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    canvas.width = loupeSize * dpr;
    canvas.height = loupeSize * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === 'dark';
    const wellFill = isDark ? '#121316' : '#f3f4f6';
    const halo = isDark ? '#121316' : '#ffffff';
    const signalOrange = isDark ? '#ff5a36' : '#d93d1a';
    const signalSoft = isDark
      ? 'rgba(255, 90, 54, 0.25)'
      : 'rgba(217, 61, 26, 0.2)';

    ctx.fillStyle = wellFill;
    ctx.fillRect(0, 0, loupeSize, loupeSize);

    if (processedCanvas && cursorPx) {
      const sampleSpan = loupeSize / loupeZoom;
      const sx = cursorPx.px - sampleSpan / 2;
      const sy = cursorPx.py - sampleSpan / 2;

      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        processedCanvas,
        sx,
        sy,
        sampleSpan,
        sampleSpan,
        0,
        0,
        loupeSize,
        loupeSize,
      );

      // Subtle pixel grid when zoomed >= 8x
      if (loupeZoom >= 8) {
        ctx.strokeStyle = isDark
          ? 'rgba(243, 244, 246, 0.12)'
          : 'rgba(17, 18, 20, 0.10)';
        ctx.lineWidth = 0.5;
        const offsetX = ((-sx % 1) + 1) % 1;
        const offsetY = ((-sy % 1) + 1) % 1;
        ctx.beginPath();
        for (let x = offsetX * loupeZoom; x < loupeSize; x += loupeZoom) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, loupeSize);
        }
        for (let y = offsetY * loupeZoom; y < loupeSize; y += loupeZoom) {
          ctx.moveTo(0, y);
          ctx.lineTo(loupeSize, y);
        }
        ctx.stroke();
      }

      const mid = loupeSize / 2;

      // Magnetic snap locked target ring inside the loupe
      if (cursorSnapPx && activeTool === 'manual-point' && magneticSnap) {
        const snapX = (cursorSnapPx.px - sx) * loupeZoom;
        const snapY = (cursorSnapPx.py - sy) * loupeZoom;
        if (snapX >= -8 && snapX <= loupeSize + 8 && snapY >= -8 && snapY <= loupeSize + 8) {
          if (Math.hypot(snapX - mid, snapY - mid) > 2) {
            ctx.save();
            ctx.strokeStyle = signalOrange;
            ctx.lineWidth = 1;
            ctx.setLineDash([2.5, 2.5]);
            ctx.beginPath();
            ctx.moveTo(mid, mid);
            ctx.lineTo(snapX, snapY);
            ctx.stroke();
            ctx.restore();
          }

          ctx.fillStyle = signalSoft;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 9, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = halo;
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 7, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 7, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = signalOrange;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Braun Signal Orange precision hairline crosshair
      const gap = 5;
      const drawCross = (color: string, width: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(0, mid);
        ctx.lineTo(mid - gap, mid);
        ctx.moveTo(mid + gap, mid);
        ctx.lineTo(loupeSize, mid);
        ctx.moveTo(mid, 0);
        ctx.lineTo(mid, mid - gap);
        ctx.moveTo(mid, mid + gap);
        ctx.lineTo(mid, loupeSize);
        ctx.stroke();
      };

      drawCross(halo, 2.75);
      drawCross(signalOrange, 1.25);

      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1;
      ctx.strokeRect(mid - 3.5, mid - 3.5, 7, 7);
    } else {
      const tick = 9;
      const inset = 12;
      ctx.strokeStyle = isDark
        ? 'rgba(156, 163, 175, 0.36)'
        : 'rgba(90, 96, 107, 0.36)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(inset, inset + tick);
      ctx.lineTo(inset, inset);
      ctx.lineTo(inset + tick, inset);
      ctx.moveTo(loupeSize - inset - tick, inset);
      ctx.lineTo(loupeSize - inset, inset);
      ctx.lineTo(loupeSize - inset, inset + tick);
      ctx.moveTo(inset, loupeSize - inset - tick);
      ctx.lineTo(inset, loupeSize - inset);
      ctx.lineTo(inset + tick, loupeSize - inset);
      ctx.moveTo(loupeSize - inset - tick, loupeSize - inset);
      ctx.lineTo(loupeSize - inset, loupeSize - inset);
      ctx.lineTo(loupeSize - inset, loupeSize - inset - tick);
      ctx.stroke();

      ctx.fillStyle = isDark ? '#9ca3af' : '#5a606b';
      ctx.font = '500 11px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Hover figure', loupeSize / 2, loupeSize / 2);
    }
  }, [
    isVisible,
    loupeSize,
    processedCanvas,
    imageVersion,
    cursorPx,
    cursorSnapPx,
    activeTool,
    magneticSnap,
    loupeZoom,
    theme,
  ]);

  if (!isVisible) return null;

  // Cursor-Following Frosted Glass Magnifier (pointer-events: none so clicks pass right through)
  if (isFollowMode && cursorPx) {
    const pointerX = cursorPx.px * zoom + panX;
    const pointerY = cursorPx.py * zoom + panY;

    const cardHeight = FOLLOW_CARD_H + (zProbe ? 16 : 0);
    const leftLimit = 14;
    const rightLimit =
      inspectorOpen && viewport.w >= 1024 ? viewport.w - 346 : viewport.w - 14;
    const topLimit = viewport.w <= 960 ? 114 : 66;
    const bottomLimit = viewport.h - 122;

    const preferredLeft = pointerX + 28;
    const flippedLeft = pointerX - FOLLOW_CARD_W - 28;
    let left =
      preferredLeft + FOLLOW_CARD_W <= rightLimit
        ? preferredLeft
        : flippedLeft >= leftLimit
          ? flippedLeft
          : Math.max(leftLimit, Math.min(rightLimit - FOLLOW_CARD_W, preferredLeft));

    const preferredTop = pointerY - 160;
    const flippedTop = pointerY + 28;
    let top =
      preferredTop >= topLimit
        ? Math.min(preferredTop, Math.max(topLimit, bottomLimit - cardHeight))
        : flippedTop + cardHeight <= bottomLimit
          ? flippedTop
          : Math.max(topLimit, Math.min(bottomLimit - cardHeight, flippedTop));

    // Final safety guarantee: never overlap the click target under the pointer
    const coversPointerX = pointerX >= left - 18 && pointerX <= left + FOLLOW_CARD_W + 18;
    const coversPointerY = pointerY >= top - 18 && pointerY <= top + cardHeight + 18;
    if (coversPointerX && coversPointerY) {
      if (flippedLeft >= leftLimit) {
        left = flippedLeft;
      } else if (preferredLeft + FOLLOW_CARD_W <= rightLimit) {
        left = preferredLeft;
      } else if (flippedTop + cardHeight <= viewport.h - 72) {
        top = flippedTop;
      }
    }

    return (
      <aside
        aria-label="Floating precision loupe"
        className="studio-loupe-follow glass-island flex flex-col gap-1.5"
        style={{
          transform: `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`,
        }}
      >
        <div className="relative">
          <canvas
            ref={canvasRef}
            className="studio-loupe-canvas-follow mx-auto"
            aria-label="Magnified pixel reticle view"
          />
          {snapLabel && (
            <div className="studio-loupe-snap-pill">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
              />
              <span>{snapLabel}</span>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1 px-0.5 text-[11px] leading-tight tabular-nums">
          <div className="flex items-center justify-between gap-1.5">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-strong)]"
                style={{
                  backgroundColor: cursorRgb
                    ? `rgb(${cursorRgb.r}, ${cursorRgb.g}, ${cursorRgb.b})`
                    : 'transparent',
                }}
              />
              <span className="truncate font-medium text-[var(--ink-primary)]">
                {calibrated
                  ? calibrated.formatted
                  : `${formatCleanTenth(cursorPx.px)}, ${formatCleanTenth(cursorPx.py)} px`}
              </span>
            </span>
            <span className="shrink-0 text-[10px] font-medium text-[var(--ink-tertiary)]">
              {loupeZoom}x
            </span>
          </div>

          {zProbe && (
            <div className="flex items-center justify-between gap-1.5 font-medium text-[var(--accent)]">
              <span>Z</span>
              <span className="truncate">
                {zProbe.z !== null ? zProbe.z.toPrecision(4) : 'Out of gamut'}
              </span>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // Docked Corner Precision Loupe (bottom-left above Zoom pill)
  return (
    <aside
      aria-label="Floating precision loupe"
      className="studio-loupe-wrap glass-island flex flex-col gap-2"
    >
      {/* Compact zoom selector, follow toggle & pin header */}
      <div className="flex items-center justify-between gap-1">
        <div
          role="group"
          aria-label="Loupe magnification"
          className="inline-flex items-center gap-0.5 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-0.5"
        >
          {([4, 8, 16] as const).map((level) => {
            const active = loupeZoom === level;
            return (
              <button
                key={level}
                type="button"
                onClick={() => setLoupeZoom(level)}
                aria-pressed={active}
                className={`rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium tabular-nums transition-surface ${
                  active
                    ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-segment)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {level}x
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={toggleLoupeFollowCursor}
            aria-pressed={loupeFollowCursor && !loupePinned}
            aria-label={
              loupeFollowCursor && !loupePinned
                ? 'Dock loupe to bottom-left corner'
                : 'Follow cursor with magnifier'
            }
            title={
              loupeFollowCursor && !loupePinned
                ? 'Dock loupe to corner'
                : 'Follow cursor'
            }
            className={`rams-icon-btn h-6 w-6 ${
              loupeFollowCursor && !loupePinned ? 'is-active' : ''
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={toggleLoupePinned}
            aria-pressed={loupePinned}
            aria-label={loupePinned ? 'Unpin precision loupe' : 'Pin precision loupe'}
            title={loupePinned ? 'Unpin loupe' : 'Pin loupe open'}
            className={`rams-icon-btn h-6 w-6 ${loupePinned ? 'is-active' : ''}`}
          >
            {loupePinned ? (
              <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Pin className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Magnified reticle canvas */}
      <div className="relative">
        <canvas
          ref={canvasRef}
          className="studio-loupe-canvas mx-auto"
          aria-label="Magnified pixel reticle view"
        />
        {snapLabel && (
          <div className="studio-loupe-snap-pill">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
            />
            <span>{snapLabel}</span>
          </div>
        )}
      </div>

      {/* Crisp tabular-nums telemetry */}
      <div className="flex flex-col gap-1.5 text-[11px] leading-tight tabular-nums">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--ink-tertiary)]">Pixel</span>
          <span className="font-medium text-[var(--ink-primary)]">
            {cursorPx
              ? `${formatCleanTenth(cursorPx.px)}, ${formatCleanTenth(cursorPx.py)}`
              : 'Idle'}
          </span>
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--ink-tertiary)]">Data</span>
            <span className="truncate font-medium text-[var(--ink-primary)]">
              {calibrated
                ? calibrated.formatted
                : activeAxis.quality.isValid
                  ? 'Idle'
                  : 'Uncalibrated'}
            </span>
          </div>
          {zProbe && (
            <div className="flex items-center justify-between gap-2 font-medium text-[var(--accent)]">
              <span>Z</span>
              <span>
                {zProbe.z !== null ? zProbe.z.toPrecision(4) : 'Out of gamut'} (dE{' '}
                {zProbe.deltaE.toFixed(1)})
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-1.5">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-[4px] border border-[var(--border-strong)]"
              style={{
                backgroundColor: cursorRgb
                  ? `rgb(${cursorRgb.r}, ${cursorRgb.g}, ${cursorRgb.b})`
                  : 'transparent',
              }}
            />
            <span className="font-medium text-[var(--ink-primary)]">
              {cursorRgb ? rgbToHex(cursorRgb.r, cursorRgb.g, cursorRgb.b) : 'None'}
            </span>
          </span>
          {labValue && (
            <span className="text-[var(--ink-secondary)]">
              Lab {formatCleanInt(labValue.L)}, {formatCleanInt(labValue.a)},{' '}
              {formatCleanInt(labValue.b)}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
