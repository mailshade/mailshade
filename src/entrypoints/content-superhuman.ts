/**
 * Superhuman content-script entrypoint — mail.superhuman.com.
 *
 * DIFFERS FROM gmail/outlook ENTRYPOINTS:
 *   Superhuman re-renders dozens of grid nodes per UX interaction (keystroke,
 *   arrow-nav, hover). A `document.body`-scoped MutationObserver would
 *   pummel the CPU. Instead we observe the `[role="grid"]` container, with
 *   `subtree:true, childList:true, attributes:false`. If the grid hasn't
 *   mounted yet (initial SPA load), we retry attach via a 250ms poll until
 *   it appears. Reconcile is debounced to ≤4 runs/sec like the other clients.
 *
 * WXT naming note (same as content-gmail.ts):
 *   WXT 0.19.x classifies `content-superhuman.ts` as an unlisted-script and
 *   produces `.output/chrome-mv3/content-superhuman.js` without adding a
 *   `content_scripts` entry to the manifest. Manifest auto-injection on
 *   `https://mail.superhuman.com/*` is wired by phase1-w2-t7.
 *
 * TEST HOOK: when `window.__MAILSHADE_TEST__ === true`, exposes the adapter
 * + widget builders on `window.__mailshade` so a Playwright spec can drive
 * them without going through the manifest.
 */

import { createBanner, createEyeIcon } from '../content/injector';
import { superhumanAdapter } from '../content/clients/superhuman.adapter';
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
  adapter: typeof superhumanAdapter;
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
const GRID_RETRY_MS = 250;
export default defineContentScript({
  matches: ['https://mail.superhuman.com/*'],
  runAt: 'document_start',
  main() {
    exposeTestHook();
    if (typeof document === 'undefined') return;
    runContentScriptOnce('mailshade-content-superhuman', (lifecycle) => {
      lifecycle.addCleanup(
        installLinkInterceptor({
          adapter: superhumanAdapter,
          client: 'superhuman',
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
    adapter: superhumanAdapter,
    createEyeIcon,
    createBanner,
  };
}

function bootstrap(lifecycle: ContentScriptLifecycle): void {
  const nextRunGuard = createLatestRunGuard(lifecycle);
  lifecycle.addCleanup(installContextMenuResolver(superhumanAdapter));
  let timer: ReturnType<typeof setTimeout> | undefined;
  lifecycle.addCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  const reconcile = (): void => {
    timer = undefined;
    if (!lifecycle.active) return;
    void applyEvents(nextRunGuard()).catch((err: unknown) => {
      console.warn('[mailshade/content-superhuman] reconcile failed', err);
    });
  };
  const schedule = (): void => {
    if (!lifecycle.active) return;
    if (timer !== undefined) return;
    timer = setTimeout(reconcile, OBSERVER_DEBOUNCE_MS);
  };
  lifecycle.addCleanup(subscribeI18n(schedule));

  schedule();

  // Scoped observer on the grid container — see file header for rationale.
  // The shared lifecycle owns both persistent handles and the grid retry.
  // If the grid isn't mounted yet, attachGridObserver retries and then calls
  // runtime.observer.observe() once the node appears.
  const runtime = setupAdapter(
    {
      onMutations: schedule,
      scheduleEvery: POLL_INTERVAL_MS,
      onSchedule: schedule,
      // observeTarget returns null initially — setupAdapter creates the observer
      // but skips observe(); attachGridObserver calls observe() once grid mounts.
      observeTarget: () => null,
    },
    lifecycle,
  );
  attachGridObserver(runtime, lifecycle);
}

function attachGridObserver(
  runtime: ReturnType<typeof setupAdapter>,
  lifecycle: ContentScriptLifecycle,
): void {
  const tryAttach = (): boolean => {
    if (!runtime.active || !lifecycle.active) return false;
    const grid = document.querySelector<HTMLElement>('[role="grid"]');
    if (!grid) return false;
    // Re-use the observer already created by setupAdapter (which is managed by
    // teardownAdapter). Calling observe() on an already-observing observer is
    // safe — it just updates the target.
    runtime.observer.observe(grid, { childList: true, subtree: true, attributes: false });
    return true;
  };
  if (tryAttach()) return;
  // Retry until the grid mounts. This interval is short-lived (stops on first
  // successful attach) so it is NOT tracked in runtime.intervalId — the 5s
  // poll interval is the persistent one stored there.
  const retry = setInterval(() => {
    if (tryAttach()) clearInterval(retry);
  }, GRID_RETRY_MS);
  lifecycle.addCleanup(() => clearInterval(retry));
}

async function applyEvents(activity: { readonly active: boolean }): Promise<void> {
  await reconcileDetectedTrackers(superhumanAdapter, 'superhuman', activity);
}
