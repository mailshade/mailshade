/**
 * Popup KPI tile — vanilla DOM (no React). Sized for 360px viewport.
 *
 * Popup intentionally avoids React (~140 KB) to stay within the 150 KB
 * bundle budget; see src/entrypoints/popup/main.tsx for rationale.
 */

import { formatNumber } from '../../utils/i18n';

export interface KpiProps {
  value: number;
  label: string;
}

export function Kpi({ value, label }: KpiProps): HTMLElement {
  const root = document.createElement('div');
  root.className = 'min-w-0 rounded-md bg-bg-secondary p-3 text-center';
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', label);

  const valueEl = document.createElement('div');
  valueEl.className = 'text-2xl font-bold tabular-nums';
  valueEl.setAttribute('data-testid', 'kpi-value');
  valueEl.textContent = formatNumber(value);

  const labelEl = document.createElement('div');
  labelEl.className =
    'mt-1 break-words hyphens-auto text-[10px] font-semibold uppercase text-text-secondary';
  labelEl.setAttribute('data-testid', 'kpi-label');
  labelEl.textContent = label;

  root.append(valueEl, labelEl);
  return root;
}
