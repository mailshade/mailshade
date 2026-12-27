/**
 * Content-side tracker event discovery and per-message UI reconciliation.
 *
 * Production Chrome does not expose DNR match callbacks to packed extensions,
 * so content scripts report tracker URLs present in the mail DOM. Every event
 * is tied to opaque message/thread ids when the provider exposes them; subject
 * and body text are never read for attribution or persisted.
 */

import { DEFAULT_SETTINGS } from '../core/settings';
import type {
  BlockedEvent,
  ClientId,
  MessageContext,
  RuntimeMessage,
  SenderRef,
  Settings,
} from '../core/types';
import { isConfirmedTrackerEvent, reportedEventConfidence } from '../core/types';
import { unwrapUrl } from '../core/linkUnwrapper';
import { loadTrackerDb, lookupVendorByUrl } from '../core/trackerDb';
import type { ContentScriptActivity } from './clients/base';
import { getOpenedEmailRoots, type ClientAdapter } from './injector';
import { BANNER_DISMISS_EVENT } from './widgets/banner';
import { summarizeTrackerEvents } from './trackerPresentation';
import { mergeMessageContexts, messageContextKey, messageContextsMatch } from './messageContext';
import { getI18nRevision } from '../utils/i18n';
import { imageClassificationUrl } from '../core/unknownPixelProtection';
import { classifyImageDelivery } from './pixelClassifier';
import {
  getNeutralizedPixelRecord,
  imageHasNeutralizedPixelDomState,
  UNKNOWN_PIXEL_DOM_MARKER,
} from './unknownPixelState';
import { effectiveDocumentUrl } from './documentUrl';
import { actionOwnedUnknownDirect, resolveRenderedImageUrl } from './unknownPixelCandidate';

const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACTION_BANNER_WINDOW_MS = 30 * 1000;
const UI_KEY_ATTRIBUTE = 'mailshadeEventKey';

export interface DetectedTrackerScan {
  /** All unique events discovered during this reconciliation pass. */
  events: BlockedEvent[];
  /** Events discovered across every currently expanded message root. */
  openedEvents: BlockedEvent[];
  /** Per-root snapshots used to keep banners and message attribution isolated. */
  openedMessages: OpenedMessageScan[];
}

export interface OpenedMessageScan {
  root: HTMLElement;
  events: BlockedEvent[];
  context: MessageContext | null;
  sender: SenderRef | undefined;
  actionContext: MessageContext | null;
  actionSender: SenderRef | undefined;
}

interface ElementOccurrence {
  discriminator: string;
  id: string;
}

interface ActionBannerCorrelation {
  discriminator: string;
  markers: HTMLImageElement[];
  events: BlockedEvent[];
}

let elementOccurrences = new WeakMap<HTMLElement, ElementOccurrence>();
let dismissedBannerOccurrences = new WeakMap<HTMLElement, string>();
let occurrenceSequence = 0;
let activeOpenedRoots = new Set<HTMLElement>();
let actionBannerCorrelations = new WeakMap<HTMLElement, ActionBannerCorrelation>();

/**
 * Scan, persist and return the exact current DOM snapshot. Repeated polls of
 * the same mounted message reuse an occurrence id, while a later DOM mount
 * receives a new id and can be recorded as a legitimate new occurrence.
 */
export async function reportDetectedTrackers(
  adapter: ClientAdapter,
  client: ClientId = adapter.id,
  settings?: Settings,
  lifecycle?: ContentScriptActivity,
): Promise<DetectedTrackerScan> {
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return emptyScan();
  await loadTrackerDb();
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return emptyScan();
  const effectiveSettings = settings ?? (await fetchContentSettings());
  if (
    !isReconciliationActive(lifecycle) ||
    !isDocumentVisible() ||
    !effectiveSettings.clients[client]
  )
    return emptyScan();
  const scan = collectDetectedTrackerScan(adapter, Date.now(), client, effectiveSettings);
  for (const event of scan.events) {
    if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return emptyScan();
    await sendEvent(event);
  }
  return isReconciliationActive(lifecycle) && isDocumentVisible() ? scan : emptyScan();
}

/**
 * One shared runtime path for all supported clients. Inbox indicators match
 * opaque message/thread context only — sender-domain fallback is deliberately
 * forbidden because it attributes unrelated messages to each other.
 */
