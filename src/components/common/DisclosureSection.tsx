import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import './common.css';

export interface DisclosureSectionProps {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  badge?: string | number;
  className?: string;
  children: ReactNode;
}

export function DisclosureSection({
  title,
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  badge,
  className,
  children,
}: DisclosureSectionProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const panelId = useId();

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const handleToggle = () => {
    const next = !isOpen;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };

  return (
    <div
      className={className ? `rams-disclosure ${className}` : 'rams-disclosure'}
      data-open={isOpen ? 'true' : 'false'}
    >
      <button
        type="button"
        className="rams-disclosure-trigger"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={handleToggle}
      >
        <span className="rams-disclosure-leading">
          <ChevronRight
            size={14}
            strokeWidth={2}
            className="rams-disclosure-chevron"
            aria-hidden="true"
          />
          <span className="rams-disclosure-title">{title}</span>
        </span>

        {(summary !== undefined || badge !== undefined) && (
          <span className="rams-disclosure-trailing">
            {summary !== undefined && (
              <span className="rams-disclosure-summary">{summary}</span>
            )}
            {badge !== undefined && (
              <span className="rams-disclosure-badge">{badge}</span>
            )}
          </span>
        )}
      </button>

      <div
        id={panelId}
        className="rams-disclosure-panel"
        aria-hidden={!isOpen}
      >
        <div className="rams-disclosure-inner">
          <div className="rams-disclosure-content">{children}</div>
        </div>
      </div>
    </div>
  );
}
