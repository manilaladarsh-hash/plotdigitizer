import { useEffect, useMemo, useRef } from 'react';
import { pixelToData } from '../../core/calibration/index.ts';
import { lookupColorbarValue, rgbToLab } from '../../core/cv/index.ts';
import { getActiveAxis, useStudioStore } from '../../store/studioStore.ts';
import { SegmentedControl } from '../common/index.ts';

const LOUPE_SIZE = 148;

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

export function OpticalLoupe() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const imageVersion = useStudioStore((s) => s.imageVersion);
  const cursorPx = useStudioStore((s) => s.cursorPx);
  const cursorRgb = useStudioStore((s) => s.cursorRgb);
  const cursorSnapPx = useStudioStore((s) => s.cursorSnapPx);
  const loupeZoom = useStudioStore((s) => s.loupeZoom);
  const setLoupeZoom = useStudioStore((s) => s.setLoupeZoom);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const theme = useStudioStore((s) => s.theme);

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const calibrated = useMemo(() => {
    if (!cursorPx) return null;
    return pixelToData(activeAxis, cursorPx.px, cursorPx.py, axisSystems);
  }, [activeAxis, axisSystems, cursorPx]);

  const zProbe = useMemo(() => {
    if (!cursorRgb || !activeAxis.colorbar) return null;
    return lookupColorbarValue(cursorRgb, activeAxis.colorbar);
  }, [cursorRgb, activeAxis.colorbar]);

  const labValue = useMemo(() => {
    if (!cursorRgb) return null;
    return rgbToLab(cursorRgb);
  }, [cursorRgb]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    canvas.width = LOUPE_SIZE * dpr;
    canvas.height = LOUPE_SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = theme === 'dark';
    const wellFill = isDark ? '#141517' : '#f3f4f6';
    const halo = isDark ? '#121316' : '#ffffff';
    const needle = isDark ? '#ff5a36' : '#d93d1a';

    ctx.fillStyle = wellFill;
    ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);

    if (processedCanvas && cursorPx) {
      const sampleSpan = LOUPE_SIZE / loupeZoom;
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
        LOUPE_SIZE,
        LOUPE_SIZE,
      );

      if (loupeZoom >= 8) {
        ctx.strokeStyle = isDark
          ? 'rgba(243, 244, 246, 0.12)'
          : 'rgba(17, 18, 20, 0.10)';
        ctx.lineWidth = 0.5;
        const offsetX = ((-sx % 1) + 1) % 1;
        const offsetY = ((-sy % 1) + 1) % 1;
        ctx.beginPath();
        for (let x = offsetX * loupeZoom; x < LOUPE_SIZE; x += loupeZoom) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, LOUPE_SIZE);
        }
        for (let y = offsetY * loupeZoom; y < LOUPE_SIZE; y += loupeZoom) {
          ctx.moveTo(0, y);
          ctx.lineTo(LOUPE_SIZE, y);
        }
        ctx.stroke();
      }

      if (cursorSnapPx) {
        const snapX = (cursorSnapPx.px - sx) * loupeZoom;
        const snapY = (cursorSnapPx.py - sy) * loupeZoom;
        if (snapX >= 0 && snapX <= LOUPE_SIZE && snapY >= 0 && snapY <= LOUPE_SIZE) {
          ctx.strokeStyle = halo;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 6, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = needle;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(snapX, snapY, 6, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      const mid = LOUPE_SIZE / 2;
      const gap = 5;

      const drawLines = (color: string, width: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(0, mid);
        ctx.lineTo(mid - gap, mid);
        ctx.moveTo(mid + gap, mid);
        ctx.lineTo(LOUPE_SIZE, mid);
        ctx.moveTo(mid, 0);
        ctx.lineTo(mid, mid - gap);
        ctx.moveTo(mid, mid + gap);
        ctx.lineTo(mid, LOUPE_SIZE);
        ctx.stroke();
      };

      drawLines(halo, 2.75);
      drawLines(needle, 1.25);

      ctx.strokeStyle = needle;
      ctx.lineWidth = 1;
      ctx.strokeRect(mid - 3.5, mid - 3.5, 7, 7);
    } else {
      ctx.fillStyle = isDark ? '#9ca3af' : '#5a606b';
      ctx.font = '11px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        processedCanvas ? 'Hover figure to inspect' : 'Load figure to inspect',
        LOUPE_SIZE / 2,
        LOUPE_SIZE / 2,
      );
    }
  }, [processedCanvas, imageVersion, cursorPx, cursorSnapPx, loupeZoom, theme]);

  return (
    <section
      aria-label="Optical magnifier loupe"
      className="glass-island p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
          Loupe
        </span>
        <SegmentedControl
          size="sm"
          variant="pill"
          ariaLabel="Loupe magnification"
          value={String(loupeZoom)}
          onChange={(v) => setLoupeZoom(Number(v) as 4 | 8 | 16)}
          options={[
            { value: '4', label: '4x' },
            { value: '8', label: '8x' },
            { value: '16', label: '16x' },
          ]}
        />
      </div>

      <div className="flex items-start gap-3">
        <canvas
          ref={canvasRef}
          style={{ width: LOUPE_SIZE, height: LOUPE_SIZE }}
          className="shrink-0 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
          aria-label="Magnified pixel reticle view"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-2 text-[11.5px] tabular-nums">
          <div>
            <div className="text-[var(--ink-tertiary)]">Pixel</div>
            <div className="font-medium text-[var(--ink-primary)]">
              {cursorPx
                ? `${formatCleanTenth(cursorPx.px)}, ${formatCleanTenth(cursorPx.py)}`
                : 'Idle'}
            </div>
          </div>

          <div>
            <div className="text-[var(--ink-tertiary)]">Calibrated</div>
            <div className="break-words font-medium text-[var(--ink-primary)]">
              {calibrated
                ? calibrated.formatted
                : activeAxis.quality.isValid
                  ? 'Idle'
                  : 'Uncalibrated'}
            </div>
            {zProbe && (
              <div className="mt-0.5 font-medium text-[var(--accent)]">
                Z {zProbe.z !== null ? zProbe.z.toPrecision(4) : 'Out of gamut'} (dE{' '}
                {zProbe.deltaE.toFixed(1)})
              </div>
            )}
          </div>

          <div>
            <div className="text-[var(--ink-tertiary)]">Sample</div>
            <div className="mt-0.5 flex items-center gap-1.5">
              <span
                className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--border-strong)]"
                style={{
                  backgroundColor: cursorRgb
                    ? `rgb(${cursorRgb.r}, ${cursorRgb.g}, ${cursorRgb.b})`
                    : 'transparent',
                }}
              />
              <span className="truncate font-medium text-[var(--ink-primary)]">
                {cursorRgb ? rgbToHex(cursorRgb.r, cursorRgb.g, cursorRgb.b) : 'None'}
              </span>
            </div>
            {labValue && (
              <div className="mt-0.5 text-[var(--ink-secondary)]">
                Lab {formatCleanInt(labValue.L)}, {formatCleanInt(labValue.a)},{' '}
                {formatCleanInt(labValue.b)}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