export async function reconcileDetectedTrackers(
  adapter: ClientAdapter,
  client: ClientId = adapter.id,
  lifecycle?: ContentScriptActivity,
): Promise<void> {
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return;
  const settings = await fetchContentSettings();
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return;

  // A stale registration or missed teardown must never keep scanning or
  // intercepting a client after its setting has been switched off.
  if (!settings.clients[client]) {
    clearAllInPageUi(adapter);
    return;
  }

  const scan = await reportDetectedTrackers(adapter, client, settings, lifecycle);
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return;

  if (!settings.showInPageIndicator) {
    clearAllInPageUi(adapter);
    return;
  }

  const recent = await fetchRecentEvents(client);
  if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return;
  const candidates = uniqueEvents([...scan.events, ...recent]);

  for (const row of adapter.findEmailRows()) {
    const sender = senderRefFromRaw(adapter.extractSender(row));
    if (senderPolicy(sender, settings) === 'allow') {
      removeWidget(row, '.mailshade-eye');
      continue;
    }

    const context = adapter.extractMessageContext(row, 'row');
    const match = findEventForMessage(candidates, context);
    reconcileEyeIndicator(adapter, row, match);
  }

  for (const opened of scan.openedMessages) {
    if (!isReconciliationActive(lifecycle) || !isDocumentVisible()) return;
    const actionEvents = recentNeutralizedEventsForOpened(opened, recent, client, settings);
    reconcileOpenedBanner(adapter, opened.root, uniqueEvents([...opened.events, ...actionEvents]));
  }
}

function isReconciliationActive(lifecycle?: ContentScriptActivity): boolean {
  return lifecycle?.active ?? true;
}

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function emptyScan(): DetectedTrackerScan {
  return { events: [], openedEvents: [], openedMessages: [] };
}

/** Backwards-compatible flat collector used by focused unit tests. */
export function collectDetectedTrackers(
  adapter: ClientAdapter,
  now: number = Date.now(),
  client: ClientId = adapter.id,
  settings: Settings = DEFAULT_SETTINGS,
): BlockedEvent[] {
  return collectDetectedTrackerScan(adapter, now, client, settings).events;
}

export function collectDetectedTrackerScan(
  adapter: ClientAdapter,
  now: number = Date.now(),
  client: ClientId = adapter.id,
  settings: Settings = DEFAULT_SETTINGS,
): DetectedTrackerScan {
  const all = new Map<string, BlockedEvent>();
  const pageUrl = effectiveDocumentUrl();

  for (const row of adapter.findEmailRows()) {
    const sender = senderRefFromRaw(adapter.extractSender(row));
    const context = adapter.extractMessageContext(row, 'row');
    const occurrenceId = occurrenceFor(row, client, context, sender, pageUrl, now);
    for (const event of collectFromElement(
      row,
      client,
      sender,
      context,
      occurrenceId,
      now,
      settings,
      false,
    )) {
      all.set(event.id, event);
    }
  }

  const openedEvents = new Map<string, BlockedEvent>();
  const openedMessages: OpenedMessageScan[] = [];
  const openedRoots = getOpenedEmailRoots(adapter);
  const currentOpenedRoots = new Set(openedRoots);
  for (const priorRoot of activeOpenedRoots) {
    if (currentOpenedRoots.has(priorRoot)) continue;
    // A close/reopen transition may reuse the same provider DOM node. Drop
    // only the root that left the expanded set; other open messages retain
    // their stable occurrence ids across the same poll.
    elementOccurrences.delete(priorRoot);
    actionBannerCorrelations.delete(priorRoot);
  }
  activeOpenedRoots = currentOpenedRoots;

  for (const opened of openedRoots) {
    const actionContext = adapter.extractMessageContext(opened, 'opened');
    const actionRawSender = adapter.extractOpenedSender?.(opened);
    const actionSender = senderRefFromRaw(actionRawSender);
    const context = resolveOpenedContext(adapter, opened, openedRoots.length);
    const sender = resolveOpenedSender(adapter, opened, context, openedRoots.length);
    const occurrenceId = occurrenceFor(opened, client, context, sender, pageUrl, now);
    const eventsForRoot = new Map<string, BlockedEvent>();
    for (const event of collectFromElement(
      opened,
      client,
      sender,
      context,
      occurrenceId,
      now,
      settings,
      true,
    )) {
      eventsForRoot.set(event.id, event);
      openedEvents.set(event.id, event);
      all.set(event.id, event);
    }
    openedMessages.push({
      root: opened,
      events: [...eventsForRoot.values()],
      context,
      sender,
      actionContext,
      actionSender,
    });
  }

  return {
    events: [...all.values()],
    openedEvents: [...openedEvents.values()],
    openedMessages,
  };
}

