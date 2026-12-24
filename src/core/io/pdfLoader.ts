import type { LoadedImagePayload, PdfDocumentHandle } from '../../types/contracts.ts';
import type { RectPx, SourceImageMeta } from '../../types/domain.ts';

const MAX_CANVAS_DIM = 8192;

/**
 * Open a local PDF file using `pdfjs-dist` with a locally bundled Vite module worker.
 * Supports low-res page thumbnails, selectable 150/300/600 DPI figure rasterization,
 * and lossless rectangular figure cropping with full PDF provenance metadata.
 */
export async function openPdfFile(file: File): Promise<PdfDocumentHandle> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).href;

  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjs.getDocument({ data });
  const pdfDoc = await loadingTask.promise;
  const pageCount = pdfDoc.numPages;
  const fileName = file.name || 'document.pdf';

  const clampPage = (pageNumber: number): number =>
    Math.max(1, Math.min(pageCount, Math.round(pageNumber)));

  return {
    pageCount,
    fileName,

    async renderPageThumbnail(pageNumber: number, maxWidthPx = 220): Promise<string> {
      const page = await pdfDoc.getPage(clampPage(pageNumber));
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.max(0.1, Math.min(2, maxWidthPx / Math.max(1, baseViewport.width)));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Unable to acquire 2D canvas context for PDF thumbnail');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        background: '#FFFFFF',
      }).promise;
      page.cleanup();
      return canvas.toDataURL('image/png');
    },

    async renderPageForCrop(
      pageNumber: number,
      dpi: 150 | 300 | 600,
    ): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
      const page = await pdfDoc.getPage(clampPage(pageNumber));
      const baseViewport = page.getViewport({ scale: 1 });
      const desiredScale = dpi / 72;
      const maxScaleW = MAX_CANVAS_DIM / Math.max(1, baseViewport.width);
      const maxScaleH = MAX_CANVAS_DIM / Math.max(1, baseViewport.height);
      const scale = Math.min(desiredScale, maxScaleW, maxScaleH);
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Unable to acquire 2D canvas context for PDF page render');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        background: '#FFFFFF',
      }).promise;
      page.cleanup();
      return { canvas, width: canvas.width, height: canvas.height };
    },

    cropRenderedPage(
      pageCanvas: HTMLCanvasElement,
      cropRect: RectPx,
      pageNumber: number,
      dpi: 150 | 300 | 600,
    ): LoadedImagePayload {
      const sx = Math.max(0, Math.min(pageCanvas.width - 1, Math.round(cropRect.x)));
      const sy = Math.max(0, Math.min(pageCanvas.height - 1, Math.round(cropRect.y)));
      const sw = Math.max(1, Math.min(pageCanvas.width - sx, Math.round(cropRect.width)));
      const sh = Math.max(1, Math.min(pageCanvas.height - sy, Math.round(cropRect.height)));

      const outCanvas = document.createElement('canvas');
      outCanvas.width = sw;
      outCanvas.height = sh;
      const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Unable to acquire 2D canvas context for PDF crop');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const imageData = ctx.getImageData(0, 0, sw, sh);
      const dataUrl = outCanvas.toDataURL('image/png');
      const stem = fileName.replace(/\.pdf$/i, '');
      const meta: SourceImageMeta = {
        name: `${stem}_p${pageNumber}_${dpi}dpi.png`,
        width: sw,
        height: sh,
        mimeType: 'image/png',
        sourcePdfPage: pageNumber,
        sourcePdfDpi: dpi,
        loadedAtIso: new Date().toISOString(),
      };

      return { dataUrl, imageData, meta };
    },

    async dispose(): Promise<void> {
      await pdfDoc.destroy();
    },
  };
}
