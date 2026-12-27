import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKOUT_SUCCESS_HOST_PERMISSION,
  CHECKOUT_SUCCESS_MATCHES,
  CHECKOUT_SUCCESS_SCRIPT_ID,
  isCheckoutSuccessUrl,
  syncCheckoutSuccessBridge,
} from '../checkoutSuccessBridge';

afterEach(() => vi.unstubAllGlobals());

function stubChrome(granted: boolean, existing: chrome.scripting.RegisteredContentScript[] = []) {
  const registerContentScripts = vi.fn(async () => undefined);
  const unregisterContentScripts = vi.fn(async () => undefined);
  vi.stubGlobal('chrome', {
    permissions: { contains: vi.fn(async () => granted) },
    scripting: {
      getRegisteredContentScripts: vi.fn(async () => existing),
      registerContentScripts,
      unregisterContentScripts,
    },
  });
  return { registerContentScripts, unregisterContentScripts };
}

describe('syncCheckoutSuccessBridge', () => {
  it('registers the narrow success-page bridge after its optional host grant', async () => {
    const api = stubChrome(true);
    await expect(syncCheckoutSuccessBridge()).resolves.toBe(true);
    expect(api.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({
        id: CHECKOUT_SUCCESS_SCRIPT_ID,
        js: ['content-scripts/mailshade-success.js'],
        matches: [...CHECKOUT_SUCCESS_MATCHES],
        persistAcrossSessions: true,
      }),
    ]);
    expect(chrome.permissions.contains).toHaveBeenCalledWith({
      origins: [CHECKOUT_SUCCESS_HOST_PERMISSION],
    });
  });

  it('removes the bridge when the optional host grant is absent', async () => {
    const api = stubChrome(false, [{ id: CHECKOUT_SUCCESS_SCRIPT_ID }]);
    await expect(syncCheckoutSuccessBridge()).resolves.toBe(false);
    expect(api.unregisterContentScripts).toHaveBeenCalledWith({
      ids: [CHECKOUT_SUCCESS_SCRIPT_ID],
    });
    expect(api.registerContentScripts).not.toHaveBeenCalled();
  });

  it('leaves an identical registration untouched', async () => {
    const api = stubChrome(true, [
      {
        id: CHECKOUT_SUCCESS_SCRIPT_ID,
        js: ['content-scripts/mailshade-success.js'],
        matches: [...CHECKOUT_SUCCESS_MATCHES],
        runAt: 'document_idle',
        allFrames: false,
        persistAcrossSessions: true,
      },
    ]);
    await expect(syncCheckoutSuccessBridge()).resolves.toBe(true);
    expect(api.unregisterContentScripts).not.toHaveBeenCalled();
    expect(api.registerContentScripts).not.toHaveBeenCalled();
  });

  it('reconciles a revoke queued behind an in-flight grant', async () => {
    let registered = false;
    const contains = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const registerContentScripts = vi.fn(async () => {
      registered = true;
    });
    const unregisterContentScripts = vi.fn(async () => {
      registered = false;
    });
    vi.stubGlobal('chrome', {
      permissions: { contains },
      scripting: {
        getRegisteredContentScripts: vi.fn(async () =>
          registered
            ? [
                {
                  id: CHECKOUT_SUCCESS_SCRIPT_ID,
                  js: ['content-scripts/mailshade-success.js'],
                  matches: [...CHECKOUT_SUCCESS_MATCHES],
                  runAt: 'document_idle',
                  allFrames: false,
                  persistAcrossSessions: true,
                },
              ]
            : [],
        ),
        registerContentScripts,
        unregisterContentScripts,
      },
    });

    const grantedSync = syncCheckoutSuccessBridge();
    const revokedSync = syncCheckoutSuccessBridge();
    await expect(grantedSync).resolves.toBe(true);
    await expect(revokedSync).resolves.toBe(false);
    expect(registerContentScripts).toHaveBeenCalledTimes(1);
    expect(unregisterContentScripts).toHaveBeenCalledWith({
      ids: [CHECKOUT_SUCCESS_SCRIPT_ID],
    });
    expect(registered).toBe(false);
  });
});

describe('isCheckoutSuccessUrl', () => {
  it('accepts only the exact first-party success route', () => {
    expect(isCheckoutSuccessUrl('https://mailshade.org/upgrade-success/?checkout_id=ok')).toBe(
      true,
    );
    expect(isCheckoutSuccessUrl('https://mailshade.org/upgrade-success')).toBe(true);
    expect(isCheckoutSuccessUrl('https://mailshade.org/upgrade-success-evil')).toBe(false);
    expect(isCheckoutSuccessUrl('https://mailshade.org.evil.test/upgrade-success/')).toBe(false);
    expect(isCheckoutSuccessUrl(undefined)).toBe(false);
  });
});