export async function fetchRecentEvents(client: ClientId): Promise<BlockedEvent[]> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
    ?.runtime;
  if (!runtime || typeof runtime.sendMessage !== 'function') return [];

  const now = Date.now();
  const msg: RuntimeMessage = {
    type: 'event:list',
    // Inbox reconciliation needs message identities, not the report's
    // presentation-only recentActivity slice (which is capped at 50). Do not
    // cap this identity window: a busy inbox must not lose exact row matches
    // merely because unrelated tracker events were newer.
    filter: { from: now - HISTORY_WINDOW_MS, to: now, client },
  };
  try {
    const events = (await chrome.runtime.sendMessage(msg)) as BlockedEvent[] | undefined;
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}

export function findEventForMessage(
  events: readonly BlockedEvent[],
  context: MessageContext | null | undefined,
): BlockedEvent | undefined {
  if (!context) return undefined;
  const matchesContext = (event: BlockedEvent): boolean =>
    messageContextsMatch(event.message, context);
  return (
    events.find((event) => matchesContext(event) && isConfirmedTrackerEvent(event)) ??
    events.find(matchesContext)
  );
}

/**
 * Bridge a scoped action event from the dedicated content-script bundle back
 * into the opened-message banner. No thread/domain fallback is allowed: the
 * current root must retain the empty boolean marker and both the opaque
 * provider message id and normalized sender address must match exactly.
 */
function recentNeutralizedEventsForOpened(
  opened: OpenedMessageScan,
  recent: readonly BlockedEvent[],
  client: ClientId,
  settings: Settings,
): BlockedEvent[] {
  const currentMarkers = Array.from(
    opened.root.querySelectorAll<HTMLImageElement>(`img[${UNKNOWN_PIXEL_DOM_MARKER}]`),
  ).filter(
    (image) =>
      image.getAttribute(UNKNOWN_PIXEL_DOM_MARKER) === '' &&
      imageHasNeutralizedPixelDomState(image),
  );
  const messageId = opened.actionContext?.messageId;
  const actionSender = opened.actionSender;
  if (
    currentMarkers.length === 0 ||
    !messageId ||
    !actionSender ||
    senderMatchesList(actionSender, settings.whitelistedSenders)
  ) {
    actionBannerCorrelations.delete(opened.root);
    return [];
  }
  const senderEmail = actionSender.email;

  const discriminator = [client, messageId, opened.actionContext?.threadId ?? '', senderEmail].join(
    '\u001f',
  );
  const cached = actionBannerCorrelations.get(opened.root);
  if (
    cached?.discriminator === discriminator &&
    cached.markers.length === currentMarkers.length &&
    cached.markers.every((marker, index) => marker === currentMarkers[index]) &&
    cached.events.every((event) => !domainMatchesList(event.domain, settings.whitelistedDomains))
  ) {
    return cached.events;
  }
  if (cached) actionBannerCorrelations.delete(opened.root);

  const now = Date.now();
  const candidates = uniqueEvents(recent).filter((event) => {
    if (
      event.timestamp > now ||
      event.timestamp < now - ACTION_BANNER_WINDOW_MS ||
      event.client !== client ||
      event.type !== 'pixel' ||
      event.evidenceKind !== 'heuristic-pixel' ||
      event.confidence !== 'suspected' ||
      event.outcome !== 'dom-neutralized' ||
      event.delivery !== 'direct' ||
      event.message?.messageId !== messageId ||
      event.sender?.email !== senderEmail ||
      domainMatchesList(event.domain, settings.whitelistedDomains)
    ) {
      return false;
    }
    try {
      const parsed = new URL(event.url);
      return (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.hostname.toLowerCase() === event.domain.toLowerCase() &&
        event.url === `${parsed.origin}/`
      );
    } catch {
      return false;
    }
  });
  if (candidates.length !== currentMarkers.length) return [];
  actionBannerCorrelations.set(opened.root, {
    discriminator,
    markers: currentMarkers,
    events: candidates,
  });
  return candidates;
}

