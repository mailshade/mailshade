/**
 * Gmail adapter — DOM selectors and widget placement for mail.google.com.
 *
 * Selectors (verified against the legacy + new-design inbox layouts;
 * see docs/04-technical-architecture.md §7):
 *   - Row: `tr.zA` (one per inbox-list entry, both layouts).
 *   - Sender chip (legacy):  `.yX.xY .zF[name=…][email=…]`.
 *   - Sender chip (new):     fallback to any `[email]` element on the row,
 *                            because the .yX.xY hierarchy is reordered.
 *   - Opened email body:     `.ii.gt` (the message body container).
 *
 * Eye icon attaches as the first child of `.yX` (the sender column) so
 * it visually precedes the sender name; if that subtree isn't found we
 * fall back to prepending to the row itself. Banner attaches as the
 * first child of the opened-email body.
 */

import { t } from '../../utils/i18n';
import type { BlockedEvent } from '../../core/types';
import {
  createBanner,
  createEyeIcon,
  hasExplicitCollapsedState,
  isOpenedEmailRootVisible,
  type ClientAdapter,
} from '../injector';
import { contextFromCurrentUrl, contextFromElement, mergeMessageContexts } from '../messageContext';
import {
  openedBannerBody,
  summarizeTrackerEvents,
  trackerEyeTooltip,
} from '../trackerPresentation';

/**
 * Result of `resolveSenderFromPoint` — the per-client method added in
 * phase1-w4-fix-contextmenu-resolver so the chrome.contextMenus round-trip
 * has a real responder. The reply is intentionally a discriminated union
 * so the SW (src/core/contextMenus.ts) can branch on the failure reason
 * and log via console.warn without guessing.
 *
 * `ContextMenuCapableAdapter` is the canonical type for every content
 * adapter in this codebase — extends the legacy `ClientAdapter` (which
 * lives in src/content/injector.ts, outside this task's allowed_paths)
 * with the new resolver method. All five adapters annotate against it
 * so the test-hook `Window.__mailshade` augmentation can use a single
 * unified shape (the per-file augmentations would otherwise collide).
 */
export type SenderPointResult =
  | { ok: true; emailDomain: string }
  | { ok: false; reason: 'no-row' | 'no-sender' };

export type ContextMenuCapableAdapter = ClientAdapter & {
  resolveSenderFromPoint(el: HTMLElement): SenderPointResult;
};

const ROW_SELECTOR = 'tr.zA';
const CONTEXT_ATTRIBUTES = {
  message: [
    'data-legacy-message-id',
    'data-legacy-last-message-id',
    'data-message-id',
    'data-last-message-id',
  ],
  thread: ['data-legacy-thread-id', 'data-thread-id'],
} as const;

export const gmailAdapter: ContextMenuCapableAdapter = {
  id: 'gmail',
  match: /mail\.google\.com/,

  findEmailRows(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  },

  extractSender(row: HTMLElement): { name: string; email: string } | null {
    const senderEl = row.querySelector<HTMLElement>('.yX.xY .zF');
    if (senderEl) {
      const name = senderEl.getAttribute('name') ?? '';
      const email = senderEl.getAttribute('email') ?? '';
      if (name || email) return { name, email };
    }
    // Fallback: new-design rows may stash the sender on any [email] descendant.
    const fallback = row.querySelector<HTMLElement>('[email]');
    if (fallback) {
      const email = fallback.getAttribute('email') ?? '';
      if (email) {
        const name = fallback.getAttribute('name') ?? '';
        return { name, email };
      }
    }
    return null;
  },

  extractOpenedSender(opened: HTMLElement): { name: string; email: string } | null {
    for (const scope of openedMessageScopes(opened)) {
      const sender = scope.querySelector<HTMLElement>('.gD[email]');
      const email = sender?.getAttribute('email')?.trim() ?? '';
      if (!email) continue;
      return {
        name: sender?.getAttribute('name')?.trim() ?? (sender?.textContent ?? '').trim(),
        email,
      };
    }
    return null;
  },

  extractMessageContext(element, surface) {
    const fromDom = contextFromElement(element, CONTEXT_ATTRIBUTES);
    if (surface === 'row') return fromDom;
    const fromUrl = contextFromCurrentUrl({
      threadPath:
        /#(?:inbox|all|sent|starred|snoozed|trash|spam|drafts|important|label\/[^/]+|search\/[^/]+)\/([^/?#]+)/,
    });
    return mergeMessageContexts(fromDom, fromUrl);
  },

  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void {
    if (row.querySelector('.mailshade-eye')) return;
    const icon = createEyeIcon({ tooltip: trackerEyeTooltip(event) });
    const target = row.querySelector('.yX') ?? row;
    target.prepend(icon);
  },

  findOpenedEmail(): HTMLElement | null {
    return gmailAdapter.findOpenedEmails?.()[0] ?? null;
  },

  findOpenedEmails(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('.ii.gt')).filter(
      (root) =>
        isOpenedEmailRootVisible(root) &&
        !hasExplicitCollapsedState(root) &&
        !hasExplicitCollapsedState(root.parentElement),
    );
  },

  insertOpenedBanner(emailEl: HTMLElement, events: BlockedEvent[]): void {
    if (emailEl.querySelector('.mailshade-banner')) return;
    const summary = summarizeTrackerEvents(events);
    const sender = events.find((e) => e.sender)?.sender;
    const banner = createBanner({
      pixelCount: summary.confirmedPixelCount,
      linkCount: summary.confirmedLinkCount,
      suspectedCount: summary.suspectedCount,
      bodyText: openedBannerBody(summary),
      senderLabel: t('gmail_banner_sender_prefix'),
      senderText: sender?.email,
      detailsLabel: t('gmail_banner_details'),
      dismissLabel: t('gmail_banner_dismiss'),
      trackers: events,
    });
    emailEl.prepend(banner);
  },

  /**
   * Resolve a sender's email domain from a right-clicked DOM element. Walks
   * up to the enclosing inbox row, reuses `extractSender`, and lower-cases
   * the host part of the address. The chrome.contextMenus round-trip in
   * src/core/contextMenus.ts calls this via `chrome.runtime.onMessage`.
   */
  resolveSenderFromPoint(el: HTMLElement): SenderPointResult {
    const row = el.closest<HTMLElement>(ROW_SELECTOR);
    if (!row) return { ok: false, reason: 'no-row' };
    const sender = gmailAdapter.extractSender(row);
    const domain = sender?.email.split('@')[1]?.toLowerCase().trim();
    if (!domain) return { ok: false, reason: 'no-sender' };
    return { ok: true, emailDomain: domain };
  },
};

function openedMessageScopes(opened: HTMLElement): HTMLElement[] {
  const scopes: HTMLElement[] = [];
  let current: HTMLElement | null = opened;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current !== opened && current.querySelectorAll('.ii.gt').length > 1) break;
    scopes.push(current);
    if (current.matches('[role="main"], body')) break;
    current = current.parentElement;
  }
  return scopes;
}
