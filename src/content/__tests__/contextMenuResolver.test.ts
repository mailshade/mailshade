import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuCapableAdapter } from '../clients/gmail.adapter';
import { installContextMenuResolver } from '../contextMenuResolver';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('installContextMenuResolver', () => {
  it('removes both DOM and runtime listeners during lifecycle teardown', () => {
    let messageListener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] | undefined;
    const onMessage = {
      addListener: vi.fn((listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0]) => {
        messageListener = listener;
      }),
      removeListener: vi.fn(),
    };
    vi.stubGlobal('chrome', { runtime: { onMessage } });

    const resolveSenderFromPoint = vi.fn(() => ({
      ok: true as const,
      emailDomain: 'sender.example',
    }));
    const adapter = { resolveSenderFromPoint } as unknown as ContextMenuCapableAdapter;
    const removeEventListener = vi.spyOn(document, 'removeEventListener');
    const teardown = installContextMenuResolver(adapter);

    const target = document.createElement('span');
    document.body.append(target);
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    const sendResponse = vi.fn();
    messageListener?.(
      { type: 'content:resolveSenderAtElement' },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );

    expect(resolveSenderFromPoint).toHaveBeenCalledWith(target);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true, emailDomain: 'sender.example' });

    teardown();
    expect(removeEventListener).toHaveBeenCalledWith('contextmenu', expect.any(Function), true);
    expect(onMessage.removeListener).toHaveBeenCalledWith(messageListener);
  });
});