function collectFromElement(
  root: HTMLElement,
  client: ClientId,
  sender: SenderRef | undefined,
  message: MessageContext | null,
  occurrenceId: string,
  timestamp: number,
  settings: Settings,
  openedMessage: boolean,
): BlockedEvent[] {
  const policy = senderPolicy(sender, settings);
  if (policy === 'allow') return [];
  const aggressiveness = policy === 'block' ? 'strict' : settings.aggressiveness;
  const events: BlockedEvent[] = [];

  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img[src]'))) {
    const neutralized = getNeutralizedPixelRecord(img);
    // The dedicated action runtime is the only persistence owner even when a
    // browser happens to expose its isolated-world WeakMap to this bundle.
    if (neutralized) continue;
    const actionOwnership = actionOwnedUnknownDirect({
      image: img,
      pageUrl: effectiveDocumentUrl(),
      client,
      settings,
      openedMessage,
    });
    if (actionOwnership) continue;

    const renderedUrl = resolveRenderedImageUrl(img);
    const url = imageClassificationUrl(renderedUrl);
    if (domainMatchesList(safeHostname(url), settings.whitelistedDomains)) continue;
    const vendor = lookupVendorByUrl(url);
    if (!vendor && !shouldDetectUnknownPixel(img, url, aggressiveness)) continue;
    events.push(
      makeEvent({
        type: 'pixel',
        url,
        vendor: vendor?.vendor,
        evidenceKind: vendor ? 'known-pixel-endpoint' : 'heuristic-pixel',
        confidence: vendor ? 'confirmed' : 'suspected',
        client,
        sender,
        message,
        occurrenceId,
        timestamp,
        outcome: 'detected',
        delivery: classifyImageDelivery(renderedUrl, effectiveDocumentUrl()),
      }),
    );
  }

  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const href = anchor.href;
    const unwrapped = unwrapUrl(href);
    if (unwrapped.recognition === 'none') continue;
    if (domainMatchesList(safeHostname(href), settings.whitelistedDomains)) continue;
    // Generic opaque-redirect recognition is warning-only. Without a known
    // vendor pattern, recording it would inflate the confirmed tracker count.
    if (unwrapped.recognition !== 'known') continue;
    const vendor = unwrapped.vendor ?? lookupVendorByUrl(href)?.vendor;
    events.push(
      makeEvent({
        type: 'link',
        url: href,
        vendor,
        evidenceKind: 'known-link-redirect',
        confidence: 'confirmed',
        client,
        sender,
        message,
        occurrenceId,
        timestamp,
      }),
    );
  }

  return uniqueEvents(events);
}

function makeEvent(input: {
  type: 'pixel' | 'link';
  url: string;
  vendor: string | undefined;
  evidenceKind: NonNullable<BlockedEvent['evidenceKind']>;
  confidence: NonNullable<BlockedEvent['confidence']>;
  client: ClientId;
  sender: SenderRef | undefined;
  message: MessageContext | null;
  occurrenceId: string;
  timestamp: number;
  outcome?: NonNullable<BlockedEvent['outcome']>;
  delivery?: BlockedEvent['delivery'];
}): BlockedEvent {
  return {
    id: stableEventId([
      input.client,
      input.type,
      input.sender?.email ?? '',
      messageContextKey(input.message),
      input.url,
      input.occurrenceId,
    ]),
    timestamp: input.timestamp,
    type: input.type,
    evidenceKind: input.evidenceKind,
    confidence: input.confidence,
    outcome: input.outcome ?? 'detected',
    ...(input.delivery ? { delivery: input.delivery } : {}),
    url: urlOriginForStorage(input.url),
    domain: safeHostname(input.url),
    trackerVendor: input.vendor,
    client: input.client,
    tabId: -1,
    sender: input.sender,
    message: input.message ?? undefined,
    occurrenceId: input.occurrenceId,
  };
}

function urlOriginForStorage(value: string): string {
  try {
    const parsed = new URL(value);
    return `${parsed.origin}/`;
  } catch {
    return '';
  }
}

