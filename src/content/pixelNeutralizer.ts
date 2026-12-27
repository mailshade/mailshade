import { SETTINGS_STORAGE_KEY } from '../core/settings';
import { isTrackerDbAvailable, loadTrackerDb } from '../core/trackerDb';
import type { BlockedEvent, ClientId, Settings } from '../core/types';
import type { ContentScriptLifecycle } from './clients/base';
import { getOpenedEmailRoots, type ClientAdapter } from './injector';
import { effectiveDocumentUrl } from './documentUrl';
import { actionEligibleUnknownDirect } from './unknownPixelCandidate';
import {
  createUnknownPixelActionEvent,
  reportUnknownPixelAction,
} from './unknownPixelActionReporter';
import {
  UNKNOWN_PIXEL_DOM_MARKER,
  UNKNOWN_PIXEL_INERT_SRC,
  createNeutralizedPixelRecord,
  forgetNeutralizedPixel,
  getNeutralizedPixelRecord,
  imageHasNeutralizedPixelDomState,
  rememberNeutralizedPixel,
  type NeutralizedPixelRecord,
} from './unknownPixelState';

const PROTON_FRAME_DISCOVERY_MS = 1_000;
const ACTION_REPORT_RETRY_MS = 1_000;
const ACTION_REPORT_MAX_ATTEMPTS = 5;

interface PendingActionReport {
  event: BlockedEvent;
  attempts: number;
}

/**
 * Install the opt-in DOM guard in an isolated content-script world.
 *
 * MutationObserver cannot prove that the browser's first image request did
 * not start. Accordingly this module records only `dom-neutralized`; it never
 * emits or implies a network-blocked outcome.
 */
export function installUnknownPixelNeutralizer(options: {
  adapter: ClientAdapter;
  client: ClientId;
  lifecycle: ContentScriptLifecycle;
}): void {
  const { adapter, client, lifecycle } = options;
  let settings: Settings | undefined;
  let settingsRefreshEpoch = 0;
  let fullScanScheduled = false;
  const documentObservers = new Map<Document, MutationObserver>();
  const pendingActionReports = new Map<string, PendingActionReport>();
  let reportFlushScheduled = false;
  let reportFlushInFlight = false;
  let reportRetryTimer: ReturnType<typeof setTimeout> | undefined;

  const flushActionReports = async (): Promise<void> => {
    reportFlushScheduled = false;
    if (!lifecycle.active || reportFlushInFlight || pendingActionReports.size === 0) return;
    reportFlushInFlight = true;
    try {
      for (const [id, pending] of [...pendingActionReports]) {
        if (!lifecycle.active) return;
        pending.attempts += 1;
        if (
          (await reportUnknownPixelAction(pending.event)) ||
          pending.attempts >= ACTION_REPORT_MAX_ATTEMPTS
        ) {
          pendingActionReports.delete(id);
        }
      }
    } finally {
      reportFlushInFlight = false;
    }
    if (!lifecycle.active || pendingActionReports.size === 0 || reportRetryTimer !== undefined) {
      return;
    }
    reportRetryTimer = setTimeout(() => {
      reportRetryTimer = undefined;
      scheduleActionReportFlush();
    }, ACTION_REPORT_RETRY_MS);
  };

  const scheduleActionReportFlush = (): void => {
    if (
      !lifecycle.active ||
      reportFlushScheduled ||
      reportFlushInFlight ||
      pendingActionReports.size === 0
    ) {
      return;
    }
    reportFlushScheduled = true;
    queueMicrotask(() => void flushActionReports());
  };

  const queueActionReport = (event: BlockedEvent): void => {
    pendingActionReports.set(event.id, { event, attempts: 0 });
    scheduleActionReportFlush();
  };

  lifecycle.addCleanup(() => {
    if (reportRetryTimer !== undefined) clearTimeout(reportRetryTimer);
    reportRetryTimer = undefined;
    pendingActionReports.clear();
  });

  const processImage = (image: HTMLImageElement): void => {
    if (!lifecycle.active || !settings) return;
    const existing = getNeutralizedPixelRecord(image);
    if (existing) {
      if (imageRemainsInert(image)) return;
      // A provider reused the same <img> for a new source. The old WeakMap
      // observation must not claim that new request was neutralized.
      forgetNeutralizedPixel(image);
      image.removeAttribute(UNKNOWN_PIXEL_DOM_MARKER);
    }
    if (settings.unknownPixelAction !== 'neutralize-high-confidence' || !settings.clients[client]) {
      return;
    }

    const root = containingOpenedRoot(adapter, image);
    if (!root) return;
    const candidate = actionEligibleUnknownDirect({
      image,
      pageUrl: effectiveDocumentUrl(),
      client,
      settings,
      rawSender: adapter.extractOpenedSender?.(root),
      openedMessage: true,
    });
    if (!candidate) return;

    const record = createNeutralizedPixelRecord(image, {
      originalUrl: candidate.renderedUrl,
      classificationUrl: candidate.classification.classificationUrl,
      delivery: candidate.classification.delivery,
    });
    if (!neutralizeImage(image, record)) return;
    const event = createUnknownPixelActionEvent({
      adapter,
      root,
      client,
      sender: candidate.sender,
      record,
    });
    if (event) queueActionReport(event);
  };

  const scanNode = (node: Node): void => {
    if (isImageElement(node)) processImage(node);
    if (!isElementNode(node)) return;
    for (const image of node.querySelectorAll<HTMLImageElement>('img[src], img[srcset]')) {
      processImage(image);
    }
  };

  const scanOpenedRoots = (): void => {
    fullScanScheduled = false;
    if (!lifecycle.active || !settings || document.visibilityState === 'hidden') return;
    const roots = getOpenedEmailRoots(adapter);
    const activeDocuments = new Set<Document>([document]);
    for (const root of roots) {
      activeDocuments.add(root.ownerDocument);
      observeDocument(root.ownerDocument);
      scanNode(root);
    }
    for (const [observedDocument, observer] of documentObservers) {
      if (activeDocuments.has(observedDocument)) continue;
      observer.disconnect();
      documentObservers.delete(observedDocument);
    }
  };

  const scheduleOpenedRootScan = (): void => {
    if (fullScanScheduled || !lifecycle.active || document.visibilityState === 'hidden') return;
    fullScanScheduled = true;
    queueMicrotask(scanOpenedRoots);
  };

  const onMutations: MutationCallback = (mutations) => {
    if (document.visibilityState === 'hidden') return;
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of mutation.addedNodes) scanNode(node);
      } else if (isImageElement(mutation.target)) {
        processImage(mutation.target);
      } else if (isSourceElement(mutation.target)) {
        const image = mutation.target.parentElement?.querySelector<HTMLImageElement>('img');
        if (image) processImage(image);
      }
    }
    // Provider headers and opened-root markers can mount after the image.
    scheduleOpenedRootScan();
  };

  const observeDocument = (targetDocument: Document): void => {
    if (!lifecycle.active || documentObservers.has(targetDocument)) return;
    const ViewMutationObserver = targetDocument.defaultView?.MutationObserver ?? MutationObserver;
    const observer = new ViewMutationObserver(onMutations);
    observer.observe(targetDocument.documentElement ?? targetDocument, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'src',
        'srcset',
        'sizes',
        'width',
        'height',
        'style',
        'hidden',
        'aria-hidden',
      ],
    });
    documentObservers.set(targetDocument, observer);
  };
  observeDocument(document);
  const onVisibilityChange = (): void => {
    if (document.visibilityState !== 'hidden') scheduleOpenedRootScan();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  lifecycle.addCleanup(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    for (const observer of documentObservers.values()) observer.disconnect();
    documentObservers.clear();
  });

  const refreshSettings = (): void => {
    // Invalidate synchronously. An opt-out or allowlist change must stop action
    // before the asynchronous settings/database refresh can complete; retaining
    // the old snapshot here would make a failed refresh act on stale policy.
    settings = undefined;
    const refreshEpoch = ++settingsRefreshEpoch;
    void Promise.all([fetchContentSettings(), loadTrackerDb()])
      .then(([next]) => {
        if (
          !lifecycle.active ||
          refreshEpoch !== settingsRefreshEpoch ||
          !next ||
          !isTrackerDbAvailable()
        ) {
          return;
        }
        settings = next;
        scheduleOpenedRootScan();
      })
      .catch(() => undefined);
  };
  refreshSettings();

  if (client === 'protonmail') {
    const discoveryInterval = setInterval(scheduleOpenedRootScan, PROTON_FRAME_DISCOVERY_MS);
    lifecycle.addCleanup(() => clearInterval(discoveryInterval));
  }

  const storageChanges = globalThis.chrome?.storage?.onChanged;
  if (storageChanges?.addListener && storageChanges?.removeListener) {
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName === 'sync' && changes[SETTINGS_STORAGE_KEY]) refreshSettings();
    };
    storageChanges.addListener(onChanged);
    lifecycle.addCleanup(() => storageChanges.removeListener(onChanged));
  }
}

