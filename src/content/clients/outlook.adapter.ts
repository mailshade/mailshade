/**
 * Outlook adapter — DOM selectors and widget placement for the unified
 * Microsoft Outlook web client across all three hosts:
 *   - outlook.live.com           (consumer)
 *   - outlook.office.com         (work/school OWA)
 *   - outlook.office365.com      (work/school OWA, legacy alias)
 *
 * The Fluent UI shell rehashes CSS class names on every release, so this
 * adapter leans on stable role/aria/data-testid attributes only. Class
 * names are intentionally NOT used as primary selectors. Fallback chains
 * cover the small DOM-shape differences between consumer (outlook.live.com)
 * and OWA (office.com / office365.com) reported during recon — see
 * docs/04-technical-architecture.md §7.
 *
 * Selector strategy (in fallback order):
 *   - Row:      `[role="listbox"] [data-focusable-row="true"][data-convid]`
 *               → `[role="listbox"] [role="option"][aria-label]` (legacy)
 *   - Sender:   `[data-testid="sender-name"]`
 *               → explicit email-bearing attributes inside the row
 *               → row.getAttribute('aria-label') parse for `<name> &lt;email&gt;`
 *   - Opened:   Outlook's own `*ReadingPaneContainer` +
 *               `[id^="UniqueMessageBody"]` contract
 *               → legacy role/aria/data-testid shapes
 *
 * Per task hint we branch INSIDE this file (not separate adapters) when a
 * host needs a different DOM strategy. Today the fallback chain covers all
 * three; if a future Outlook rewrite forces divergence, branch on
 * `location.hostname` here rather than splitting files.
 */

import { t } from '../../utils/i18n';
import type { BlockedEvent } from '../../core/types';
import {
  createBanner,
  createEyeIcon,
  hasExplicitCollapsedState,
  hasRenderedLayoutBox,
  isOpenedEmailRootVisible,
} from '../injector';
import { contextFromCurrentUrl, contextFromElement, mergeMessageContexts } from '../messageContext';
import {
  openedBannerBody,
  summarizeTrackerEvents,
  trackerEyeTooltip,
} from '../trackerPresentation';
import type { ContextMenuCapableAdapter, SenderPointResult } from './gmail.adapter';

const MODERN_ROW_SELECTOR = '[role="listbox"] [data-focusable-row="true"][data-convid]';
const LEGACY_ROW_SELECTOR = '[role="listbox"] [role="option"][aria-label]';
// Used by resolveSenderFromPoint; bare [role="option"] is what .closest
// can match against (compound ancestor selectors don't help .closest).
const ROW_CLOSEST_SELECTOR =
  '[data-focusable-row="true"][data-convid], [role="option"][aria-label]';
const SENDER_TESTID_SELECTOR = '[data-testid="sender-name"]';
const SENDER_ATTRIBUTE_SELECTORS = [
  SENDER_TESTID_SELECTOR,
  '[data-email]',
  '[email]',
  '[title*="@"]',
] as const;
const OPENED_SELECTORS = [
  '#ConversationReadingPaneContainer #focused [id^="UniqueMessageBody"]',
  '#ConversationReadingPaneContainer [id^="UniqueMessageBody"]',
  '#ItemReadingPaneContainer [id^="UniqueMessageBody"]',
  'div[role="main"] [aria-label*="Message body"]',
  'div[role="main"] [data-testid="messageBody"]',
  'div[role="main"] [role="document"]',
] as const;
const CONTEXT_ATTRIBUTES = {
  message: ['data-message-id', 'data-item-id', 'data-itemid', 'data-item-id-value'],
  thread: ['data-thread-id', 'data-conversation-id', 'data-conversationid', 'data-convid'],
} as const;

// Public SMTP addresses only. Stopping at the last domain label avoids
// retaining the comma/subject suffix from a row accessibility label.
const EMAIL_RX =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+/i;

