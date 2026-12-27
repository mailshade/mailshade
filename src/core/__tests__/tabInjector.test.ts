import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_SCRIPT_DEFINITIONS } from '../contentScripts';
import { DEFAULT_SETTINGS } from '../settings';
import { CONTENT_HEALTH_READY_TYPE } from '../tabHealthProtocol';
import {
  _resetAttachedForTests,
  attachTabInjector,
  injectIntoOpenTabs,
  repairContentScriptInTab,
  teardownInactiveContentScripts,
  urlMatches,
} from '../tabInjector';
import type { ClientId } from '../types';

type TabUpdatedCallback = (
  tabId: number,
  change: chrome.tabs.TabChangeInfo,
  tab: chrome.tabs.Tab,
) => void | Promise<void>;

function makeTab(id: number, url: string): chrome.tabs.Tab {
  return {
    id,
    url,
    index: 0,
    pinned: false,
    highlighted: false,
    windowId: 1,
    active: true,
    incognito: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
  };
}

interface ChromeStubOptions {
  grantedOrigins?: string[];
  openTabsByUrl?: Record<string, number[]>;
  enabledClients?: Partial<Record<ClientId, boolean>>;
  initiallyReady?: number[];
  readyAfterReload?: boolean;
  probeResponse?: unknown;
  urlAfterReload?: string;
  emitReloadNavigation?: boolean;
  unknownPixelAction?: 'detect-only' | 'neutralize-high-confidence';
}

