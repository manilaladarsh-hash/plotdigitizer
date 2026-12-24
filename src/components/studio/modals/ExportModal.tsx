import { Archive, Check, Code2, Copy, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  exportCsv,
  exportMatBinary,
  exportTsv,
  exportWpdJson,
  exportWpdTarArchive,
  exportXlsx,
  generateLatexPgfplots,
  generateMatlabScript,
  generateOriginAscii,
  generatePythonMatplotlib,
  generateRScript,
  serializeProjectJson,
} from '../../../core/export/index.ts';
import { useFileIngestion } from '../../../hooks/useFileIngestion.ts';
import { getActiveAxis, useStudioStore } from '../../../store/studioStore.ts';
import type {
  CsvExportOptions,
  ExportFormat,
  SortOrder,
} from '../../../types/domain.ts';
import { buildPublicationVerificationSvg } from '../verificationSvg.ts';

interface FormatSpec {
  id: ExportFormat;
  label: string;
  description: string;
  ext: string;
  mime: string;
  binary?: boolean;
  group: 'Tabular and binary' | 'Publication code' | 'Project and interop';
}

const FORMAT_SPECS: FormatSpec[] = [
  {
    id: 'csv',
    label: 'CSV table',
    description: 'Universal spreadsheet table for Excel, Google Sheets, Python, or R.',
    ext: '.csv',
    mime: 'text/csv;charset=utf-8',
    group: 'Tabular and binary',
  },
  {
    id: 'tsv',
    label: 'TSV table',
    description: 'Tab-separated columns ready to paste directly into Excel or Google Sheets.',
    ext: '.tsv',
    mime: 'text/tab-separated-values;charset=utf-8',
    group: 'Tabular and binary',
  },
  {
    id: 'xlsx',
    label: 'Excel workbook (.xlsx)',
    description: 'Multi-sheet Excel file with one tab per extracted curve and optional heatmap.',
    ext: '.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    binary: true,
    group: 'Tabular and binary',
  },
  {
    id: 'mat',
    label: 'MATLAB binary (.mat)',
    description: 'Native MATLAB Level 5 binary file containing double-precision series matrices.',
    ext: '.mat',
    mime: 'application/octet-stream',
    binary: true,
    group: 'Tabular and binary',
  },
  {
    id: 'python',
    label: 'Python / Matplotlib (.py)',
    description: 'Self-contained Matplotlib script with NumPy data arrays and active curve fits.',
    ext: '.py',
    mime: 'text/x-python;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'matlab-script',
    label: 'MATLAB script (.m)',
    description: 'Ready-to-run MATLAB plotting script with your digitized curves and fits.',
    ext: '.m',
    mime: 'text/plain;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'r',
    label: 'R / ggplot2 (.R)',
    description: 'Clean R script using ggplot2 to reproduce your digitized plot.',
    ext: '.R',
    mime: 'text/plain;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'latex',
    label: 'LaTeX / PGFPlots (.tex)',
    description: 'PGFPlots TikZ figure snippet ready to paste into a LaTeX manuscript.',
    ext: '.tex',
    mime: 'application/x-tex;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'origin',
    label: 'OriginLab ASCII (.csv)',
    description: 'OriginLab-formatted table including long names and axis units.',
    ext: '.origin.csv',
    mime: 'text/csv;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'svg',
    label: 'Verification figure (.svg)',
    description: 'Scalable vector chart of your extracted points and fitted curve.',
    ext: '.svg',
    mime: 'image/svg+xml;charset=utf-8',
    group: 'Publication code',
  },
  {
    id: 'json',
    label: 'PlotDigitizer (.pdproj.json)',
    description: 'Full PlotDigitizer project file preserving axes, curves, settings, and figure.',
    ext: '.pdproj.json',
    mime: 'application/json;charset=utf-8',
    group: 'Project and interop',
  },
  {
    id: 'wpd-json',
    label: 'WPD v4.2 JSON (.json)',
    description: 'WebPlotDigitizer v4.2 project JSON for sharing with WPD users.',
    ext: '.wpd.json',
    mime: 'application/json;charset=utf-8',
    group: 'Project and interop',
  },
  {
    id: 'wpd-tar',
    label: 'WPD archive (.tar.gz)',
    description: 'Complete WebPlotDigitizer archive bundling project data and source figure.',
    ext: '.tar.gz',
    mime: 'application/gzip',
    binary: true,
    group: 'Project and interop',
  },
];

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'plotdigitizer-data'
  );
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ExportModal() {
  const project = useStudioStore((s) => s.project);
  const datasetFits = useStudioStore((s) => s.datasetFits);
  const activeCurveFit = useStudioStore((s) => s.activeCurveFit);
  const heatmapGrid = useStudioStore((s) => s.heatmapGrid);
  const closeModal = useStudioStore((s) => s.closeModal);
  const showToast = useStudioStore((s) => s.showToast);

  const ingestFile = useFileIngestion();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const quickCopyTimerRef = useRef<number | null>(null);
  const uid = useId();

  const [format, setFormat] = useState<ExportFormat>('csv');
  const [precision, setPrecision] = useState(6);
  const [sortOrder, setSortOrder] = useState<SortOrder>('x-asc');
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [includeUncertainty, setIncludeUncertainty] = useState(true);
  const [includeComments, setIncludeComments] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedExcel, setCopiedExcel] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (quickCopyTimerRef.current !== null) window.clearTimeout(quickCopyTimerRef.current);
    };
  }, []);

  const activeSpec = FORMAT_SPECS.find((f) => f.id === format) ?? FORMAT_SPECS[0]!;
  const activeAxis = getActiveAxis(useStudioStore.getState());
  const baseSlug = slugify(project.title);
  const suggestedFilename = `${baseSlug}${activeSpec.ext}`;

  const csvOptions: CsvExportOptions = useMemo(
    () => ({
      precision,
      sortOrder,
      includeExcluded,
      includeUncertainty,
      includeMetadataComments: includeComments,
      sanitizeFormulas: true,
    }),
    [precision, sortOrder, includeExcluded, includeUncertainty, includeComments],
  );

  const previewText = useMemo(() => {
    try {
      switch (format) {
        case 'csv':
          return exportCsv(project.datasets, project.axisSystems, csvOptions);
        case 'tsv':
          return exportTsv(project.datasets, project.axisSystems, csvOptions);
        case 'python':
          return generatePythonMatplotlib(project.datasets, project.axisSystems, datasetFits);
        case 'matlab-script':
          return generateMatlabScript(project.datasets, project.axisSystems, datasetFits);
        case 'r':
          return generateRScript(project.datasets, project.axisSystems);
        case 'latex':
          return generateLatexPgfplots(project.datasets, project.axisSystems);
        case 'origin':
          return generateOriginAscii(project.datasets, project.axisSystems);
        case 'svg':
          return buildPublicationVerificationSvg(project.datasets, activeAxis, activeCurveFit, {
            title: project.title,
          });
        case 'json':
          return serializeProjectJson({
            ...project,
            imageDataUrl: project.imageDataUrl ? '[embedded image data URL]' : undefined,
          });
        case 'wpd-json':
          return JSON.stringify(exportWpdJson(project), null, 2);
        case 'xlsx':
          return `Office Open XML Workbook (.xlsx)\nSheets: ${project.datasets.map((d) => d.name).join(', ')}${heatmapGrid ? ', Heatmap Matrix' : ''}\nClick Download to generate locally in your browser.`;
        case 'mat':
          return `MATLAB Level 5 Binary File (.mat)\nVariables: ${project.datasets.length} double-precision series matrices\nClick Download to generate locally in your browser.`;
        case 'wpd-tar':
          return `WebPlotDigitizer v4.2 Compatible Archive (.tar.gz)\nContains: info.json, wpd.json, and figure image\nClick Download to generate locally in your browser.`;
      }
    } catch (err) {
      return `Preview unavailable: ${err instanceof Error ? err.message : 'Unknown error'}`;
    }
  }, [format, project, csvOptions, datasetFits, activeAxis, activeCurveFit, heatmapGrid]);

  const previewLineCount = useMemo(
    () => (previewText ? previewText.split('\n').length : 0),
    [previewText],
  );

  const handleCopy = async () => {
    if (activeSpec.binary) return;
    const text = format === 'json' ? serializeProjectJson(project) : previewText;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      showToast(`Copied ${activeSpec.label} to clipboard.`, 'verified');
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('Clipboard copy unavailable.', 'warn');
    }
  };

  const handleQuickCopyExcel = async () => {
    try {
      const tsv = exportTsv(project.datasets, project.axisSystems, csvOptions);
      await navigator.clipboard.writeText(tsv);
      setCopiedExcel(true);
      showToast('Copied tab-separated table for Excel / Sheets.', 'verified');
      if (quickCopyTimerRef.current !== null) window.clearTimeout(quickCopyTimerRef.current);
      quickCopyTimerRef.current = window.setTimeout(() => setCopiedExcel(false), 1800);
    } catch {
      showToast('Clipboard copy unavailable.', 'warn');
    }
  };

  const handleQuickDownloadCsv = () => {
    try {
      const csv = exportCsv(project.datasets, project.axisSystems, csvOptions);
      const filename = `${baseSlug}.csv`;
      triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
      showToast(`Downloaded ${filename}.`, 'verified');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CSV export failed.', 'error');
    }
  };

  const handleQuickDownloadPython = () => {
    try {
      const code = generatePythonMatplotlib(project.datasets, project.axisSystems, datasetFits);
      const filename = `${baseSlug}.py`;
      triggerBlobDownload(new Blob([code], { type: 'text/x-python;charset=utf-8' }), filename);
      showToast(`Downloaded ${filename}.`, 'verified');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Python export failed.', 'error');
    }
  };

  const handleQuickDownloadWpdTar = async () => {
    try {
      const bytes = await exportWpdTarArchive(project, { gzip: true });
      const filename = `${baseSlug}.tar.gz`;
      triggerBlobDownload(new Blob([bytes.slice()], { type: 'application/gzip' }), filename);
      showToast(`Downloaded ${filename}.`, 'verified');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'WPD archive export failed.', 'error');
    }
  };

  const handleDownload = async () => {
    try {
      let blob: Blob;
      if (format === 'xlsx') {
        const bytes = await exportXlsx(project.datasets, project.axisSystems, heatmapGrid);
        blob = new Blob([bytes.slice()], { type: activeSpec.mime });
      } else if (format === 'mat') {
        const bytes = exportMatBinary(project.datasets, project.axisSystems);
        blob = new Blob([bytes.slice()], { type: activeSpec.mime });
      } else if (format === 'wpd-tar') {
        const bytes = await exportWpdTarArchive(project, { gzip: true });
        blob = new Blob([bytes.slice()], { type: activeSpec.mime });
      } else if (format === 'json') {
        blob = new Blob([serializeProjectJson(project)], { type: activeSpec.mime });
      } else {
        blob = new Blob([previewText], { type: activeSpec.mime });
      }
      triggerBlobDownload(blob, suggestedFilename);
      showToast(`Downloaded ${suggestedFilename}.`, 'verified');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Export download failed.',
        'error',
      );
    }
  };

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
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-4xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-3.5">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Export data & scripts
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">
              Everything is generated locally in your browser, with spreadsheet-safe CSV and WebPlotDigitizer compatibility.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close export dialog"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Quick Export Preset Strip */}
        <div className="shrink-0 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 px-6 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-[11.5px] font-medium text-[var(--ink-secondary)]">
              Quick export
            </span>
            <button
              type="button"
              onClick={() => void handleQuickCopyExcel()}
              className={`rams-btn-subtle rams-btn-sm ${
                copiedExcel
                  ? 'bg-[var(--status-verified-bg)] text-[var(--status-verified)]'
                  : 'bg-[var(--bg-surface)]'
              }`}
            >
              {copiedExcel ? (
                <Check className="h-3.5 w-3.5 text-[var(--status-verified)]" aria-hidden="true" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
              )}
              <span>{copiedExcel ? 'Copied for Excel / Sheets' : 'Copy for Excel / Sheets'}</span>
            </button>
            <button
              type="button"
              onClick={handleQuickDownloadCsv}
              className="rams-btn-subtle rams-btn-sm bg-[var(--bg-surface)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
              <span>Download CSV</span>
            </button>
            <button
              type="button"
              onClick={handleQuickDownloadPython}
              className="rams-btn-subtle rams-btn-sm bg-[var(--bg-surface)]"
            >
              <Code2 className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
              <span>Download Python plot (.py)</span>
            </button>
            <button
              type="button"
              onClick={() => void handleQuickDownloadWpdTar()}
              className="rams-btn-subtle rams-btn-sm bg-[var(--bg-surface)]"
            >
              <Archive className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
              <span>Save WebPlotDigitizer (.tar.gz)</span>
            </button>
          </div>
        </div>

        {/* Two-Pane Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-hairline)] overflow-hidden md:grid-cols-[240px_1fr] md:divide-x md:divide-y-0">
          {/* Categorized Sidebar */}
          <nav
            aria-label="Export format categories"
            className="studio-scroll min-h-0 space-y-4 overflow-y-auto p-3.5 text-[12.5px]"
          >
            {(['Tabular and binary', 'Publication code', 'Project and interop'] as const).map(
              (grp) => (
                <div key={grp} className="space-y-0.5">
                  <div className="px-2.5 pb-1 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                    {grp}
                  </div>
                  {FORMAT_SPECS.filter((f) => f.group === grp).map((spec) => {
                    const active = format === spec.id;
                    return (
                      <button
                        key={spec.id}
                        type="button"
                        title={spec.description}
                        onClick={() => setFormat(spec.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-left transition-surface ${
                          active
                            ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]/65 hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="truncate">{spec.label}</span>
                        {active && (
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ),
            )}
          </nav>

          {/* Options + Plain Description + Spacious JetBrains Mono Code Well */}
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-5 text-[12px]">
            <p className="text-[12px] leading-snug text-[var(--ink-secondary)]">
              {activeSpec.description}
            </p>

            {(format === 'csv' || format === 'tsv') && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 tabular-nums">
                <label className="flex items-center gap-2 text-[var(--ink-secondary)]">
                  <span>Precision</span>
                  <input
                    type="number"
                    min={2}
                    max={12}
                    value={precision}
                    onChange={(e) =>
                      setPrecision(Math.max(2, Math.min(12, Number(e.target.value) || 6)))
                    }
                    className="rams-input rams-input-sm w-14 text-right"
                  />
                </label>

                <label className="flex items-center gap-2 text-[var(--ink-secondary)]">
                  <span>Sort</span>
                  <select
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value as SortOrder)}
                    className="rams-select rams-select-sm"
                  >
                    <option value="raw">Original order</option>
                    <option value="x-asc">X ascending</option>
                    <option value="x-desc">X descending</option>
                    <option value="y-asc">Y ascending</option>
                    <option value="y-desc">Y descending</option>
                    <option value="nearest-neighbor">Nearest neighbor</option>
                  </select>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={includeUncertainty}
                    onChange={(e) => setIncludeUncertainty(e.target.checked)}
                    className="rams-switch"
                  />
                  <span>Error bars</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={includeExcluded}
                    onChange={(e) => setIncludeExcluded(e.target.checked)}
                    className="rams-switch"
                  />
                  <span>Excluded</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-[var(--ink-primary)]">
                  <input
                    type="checkbox"
                    checked={includeComments}
                    onChange={(e) => setIncludeComments(e.target.checked)}
                    className="rams-switch"
                  />
                  <span>Header</span>
                </label>
              </div>
            )}

            {/* Code Well */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 px-3.5 py-2 tabular-nums">
                <span className="truncate font-medium text-[var(--ink-primary)]">
                  {suggestedFilename}
                </span>
                <span className="rams-badge shrink-0">
                  {activeSpec.binary ? 'Binary container' : `${previewLineCount} lines`}
                </span>
              </div>
              <pre className="font-code studio-scroll m-0 min-h-0 flex-1 overflow-auto bg-[var(--bg-canvas)]/55 p-4 text-[12px] leading-relaxed text-[var(--ink-primary)]">
                {previewText}
              </pre>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-hairline)] px-6 py-3.5">
          <div>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="rams-btn-subtle rams-btn-sm"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Import .pdproj / WPD .tar</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,.tar,.gz,.tgz"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void ingestFile(f).then(() => closeModal());
                }
                e.target.value = '';
              }}
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeModal}
              className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
            >
              Close
            </button>
            {!activeSpec.binary && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                className={`rams-btn-subtle rams-btn-sm ${
                  copied ? 'bg-[var(--status-verified-bg)] text-[var(--status-verified)]' : ''
                }`}
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--status-verified)]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDownload()}
              className="rams-btn-primary rams-btn-sm px-4"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download {activeSpec.ext}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
