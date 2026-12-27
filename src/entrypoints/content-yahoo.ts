/**
 * Yahoo Mail content-script entrypoint — mail.yahoo.com.
 *
 * Mirrors content-gmail.ts (phase1-w2-t3) in shape: poll SW for recent
 * BlockedEvents, fan them onto rows the adapter enumerates, place the
 * opened-email banner. Yahoo re-renders the row list only on folder
 * switch / scroll-paginate (less aggressive than Superhuman), so a
 * `document.body` MutationObserver — debounced to ≤4/sec — is sufficient.
 *
 * WXT naming note: same unlisted-script classification as content-gmail.ts;
 * manifest auto-injection on `https://mail.yahoo.com/*` is wired by
 * phase1-w2-t7 (the only task allowed to edit `wxt.config.ts`).
 *
 * TEST HOOK: when `window.__MAILSHADE_TEST__ === true`, exposes the adapter
 * + widget builders on `window.__mailshade`.
 */

import { createBanner, createEyeIcon } from '../content/injector';
import { yahooAdapter } from '../content/clients/yahoo.adapter';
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
  adapter: typeof yahooAdapter;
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
const OBSERVER_DEBOUNCE_MS = 250;
export default defineContentScript({
  matches: ['https://mail.yahoo.com/*'],
  runAt: 'document_start',
  main() {
    exposeTestHook();
    if (typeof document === 'undefined') return;
    runContentScriptOnce('mailshade-content-yahoo', (lifecycle) => {
      lifecycle.addCleanup(
        installLinkInterceptor({
          adapter: yahooAdapter,
          client: 'yahoo',
          onTrackerLink: defaultOnTrackerLink,
        }),
      );
      void initializeI18n({ syncDocument: false })
        .catch(() => undefined)
        .then(() => {
          runWhenDocumentReady(lifecycle, () => bootstrap(lifecycle));
        });
    });
  },
});

function exposeTestHook(): void {
  if (typeof window === 'undefined') return;
  if (!window.__MAILSHADE_TEST__) return;
  window.__mailshade = {
    adapter: yahooAdapter,
    createEyeIcon,
    createBanner,
  };
}

function bootstrap(lifecycle: ContentScriptLifecycle): void {
  const nextRunGuard = createLatestRunGuard(lifecycle);
  lifecycle.addCleanup(installContextMenuResolver(yahooAdapter));
  let timer: ReturnType<typeof setTimeout> | undefined;
  lifecycle.addCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  const reconcile = (): void => {
    timer = undefined;
    if (!lifecycle.active) return;
    void applyEvents(nextRunGuard()).catch((err: unknown) => {
      console.warn('[mailshade/content-yahoo] reconcile failed', err);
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

async function applyEvents(activity: { readonly active: boolean }): Promise<void> {
  await reconcileDetectedTrackers(yahooAdapter, 'yahoo', activity);
}
