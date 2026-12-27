import type { ContextMenuCapableAdapter } from './clients/gmail.adapter';
import type { Cleanup } from './clients/base';

const CONTEXT_MENU_STALE_MS = 5_000;

/**
 * Resolve the sender beneath the last context-menu target for the background
 * context-menu action. Returns a teardown so reinjection never accumulates DOM
 * or runtime listeners.
 */
export function installContextMenuResolver(adapter: ContextMenuCapableAdapter): Cleanup {
  let lastTarget: HTMLElement | null = null;
  let lastAt = 0;
  const onContextMenu = (event: MouseEvent): void => {
    // Duck-type across the page/isolated-world boundary.
    const target = event.target as { closest?: unknown } | null;
    if (target && typeof target.closest === 'function') {
      lastTarget = target as unknown as HTMLElement;
      lastAt = Date.now();
    }
  };
  document.addEventListener('contextmenu', onContextMenu, true);

  const runtime = (
    globalThis as { chrome?: { runtime?: { onMessage?: { addListener?: unknown } } } }
  ).chrome?.runtime;
  const onMessageApi = runtime?.onMessage as typeof chrome.runtime.onMessage | undefined;
  const onMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
    message,
    _sender,
    sendResponse,
  ) => {
    if (!message || typeof message !== 'object') return undefined;
    if ((message as { type?: string }).type !== 'content:resolveSenderAtElement') {
      return undefined;
    }
    if (!lastTarget || Date.now() - lastAt > CONTEXT_MENU_STALE_MS) {
      sendResponse({ ok: false, reason: 'no-target' });
      return undefined;
    }
    sendResponse(adapter.resolveSenderFromPoint(lastTarget));
    return undefined;
  };

  if (onMessageApi && typeof onMessageApi.addListener === 'function') {
    onMessageApi.addListener(onMessage);
  }

  return () => {
    document.removeEventListener('contextmenu', onContextMenu, true);
    if (onMessageApi && typeof onMessageApi.removeListener === 'function') {
      onMessageApi.removeListener(onMessage);
    }
    lastTarget = null;
  };
}
