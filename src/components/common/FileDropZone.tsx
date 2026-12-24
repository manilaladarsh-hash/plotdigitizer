import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { Upload } from 'lucide-react';
import type { LoadedImagePayload } from '../../types/contracts.ts';
import type { ProjectDocument } from '../../types/domain.ts';
import { loadImageFromClipboard, loadImageFromFile } from '../../core/io/index.ts';
import {
  deserializeProjectJson,
  importWpdJson,
  importWpdTarArchive,
} from '../../core/export/index.ts';
import './common.css';

export type FileDropZoneVariant = 'bench' | 'strip';

export interface FileDropZoneProps {
  onImageLoaded: (payload: LoadedImagePayload) => void;
  onPdfSelected?: (file: File) => void;
  onProjectLoaded?: (project: ProjectDocument) => void;
  compact?: boolean;
  variant?: FileDropZoneVariant;
  label?: string;
  className?: string;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function FileDropZone({
  onImageLoaded,
  onPdfSelected,
  onProjectLoaded,
  compact = false,
  variant = 'bench',
  label,
  className,
}: FileDropZoneProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const handleFile = useCallback(
    async (file: File) => {
      setErrorMessage(null);
      setIsBusy(true);
      const lower = file.name.toLowerCase();

      try {
        if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
          if (onPdfSelected) {
            setStatusMessage(`Opening PDF document: ${file.name}`);
            onPdfSelected(file);
          } else {
            setErrorMessage('PDF cropping is available inside the Studio workspace.');
          }
          return;
        }

        if (
          lower.endsWith('.tar') ||
          lower.endsWith('.tar.gz') ||
          lower.endsWith('.tgz') ||
          file.type === 'application/x-tar' ||
          file.type === 'application/gzip'
        ) {
          if (!onProjectLoaded) {
            setErrorMessage('Project import is not enabled in this drop target.');
            return;
          }
          setStatusMessage(`Importing WebPlotDigitizer archive: ${file.name}`);
          const buffer = await file.arrayBuffer();
          const project = await importWpdTarArchive(new Uint8Array(buffer));
          onProjectLoaded(project);
          setStatusMessage(null);
          return;
        }

        if (lower.endsWith('.json') || file.type === 'application/json') {
          if (!onProjectLoaded) {
            setErrorMessage('Project import is not enabled in this drop target.');
            return;
          }
          setStatusMessage(`Reading project file: ${file.name}`);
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
              'Unrecognized JSON project format. Expected a PlotDigitizer or WebPlotDigitizer project.',
            );
          }
          onProjectLoaded(project);
          setStatusMessage(null);
          return;
        }

        const isImage =
          file.type.startsWith('image/') ||
          /\.(png|jpe?g|webp|svg|bmp|gif|avif|tiff?)$/i.test(lower);
        if (!isImage) {
          throw new Error(
            'Unsupported file format. Choose a PNG, JPG, WebP, SVG, PDF, .pdproj.json, or WPD .json/.tar file.',
          );
        }

        setStatusMessage(`Loading figure: ${file.name}`);
        const payload = await loadImageFromFile(file);
        onImageLoaded(payload);
        setStatusMessage(null);
      } catch (err) {
        setStatusMessage(null);
        setErrorMessage(err instanceof Error ? err.message : 'Unable to read the selected file.');
      } finally {
        setIsBusy(false);
      }
    },
    [onImageLoaded, onPdfSelected, onProjectLoaded],
  );

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      let hasImage = false;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item && item.type.startsWith('image/')) {
          hasImage = true;
          break;
        }
      }
      if (!hasImage) return;

      event.preventDefault();
      setErrorMessage(null);
      setIsBusy(true);
      setStatusMessage('Reading pasted clipboard figure...');
      void loadImageFromClipboard(event)
        .then((payload: LoadedImagePayload | null) => {
          if (payload) {
            onImageLoaded(payload);
            setStatusMessage(null);
          } else {
            setStatusMessage(null);
            setErrorMessage('Clipboard did not contain a readable image.');
          }
        })
        .catch((err: unknown) => {
          setStatusMessage(null);
          setErrorMessage(err instanceof Error ? err.message : 'Unable to read pasted image.');
        })
        .finally(() => {
          setIsBusy(false);
        });
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [onImageLoaded]);

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleFile(file);
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      void handleFile(file);
    }
  };

  const triggerPicker = () => {
    if (!isBusy) {
      inputRef.current?.click();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      triggerPicker();
    }
  };

  const isStrip = variant === 'strip';

  const classes = [
    'pd-dropzone',
    isStrip ? 'pd-dropzone-strip' : 'pd-dropzone-bench',
    compact ? 'pd-dropzone-compact' : '',
    isDragging ? 'pd-dropzone-active' : '',
    isBusy ? 'pd-dropzone-busy' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const defaultTitle = isStrip
    ? 'Drop a figure, paste Ctrl+V, or browse'
    : 'Drop a scientific figure, paste with Ctrl+V, or browse';

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Drop a scientific figure, PDF, or project file, or click to browse"
      aria-busy={isBusy}
      className={classes}
      onClick={triggerPicker}
      onKeyDown={handleKeyDown}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        id={inputId}
        ref={inputRef}
        type="file"
        className="pd-sr-only"
        accept="image/*,.svg,.pdf,.json,.pdproj.json,.tar,.tar.gz,.tgz"
        onChange={handleInputChange}
        tabIndex={-1}
      />

      <div className="pd-dropzone-main">
        <span className="pd-dropzone-icon" aria-hidden="true">
          <Upload size={isStrip ? 16 : compact ? 18 : 20} strokeWidth={1.75} />
        </span>

        <div className="pd-dropzone-copy">
          <p className="pd-dropzone-title">
            {isDragging ? 'Release to open figure on canvas' : (label ?? defaultTitle)}
          </p>

          {!isStrip && !compact && (
            <p className="pd-dropzone-subtitle">
              PNG, JPG, WebP, SVG, high-DPI PDF cropping, native .pdproj.json, or WebPlotDigitizer archives. Processed locally in your browser.
            </p>
          )}

          {(isStrip || compact) && (
            <p className="pd-dropzone-formats">
              PNG, JPG, WebP, SVG, PDF, .pdproj.json, WPD .json/.tar
            </p>
          )}
        </div>
      </div>

      {statusMessage && (
        <p className="pd-dropzone-status" role="status">
          {statusMessage}
        </p>
      )}

      {errorMessage && (
        <p className="pd-dropzone-error" role="alert">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
