/**
 * Capture-phase navigation interceptor — fires the link-warning modal
 * whenever the user activates a link recognised by `isTrackerRedirect()`
 * inside any of the supported mail hosts.
 *
 * Behaviour:
 *  - Capture phase (third arg = true) so we beat the mail host's own
 *    handlers; we can preventDefault before Gmail/Outlook see the event.
 *  - Navigation gestures: primary clicks (including keyboard activation),
 *    Ctrl/Cmd/Shift-clicks, and middle-button `auxclick` are intercepted
 *    before the browser can visit the redirect. Right-click/context-menu
 *    behaviour remains untouched.
 *  - "Allow next click" escape hatch: when window.__mailshadeNextClickAllowed
 *    is truthy we skip this event and clear the flag. A message iframe can be
 *    covered by both its document_start runtime and a same-origin top-frame
 *    fallback, so a continuation arms every accessible ancestor Window before
 *    HTMLAnchorElement.click(). Each realm then consumes its own one-shot flag
 *    and the provider sees exactly one synthetic re-click.
 *  - <a> ancestor resolution: composedPath() is preferred so clicks that
 *    land on nested children (icons, spans) still resolve to the link.
 *
 * Returns a teardown function — handy for unit tests and for content-script
 * lifetimes (Chrome MV3 keeps content scripts alive for the page lifetime,
 * but happy-dom test runs need to remove listeners between cases).
 */

import { isTrackerRedirect, unwrapUrl } from '../core/linkUnwrapper';
import { LICENSE_STORAGE_KEY } from '../core/license';
import {
  DEFAULT_SETTINGS,
  getSettings,
  requestWhitelistedDomain,
  SETTINGS_STORAGE_KEY,
} from '../core/settings';
import type { ClientId, Settings, UnwrappedLink } from '../core/types';
import { subscribeI18n, t } from '../utils/i18n';
import { getOpenedEmailRoots, type ClientAdapter } from './injector';
import { messageContextsMatch } from './messageContext';
import { openLinkWarningModal, type LinkWarningHandle } from './widgets/linkWarningModal';

declare global {
  interface Window {
    __mailshadeNextClickAllowed?: boolean;
  }
}

export interface LinkInterceptorOptions {
  /**
   * Invoked when a tracker-redirect link is clicked. The implementation
   * usually opens the link-warning modal — it owns the call into chrome.*
   * APIs (localisation, runtime.sendMessage, etc.). The interceptor itself
   * deliberately knows nothing about i18n or the modal.
   */
  onTrackerLink: (
    anchor: HTMLAnchorElement,
    unwrapped: UnwrappedLink,
    navigation: LinkNavigationIntent,
  ) => void;
  /** Optional provider adapter enables sender allow-list bypass in mail DOM. */
  adapter?: ClientAdapter;
  /** Production client gate. Omitted only by isolated unit consumers. */
  client?: ClientId;
}

/** Minimal, ephemeral navigation intent retained while the warning is open. */
export interface LinkNavigationIntent {
  /** Preserve the user's request for another tab/window without retaining raw key data. */
  disposition: 'current-context' | 'new-context';
  /** Alt/Option-click requested a download; replay only after an explicit safe decision. */
  downloadRequested?: true;
}

type LinkSettings = Pick<
  Settings,
  | 'blockLinkTrackers'
  | 'showLinkWarning'
  | 'whitelistedDomains'
  | 'whitelistedSenders'
  | 'blockedSenders'
  | 'clients'
>;

let currentLinkSettings: LinkSettings = pickLinkSettings(DEFAULT_SETTINGS);
let linkSettingsVersion = 0;
const ENTITLEMENT_REFRESH_INTERVAL_MS = 60_000;
const NESTED_DOCUMENT_SYNC_INTERVAL_MS = 1_000;
// Chromium normally emits only auxclick for a middle activation, but embedded
// webmail surfaces can synthesize a matching click first. Those two events may
// straddle a microtask checkpoint, so retain a narrowly-scoped gesture guard
// for a short monotonic-time window instead of clearing it in queueMicrotask.
const CROSS_EVENT_GESTURE_DEDUPE_MS = 250;