function stubChrome(options: ChromeStubOptions = {}) {
  const granted = new Set(options.grantedOrigins ?? []);
  const ready = new Set(options.initiallyReady ?? []);
  const sessionData = new Map<string, unknown>();
  const currentUrls = new Map<number, string>();
  for (const [pattern, ids] of Object.entries(options.openTabsByUrl ?? {})) {
    for (const id of ids) currentUrls.set(id, pattern.replace('*', 'mail/'));
  }

  const contains = vi.fn(async (request: { origins?: string[] }) =>
    (request.origins ?? []).every((origin) => granted.has(origin)),
  );
  const getAll = vi.fn(async () => ({ permissions: [], origins: [...granted] }));
  const listeners: TabUpdatedCallback[] = [];
  const onUpdated = {
    addListener: vi.fn((listener: TabUpdatedCallback) => listeners.push(listener)),
    removeListener: vi.fn((listener: TabUpdatedCallback) => {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    }),
  };
  const query = vi.fn(async (filter: { url?: string | string[] }) => {
    if (!filter.url) return [...currentUrls].map(([id, url]) => makeTab(id, url));
    const patterns = Array.isArray(filter.url) ? filter.url : [filter.url];
    const ids = new Set<number>();
    for (const pattern of patterns) {
      for (const id of options.openTabsByUrl?.[pattern] ?? []) ids.add(id);
    }
    return [...ids].map((id) => makeTab(id, currentUrls.get(id) ?? 'https://example.com/'));
  });
  const get = vi.fn(async (tabId: number) =>
    makeTab(tabId, currentUrls.get(tabId) ?? 'https://example.com/'),
  );
  const reload = vi.fn(async (tabId: number) => {
    const before = makeTab(tabId, currentUrls.get(tabId) ?? 'https://example.com/');
    if (options.emitReloadNavigation !== false) {
      await Promise.all(
        listeners.map((listener) => listener(tabId, { status: 'loading' }, before)),
      );
    }
    if (options.urlAfterReload) currentUrls.set(tabId, options.urlAfterReload);
    if (options.readyAfterReload) ready.add(tabId);
    if (options.emitReloadNavigation !== false) {
      const after = makeTab(tabId, currentUrls.get(tabId) ?? 'https://example.com/');
      await Promise.all(
        listeners.map((listener) => listener(tabId, { status: 'complete' }, after)),
      );
    }
  });
  const sendMessage = vi.fn(async (tabId: number, message: unknown) => {
    const candidate = message as { type?: unknown; runtimeId?: unknown } | null;
    if (candidate?.type !== 'content:health-probe') return undefined;
    if (options.probeResponse !== undefined) return options.probeResponse;
    if (!ready.has(tabId)) throw new Error('Receiving end does not exist');
    return { type: CONTENT_HEALTH_READY_TYPE, runtimeId: candidate.runtimeId };
  });
  const storageGet = vi.fn(async (key: string) => ({
    [key]: {
      ...DEFAULT_SETTINGS,
      unknownPixelAction: options.unknownPixelAction ?? DEFAULT_SETTINGS.unknownPixelAction,
      clients: {
        ...DEFAULT_SETTINGS.clients,
        ...Object.fromEntries(
          CONTENT_SCRIPT_DEFINITIONS.map((definition) => [
            definition.client,
            definition.matches.every((origin) => granted.has(origin)),
          ]),
        ),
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
    currentUrls,
    get,
    getAll,
    onUpdated,
    query,
    ready,
    reload,
    sendMessage,
    sessionData,
    sessionGet,
    sessionRemove,
    sessionSet,
    storageGet,
    async fireTabUpdated(tabId: number, change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) {
      await Promise.all(listeners.map((listener) => listener(tabId, change, tab)));
    },
  };
}

beforeEach(() => _resetAttachedForTests());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  _resetAttachedForTests();
});

describe('urlMatches', () => {
  it('matches fragments and the supported mail hosts without widening origins', () => {
    expect(
      urlMatches('https://mail.google.com/mail/u/0/#inbox', ['https://mail.google.com/*']),
    ).toBe(true);
    expect(urlMatches('https://accounts.google.com/', ['https://mail.google.com/*'])).toBe(false);
    expect(
      urlMatches('https://outlook.live.com/mail/', [
        'https://mail.google.com/*',
        'https://outlook.live.com/*',
      ]),
    ).toBe(true);
    expect(urlMatches('https://mail.proton.me/u/0/inbox', ['https://mail.proton.me/*'])).toBe(true);
    expect(urlMatches('https://mail.google.com/mail/', [])).toBe(false);
  });
});

describe('attachTabInjector', () => {
  it('leaves an already-early runtime untouched', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [42] },
      initiallyReady: [42],
    });
    attachTabInjector();
    attachTabInjector();
    expect(stub.onUpdated.addListener).toHaveBeenCalledTimes(1);

    await stub.fireTabUpdated(
      42,
      { status: 'complete' },
      makeTab(42, 'https://mail.google.com/mail/u/0/#inbox'),
    );

    expect(stub.sendMessage).toHaveBeenCalledWith(
      42,
      { type: 'content:health-probe', runtimeId: 'mailshade-content-gmail' },
      { frameId: 0 },
    );
    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('probes both the base and active opt-in runtime after navigation', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [42] },
      initiallyReady: [42],
      unknownPixelAction: 'neutralize-high-confidence',
    });
    attachTabInjector();

    await stub.fireTabUpdated(
      42,
      { status: 'complete' },
      makeTab(42, 'https://mail.google.com/mail/u/0/#inbox'),
    );

    expect(stub.sendMessage).toHaveBeenCalledWith(
      42,
      { type: 'content:health-probe', runtimeId: 'mailshade-content-gmail' },
      { frameId: 0 },
    );
    expect(stub.sendMessage).toHaveBeenCalledWith(
      42,
      { type: 'content:health-probe', runtimeId: 'mailshade-unknown-pixel-gmail' },
      { frameId: 0 },
    );
    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('reloads a missing runtime once and never late-executes a bundle', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [42] },
    });
    attachTabInjector();
    const completed = makeTab(42, 'https://mail.google.com/mail/u/0/#inbox');

    await stub.fireTabUpdated(42, { status: 'complete' }, completed);
    await stub.fireTabUpdated(42, { status: 'complete' }, completed);

    expect(stub.reload).toHaveBeenCalledTimes(1);
    expect(stub.reload).toHaveBeenCalledWith(42);
    expect((chrome as unknown as { scripting?: unknown }).scripting).toBeUndefined();
  });

  it('can attach later when Chrome was unavailable on the first call', () => {
    vi.stubGlobal('chrome', undefined);
    attachTabInjector();
    vi.unstubAllGlobals();
    const stub = stubChrome();
    attachTabInjector();
    expect(stub.onUpdated.addListener).toHaveBeenCalledTimes(1);
  });

  it('skips incomplete, unmatched, permissionless, and URL-less updates', async () => {
    const stub = stubChrome();
    attachTabInjector();
    await stub.fireTabUpdated(1, { status: 'loading' }, makeTab(1, 'https://mail.google.com/'));
    await stub.fireTabUpdated(2, { status: 'complete' }, makeTab(2, 'https://example.com/'));
    await stub.fireTabUpdated(3, { status: 'complete' }, makeTab(3, 'https://mail.google.com/'));
    const withoutUrl = makeTab(4, '');
    withoutUrl.url = undefined;
    await stub.fireTabUpdated(4, { status: 'complete' }, withoutUrl);
    expect(stub.reload).not.toHaveBeenCalled();
  });
});

