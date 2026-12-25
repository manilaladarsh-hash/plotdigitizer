import {
  Check,
  ChevronDown,
  Download,
  FilePlus2,
  FileSpreadsheet,
  FolderOpen,
  HelpCircle,
  Layers,
  PanelRight,
  Redo2,
  Search,
  SlidersHorizontal,
  Undo2,
  Upload,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFileIngestion } from '../../hooks/useFileIngestion.ts';
import { getActiveAxis, useStudioStore } from '../../store/studioStore.ts';
import { BrandMark, ThemeToggle } from '../common/index.ts';

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function TopFloatingBar() {
  const theme = useStudioStore((s) => s.theme);
  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const hasImage = useStudioStore((s) => Boolean(s.project.imageDataUrl));
  const title = useStudioStore((s) => s.project.title);
  const setProjectTitle = useStudioStore((s) => s.setProjectTitle);
  const clearImage = useStudioStore((s) => s.clearImage);

  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeCurveFit = useStudioStore((s) => s.activeCurveFit);
  const imageEdits = useStudioStore((s) => s.project.imageEdits);

  const activeInspectorTab = useStudioStore((s) => s.activeInspectorTab);
  const setActiveInspectorTab = useStudioStore((s) => s.setActiveInspectorTab);
  const inspectorOpen = useStudioStore((s) => s.inspectorOpen);
  const setInspectorOpen = useStudioStore((s) => s.setInspectorOpen);
  const toggleInspector = useStudioStore((s) => s.toggleInspector);
  const dataSheetOpen = useStudioStore((s) => s.dataSheetOpen);
  const setDataSheetOpen = useStudioStore((s) => s.setDataSheetOpen);
  const toggleDataSheet = useStudioStore((s) => s.toggleDataSheet);
  const toggleCommandPalette = useStudioStore((s) => s.toggleCommandPalette);

  const canUndo = useStudioStore((s) => s.canUndo);
  const canRedo = useStudioStore((s) => s.canRedo);
  const lastUndoLabel = useStudioStore((s) => s.lastUndoLabel);
  const lastRedoLabel = useStudioStore((s) => s.lastRedoLabel);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const openModal = useStudioStore((s) => s.openModal);
  const setQuickGuideOpen = useStudioStore((s) => s.setQuickGuideOpen);

  const ingestFile = useFileIngestion();

  const [filesOpen, setFilesOpen] = useState(false);
  const filesMenuRef = useRef<HTMLDivElement | null>(null);
  const openFileInputRef = useRef<HTMLInputElement | null>(null);
  const importWpdInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputId = useId();
  const isMac = useMemo(() => detectMacPlatform(), []);

  const activeAxis = useMemo(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  const totalPoints = useMemo(
    () => datasets.reduce((sum, ds) => sum + ds.points.length, 0),
    [datasets],
  );

  const hasImageEdits =
    imageEdits.rotationDeg !== 0 ||
    Math.abs(imageEdits.fineRotationDeg ?? 0) >= 0.05 ||
    Boolean(imageEdits.cropRect) ||
    imageEdits.flipH ||
    imageEdits.flipV ||
    imageEdits.brightness !== 0 ||
    imageEdits.contrast !== 0 ||
    imageEdits.invert ||
    imageEdits.grayscale ||
    imageEdits.gridRemoved;

  useEffect(() => {
    if (!filesOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (filesMenuRef.current && !filesMenuRef.current.contains(e.target as Node)) {
        setFilesOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilesOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [filesOpen]);

  const calibrateStepActive =
    inspectorOpen && !dataSheetOpen && activeInspectorTab === 'calibrate';
  const extractStepActive =
    inspectorOpen &&
    !dataSheetOpen &&
    (activeInspectorTab === 'extract' || activeInspectorTab === 'heatmap');
  const dataStepActive = dataSheetOpen;

  return (
    <header
      className="studio-topbar-wrap"
      aria-label="Floating workspace navigation"
    >
      {/* Left Floating Island: BrandMark, Figure Title, Files Menu, Undo/Redo */}
      <div className="studio-topbar-slot-left">
        <div className="studio-topbar-island glass-pill">
          <span className="hidden sm:inline-flex">
            <BrandMark compact onClick={clearImage} />
          </span>
          <span className="inline-flex sm:hidden">
            <BrandMark compact iconOnly onClick={clearImage} />
          </span>

          {hasImage && (
            <>
              <span aria-hidden="true" className="studio-topbar-divider hidden md:inline-block" />
              <label htmlFor={titleInputId} className="sr-only">
                Project title
              </label>
              <input
                id={titleInputId}
                type="text"
                value={title}
                onChange={(e) => setProjectTitle(e.target.value)}
                aria-label="Project title"
                className="studio-title-input hidden md:block"
              />
            </>
          )}

          <span aria-hidden="true" className="studio-topbar-divider" />

          {/* Quiet Files Menu */}
          <div className="relative" ref={filesMenuRef}>
            <button
              type="button"
              onClick={() => setFilesOpen((v) => !v)}
              aria-expanded={filesOpen}
              aria-haspopup="menu"
              aria-label="Files menu"
              className="rams-btn-ghost rams-btn-sm h-8 rounded-[var(--radius-pill)] px-2 sm:px-2.5 text-[var(--ink-primary)]"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
              <span className="hidden sm:inline">Files</span>
              <ChevronDown className="h-3 w-3 text-[var(--ink-tertiary)]" aria-hidden="true" />
            </button>

            {filesOpen && (
              <div
                role="menu"
                className="glass-popover absolute left-0 top-[calc(100%+8px)] z-[var(--z-popover)] w-56 p-1.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFilesOpen(false);
                    openFileInputRef.current?.click();
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <FolderOpen className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Open image or PDF</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFilesOpen(false);
                    openModal('samples');
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                    <span>Browse 8 specimens</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setFilesOpen(false);
                    importWpdInputRef.current?.click();
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <Upload className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>Import WPD .tar / .json</span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => {
                    setFilesOpen(false);
                    openModal('importData');
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <FileSpreadsheet
                      className="h-3.5 w-3.5 text-[var(--ink-secondary)]"
                      aria-hidden="true"
                    />
                    <span>Overlay CSV / paste data</span>
                  </span>
                </button>

                <hr className="rams-divider my-1.5" />

                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => {
                    setFilesOpen(false);
                    openModal('imageEdits');
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal
                      className="h-3.5 w-3.5 text-[var(--ink-secondary)]"
                      aria-hidden="true"
                    />
                    <span>Image edits</span>
                  </span>
                  {hasImageEdits && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                    />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => {
                    setFilesOpen(false);
                    clearImage();
                  }}
                  className="studio-menu-item"
                >
                  <span className="inline-flex items-center gap-2">
                    <FilePlus2 className="h-3.5 w-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                    <span>New blank</span>
                  </span>
                </button>
              </div>
            )}

            <input
              ref={openFileInputRef}
              type="file"
              accept="image/*,.svg,.pdf,.json,.pdproj.json,.tar,.tar.gz,.tgz"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void ingestFile(file);
                e.target.value = '';
              }}
            />
            <input
              ref={importWpdInputRef}
              type="file"
              accept=".json,.pdproj.json,.tar,.tar.gz,.tgz"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void ingestFile(file);
                e.target.value = '';
              }}
            />
          </div>

          {hasImage && (
            <>
              <span aria-hidden="true" className="studio-topbar-divider" />
              <div className="inline-flex items-center gap-0.5">
                <span className="rams-tooltip-host">
                  <button
                    type="button"
                    onClick={undo}
                    disabled={!canUndo}
                    aria-label={
                      lastUndoLabel ? `Undo: ${lastUndoLabel}` : 'Undo last action'
                    }
                    className="rams-icon-btn h-8 w-8 rounded-[var(--radius-pill)]"
                  >
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <span
                    role="tooltip"
                    className="rams-tooltip"
                    data-pos="bottom"
                    data-align="left"
                  >
                    <span className="rams-tooltip-head">
                      <span>Undo</span>
                      <kbd className="rams-kbd">{isMac ? '\u2318Z' : 'Ctrl+Z'}</kbd>
                    </span>
                    <span className="rams-tooltip-desc">
                      {lastUndoLabel ? lastUndoLabel : 'Nothing to undo yet'}
                    </span>
                  </span>
                </span>

                <span className="rams-tooltip-host">
                  <button
                    type="button"
                    onClick={redo}
                    disabled={!canRedo}
                    aria-label={
                      lastRedoLabel
                        ? `Redo: ${lastRedoLabel}`
                        : 'Redo last undone action'
                    }
                    className="rams-icon-btn h-8 w-8 rounded-[var(--radius-pill)]"
                  >
                    <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <span
                    role="tooltip"
                    className="rams-tooltip"
                    data-pos="bottom"
                    data-align="left"
                  >
                    <span className="rams-tooltip-head">
                      <span>Redo</span>
                      <kbd className="rams-kbd">
                        {isMac ? '\u21E7\u2318Z' : 'Ctrl+Shift+Z'}
                      </kbd>
                    </span>
                    <span className="rams-tooltip-desc">
                      {lastRedoLabel ? lastRedoLabel : 'Nothing to redo'}
                    </span>
                  </span>
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Center Floating Island: Interactive 3-Step Workflow Pill */}
      <div className="studio-topbar-slot-center">
        {hasImage && (
          <nav
            aria-label="Digitization workflow"
            className="studio-workflow-pill glass-pill"
          >
            <button
              type="button"
              onClick={() => {
                setActiveInspectorTab('calibrate');
                setInspectorOpen(true);
                setDataSheetOpen(false);
              }}
              aria-pressed={calibrateStepActive}
              className={`studio-workflow-step ${
                calibrateStepActive ? 'studio-workflow-step-active' : ''
              }`}
            >
              {activeAxis.quality.isValid ? (
                <span aria-label="Calibrated" className="studio-step-check">
                  <Check className="h-2.5 w-2.5" strokeWidth={2.75} aria-hidden="true" />
                </span>
              ) : (
                <span aria-hidden="true" className="studio-step-num">
                  1
                </span>
              )}
              <span>Calibrate</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveInspectorTab('extract');
                setInspectorOpen(true);
                setDataSheetOpen(false);
              }}
              aria-pressed={extractStepActive}
              className={`studio-workflow-step ${
                extractStepActive ? 'studio-workflow-step-active' : ''
              }`}
            >
              {totalPoints > 0 ? (
                <span aria-label="Points extracted" className="studio-step-check">
                  <Check className="h-2.5 w-2.5" strokeWidth={2.75} aria-hidden="true" />
                </span>
              ) : (
                <span aria-hidden="true" className="studio-step-num">
                  2
                </span>
              )}
              <span>Extract</span>
              {totalPoints > 0 && (
                <span className="studio-workflow-count">{totalPoints}</span>
              )}
            </button>

            <button
              type="button"
              onClick={toggleDataSheet}
              aria-pressed={dataStepActive}
              className={`studio-workflow-step ${
                dataStepActive ? 'studio-workflow-step-active' : ''
              }`}
            >
              <span aria-hidden="true" className="studio-step-num">
                3
              </span>
              <span>Data &amp; Fit</span>
              {activeCurveFit && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                />
              )}
            </button>
          </nav>
        )}
      </div>

      {/* Right Floating Island: Cmd+K Search, Quick Guide, Inspector Toggle, ThemeToggle, Carbon Export */}
      <div className="studio-topbar-slot-right">
        <div className="studio-topbar-island glass-pill">
          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={toggleCommandPalette}
              aria-label="Open command palette"
              className="studio-cmd-trigger"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <kbd className="rams-kbd hidden sm:inline-flex">
                {isMac ? '\u2318K' : 'Ctrl K'}
              </kbd>
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="bottom"
              data-align="right"
            >
              <span className="rams-tooltip-head">
                <span>Command palette</span>
                <kbd className="rams-kbd">{isMac ? '\u2318K' : 'Ctrl+K'}</kbd>
              </span>
              <span className="rams-tooltip-desc">
                Search tools, fits, and exports by name
              </span>
            </span>
          </span>

          <span className="rams-tooltip-host">
            <button
              type="button"
              onClick={() => setQuickGuideOpen(true)}
              aria-label="Open 30-second quick guide"
              className="rams-icon-btn h-8 w-8 rounded-[var(--radius-pill)]"
            >
              <HelpCircle className="h-4 w-4" aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              className="rams-tooltip"
              data-pos="bottom"
              data-align="right"
            >
              <span className="rams-tooltip-head">
                <span>Quick guide</span>
              </span>
              <span className="rams-tooltip-desc">
                3-step visual walkthrough and key shortcuts
              </span>
            </span>
          </span>

          {hasImage && (
            <span className="rams-tooltip-host">
              <button
                type="button"
                onClick={toggleInspector}
                aria-pressed={inspectorOpen}
                aria-label={
                  inspectorOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'
                }
                className={`rams-icon-btn h-8 w-8 rounded-[var(--radius-pill)] ${
                  inspectorOpen ? 'is-active' : ''
                }`}
              >
                <PanelRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <span
                role="tooltip"
                className="rams-tooltip"
                data-pos="bottom"
                data-align="right"
              >
                <span className="rams-tooltip-head">
                  <span>{inspectorOpen ? 'Hide inspector' : 'Show inspector'}</span>
                  <kbd className="rams-kbd">I</kbd>
                </span>
                <span className="rams-tooltip-desc">
                  Toggle calibration and curve extraction controls
                </span>
              </span>
            </span>
          )}

          <ThemeToggle theme={theme} onToggle={toggleTheme} />

          {hasImage && (
            <span className="rams-tooltip-host">
              <button
                type="button"
                onClick={() => openModal('export')}
                aria-label="Export digitized data and scripts"
                className="rams-btn-primary h-8 rounded-[var(--radius-pill)] px-2.5 sm:px-3 text-[12px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Export</span>
              </button>
              <span
                role="tooltip"
                className="rams-tooltip"
                data-pos="bottom"
                data-align="right"
              >
                <span className="rams-tooltip-head">
                  <span>Export data</span>
                </span>
                <span className="rams-tooltip-desc">
                  Download CSV, Excel, Python, MATLAB, or WPD archive
                </span>
              </span>
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