interface InterceptedGesture {
  anchor: HTMLAnchorElement;
  href: string;
  eventType: string;
  modifiers: string;
  navigation: LinkNavigationIntent;
  interceptedAt: number;
}

function pickLinkSettings(settings: Settings): LinkSettings {
  return {
    blockLinkTrackers: settings.blockLinkTrackers,
    showLinkWarning: settings.showLinkWarning,
    whitelistedDomains: [...settings.whitelistedDomains],
    whitelistedSenders: [...settings.whitelistedSenders],
    blockedSenders: [...settings.blockedSenders],
    clients: { ...settings.clients },
  };
}

export function installLinkInterceptor(opts: LinkInterceptorOptions): () => void {
  if (typeof document === 'undefined') return () => {};
  // Production entrypoints provide a client id. Start those listeners in an
  // inert state until the entitlement-aware background snapshot arrives.
  currentLinkSettings = pickLinkSettings(
    opts.client
      ? { ...DEFAULT_SETTINGS, blockLinkTrackers: false, clients: { ...DEFAULT_SETTINGS.clients } }
      : DEFAULT_SETTINGS,
  );
  requestLinkSettingsRefresh(Boolean(opts.client));

  let lastInterceptedGesture: InterceptedGesture | undefined;
  let gestureCleanupTimer: ReturnType<typeof setTimeout> | undefined;
  const clearInterceptedGesture = (): void => {
    lastInterceptedGesture = undefined;
    if (gestureCleanupTimer !== undefined) clearTimeout(gestureCleanupTimer);
    gestureCleanupTimer = undefined;
  };

  const listener = (ev: MouseEvent): void => {
    if (ev.defaultPrevented) return;
    const navigation = getNavigationIntent(ev);
    if (!navigation) return;

    // Single-shot bypass for the "Open original" branch.
    if (window.__mailshadeNextClickAllowed) {
      window.__mailshadeNextClickAllowed = false;
      return;
    }

    const anchor = findAnchorAncestor(ev);
    if (!anchor) return;
    const href = anchor.href;
    if (!href) return;
    if (!isTrackerRedirect(href)) return;
    if (opts.client && !currentLinkSettings.clients[opts.client]) return;
    if (!currentLinkSettings.blockLinkTrackers) return;
    if (isWhitelistedTracker(href)) return;
    if (isWhitelistedSenderLink(anchor, opts.adapter)) return;

    ev.preventDefault();
    // The listener is installed on the owning Window (the first capture
    // target) so it runs before provider document handlers even when those
    // handlers were registered earlier. Immediate propagation also prevents
    // later same-Window handlers from observing an activation we cancelled.
    ev.stopImmediatePropagation();

    // Some host/browser combinations surface one physical activation as both
    // `click` and `auxclick`. The second event must remain cancelled, but it
    // must not create a second warning dialog.
    const interceptedAt = monotonicNow();
    const modifiers = gestureModifiers(ev);
    const duplicateCrossEvent =
      lastInterceptedGesture?.anchor === anchor &&
      lastInterceptedGesture.href === href &&
      lastInterceptedGesture.eventType !== ev.type &&
      lastInterceptedGesture.modifiers === modifiers &&
      interceptedAt - lastInterceptedGesture.interceptedAt >= 0 &&
      interceptedAt - lastInterceptedGesture.interceptedAt <= CROSS_EVENT_GESTURE_DEDUPE_MS;
    if (duplicateCrossEvent) {
      // Some embedded hosts emit click(button=0) before the real middle-button
      // auxclick. Preserve the later new-context intent in the object already
      // captured by the single warning's action handlers.
      if (navigation.disposition === 'new-context' && lastInterceptedGesture) {
        lastInterceptedGesture.navigation.disposition = 'new-context';
      }
      return;
    }

    clearInterceptedGesture();
    const gesture = { anchor, href, eventType: ev.type, modifiers, navigation, interceptedAt };
    lastInterceptedGesture = gesture;
    gestureCleanupTimer = setTimeout(() => {
      if (lastInterceptedGesture === gesture) clearInterceptedGesture();
    }, CROSS_EVENT_GESTURE_DEDUPE_MS);

    const unwrapped = unwrapUrl(href);
    if (!currentLinkSettings.showLinkWarning) {
      const hasVerifiedDirectDestination =
        unwrapped.recognition === 'known' &&
        unwrapped.mode !== 'pass-through' &&
        unwrapped.real !== unwrapped.original;
      if (hasVerifiedDirectDestination) {
        followDirectDestination(anchor, unwrapped.real, navigation);
      } else {
        // Disabling optional warnings must not silently follow an opaque or
        // heuristic tracker. There is no verified safe destination, so keep
        // the mandatory decision dialog instead of leaking the click.
        opts.onTrackerLink(anchor, unwrapped, navigation);
      }
      return;
    }
    opts.onTrackerLink(anchor, unwrapped, navigation);
  };

  const listenerDocuments = new Map<
    Document,
    { documentGeneration: Element | null; target: EventTarget }
  >();
  const syncListenerDocuments = (): void => {
    const desired = new Set<Document>([document]);
    try {
      for (const nested of opts.adapter?.findLinkInterceptorDocuments?.() ?? []) {
        desired.add(nested);
      }
    } catch {
      // A provider may detach/navigate an iframe while it is being read.
    }

    for (const [current, binding] of listenerDocuments) {
      if (desired.has(current)) continue;
      binding.target.removeEventListener('click', listener as EventListener, true);
      binding.target.removeEventListener('auxclick', listener as EventListener, true);
      listenerDocuments.delete(current);
    }
    for (const next of desired) {
      const documentGeneration = next.documentElement;
      const target: EventTarget = next.defaultView ?? next;
      const existing = listenerDocuments.get(next);
      if (existing?.documentGeneration === documentGeneration && existing.target === target) {
        continue;
      }
      // document.open()/write() can reuse the Document object while replacing
      // its tree and clearing listeners. Rebind when documentElement changes.
      existing?.target.removeEventListener('click', listener as EventListener, true);
      existing?.target.removeEventListener('auxclick', listener as EventListener, true);
      target.removeEventListener('click', listener as EventListener, true);
      target.removeEventListener('auxclick', listener as EventListener, true);
      target.addEventListener('click', listener as EventListener, true);
      target.addEventListener('auxclick', listener as EventListener, true);
      listenerDocuments.set(next, { documentGeneration, target });
    }
  };
  syncListenerDocuments();

  let nestedDocumentObserver: MutationObserver | undefined;
  let nestedDocumentSyncInterval: ReturnType<typeof setInterval> | undefined;
  const hasNestedDocuments = typeof opts.adapter?.findLinkInterceptorDocuments === 'function';
  const startNestedDocumentObserver = (): void => {
    if (
      nestedDocumentObserver ||
      !document.documentElement ||
      typeof MutationObserver === 'undefined'
    ) {
      return;
    }
    nestedDocumentObserver = new MutationObserver(syncListenerDocuments);
    nestedDocumentObserver.observe(document.documentElement, { childList: true, subtree: true });
    syncListenerDocuments();
  };
  if (hasNestedDocuments) {
    // Proton creates an about:blank frame and fills it with document.write().
    // Top-level child mutations do not observe that write, so combine the
    // normal DOM/load signals with a small bounded fallback poll.
    document.addEventListener('load', syncListenerDocuments, true);
    document.addEventListener('DOMContentLoaded', startNestedDocumentObserver, { once: true });
    startNestedDocumentObserver();
    nestedDocumentSyncInterval = setInterval(() => {
      if (document.visibilityState !== 'hidden') syncListenerDocuments();
    }, NESTED_DOCUMENT_SYNC_INTERVAL_MS);
  }
  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    const settingsChanged = area === 'sync' && Boolean(changes[SETTINGS_STORAGE_KEY]);
    const licenseChanged = area === 'local' && Boolean(changes[LICENSE_STORAGE_KEY]);
    if (!settingsChanged && !licenseChanged) return;
    // Ask the background for the entitlement-aware view. Reading the raw
    // storage values here would let retained Pro sender lists keep affecting
    // link interception after a trial or subscription ends.
    requestLinkSettingsRefresh(Boolean(opts.client));
  };
  const storageOnChanged = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.onChanged;
  const refreshEntitlementIfVisible = (): void => {
    if (document.visibilityState === 'hidden') return;
    if (hasNestedDocuments) syncListenerDocuments();
    requestLinkSettingsRefresh(true);
  };
  try {
    storageOnChanged?.addListener(onStorageChanged);
  } catch {
    // test harness / non-Chrome context
  }
  let entitlementRefreshInterval: ReturnType<typeof setInterval> | undefined;
  if (opts.client) {
    // Time itself can end a trial without a storage mutation. The snapshot is
    // local-only (`settings:get`) and bounded to once per minute while the
    // mail page is visible; returning to a hidden tab refreshes immediately.
    entitlementRefreshInterval = setInterval(
      refreshEntitlementIfVisible,
      ENTITLEMENT_REFRESH_INTERVAL_MS,
    );
    document.addEventListener('visibilitychange', refreshEntitlementIfVisible);
  }
  return () => {
    linkSettingsVersion += 1;
    clearInterceptedGesture();
    for (const binding of listenerDocuments.values()) {
      binding.target.removeEventListener('click', listener as EventListener, true);
      binding.target.removeEventListener('auxclick', listener as EventListener, true);
    }
    listenerDocuments.clear();
    document.removeEventListener('load', syncListenerDocuments, true);
    document.removeEventListener('DOMContentLoaded', startNestedDocumentObserver);
    nestedDocumentObserver?.disconnect();
    if (nestedDocumentSyncInterval !== undefined) clearInterval(nestedDocumentSyncInterval);
    if (entitlementRefreshInterval !== undefined) clearInterval(entitlementRefreshInterval);
    document.removeEventListener('visibilitychange', refreshEntitlementIfVisible);
    try {
      storageOnChanged?.removeListener(onStorageChanged);
    } catch {
      // test harness / non-Chrome context
    }
  };
}

