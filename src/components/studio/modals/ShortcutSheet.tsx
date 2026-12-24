import { X } from 'lucide-react';
import { useId } from 'react';
import { useStudioStore } from '../../../store/studioStore.ts';

interface ShortcutGroup {
  title: string;
  items: Array<{ keys: string[]; action: string }>;
}

const GROUPS: ShortcutGroup[] = [
  {
    title: 'Workspace & navigation',
    items: [
      { keys: ['Ctrl', 'K'], action: 'Open spotlight command palette' },
      { keys: ['I'], action: 'Toggle floating inspector panel' },
      { keys: ['Tab'], action: 'Toggle Data & Fit sheet' },
      { keys: ['V'], action: 'Select and pan tool' },
      { keys: ['Space', 'Drag'], action: 'Temporary hand pan' },
      { keys: ['+', '-'], action: 'Cursor-centered smooth zoom' },
      { keys: ['0'], action: 'Fit figure to viewport' },
      { keys: ['Ctrl', 'V'], action: 'Paste figure from clipboard' },
    ],
  },
  {
    title: 'Calibration & metrology',
    items: [
      { keys: ['A'], action: 'Place or drag axis calibration pins' },
      { keys: ['C'], action: 'Calibrate heatmap colorbar strip' },
      { keys: ['D'], action: 'Measure distance, polyline, angle, area, circle' },
      { keys: ['O'], action: 'Toggle curve-fit verification overlay' },
      { keys: ['\\'], action: 'Toggle extended canvas crosshair' },
    ],
  },
  {
    title: 'Extraction & masking',
    items: [
      { keys: ['P'], action: 'Place manual data point' },
      { keys: ['S'], action: 'Toggle magnetic marker snap' },
      { keys: ['Alt'], action: 'Temporarily bypass magnetic snap' },
      { keys: ['B', 'M', 'L'], action: 'Box, Brush, and Lasso selection masks' },
      { keys: ['W', 'E'], action: 'CIELAB Magic Wand and Mask Eraser' },
      { keys: ['T'], action: 'Guided shortest-path curve trace' },
      { keys: ['R'], action: 'Edit draggable error bar T-caps' },
    ],
  },
  {
    title: 'Editing & history',
    items: [
      { keys: ['Ctrl', 'Z'], action: 'Unified undo (axes, data, masks, edits)' },
      { keys: ['Ctrl', 'Shift', 'Z'], action: 'Unified redo' },
      { keys: ['Arrows'], action: 'Nudge selected pin or point by 1 px' },
      { keys: ['Shift', 'Arrows'], action: 'Nudge selected pin or point by 10 px' },
      { keys: ['[', ']'], action: 'Select previous or next point in series' },
      { keys: ['Del'], action: 'Delete selected point or calibration pin' },
      { keys: ['Enter', 'Esc'], action: 'Commit active trace or dismiss popover' },
    ],
  },
];

export function ShortcutSheet() {
  const closeModal = useStudioStore((s) => s.closeModal);
  const uid = useId();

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
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-2xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Keyboard shortcuts
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
              Precision controls for calibration, extraction, and verification.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close keyboard shortcuts"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-scroll grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 text-[12px] sm:grid-cols-2">
          {GROUPS.map((grp) => (
            <div key={grp.title} className="space-y-2">
              <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                {grp.title}
              </h3>
              <div className="divide-y divide-[var(--border-hairline)]">
                {grp.items.map((it) => (
                  <div
                    key={it.action}
                    className="flex items-center justify-between gap-3 py-2"
                  >
                    <span className="text-[var(--ink-secondary)]">{it.action}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {it.keys.map((k) => (
                        <kbd key={k} className="rams-kbd">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 justify-end border-t border-[var(--border-hairline)] px-6 py-3.5">
          <button
            type="button"
            onClick={closeModal}
            className="rams-btn-primary rams-btn-sm px-5"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
