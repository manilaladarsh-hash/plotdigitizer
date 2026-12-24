import { useRef, type KeyboardEvent } from 'react';
import './common.css';

export type SegmentedVariant = 'machined' | 'underline' | 'pill';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  variant?: SegmentedVariant;
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  variant = 'pill',
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (options.length === 0) return;

    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    }

    if (nextIndex !== -1) {
      event.preventDefault();
      const target = options[nextIndex];
      if (target) {
        onChange(target.value);
        buttonRefs.current[nextIndex]?.focus();
      }
    }
  };

  const rootClass = [
    'pd-segmented',
    variant === 'underline' ? 'pd-segmented-underline' : 'pd-segmented-machined',
    size === 'sm' ? 'pd-segmented-sm' : '',
    fullWidth ? 'pd-segmented-full' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div role="radiogroup" aria-label={ariaLabel} className={rootClass}>
      {options.map((option, index) => {
        const isChecked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isChecked}
            tabIndex={isChecked ? 0 : -1}
            title={option.title ?? option.label}
            className="pd-segmented-item"
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
