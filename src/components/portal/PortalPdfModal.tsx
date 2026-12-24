import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { X } from 'lucide-react';
import type { LoadedImagePayload, PdfDocumentHandle } from '../../types/contracts.ts';
import type { RectPx } from '../../types/domain.ts';
import { openPdfFile } from '../../core/io/index.ts';
import { SegmentedControl } from '../common/index.ts';

export interface PortalPdfModalProps {
  file: File | null;
  onClose: () => void;
  onCropped: (payload: LoadedImagePayload) => void;
}

type DpiChoice = '150' | '300' | '600';

const DPI_OPTIONS: Array<{ value: DpiChoice; label: string }> = [
  { value: '150', label: '150 DPI' },
  { value: '300', label: '300 DPI' },
  { value: '600', label: '600 DPI' },
];

export function PortalPdfModal({ file, onClose, onCropped }: PortalPdfModalProps) {
  const titleId = useId();
  const [pdfHandle, setPdfHandle] = useState<PdfDocumentHandle | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [dpi, setDpi] = useState<DpiChoice>('300');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderedSize, setRenderedSize] = useState<{ width: number; height: number } | null>(null);
  const [cropRect, setCropRect] = useState<RectPx | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null);

  const renderedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    let openedHandle: PdfDocumentHandle | null = null;
    setLoading(true);
    setError(null);
    setPageNumber(1);
    setCropRect(null);

    void openPdfFile(file)
      .then((handle: PdfDocumentHandle) => {
        if (cancelled) {
          void handle.dispose();
          return;
        }
        openedHandle = handle;
        setPdfHandle(handle);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to open PDF document.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (openedHandle) {
        void openedHandle.dispose();
      }
      setPdfHandle(null);
    };
  }, [file]);

  useEffect(() => {
    if (!pdfHandle) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCropRect(null);

    const numericDpi = Number(dpi) as 150 | 300 | 600;
    void pdfHandle
      .renderPageForCrop(pageNumber, numericDpi)
      .then(({ canvas, width, height }) => {
        if (cancelled) return;
        renderedCanvasRef.current = canvas;
        setRenderedSize({ width, height });
        const display = displayCanvasRef.current;
        if (display) {
          display.width = width;
          display.height = height;
          const ctx = display.getContext('2d');
          ctx?.drawImage(canvas, 0, 0);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to render PDF page.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pdfHandle, pageNumber, dpi]);

  useEffect(() => {
    if (!file) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [file, onClose]);

  if (!file) return null;

  const getCanvasPoint = (event: PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
    const canvas = displayCanvasRef.current;
    if (!canvas || !renderedSize) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = Math.max(
      0,
      Math.min(renderedSize.width, ((event.clientX - rect.left) / rect.width) * renderedSize.width),
    );
    const y = Math.max(
      0,
      Math.min(
        renderedSize.height,
        ((event.clientY - rect.top) / rect.height) * renderedSize.height,
      ),
    );
    return { x, y };
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const pt = getCanvasPoint(event);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragOrigin(pt);
    setCropRect({ x: pt.x, y: pt.y, width: 1, height: 1 });
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin) return;
    const pt = getCanvasPoint(event);
    if (!pt) return;
    const x = Math.min(dragOrigin.x, pt.x);
    const y = Math.min(dragOrigin.y, pt.y);
    const width = Math.abs(pt.x - dragOrigin.x);
    const height = Math.abs(pt.y - dragOrigin.y);
    setCropRect({ x, y, width, height });
  };

  const handlePointerUp = () => {
    setDragOrigin(null);
    if (cropRect && (cropRect.width < 12 || cropRect.height < 12)) {
      setCropRect(null);
    }
  };

  const handleConfirm = () => {
    if (!pdfHandle || !renderedCanvasRef.current || !renderedSize) return;
    const numericDpi = Number(dpi) as 150 | 300 | 600;
    const rect: RectPx =
      cropRect && cropRect.width >= 12 && cropRect.height >= 12
        ? {
            x: Math.round(cropRect.x),
            y: Math.round(cropRect.y),
            width: Math.round(cropRect.width),
            height: Math.round(cropRect.height),
          }
        : {
            x: 0,
            y: 0,
            width: renderedSize.width,
            height: renderedSize.height,
          };

    const payload = pdfHandle.cropRenderedPage(
      renderedCanvasRef.current,
      rect,
      pageNumber,
      numericDpi,
    );
    onCropped(payload);
  };

  const cropOverlayStyle =
    cropRect && renderedSize && renderedSize.width > 0 && renderedSize.height > 0
      ? {
          left: `${(cropRect.x / renderedSize.width) * 100}%`,
          top: `${(cropRect.y / renderedSize.height) * 100}%`,
          width: `${(cropRect.width / renderedSize.width) * 100}%`,
          height: `${(cropRect.height / renderedSize.height) * 100}%`,
        }
      : undefined;

  return (
    <div
      className="portal-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="portal-modal-dialog">
        <div className="portal-modal-header">
          <h2 id={titleId} className="portal-modal-title">
            Crop PDF figure: {file.name}
          </h2>
          <button
            type="button"
            className="portal-modal-close"
            onClick={onClose}
            aria-label="Close PDF crop dialog"
            title="Close PDF crop dialog"
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="portal-modal-body studio-scroll">
          <div className="portal-pdf-toolbar">
            <div className="portal-pdf-page-controls">
              <button
                type="button"
                className="pd-btn-ghost"
                disabled={!pdfHandle || pageNumber <= 1 || loading}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
              >
                Previous page
              </button>
              <span className="tabular-nums">
                Page {pageNumber} of {pdfHandle?.pageCount ?? 1}
              </span>
              <button
                type="button"
                className="pd-btn-ghost"
                disabled={!pdfHandle || pageNumber >= pdfHandle.pageCount || loading}
                onClick={() => setPageNumber((p) => Math.min(pdfHandle?.pageCount ?? 1, p + 1))}
              >
                Next page
              </button>
            </div>

            <SegmentedControl
              options={DPI_OPTIONS}
              value={dpi}
              onChange={setDpi}
              ariaLabel="Select PDF rasterization resolution"
              variant="machined"
              size="md"
            />
          </div>

          {error && (
            <p className="pd-dropzone-error" role="alert">
              {error}
            </p>
          )}

          <div className="portal-pdf-stage studio-scroll">
            <div
              className="portal-pdf-canvas-box"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
            >
              <canvas ref={displayCanvasRef} />
              {cropOverlayStyle && (
                <div className="portal-pdf-crop-rect" style={cropOverlayStyle} />
              )}
            </div>
          </div>

          <p className="portal-stage-caption">
            {loading
              ? 'Rendering PDF page locally...'
              : cropRect
                ? `Selected crop region: ${Math.round(cropRect.width)} x ${Math.round(cropRect.height)} px. Drag again to adjust.`
                : 'Drag across the page to isolate a single figure, or open the full page directly in the workbench.'}
          </p>
        </div>

        <div className="portal-modal-footer">
          <button
            type="button"
            className="pd-btn-ghost"
            onClick={() => setCropRect(null)}
            disabled={!cropRect}
          >
            Reset crop
          </button>
          <button
            type="button"
            className="pd-btn-primary"
            onClick={handleConfirm}
            disabled={loading || !renderedSize}
          >
            {cropRect ? 'Open cropped figure' : 'Open full page'}
          </button>
        </div>
      </div>
    </div>
  );
}
