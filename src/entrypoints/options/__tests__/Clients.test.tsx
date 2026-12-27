/**
 * Clients section — setup-incomplete banner tests.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import ClientsSection from '../sections/Clients';
import { DEFAULT_SETTINGS } from '../../../core/settings';
import type { Settings } from '../../../core/types';

let container: HTMLDivElement;
let root: Root;
let permissionAddedListeners: Set<() => void>;
let permissionRemovedListeners: Set<() => void>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  permissionAddedListeners = new Set();
  permissionRemovedListeners = new Set();

  vi.stubGlobal('chrome', {
    i18n: {
      getMessage: (key: string) => `[${key}]`,
      getUILanguage: () => 'en',
    },
    runtime: { sendMessage: vi.fn() },
    permissions: {
      request: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      contains: vi.fn(async () => true),
      onAdded: {
        addListener: vi.fn((listener: () => void) => permissionAddedListeners.add(listener)),
        removeListener: vi.fn((listener: () => void) => permissionAddedListeners.delete(listener)),
      },
      onRemoved: {
        addListener: vi.fn((listener: () => void) => permissionRemovedListeners.add(listener)),
        removeListener: vi.fn((listener: () => void) =>
          permissionRemovedListeners.delete(listener),
        ),
      },
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function makeSettings(overrides: Partial<Settings['clients']> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, ...overrides },
  };
}

async function render(settings: Settings, onPatch = vi.fn()) {
  await act(async () => {
    root = createRoot(container);
    root.render(<ClientsSection settings={settings} onPatch={onPatch} />);
    await Promise.resolve();
  });
  return onPatch;
}

describe('ClientsSection — setup-incomplete banner', () => {
  it('uses the shared localized brand label as every checkbox accessible name', async () => {
    await render(makeSettings());

    for (const client of [
      'gmail',
      'outlook',
      'office365',
      'superhuman',
      'yahoo',
      'protonmail',
    ] as const) {
      const toggle = container.querySelector<HTMLInputElement>(
        `[data-testid="client-toggle-${client}"]`,
      );
      const brand = container.querySelector<HTMLElement>(`[data-testid="client-name-${client}"]`);
      expect(toggle?.labels?.[0]?.textContent).toContain(`[client_${client}]`);
      expect(brand?.textContent).toBe(`[client_${client}]`);
      expect(brand?.getAttribute('translate')).toBe('no');
    }
  });

  it('shows the banner when no client is enabled', async () => {
    await render(makeSettings());
    const banner = container.querySelector('[data-testid="clients-setup-banner"]');
    expect(banner).not.toBeNull();
  });

  it('hides the banner when at least one client is enabled', async () => {
    await render(makeSettings({ gmail: true }));
    const banner = container.querySelector('[data-testid="clients-setup-banner"]');
    expect(banner).toBeNull();
  });

  it('hides the banner when multiple clients are enabled', async () => {
    await render(makeSettings({ gmail: true, outlook: true }));
    const banner = container.querySelector('[data-testid="clients-setup-banner"]');
    expect(banner).toBeNull();
  });

  it('banner still shows when only some clients are explicitly false', async () => {
    await render(makeSettings({ gmail: false, outlook: false }));
    const banner = container.querySelector('[data-testid="clients-setup-banner"]');
    expect(banner).not.toBeNull();
  });

  it('banner disappears after a client becomes enabled (new props)', async () => {
    await render(makeSettings());
    expect(container.querySelector('[data-testid="clients-setup-banner"]')).not.toBeNull();

    await act(async () => {
      root.render(<ClientsSection settings={makeSettings({ yahoo: true })} onPatch={vi.fn()} />);
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="clients-setup-banner"]')).toBeNull();
  });

  it('shows synced intent as inactive and lets this profile grant access directly', async () => {
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    contains.mockResolvedValue(false);
    const onPatch = await render(makeSettings({ gmail: true }));

    const toggle = container.querySelector<HTMLInputElement>(
      '[data-testid="client-toggle-gmail"]',
    )!;
    expect(toggle.checked).toBe(false);
    expect(
      container.querySelector('[data-testid="client-local-grant-needed-gmail"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="clients-setup-banner"]')).not.toBeNull();

    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    expect(onPatch).toHaveBeenCalledWith(
      expect.objectContaining({ clients: expect.objectContaining({ gmail: true }) }),
    );
  });

  it('updates active state when host access is removed outside Options', async () => {
    let granted = true;
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    contains.mockImplementation(async () => granted);
    await render(makeSettings({ gmail: true }));
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    expect(gmail.checked).toBe(true);
    expect(container.querySelector('[data-testid="clients-setup-banner"]')).toBeNull();

    granted = false;
    await act(async () => {
      for (const listener of permissionRemovedListeners) listener();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(gmail.checked).toBe(false);
    expect(
      container.querySelector('[data-testid="client-local-grant-needed-gmail"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="clients-setup-banner"]')).not.toBeNull();
  });

  it('locks every client control while a permission mutation is pending', async () => {
    let resolvePatch!: (saved: boolean) => void;
    const onPatch = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    await render(makeSettings(), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;
    const outlook = container.querySelector<HTMLInputElement>(
      '[data-testid="client-toggle-outlook"]',
    )!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(gmail.disabled).toBe(true);
    expect(outlook.disabled).toBe(true);

    act(() => {
      outlook.click();
    });
    expect(onPatch).toHaveBeenCalledTimes(1);
    expect(onPatch).toHaveBeenCalledWith({ clients: { gmail: true } });

    await act(async () => {
      resolvePatch(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(gmail.disabled).toBe(false);
    expect(outlook.disabled).toBe(false);
  });

  it('cannot re-enable while a previous disable is still revoking host access', async () => {
    let resolveRemove!: (removed: boolean) => void;
    const remove = chrome.permissions.remove as ReturnType<typeof vi.fn>;
    remove.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRemove = resolve;
        }),
    );
    const onPatch = vi.fn().mockResolvedValue(true);
    await render(makeSettings({ gmail: true }), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;
    const outlook = container.querySelector<HTMLInputElement>(
      '[data-testid="client-toggle-outlook"]',
    )!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(remove).toHaveBeenCalledOnce();
    expect(gmail.disabled).toBe(true);
    expect(outlook.disabled).toBe(true);

    act(() => {
      gmail.click();
      outlook.click();
    });
    expect(onPatch).toHaveBeenCalledTimes(1);
    expect(chrome.permissions.request).not.toHaveBeenCalled();

    await act(async () => {
      resolveRemove(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(gmail.disabled).toBe(false);
    expect(outlook.disabled).toBe(false);
    expect(chrome.permissions.request).not.toHaveBeenCalled();
  });

  it('preserves a pre-existing host grant when enabling intent fails to save', async () => {
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings(), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onPatch).toHaveBeenCalledWith({ clients: { gmail: true } });
    expect(chrome.permissions.request).toHaveBeenCalled();
    expect(chrome.permissions.remove).not.toHaveBeenCalled();
  });

  it('rolls back only a host grant acquired by the failed enable click', async () => {
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    contains.mockResolvedValue(false);
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings(), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(chrome.permissions.request).toHaveBeenCalled();
    expect(chrome.permissions.remove).toHaveBeenCalledWith(
      { origins: ['https://mail.google.com/*'] },
      expect.any(Function),
    );
  });

  it('requests Outlook host access and rolls back only that new origin', async () => {
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    contains.mockResolvedValue(false);
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings(), onPatch);
    const outlook = container.querySelector<HTMLInputElement>(
      '[data-testid="client-toggle-outlook"]',
    )!;

    await act(async () => {
      outlook.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(chrome.permissions.request).toHaveBeenCalledWith(
      { origins: ['https://outlook.live.com/*'] },
      expect.any(Function),
    );
    expect(chrome.permissions.remove).toHaveBeenCalledWith(
      { origins: ['https://outlook.live.com/*'] },
      expect.any(Function),
    );
  });

  it('preserves a partial pre-existing Microsoft 365 origin when saving fails', async () => {
    const existingOrigin = 'https://outlook.office.com/*';
    const missingOrigin = 'https://outlook.office365.com/*';
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    contains.mockImplementation(
      async (options: { origins?: string[]; permissions?: string[] }) =>
        options.origins?.[0] === existingOrigin,
    );
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings(), onPatch);
    const office365 = container.querySelector<HTMLInputElement>(
      '[data-testid="client-toggle-office365"]',
    )!;

    await act(async () => {
      office365.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(chrome.permissions.remove).toHaveBeenCalledWith(
      { origins: [missingOrigin] },
      expect.any(Function),
    );
  });

  it('dispatches the permission request before an asynchronous snapshot resolves', async () => {
    const onPatch = vi.fn().mockResolvedValue(true);
    await render(makeSettings(), onPatch);
    const contains = chrome.permissions.contains as ReturnType<typeof vi.fn>;
    let resolveContains!: (granted: boolean) => void;
    contains.mockImplementation((_options: unknown, callback: (granted: boolean) => void) => {
      resolveContains = callback;
    });
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    act(() => gmail.click());

    expect(chrome.permissions.request).toHaveBeenCalled();
    expect(onPatch).not.toHaveBeenCalled();

    await act(async () => {
      resolveContains(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPatch).toHaveBeenCalledWith({ clients: { gmail: true } });
  });

  it('removes host access when disable intent persisted before runtime sync failed', async () => {
    const persisted = makeSettings({ gmail: false });
    Object.assign(chrome, {
      storage: {
        sync: {
          get: vi.fn(async () => ({ 'mailshade.settings': persisted })),
        },
      },
    });
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings({ gmail: true }), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onPatch).toHaveBeenCalledWith({ clients: { gmail: false } });
    expect(chrome.permissions.remove).toHaveBeenCalledWith(
      { origins: ['https://mail.google.com/*'] },
      expect.any(Function),
    );
  });

  it('preserves host access when a failed disable did not persist', async () => {
    const persisted = makeSettings({ gmail: true });
    Object.assign(chrome, {
      storage: {
        sync: {
          get: vi.fn(async () => ({ 'mailshade.settings': persisted })),
        },
      },
    });
    const onPatch = vi.fn().mockResolvedValue(false);
    await render(makeSettings({ gmail: true }), onPatch);
    const gmail = container.querySelector<HTMLInputElement>('[data-testid="client-toggle-gmail"]')!;

    await act(async () => {
      gmail.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onPatch).toHaveBeenCalledWith({ clients: { gmail: false } });
    expect(chrome.permissions.remove).not.toHaveBeenCalled();
  });
});
