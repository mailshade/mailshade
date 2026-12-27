import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../settings';
import { definitionForSupportedUrl, getActiveTabHealth } from '../tabHealth';
import { CONTENT_HEALTH_READY_TYPE, isActiveTabHealth } from '../tabHealthProtocol';
import { _resetAttachedForTests } from '../tabInjector';
import type { ClientId } from '../types';

const GMAIL_URL = 'https://mail.google.com/mail/u/0/#inbox';
const GMAIL_RUNTIME_ID = 'mailshade-content-gmail';

function makeTab(id: number, url: string, title = 'private inbox title'): chrome.tabs.Tab {
  return {
    id,
    url,
    title,
    index: 0,
    pinned: false,
    highlighted: false,
    windowId: 1,
    active: true,
    incognito: false,
    selected: true,
    discarded: false,
    status: 'complete',
    autoDiscardable: true,
    groupId: -1,
  };
}

interface ChromeStubOptions {
  activeUrl?: string;
  activeTab?: chrome.tabs.Tab;
  enabledClients?: Partial<Record<ClientId, boolean>>;
  granted?: boolean;
  initiallyReady?: boolean;
  repairMakesReady?: boolean;
  currentUrls?: string[];
  tabStatesByGetCall?: Record<number, Partial<chrome.tabs.Tab>>;
  urlAfterReload?: string;
  probeResponse?: unknown;
}

function stubChrome(options: ChromeStubOptions = {}) {
  let ready = options.initiallyReady ?? true;
  let currentUrlIndex = 0;
  let urlAfterReload: string | undefined;
  const sessionData = new Map<string, unknown>();
  const updatedListeners: Array<
    (tabId: number, change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void | Promise<void>
  > = [];
  const activeTab =
    options.activeTab ??
    makeTab(42, options.activeUrl === undefined ? GMAIL_URL : options.activeUrl);
  const query = vi.fn(async () => [activeTab]);
  const get = vi.fn(async (tabId: number) => {
    const callNumber = currentUrlIndex + 1;
    if (urlAfterReload !== undefined) {
      currentUrlIndex += 1;
      return {
        ...makeTab(tabId, urlAfterReload),
        ...(options.tabStatesByGetCall?.[callNumber] ?? {}),
      };
    }
    const urls = options.currentUrls ?? [activeTab.url ?? ''];
    const url = urls[Math.min(currentUrlIndex, urls.length - 1)] ?? '';
    currentUrlIndex += 1;
    return {
      ...makeTab(tabId, url),
      ...(options.tabStatesByGetCall?.[callNumber] ?? {}),
    };
  });
  const contains = vi.fn(async () => options.granted ?? true);
  const getAll = vi.fn(async () => ({
    permissions: [],
    origins: (options.granted ?? true) ? ['https://mail.google.com/*'] : [],
  }));
  const onUpdated = {
    addListener: vi.fn((listener: (typeof updatedListeners)[number]) => {
      updatedListeners.push(listener);
    }),
    removeListener: vi.fn((listener: (typeof updatedListeners)[number]) => {
      const index = updatedListeners.indexOf(listener);
      if (index >= 0) updatedListeners.splice(index, 1);
    }),
  };
  const reload = vi.fn(async (tabId: number) => {
    const beforeUrl =
      options.currentUrls?.[Math.max(0, currentUrlIndex - 1)] ?? activeTab.url ?? GMAIL_URL;
    await Promise.all(
      updatedListeners.map((listener) =>
        listener(tabId, { status: 'loading' }, makeTab(tabId, beforeUrl)),
      ),
    );
    if (options.repairMakesReady) ready = true;
    urlAfterReload = options.urlAfterReload;
    const afterUrl = urlAfterReload ?? beforeUrl;
    await Promise.all(
      updatedListeners.map((listener) =>
        listener(tabId, { status: 'complete' }, makeTab(tabId, afterUrl)),
      ),
    );
  });
  const sendMessage = vi.fn(async (_tabId: number, message: unknown) => {
    if (options.probeResponse !== undefined) return options.probeResponse;
    const runtimeId = (message as { runtimeId?: unknown } | null)?.runtimeId;
    return ready
      ? { type: CONTENT_HEALTH_READY_TYPE, runtimeId }
      : Promise.reject(new Error('Receiving end does not exist'));
  });
  const storageGet = vi.fn(async () => ({
    [SETTINGS_STORAGE_KEY]: {
      ...DEFAULT_SETTINGS,
      clients: {
        ...DEFAULT_SETTINGS.clients,
        gmail: true,
        ...(options.enabledClients ?? {}),
      },
    },
  }));
  const sessionGet = vi.fn(async (key: string) =>
    sessionData.has(key) ? { [key]: sessionData.get(key) } : {},
  );
  const sessionSet = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) sessionData.set(key, value);
  });
  const sessionRemove = vi.fn(async (key: string) => {
    sessionData.delete(key);
  });

  vi.stubGlobal('chrome', {
    permissions: { contains, getAll },
    storage: {
      sync: { get: storageGet },
      session: { get: sessionGet, set: sessionSet, remove: sessionRemove },
    },
    tabs: { onUpdated, query, get, reload, sendMessage },
  });

  return {
    contains,
    get,
    getAll,
    onUpdated,
    query,
    reload,
    sendMessage,
    sessionGet,
    sessionRemove,
    sessionSet,
    storageGet,
  };
}