function monotonicNow(): number {
  const now = globalThis.performance?.now?.();
  return typeof now === 'number' && Number.isFinite(now) ? now : 0;
}

function gestureModifiers(ev: MouseEvent): string {
  return [ev.ctrlKey ? 1 : 0, ev.metaKey ? 1 : 0, ev.shiftKey ? 1 : 0, ev.altKey ? 1 : 0].join(':');
}

function getNavigationIntent(ev: MouseEvent): LinkNavigationIntent | null {
  if (ev.type === 'auxclick') {
    // Middle-button activation is the only aux-click that navigates. A right
    // click must continue to open the browser's context menu unchanged.
    return ev.button === 1 ? { disposition: 'new-context' } : null;
  }
  if (ev.type !== 'click') return null;
  // Chromium normally reports a middle activation as `auxclick`, while some
  // embedded mail surfaces also emit a `click` with button=1. Intercept both;
  // the cross-event guard keeps the warning single-instance.
  if (ev.button === 1) return { disposition: 'new-context' };
  // A standards-compliant keyboard activation is a primary click with
  // detail=0, so deliberately do not filter on `detail`.
  if (ev.button !== undefined && ev.button !== 0) return null;
  return {
    disposition: ev.ctrlKey || ev.metaKey || ev.shiftKey ? 'new-context' : 'current-context',
    ...(ev.altKey ? { downloadRequested: true as const } : {}),
  };
}

