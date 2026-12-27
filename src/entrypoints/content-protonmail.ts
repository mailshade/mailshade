/**
 * ProtonMail content-script entrypoint — mail.proton.me.
 *
 * Shape mirrors content-gmail.ts (phase1-w2-t3). Per the adapter header
 * note: ProtonMail's image proxy is on by default, so DNR pixel-blocking is
 * constrained. Eye/banner UI appears only when a supported tracker URL remains
 * observable in the rendered message; sender identity alone is not proof.
 *
 * IFRAME NOTE: modern Proton writes the decrypted message body into
 * `iframe[data-testid="content-iframe"]` and keeps the actual content under
 * `#proton-root`. Persistent registration uses allFrames plus
 * matchOriginAsFallback, so this bundle installs its Window-capture listener
 * inside the related frame at document_start, before Proton's own link handler.
 * Attribution/UI reconciliation stays top-frame-owned to avoid duplicate
 * events, and is also the fallback after document.open()/write() replacement.
 *
 * WXT naming note: same unlisted-script classification as content-gmail.ts;
 * manifest auto-injection on `https://mail.proton.me/*` is wired by
 * phase1-w2-t7 (the only task allowed to edit `wxt.config.ts`).
 *
 * TEST HOOK: when `window.__MAILSHADE_TEST__ === true`, exposes the adapter
 * + widget builders on `window.__mailshade`.
 */

import { createBanner, createEyeIcon } from '../content/injector';
import { protonmailAdapter } from '../content/clients/protonmail.adapter';
import {
  runContentScriptOnce,
  runWhenDocumentReady,
  createLatestRunGuard,
  setupAdapter,
  type ContentScriptLifecycle,
} from '../content/clients/base';
import { installContextMenuResolver } from '../content/contextMenuResolver';
import { defaultOnTrackerLink, installLinkInterceptor } from '../content/linkInterceptor';
import { clearAllInPageUi, reconcileDetectedTrackers } from '../content/eventReporter';
import { initializeI18n, subscribeI18n } from '../utils/i18n';

interface MailshadeTestApi {
  adapter: typeof protonmailAdapter;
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
  matches: ['https://mail.proton.me/*'],
  runAt: 'document_start',
  main() {
    exposeTestHook();
    if (typeof document === 'undefined') return;
    runContentScriptOnce('mailshade-content-protonmail', (lifecycle) => {
      lifecycle.addCleanup(
        installLinkInterceptor({
          adapter: protonmailAdapter,
          client: 'protonmail',
          onTrackerLink: defaultOnTrackerLink,
        }),
      );
      // Origin-fallback child runtimes exist to win the navigation race. DOM
      // attribution/UI remains top-frame-owned so the same message is not
      // reported once by the child and again by the parent reconciliation.
      const ownsReconciliation = isTopFrame();
      void initializeI18n({ syncDocument: false })
        .catch(() => undefined)
        .then(() => {
          if (ownsReconciliation) {
            runWhenDocumentReady(lifecycle, () => bootstrap(lifecycle));
          }
        });
    });
  },
});

function isTopFrame(): boolean {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

function exposeTestHook(): void {
  if (typeof window === 'undefined') return;
  if (!window.__MAILSHADE_TEST__) return;
  window.__mailshade = {
    adapter: protonmailAdapter,
    createEyeIcon,
    createBanner,
  };
}

function bootstrap(lifecycle: ContentScriptLifecycle): void {
  const nextRunGuard = createLatestRunGuard(lifecycle);
  lifecycle.addCleanup(() => clearAllInPageUi(protonmailAdapter));
  lifecycle.addCleanup(installContextMenuResolver(protonmailAdapter));
  let timer: ReturnType<typeof setTimeout> | undefined;
  lifecycle.addCleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
  const reconcile = (): void => {
    timer = undefined;
    if (!lifecycle.active) return;
    void applyEvents(nextRunGuard()).catch((err: unknown) => {
      console.warn('[mailshade/content-protonmail] reconcile failed', err);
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
  await reconcileDetectedTrackers(protonmailAdapter, 'protonmail', activity);
}
