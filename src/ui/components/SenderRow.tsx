/**
 * Popup top-senders mini-list row — vanilla DOM. Count + horizontal bar.
 *
 * Popup is React-free for bundle reasons; see popup/main.tsx.
 */

import { formatNumber } from '../../utils/i18n';

export interface SenderRowProps {
  sender: string;
  count: number;
  percent: number;
}

export function SenderRow({ sender, count, percent }: SenderRowProps): HTMLLIElement {
  const clamped = Math.max(0, Math.min(100, percent));

  const li = document.createElement('li');
  li.className = 'flex items-center justify-between gap-2 text-sm';
  li.setAttribute('data-testid', 'sender-row');

  const dot = document.createElement('span');
  dot.className = 'flex-shrink-0 text-accent';
  dot.textContent = '●';

  const name = document.createElement('span');
  name.className = 'flex-1 truncate';
  name.title = sender;
  name.textContent = sender;

  const barOuter = document.createElement('span');
  barOuter.className = 'flex w-16 items-center gap-1';
  const barTrack = document.createElement('span');
  barTrack.className = 'h-1.5 flex-1 overflow-hidden rounded-full bg-bg-secondary';
  const barFill = document.createElement('span');
  barFill.className = 'block h-full bg-accent';
  barFill.style.width = `${clamped}%`;
  barFill.setAttribute('aria-hidden', 'true');
  barTrack.appendChild(barFill);
  barOuter.appendChild(barTrack);

  const countEl = document.createElement('span');
  countEl.className = 'w-8 text-end font-semibold tabular-nums';
  countEl.setAttribute('data-testid', 'sender-count');
  countEl.textContent = formatNumber(count);

  li.append(dot, name, barOuter, countEl);
  return li;
}
