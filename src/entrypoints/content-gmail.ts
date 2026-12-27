/**
 * Gmail content-script entrypoint.
 *
 * EVENT FLOW (per task hint phase1-w2-t3, polling alternative):
 *   This script polls `browser.runtime.sendMessage({type:'report:get', …})`
 *   on inbox-mutation events AND on a 5s interval. Background.ts owns the
 *   DNR-to-Dexie pipeline (already wired in phase1-w1-t5); a future task
 *   (phase1-w2-t6 or later) can switch this to a push-broadcast model
 *   without changing the adapter contract.
 *
 * MutationObserver:
 *   Gmail re-renders inbox rows on every scroll/folder-switch, so we
 *   reconcile on each mutation batch. Debounced to ≤4 runs/sec to stay
 *   within the perf budget called out in docs/04-technical-architecture.md §6.
 *
 * TEST HOOK:
 *   When `globalThis.__MAILSHADE_TEST__ === true`, the adapter + widget
 *   builders are exposed on `window.__mailshade` so Playwright can drive
 *   them directly. The hook is gated on a runtime flag (not a build-time
 *   constant) so the bundle stays the same in dev and prod, and only
 *   tests that explicitly opt in see it.
 *
 * WXT naming note:
 *   The task `phase1-w2-t3` mandates this exact filename. WXT 0.19.x
 *   discovers content scripts by matching `*.content.[jt]s?(x)` (see
 *   node_modules/wxt/dist/core/utils/building/find-entrypoints.mjs:364),
 *   so `content-gmail.ts` is classified as an *unlisted-script*. That
 *   still produces `.output/chrome-mv3/content-gmail.js` (the DoD bundle
 *   path) but does NOT add a `content_scripts` entry to the manifest.
 *   Manifest auto-injection on `https://mail.google.com/*` is wired up
 *   by phase1-w2-t7 (the only task allowed to edit `wxt.config.ts`).
 *   The Playwright fixture spec sidesteps the manifest by loading the
 *   built bundle via `page.addInitScript`, exercising the adapter
 *   through the test hook.
 */

import { createBanner, createEyeIcon } from '../content/injector';
import { gmailAdapter } from '../content/clients/gmail.adapter';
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
  adapter: typeof gmailAdapter;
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
  matches: ['https://mail.google.com/*'],
  runAt: 'document_start',
  main() {
    exposeTestHook();
    if (typeof document === 'undefined') return; // SSR / non-DOM context safety
    runContentScriptOnce('mailshade-content-gmail', (lifecycle) => {
      lifecycle.addCleanup(
        installLinkInterceptor({
          adapter: gmailAdapter,
          client: 'gmail',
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
    adapter: gmailAdapter,
    createEyeIcon,
    createBanner,
  };
}

function bootstrap(lifecycle: ContentScriptLifecycle): void {
  const nextRunGuard = createLatestRunGuard(lifecycle);
  lifecycle.addCleanup(installContextMenuResolver(gmailAdapter));
  let timer: ReturnType<typeof setTimeout> | undefined;
  lifecycle.addCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  const reconcile = (): void => {
    timer = undefined;
    if (!lifecycle.active) return;
    void applyEvents(nextRunGuard()).catch((err: unknown) => {
      console.warn('[mailshade/content-gmail] reconcile failed', err);
    });
  };
  const schedule = (): void => {
    if (!lifecycle.active) return;
    if (timer !== undefined) return;
    timer = setTimeout(reconcile, OBSERVER_DEBOUNCE_MS);
  };
  lifecycle.addCleanup(subscribeI18n(schedule));

  // Initial pass + periodic poll for late-arriving events.
  schedule();

  // Gmail rebuilds list rows on scroll / folder switch — reconcile on each.
  // The shared lifecycle owns both adapter handles and every page listener.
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
  await reconcileDetectedTrackers(gmailAdapter, 'gmail', activity);
}
