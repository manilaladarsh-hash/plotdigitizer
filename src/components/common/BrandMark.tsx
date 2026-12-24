import './common.css';

export interface BrandMarkProps {
  compact?: boolean;
  iconOnly?: boolean;
  onClick?: () => void;
}

export function BrandMark({ compact = false, iconOnly = false, onClick }: BrandMarkProps) {
  const iconSize = compact ? 22 : 24;
  const content = (
    <>
      <svg
        className="pd-brand-reticle"
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        {/* Minimalist Dieter Rams precision instrument ring */}
        <circle
          cx="12"
          cy="12"
          r="9"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeOpacity="0.9"
        />
        {/* Clean orthogonal crosshair graduations */}
        <line
          x1="12"
          y1="1.5"
          x2="12"
          y2="6.25"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <line
          x1="12"
          y1="17.75"
          x2="12"
          y2="22.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <line
          x1="1.5"
          y1="12"
          x2="6.25"
          y2="12"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <line
          x1="17.75"
          y1="12"
          x2="22.5"
          y2="12"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        {/* Single Braun Signal Orange calibration center dot */}
        <circle cx="12" cy="12" r="2.5" fill="var(--accent)" />
      </svg>
      {!iconOnly && <span className="pd-brand-wordmark">PlotDigitizer</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`pd-brand-btn${compact ? ' pd-brand-compact' : ''}`}
        aria-label="PlotDigitizer home"
      >
        {content}
      </button>
    );
  }

  return (
    <span className={`pd-brand-static${compact ? ' pd-brand-compact' : ''}`}>
      {content}
    </span>
  );
}