export const outlookAdapter: ContextMenuCapableAdapter = {
  id: 'outlook',
  match: /outlook\.(live|office|office365)\.com/,

  findEmailRows(): HTMLElement[] {
    const modern = Array.from(document.querySelectorAll<HTMLElement>(MODERN_ROW_SELECTOR));
    // Modern OWA contains other listboxes (search suggestions, menus). Once
    // its mail-row contract is present, do not mix those generic options into
    // the inbox scan. Keep the role/aria branch solely for older deployments.
    return modern.length > 0
      ? modern
      : Array.from(document.querySelectorAll<HTMLElement>(LEGACY_ROW_SELECTOR));
  },

  extractSender(row: HTMLElement): { name: string; email: string } | null {
    const preferredName = displayName(row.querySelector<HTMLElement>(SENDER_TESTID_SELECTOR));
    for (const candidate of senderAttributeCandidates(row)) {
      const parsed = senderFromElement(candidate, preferredName);
      if (parsed) return parsed;
    }

    const ariaLabel = row.getAttribute('aria-label') ?? '';
    const parsed = parseSenderText(ariaLabel);
    if (parsed?.email) {
      return { name: parsed.name || preferredName, email: parsed.email };
    }

    return null;
  },

  extractOpenedSender(opened: HTMLElement): { name: string; email: string } | null {
    for (const scope of openedMessageScopes(opened)) {
      const candidates = scope.querySelectorAll<HTMLElement>(
        '[data-testid="message-header"] [data-email], [data-testid="message-header"] [email], [data-testid="message-header"] [title*="@"], [data-testid*="sender"][data-email], [data-testid*="sender"][email], [data-testid*="sender"][title*="@"]',
      );
      for (const candidate of candidates) {
        const parsed = senderFromElement(candidate, displayName(candidate));
        if (parsed) return parsed;
      }
    }
    return null;
  },

  extractMessageContext(element, surface) {
    const fromDom = contextFromElement(element, CONTEXT_ATTRIBUTES);
    if (surface === 'row') return fromDom;
    const fromUrl = contextFromCurrentUrl({
      messageParam: ['ItemID', 'itemId', 'itemid', 'id'],
      threadParam: ['conversationId', 'conversationid'],
      messagePath: /\/id\/([^/?#]+)/i,
    });
    return mergeMessageContexts(fromDom, fromUrl);
  },

  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void {
    if (row.querySelector('.mailshade-eye')) return;
    const icon = createEyeIcon({ tooltip: trackerEyeTooltip(event) });
    // The sender column is typically the first child of an Outlook row;
    // fall back to the row itself if the layout has been flattened.
    const target =
      senderAttributeCandidates(row)[0]?.parentElement ??
      row.querySelector<HTMLElement>(SENDER_TESTID_SELECTOR)?.parentElement ??
      row;
    target.prepend(icon);
  },

  findOpenedEmail(): HTMLElement | null {
    return outlookAdapter.findOpenedEmails?.()[0] ?? null;
  },

  findOpenedEmails(): HTMLElement[] {
    const opened = new Set<HTMLElement>();
    const focused = Array.from(document.querySelectorAll<HTMLElement>(OPENED_SELECTORS[0])).filter(
      (root) => isProviderMessageVisible(root),
    );
    for (const root of focused) opened.add(root);

    for (const sel of OPENED_SELECTORS) {
      for (const matched of document.querySelectorAll<HTMLElement>(sel)) {
        // Generic role/aria fallbacks can point at a descendant of Outlook's
        // canonical UniqueMessageBody. Normalize to that owner before
        // visibility checks so a nested role=document cannot resurrect a
        // retained body whose message section is explicitly collapsed.
        const el = matched.closest<HTMLElement>('[id^="UniqueMessageBody"]') ?? matched;
        if (!isProviderMessageVisible(el)) continue;
        if (
          focused.length > 0 &&
          sel === '#ConversationReadingPaneContainer [id^="UniqueMessageBody"]' &&
          !focused.includes(el) &&
          !hasExplicitExpandedState(el) &&
          !hasRenderedLayoutBox(el)
        ) {
          // Outlook retains collapsed conversation bodies in the DOM. When a
          // focused body exists, require either explicit expanded state or a
          // real rendered box before treating another body as simultaneously
          // open. This excludes stale test/SSR DOM without suppressing a
          // visibly expanded message in a real browser.
          continue;
        }
        // Later fallback selectors often point inside a body already found by
        // a provider-specific selector. Keep one root per message.
        if ([...opened].some((root) => root === el || root.contains(el) || el.contains(root))) {
          continue;
        }
        opened.add(el);
      }
    }
    return [...opened];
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
      senderLabel: t('outlook_banner_sender_prefix'),
      senderText: sender?.email,
      detailsLabel: t('outlook_banner_details'),
      dismissLabel: t('outlook_banner_dismiss'),
      trackers: events,
    });
    emailEl.prepend(banner);
  },

  resolveSenderFromPoint(el: HTMLElement): SenderPointResult {
    const row = el.closest<HTMLElement>(ROW_CLOSEST_SELECTOR);
    if (!row || !outlookAdapter.findEmailRows().includes(row)) {
      return { ok: false, reason: 'no-row' };
    }
    const sender = outlookAdapter.extractSender(row);
    const domain = sender?.email.split('@')[1]?.toLowerCase().trim();
    if (!domain) return { ok: false, reason: 'no-sender' };
    return { ok: true, emailDomain: domain };
  },
};

