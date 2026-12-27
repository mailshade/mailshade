/**
 * Mailshade checkout success bridge.
 *
 * Runs only on mailshade.org/upgrade-success and lets the first-party
 * success page ask the extension to activate a completed checkout.
 * The page never sees the issued license key or Chrome extension id.
 */

import { isCheckoutSuccessUrl } from '../core/checkoutSuccessBridge';

interface AutoActivateRequest {
  source: 'mailshade-success';
  type: 'mailshade:auto-activate';
  requestId: string;
  checkoutId: string;
}

interface AutoActivateResponse {
  source: 'mailshade-extension';
  type: 'mailshade:auto-activate-result';
  requestId: string;
  ok: boolean;
  error?: string;
}

export default defineContentScript({
  registration: 'runtime',
  matches: ['https://mailshade.org/upgrade-success*'],
  runAt: 'document_idle',
  main() {
    // The registration wildcard is needed only so Chrome matches query strings;
    // do nothing on prefix-neighbour paths such as /upgrade-success-evil.
    if (!isCheckoutSuccessUrl(window.location.href)) return;
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.origin !== 'https://mailshade.org') return;
      const data = event.data;
      if (!isAutoActivateRequest(data)) return;
      window.postMessage(
        {
          source: 'mailshade-extension',
          type: 'mailshade:auto-activate-started',
          requestId: data.requestId,
        },
        'https://mailshade.org',
      );
      void activate(data);
    });
  },
});

function isAutoActivateRequest(value: unknown): value is AutoActivateRequest {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<AutoActivateRequest>;
  return (
    data.source === 'mailshade-success' &&
    data.type === 'mailshade:auto-activate' &&
    typeof data.requestId === 'string' &&
    typeof data.checkoutId === 'string' &&
    data.checkoutId.trim().length > 0
  );
}

async function activate(request: AutoActivateRequest): Promise<void> {
  try {
    const response = (await sendRuntimeMessage({
      type: 'billing:activate',
      checkoutId: request.checkoutId.trim(),
    })) as { ok?: boolean; pending?: boolean; error?: string } | undefined;
    const ok = response?.ok === true;
    postResult({
      source: 'mailshade-extension',
      type: 'mailshade:auto-activate-result',
      requestId: request.requestId,
      ok,
      ...(ok
        ? {}
        : {
            error: response?.pending
              ? 'activation-pending'
              : (response?.error ?? 'activation-failed'),
          }),
    });
  } catch {
    postResult({
      source: 'mailshade-extension',
      type: 'mailshade:auto-activate-result',
      requestId: request.requestId,
      ok: false,
      error: 'extension-activation-failed',
    });
  }
}

function postResult(response: AutoActivateResponse): void {
  window.postMessage(response, 'https://mailshade.org');
}

function sendRuntimeMessage(message: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve(response);
    });
  });
}