function findAnchorAncestor(ev: MouseEvent): HTMLAnchorElement | null {
  const path = typeof ev.composedPath === 'function' ? ev.composedPath() : null;
  if (path && path.length > 0) {
    for (const node of path) {
      if (isAnchor(node)) return node;
    }
  }
  let cur = ev.target as Node | null;
  while (cur) {
    if (isAnchor(cur)) return cur;
    cur = (cur as Node).parentNode;
  }
  return null;
}

function isAnchor(node: unknown): node is HTMLAnchorElement {
  return (
    typeof node === 'object' &&
    node !== null &&
    (node as { tagName?: string }).tagName === 'A' &&
    typeof (node as HTMLAnchorElement).href === 'string'
  );
}

/**
 * Production `onTrackerLink` handler — exported so each content-script
 * entrypoint stays at a single `installLinkInterceptor({ onTrackerLink:
 * defaultOnTrackerLink })` call. Lives here (rather than in each entrypoint)
 * because the wiring is byte-for-byte identical across all 5 mail hosts.
 */
export function defaultOnTrackerLink(
  anchor: HTMLAnchorElement,
  unwrapped: UnwrappedLink,
  navigation: LinkNavigationIntent = { disposition: 'current-context' },
): void {
  let handle: LinkWarningHandle | null = null;
  let unsubscribeLocale: (() => void) | null = null;
  const releaseLocaleSubscription = () => {
    unsubscribeLocale?.();
    unsubscribeLocale = null;
    handle = null;
  };

  const kind =
    unwrapped.recognition === 'heuristic'
      ? 'heuristic'
      : unwrapped.mode === 'pass-through' || unwrapped.real === unwrapped.original
        ? 'opaque'
        : 'decoded';
  const title =
    kind === 'heuristic'
      ? t('link_warning_possible_title')
      : kind === 'opaque'
        ? t('link_warning_opaque_title')
        : t('link_warning_title');
  const body =
    kind === 'heuristic'
      ? t('link_warning_possible_body')
      : kind === 'opaque'
        ? t('link_warning_opaque_body')
        : t('link_warning_body');
  const openOriginal =
    kind === 'heuristic'
      ? t('link_warning_continue_possible')
      : kind === 'opaque'
        ? t('link_warning_continue_tracked')
        : t('link_warning_open_original');

  handle = openLinkWarningModal({
    ownerDocument: warningOwnerDocument(anchor),
    kind,
    original: unwrapped.original,
    real: unwrapped.real,
    vendor: unwrapped.vendor,
    copy: {
      title,
      body,
      originalLabel: t('link_warning_original_label'),
      realLabel: t('link_warning_real_label'),
      openDirectly: t('link_warning_open_directly'),
      openOriginal,
      whitelist:
        kind === 'heuristic' ? t('link_warning_allow_domain') : t('link_warning_whitelist'),
      whitelistError: t('link_warning_whitelist_error'),
      cancel: t('link_warning_cancel'),
    },
    onOpenDirectly: () => {
      followDirectDestination(anchor, unwrapped.real, navigation);
      // Surface a transient toast confirming the override. The message is a
      // best-effort NOTIFICATION (not a request) — receivers (popup,
      // background) match on `msg.type === 'toast:show'` via a loose cast,
      // same shape as `license:changed` (see entrypoints/background.ts).
      // Deliberately NOT added to RuntimeMessage to keep the typed union
      // limited to request/response shapes.
      //
      // Why .catch(): content scripts can race against service-worker
      // activation (SW may be cold on the very first click of a session),
      // and the popup may not be open — both cases throw "Receiving end
      // does not exist" which would otherwise leak to the page console.
      const notify = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
        ?.runtime?.sendMessage;
      if (typeof notify !== 'function') return;
      try {
        const payload = {
          type: 'toast:show' as const,
          variant: 'link-opened-directly' as const,
          payload: {
            originalHost: safeHost(unwrapped.original),
            unwrappedHost: safeHost(unwrapped.real),
          },
        };
        const result = (chrome.runtime.sendMessage as (m: unknown) => Promise<unknown>)(payload);
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
          (result as Promise<unknown>).catch(() => {});
        }
      } catch {
        /* ignore — background may be reloading */
      }
    },
    onOpenOriginal: () => {
      followOriginalAnchor(anchor, unwrapped.original, navigation);
    },
    onWhitelistDomain: async () => {
      const host = safeHostname(unwrapped.original);
      if (!host) throw new Error('invalid tracker domain');
      await addWhitelistedDomain(host);
    },
    onClose: releaseLocaleSubscription,
  });

  // The copy bundle above represents one catalog revision. Closing an open
  // dialog on a later revision is safer than leaving actionable controls in
  // the old language (or rebuilding them while the user is mid-action).
  unsubscribeLocale = subscribeI18n(() => handle?.close());
}

