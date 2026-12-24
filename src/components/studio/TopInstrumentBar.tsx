import {
  ChevronDown,
  Download,
  FolderOpen,
  Plus,
  Redo2,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { BrandMark, ThemeToggle } from '../common/index.ts';
import { useFileIngestion } from '../../hooks/useFileIngestion.ts';
import { PLOT_TYPE_LIST } from '../../store/constants.ts';
import { useStudioStore } from '../../store/studioStore.ts';

export interface TopInstrumentBarProps {
  onNavigateHome: () => void;
}

export function TopInstrumentBar({ onNavigateHome }: TopInstrumentBarProps) {
  const theme = useStudioStore((s) => s.theme);
  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const title = useStudioStore((s) => s.project.title);
  const setProjectTitle = useStudioStore((s) => s.setProjectTitle);
  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const selectAxisSystem = useStudioStore((s) => s.selectAxisSystem);
  const addAxisSystem = useStudioStore((s) => s.addAxisSystem);
  const addDualYAxis = useStudioStore((s) => s.addDualYAxis);
  const canUndo = useStudioStore((s) => s.canUndo);
  const canRedo = useStudioStore((s) => s.canRedo);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const openModal = useStudioStore((s) => s.openModal);
  const imageEdits = useStudioStore((s) => s.project.imageEdits);

  const ingestFile = useFileIngestion();

  const [axisMenuOpen, setAxisMenuOpen] = useState(false);
  const [loadMenuOpen, setLoadMenuOpen] = useState(false);
  const axisMenuRef = useRef<HTMLDivElement | null>(null);
  const loadMenuRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  const titleInputId = useId();
  const axisSelectId = useId();

  const hasImageEdits =
    imageEdits.rotationDeg !== 0 ||
    imageEdits.flipH ||
    imageEdits.flipV ||
    imageEdits.brightness !== 0 ||
    imageEdits.contrast !== 0 ||
    imageEdits.invert ||
    imageEdits.grayscale ||
    imageEdits.gridRemoved;

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (axisMenuRef.current && target && !axisMenuRef.current.contains(target)) {
        setAxisMenuOpen(false);
      }
      if (loadMenuRef.current && target && !loadMenuRef.current.contains(target)) {
        setLoadMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, []);

  return (
    <header
      className="studio-top-bar flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 select-none"
      aria-label="Studio instrument bar"
    >
      {/* Left: BrandMark | editable project title | active AxisSystem switcher + quiet + Axis */}
      <div className="flex min-w-0 items-center gap-2.5">
        <BrandMark compact onClick={onNavigateHome} />

        <span aria-hidden="true" className="studio-bar-divider" />

        <label htmlFor={titleInputId} className="sr-only">
          Project title
        </label>
        <input
          id={titleInputId}
          type="text"
          value={title}
          onChange={(e) => setProjectTitle(e.target.value)}
          aria-label="Project title"
          className="h-7 w-44 min-w-[110px] truncate rounded-[var(--radius-xs)] border border-transparent bg-transparent px-1.5 text-[var(--text-sm)] font-medium text-[var(--ink-primary)] transition-surface hover:border-[var(--border-hairline)] focus:border-[var(--accent)] focus:bg-[var(--bg-ground)] focus:outline-none sm:w-56"
        />

        <span aria-hidden="true" className="studio-bar-divider hidden md:inline-block" />

        <div className="hidden items-center gap-1.5 md:flex">
          <label htmlFor={axisSelectId} className="sr-only">
            Active axis system
          </label>
          <select
            id={axisSelectId}
            value={activeAxisSystemId}
            onChange={(e) => selectAxisSystem(e.target.value)}
            aria-label="Active axis system"
            className="pd-select max-w-[216px]"
          >
            {axisSystems.map((ax) => (
              <option key={ax.id} value={ax.id}>
                {ax.name}
              </option>
            ))}
          </select>

          <div className="relative" ref={axisMenuRef}>
            <button
              type="button"
              onClick={() => setAxisMenuOpen((v) => !v)}
              aria-expanded={axisMenuOpen}
              aria-haspopup="menu"
              aria-label="Add axis or Dual-Y system"
              title="Add axis system or Dual-Y axis"
              className="pd-btn-quiet studio-bar-action text-[var(--ink-primary)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Axis</span>
              <ChevronDown className="h-3 w-3 text-[var(--ink-secondary)]" aria-hidden="true" />
            </button>

            {axisMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-[calc(100%+4px)] z-40 w-60 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-floating)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    addDualYAxis();
                    setAxisMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between rounded-[var(--radius-xs)] px-2.5 py-1.5 text-left text-[var(--text-studio-xs)] font-semibold text-[var(--accent)] transition-surface hover:bg-[var(--accent-subtle)]"
                >
                  <span>Add Dual-Y axis (shared X)</span>
                </button>
                <hr className="pd-divider my-1" />
                {PLOT_TYPE_LIST.map((pt) => (
                  <button
                    key={pt.value}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      addAxisSystem(pt.value);
                      setAxisMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-[var(--radius-xs)] px-2.5 py-1.5 text-left text-[var(--text-studio-xs)] text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-subtle)]"
                  >
                    <span>{pt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right: Undo/Redo | Image edits, Load figure | ThemeToggle | Primary Export */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            aria-label="Undo last action"
            title="Undo (Ctrl+Z)"
            className="pd-btn-quiet studio-bar-icon-btn text-[var(--ink-primary)]"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canRedo}
            aria-label="Redo last undone action"
            title="Redo (Ctrl+Shift+Z)"
            className="pd-btn-quiet studio-bar-icon-btn text-[var(--ink-primary)]"
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <span aria-hidden="true" className="studio-bar-divider" />

        <button
          type="button"
          onClick={() => openModal('imageEdits')}
          aria-label="Open non-destructive image edits"
          title="Rotate, flip, contrast, invert, and remove grid"
          className={`pd-btn-quiet studio-bar-action ${
            hasImageEdits
              ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
              : 'text-[var(--ink-primary)]'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden lg:inline">Image edits</span>
        </button>

        {/* Load figure dropdown */}
        <div className="relative" ref={loadMenuRef}>
          <button
            type="button"
            onClick={() => setLoadMenuOpen((v) => !v)}
            aria-expanded={loadMenuOpen}
            aria-haspopup="menu"
            aria-label="Load image, sample plot, or PDF"
            title="Load image, sample figure, PDF page, or WPD project"
            className="pd-btn-quiet studio-bar-action text-[var(--ink-primary)]"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Load figure</span>
            <ChevronDown className="h-3 w-3 text-[var(--ink-secondary)]" aria-hidden="true" />
          </button>

          {loadMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-[calc(100%+4px)] z-40 w-56 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-floating)]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setLoadMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex w-full items-center justify-between rounded-[var(--radius-xs)] px-2.5 py-1.5 text-left text-[var(--text-studio-xs)] text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-subtle)]"
              >
                <span>Open image or project</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setLoadMenuOpen(false);
                  pdfInputRef.current?.click();
                }}
                className="flex w-full items-center justify-between rounded-[var(--radius-xs)] px-2.5 py-1.5 text-left text-[var(--text-studio-xs)] text-[var(--ink-primary)] transition-surface hover:bg-[var(--bg-subtle)]"
              >
                <span>Crop from PDF document</span>
              </button>
              <hr className="pd-divider my-1" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setLoadMenuOpen(false);
                  openModal('samples');
                }}
                className="flex w-full items-center justify-between rounded-[var(--radius-xs)] px-2.5 py-1.5 text-left text-[var(--text-studio-xs)] font-semibold text-[var(--accent)] transition-surface hover:bg-[var(--accent-subtle)]"
              >
                <span>Browse 8 sample figures</span>
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf,.json,.tar,.gz,.tgz"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void ingestFile(file);
              e.target.value = '';
            }}
          />
          <input
            ref={pdfInputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void ingestFile(file);
              e.target.value = '';
            }}
          />
        </div>

        <span aria-hidden="true" className="studio-bar-divider" />

        <ThemeToggle theme={theme} onToggle={toggleTheme} />

        {/* Single primary Viridian/Emerald CTA */}
        <button
          type="button"
          onClick={() => openModal('export')}
          aria-label="Export digitized data and scripts"
          title="Export CSV, Excel, MATLAB, Python, R, LaTeX, or WPD archive"
          className="pd-btn-primary studio-bar-action px-3"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
