/**
 * Opened-email banner — '🛡 Mailshade found N tracking pixels …' rendered
 * inside a ShadowRoot for style isolation. Plain DOM, no React (content
 * script bundle budget ≤80KB per docs/04-technical-architecture.md §6).
 *
 * The HOST element keeps an externally-queryable `.mailshade-banner` class
 * so adapters can detect idempotency with
 * `emailEl.querySelector('.mailshade-banner')`.
 */

import { applyWidgetLocale } from './locale';

export interface BannerOptions {
  /** Number of confirmed tracker-pixel signals for this email. */
  pixelCount: number;
  /** Number of confirmed tracking-link redirects for this email. */
  linkCount: number;
  /** Number of unconfirmed signals shown separately from tracker counts. */
  suspectedCount?: number;
  /** Localized 'Mailshade found …' body (caller resolves via t()). */
  bodyText: string;
  /** Localized 'Sender:' label. */
  senderLabel: string;
  /** Optional sender email/handle to show after the label. */
  senderText?: string;
  /** Localized 'Details' button label. */
  detailsLabel: string;
  /** Localized 'Dismiss' button label. */
  dismissLabel: string;
  /** Tracker events represented by this banner, used for inline details. */
  trackers: readonly BannerTrackerDetailSource[];
}

export interface BannerTrackerDetailSource {
  trackerVendor?: string;
  domain: string;
  sender?: { vendor?: string };
}

const BANNER_STYLE = `
:host { display: block; margin: 0 0 8px 0; font: 13px / 1.4 -apple-system, BlinkMacSystemFont,
  'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; }
.box { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px;
  background: #fef7e0; border: 1px solid #f9c74f; border-radius: 6px; color: #5b3a00; }
.shield { font-size: 16px; line-height: 1; flex: 0 0 auto; }
.content { flex: 1 1 auto; }
.body { margin: 0 0 4px 0; font-weight: 500; }
.sender { margin: 0; opacity: 0.85; font-size: 12px; }
.details-panel { margin: 6px 0 0; padding-inline-start: 18px; font-size: 12px; }
.details-panel[hidden] { display: none; }
.details-panel li { margin: 2px 0; overflow-wrap: anywhere; }
.actions { display: flex; gap: 6px; flex: 0 0 auto; align-items: center; }
button { font: inherit; padding: 4px 10px; border-radius: 4px; cursor: pointer;
  border: 1px solid transparent; background: transparent; color: #5b3a00; }
button:hover { background: rgba(0,0,0,0.06); }
.details { white-space: nowrap; }
.details-chevron { display: inline-block; margin-inline-start: 4px; font-size: 10px; }
.dismiss { border-color: #f9c74f; }
/* Shadow DOM cannot observe a webmail product's private theme state. Follow
   the browser/OS colour preference without claiming host-theme detection. */
@media (prefers-color-scheme: dark) {
  :host { color-scheme: dark; }
  .box { background: #3a2f0b; border-color: #a16207; color: #fef3c7; }
  button { color: #fef3c7; }
  button:hover { background: rgba(255,255,255,0.10); }
  .dismiss { border-color: #a16207; }
}
`;

const DETAILS_ID = 'mailshade-banner-details';
export const BANNER_DISMISS_EVENT = 'mailshade:banner-dismiss';

export function getBannerTrackerDetails(trackers: readonly BannerTrackerDetailSource[]): string[] {
  const labels = new Map<string, string>();
  for (const tracker of trackers) {
    const vendor = (tracker.trackerVendor ?? tracker.sender?.vendor ?? '').trim();
    const domain = tracker.domain.trim();
    const label =
      vendor && domain && vendor.toLowerCase() !== domain.toLowerCase()
        ? `${vendor} — ${domain}`
        : vendor || domain;
    if (!label) continue;
    const key = label.toLowerCase();
    if (!labels.has(key)) labels.set(key, label);
  }
  return [...labels.values()];
}

export function createBanner(opts: BannerOptions): HTMLElement {
  const host = document.createElement('div');
  host.className = 'mailshade-banner';
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');
  host.dataset.pixelCount = String(opts.pixelCount);
  host.dataset.linkCount = String(opts.linkCount);
  host.dataset.suspectedCount = String(opts.suspectedCount ?? 0);
  applyWidgetLocale(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = BANNER_STYLE;
  shadow.appendChild(style);

  const box = document.createElement('div');
  box.className = 'box';

  const shield = document.createElement('span');
  shield.className = 'shield';
  shield.setAttribute('aria-hidden', 'true');
  shield.textContent = '🛡';
  box.appendChild(shield);

  const content = document.createElement('div');
  content.className = 'content';

  const body = document.createElement('p');
  body.className = 'body';
  body.textContent = opts.bodyText;
  content.appendChild(body);

  if (opts.senderText) {
    const sender = document.createElement('p');
    sender.className = 'sender';
    sender.textContent = `${opts.senderLabel} ${opts.senderText}`;
    content.appendChild(sender);
  }

  const trackerDetails = getBannerTrackerDetails(opts.trackers);
  let detailsPanel: HTMLUListElement | undefined;
  if (trackerDetails.length > 0) {
    detailsPanel = document.createElement('ul');
    detailsPanel.id = DETAILS_ID;
    detailsPanel.className = 'details-panel';
    detailsPanel.hidden = true;
    for (const detail of trackerDetails) {
      const item = document.createElement('li');
      item.textContent = detail;
      detailsPanel.appendChild(item);
    }
    content.appendChild(detailsPanel);
  }

  box.appendChild(content);

  const actions = document.createElement('div');
  actions.className = 'actions';

  if (detailsPanel) {
    const details = document.createElement('button');
    details.type = 'button';
    details.className = 'details';
    details.setAttribute('aria-expanded', 'false');
    details.setAttribute('aria-controls', DETAILS_ID);
    details.appendChild(document.createTextNode(opts.detailsLabel));
    const chevron = document.createElement('span');
    chevron.className = 'details-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▾';
    details.appendChild(chevron);
    details.addEventListener('click', () => {
      const expanded = details.getAttribute('aria-expanded') !== 'true';
      details.setAttribute('aria-expanded', String(expanded));
      detailsPanel.hidden = !expanded;
      chevron.textContent = expanded ? '▴' : '▾';
    });
    actions.appendChild(details);
  }

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'dismiss';
  dismiss.textContent = opts.dismissLabel;
  dismiss.addEventListener('click', () => {
    host.dispatchEvent(new CustomEvent(BANNER_DISMISS_EVENT, { bubbles: true, composed: true }));
    host.remove();
  });
  actions.appendChild(dismiss);

  box.appendChild(actions);
  shadow.appendChild(box);

  return host;
}