beforeEach(() => _resetAttachedForTests());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  _resetAttachedForTests();
});

describe('isActiveTabHealth', () => {
  it('accepts only the fixed sanitized response contract', () => {
    expect(isActiveTabHealth({ state: 'ready', client: 'gmail' })).toBe(true);
    expect(isActiveTabHealth({ state: 'unavailable' })).toBe(true);
    expect(isActiveTabHealth({ state: 'unsupported' })).toBe(true);
    expect(isActiveTabHealth({ state: 'ready', client: 'gmail', url: GMAIL_URL })).toBe(false);
    expect(isActiveTabHealth({ state: 'ready', client: 'unknown' })).toBe(false);
    expect(isActiveTabHealth({ state: 'unsupported', client: 'gmail' })).toBe(false);
  });
});

describe('definitionForSupportedUrl', () => {
  it('recognizes each supported exact HTTPS host', () => {
    expect(definitionForSupportedUrl(GMAIL_URL)?.client).toBe('gmail');
    expect(definitionForSupportedUrl('https://outlook.live.com/mail/')?.client).toBe('outlook');
    expect(definitionForSupportedUrl('https://outlook.office.com/mail/')?.client).toBe('office365');
    expect(definitionForSupportedUrl('https://outlook.office365.com/mail/')?.client).toBe(
      'office365',
    );
    expect(definitionForSupportedUrl('https://mail.yahoo.com/d/folders/1')?.client).toBe('yahoo');
    expect(definitionForSupportedUrl('https://mail.proton.me/u/0/inbox')?.client).toBe(
      'protonmail',
    );
  });

  it('rejects lookalikes, credentials, ports, non-HTTPS URLs, and malformed input', () => {
    for (const value of [
      'https://mail.google.com.evil.example/mail/',
      'https://mail.google.com@evil.example/mail/',
      'https://user:pass@mail.google.com/mail/',
      'https://mail.google.com:8443/mail/',
      'http://mail.google.com/mail/',
      'not a URL',
    ]) {
      expect(definitionForSupportedUrl(value), value).toBeUndefined();
    }
  });
});