/** Prefer an unclipped same-origin top-level decision surface for iframe mail. */
function warningOwnerDocument(anchor: HTMLAnchorElement): Document {
  const ownerDocument = anchor.ownerDocument;
  try {
    const topDocument = ownerDocument.defaultView?.top?.document;
    if (topDocument?.body) return topDocument;
  } catch {
    // A future cross-origin message frame cannot expose its top document.
  }
  return ownerDocument;
}

/**
 * Continue through the exact warned URL while preserving target, download,
 * referrer policy, and the mail client's own click behavior. The host may
 * reuse or mutate its anchor while the modal is open, so restore the captured
 * href only for the synchronous re-click and put the live DOM back afterward.
 */
function followOriginalAnchor(
  anchor: HTMLAnchorElement,
  original: string,
  navigation: LinkNavigationIntent,
): void {
  if (!anchor.isConnected) {
    followDirectDestination(anchor, original, navigation);
    return;
  }

  const liveHref = anchor.getAttribute('href');
  const liveTarget = anchor.getAttribute('target');
  const liveRel = anchor.getAttribute('rel');
  const liveDownload = anchor.getAttribute('download');
  try {
    anchor.href = original;
    if (navigation.downloadRequested && liveDownload === null) {
      anchor.setAttribute('download', '');
    }
    if (navigation.disposition === 'new-context') {
      anchor.target = '_blank';
      anchor.rel = withNoopener(anchor.rel);
    } else if (isSelfTarget(liveTarget) && isEmbeddedDocument(anchor.ownerDocument)) {
      // The warned link belongs to the message document, not to the webmail
      // application. A normal self navigation here would replace only the
      // iframe and leave the user looking at the old mailbox URL.
      anchor.target = '_top';
    }
    withNavigationBypass(anchor.ownerDocument, () => anchor.click());
  } finally {
    if (liveHref === null) anchor.removeAttribute('href');
    else anchor.setAttribute('href', liveHref);
    if (liveTarget === null) anchor.removeAttribute('target');
    else anchor.setAttribute('target', liveTarget);
    if (liveRel === null) anchor.removeAttribute('rel');
    else anchor.setAttribute('rel', liveRel);
    if (liveDownload === null) anchor.removeAttribute('download');
    else anchor.setAttribute('download', liveDownload);
  }
}

