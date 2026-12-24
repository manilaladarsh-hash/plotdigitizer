import { FolderOpen, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { openPdfFile } from '../../../core/io/index.ts';
import { useStudioStore } from '../../../store/studioStore.ts';
import type { PdfDocumentHandle } from '../../../types/contracts.ts';
import type { RectPx } from '../../../types/domain.ts';
import { SegmentedControl } from '../../common/index.ts';

export interface PdfCropModalProps {
  file?: File | null;
  onClose?: () => void;
}

export function PdfCropModal({ file, onClose }: PdfCropModalProps = {}) {
  const storePendingPdfFile = useStudioStore((s) => s.pendingPdfFile);
  const setPendingPdfFile = useStudioStore((s) => s.setPendingPdfFile);
  const loadImage = useStudioStore((s) => s.loadImage);
  const storeCloseModal = useStudioStore((s) => s.closeModal);
  const showToast = useStudioStore((s) => s.showToast);

  const [localPickedFile, setLocalPickedFile] = useState<File | null>(null);
  const activePdfFile = localPickedFile ?? file ?? storePendingPdfFile;

  const handleClose = () => {
    setLocalPickedFile(null);
    if (onClose) {
      onClose();
    } else {
      storeCloseModal();
    }
  };

  useEffect(() => {
    if (file) {
      setLocalPickedFile(null);
    }
  }, [file]);

  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const handleRef = useRef<PdfDocumentHandle | null>(null);
  const renderedPageRef = useRef<HTMLCanvasElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const [pageCount, setPageCount] = useState(0);
  const [activePage, setActivePage] = useState(1);
  const [dpi, setDpi] = useState<150 | 300 | 600>(300);
  const [thumbnails, setThumbnails] = useState<Array<{ page: number; dataUrl: string }>>([]);
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
  const [cropRect, setCropRect] = useState<RectPx | null>(null);
  const [loadingText, setLoadingText] = useState<string | null>(null);

  // Load PDF document & generate thumbnails
  useEffect(() => {
    if (!activePdfFile) return;
    let cancelled = false;
    setLoadingText(`Opening ${activePdfFile.name}...`);
    setThumbnails([]);
    setPageCount(0);

    void (async () => {
      try {
        if (handleRef.current) {
          await handleRef.current.dispose();
          handleRef.current = null;
        }
        const handle = await openPdfFile(activePdfFile);
        if (cancelled) {
          await handle.dispose();
          return;
        }
        handleRef.current = handle;
        setPageCount(handle.pageCount);
        setActivePage(1);
        setLoadingText(null);

        const maxThumbs = Math.min(handle.pageCount, 24);
        const thumbs: Array<{ page: number; dataUrl: string }> = [];
        for (let p = 1; p <= maxThumbs; p++) {
          if (cancelled) return;
          const url = await handle.renderPageThumbnail(p, 110);
          thumbs.push({ page: p, dataUrl: url });
          setThumbnails([...thumbs]);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadingText(null);
          showToast(
            err instanceof Error ? err.message : 'Failed to open PDF file.',
            'error',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activePdfFile, showToast]);

  // Dispose handle on modal unmount
  useEffect(() => {
    return () => {
      void handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, []);

  // Render active page at chosen DPI
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || pageCount === 0) return;
    let cancelled = false;
    setLoadingText(`Rendering page ${activePage} at ${dpi} DPI...`);

    void (async () => {
      try {
        const rendered = await handle.renderPageForCrop(activePage, dpi);
        if (cancelled) return;
        renderedPageRef.current = rendered.canvas;
        setPageSize({ width: rendered.width, height: rendered.height });
        setCropRect({
          x: Math.round(rendered.width * 0.1),
          y: Math.round(rendered.height * 0.1),
          width: Math.round(rendered.width * 0.8),
          height: Math.round(rendered.height * 0.8),
        });
        setLoadingText(null);
      } catch (err) {
        if (!cancelled) {
          setLoadingText(null);
          showToast(
            err instanceof Error ? err.message : 'Failed to render PDF page.',
            'error',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activePage, dpi, pageCount, showToast]);

  // Draw preview canvas + Braun Signal Orange crop frame with white halo
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    const src = renderedPageRef.current;
    if (!canvas || !src || pageSize.width === 0) return;
    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(src, 0, 0);
    if (cropRect) {
      ctx.save();
      ctx.fillStyle = 'rgba(17, 18, 20, 0.44)';
      ctx.fillRect(0, 0, src.width, cropRect.y);
      ctx.fillRect(
        0,
        cropRect.y + cropRect.height,
        src.width,
        src.height - cropRect.y - cropRect.height,
      );
      ctx.fillRect(0, cropRect.y, cropRect.x, cropRect.height);
      ctx.fillRect(
        cropRect.x + cropRect.width,
        cropRect.y,
        src.width - cropRect.x - cropRect.width,
        cropRect.height,
      );

      const lineW = Math.max(2, src.width / 350);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = lineW + 2;
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
      ctx.strokeStyle = '#d93d1a';
      ctx.lineWidth = lineW;
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
      ctx.restore();
    }
  }, [pageSize, cropRect]);

  const toPageCoords = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / (rect.width || 1);
    const scaleY = canvas.height / (rect.height || 1);
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * scaleY)),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toPageCoords(e);
    dragStartRef.current = pt;
    setCropRect({ x: Math.round(pt.x), y: Math.round(pt.y), width: 1, height: 1 });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragStartRef.current) return;
    const pt = toPageCoords(e);
    const s = dragStartRef.current;
    setCropRect({
      x: Math.round(Math.min(s.x, pt.x)),
      y: Math.round(Math.min(s.y, pt.y)),
      width: Math.max(4, Math.round(Math.abs(pt.x - s.x))),
      height: Math.max(4, Math.round(Math.abs(pt.y - s.y))),
    });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    dragStartRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleImportCrop = () => {
    const handle = handleRef.current;
    const pageCanvas = renderedPageRef.current;
    if (!handle || !pageCanvas || !cropRect) return;
    const payload = handle.cropRenderedPage(pageCanvas, cropRect, activePage, dpi);
    loadImage(payload);
    setPendingPdfFile(null);
    handleClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      className="fixed inset-0 z-[50] flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-[6px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-5xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex flex-wrap items-center gap-3.5">
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Crop figure from PDF
            </h2>
            <SegmentedControl<'150' | '300' | '600'>
              size="sm"
              variant="pill"
              ariaLabel="PDF rasterization resolution"
              value={String(dpi) as '150' | '300' | '600'}
              onChange={(v) => setDpi(Number(v) as 150 | 300 | 600)}
              options={[
                { value: '150', label: '150 DPI' },
                { value: '300', label: '300 DPI' },
                { value: '600', label: '600 DPI' },
              ]}
            />
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close PDF cropper"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {!activePdfFile ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-12 text-center">
            <p className="max-w-md text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
              Select a local scientific paper PDF to browse pages and crop figures at up to 600 DPI without uploading.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rams-btn-primary px-5"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              <span>Choose PDF file</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) {
                  setLocalPickedFile(chosen);
                  setPendingPdfFile(chosen);
                }
                e.target.value = '';
              }}
            />
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[156px_1fr] divide-x divide-[var(--border-hairline)] overflow-hidden">
            {/* Page thumbnails rail */}
            <div className="studio-scroll min-h-0 space-y-2 overflow-y-auto p-3">
              {thumbnails.map((th) => {
                const active = activePage === th.page;
                return (
                  <button
                    key={th.page}
                    type="button"
                    onClick={() => setActivePage(th.page)}
                    className={`flex w-full flex-col items-center gap-1.5 rounded-[10px] p-2 transition-surface ${
                      active
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <img
                      src={th.dataUrl}
                      alt={`Page ${th.page}`}
                      className={`w-full rounded-[6px] bg-[var(--bg-plate)] ${
                        active
                          ? 'ring-2 ring-[var(--accent)]'
                          : 'border border-[var(--border-hairline)]'
                      }`}
                    />
                    <span
                      className={`text-[11.5px] font-medium tabular-nums ${
                        active ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      Page {th.page}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Interactive crop well */}
            <div className="studio-scroll relative flex min-h-0 items-center justify-center overflow-auto bg-[var(--bg-canvas)] p-5">
              {loadingText && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--bg-canvas)]/85 text-[13px] font-medium text-[var(--ink-primary)] backdrop-blur-xs">
                  {loadingText}
                </div>
              )}
              <canvas
                ref={previewCanvasRef}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                className="max-h-full max-w-full cursor-crosshair rounded-[8px] bg-[var(--bg-plate)] shadow-[var(--shadow-plate)]"
                aria-label="Drag a rectangle over the PDF page to crop a figure"
              />
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-hairline)] px-6 py-3.5 text-[12px] tabular-nums">
          <span className="text-[var(--ink-secondary)]">
            {cropRect
              ? `Crop region: ${cropRect.width} x ${cropRect.height} px (page ${activePage} of ${pageCount})`
              : 'Drag a crop rectangle around the figure to import.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImportCrop}
              disabled={!cropRect || !renderedPageRef.current}
              className="rams-btn-primary rams-btn-sm px-4"
            >
              Import cropped figure
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
