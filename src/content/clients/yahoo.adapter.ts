/**
 * Yahoo Mail adapter — mail.yahoo.com.
 *
 * Yahoo Mail uses the modern "Yahoo Capri" web client. Unlike Superhuman
 * the row list re-renders only on folder switch / scroll-paginate, so a
 * standard `document.body` MutationObserver in the entrypoint is fine.
 *
 * Selector strategy (in fallback order):
 *   - Row:     `[data-test-id="message-list-item"]` (legacy Capri)
 *              → message-bearing `li` inside
 *                `[data-test-id="virtual-list-container"]` (Novation)
 *   - Sender:  `[data-test-id="message-list-item-from-name"]`
 *              → `[id^="email-sender-"]` (Novation)
 *              → fallback first `[data-email]` descendant
 *              → fallback row.getAttribute('aria-label') regex parse
 *   - Opened:  `[data-test-id="message-view-body"]`
 *              → fallback `article[aria-label*="Message"]`
 *
 * Notes:
 *   - data-test-id is the canonical Yahoo testing attribute (different
 *     from the Microsoft `data-testid` style — note the hyphen).
 *   - The sender chip exposes the display name; the address is usually on
 *     an adjacent `[data-email]` element or in the row's aria-label.
 */

import { t } from '../../utils/i18n';
import type { BlockedEvent } from '../../core/types';
import {
  createBanner,
  createEyeIcon,
  hasExplicitCollapsedState,
  isOpenedEmailRootVisible,
} from '../injector';
import { contextFromCurrentUrl, contextFromElement, mergeMessageContexts } from '../messageContext';
import {
  openedBannerBody,
  summarizeTrackerEvents,
  trackerEyeTooltip,
} from '../trackerPresentation';
import type { ContextMenuCapableAdapter, SenderPointResult } from './gmail.adapter';

const LEGACY_ROW_SELECTOR = '[data-test-id="message-list-item"]';
const NOVATION_LIST_SELECTOR = '[data-test-id="virtual-list-container"]';
const NOVATION_MESSAGE_LINK_SELECTOR = 'a[href*="/messages/"]';
const NOVATION_SUBJECT_SELECTOR = '[id^="email-subject-"]';
const LEGACY_SUBJECT_ID_SELECTOR = '[id^="email-subject-snippet-"]';
const LEGACY_SUBJECT_ID_PREFIX = 'email-subject-snippet-';
const ROW_CLOSEST_SELECTOR = `${LEGACY_ROW_SELECTOR}, li`;
const SENDER_NAME_SELECTOR = '[data-test-id="message-list-item-from-name"], [id^="email-sender-"]';
const SENDER_EMAIL_SELECTOR = '[data-email]';
const OPENED_SELECTORS = [
  '[data-test-id="message-view-body"]',
  'article[aria-label*="Message"]',
] as const;
const CONTEXT_ATTRIBUTES = {
  message: ['data-message-id', 'data-mid', 'data-messageid'],
  thread: ['data-thread-id', 'data-conversation-id', 'data-conversationid'],
} as const;

const SENDER_EMAIL_RX = /([^<>\s][^<>]*?)\s*<\s*([^<>\s@]+@[^<>\s]+)\s*>|([^<>\s@]+@[^<>\s]+)/;

