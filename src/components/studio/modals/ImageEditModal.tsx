import { FlipHorizontal, FlipVertical, RotateCcw, RotateCw, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { applyImageEditsToCanvas } from '../../../core/io/index.ts';
import { useCVActions } from '../../../hooks/useCVWorker.tsx';
import { DEFAULT_IMAGE_EDITS } from '../../../store/constants.ts';
import { useStudioStore } from '../../../store/studioStore.ts';
import type { ImageEditState } from '../../../types/domain.ts';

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
  const [draft, setDraft] = useState<ImageEditState>(() => ({ ...imageEdits }));

  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || !sourceImageElement) return;
    const rendered = applyImageEditsToCanvas(sourceImageElement, draft);
    canvas.width = rendered.canvas.width;
    canvas.height = rendered.canvas.height;
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(rendered.canvas, 0, 0);
  }, [sourceImageElement, draft]);

  const rotateBy = (delta: 90 | 270) => {
    setDraft((prev) => ({
      ...prev,
      rotationDeg: (((prev.rotationDeg + delta) % 360) as 0 | 90 | 180 | 270),
    }));
  };

  const brightPct = ((draft.brightness + 100) / 200) * 100;
  const contrastPct = ((draft.contrast + 100) / 200) * 100;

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
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-3xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Adjust figure image
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
              Non-destructive adjustments preserve the original figure and support Undo and Redo.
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
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-hairline)] overflow-hidden md:grid-cols-[1fr_268px] md:divide-x md:divide-y-0">
          <div className="flex min-h-0 items-center justify-center overflow-auto bg-[var(--bg-canvas)] p-5">
            {sourceImageElement ? (
              <canvas
                ref={previewRef}
                className="max-h-full max-w-full rounded-[10px] bg-[var(--bg-plate)] shadow-[var(--shadow-plate)]"
                aria-label="Live preview of non-destructive image edits"
              />
            ) : (
              <p className="text-[13px] text-[var(--ink-secondary)]">
                Load a figure first to preview adjustments.
              </p>
            )}
          </div>

          <div className="studio-scroll min-h-0 space-y-5 overflow-y-auto p-5 text-[12px]">
            {/* Orientation */}
            <div className="space-y-2">
              <span className="block font-medium text-[var(--ink-primary)]">Orientation</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => rotateBy(270)}
                  className="rams-btn-subtle rams-btn-sm"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rotate -90</span>
                </button>
                <button
                  type="button"
                  onClick={() => rotateBy(90)}
                  className="rams-btn-subtle rams-btn-sm"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Rotate +90</span>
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
            </div>

            <hr className="rams-divider" />

            {/* Tone Controls */}
            <div className="space-y-3.5 tabular-nums">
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