function containingOpenedRoot(
  adapter: ClientAdapter,
  image: HTMLImageElement,
): HTMLElement | undefined {
  return getOpenedEmailRoots(adapter).find((root) => root === image || root.contains(image));
}

function neutralizeImage(image: HTMLImageElement, record: NeutralizedPixelRecord): boolean {
  try {
    // Remember first so our own attribute mutations are idempotent when the
    // observer callback runs. A failed mutation rolls the record back below.
    rememberNeutralizedPixel(image, record);
    image.setAttribute(UNKNOWN_PIXEL_DOM_MARKER, '');
    for (const source of record.pictureSources) {
      source.element.removeAttribute('srcset');
      source.element.removeAttribute('sizes');
    }
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
    image.setAttribute('src', UNKNOWN_PIXEL_INERT_SRC);
    return true;
  } catch {
    restoreImageAttributes(image, record);
    forgetNeutralizedPixel(image);
    image.removeAttribute(UNKNOWN_PIXEL_DOM_MARKER);
    return false;
  }
}

function imageRemainsInert(image: HTMLImageElement): boolean {
  return imageHasNeutralizedPixelDomState(image);
}

function restoreImageAttributes(image: HTMLImageElement, record: NeutralizedPixelRecord): void {
  restoreAttribute(image, 'src', record.originalSrc);
  restoreAttribute(image, 'srcset', record.originalSrcset);
  restoreAttribute(image, 'sizes', record.originalSizes);
  for (const source of record.pictureSources) {
    restoreAttribute(source.element, 'srcset', source.srcset);
    restoreAttribute(source.element, 'sizes', source.sizes);
  }
}

function restoreAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

async function fetchContentSettings(): Promise<Settings | undefined> {
  try {
    return (await chrome.runtime.sendMessage({ type: 'settings:get' })) as Settings;
  } catch {
    return undefined;
  }
}

function isElementNode(node: Node): node is Element {
  return (
    node.nodeType === Node.ELEMENT_NODE && typeof (node as Element).querySelectorAll === 'function'
  );
}

function isImageElement(node: Node): node is HTMLImageElement {
  return isElementNode(node) && node.tagName === 'IMG';
}

function isSourceElement(node: Node): node is HTMLSourceElement {
  return isElementNode(node) && node.tagName === 'SOURCE';
}