/**
 * Open an unwrapped URL without reusing host click handlers. For a requested
 * new browsing context (or an anchor that already has navigation attributes),
 * a short-lived plain anchor preserves target/download/referrer semantics and
 * is clicked only after the user chooses an action in the warning.
 */
function followDirectDestination(
  source: HTMLAnchorElement,
  destination: string,
  navigation: LinkNavigationIntent,
): void {
  const sourceTarget = source.getAttribute('target');
  const sourceDownload = source.getAttribute('download');
  const sourceDocument = source.ownerDocument;
  const ownerDocument = warningOwnerDocument(source);
  const direct = ownerDocument.createElement('a');
  direct.href = destination;
  direct.target = directNavigationTarget(sourceTarget, sourceDocument, ownerDocument, navigation);
  direct.rel =
    direct.target === '_blank'
      ? withNoopener(source.getAttribute('rel') ?? '')
      : (source.getAttribute('rel') ?? '');
  if (sourceDownload !== null || navigation.downloadRequested) {
    direct.setAttribute('download', sourceDownload ?? '');
  }
  const sourceReferrerPolicy = source.getAttribute('referrerpolicy');
  if (sourceReferrerPolicy !== null) direct.setAttribute('referrerpolicy', sourceReferrerPolicy);
  direct.hidden = true;
  const navigationRoot = ownerDocument.body ?? ownerDocument.documentElement;
  if (!navigationRoot) return;
  navigationRoot.appendChild(direct);
  try {
    withNavigationBypass(sourceDocument, () => direct.click());
  } finally {
    direct.remove();
  }
}