function resolveOpenedSender(
  adapter: ClientAdapter,
  opened: HTMLElement,
  context: MessageContext | null,
  openedCount: number,
): SenderRef | undefined {
  const fromOpened = senderRefFromRaw(adapter.extractOpenedSender?.(opened));
  if (fromOpened) return fromOpened;

  const matchingRow = findUniqueRowForContext(adapter, context, openedCount > 1);
  const fromMatchingRow = matchingRow
    ? senderRefFromRaw(adapter.extractSender(matchingRow))
    : undefined;
  if (fromMatchingRow) return fromMatchingRow;

  // Selection, single-row and global-header fallbacks are safe only when one
  // opened message exists. Reusing them for a conversation with two expanded
  // messages would silently assign the first sender to every message.
  if (openedCount === 1) {
    const selected = findSelectedRow(adapter);
    const fromSelected = selected ? senderRefFromRaw(adapter.extractSender(selected)) : undefined;
    if (fromSelected) return fromSelected;

    const rows = adapter.findEmailRows();
    const onlyRow = rows[0];
    if (rows.length === 1 && onlyRow) {
      return senderRefFromRaw(adapter.extractSender(onlyRow));
    }

    return senderRefFromRaw(findHeaderSender());
  }

  return senderRefFromRaw(findHeaderSender(opened));
}

function resolveOpenedContext(
  adapter: ClientAdapter,
  opened: HTMLElement,
  openedCount: number,
): MessageContext | null {
  const fromOpened = adapter.extractMessageContext(opened, 'opened');
  const matchingRow = findUniqueRowForContext(adapter, fromOpened, openedCount > 1);
  const fallbackRow = matchingRow ?? (openedCount === 1 ? findSelectedRow(adapter) : undefined);
  const fromRow = fallbackRow ? adapter.extractMessageContext(fallbackRow, 'row') : null;
  return mergeMessageContexts(fromOpened, fromRow);
}

