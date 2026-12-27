/**
 * Empty-state shown in popup when 0 events for today — vanilla DOM.
 * Spec: docs/02-screens-ui.md §1 (Empty state block).
 */

import { t, formatRelativeTime } from '../../utils/i18n';

export interface EmptyTodayProps {
  lastDetectionAt?: number;
  lastDetectionVendor?: string;
  /** Optional provider-specific limitation shown without implying a clean message. */
  caveat?: string;
}

export function EmptyToday({
  lastDetectionAt,
  lastDetectionVendor,
  caveat,
}: EmptyTodayProps): HTMLElement {
  const root = document.createElement('div');
  root.className =
    'flex flex-col items-center gap-2 rounded-md border border-border-subtle bg-bg-empty-good p-5 text-center';
  root.setAttribute('data-testid', 'empty-today');
  root.setAttribute('role', 'status');

  const title = document.createElement('p');
  title.className = 'text-sm font-semibold text-text-primary';
  title.textContent = t('empty_today_title');

  const body = document.createElement('p');
  body.className = 'text-xs text-text-secondary';
  body.textContent = t('empty_today_body');

  root.append(title, body);

  if (caveat) {
    const note = document.createElement('p');
    note.className = 'mt-1 text-xs text-text-tertiary';
    note.setAttribute('data-testid', 'empty-provider-caveat');
    note.textContent = caveat;
    root.appendChild(note);
  }

  if (lastDetectionAt) {
    const last = document.createElement('p');
    last.className = 'mt-2 text-xs text-text-tertiary';
    last.textContent = lastDetectionVendor
      ? t('empty_last_detection_with_vendor', [
          formatRelativeTime(lastDetectionAt),
          lastDetectionVendor,
        ])
      : t('last_detection_with_value', [formatRelativeTime(lastDetectionAt)]);
    root.appendChild(last);
  }

  return root;
}
