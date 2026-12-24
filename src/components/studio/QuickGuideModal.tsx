import { X } from 'lucide-react';
import { useEffect, useId } from 'react';
import { useStudioStore } from '../../store/studioStore.ts';

const GUIDE_SHORTCUTS = [
  { keys: ['Ctrl', 'V'], label: 'Paste figure from clipboard' },
  { keys: ['Ctrl', 'K'], label: 'Open command palette' },
  { keys: ['Shift + drag'], label: 'Select & delete stray points' },
  { keys: ['Ctrl', 'Z'], label: 'Undo any edit' },
  { keys: ['Right-drag'], label: 'Pan canvas anytime' },
  { keys: ['Tab'], label: 'Toggle Data & Fit sheet' },
];

export function QuickGuideModal() {
  const setQuickGuideOpen = useStudioStore((s) => s.setQuickGuideOpen);
  const uid = useId();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setQuickGuideOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [setQuickGuideOpen]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      className="fixed inset-0 z-[50] flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-[6px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) setQuickGuideOpen(false);
      }}
    >
      <div
        className="glass-island-strong flex max-h-[88dvh] w-full max-w-3xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="m-0 text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              30-second quick guide
            </h2>
            <p className="m-0 mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
              Three clean steps from any figure image to verified coordinates and curve fits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setQuickGuideOpen(false)}
            aria-label="Close quick guide"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body: 3 visual steps + essential shortcuts */}
        <div className="studio-scroll flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-6">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            {/* Step 1: Calibrate */}
            <article className="studio-guide-card">
              <div className="studio-guide-diagram" aria-hidden="true">
                <svg viewBox="0 0 180 96" className="h-full w-full">
                  <rect
                    x="30"
                    y="16"
                    width="126"
                    height="62"
                    rx="2"
                    fill="none"
                    stroke="var(--border-strong)"
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1="30"
                    y1="78"
                    x2="156"
                    y2="78"
                    stroke="var(--ink-primary)"
                    strokeWidth="1.7"
                  />
                  <line
                    x1="30"
                    y1="16"
                    x2="30"
                    y2="78"
                    stroke="var(--ink-primary)"
                    strokeWidth="1.7"
                  />
                  {/* 4 Signal Orange calibration pins */}
                  <circle cx="30" cy="78" r="4.5" fill="var(--accent)" />
                  <circle cx="156" cy="78" r="4.5" fill="var(--accent)" />
                  <circle cx="30" cy="16" r="4.5" fill="var(--accent)" />
                  <circle
                    cx="30"
                    cy="78"
                    r="8.5"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.2"
                    opacity="0.45"
                  />
                  <text
                    x="22"
                    y="91"
                    fontSize="9.5"
                    fontWeight="600"
                    fill="var(--ink-secondary)"
                  >
                    X1
                  </text>
                  <text
                    x="148"
                    y="91"
                    fontSize="9.5"
                    fontWeight="600"
                    fill="var(--ink-secondary)"
                  >
                    X2
                  </text>
                  <text
                    x="11"
                    y="79"
                    fontSize="9.5"
                    fontWeight="600"
                    fill="var(--ink-secondary)"
                  >
                    Y1
                  </text>
                  <text
                    x="11"
                    y="20"
                    fontSize="9.5"
                    fontWeight="600"
                    fill="var(--ink-secondary)"
                  >
                    Y2
                  </text>
                </svg>
              </div>
              <div className="flex flex-col gap-1 px-3.5 pb-3.5 pt-2.5">
                <div className="flex items-center gap-2">
                  <span className="studio-guide-step-num">1</span>
                  <h3 className="m-0 text-[13px] font-semibold text-[var(--ink-primary)]">
                    Calibrate axes
                  </h3>
                </div>
                <p className="m-0 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                  Accept auto-detected axes or click 4 known ticks, then type values and press Enter to advance.
                </p>
              </div>
            </article>

            {/* Step 2: Extract */}
            <article className="studio-guide-card">
              <div className="studio-guide-diagram" aria-hidden="true">
                <svg viewBox="0 0 180 96" className="h-full w-full">
                  <line
                    x1="22"
                    y1="78"
                    x2="158"
                    y2="78"
                    stroke="var(--border-strong)"
                    strokeWidth="1.2"
                  />
                  <line
                    x1="22"
                    y1="16"
                    x2="22"
                    y2="78"
                    stroke="var(--border-strong)"
                    strokeWidth="1.2"
                  />
                  <path
                    d="M 28 36 C 58 46, 102 58, 154 68"
                    fill="none"
                    stroke="var(--series-2)"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                  {[
                    [42, 41],
                    [74, 51],
                    [112, 60],
                    [144, 66],
                  ].map(([cx, cy], idx) => (
                    <circle
                      key={`s2-${idx}`}
                      cx={cx}
                      cy={cy}
                      r="2.4"
                      fill="var(--bg-surface)"
                      stroke="var(--series-2)"
                      strokeWidth="1.4"
                    />
                  ))}
                  <path
                    d="M 28 66 C 54 58, 72 22, 94 24 C 116 26, 130 56, 154 62"
                    fill="none"
                    stroke="var(--series-1)"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                  />
                  {[
                    [34, 64],
                    [54, 51],
                    [74, 29],
                    [94, 24],
                    [114, 38],
                    [134, 55],
                    [150, 61],
                  ].map(([cx, cy], idx) => (
                    <circle
                      key={idx}
                      cx={cx}
                      cy={cy}
                      r="3.2"
                      fill="var(--bg-surface)"
                      stroke="var(--accent)"
                      strokeWidth="1.6"
                    />
                  ))}
                  {/* Snap crosshair + magnifier ring highlight */}
                  <circle
                    cx="94"
                    cy="24"
                    r="9"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.3"
                    strokeDasharray="2.5 2"
                  />
                  <line
                    x1="94"
                    y1="12"
                    x2="94"
                    y2="17"
                    stroke="var(--accent)"
                    strokeWidth="1.2"
                  />
                  <line
                    x1="94"
                    y1="31"
                    x2="94"
                    y2="36"
                    stroke="var(--accent)"
                    strokeWidth="1.2"
                  />
                  <line
                    x1="82"
                    y1="24"
                    x2="87"
                    y2="24"
                    stroke="var(--accent)"
                    strokeWidth="1.2"
                  />
                  <line
                    x1="101"
                    y1="24"
                    x2="106"
                    y2="24"
                    stroke="var(--accent)"
                    strokeWidth="1.2"
                  />
                </svg>
              </div>
              <div className="flex flex-col gap-1 px-3.5 pb-3.5 pt-2.5">
                <div className="flex items-center gap-2">
                  <span className="studio-guide-step-num">2</span>
                  <h3 className="m-0 text-[13px] font-semibold text-[var(--ink-primary)]">
                    Auto or manual extraction
                  </h3>
                </div>
                <p className="m-0 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                  Click any curve or scatter dot to auto-extract, or switch to Manual for magnetic-snap clicking with a live magnifier.
                </p>
              </div>
            </article>

            {/* Step 3: Fit & Export */}
            <article className="studio-guide-card">
              <div className="studio-guide-diagram" aria-hidden="true">
                <svg viewBox="0 0 180 96" className="h-full w-full">
                  <line
                    x1="20"
                    y1="76"
                    x2="106"
                    y2="76"
                    stroke="var(--border-strong)"
                    strokeWidth="1.2"
                  />
                  <line
                    x1="20"
                    y1="18"
                    x2="20"
                    y2="76"
                    stroke="var(--border-strong)"
                    strokeWidth="1.2"
                  />
                  <path
                    d="M 24 68 Q 52 54, 66 26 T 102 64"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.8"
                  />
                  {[
                    [26, 66],
                    [42, 56],
                    [58, 34],
                    [72, 28],
                    [86, 46],
                    [99, 62],
                  ].map(([cx, cy], idx) => (
                    <circle
                      key={idx}
                      cx={cx}
                      cy={cy}
                      r="2.6"
                      fill="var(--series-1)"
                    />
                  ))}
                  {/* Mini table / export rows */}
                  <rect
                    x="116"
                    y="20"
                    width="46"
                    height="56"
                    rx="5"
                    fill="var(--bg-surface)"
                    stroke="var(--border-strong)"
                    strokeWidth="1"
                  />
                  <line
                    x1="123"
                    y1="32"
                    x2="155"
                    y2="32"
                    stroke="var(--status-verified)"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <line
                    x1="123"
                    y1="44"
                    x2="152"
                    y2="44"
                    stroke="var(--ink-tertiary)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                  <line
                    x1="123"
                    y1="54"
                    x2="149"
                    y2="54"
                    stroke="var(--ink-tertiary)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                  <line
                    x1="123"
                    y1="64"
                    x2="153"
                    y2="64"
                    stroke="var(--ink-tertiary)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <div className="flex flex-col gap-1 px-3.5 pb-3.5 pt-2.5">
                <div className="flex items-center gap-2">
                  <span className="studio-guide-step-num">3</span>
                  <h3 className="m-0 text-[13px] font-semibold text-[var(--ink-primary)]">
                    Fit &amp; export
                  </h3>
                </div>
                <p className="m-0 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                  Click any point on canvas to refine, run Auto-fit in Data &amp; Fit, and copy CSV, Excel, or Python.
                </p>
              </div>
            </article>
          </div>

          {/* Essential shortcuts strip */}
          <div className="rounded-[12px] bg-[var(--bg-subtle)] px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
                Everyday shortcuts
              </span>
              <span className="text-[11px] text-[var(--ink-tertiary)]">
                Double-click outside the figure to zoom to fit
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {GUIDE_SHORTCUTS.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-3 rounded-[8px] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px]"
                >
                  <span className="text-[var(--ink-secondary)]">{item.label}</span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd key={k} className="rams-kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-hairline)] px-6 py-3.5">
          <span className="text-[11.5px] text-[var(--ink-tertiary)]">
            All processing stays local in your browser with automatic session recovery.
          </span>
          <button
            type="button"
            onClick={() => setQuickGuideOpen(false)}
            className="rams-btn-primary rams-btn-sm px-5"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