describe('getActiveTabHealth', () => {
  it('returns a sanitized unsupported result without reading settings or permissions', async () => {
    const chromeStub = stubChrome({ activeUrl: 'https://example.com/private?secret=yes' });
    const result = await getActiveTabHealth();

    expect(result).toEqual({ state: 'unsupported' });
    expect(chromeStub.storageGet).not.toHaveBeenCalled();
    expect(chromeStub.getAll).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('example.com');
    expect(JSON.stringify(result)).not.toContain('private inbox title');
  });

  it('reports disabled before checking the persistent host grant', async () => {
    const chromeStub = stubChrome({ enabledClients: { gmail: false } });

    await expect(getActiveTabHealth()).resolves.toEqual({ state: 'disabled', client: 'gmail' });
    expect(chromeStub.getAll).not.toHaveBeenCalled();
    expect(chromeStub.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a missing persistent grant without probing or reloading', async () => {
    const chromeStub = stubChrome({ granted: false });
    // Model activeTab's temporary capability independently: it must never be
    // accepted as the user's stored optional webmail consent.
    chromeStub.contains.mockResolvedValue(true);

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'permission-required',
      client: 'gmail',
    });
    expect(chromeStub.sendMessage).not.toHaveBeenCalled();
    expect(chromeStub.reload).not.toHaveBeenCalled();
  });

  it('accepts only the exact top-frame runtime acknowledgement', async () => {
    const chromeStub = stubChrome({ initiallyReady: true });

    await expect(getActiveTabHealth()).resolves.toEqual({ state: 'ready', client: 'gmail' });
    expect(chromeStub.sendMessage).toHaveBeenCalledWith(
      42,
      { type: 'content:health-probe', runtimeId: GMAIL_RUNTIME_ID },
      { frameId: 0 },
    );
    expect(chromeStub.reload).not.toHaveBeenCalled();
  });

  it('does not return ready after the probed tab navigates away', async () => {
    const chromeStub = stubChrome({
      initiallyReady: true,
      currentUrls: ['https://evil.example/'],
    });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(1);
    expect(chromeStub.reload).not.toHaveBeenCalled();
  });

  it.each([
    ['loading', { status: 'loading' as const }],
    ['discarded', { discarded: true }],
  ])('does not accept a ready ACK from a %s document', async (_label, state) => {
    const chromeStub = stubChrome({ initiallyReady: true, tabStatesByGetCall: { 1: state } });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.reload).not.toHaveBeenCalled();
  });

  it('does not return ready after the client is disabled during the probe', async () => {
    const chromeStub = stubChrome({ initiallyReady: true });
    chromeStub.storageGet
      .mockResolvedValueOnce({
        [SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_SETTINGS,
          clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
        },
      })
      .mockResolvedValue({
        [SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_SETTINGS,
          clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
        },
      });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.storageGet).toHaveBeenCalledTimes(2);
    expect(chromeStub.reload).not.toHaveBeenCalled();
  });

  it('performs one guarded repair and re-probes before returning repaired', async () => {
    const chromeStub = stubChrome({ initiallyReady: false, repairMakesReady: true });

    await expect(getActiveTabHealth()).resolves.toEqual({ state: 'repaired', client: 'gmail' });
    expect(chromeStub.get).toHaveBeenCalledTimes(5);
    expect(chromeStub.reload).toHaveBeenCalledTimes(1);
    expect(chromeStub.reload).toHaveBeenCalledWith(42);
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['loading', { status: 'loading' as const }],
    ['discarded', { discarded: true }],
  ])('does not report repaired when the final document is %s', async (_label, state) => {
    const chromeStub = stubChrome({
      initiallyReady: false,
      repairMakesReady: true,
      tabStatesByGetCall: { 5: state },
    });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.reload).toHaveBeenCalledOnce();
  });

  it('re-reads settings and aborts when the client is disabled during the failed probe', async () => {
    const chromeStub = stubChrome({ initiallyReady: false });
    chromeStub.storageGet
      .mockResolvedValueOnce({
        [SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_SETTINGS,
          clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
        },
      })
      .mockResolvedValue({
        [SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_SETTINGS,
          clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
        },
      });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.storageGet).toHaveBeenCalledTimes(2);
    expect(chromeStub.reload).not.toHaveBeenCalled();
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('rejects a mismatched acknowledgement and returns no browser details', async () => {
    const chromeStub = stubChrome({
      probeResponse: { type: CONTENT_HEALTH_READY_TYPE, runtimeId: 'wrong-runtime' },
    });

    const result = await getActiveTabHealth();
    expect(result).toEqual({ state: 'unavailable', client: 'gmail' });
    expect(chromeStub.reload).toHaveBeenCalledTimes(1);
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(2);
    expect(Object.keys(result).sort()).toEqual(['client', 'state']);
  });

  it('aborts repair if the tab navigates away before reload', async () => {
    const chromeStub = stubChrome({
      initiallyReady: false,
      currentUrls: ['https://evil.example/'],
    });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.reload).not.toHaveBeenCalled();
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('does not claim success when navigation races the reload', async () => {
    const chromeStub = stubChrome({
      initiallyReady: false,
      repairMakesReady: true,
      urlAfterReload: 'https://evil.example/',
    });

    await expect(getActiveTabHealth()).resolves.toEqual({
      state: 'unavailable',
      client: 'gmail',
    });
    expect(chromeStub.reload).toHaveBeenCalledTimes(1);
    expect(chromeStub.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('fails closed when browser APIs are unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    await expect(getActiveTabHealth()).resolves.toEqual({ state: 'unavailable' });
  });
});
