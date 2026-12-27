/**
 * Vitest specs for src/core/contextMenus.ts.
 *
 * Stubs chrome.contextMenus + chrome.tabs + chrome.storage.sync and asserts:
 *   - registerContextMenus is idempotent (removeAll fires then create×2)
 *   - emailDomainFromMailto extracts the domain
 *   - handleContextMenuClick routes block vs whitelist into the correct
 *     Settings field
 *   - content-script fallback fires when linkUrl is absent
 *   - unknown menuItemId → no-op
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTEXT_MENU_DOCUMENT_PATTERNS,
  MENU_ID_BLOCK,
  MENU_ID_WHITELIST,
  attachContextMenuListener,
  detectClientFromUrl,
  emailDomainFromMailto,
  handleContextMenuClick,
  registerContextMenus,
  type ContextMenuTaskRunner,
} from '../contextMenus';
import { DEFAULT_SETTINGS } from '../settings';

interface FakeStorage {
  get: (keys: string | string[] | object | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

function makeFakeStorage(): { area: FakeStorage; backing: Map<string, unknown> } {
  const backing = new Map<string, unknown>();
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

interface ContextMenusStub {
  create: ReturnType<typeof vi.fn>;
  removeAll: ReturnType<typeof vi.fn>;
  onClicked: {
    addListener: ReturnType<typeof vi.fn>;
    listeners: Array<(info: unknown, tab?: unknown) => void>;
  };
}

function makeContextMenusStub(): ContextMenusStub {
  const listeners: Array<(info: unknown, tab?: unknown) => void> = [];
  return {
    create: vi.fn(),
    removeAll: vi.fn((cb?: () => void) => {
      if (typeof cb === 'function') cb();
    }),
    onClicked: {
      addListener: vi.fn((fn) => {
        listeners.push(fn);
      }),
      listeners,
    },
  };
}

let sync: ReturnType<typeof makeFakeStorage>;
let local: ReturnType<typeof makeFakeStorage>;
let menus: ContextMenusStub;
let tabsSendMessage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sync = makeFakeStorage();
  local = makeFakeStorage();
  local.backing.set('mailshade.license', {
    installedAt: Date.now(),
    trialEndsAt: Date.now() + 24 * 60 * 60 * 1000,
    trialMinDaysSeen: 1,
  });
  menus = makeContextMenusStub();
  tabsSendMessage = vi.fn();
  vi.stubGlobal('chrome', {
    storage: { sync: sync.area, local: local.area },
    contextMenus: menus,
    tabs: { sendMessage: tabsSendMessage },
    i18n: { getMessage: (k: string) => `[${k}]` },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('emailDomainFromMailto', () => {
  it('extracts the domain from a plain mailto: link', () => {
    expect(emailDomainFromMailto('mailto:alice@example.com')).toBe('example.com');
  });

  it('strips the ?subject= query suffix', () => {
    expect(emailDomainFromMailto('mailto:alice@news.example.com?subject=hi')).toBe(
      'news.example.com',
    );
  });

  it('is case-insensitive on the scheme and lowercases the host', () => {
    expect(emailDomainFromMailto('MailTo:Bob@FOO.Example.COM')).toBe('foo.example.com');
  });

  it('returns undefined for an https URL', () => {
    expect(emailDomainFromMailto('https://example.com/path')).toBeUndefined();
  });

  it('returns undefined when the local-part has no @', () => {
    expect(emailDomainFromMailto('mailto:notanemail')).toBeUndefined();
  });

  it('returns undefined for empty / null inputs', () => {
    expect(emailDomainFromMailto(undefined)).toBeUndefined();
    expect(emailDomainFromMailto('')).toBeUndefined();
  });
});

describe('registerContextMenus', () => {
  it('removes all then creates the block + whitelist entries', async () => {
    await registerContextMenus();
    expect(menus.removeAll).toHaveBeenCalledTimes(1);
    expect(menus.create).toHaveBeenCalledTimes(2);
    const calls = menus.create.mock.calls.map((c) => c[0] as chrome.contextMenus.CreateProperties);
    const ids = calls.map((c) => c.id);
    expect(ids).toContain(MENU_ID_BLOCK);
    expect(ids).toContain(MENU_ID_WHITELIST);
    for (const props of calls) {
      expect(props.contexts).toContain('link');
      expect(props.contexts).toContain('page');
      expect(props.documentUrlPatterns).toEqual([...CONTEXT_MENU_DOCUMENT_PATTERNS]);
      expect(props.documentUrlPatterns).not.toContain('<all_urls>');
      expect(typeof props.title).toBe('string');
      expect(props.title!.length).toBeGreaterThan(0);
    }
  });

  it('coalesces concurrent refreshes and remains idempotent sequentially', async () => {
    await Promise.all([registerContextMenus(), registerContextMenus()]);
    expect(menus.removeAll).toHaveBeenCalledTimes(1);
    expect(menus.create).toHaveBeenCalledTimes(2);

    await registerContextMenus();
    expect(menus.removeAll).toHaveBeenCalledTimes(2);
    expect(menus.create).toHaveBeenCalledTimes(4);
  });

  it('is a no-op when chrome.contextMenus is missing', async () => {
    vi.stubGlobal('chrome', { storage: { sync: sync.area } });
    await expect(registerContextMenus()).resolves.toBeUndefined();
  });

  it('uses the active i18n translator for titles', async () => {
    await registerContextMenus();
    const calls = menus.create.mock.calls.map((c) => c[0] as chrome.contextMenus.CreateProperties);
    const blockTitle = calls.find((c) => c.id === MENU_ID_BLOCK)?.title;
    expect(blockTitle).toBe('[contextmenu_block_sender]');
  });
});

describe('attachContextMenuListener', () => {
  it('subscribes a single listener on chrome.contextMenus.onClicked', () => {
    attachContextMenuListener();
    expect(menus.onClicked.addListener).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when chrome.contextMenus is missing', () => {
    vi.stubGlobal('chrome', {});
    expect(() => attachContextMenuListener()).not.toThrow();
  });
});

describe('handleContextMenuClick', () => {
  it('does not seed a trial or mutate sender lists when no license state exists', async () => {
    local.backing.clear();

    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK, linkUrl: 'mailto:foo@news.example.com' },
      { id: 7 },
    );

    expect(result).toBeUndefined();
    expect(local.backing.has('mailshade.license')).toBe(false);
    expect(sync.backing.has('mailshade.settings')).toBe(false);
  });

  it('routes a block click via linkUrl into settings.blockedSenders', async () => {
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK, linkUrl: 'mailto:foo@news.example.com' },
      { id: 7 },
    );
    expect(result).toBe('news.example.com');
    const stored = sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS;
    expect(stored.blockedSenders).toContain('news.example.com');
    expect(stored.whitelistedSenders).toEqual([]);
  });

  it('routes a whitelist click via linkUrl into settings.whitelistedSenders', async () => {
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_WHITELIST, linkUrl: 'mailto:contact@partner.io' },
      { id: 4 },
    );
    expect(result).toBe('partner.io');
    const stored = sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS;
    expect(stored.whitelistedSenders).toContain('partner.io');
    expect(stored.blockedSenders).toEqual([]);
  });

  it('falls back to the content script when linkUrl is absent', async () => {
    tabsSendMessage.mockResolvedValueOnce({ ok: true, emailDomain: 'analytics.io' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK },
      { id: 99, url: 'https://mail.google.com/' },
    );
    expect(tabsSendMessage).toHaveBeenCalledWith(99, {
      type: 'content:resolveSenderAtElement',
    });
    expect(result).toBe('analytics.io');
    const stored = sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS;
    expect(stored.blockedSenders).toContain('analytics.io');
  });

  it('targets the exact iframe where the context menu was opened', async () => {
    tabsSendMessage.mockResolvedValueOnce({ ok: true, emailDomain: 'iframe.example' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK, frameId: 17 },
      { id: 99, url: 'https://outlook.office.com/' },
    );
    expect(tabsSendMessage).toHaveBeenCalledWith(
      99,
      { type: 'content:resolveSenderAtElement' },
      { frameId: 17 },
    );
    expect(result).toBe('iframe.example');
  });

  it('lowercases / trims a content-script-resolved domain before storing it', async () => {
    tabsSendMessage.mockResolvedValueOnce({ ok: true, emailDomain: '  MixedCase.IO  ' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_WHITELIST },
      { id: 5, url: 'https://mail.google.com/' },
    );
    expect(result).toBe('mixedcase.io');
    const stored = sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS;
    expect(stored.whitelistedSenders).toContain('mixedcase.io');
  });

  it('returns undefined when both linkUrl and content-script round-trip fail', async () => {
    tabsSendMessage.mockRejectedValueOnce(new Error('no receiver'));
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK },
      { id: 1, url: 'https://example.com' },
    );
    expect(result).toBeUndefined();
    expect(sync.backing.has('mailshade.settings')).toBe(false);
  });

  it('no-ops with a console.warn on {ok:false, reason:"no-target"}', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tabsSendMessage.mockResolvedValueOnce({ ok: false, reason: 'no-target' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK },
      { id: 2, url: 'https://mail.google.com/' },
    );
    expect(result).toBeUndefined();
    expect(sync.backing.has('mailshade.settings')).toBe(false);
    expect(warn).toHaveBeenCalledWith('[contextMenus] sender resolver replied not-ok', {
      reason: 'no-target',
    });
    warn.mockRestore();
  });

  it('no-ops with a console.warn on {ok:false, reason:"no-row"}', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tabsSendMessage.mockResolvedValueOnce({ ok: false, reason: 'no-row' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_WHITELIST },
      { id: 3, url: 'https://mail.google.com/' },
    );
    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[contextMenus] sender resolver replied not-ok', {
      reason: 'no-row',
    });
    warn.mockRestore();
  });

  it('no-ops with a console.warn on {ok:false, reason:"no-sender"}', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tabsSendMessage.mockResolvedValueOnce({ ok: false, reason: 'no-sender' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK },
      { id: 4, url: 'https://mail.google.com/' },
    );
    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[contextMenus] sender resolver replied not-ok', {
      reason: 'no-sender',
    });
    warn.mockRestore();
  });

  it('returns undefined on a malformed reply (missing `ok` field)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tabsSendMessage.mockResolvedValueOnce({ emailDomain: 'legacy.io' });
    const result = await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK },
      { id: 6, url: 'https://mail.google.com/' },
    );
    expect(result).toBeUndefined();
    expect(sync.backing.has('mailshade.settings')).toBe(false);
    warn.mockRestore();
  });

  it('exposes handleContextMenuClick on globalThis once attachContextMenuListener runs', () => {
    type G = { __mailshadeHandleContextMenuClick?: typeof handleContextMenuClick };
    delete (globalThis as unknown as G).__mailshadeHandleContextMenuClick;
    attachContextMenuListener();
    expect(typeof (globalThis as unknown as G).__mailshadeHandleContextMenuClick).toBe('function');
  });

  it('does not duplicate domains already present in the list', async () => {
    await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK, linkUrl: 'mailto:a@dup.io' },
      { id: 1 },
    );
    await handleContextMenuClick(
      { menuItemId: MENU_ID_BLOCK, linkUrl: 'mailto:b@dup.io' },
      { id: 1 },
    );
    const stored = sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS;
    const occurrences = stored.blockedSenders.filter((d) => d === 'dup.io').length;
    expect(occurrences).toBe(1);
  });

  it('ignores menuItemId values from other extensions / unrelated menus', async () => {
    const result = await handleContextMenuClick(
      { menuItemId: 'some-other-menu', linkUrl: 'mailto:x@example.com' },
      { id: 1 },
    );
    expect(result).toBeUndefined();
    expect(sync.backing.has('mailshade.settings')).toBe(false);
  });

  it('ignores numeric menuItemId values (Chrome can pass numbers)', async () => {
    const result = await handleContextMenuClick(
      { menuItemId: 42, linkUrl: 'mailto:x@example.com' },
      { id: 1 },
    );
    expect(result).toBeUndefined();
  });

  it('no-ops the listener path when chrome.contextMenus.onClicked fires with a bad id', () => {
    attachContextMenuListener();
    const fn = menus.onClicked.listeners[0];
    expect(fn).toBeDefined();
    expect(() => fn!({ menuItemId: 'unrelated' }, undefined)).not.toThrow();
  });

  it('routes production listener work through the supplied data barrier', async () => {
    let runCalls = 0;
    const runTask: ContextMenuTaskRunner = async (operation) => {
      runCalls += 1;
      return operation();
    };
    attachContextMenuListener(runTask);
    const fn = menus.onClicked.listeners[0];

    fn!({ menuItemId: MENU_ID_BLOCK, linkUrl: 'mailto:sender@barrier.example' }, { id: 3 });
    await vi.waitFor(() => expect(runCalls).toBe(1));
    await vi.waitFor(() =>
      expect(
        (sync.backing.get('mailshade.settings') as typeof DEFAULT_SETTINGS).blockedSenders,
      ).toContain('barrier.example'),
    );
  });
});

describe('detectClientFromUrl', () => {
  it.each([
    ['https://mail.google.com/u/0/#inbox', 'gmail'],
    ['https://outlook.live.com/owa/?folder=inbox', 'outlook'],
    ['https://outlook.office.com/mail/', 'office365'],
    ['https://outlook.office365.com/mail/', 'office365'],
    ['https://mail.superhuman.com/threads', 'superhuman'],
    ['https://mail.yahoo.com/d/folders/1', 'yahoo'],
    ['https://mail.proton.me/u/0/inbox', 'protonmail'],
  ])('identifies %s as %s', (url, expected) => {
    expect(detectClientFromUrl(url)).toBe(expected);
  });

  it('returns undefined for unknown hosts', () => {
    expect(detectClientFromUrl('https://example.com/')).toBeUndefined();
    expect(detectClientFromUrl(undefined)).toBeUndefined();
  });
});
