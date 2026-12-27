/**
 * EmptyState — reusable empty-surface placeholder.
 *
 * Variants:
 *   - all-clear: today’s tracker view with 0 events. Reassures the user.
 *   - no-senders-yet: options whitelist/blocklist with no entries yet.
 *   - no-events-7d: report 7-day window came back empty.
 *
 * The component is purely presentational — all copy comes from the
 * caller via `title` / `body` so locale strings flow through `t()` at
 * the call site (keeps every visible string in the central audit).
 *
 * a11y: role="status" + aria-live="polite" so screen readers announce
 * the empty state when it replaces a loading skeleton.
 */

import type { ReactNode } from 'react';

export type EmptyStateVariant = 'all-clear' | 'no-senders-yet' | 'no-events-7d';

export interface EmptyStateProps {
  variant: EmptyStateVariant;
  title: string;
  body?: string;
  action?: ReactNode;
  testId?: string;
}

const ICON_BY_VARIANT: Record<EmptyStateVariant, string> = {
  'all-clear': '✓',
  'no-senders-yet': '•',
  'no-events-7d': '·',
};

const SURFACE_BY_VARIANT: Record<EmptyStateVariant, string> = {
  'all-clear': 'bg-bg-empty-good',
  'no-senders-yet': 'bg-bg-secondary',
  'no-events-7d': 'bg-bg-secondary',
};

export function EmptyState({ variant, title, body, action, testId }: EmptyStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId ?? `empty-state-${variant}`}
      data-variant={variant}
      className={`flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-subtle p-6 text-center ${SURFACE_BY_VARIANT[variant]}`}
    >
      <div
        aria-hidden="true"
        className="text-2xl text-text-secondary"
        data-testid="empty-state-icon"
      >
        {ICON_BY_VARIANT[variant]}
      </div>
      <p className="text-sm font-semibold text-text-primary">{title}</p>
      {body ? <p className="text-xs text-text-secondary">{body}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