function directNavigationTarget(
  sourceTarget: string | null,
  sourceDocument: Document,
  ownerDocument: Document,
  navigation: LinkNavigationIntent,
): string {
  if (navigation.disposition === 'new-context') return '_blank';
  if (!isSelfTarget(sourceTarget)) return sourceTarget!;
  // When the same-origin top document owns the temporary anchor, `_self`
  // already means the mailbox tab. If the top document is inaccessible,
  // retain the browser-native `_top` request from the embedded document.
  return sourceDocument !== ownerDocument || !isEmbeddedDocument(sourceDocument) ? '_self' : '_top';
}

function isSelfTarget(target: string | null): boolean {
  return target === null || target === '' || target.toLowerCase() === '_self';
}

function isEmbeddedDocument(ownerDocument: Document): boolean {
  const ownerWindow = ownerDocument.defaultView;
  if (!ownerWindow) return false;
  try {
    return ownerWindow.top !== ownerWindow;
  } catch {
    return true;
  }
}

/**
 * Arm the one-shot continuation in every same-origin realm that may have
 * attached a listener to this document. This is deliberately synchronous:
 * all flags are cleared after `click()` even if no listener consumed them.
 */
function withNavigationBypass(ownerDocument: Document, navigate: () => void): void {
  const windows = sameOriginAncestorWindows(ownerDocument);
  for (const ownerWindow of windows) ownerWindow.__mailshadeNextClickAllowed = true;
  try {
    navigate();
  } finally {
    for (const ownerWindow of windows) ownerWindow.__mailshadeNextClickAllowed = false;
  }
}

function sameOriginAncestorWindows(ownerDocument: Document): Window[] {
  // Include the realm that owns this interceptor closure as well as the DOM
  // owner. A top-frame fallback can hold an anchor from a nested document,
  // while an allFrames runtime executes this same function inside the child.
  const windows = new Set<Window>();
  if (typeof window !== 'undefined') windows.add(window);
  let current: Window | null = ownerDocument.defaultView;
  while (current) {
    windows.add(current);
    let parent: Window;
    try {
      parent = current.parent;
      if (parent === current) break;
      // Accessing Document is the explicit same-origin boundary. Merely
      // reading `parent` succeeds even when the WindowProxy is cross-origin.
      void parent.document;
    } catch {
      break;
    }
    current = parent;
  }
  return [...windows];
}

function withNoopener(rel: string): string {
  const tokens = new Set(rel.split(/\s+/).filter(Boolean));
  tokens.add('noopener');
  return [...tokens].join(' ');
}

function requestLinkSettingsRefresh(requireBackgroundSnapshot: boolean): void {
  linkSettingsVersion += 1;
  void refreshLinkSettings(requireBackgroundSnapshot, linkSettingsVersion);
}

