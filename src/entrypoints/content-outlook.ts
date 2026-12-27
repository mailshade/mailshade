/**
 * Outlook content-script entrypoint — matches all three hosts of the
 * unified Microsoft Outlook web client (consumer + OWA).
 *
 * Shape mirrors content-gmail.ts (phase1-w2-t3) so the cross-client
 * behaviour stays consistent: poll the SW for recent BlockedEvents, fan
 * them onto the rows the adapter enumerates, and place the opened-email
 * banner. Debounced MutationObserver keeps re-renders ≤4/sec per the
 * docs/04-technical-architecture.md §6 perf budget — Outlook re-renders
 * the row list aggressively on folder switch and virtual scroll.
 *
 * WXT naming note (same as content-gmail.ts):
 *   WXT 0.19.x classifies `content-outlook.ts` as an unlisted-script and
 *   produces `.output/chrome-mv3/content-outlook.js` without adding a
 *   `content_scripts` entry to the manifest. Manifest auto-injection for
 *   the three Outlook hosts is wired by phase1-w2-t7 (the only task
 *   allowed to edit `wxt.config.ts`).
 *
 * TEST HOOK: same opt-in as Gmail — when window.__MAILSHADE_TEST__ is
 * truthy, the adapter + widget builders are exposed on window.__mailshade
 * so a Playwright spec can drive them without going through the manifest.
 */

import type { ClientId } from '../core/types';
import { contentScriptRuntimeId } from '../core/contentScripts';
import { createBanner, createEyeIcon } from '../content/injector';
import { outlookAdapter } from '../content/clients/outlook.adapter';
import {
  runContentScriptOnce,
  runWhenDocumentReady,
  createLatestRunGuard,
  setupAdapter,
  type ContentScriptLifecycle,
} from '../content/clients/base';
import { installContextMenuResolver } from '../content/contextMenuResolver';
import { defaultOnTrackerLink, installLinkInterceptor } from '../content/linkInterceptor';
import { reconcileDetectedTrackers } from '../content/eventReporter';
import { initializeI18n, subscribeI18n } from '../utils/i18n';

interface MailshadeTestApi {
  adapter: typeof outlookAdapter;
  createEyeIcon: typeof createEyeIcon;
  createBanner: typeof createBanner;
}

declare global {
  interface Window {
    __MAILSHADE_TEST__?: boolean;
    __mailshade?: MailshadeTestApi;
  }
}

const POLL_INTERVAL_MS = 5_000;
const OBSERVER_DEBOUNCE_MS = 250; // ≤4 reconciliations/sec
export default defineContentScript({
  matches: [
    'https://outlook.live.com/*',
    'https://outlook.office.com/*',
    'https://outlook.office365.com/*',
  ],
  runAt: 'document_start',
  main() {
    exposeTestHook();
    if (typeof document === 'undefined') return; // SSR / non-DOM context safety
    const client = currentOutlookClient();
    runContentScriptOnce(contentScriptRuntimeId(client), (lifecycle) => {
      lifecycle.addCleanup(
        installLinkInterceptor({
          adapter: outlookAdapter,
          client,
          onTrackerLink: defaultOnTrackerLink,
        }),
      );
      void initializeI18n({ syncDocument: false })
        .catch(() => undefined)
        .then(() => {
          runWhenDocumentReady(lifecycle, () => bootstrap(lifecycle, client));
        });
    });
  },
});

function exposeTestHook(): void {
  if (typeof window === 'undefined') return;
  if (!window.__MAILSHADE_TEST__) return;
  window.__mailshade = {
    adapter: outlookAdapter,
    createEyeIcon,
    createBanner,
  };
}

function bootstrap(lifecycle: ContentScriptLifecycle, client: ClientId): void {
  const nextRunGuard = createLatestRunGuard(lifecycle);
  lifecycle.addCleanup(installContextMenuResolver(outlookAdapter));
  let timer: ReturnType<typeof setTimeout> | undefined;
  lifecycle.addCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  const reconcile = (): void => {
    timer = undefined;
    if (!lifecycle.active) return;
    void applyEvents(client, nextRunGuard()).catch((err: unknown) => {
      console.warn('[mailshade/content-outlook] reconcile failed', err);
    });
  };
  const schedule = (): void => {
    if (!lifecycle.active) return;
    if (timer !== undefined) return;
    timer = setTimeout(reconcile, OBSERVER_DEBOUNCE_MS);
  };
  lifecycle.addCleanup(subscribeI18n(schedule));

  schedule();

  // The shared lifecycle owns observer, interval, timeout, and page listeners.
  setupAdapter(
    {
      onMutations: schedule,
      scheduleEvery: POLL_INTERVAL_MS,
      onSchedule: schedule,
      observeTarget: () => document.body,
      observerOptions: { childList: true, subtree: true },
    },
    lifecycle,
  );
}

async function applyEvents(
  client: ClientId,
  activity: { readonly active: boolean },
): Promise<void> {
  await reconcileDetectedTrackers(outlookAdapter, client, activity);
}

function currentOutlookClient(): ClientId {
  if (window.location.hostname === 'outlook.live.com') return 'outlook';
  const ancestors = window.location.ancestorOrigins
    ? Array.from(window.location.ancestorOrigins)
    : [];
  const relatedUrls = [...ancestors, document.referrer];
  return relatedUrls.some((value) => {
    try {
      return new URL(value).hostname === 'outlook.live.com';
    } catch {
      return false;
    }
  })
    ? 'outlook'
    : 'office365';
}