export const yahooAdapter: ContextMenuCapableAdapter = {
  id: 'yahoo',
  match: /mail\.yahoo\.com/,

  findEmailRows(): HTMLElement[] {
    const rows = new Set(document.querySelectorAll<HTMLElement>(LEGACY_ROW_SELECTOR));
    for (const list of document.querySelectorAll<HTMLElement>(NOVATION_LIST_SELECTOR)) {
      for (const row of list.querySelectorAll<HTMLElement>('li')) {
        if (
          row.querySelector(NOVATION_MESSAGE_LINK_SELECTOR) ||
          row.querySelector(NOVATION_SUBJECT_SELECTOR)
        ) {
          rows.add(row);
        }
      }
    }
    return [...rows];
  },

  extractSender(row: HTMLElement): { name: string; email: string } | null {
    const nameEl = row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR);
    const name = (nameEl?.textContent ?? '').trim();

    const emailEl = row.querySelector<HTMLElement>(SENDER_EMAIL_SELECTOR);
    if (emailEl) {
      const email = emailEl.getAttribute('data-email') ?? '';
      if (email.includes('@')) return { name, email };
    }

    if (nameEl) {
      const title = nameEl.getAttribute('title') ?? '';
      if (title.includes('@')) {
        const parsed = parseSenderText(title);
        if (parsed?.email) return { name: name || parsed.name, email: parsed.email };
      }
    }

    const ariaLabel = row.getAttribute('aria-label') ?? '';
    const parsed = parseSenderText(ariaLabel);
    if (parsed?.email) return { name: name || parsed.name, email: parsed.email };

    return null;
  },

  extractOpenedSender(opened: HTMLElement): { name: string; email: string } | null {
    for (const scope of openedMessageScopes(opened)) {
      const candidates = scope.querySelectorAll<HTMLElement>(
        '[data-test-id*="message-from"], [data-test-id*="sender"]',
      );
      for (const candidate of candidates) {
        const parsed =
          parseSenderText(candidate.getAttribute('data-email') ?? '') ??
          parseSenderText(candidate.getAttribute('email') ?? '') ??
          parseSenderText(candidate.getAttribute('title') ?? '') ??
          parseSenderText(candidate.getAttribute('aria-label') ?? '') ??
          parseSenderText(candidate.textContent ?? '');
        if (!parsed?.email) continue;
        const name = (candidate.textContent ?? parsed.name).trim();
        return { name, email: parsed.email };
      }
    }
    return null;
  },

  extractMessageContext(element, surface) {
    const fromDom = contextFromElement(element, CONTEXT_ATTRIBUTES);
    if (surface === 'row') {
      const rowIdentity =
        contextFromYahooMessageLink(element) ?? contextFromYahooLegacySubjectId(element);
      return mergeMessageContexts(rowIdentity, fromDom);
    }
    const fromUrl = contextFromCurrentUrl({ messagePath: /\/messages\/([^/?#]+)/i });
    return mergeMessageContexts(fromUrl, fromDom);
  },

  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void {
    if (row.querySelector('.mailshade-eye')) return;
    const icon = createEyeIcon({ tooltip: trackerEyeTooltip(event) });
    const target = row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR)?.parentElement ?? row;
    target.prepend(icon);
  },

  findOpenedEmail(): HTMLElement | null {
    return yahooAdapter.findOpenedEmails?.()[0] ?? null;
  },

  findOpenedEmails(): HTMLElement[] {
    const opened = new Set<HTMLElement>();
    for (const sel of OPENED_SELECTORS) {
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        if (
          !isOpenedEmailRootVisible(el) ||
          hasExplicitCollapsedState(el) ||
          hasExplicitCollapsedState(el.parentElement)
        ) {
          continue;
        }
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
      senderLabel: t('yahoo_banner_sender_prefix'),
      senderText: sender?.email,
      detailsLabel: t('yahoo_banner_details'),
      dismissLabel: t('yahoo_banner_dismiss'),
      trackers: events,
    });
    emailEl.prepend(banner);
  },

  resolveSenderFromPoint(el: HTMLElement): SenderPointResult {
    const row = el.closest<HTMLElement>(ROW_CLOSEST_SELECTOR);
    if (!row || !isYahooMessageRow(row)) return { ok: false, reason: 'no-row' };
    const sender = yahooAdapter.extractSender(row);
    const domain = sender?.email.split('@')[1]?.toLowerCase().trim();
    if (!domain) return { ok: false, reason: 'no-sender' };
    return { ok: true, emailDomain: domain };
  },
};

function openedMessageScopes(opened: HTMLElement): HTMLElement[] {
  const scopes: HTMLElement[] = [];
  let current: HTMLElement | null = opened;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (
      current !== opened &&
      current.querySelectorAll('[data-test-id="message-view-body"], article[aria-label*="Message"]')
        .length > 1
    ) {
      break;
    }
    scopes.push(current);
    if (current.matches('[role="main"], body')) break;
    current = current.parentElement;
  }
  return scopes;
}

function isYahooMessageRow(row: HTMLElement): boolean {
  return (
    row.matches(LEGACY_ROW_SELECTOR) ||
    Boolean(
      row.closest(NOVATION_LIST_SELECTOR) &&
      (row.querySelector(NOVATION_MESSAGE_LINK_SELECTOR) ||
        row.querySelector(NOVATION_SUBJECT_SELECTOR)),
    )
  );
}

function contextFromYahooMessageLink(element: HTMLElement): { messageId: string } | null {
  const link = element.matches(NOVATION_MESSAGE_LINK_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(NOVATION_MESSAGE_LINK_SELECTOR);
  const href = link?.getAttribute('href');
  if (!href) return null;
  let path: string;
  try {
    path = new URL(href, window.location.href).pathname;
  } catch {
    return null;
  }
  const messageId = /\/messages\/([^/?#]+)/i.exec(path)?.[1];
  if (!messageId) return null;
  try {
    return { messageId: decodeURIComponent(messageId) };
  } catch {
    return { messageId };
  }
}

function contextFromYahooLegacySubjectId(element: HTMLElement): { messageId: string } | null {
  const subject = element.matches(LEGACY_SUBJECT_ID_SELECTOR)
    ? element
    : element.querySelector<HTMLElement>(LEGACY_SUBJECT_ID_SELECTOR);
  const messageId = subject?.id.slice(LEGACY_SUBJECT_ID_PREFIX.length).trim();
  return messageId ? { messageId } : null;
}

function parseSenderText(text: string): { name: string; email: string } | null {
  const m = SENDER_EMAIL_RX.exec(text);
  if (!m) return null;
  if (m[2]) return { name: (m[1] ?? '').trim(), email: m[2].trim() };
  if (m[3]) return { name: '', email: m[3].trim() };
  return null;
}
