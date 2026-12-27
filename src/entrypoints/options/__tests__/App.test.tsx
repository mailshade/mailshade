/**
 * Options App — integration-flavoured render.
 *
 * Stubs chrome.storage.sync + chrome.storage.local + chrome.runtime so we
 * can drive the full hydrate → navigate → mutate → reload cycle without
 * a real browser.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import App from '../App';
import {
  DEFAULT_SETTINGS,
  appendUniqueSetting,
  mutateSettingsList,
  updateSettings,
} from '../../../core/settings';
import type {
  LicenseState,
  Settings,
  SettingsListMutation,
  SettingsPatch,
} from '../../../core/types';
import { __resetI18nForTests, activateLocale, initializeI18n } from '../../../utils/i18n';
import enMessages from '../../../public/_locales/en/messages.json';
import jaMessages from '../../../public/_locales/ja/messages.json';
import ruMessages from '../../../public/_locales/ru/messages.json';
import { HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY } from '../../../core/historyRetentionDisclosure';

interface FakeStorage {
  get: (keys: string | string[] | object | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

function makeFakeStorage(initial: Record<string, unknown> = {}): {
  area: FakeStorage;
  backing: Map<string, unknown>;
} {
  const backing = new Map<string, unknown>(Object.entries(initial));
  const area: FakeStorage = {
    get: vi.fn(async (keys) => {
      if (keys === null || keys === undefined) return Object.fromEntries(backing);
      if (typeof keys === 'string') return backing.has(keys) ? { [keys]: backing.get(keys) } : {};
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (backing.has(k)) out[k] = backing.get(k);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(keys as Record<string, unknown>)) {
        out[k] = backing.has(k) ? backing.get(k) : v;
      }
      return out;
    }),
    set: vi.fn(async (items) => {
      for (const [k, v] of Object.entries(items)) backing.set(k, v);
    }),
  };
  return { area, backing };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

let container: HTMLDivElement;
let root: Root;
let sync: ReturnType<typeof makeFakeStorage>;
let local: ReturnType<typeof makeFakeStorage>;
let storageListeners: Set<
  (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
>;
let runtimeListeners: Set<(message: unknown) => unknown>;

function freeLicense(): LicenseState {
  return {
    installedAt: 1,
    trialEndsAt: 0, // expired so trial doesn't grant Pro
  };
}

function proLicense(): LicenseState {
  return {
    installedAt: 1,
    trialEndsAt: 0,
    licenseKey: 'AAAA-AAAA',
    licenseIsLifetime: true,
  };
}

function setupChrome({ license }: { license: LicenseState }): void {
  sync = makeFakeStorage();
  local = makeFakeStorage({ 'mailshade.license': license });
  storageListeners = new Set();
  runtimeListeners = new Set();
  const sendMessage = vi.fn(
    async (msg: { type?: string; patch?: SettingsPatch } & Partial<SettingsListMutation>) => {
      if (msg.type === 'license:get') return license;
      if (msg.type === 'settings:update') return updateSettings(msg.patch ?? {});
      if (msg.type === 'settings:list:mutate') {
        return mutateSettingsList(msg as SettingsListMutation);
      }
      if (msg.type === 'data:clear-history') return { ok: true };
      if (msg.type === 'data:clear-all') {
        sync.backing.clear();
        local.backing.clear();
        return { ok: true, settings: DEFAULT_SETTINGS };
      }
      if (msg.type === 'data:export') {
        return {
          mailshade: {
            version: 1,
            exportedAt: new Date(0).toISOString(),
            extensionVersion: '1.0.0',
            events: [],
            senderStats: [],
            settings: DEFAULT_SETTINGS,
          },
        };
      }
      return undefined;
    },
  );
  vi.stubGlobal('chrome', {
    storage: {
      sync: sync.area,
      local: local.area,
      onChanged: {
        addListener: (
          listener: (
            changes: Record<string, chrome.storage.StorageChange>,
            areaName: string,
          ) => void,
        ) => storageListeners.add(listener),
        removeListener: (
          listener: (
            changes: Record<string, chrome.storage.StorageChange>,
            areaName: string,
          ) => void,
        ) => storageListeners.delete(listener),
      },
    },
    permissions: {
      request: vi.fn((_options: unknown, callback?: (granted: boolean) => void) => {
        callback?.(true);
      }),
    },
    runtime: {
      sendMessage,
      getManifest: () => ({ version: '0.1.0' }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: {
        addListener: (listener: (message: unknown) => unknown) => runtimeListeners.add(listener),
        removeListener: (listener: (message: unknown) => unknown) =>
          runtimeListeners.delete(listener),
      },
    },
    i18n: {
      getMessage: (key: string) => `[${key}]`,
      getUILanguage: () => 'en',
    },
  });
  vi.stubGlobal('browser', (globalThis as unknown as { chrome: unknown }).chrome);
  if (typeof window !== 'undefined') {
    try {
      window.history.replaceState(null, '', '/');
    } catch {
      // ignore in non-DOM hosts
    }
  }
  // App assumes main.tsx has initialized the catalog before mount. Keep that
  // extension-resource fetch available in component-only tests as well.
  stubLocaleCatalogs();
}

function stubLocaleCatalogs(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (input.startsWith('https://auth.mailshade.org/billing/checkout')) {
        return Response.json({ available: false });
      }
      const catalog = input.includes('/ja/')
        ? jaMessages
        : input.includes('/ru/')
          ? ruMessages
          : enMessages;
      return {
        ok: true,
        status: 200,
        json: async () => catalog,
      } as Response;
    }),
  );
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.reduceMotion;
  document.documentElement.style.colorScheme = '';
  __resetI18nForTests();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Options App — phase1-w3-t5', () => {
  it('shows and locally persists dismissal of the update-only retention disclosure', async () => {
    setupChrome({ license: freeLicense() });
    local.backing.set(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY, {
      pending: true,
      requiredAt: 1,
    });
    render(<App />);
    await flush();

    const disclosure = container.querySelector('[data-testid="history-retention-disclosure"]');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.getAttribute('aria-describedby')).toBe('history-retention-disclosure-body');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="history-retention-disclosure-dismiss"]')!
        .click();
      await Promise.resolve();
    });
    await flush();

    expect(container.querySelector('[data-testid="history-retention-disclosure"]')).toBeNull();
    expect(local.backing.get(HISTORY_RETENTION_DISCLOSURE_STORAGE_KEY)).toMatchObject({
      pending: false,
      acknowledgedAt: expect.any(Number),
    });
  });

  it('does not show the retention disclosure without an update marker', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    expect(container.querySelector('[data-testid="history-retention-disclosure"]')).toBeNull();
  });

  it('renders all 9 sidebar entries (sections nav)', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    const buttons = container.querySelectorAll(
      '[data-testid^="nav-"]:not([data-testid^="nav-pro-"])',
    );
    expect(buttons.length).toBe(9);
    const ids = Array.from(buttons).map((b) => b.getAttribute('data-testid'));
    for (const expected of [
      'nav-general',
      'nav-clients',
      'nav-blocking',
      'nav-senders',
      'nav-domains',
      'nav-reports',
      'nav-privacy',
      'nav-upgrade',
      'nav-about',
    ]) {
      expect(ids).toContain(expected);
    }
  });

  it('starts on the General section by default', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    expect(container.querySelector('[data-testid="section-general"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="section-clients"]')).toBeNull();
  });

  it('applies a theme before its delayed storage write completes', async () => {
    setupChrome({ license: freeLicense() });
    const originalSet = sync.area.set;
    let markWriteStarted!: () => void;
    let releaseWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    sync.area.set = vi.fn(async (items) => {
      markWriteStarted();
      await writeGate;
      await originalSet(items);
    });

    render(<App />);
    await flush();
    const light = container.querySelector('[data-testid="theme-light"]') as HTMLInputElement;

    act(() => light.click());
    await writeStarted;

    expect(light.checked).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(sync.backing.get('mailshade.settings')).toBeUndefined();

    releaseWrite();
    await flush();
    expect((sync.backing.get('mailshade.settings') as Settings).theme).toBe('light');
  });

  it('does not overwrite the pre-render appearance while settings hydration is pending', async () => {
    setupChrome({ license: freeLicense() });
    const originalGet = sync.area.get;
    const initialRead = deferred<Record<string, unknown>>();
    let settingsReads = 0;
    sync.area.get = vi.fn(async (keys) => {
      if (keys === 'mailshade.settings' && settingsReads++ === 0) return initialRead.promise;
      return originalGet(keys);
    });
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.reduceMotion = 'true';
    document.documentElement.style.colorScheme = 'dark';

    render(<App />);
    await flush();

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    initialRead.resolve({
      'mailshade.settings': {
        ...DEFAULT_SETTINGS,
        theme: 'dark',
        reduceMotion: true,
      },
    });
    await flush();

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
  });

  it('keeps the latest rapid theme choice in both UI and storage', async () => {
    setupChrome({ license: freeLicense() });
    const originalSet = sync.area.set;
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    sync.area.set = vi.fn(async (items) => {
      calls += 1;
      if (calls === 1) {
        markFirstStarted();
        await firstGate;
      }
      await originalSet(items);
    });

    render(<App />);
    await flush();
    const light = container.querySelector('[data-testid="theme-light"]') as HTMLInputElement;
    const dark = container.querySelector('[data-testid="theme-dark"]') as HTMLInputElement;

    act(() => light.click());
    await firstStarted;
    act(() => dark.click());

    expect(dark.checked).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(sync.area.set).toHaveBeenCalledTimes(1);

    releaseFirst();
    await flush();
    await flush();

    expect((sync.backing.get('mailshade.settings') as Settings).theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('keeps a newer external appearance when the initial settings read resolves last', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    const originalGet = sync.area.get;
    const staleSettings = { ...DEFAULT_SETTINGS, theme: 'light' as const, reduceMotion: false };
    const currentSettings = { ...DEFAULT_SETTINGS, theme: 'dark' as const, reduceMotion: true };
    let resolveInitialRead!: (value: Record<string, unknown>) => void;
    const initialRead = new Promise<Record<string, unknown>>((resolve) => {
      resolveInitialRead = resolve;
    });
    let settingsReads = 0;
    sync.area.get = vi.fn(async (keys) => {
      if (keys === 'mailshade.settings' && settingsReads++ === 0) return initialRead;
      return originalGet(keys);
    });

    render(<App />);
    await flush();
    expect(storageListeners.size).toBeGreaterThan(0);

    sync.backing.set('mailshade.settings', currentSettings);
    await act(async () => {
      for (const listener of storageListeners) {
        listener(
          {
            'mailshade.settings': {
              oldValue: staleSettings,
              newValue: currentSettings,
            },
          },
          'sync',
        );
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(
        (container.querySelector('[data-testid="theme-dark"]') as HTMLInputElement).checked,
      ).toBe(true);
    });

    resolveInitialRead({ 'mailshade.settings': staleSettings });
    await flush();

    expect(
      (container.querySelector('[data-testid="theme-dark"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (container.querySelector('[data-testid="reduce-motion-toggle"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
  });

  it('refreshes from external storage after out-of-order optimistic writes settle', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    render(<App />);
    await flush();

    const firstWrite = deferred<Settings>();
    const secondWrite = deferred<Settings>();
    let writeCalls = 0;
    (chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (message: { type?: string }) => {
        if (message.type !== 'settings:update') return Promise.resolve(undefined);
        writeCalls += 1;
        return writeCalls === 1 ? firstWrite.promise : secondWrite.promise;
      },
    );

    const light = container.querySelector('[data-testid="theme-light"]') as HTMLInputElement;
    const dark = container.querySelector('[data-testid="theme-dark"]') as HTMLInputElement;
    act(() => light.click());
    act(() => dark.click());
    expect(dark.checked).toBe(true);

    const darkSettings = { ...DEFAULT_SETTINGS, theme: 'dark' as const };
    await act(async () => {
      secondWrite.resolve(darkSettings);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dark.checked).toBe(true);

    const externalSettings = {
      ...DEFAULT_SETTINGS,
      theme: 'auto' as const,
      reduceMotion: true,
    };
    sync.backing.set('mailshade.settings', externalSettings);
    act(() => {
      for (const listener of storageListeners) {
        listener(
          {
            'mailshade.settings': {
              oldValue: darkSettings,
              newValue: externalSettings,
            },
          },
          'sync',
        );
      }
    });
    // The external refresh is deferred until both optimistic writes settle.
    expect(dark.checked).toBe(true);

    await act(async () => {
      firstWrite.resolve({ ...DEFAULT_SETTINGS, theme: 'light' });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(
        (container.querySelector('[data-testid="theme-auto"]') as HTMLInputElement).checked,
      ).toBe(true);
    });
    expect(
      (container.querySelector('[data-testid="reduce-motion-toggle"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('auto');
    expect(document.documentElement.dataset.reduceMotion).toBe('true');
  });

  it('renders translated choices as regular DOM labels instead of native option popups', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();

    const themes = container.querySelector('[data-testid="theme-select"]')!;
    expect(themes.querySelectorAll('option')).toHaveLength(0);
    expect(themes.querySelectorAll('input[type="radio"]')).toHaveLength(3);

    act(() =>
      (container.querySelector('[data-testid="nav-reports"]') as HTMLButtonElement).click(),
    );
    await flush();
    const ranges = container.querySelector('[data-testid="default-range-select"]')!;
    expect(ranges.querySelectorAll('option')).toHaveLength(0);
    expect(ranges.querySelectorAll('input[type="radio"]')).toHaveLength(4);
  });

  it('applies and persists a selected runtime language without a reload', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    render(<App />);
    await flush();

    const japanese = container.querySelector('[data-testid="locale-ja"]') as HTMLInputElement;
    await act(async () => {
      japanese.click();
      await vi.waitFor(() => {
        expect((sync.backing.get('mailshade.settings') as Settings | undefined)?.locale).toBe('ja');
      });
    });
    expect(japanese.checked).toBe(true);
    expect(document.documentElement.lang).toBe('ja');
    expect(container.textContent).toContain(jaMessages.section_general.message);
  });

  it('reconciles a locale changed between pre-render initialization and App hydration', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    await activateLocale('ja');
    expect(document.documentElement.lang).toBe('ja');

    const hydration = deferred<Record<string, unknown>>();
    const originalGet = sync.area.get;
    let settingsReads = 0;
    sync.area.get = vi.fn(async (keys) => {
      if (keys === 'mailshade.settings' && settingsReads++ === 0) return hydration.promise;
      return originalGet(keys);
    });
    render(<App />);
    await flush();

    await act(async () => {
      hydration.resolve({
        'mailshade.settings': { ...DEFAULT_SETTINGS, locale: 'ru' },
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(
        (container.querySelector('[data-testid="locale-ru"]') as HTMLInputElement).checked,
      ).toBe(true);
      expect(document.documentElement.lang).toBe('ru');
      expect(container.textContent).toContain(ruMessages.section_general.message);
    });
  });

  it('does not let an older storage event repaint over the latest rapid locale choice', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    render(<App />);
    await flush();

    const firstWrite = deferred<Settings>();
    const secondWrite = deferred<Settings>();
    let writeCalls = 0;
    (chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (message: { type?: string }) => {
        if (message.type !== 'settings:update') return Promise.resolve(undefined);
        writeCalls += 1;
        return writeCalls === 1 ? firstWrite.promise : secondWrite.promise;
      },
    );

    const japanese = container.querySelector('[data-testid="locale-ja"]') as HTMLInputElement;
    const russian = container.querySelector('[data-testid="locale-ru"]') as HTMLInputElement;
    await act(async () => {
      japanese.click();
      await vi.waitFor(() => expect(document.documentElement.lang).toBe('ja'));
    });
    await act(async () => {
      russian.click();
      await vi.waitFor(() => expect(document.documentElement.lang).toBe('ru'));
    });
    expect(container.textContent).toContain(ruMessages.section_general.message);

    const staleJapanese = { ...DEFAULT_SETTINGS, locale: 'ja' as const };
    sync.backing.set('mailshade.settings', staleJapanese);
    act(() => {
      for (const listener of storageListeners) {
        listener(
          {
            'mailshade.settings': {
              oldValue: DEFAULT_SETTINGS,
              newValue: staleJapanese,
            },
          },
          'sync',
        );
      }
    });
    await flush();

    expect(russian.checked).toBe(true);
    expect(document.documentElement.lang).toBe('ru');
    expect(container.textContent).toContain(ruMessages.section_general.message);

    await act(async () => {
      firstWrite.resolve(staleJapanese);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.documentElement.lang).toBe('ru');

    const finalRussian = { ...DEFAULT_SETTINGS, locale: 'ru' as const };
    sync.backing.set('mailshade.settings', finalRussian);
    await act(async () => {
      secondWrite.resolve(finalRussian);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(russian.checked).toBe(true);
      expect(document.documentElement.lang).toBe('ru');
      expect(container.textContent).toContain(ruMessages.section_general.message);
    });
  });

  it('retranslates an already-visible Senders validation error after a locale switch', async () => {
    setupChrome({ license: proLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();

    const input = container.querySelector('[data-testid="whitelist-input"]') as HTMLInputElement;
    expect(input.labels).toHaveLength(1);
    act(() => {
      setInputValue(input, 'not a domain');
      (container.querySelector('[data-testid="whitelist-add"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="whitelist-error"]')?.textContent).toBe(
      enMessages.senders_invalid_domain.message,
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('[data-testid="whitelist-error"]')?.getAttribute('role')).toBe(
      'alert',
    );
    expect(input.getAttribute('aria-describedby')).toBe(
      container.querySelector('[data-testid="whitelist-error"]')?.id,
    );

    await act(async () => {
      await activateLocale('ja');
    });
    expect(container.querySelector('[data-testid="whitelist-error"]')?.textContent).toBe(
      jaMessages.senders_invalid_domain.message,
    );
  });

  it('retranslates an already-visible Domains validation error after a locale switch', async () => {
    setupChrome({ license: freeLicense() });
    stubLocaleCatalogs();
    await initializeI18n({ syncDocument: true, live: false });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-domains"]') as HTMLButtonElement).click(),
    );
    await flush();

    const input = container.querySelector('[data-testid="domains-input"]') as HTMLInputElement;
    expect(input.labels).toHaveLength(1);
    act(() => {
      setInputValue(input, 'not a domain');
      (container.querySelector('[data-testid="domains-add"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="domains-error"]')?.textContent).toBe(
      enMessages.senders_invalid_domain.message,
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('[data-testid="domains-error"]')?.getAttribute('role')).toBe(
      'alert',
    );
    expect(input.getAttribute('aria-describedby')).toBe(
      container.querySelector('[data-testid="domains-error"]')?.id,
    );

    await act(async () => {
      await activateLocale('ja');
    });
    expect(container.querySelector('[data-testid="domains-error"]')?.textContent).toBe(
      jaMessages.senders_invalid_domain.message,
    );
  });

  it('marks only the Pro-only Senders section with the PRO badge', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    expect(container.querySelector('[data-testid="nav-pro-senders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="nav-pro-domains"]')).toBeNull();
    expect(container.querySelector('[data-testid="nav-pro-general"]')).toBeNull();
  });

  it('shows the upsell notice on Senders when isPro=false', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    const navSenders = container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement;
    act(() => navSenders.click());
    await flush();
    expect(container.querySelector('[data-testid="section-senders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upsell-notice"]')).not.toBeNull();
    // Whitelist input must be hidden — read-only state.
    expect(container.querySelector('[data-testid="whitelist-input"]')).toBeNull();
  });

  it('exposes editable whitelist on Senders when isPro=true', async () => {
    setupChrome({ license: proLicense() });
    render(<App />);
    await flush();
    const navSenders = container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement;
    act(() => navSenders.click());
    await flush();
    expect(container.querySelector('[data-testid="upsell-notice"]')).toBeNull();
    expect(container.querySelector('[data-testid="whitelist-input"]')).not.toBeNull();
  });

  it('applies a deleted-license tombstone live without re-seeding through license:get', async () => {
    setupChrome({ license: proLicense() });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    expect(container.querySelector('[data-testid="whitelist-input"]')).not.toBeNull();

    const sendMessage = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    const readsBefore = sendMessage.mock.calls.filter(
      ([message]) => (message as { type?: string }).type === 'license:get',
    ).length;
    await act(async () => {
      for (const listener of runtimeListeners) {
        listener({ type: 'license:changed', license: null });
      }
    });

    expect(container.querySelector('[data-testid="whitelist-input"]')).toBeNull();
    expect(container.querySelector('[data-testid="upsell-notice"]')).not.toBeNull();
    const readsAfter = sendMessage.mock.calls.filter(
      ([message]) => (message as { type?: string }).type === 'license:get',
    ).length;
    expect(readsAfter).toBe(readsBefore);
  });

  it('does not let delayed initial hydration restore Pro after a license tombstone', async () => {
    setupChrome({ license: proLicense() });
    sync.backing.set('mailshade.settings', { ...DEFAULT_SETTINGS, locale: 'ru' });
    const russianCatalog = deferred<Response>();
    const fetch = vi.fn(async (input: string) => {
      if (input.includes('/ru/')) return russianCatalog.promise;
      return { ok: true, status: 200, json: async () => enMessages } as Response;
    });
    vi.stubGlobal('fetch', fetch);
    render(<App />);
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([input]) => input.includes('/ru/'))).toBe(true),
    );

    await act(async () => {
      for (const listener of runtimeListeners) {
        listener({ type: 'license:changed', license: null });
      }
    });
    await act(async () => {
      russianCatalog.resolve({
        ok: true,
        status: 200,
        json: async () => ruMessages,
      } as Response);
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    expect(container.querySelector('[data-testid="whitelist-input"]')).toBeNull();
    expect(container.querySelector('[data-testid="upsell-notice"]')).not.toBeNull();
  });

  it('removes Pro controls when a trial expires without a broadcast', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    setupChrome({
      license: {
        installedAt: 0,
        trialEndsAt: 1_100,
      },
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    expect(container.querySelector('[data-testid="whitelist-input"]')).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(101);
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="whitelist-input"]')).toBeNull();
    expect(container.querySelector('[data-testid="upsell-notice"]')).not.toBeNull();
  });

  it('persists whitelist additions to chrome.storage.sync', async () => {
    setupChrome({ license: proLicense() });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    const input = container.querySelector('[data-testid="whitelist-input"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(input, 'example.com');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() =>
      (container.querySelector('[data-testid="whitelist-add"]') as HTMLButtonElement).click(),
    );
    await flush();
    const stored = sync.backing.get('mailshade.settings') as Settings;
    expect(stored.whitelistedSenders).toContain('example.com');
  });

  it('submits the Senders whitelist through native form semantics', async () => {
    setupChrome({ license: proLicense() });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();

    const input = container.querySelector('[data-testid="whitelist-input"]') as HTMLInputElement;
    act(() => setInputValue(input, 'enter.example'));
    expect(
      (container.querySelector('[data-testid="whitelist-add"]') as HTMLButtonElement).type,
    ).toBe('submit');
    await act(async () => {
      input
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await flush();

    expect((sync.backing.get('mailshade.settings') as Settings).whitelistedSenders).toContain(
      'enter.example',
    );
  });

  it('submits Domains through native form semantics', async () => {
    setupChrome({ license: freeLicense() });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-domains"]') as HTMLButtonElement).click(),
    );
    await flush();

    const input = container.querySelector('[data-testid="domains-input"]') as HTMLInputElement;
    act(() => setInputValue(input, 'enter.example'));
    expect((container.querySelector('[data-testid="domains-add"]') as HTMLButtonElement).type).toBe(
      'submit',
    );
    await act(async () => {
      input
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await flush();

    expect((sync.backing.get('mailshade.settings') as Settings).whitelistedDomains).toContain(
      'enter.example',
    );
  });

  it('preserves a concurrent external append when Domains adds from a stale render', async () => {
    setupChrome({ license: freeLicense() });
    sync.backing.set('mailshade.settings', {
      ...DEFAULT_SETTINGS,
      whitelistedDomains: ['visible.example'],
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-domains"]') as HTMLButtonElement).click(),
    );
    await flush();

    const originalSet = sync.area.set;
    const externalWriteStarted = deferred<void>();
    const releaseExternalWrite = deferred<void>();
    let writes = 0;
    sync.area.set = vi.fn(async (items) => {
      writes += 1;
      if (writes === 1) {
        externalWriteStarted.resolve();
        await releaseExternalWrite.promise;
      }
      await originalSet(items);
    });

    const externalAppend = appendUniqueSetting('whitelistedDomains', 'external.example');
    await externalWriteStarted.promise;
    expect(container.textContent).not.toContain('external.example');

    const input = container.querySelector('[data-testid="domains-input"]') as HTMLInputElement;
    act(() => {
      setInputValue(input, 'ui.example');
      (container.querySelector('[data-testid="domains-add"]') as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain('ui.example');

    await act(async () => {
      releaseExternalWrite.resolve();
      await externalAppend;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      const stored = sync.backing.get('mailshade.settings') as Settings;
      expect(stored.whitelistedDomains).toEqual([
        'visible.example',
        'external.example',
        'ui.example',
      ]);
      expect(container.textContent).toContain('external.example');
    });
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      {
        type: 'settings:list:mutate',
        field: 'whitelistedDomains',
        operation: 'add',
        value: 'ui.example',
      },
      expect.any(Function),
    );
  });

  it('preserves a concurrent external append when Senders removes from a stale render', async () => {
    setupChrome({ license: proLicense() });
    sync.backing.set('mailshade.settings', {
      ...DEFAULT_SETTINGS,
      whitelistedSenders: ['remove.example', 'keep.example'],
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();

    const originalSet = sync.area.set;
    const externalWriteStarted = deferred<void>();
    const releaseExternalWrite = deferred<void>();
    let writes = 0;
    sync.area.set = vi.fn(async (items) => {
      writes += 1;
      if (writes === 1) {
        externalWriteStarted.resolve();
        await releaseExternalWrite.promise;
      }
      await originalSet(items);
    });

    const externalAppend = appendUniqueSetting('whitelistedSenders', 'external.example');
    await externalWriteStarted.promise;
    expect(container.textContent).not.toContain('external.example');

    act(() =>
      (
        container.querySelector(
          '[data-testid="whitelist-remove-remove.example"]',
        ) as HTMLButtonElement
      ).click(),
    );
    await act(async () => {
      (
        document.body.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('remove.example');

    await act(async () => {
      releaseExternalWrite.resolve();
      await externalAppend;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      const stored = sync.backing.get('mailshade.settings') as Settings;
      expect(stored.whitelistedSenders).toEqual(['keep.example', 'external.example']);
      expect(container.textContent).toContain('external.example');
    });
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
      {
        type: 'settings:list:mutate',
        field: 'whitelistedSenders',
        operation: 'remove',
        value: 'remove.example',
      },
      expect.any(Function),
    );
  });

  it('rejects malformed domains and shows the error message', async () => {
    setupChrome({ license: proLicense() });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    const input = container.querySelector('[data-testid="whitelist-input"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(input, 'not a domain');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() =>
      (container.querySelector('[data-testid="whitelist-add"]') as HTMLButtonElement).click(),
    );
    await flush();
    expect(container.querySelector('[data-testid="whitelist-error"]')).not.toBeNull();
    // Storage not mutated.
    expect(sync.backing.get('mailshade.settings')).toBeUndefined();
  });

  it('reload-simulates: a remounted App reads back the persisted whitelist', async () => {
    setupChrome({ license: proLicense() });
    // Pre-seed as if a previous session added example.com.
    sync.area.set({
      'mailshade.settings': { ...DEFAULT_SETTINGS, whitelistedSenders: ['example.com'] },
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    const items = container.querySelectorAll('[data-testid="whitelist-item"]');
    expect(items.length).toBe(1);
    expect(items[0]!.textContent).toContain('example.com');
  });

  it('Privacy → clear all deletes stored data and restores the default UI state', async () => {
    setupChrome({ license: proLicense() });
    sync.area.set({
      'mailshade.settings': { ...DEFAULT_SETTINGS, whitelistedSenders: ['example.com'] },
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-privacy"]') as HTMLButtonElement).click(),
    );
    await flush();
    act(() =>
      (container.querySelector('[data-testid="wipe-data-btn"]') as HTMLButtonElement).click(),
    );
    await flush();
    // Phase 1 w4 — destructive actions must pass through ConfirmDialog.
    const dialog = document.body.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog, 'wipe should open a ConfirmDialog before mutating').not.toBeNull();
    act(() =>
      (
        document.body.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLButtonElement
      ).click(),
    );
    await flush();
    expect(sync.backing.has('mailshade.settings')).toBe(false);
  });

  it('does not overwrite a newer activation while clear-all locale work finishes', async () => {
    setupChrome({ license: proLicense() });
    const russianCatalog = deferred<Response>();
    const fetch = vi.fn(async (input: string) => {
      if (input.includes('/ru/')) return russianCatalog.promise;
      return { ok: true, status: 200, json: async () => enMessages } as Response;
    });
    vi.stubGlobal('fetch', fetch);
    const sendMessage = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    const baseImplementation = sendMessage.getMockImplementation()!;
    sendMessage.mockImplementation((message: unknown) => {
      if ((message as { type?: string }).type === 'data:clear-all') {
        sync.backing.clear();
        local.backing.clear();
        return Promise.resolve({
          ok: true,
          settings: { ...DEFAULT_SETTINGS, locale: 'ru' },
        });
      }
      return baseImplementation(message);
    });
    render(<App />);
    await flush();
    act(() =>
      (container.querySelector('[data-testid="nav-privacy"]') as HTMLButtonElement).click(),
    );
    act(() =>
      (container.querySelector('[data-testid="wipe-data-btn"]') as HTMLButtonElement).click(),
    );
    await act(async () => {
      (
        document.body.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLButtonElement
      ).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([input]) => input.includes('/ru/'))).toBe(true),
    );

    await act(async () => {
      for (const listener of runtimeListeners) {
        listener({ type: 'license:changed', license: proLicense() });
      }
      russianCatalog.resolve({
        ok: true,
        status: 200,
        json: async () => ruMessages,
      } as Response);
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() =>
      (container.querySelector('[data-testid="nav-senders"]') as HTMLButtonElement).click(),
    );
    await flush();
    expect(container.querySelector('[data-testid="whitelist-input"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="upsell-notice"]')).toBeNull();
  });

  it('Upgrade section renders 4 pricing cards (lazy-loaded)', async () => {
    setupChrome({ license: freeLicense() });
    // Eagerly resolve the lazy chunk via dynamic import before navigation
    // so Suspense never suspends synchronously in happy-dom.
    await import('../sections/Upgrade');
    render(<App />);
    await flush();
    await act(async () => {
      (container.querySelector('[data-testid="nav-upgrade"]') as HTMLButtonElement).click();
    });
    // Drive any remaining microtasks (Suspense → render of the lazy module).
    for (let i = 0; i < 50; i++) {
      if (container.querySelector('[data-testid="pricing-card-founders"]')) break;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
    expect(container.querySelector('[data-testid="pricing-card-founders"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pricing-card-lifetime"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pricing-card-annual"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pricing-card-monthly"]')).not.toBeNull();
  });

  it('Upgrade section resumes the same checkout only after the tab choice', async () => {
    setupChrome({ license: freeLicense() });
    const sendMessage = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMessage.mockImplementation((msg: unknown, cb?: (response: unknown) => void) => {
      const checkout = msg as { type?: string; resume?: object };
      if (checkout.type === 'billing:checkout') {
        cb?.(
          checkout.resume
            ? { ok: true }
            : { ok: true, checkoutId: 'original-session', tabStatus: 'choose', tabId: 17 },
        );
      }
    });
    await import('../sections/Upgrade');
    render(<App />);
    await flush();
    await act(async () => {
      (container.querySelector('[data-testid="nav-upgrade"]') as HTMLButtonElement).click();
    });
    for (let i = 0; i < 50; i++) {
      const cta = container.querySelector<HTMLButtonElement>('[data-testid="pricing-cta-annual"]');
      if (cta && !cta.disabled) break;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }

    await act(async () => {
      (container.querySelector('[data-testid="pricing-cta-annual"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });

    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'billing:checkout', plan: 'annual' },
      expect.any(Function),
    );
    expect(container.querySelector('[data-testid="checkout-tab-focus"]')).not.toBeNull();
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="checkout-tab-focus"]'),
    );
    expect(container.querySelector('[data-testid="pricing-cta-annual"]')).toBeNull();
    await act(async () => {
      (container.querySelector('[data-testid="checkout-tab-reopen"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'billing:checkout',
        plan: 'annual',
        resume: { checkoutId: 'original-session', tabId: 17, action: 'reopen' },
      },
      expect.any(Function),
    );
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="pricing-cta-annual"]'),
    );
  });

  it('Upgrade section shows Manage purchase instead of buy cards for Pro users', async () => {
    setupChrome({ license: proLicense() });
    (chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (msg: unknown, cb?: (response: unknown) => void) => {
        if ((msg as { type?: string }).type === 'license:get') {
          return Promise.resolve(proLicense());
        }
        if ((msg as { type?: string }).type === 'billing:portal') {
          cb?.({ ok: true, usedFallback: false });
        }
        return undefined;
      },
    );
    await import('../sections/Upgrade');
    render(<App />);
    await flush();
    await act(async () => {
      (container.querySelector('[data-testid="nav-upgrade"]') as HTMLButtonElement).click();
    });
    for (let i = 0; i < 50; i++) {
      if (container.querySelector('[data-testid="upgrade-active-panel"]')) break;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }

    expect(container.querySelector('[data-testid="upgrade-active-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pricing-card-founders"]')).toBeNull();
    expect(container.querySelector('[data-testid="license-key-input"]')).toBeNull();

    await act(async () => {
      (container.querySelector('[data-testid="billing-manage-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const status = container.querySelector('[data-testid="billing-portal-status"]');
    expect(status?.getAttribute('data-state')).toBe('opened');
  });
});
