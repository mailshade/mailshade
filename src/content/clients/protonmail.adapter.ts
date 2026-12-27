/**
 * ProtonMail adapter — mail.proton.me.
 *
 * QA NOTE — constrained value-add: ProtonMail is end-to-end encrypted and
 * routes inline images through its own anonymising image proxy by default
 * (Settings → Email → Privacy & Tracking). When that proxy is on (the
 * factory default), tracking pixels are loaded by Proton's infrastructure
 * rather than the recipient browser, so DNR pixel-blocking applied to the
 * page never sees them. Mailshade still adds value when a supported tracking
 * signal remains in the rendered message:
 *   - Link-redirect recognition and warnings for links still visible in the
 *     message DOM.
 *   - Pixel/link attribution and in-page UI for concrete URLs that Mailshade
 *     can actually observe. Sender identity alone never creates an event.
 * If a user disables Proton's image proxy, full pixel coverage returns.
 *
 * Selector strategy (verified against the public protonmail-web OSS repo
 * + the live mail.proton.me DOM as of 2026):
 *   - Row:     `[data-shortcut-target="item-container"]`
 *   - Sender:  `[data-testid="message-row:sender-address"]`
 *              → fallback `[data-testid="message-row:sender"]`
 *              → fallback row.getAttribute('data-shortcut-fallback-focus')
 *   - Opened:  `iframe[data-testid="content-iframe"] #proton-root`
 *              → outer `[data-shortcut-target="message-container"]`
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

const ROW_SELECTOR = '[data-shortcut-target="item-container"]';
const SENDER_ADDRESS_SELECTOR = '[data-testid="message-row:sender-address"]';
const SENDER_NAME_SELECTOR = '[data-testid="message-row:sender"]';
const OPENED_SELECTORS = [
  '[data-testid="message-view"]',
  '[data-shortcut-target="message-container"]',
] as const;
const MESSAGE_CONTAINER_SELECTOR = '[data-shortcut-target="message-container"]';
const MESSAGE_IFRAME_SELECTOR = 'iframe[data-testid="content-iframe"]';
const MESSAGE_IFRAME_ROOT_SELECTOR = '#proton-root';
const OPENED_SENDER_SELECTOR = 'a[data-testid="recipients:sender"]';
const CONTEXT_ATTRIBUTES = {
  message: ['data-message-id', 'data-messageid', 'data-element-id'],
  thread: ['data-thread-id', 'data-conversation-id', 'data-conversationid'],
} as const;

const SENDER_EMAIL_RX = /([^<>\s][^<>]*?)\s*<\s*([^<>\s@]+@[^<>\s]+)\s*>|([^<>\s@]+@[^<>\s]+)/;

export const protonmailAdapter: ContextMenuCapableAdapter = {
  id: 'protonmail',
  match: /mail\.proton\.me/,

  findEmailRows(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  },

  extractSender(row: HTMLElement): { name: string; email: string } | null {
    const addressEl = row.querySelector<HTMLElement>(SENDER_ADDRESS_SELECTOR);
    if (addressEl) {
      const title = addressEl.getAttribute('title') ?? '';
      const text = (addressEl.textContent ?? '').trim();
      const parsedTitle = parseSenderText(title);
      if (parsedTitle?.email) {
        const nameEl = row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR);
        const name = (nameEl?.textContent ?? parsedTitle.name).trim();
        return { name, email: parsedTitle.email };
      }
      const parsedText = parseSenderText(text);
      if (parsedText?.email) {
        const nameEl = row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR);
        const name = (nameEl?.textContent ?? parsedText.name).trim();
        return { name, email: parsedText.email };
      }
      if (text.includes('@')) {
        return { name: text, email: text };
      }
    }

    const nameEl = row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR);
    if (nameEl) {
      const title = nameEl.getAttribute('title') ?? '';
      const parsed = parseSenderText(title);
      if (parsed?.email) {
        return { name: (nameEl.textContent ?? parsed.name).trim(), email: parsed.email };
      }
    }

    return null;
  },

  extractOpenedSender(opened: HTMLElement): { name: string; email: string } | null {
    const container = findOwningMessageContainer(opened);
    const senderEl = container?.querySelector<HTMLAnchorElement>(OPENED_SENDER_SELECTOR);
    if (!senderEl) return null;

    const hrefAddress = emailFromMailto(senderEl.getAttribute('href') ?? '');
    const parsed =
      parseSenderText(senderEl.getAttribute('title') ?? '') ??
      parseSenderText(senderEl.getAttribute('aria-label') ?? '') ??
      parseSenderText(senderEl.textContent ?? '');
    const email = hrefAddress ?? parsed?.email;
    if (!email) return null;
    const label = senderEl.querySelector<HTMLElement>('[data-testid="recipient-label"]');
    const name = (label?.textContent ?? parsed?.name ?? '').trim();
    return { name, email };
  },

  extractMessageContext(element, surface) {
    const fromDom = mergeMessageContexts(
      contextFromElement(element, CONTEXT_ATTRIBUTES),
      contextFromElement(findOwningMessageContainer(element) ?? element, CONTEXT_ATTRIBUTES),
    );
    if (surface === 'row') return fromDom;
    return mergeMessageContexts(
      fromDom,
      contextFromCurrentUrl({
        threadPath: /\/(?:inbox|all-mail|sent|archive|trash|spam)\/([^/?#]+)/i,
      }),
    );
  },

  insertEyeIndicator(row: HTMLElement, event: BlockedEvent): void {
    if (row.querySelector('.mailshade-eye')) return;
    const icon = createEyeIcon({ tooltip: trackerEyeTooltip(event) });
    const target =
      row.querySelector<HTMLElement>(SENDER_NAME_SELECTOR)?.parentElement ??
      row.querySelector<HTMLElement>(SENDER_ADDRESS_SELECTOR)?.parentElement ??
      row;
    target.prepend(icon);
  },

  findOpenedEmail(): HTMLElement | null {
    return protonmailAdapter.findOpenedEmails?.()[0] ?? null;
  },

  findOpenedEmails(): HTMLElement[] {
    const localRoot = document.querySelector<HTMLElement>(MESSAGE_IFRAME_ROOT_SELECTOR);
    if (localRoot) {
      const container = findOwningMessageContainer(localRoot);
      return isOpenedEmailRootVisible(localRoot) &&
        (!container ||
          (isOpenedEmailRootVisible(container) && !hasExplicitCollapsedState(container)))
        ? [localRoot]
        : [];
    }

    const roots: HTMLElement[] = [];
    for (const container of orderedMessageContainers()) {
      if (!isOpenedEmailRootVisible(container) || hasExplicitCollapsedState(container)) continue;
      const iframe = container.querySelector<HTMLIFrameElement>(MESSAGE_IFRAME_SELECTOR);
      try {
        const root = iframe?.contentDocument?.querySelector<HTMLElement>(
          MESSAGE_IFRAME_ROOT_SELECTOR,
        );
        roots.push(root ?? container);
      } catch {
        // A detached/navigating frame still leaves its outer message root.
        roots.push(container);
      }
    }

    for (const sel of OPENED_SELECTORS) {
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        if (!isOpenedEmailRootVisible(el) || hasExplicitCollapsedState(el)) continue;
        if (
          roots.some(
            (root) =>
              root === el ||
              el.contains(root) ||
              root.contains(el) ||
              findOwningMessageContainer(root) === el,
          )
        ) {
          continue;
        }
        roots.push(el);
      }
    }
    return [...new Set(roots)];
  },

  findLinkInterceptorDocuments(): Document[] {
    const documents = new Set<Document>();
    for (const iframe of document.querySelectorAll<HTMLIFrameElement>(MESSAGE_IFRAME_SELECTOR)) {
      try {
        const root = iframe.contentDocument?.querySelector<HTMLElement>(
          MESSAGE_IFRAME_ROOT_SELECTOR,
        );
        if (root) documents.add(root.ownerDocument);
      } catch {
        // Ignore unrelated/cross-origin frames. Proton's message frame is
        // same-origin (`about:blank` + allow-same-origin).
      }
    }
    return [...documents];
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
      senderLabel: t('protonmail_banner_sender_prefix'),
      senderText: sender?.email,
      detailsLabel: t('protonmail_banner_details'),
      dismissLabel: t('protonmail_banner_dismiss'),
      trackers: events,
    });
    emailEl.prepend(banner);
  },

  resolveSenderFromPoint(el: HTMLElement): SenderPointResult {
    const row = el.closest<HTMLElement>(ROW_SELECTOR);
    if (!row) return { ok: false, reason: 'no-row' };
    const sender = protonmailAdapter.extractSender(row);
    const domain = sender?.email.split('@')[1]?.toLowerCase().trim();
    if (!domain) return { ok: false, reason: 'no-sender' };
    return { ok: true, emailDomain: domain };
  },
};

function parseSenderText(text: string): { name: string; email: string } | null {
  const m = SENDER_EMAIL_RX.exec(text);
  if (!m) return null;
  if (m[2]) return { name: (m[1] ?? '').trim(), email: m[2].trim() };
  if (m[3]) return { name: '', email: m[3].trim() };
  return null;
}

function emailFromMailto(value: string): string | undefined {
  if (!value.toLowerCase().startsWith('mailto:')) return undefined;
  const address = value.slice('mailto:'.length).split(/[?#]/, 1)[0];
  if (!address) return undefined;
  try {
    return decodeURIComponent(address).trim();
  } catch {
    return address.trim();
  }
}

function orderedMessageContainers(): HTMLElement[] {
  const containers = Array.from(document.querySelectorAll<HTMLElement>(MESSAGE_CONTAINER_SELECTOR));
  const ordered = [
    ...containers.filter(
      (container) =>
        container.getAttribute('data-hasfocus') === 'true' || container.matches(':focus-within'),
    ),
    ...containers.filter((container) => container.getAttribute('data-expanded') === 'true'),
    ...containers,
  ];
  const seen = new Set<HTMLElement>();
  const unique: HTMLElement[] = [];
  for (const container of ordered) {
    if (seen.has(container)) continue;
    seen.add(container);
    unique.push(container);
  }
  return unique;
}

function findOwningMessageContainer(element: HTMLElement): HTMLElement | null {
  const local = element.closest<HTMLElement>(MESSAGE_CONTAINER_SELECTOR);
  if (local) return local;

  try {
    const frame = element.ownerDocument.defaultView?.frameElement;
    const fromFrame = frame?.closest<HTMLElement>(MESSAGE_CONTAINER_SELECTOR);
    if (fromFrame) return fromFrame;
  } catch {
    // Continue with the top-document lookup below.
  }

  // The normal production path above uses window.frameElement. This explicit
  // ownerDocument lookup also handles DOM implementations where frameElement
  // is unavailable and avoids depending on the child window global.
  for (const iframe of document.querySelectorAll<HTMLIFrameElement>(MESSAGE_IFRAME_SELECTOR)) {
    try {
      if (iframe.contentDocument !== element.ownerDocument) continue;
      return iframe.closest<HTMLElement>(MESSAGE_CONTAINER_SELECTOR);
    } catch {
      // Ignore a frame that navigated between enumeration and access.
    }
  }
  return null;
}
