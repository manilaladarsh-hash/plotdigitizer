import type { LoadedImagePayload } from '../../types/contracts.ts';
import type { ProjectDocument } from '../../types/domain.ts';
import { loadImageFromFile } from '../../core/io/index.ts';
import {
  deserializeProjectJson,
  importWpdJson,
  importWpdTarArchive,
} from '../../core/export/index.ts';

export interface PortalDropCallbacks {
  onImageLoaded: (payload: LoadedImagePayload) => void;
  onPdfSelected: (file: File) => void;
  onProjectLoaded: (project: ProjectDocument) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Ingest a dropped scientific figure, PDF, native .pdproj.json, or WPD .json/.tar archive locally.
 */
export async function ingestPortalDroppedFile(
  file: File,
  callbacks: PortalDropCallbacks,
): Promise<void> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    callbacks.onPdfSelected(file);
    return;
  }

  if (
    lower.endsWith('.tar') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz') ||
    file.type === 'application/x-tar' ||
    file.type === 'application/gzip'
  ) {
    const buffer = await file.arrayBuffer();
    const project = await importWpdTarArchive(new Uint8Array(buffer));
    callbacks.onProjectLoaded(project);
    return;
  }

  if (lower.endsWith('.json') || file.type === 'application/json') {
    const rawText = await file.text();
    const parsed: unknown = JSON.parse(rawText);
    let project: ProjectDocument;
    if (
      isRecord(parsed) &&
      (parsed.app === 'PlotDigitizer' || typeof parsed.schemaVersion === 'string')
    ) {
      project = deserializeProjectJson(rawText);
    } else if (
      isRecord(parsed) &&
      (Array.isArray(parsed.axesColl) || Array.isArray(parsed.datasetColl))
    ) {
      project = importWpdJson(parsed);
    } else {
      throw new Error(
        'Unrecognized JSON format. Drop a PlotDigitizer or WebPlotDigitizer project file.',
      );
    }
    callbacks.onProjectLoaded(project);
    return;
  }

  const isImage =
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp|svg|bmp|gif|avif|tiff?)$/i.test(lower);
  if (!isImage) {
    throw new Error(
      'Unsupported file type. Drop a PNG, JPG, WebP, SVG, PDF, .pdproj.json, or WPD .json/.tar file.',
    );
  }

  const payload = await loadImageFromFile(file);
  callbacks.onImageLoaded(payload);
}
