import type { IOModuleContract, LoadedImagePayload, PdfDocumentHandle } from '../../types/contracts.ts';
import { applyImageEditsToCanvas, applyImageEditsToRgba } from './imageEdits.ts';
import {
  computeSha256Hex,
  loadImageFromClipboard,
  loadImageFromDataUrl,
  loadImageFromFile,
} from './imageLoader.ts';
import { openPdfFile } from './pdfLoader.ts';

export type { LoadedImagePayload, PdfDocumentHandle };

export {
  loadImageFromFile,
  loadImageFromDataUrl,
  loadImageFromClipboard,
  openPdfFile,
  applyImageEditsToCanvas,
  applyImageEditsToRgba,
  computeSha256Hex,
};

export const ioModule: IOModuleContract = {
  loadImageFromFile,
  loadImageFromDataUrl,
  loadImageFromClipboard,
  openPdfFile,
  applyImageEditsToCanvas,
};