function findUniqueRowForContext(
  adapter: ClientAdapter,
  context: MessageContext | null | undefined,
  requireExactMessage = false,
): HTMLElement | undefined {
  if (!context) return undefined;
  const matches = adapter.findEmailRows().filter((row) => {
    const rowContext = adapter.extractMessageContext(row, 'row');
    if (requireExactMessage) {
      return Boolean(
        context.messageId && rowContext?.messageId && context.messageId === rowContext.messageId,
      );
    }
    return messageContextsMatch(rowContext, context);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function findSelectedRow(adapter: ClientAdapter): HTMLElement | undefined {
  return adapter
    .findEmailRows()
    .find(
      (row) =>
        row.getAttribute('aria-selected') === 'true' ||
        row.getAttribute('aria-current') === 'true' ||
        row.matches('[data-selected="true"], [data-test-selected="true"], .selected'),
    );
}

function findHeaderSender(root: ParentNode = document): { name: string; email: string } | null {
  const selectors = [
    '.gD[email]',
    '[data-testid="message-header"] [data-email]',
    '[data-testid="message-header"] [title*="@"]',
    '[data-testid="message-header"] [email]',
    '[email][name]',
  ] as const;

  for (const selector of selectors) {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const email =
      el.getAttribute('email') ??
      el.getAttribute('data-email') ??
      emailFromText(el.getAttribute('title') ?? '') ??
      emailFromText(el.textContent ?? '');
    if (!email) continue;
    const name = el.getAttribute('name') ?? (el.textContent ?? '').trim();
    return { name, email };
  }
  return null;
}

function senderRefFromRaw(
  sender: { name: string; email: string } | null | undefined,
): SenderRef | undefined {
  if (!sender?.email) return undefined;
  const email = sender.email.trim().toLowerCase();
  const emailDomain = email.split('@')[1]?.trim().toLowerCase();
  if (!emailDomain) return undefined;
  return {
    name: sender.name.trim(),
    email,
    emailDomain,
  };
}

function senderPolicy(
  sender: SenderRef | undefined,
  settings: Settings,
): 'allow' | 'block' | 'normal' {
  if (!sender) return 'normal';
  if (senderMatchesList(sender, settings.blockedSenders)) return 'block';
  if (senderMatchesList(sender, settings.whitelistedSenders)) return 'allow';
  return 'normal';
}

function senderMatchesList(sender: SenderRef, entries: readonly string[]): boolean {
  return entries.some((raw) => {
    const value = raw
      .trim()
      .toLowerCase()
      .replace(/^mailto:/, '')
      .replace(/^\*?@/, '');
    if (!value) return false;
    if (value.includes('@')) return sender.email === value;
    return sender.emailDomain === value || sender.emailDomain.endsWith(`.${value}`);
  });
}

function domainMatchesList(hostname: string, entries: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  return entries.some((raw) => {
    const value = raw
      .trim()
      .toLowerCase()
      .replace(/^\*\.?/, '');
    return Boolean(value && (host === value || host.endsWith(`.${value}`)));
  });
}

function shouldDetectUnknownPixel(
  img: HTMLImageElement,
  url: string,
  aggressiveness: Settings['aggressiveness'],
): boolean {
  if (aggressiveness === 'permissive') return false;
  const urlSignal = looksLikeTrackerPixelUrl(url);
  const presentationSignal = isTinyOrHiddenExternalImage(img, url);
  // Balanced is the default: an ordinary filename containing "open",
  // "tracking" or "beacon" must never become a confirmed event on that
  // word alone. Require two independent signals. Strict mode remains an
  // explicit, user-selected diagnostic mode that accepts either signal.
  if (aggressiveness === 'balanced') return urlSignal && presentationSignal;
  return urlSignal || presentationSignal;
}

function looksLikeTrackerPixelUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const path = parsed.pathname.toLowerCase();
  const pathSignal = /(?:^|[._/-])(?:open|pixel|beacon|track(?:ing)?)(?:[._/-]|$)/.test(path);
  if (!pathSignal) return false;
  const querySignal = ['id', 'uid', 'mid', 'message_id', 'campaign_id', 'recipient', 'email'].some(
    (name) => parsed.searchParams.has(name),
  );
  return querySignal || /\.(?:gif|png|webp)$/i.test(path);
}

function isTinyOrHiddenExternalImage(img: HTMLImageElement, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  const pageHost = safeHostname(effectiveDocumentUrl());
  if (pageHost && parsed.hostname === pageHost) return false;

  const width = explicitDimension(img, 'width');
  const height = explicitDimension(img, 'height');
  const tiny = width !== undefined && height !== undefined && width <= 2 && height <= 2;
  const style = img.style;
  const hidden =
    img.hidden ||
    img.getAttribute('aria-hidden') === 'true' ||
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.opacity === '0';
  return tiny || hidden;
}

function explicitDimension(
  img: HTMLImageElement,
  dimension: 'width' | 'height',
): number | undefined {
  const inlineStyle = img.style[dimension].trim().toLowerCase();
  if (inlineStyle) {
    const match = /^(?:(?:\d+(?:\.\d+)?|\.\d+)px|0(?:\.0+)?)$/.exec(inlineStyle);
    if (!match) return undefined;
    const value = Number.parseFloat(inlineStyle);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  const attribute = img.getAttribute(dimension)?.trim() ?? '';
  if (!/^\d+$/.test(attribute)) return undefined;
  const value = Number(attribute);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function occurrenceFor(
  root: HTMLElement,
  client: ClientId,
  context: MessageContext | null,
  sender: SenderRef | undefined,
  pageUrl: string | undefined,
  now: number,
): string {
  const discriminator = [
    client,
    messageContextKey(context),
    sender?.email ?? '',
    pageUrl ?? '',
  ].join('\u001f');
  const existing = elementOccurrences.get(root);
  if (existing?.discriminator === discriminator) return existing.id;

  occurrenceSequence += 1;
  const id = `view-${stableEventId([discriminator, String(now), String(occurrenceSequence)]).slice(8)}`;
  elementOccurrences.set(root, { discriminator, id });
  return id;
}

function reconcileEyeIndicator(
  adapter: ClientAdapter,
  row: HTMLElement,
  event: BlockedEvent | undefined,
): void {
  const existing = row.querySelector<HTMLElement>('.mailshade-eye');
  if (!event) {
    existing?.remove();
    return;
  }
  const key = [
    messageContextKey(event.message),
    reportedEventConfidence(event),
    event.trackerVendor ?? event.domain,
    String(getI18nRevision()),
  ].join('\u001f');
  if (existing?.dataset[UI_KEY_ATTRIBUTE] === key) return;
  existing?.remove();
  adapter.insertEyeIndicator(row, event);
  const inserted = row.querySelector<HTMLElement>('.mailshade-eye');
  if (inserted) inserted.dataset[UI_KEY_ATTRIBUTE] = key;
}

function reconcileOpenedBanner(
  adapter: ClientAdapter,
  opened: HTMLElement,
  events: readonly BlockedEvent[],
): void {
  const existing = opened.querySelector<HTMLElement>('.mailshade-banner');
  if (events.length === 0) {
    existing?.remove();
    return;
  }
  const summary = summarizeTrackerEvents(events);
  const pixelCount = summary.confirmedPixelCount;
  const linkCount = summary.confirmedLinkCount;
  const suspectedCount = summary.suspectedCount;
  const eventKey = events[0]?.occurrenceId ?? messageContextKey(events[0]?.message);
  const dismissedOccurrence = dismissedBannerOccurrences.get(opened);
  if (dismissedOccurrence === eventKey) {
    existing?.remove();
    return;
  }
  if (dismissedOccurrence) dismissedBannerOccurrences.delete(opened);
  const detailsKey = events
    .map(
      (event) =>
        `${reportedEventConfidence(event)}:${event.trackerVendor ?? event.sender?.vendor ?? event.domain}`,
    )
    .sort()
    .join('\u001e');
  const key = `${eventKey}\u001f${getI18nRevision()}\u001f${detailsKey}`;
  if (
    existing?.dataset[UI_KEY_ATTRIBUTE] === key &&
    existing.dataset.pixelCount === String(pixelCount) &&
    existing.dataset.linkCount === String(linkCount) &&
    existing.dataset.suspectedCount === String(suspectedCount)
  ) {
    return;
  }
  existing?.remove();
  adapter.insertOpenedBanner(opened, [...events]);
  const inserted = opened.querySelector<HTMLElement>('.mailshade-banner');
  if (inserted) {
    inserted.dataset[UI_KEY_ATTRIBUTE] = key;
    inserted.addEventListener(
      BANNER_DISMISS_EVENT,
      () => dismissedBannerOccurrences.set(opened, eventKey),
      { once: true },
    );
  }
}

function removeWidget(root: HTMLElement, selector: string): void {
  root.querySelector<HTMLElement>(selector)?.remove();
}

export function clearAllInPageUi(adapter?: ClientAdapter): void {
  const documents = new Set<Document>([document]);
  try {
    for (const nested of adapter?.findLinkInterceptorDocuments?.() ?? []) {
      documents.add(nested);
    }
  } catch {
    // A provider may detach its message frame during teardown.
  }
  for (const ownerDocument of documents) {
    for (const element of ownerDocument.querySelectorAll<HTMLElement>(
      '.mailshade-eye, .mailshade-banner',
    )) {
      element.remove();
    }
  }
}

function uniqueEvents(events: readonly BlockedEvent[]): BlockedEvent[] {
  const unique = new Map<string, BlockedEvent>();
  for (const event of events) unique.set(event.id, event);
  return [...unique.values()];
}

function emailFromText(text: string): string | undefined {
  const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text);
  return match?.[0]?.toLowerCase();
}

function stableEventId(parts: readonly string[]): string {
  let hash = 0x811c9dc5;
  const joined = parts.join('\u001f');
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `content-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

async function sendEvent(event: BlockedEvent): Promise<void> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
    ?.runtime;
  if (!runtime || typeof runtime.sendMessage !== 'function') return;
  const msg: RuntimeMessage = { type: 'event:report', event };
  try {
    await chrome.runtime.sendMessage(msg);
  } catch {
    // Background may be cold/reloading; the next poll reuses the same id.
  }
}

async function fetchContentSettings(): Promise<Settings> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
    ?.runtime;
  if (!runtime || typeof runtime.sendMessage !== 'function') return cloneDefaultSettings();
  const msg: RuntimeMessage = { type: 'settings:get' };
  try {
    const stored = (await chrome.runtime.sendMessage(msg)) as Partial<Settings> | undefined;
    if (!stored) return cloneDefaultSettings();
    return {
      ...cloneDefaultSettings(),
      ...stored,
      clients: { ...DEFAULT_SETTINGS.clients, ...(stored.clients ?? {}) },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(stored.shortcuts ?? {}) },
    };
  } catch {
    return cloneDefaultSettings();
  }
}

function cloneDefaultSettings(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    whitelistedSenders: [...DEFAULT_SETTINGS.whitelistedSenders],
    blockedSenders: [...DEFAULT_SETTINGS.blockedSenders],
    whitelistedDomains: [...DEFAULT_SETTINGS.whitelistedDomains],
  };
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** @internal Focused tests reset view-session state without touching storage. */
export function __resetDetectionSessionsForTests(): void {
  elementOccurrences = new WeakMap<HTMLElement, ElementOccurrence>();
  dismissedBannerOccurrences = new WeakMap<HTMLElement, string>();
  occurrenceSequence = 0;
  activeOpenedRoots = new Set<HTMLElement>();
  actionBannerCorrelations = new WeakMap<HTMLElement, ActionBannerCorrelation>();
}