function isProviderMessageVisible(root: HTMLElement): boolean {
  return (
    isOpenedEmailRootVisible(root) &&
    !hasExplicitCollapsedState(root) &&
    !hasExplicitCollapsedState(root.parentElement)
  );
}

function hasExplicitExpandedState(root: HTMLElement): boolean {
  for (let current: HTMLElement | null = root; current; current = current.parentElement) {
    if (
      current.id === 'focused' ||
      current.getAttribute('aria-expanded') === 'true' ||
      current.getAttribute('data-expanded') === 'true'
    ) {
      return true;
    }
    if (
      current.id === 'ConversationReadingPaneContainer' ||
      current.id === 'ItemReadingPaneContainer' ||
      current.matches('[role="main"], body')
    ) {
      break;
    }
  }
  return false;
}

function openedMessageScopes(opened: HTMLElement): HTMLElement[] {
  const scopes: HTMLElement[] = [];
  let current: HTMLElement | null = opened;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current !== opened && current.querySelectorAll('[id^="UniqueMessageBody"]').length > 1) {
      break;
    }
    scopes.push(current);
    if (
      current.id === 'ConversationReadingPaneContainer' ||
      current.id === 'ItemReadingPaneContainer' ||
      current.matches('[role="main"], body')
    ) {
      break;
    }
    current = current.parentElement;
  }
  return scopes;
}

function senderAttributeCandidates(row: HTMLElement): HTMLElement[] {
  const candidates = new Set<HTMLElement>();
  for (const selector of SENDER_ATTRIBUTE_SELECTORS) {
    for (const el of row.querySelectorAll<HTMLElement>(selector)) {
      candidates.add(el);
    }
  }
  return [...candidates];
}

function senderFromElement(
  element: HTMLElement,
  preferredName: string,
): { name: string; email: string } | null {
  const elementName = displayName(element);
  for (const value of [
    element.getAttribute('data-email'),
    element.getAttribute('email'),
    element.getAttribute('title'),
    element.getAttribute('aria-label'),
  ]) {
    const parsed = parseSenderText(value ?? '');
    if (parsed) {
      return {
        name: parsed.name || elementName || preferredName,
        email: parsed.email,
      };
    }
  }
  return null;
}

function displayName(element: HTMLElement | null): string {
  const text = (element?.textContent ?? '').trim();
  return text.length <= 200 && !EMAIL_RX.test(text) ? text : '';
}

function parseSenderText(text: string): { name: string; email: string } | null {
  const match = EMAIL_RX.exec(text);
  if (!match) return null;

  let name = '';
  const beforeEmail = text.slice(0, match.index).trimEnd();
  if (beforeEmail.endsWith('<')) {
    const beforeAngle = beforeEmail.slice(0, -1);
    const boundary = Math.max(beforeAngle.lastIndexOf(','), beforeAngle.lastIndexOf(';'));
    name = beforeAngle
      .slice(boundary + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
  }
  return { name, email: match[0] };
}