describe('injectIntoOpenTabs', () => {
  it('reloads each already-open missing runtime after the host is registered', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10, 11] },
    });

    await injectIntoOpenTabs();

    expect(stub.reload).toHaveBeenCalledTimes(2);
    expect(stub.reload).toHaveBeenCalledWith(10);
    expect(stub.reload).toHaveBeenCalledWith(11);
  });

  it('does not reload an already-ready document or duplicate a pending reload', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10, 11] },
      initiallyReady: [10],
    });

    await injectIntoOpenTabs();
    await injectIntoOpenTabs();

    expect(stub.reload).toHaveBeenCalledTimes(1);
    expect(stub.reload).toHaveBeenCalledWith(11);
  });

  it('persists the reload guard across a simulated service-worker restart', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.currentUrls.set(10, 'https://mail.google.com/mail/u/0/#inbox');

    await injectIntoOpenTabs();
    _resetAttachedForTests();
    await injectIntoOpenTabs();

    expect(stub.reload).toHaveBeenCalledOnce();
    expect(stub.sessionData.size).toBe(1);
  });

  it('serializes concurrent repairs across hash-route changes', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.currentUrls.set(10, 'https://mail.google.com/mail/u/0/#inbox');
    let releaseRead: ((value: Record<string, unknown>) => void) | undefined;
    stub.sessionGet.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          releaseRead = resolve;
        }),
    );

    const first = injectIntoOpenTabs();
    await vi.waitFor(() => expect(stub.sessionGet).toHaveBeenCalledOnce());
    stub.currentUrls.set(10, 'https://mail.google.com/mail/u/0/#sent');
    const second = injectIntoOpenTabs();
    releaseRead?.({});
    await Promise.all([first, second]);

    expect(stub.reload).toHaveBeenCalledOnce();
  });

  it('revalidates permission after a failed probe before reloading', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.contains.mockResolvedValueOnce(true).mockResolvedValue(false);

    await injectIntoOpenTabs();

    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('re-reads live settings after a failed probe instead of trusting the caller snapshot', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.storageGet.mockImplementation(async (key: string) => ({
      [key]: {
        ...DEFAULT_SETTINGS,
        clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
      },
    }));

    await injectIntoOpenTabs({
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
    });

    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('revalidates a revoked grant after persisting the reload guard', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.sessionSet.mockImplementation(async () => {
      stub.contains.mockResolvedValue(false);
    });

    await injectIntoOpenTabs();

    expect(stub.reload).not.toHaveBeenCalled();
    expect(stub.sessionRemove).toHaveBeenCalled();
  });

  it('revalidates authorization after the final tab read before reloading', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    let granted = true;
    let getCalls = 0;
    stub.contains.mockImplementation(async () => granted);
    stub.get.mockImplementation(async (tabId: number) => {
      getCalls += 1;
      if (getCalls === 3) granted = false;
      return makeTab(tabId, 'https://mail.google.com/mail/u/0/#inbox');
    });

    await injectIntoOpenTabs();

    expect(stub.reload).not.toHaveBeenCalled();
    expect(stub.sessionRemove).toHaveBeenCalled();
  });

  it('fails closed when the durable reload guard cannot be written', async () => {
    const rejected = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    rejected.sessionSet.mockRejectedValue(new Error('session storage unavailable'));

    await injectIntoOpenTabs();
    _resetAttachedForTests();
    await injectIntoOpenTabs();
    expect(rejected.reload).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    _resetAttachedForTests();
    const missing = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [11] },
    });
    delete (chrome.storage as { session?: chrome.storage.StorageArea }).session;

    await injectIntoOpenTabs();
    expect(missing.reload).not.toHaveBeenCalled();
  });

  it('fails closed when the durable reload guard cannot be read', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.sessionGet.mockRejectedValue(new Error('session storage read unavailable'));

    await injectIntoOpenTabs();
    _resetAttachedForTests();
    await injectIntoOpenTabs();

    expect(stub.sessionSet).not.toHaveBeenCalled();
    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('skips permissionless/disabled hosts and no-ops without tab APIs', async () => {
    const permissionless = stubChrome({
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    await injectIntoOpenTabs();
    expect(permissionless.reload).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    const disabled = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      enabledClients: { gmail: false },
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    await injectIntoOpenTabs();
    expect(disabled.reload).not.toHaveBeenCalled();

    vi.stubGlobal('chrome', undefined);
    await expect(injectIntoOpenTabs()).resolves.toBeUndefined();
  });

  it.each([
    ['discarded', { discarded: true }],
    ['loading', { status: 'loading' as const }],
  ])('does not wake or restart a %s inbox tab', async (_label, tabState) => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    stub.get.mockResolvedValue({
      ...makeTab(10, 'https://mail.google.com/mail/u/0/#inbox'),
      ...tabState,
    });

    await injectIntoOpenTabs();

    expect(stub.sendMessage).not.toHaveBeenCalled();
    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('checks the latest tab URL only after the final live authorization check', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    const gmail = makeTab(10, 'https://mail.google.com/mail/u/0/#inbox');
    stub.get
      .mockResolvedValueOnce(gmail)
      .mockResolvedValueOnce(gmail)
      .mockResolvedValue(makeTab(10, 'https://example.com/private'));

    await injectIntoOpenTabs();

    expect(stub.reload).not.toHaveBeenCalled();
    expect(stub.sessionRemove).toHaveBeenCalled();
  });

  it('broadcasts teardown without reloading disabled runtimes', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    const settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
    };

    await teardownInactiveContentScripts(settings);

    expect(stub.sendMessage).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        type: 'content:teardown',
        runtimeIds: expect.arrayContaining(['mailshade-content-gmail']),
      }),
    );
    expect(stub.reload).not.toHaveBeenCalled();
  });

  it('clears a pending reload guard when the client is disabled', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [10] },
    });
    await injectIntoOpenTabs();
    expect(stub.sessionData.size).toBe(1);

    await teardownInactiveContentScripts({
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: false },
    });
    expect(stub.sessionData.size).toBe(0);

    _resetAttachedForTests();
    await injectIntoOpenTabs();
    expect(stub.reload).toHaveBeenCalledTimes(2);
  });
});

