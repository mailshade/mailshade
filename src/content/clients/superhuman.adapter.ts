/**
 * Superhuman adapter — mail.superhuman.com.
 *
 * Superhuman is a heavily-virtualised React SPA: the inbox grid recycles
 * row containers on every scroll / keyboard nav / hotkey. CSS class names
 * are emotion-hashed (e.g. `.css-1xq8jzn`) and rotate per release, so the
 * adapter relies exclusively on stable role/aria/data-testid attributes.
 *
 * Selector strategy (in fallback order):
 *   - Grid:    `[role="grid"]` (single root for the visible inbox)
 *   - Row:     `[data-testid="thread-row"]`
 *              → fallback `[role="row"][aria-selected]` inside `[role="grid"]`
 *   - Sender:  `[data-testid="thread-row__sender"]`
 *              → fallback `[role="row"]` aria-label regex parse
 *              → fallback first `[title]` containing `@`
 *   - Opened:  `[data-testid="conversation"]`
 *              → fallback `[role="article"]` inside `[role="main"]`
 *
 * IMPORTANT: the matching content-script entrypoint scopes its
 * MutationObserver to the `[role="grid"]` container (NOT `document.body`)
 * because Superhuman re-renders dozens of nodes per second; a body-scoped
 * observer would dominate the CPU profile. The adapter itself is observer-
 * free — it only exposes the imperative DOM operations.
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

const ROW_PRIMARY_SELECTOR = '[data-testid="thread-row"]';
const ROW_FALLBACK_SELECTOR = '[role="grid"] [role="row"][aria-selected]';
// .closest doesn't honor descendant ancestry, so we drop the [role="grid"] prefix.
const ROW_CLOSEST_SELECTOR = '[data-testid="thread-row"], [role="row"][aria-selected]';
const SENDER_TESTID_SELECTOR = '[data-testid="thread-row__sender"]';
const OPENED_SELECTORS = [
  '[data-testid="conversation"]',
  '[role="main"] [role="article"]',
] as const;
const CONTEXT_ATTRIBUTES = {
  message: ['data-message-id', 'data-messageid'],
  thread: ['data-thread-id', 'data-conversation-id', 'data-conversationid'],
} as const;

// `Sender Name <addr@domain>` or `addr@domain` — used when the sender chip
// element exists but exposes nothing beyond textContent.
const SENDER_EMAIL_RX = /([^<>\s][^<>]*?)\s*<\s*([^<>\s@]+@[^<>\s]+)\s*>|([^<>\s@]+@[^<>\s]+)/;

export const superhumanAdapter: ContextMenuCapableAdapter = {
  id: 'superhuman',
  match: /mail\.superhuman\.com/,

  findEmailRows(): HTMLElement[] {
    const primary = document.querySelectorAll<HTMLElement>(ROW_PRIMARY_SELECTOR);
    if (primary.length > 0) return Array.from(primary);
    return Array.from(document.querySelectorAll<HTMLElement>(ROW_FALLBACK_SELECTOR));
  },

  extractSender(row: HTMLElement): { name: string; email: string } | null {
    const chip = row.querySelector<HTMLElement>(SENDER_TESTID_SELECTOR);
    if (chip) {
      const email = chip.getAttribute('data-email') ?? chip.getAttribute('title') ?? '';
      const name = (chip.textContent ?? '').trim();
      if (email.includes('@')) return { name, email };
      const parsed = parseSenderText(chip.textContent ?? '');
      if (parsed?.email) return parsed;
      if (chip.getAttribute('title')) {
        const parsedTitle = parseSenderText(chip.getAttribute('title') ?? '');
        if (parsedTitle?.email) return parsedTitle;
      }
    }

    const ariaLabel = row.getAttribute('aria-label') ?? '';
    const parsedLabel = parseSenderText(ariaLabel);
    if (parsedLabel?.email) return parsedLabel;

    // Last-resort: scan row for any element whose title looks like an address.
    const titleEl = row.querySelector<HTMLElement>('[title*="@"]');
    if (titleEl) {
      const title = titleEl.getAttribute('title') ?? '';
      const parsedT = parseSenderText(title);
      if (parsedT?.email) {
        return {
          name: parsedT.name || (titleEl.textContent ?? '').trim(),
          email: parsedT.email,
        };
      }
    }
    return null;
  },

  extractOpenedSender(opened: HTMLElement): { name: string; email: string } | null {
    for (const scope of openedMessageScopes(opened)) {
      const candidates = scope.querySelectorAll<HTMLElement>(
        '[data-testid*="sender"][data-email], [data-testid*="sender"][title*="@"], [data-testid="message-header"] [title*="@"]',
      );
      for (const candidate of candidates) {
        const parsed =
          parseSenderText(candidate.getAttribute('data-email') ?? '') ??
          parseSenderText(candidate.getAttribute('title') ?? '') ??
          parseSenderText(candidate.getAttribute('aria-label') ?? '') ??
          parseSenderText(candidate.textContent ?? '');
        if (!parsed?.email) continue;
        return {
          name: parsed.name || (candidate.textContent ?? '').trim(),
          email: parsed.email,
        };
      }
    }
    return null;
  },

  extractMessageContext(element, surface) {
    const fromDom = contextFromElement(element, CONTEXT_ATTRIBUTES);
    if (surface === 'row') return fromDom;
    return mergeMessageContexts(
      fromDom,
      contextFromCurrentUrl({ threadPath: /\/thread\/([^/?#]+)/i }),
    );
  },

  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void {
    if (row.querySelector('.mailshade-eye')) return;
    const icon = createEyeIcon({ tooltip: trackerEyeTooltip(event) });
    // Anchor near the sender chip when present so the eye visually leads the
    // sender name, otherwise prepend to the row container.
    const chip = row.querySelector<HTMLElement>(SENDER_TESTID_SELECTOR);
    const target = chip?.parentElement ?? row;
    target.prepend(icon);
  },

  findOpenedEmail(): HTMLElement | null {
    return superhumanAdapter.findOpenedEmails?.()[0] ?? null;
  },

  findOpenedEmails(): HTMLElement[] {
    const conversations = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="conversation"]'),
    ).filter((root) => isOpenedEmailRootVisible(root) && !hasExplicitCollapsedState(root));
    const opened: HTMLElement[] = [];
    for (const conversation of conversations) {
      const articles = Array.from(
        conversation.querySelectorAll<HTMLElement>('[role="article"]'),
      ).filter(
        (root) =>
          isOpenedEmailRootVisible(root) &&
          !hasExplicitCollapsedState(root) &&
          !hasExplicitCollapsedState(root.parentElement),
      );
      opened.push(...(articles.length > 0 ? articles : [conversation]));
    }
    if (opened.length > 0) return [...new Set(opened)];

    for (const sel of OPENED_SELECTORS) {
      const matches = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(
        (root) =>
          isOpenedEmailRootVisible(root) &&
          !hasExplicitCollapsedState(root) &&
          !hasExplicitCollapsedState(root.parentElement),
      );
      if (matches.length > 0) return [...new Set(matches)];
    }
    return [];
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
      senderLabel: t('superhuman_banner_sender_prefix'),
      senderText: sender?.email,
      detailsLabel: t('superhuman_banner_details'),
      dismissLabel: t('superhuman_banner_dismiss'),
      trackers: events,
    });
    emailEl.prepend(banner);
  },

  resolveSenderFromPoint(el: HTMLElement): SenderPointResult {
    const row = el.closest<HTMLElement>(ROW_CLOSEST_SELECTOR);
    if (!row) return { ok: false, reason: 'no-row' };
    const sender = superhumanAdapter.extractSender(row);
    const domain = sender?.email.split('@')[1]?.toLowerCase().trim();
    if (!domain) return { ok: false, reason: 'no-sender' };
    return { ok: true, emailDomain: domain };
  },
};

function openedMessageScopes(opened: HTMLElement): HTMLElement[] {
  const scopes: HTMLElement[] = [];
  let current: HTMLElement | null = opened;
  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current !== opened && current.querySelectorAll('[role="article"]').length > 1) break;
    scopes.push(current);
    if (current.matches('[role="main"], body')) break;
    current = current.parentElement;
  }
  return scopes;
}

function parseSenderText(text: string): { name: string; email: string } | null {
  const m = SENDER_EMAIL_RX.exec(text);
  if (!m) return null;
  if (m[2]) return { name: (m[1] ?? '').trim(), email: m[2].trim() };
  if (m[3]) return { name: '', email: m[3].trim() };
  return null;
}
