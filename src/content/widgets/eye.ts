/**
 * Eye-indicator widget — single red SVG eye rendered inside a ShadowRoot
 * so Gmail's stylesheets cannot leak in. React-free per the per-content-script
 * 80KB budget (see docs/04-technical-architecture.md §6 + task spec phase1-w2-t3).
 *
 * The HOST element keeps a stable, externally-queryable `.mailshade-eye`
 * class so adapters can detect "already-inserted" idempotently with
 * `row.querySelector('.mailshade-eye')`.
 */

import { applyWidgetLocale } from './locale';

export interface EyeIconOptions {
  /** Tooltip / aria-label — caller provides confidence-aware localized copy. */
  tooltip: string;
}

const EYE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24"' +
  ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"' +
  ' stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>' +
  '<circle cx="12" cy="12" r="3"/></svg>';

const EYE_STYLE = `
:host { display: inline-flex; align-items: center; justify-content: center;
  width: 18px; height: 18px; margin-inline-end: 4px; vertical-align: middle;
  color: #d93025; cursor: help; line-height: 0; }
:host(:hover) { color: #b3261e; }
svg { width: 14px; height: 14px; display: block; }
/* This follows browser/OS preference; it does not infer Gmail's own theme. */
@media (prefers-color-scheme: dark) {
  :host { color: #f87171; color-scheme: dark; }
  :host(:hover) { color: #fca5a5; }
}
`;

export function createEyeIcon(opts: EyeIconOptions): HTMLElement {
  const host = document.createElement('span');
  host.className = 'mailshade-eye';
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', opts.tooltip);
  host.setAttribute('title', opts.tooltip);
  applyWidgetLocale(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = EYE_STYLE;
  shadow.appendChild(style);

  const wrap = document.createElement('span');
  wrap.innerHTML = EYE_SVG;
  shadow.appendChild(wrap);

  return host;
}
