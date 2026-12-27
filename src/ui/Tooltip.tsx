/**
 * Tooltip — hover + focus reveal, keyboard-reachable.
 *
 * a11y (per phase1-w4-t1 DoD):
 *   - Trigger gets aria-describedby pointing at the tooltip body id.
 *   - Tooltip body has role="tooltip".
 *   - Reachable via Tab (focus event), dismissable via Escape.
 *
 * Intentionally minimal — no positioning engine, no portal. The
 * tooltip is anchored beneath the trigger with absolute positioning;
 * for KPI cards / icon-only buttons this is all we need.
 */

import {
  cloneElement,
  isValidElement,
  useCallback,
  useId,
  useState,
  type ReactElement,
} from 'react';

export interface TooltipProps {
  label: string;
  /** The trigger element. Must be a single React element that accepts onFocus/onBlur/onMouseEnter/onMouseLeave/aria-describedby. */
  children: ReactElement;
  side?: 'top' | 'bottom';
  testId?: string;
}

interface TriggerExtraProps {
  'aria-describedby'?: string;
  onMouseEnter?: (e: unknown) => void;
  onMouseLeave?: (e: unknown) => void;
  onFocus?: (e: unknown) => void;
  onBlur?: (e: unknown) => void;
  onKeyDown?: (e: { key: string }) => void;
}

export function Tooltip({ label, children, side = 'top', testId }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();

  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);
  const onKeyDown = useCallback((e: { key: string }) => {
    if (e.key === 'Escape') setOpen(false);
  }, []);

  if (!isValidElement(children)) {
    return children;
  }

  // Wrap the trigger so we can layer the tooltip absolutely.
  const triggerProps = (children.props ?? {}) as TriggerExtraProps;
  const cloned = cloneElement(children as ReactElement<TriggerExtraProps>, {
    'aria-describedby': open ? id : undefined,
    onMouseEnter: (e: unknown) => {
      show();
      triggerProps.onMouseEnter?.(e);
    },
    onMouseLeave: (e: unknown) => {
      hide();
      triggerProps.onMouseLeave?.(e);
    },
    onFocus: (e: unknown) => {
      show();
      triggerProps.onFocus?.(e);
    },
    onBlur: (e: unknown) => {
      hide();
      triggerProps.onBlur?.(e);
    },
    onKeyDown: (e: { key: string }) => {
      onKeyDown(e);
      triggerProps.onKeyDown?.(e);
    },
  });

  return (
    <span
      className="relative inline-flex"
      data-testid={testId ?? 'tooltip-wrap'}
      data-tooltip-open={open ? 'true' : 'false'}
    >
      {cloned}
      {open ? (
        <span
          id={id}
          role="tooltip"
          data-testid="tooltip-body"
          className={`pointer-events-none absolute left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded bg-bg-elevated px-2 py-1 text-[11px] text-text-primary shadow-md ring-1 ring-border-subtle ${
            side === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'
          }`}
        >
          {label}
        </span>
      ) : null}
    </span>
  );
}
