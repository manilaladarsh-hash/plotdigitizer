import {
  Crop,
  FlipHorizontal,
  FlipVertical,
  RotateCcw,
  RotateCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  applyImageEditsToCanvas,
  computeAutoContrastParams,
} from '../../../core/io/index.ts';
import { useCVActions } from '../../../hooks/useCVWorker.tsx';
import { DEFAULT_IMAGE_EDITS } from '../../../store/constants.ts';
import { useStudioStore } from '../../../store/studioStore.ts';
import type { ImageEditState, RectPx } from '../../../types/domain.ts';

export function ImageEditModal() {
  const imageEdits = useStudioStore((s) => s.project.imageEdits);
  const sourceImageElement = useStudioStore((s) => s.sourceImageElement);
  const updateImageEdits = useStudioStore((s) => s.updateImageEdits);
  const resetImageEdits = useStudioStore((s) => s.resetImageEdits);
  const closeModal = useStudioStore((s) => s.closeModal);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);

  const { runRemoveGrid } = useCVActions();

  const uid = useId();
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const [draft, setDraft] = useState<ImageEditState>(() => ({
    ...DEFAULT_IMAGE_EDITS,
    ...imageEdits,
  }));
  const [cropMode, setCropMode] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);

  const srcWidth = sourceImageElement?.naturalWidth || sourceImageElement?.width || 1;
  const srcHeight = sourceImageElement?.naturalHeight || sourceImageElement?.height || 1;

  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || !sourceImageElement) return;
    // When adjusting crop region, show the full uncropped image so the user can drag freely
    const previewEdits: ImageEditState = cropMode
      ? { ...draft, cropRect: undefined, rotationDeg: 0, flipH: false, flipV: false, fineRotationDeg: 0 }
      : draft;
    const rendered = applyImageEditsToCanvas(sourceImageElement, previewEdits);
    canvas.width = rendered.canvas.width;
    canvas.height = rendered.canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(rendered.canvas, 0, 0);

    if (cropMode && draft.cropRect && draft.cropRect.width > 2 && draft.cropRect.height > 2) {
      const { x, y, width, height } = draft.cropRect;
      ctx.save();
      ctx.fillStyle = 'rgba(17, 18, 20, 0.42)';
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.rect(x, y, width, height);
      ctx.fill('evenodd');

      ctx.strokeStyle = '#D93D1A';
      ctx.lineWidth = Math.max(1.5, Math.min(canvas.width, canvas.height) / 280);
      ctx.strokeRect(x, y, width, height);

      // Subtle rule-of-thirds guides
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = Math.max(1, ctx.lineWidth * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + width / 3, y);
      ctx.lineTo(x + width / 3, y + height);
      ctx.moveTo(x + (2 * width) / 3, y);
      ctx.lineTo(x + (2 * width) / 3, y + height);
      ctx.moveTo(x, y + height / 3);
      ctx.lineTo(x + width, y + height / 3);
      ctx.moveTo(x, y + (2 * height) / 3);
      ctx.lineTo(x + width, y + (2 * height) / 3);
      ctx.stroke();
      ctx.restore();
    }
  }, [sourceImageElement, draft, cropMode]);

  const toCanvasCoords = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = previewRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    return {
      x: Math.max(0, Math.min(canvas.width, Math.round(x))),
      y: Math.max(0, Math.min(canvas.height, Math.round(y))),
    };
  };

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!cropMode) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toCanvasCoords(e);
    setDragStart(pt);
    setDraft((prev) => ({
      ...prev,
      cropRect: { x: pt.x, y: pt.y, width: 1, height: 1 },
    }));
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!cropMode || !dragStart) return;
    const pt = toCanvasCoords(e);
    const x = Math.min(dragStart.x, pt.x);
    const y = Math.min(dragStart.y, pt.y);
    const width = Math.max(1, Math.abs(pt.x - dragStart.x));
    const height = Math.max(1, Math.abs(pt.y - dragStart.y));
    setDraft((prev) => ({
      ...prev,
      cropRect: { x, y, width, height },
    }));
  };

  const handleCanvasPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!cropMode || !dragStart) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragStart(null);
    setDraft((prev) => {
      if (prev.cropRect && (prev.cropRect.width < 16 || prev.cropRect.height < 16)) {
        return { ...prev, cropRect: undefined };
      }
      return prev;
    });
  };

  const handleAutoContrast = () => {
    if (!sourceImageElement) return;
    const rendered = applyImageEditsToCanvas(sourceImageElement, {
      ...DEFAULT_IMAGE_EDITS,
      cropRect: draft.cropRect,
      rotationDeg: draft.rotationDeg,
      flipH: draft.flipH,
      flipV: draft.flipV,
      fineRotationDeg: draft.fineRotationDeg,
    });
    const best = computeAutoContrastParams({
      data: rendered.imageData.data,
      width: rendered.imageData.width,
      height: rendered.imageData.height,
    });
    setDraft((prev) => ({
      ...prev,
      brightness: best.brightness,
      contrast: best.contrast,
    }));
  };

  const rotateBy = (delta: 90 | 270) => {
    setDraft((prev) => ({
      ...prev,
      rotationDeg: (((prev.rotationDeg + delta) % 360) as 0 | 90 | 180 | 270),
    }));
  };

  const fineAngle = draft.fineRotationDeg ?? 0;
  const fineAnglePct = ((fineAngle + 15) / 30) * 100;
  const brightPct = ((draft.brightness + 100) / 200) * 100;
  const contrastPct = ((draft.contrast + 100) / 200) * 100;
  const activeCrop: RectPx | undefined = draft.cropRect;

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
        className="glass-island-strong flex max-h-[88dvh] w-full max-w-4xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Adjust, crop &amp; straighten figure
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
              Non-destructive crop, deskew, and contrast tools keep your original figure intact with full Undo.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close image edits dialog"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-hairline)] overflow-hidden md:grid-cols-[1fr_284px] md:divide-x md:divide-y-0">
          <div className="relative flex min-h-0 flex-col items-center justify-center overflow-auto bg-[var(--bg-canvas)] p-5">
            {sourceImageElement ? (
              <>
                <canvas
                  ref={previewRef}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  className={`max-h-full max-w-full rounded-[10px] bg-[var(--bg-plate)] shadow-[var(--shadow-plate)] ${
                    cropMode ? 'cursor-crosshair touch-none' : ''
                  }`}
                  aria-label="Live preview of non-destructive image edits"
                />
                {cropMode && (
                  <div className="mt-2.5 rounded-full bg-[var(--bg-glass-strong)] px-3 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-island)]">
                    {activeCrop
                      ? `Crop: ${Math.round(activeCrop.width)} × ${Math.round(activeCrop.height)} px (drag to redraw)`
                      : 'Drag across the figure to select the crop area'}
                  </div>
                )}
              </>
            ) : (
              <p className="text-[13px] text-[var(--ink-secondary)]">
                Load a figure first to preview adjustments.
              </p>
            )}
          </div>

          <div className="studio-scroll min-h-0 space-y-4 overflow-y-auto p-5 text-[12px]">
            {/* Crop Region */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--ink-primary)]">Crop figure</span>
                {activeCrop && (
                  <span className="rams-badge tabular-nums">
                    {Math.round(activeCrop.width)}×{Math.round(activeCrop.height)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCropMode((v) => !v)}
                  aria-pressed={cropMode}
                  className={`rams-btn-sm flex-1 inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium transition-surface ${
                    cropMode
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <Crop className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{cropMode ? 'Preview crop' : activeCrop ? 'Adjust crop' : 'Draw crop box'}</span>
                </button>
                {activeCrop && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft((p) => ({ ...p, cropRect: undefined }));
                      setCropMode(false);
                    }}
                    className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
                  >
                    Clear
                  </button>
                )}
              </div>
              {activeCrop && (
                <p className="text-[11px] text-[var(--ink-secondary)] tabular-nums">
                  Origin ({Math.round(activeCrop.x)}, {Math.round(activeCrop.y)}) of {srcWidth}×{srcHeight} px
                </p>
              )}
            </div>

            <hr className="rams-divider" />

            {/* Orientation & Fine Straighten */}
            <div className="space-y-2.5">
              <span className="block font-medium text-[var(--ink-primary)]">
                Orientation &amp; straighten
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => rotateBy(270)}
                  className="rams-btn-subtle rams-btn-sm"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rotate -90°</span>
                </button>
                <button
                  type="button"
                  onClick={() => rotateBy(90)}
                  className="rams-btn-subtle rams-btn-sm"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rotate +90°</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, flipH: !p.flipH }))}
                  aria-pressed={draft.flipH}
                  className={`rams-btn-sm inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium transition-surface ${
                    draft.flipH
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <FlipHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Flip H</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, flipV: !p.flipV }))}
                  aria-pressed={draft.flipV}
                  className={`rams-btn-sm inline-flex items-center justify-center gap-1.5 rounded-[8px] font-medium transition-surface ${
                    draft.flipV
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <FlipVertical className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Flip V</span>
                </button>
              </div>

              <div className="space-y-1.5 pt-1 tabular-nums">
                <div className="flex items-center justify-between">
                  <label htmlFor={`${uid}-fine-rot`} className="text-[var(--ink-secondary)]">
                    Fine deskew angle
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="rams-badge font-semibold text-[var(--ink-primary)]">
                      {fineAngle > 0 ? `+${fineAngle.toFixed(1)}°` : `${fineAngle.toFixed(1)}°`}
                    </span>
                    {Math.abs(fineAngle) >= 0.05 && (
                      <button
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, fineRotationDeg: 0 }))}
                        className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <input
                  id={`${uid}-fine-rot`}
                  type="range"
                  min={-15}
                  max={15}
                  step={0.1}
                  value={fineAngle}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, fineRotationDeg: Number(e.target.value) }))
                  }
                  style={{ '--range-pct': `${fineAnglePct}%` } as CSSProperties}
                  className="rams-range"
                />
              </div>
            </div>

            <hr className="rams-divider" />

            {/* Tone Controls */}
            <div className="space-y-3 tabular-nums">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[var(--ink-primary)]">Tone &amp; contrast</span>
                <button
                  type="button"
                  disabled={!sourceImageElement}
                  onClick={handleAutoContrast}
                  className="rams-btn-subtle rams-btn-sm h-6 px-2 text-[11px]"
                >
                  <Sparkles className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                  <span>Auto-enhance</span>
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <label htmlFor={`${uid}-bright`} className="text-[var(--ink-secondary)]">
                    Brightness
                  </label>
                  <span className="rams-badge font-semibold text-[var(--ink-primary)]">
                    {draft.brightness}
                  </span>
                </div>
                <input
                  id={`${uid}-bright`}
                  type="range"
                  min={-100}
                  max={100}
                  value={draft.brightness}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, brightness: Number(e.target.value) }))
                  }
                  style={{ '--range-pct': `${brightPct}%` } as CSSProperties}
                  className="rams-range"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <label htmlFor={`${uid}-contrast`} className="text-[var(--ink-secondary)]">
                    Contrast
                  </label>
                  <span className="rams-badge font-semibold text-[var(--ink-primary)]">
                    {draft.contrast}
                  </span>
                </div>
                <input
                  id={`${uid}-contrast`}
                  type="range"
                  min={-100}
                  max={100}
                  value={draft.contrast}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, contrast: Number(e.target.value) }))
                  }
                  style={{ '--range-pct': `${contrastPct}%` } as CSSProperties}
                  className="rams-range"
                />
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-[var(--ink-primary)]">
                <span>Invert luminance</span>
                <input
                  type="checkbox"
                  checked={draft.invert}
                  onChange={(e) => setDraft((p) => ({ ...p, invert: e.target.checked }))}
                  className="rams-switch"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-[var(--ink-primary)]">
                <span>Convert to grayscale</span>
                <input
                  type="checkbox"
                  checked={draft.grayscale}
                  onChange={(e) => setDraft((p) => ({ ...p, grayscale: e.target.checked }))}
                  className="rams-switch"
                />
              </label>
            </div>

            <hr className="rams-divider" />

            {/* Grid Inpainting */}
            <div className="space-y-2">
              <span className="block font-medium text-[var(--ink-primary)]">Grid inpainting</span>
              <button
                type="button"
                disabled={isCvBusy || !sourceImageElement}
                onClick={() => {
                  void runRemoveGrid().then(() => closeModal());
                }}
                className="rams-btn-subtle rams-btn-sm w-full"
              >
                Remove periodic grid lines
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-6 py-3.5">
          <button
            type="button"
            onClick={() => {
              setDraft({ ...DEFAULT_IMAGE_EDITS });
              setCropMode(false);
              resetImageEdits();
            }}
            className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
          >
            Reset original
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeModal}
              className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!sourceImageElement}
              onClick={() => {
                updateImageEdits(draft);
                closeModal();
              }}
              className="rams-btn-primary rams-btn-sm px-4"
            >
              Apply adjustments
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