async function refreshLinkSettings(
  requireBackgroundSnapshot: boolean,
  version: number,
): Promise<void> {
  try {
    const sendMessage = (globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome
      ?.runtime?.sendMessage;
    if (typeof sendMessage === 'function') {
      const effective = (await chrome.runtime.sendMessage({ type: 'settings:get' })) as
        | Partial<Settings>
        | undefined;
      if (effective) {
        if (version !== linkSettingsVersion) return;
        currentLinkSettings = pickLinkSettings({
          ...DEFAULT_SETTINGS,
          ...effective,
          clients: { ...DEFAULT_SETTINGS.clients, ...(effective.clients ?? {}) },
          shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(effective.shortcuts ?? {}) },
          whitelistedDomains: effective.whitelistedDomains ?? [],
          whitelistedSenders: effective.whitelistedSenders ?? [],
          blockedSenders: effective.blockedSenders ?? [],
        });
        return;
      }
    }
    if (!requireBackgroundSnapshot) {
      const local = await getSettings();
      if (version === linkSettingsVersion) currentLinkSettings = pickLinkSettings(local);
    }
  } catch {
    if (!requireBackgroundSnapshot && version === linkSettingsVersion) {
      currentLinkSettings = pickLinkSettings(DEFAULT_SETTINGS);
    }
  }
}

async function addWhitelistedDomain(host: string): Promise<void> {
  const normalized = normalizeDomain(host);
  if (!normalized) return;
  if (currentLinkSettings.whitelistedDomains.includes(normalized)) return;
  const persisted = await requestWhitelistedDomain(normalized);
  currentLinkSettings = {
    ...currentLinkSettings,
    whitelistedDomains: [...persisted.whitelistedDomains],
  };
}

function isWhitelistedTracker(url: string): boolean {
  const host = safeHostname(url);
  if (!host) return false;
  return currentLinkSettings.whitelistedDomains.some((domain) => {
    const normalized = normalizeDomain(domain);
    return normalized ? host === normalized || host.endsWith(`.${normalized}`) : false;
  });
}

function isWhitelistedSenderLink(
  anchor: HTMLAnchorElement,
  adapter: ClientAdapter | undefined,
): boolean {
  if (!adapter) return false;
  const sender = resolveSenderForAnchor(anchor, adapter);
  if (!sender) return false;
  if (senderMatchesList(sender, currentLinkSettings.blockedSenders)) return false;
  return senderMatchesList(sender, currentLinkSettings.whitelistedSenders);
}

function resolveSenderForAnchor(
  anchor: HTMLAnchorElement,
  adapter: ClientAdapter,
): { email: string; emailDomain: string } | null {
  const rows = adapter.findEmailRows();
  const containingRow = rows.find((row) => row === anchor || row.contains(anchor));
  const openedRoots = getOpenedEmailRoots(adapter);
  const opened = openedRoots.find((root) => root === anchor || root.contains(anchor));
  const selectedRow = rows.find(
    (row) =>
      row.getAttribute('aria-selected') === 'true' ||
      row.getAttribute('aria-current') === 'true' ||
      row.matches('[data-selected="true"], [data-test-selected="true"], .selected'),
  );
  const anchorIsOpened = Boolean(opened?.contains(anchor));
  const openedContext = opened ? adapter.extractMessageContext(opened, 'opened') : null;
  const contextRows = openedContext
    ? rows.filter((row) => {
        const rowContext = adapter.extractMessageContext(row, 'row');
        if (openedRoots.length > 1) {
          return Boolean(
            openedContext.messageId &&
            rowContext?.messageId &&
            openedContext.messageId === rowContext.messageId,
          );
        }
        return messageContextsMatch(rowContext, openedContext);
      })
    : [];
  const matchingRow = contextRows.length === 1 ? contextRows[0] : undefined;
  const source =
    containingRow ??
    (anchorIsOpened
      ? (matchingRow ??
        (openedRoots.length === 1
          ? (selectedRow ?? (rows.length === 1 ? rows[0] : undefined))
          : undefined))
      : undefined);
  const raw =
    (anchorIsOpened && opened ? adapter.extractOpenedSender?.(opened) : null) ??
    (source ? adapter.extractSender(source) : null);
  const email = raw?.email.trim().toLowerCase();
  const emailDomain = email?.split('@')[1]?.trim();
  return email && emailDomain ? { email, emailDomain } : null;
}

function senderMatchesList(
  sender: { email: string; emailDomain: string },
  entries: readonly string[],
): boolean {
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

function safeHost(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

function safeHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function normalizeDomain(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  return host.length > 0 ? host : null;
}