describe('repairContentScriptInTab', () => {
  const gmail = CONTENT_SCRIPT_DEFINITIONS.find((definition) => definition.client === 'gmail')!;

  it('reloads once and requires the new document runtime acknowledgement', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
      readyAfterReload: true,
    });

    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(true);
    expect(stub.getAll).toHaveBeenCalledOnce();
    expect(stub.reload).toHaveBeenCalledOnce();
    expect(stub.sendMessage).toHaveBeenCalledWith(
      18,
      { type: 'content:health-probe', runtimeId: 'mailshade-content-gmail' },
      { frameId: 0 },
    );
  });

  it('does not claim repair when the post-reload acknowledgement is malformed', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
      probeResponse: { type: CONTENT_HEALTH_READY_TYPE, runtimeId: 'wrong-runtime' },
    });

    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(false);
    expect(stub.reload).toHaveBeenCalledOnce();
  });

  it('does not claim repair when reload navigates to another URL', async () => {
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
      readyAfterReload: true,
      urlAfterReload: 'https://evil.example/',
    });

    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(false);
    expect(stub.reload).toHaveBeenCalledOnce();
    expect(stub.sendMessage).not.toHaveBeenCalled();
  });

  it('does not accept a stale runtime ACK without a new navigation generation', async () => {
    vi.useFakeTimers();
    stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
      readyAfterReload: true,
      emitReloadNavigation: false,
    });

    const repair = repairContentScriptInTab(18, gmail);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(repair).resolves.toBe(false);
  });

  it('ignores a same-URL navigation that completes before Mailshade requests reload', async () => {
    vi.useFakeTimers();
    const stub = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
      readyAfterReload: true,
      emitReloadNavigation: false,
    });
    let releaseRead: ((value: Record<string, unknown>) => void) | undefined;
    stub.sessionGet.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          releaseRead = resolve;
        }),
    );

    const repair = repairContentScriptInTab(18, gmail);
    await vi.advanceTimersByTimeAsync(0);
    expect(stub.sessionGet).toHaveBeenCalledOnce();
    const tab = makeTab(18, 'https://mail.google.com/mail/u/0/#inbox');
    await stub.fireTabUpdated(18, { status: 'loading' }, tab);
    await stub.fireTabUpdated(18, { status: 'complete' }, tab);
    releaseRead?.({});
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(repair).resolves.toBe(false);
    expect(stub.reload).toHaveBeenCalledOnce();
  });

  it('fails closed for invalid ids, revoked grants, disabled clients, and wrong hosts', async () => {
    const noGrant = stubChrome({
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
    });
    noGrant.contains.mockResolvedValue(true);
    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(false);
    expect(noGrant.reload).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    const disabled = stubChrome({
      grantedOrigins: ['https://mail.google.com/*'],
      enabledClients: { gmail: false },
      openTabsByUrl: { 'https://mail.google.com/*': [18] },
    });
    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(false);
    expect(disabled.reload).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    const wrongHost = stubChrome({ grantedOrigins: ['https://mail.google.com/*'] });
    await expect(repairContentScriptInTab(18, gmail)).resolves.toBe(false);
    expect(wrongHost.reload).not.toHaveBeenCalled();
    await expect(repairContentScriptInTab(-1, gmail)).resolves.toBe(false);
  });
});
