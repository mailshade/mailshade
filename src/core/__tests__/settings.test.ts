/**
 * Vitest specs for src/core/settings.ts.
 * chrome.storage.sync is stubbed with an in-memory map.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  applySettingsListMutation,
  appendUniqueSetting,
  getSettings,
  mergeSettings,
  mutateSettingsList,
  requestSettingsListMutation,
  requestSettingsUpdate,
  resetSettings,
  runSettingsMutationExclusive,
  updateSettings,
} from '../settings';
import type { Settings } from '../types';

interface FakeStorage {
  get: (keys: string | string[] | object | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  clear: () => Promise<void>;
}

function makeFakeStorage(): { area: FakeStorage; backing: Map<string, unknown> } {
  const backing = new Map<string, unknown>();
  const area: FakeStorage = {
    get: vi.fn(async (keys) => {
      if (keys === null || keys === undefined) {
        return Object.fromEntries(backing);
      }
      if (typeof keys === 'string') {
        return backing.has(keys) ? { [keys]: backing.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (backing.has(k)) out[k] = backing.get(k);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, defaultVal] of Object.entries(keys as Record<string, unknown>)) {
        out[k] = backing.has(k) ? backing.get(k) : defaultVal;
      }
      return out;
    }),
    set: vi.fn(async (items) => {
      for (const [k, v] of Object.entries(items)) backing.set(k, v);
    }),
    clear: vi.fn(async () => {
      backing.clear();
    }),
  };
  return { area, backing };
}

let sync: ReturnType<typeof makeFakeStorage>;

beforeEach(() => {
  sync = makeFakeStorage();
  vi.stubGlobal('chrome', {
    storage: {
      sync: sync.area,
      local: makeFakeStorage().area,
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getSettings', () => {
  it('returns DEFAULT_SETTINGS on empty storage', async () => {
    const got = await getSettings();
    expect(got).toEqual(DEFAULT_SETTINGS);
    expect(got.adBlockingMode).toBe('off');
    expect(got.unknownPixelAction).toBe('detect-only');
  });

  it('migrates a legacy snapshot with no ad-blocking mode to off', async () => {
    sync.backing.set('mailshade.settings', {
      ...DEFAULT_SETTINGS,
      adBlockingMode: undefined,
      theme: 'dark',
    });

    const got = await getSettings();

    expect(got.theme).toBe('dark');
    expect(got.adBlockingMode).toBe('off');
  });

  it.each(['all-sites', 'everywhere', true, null])(
    'normalizes unsupported stored mode %j to off',
    async (adBlockingMode) => {
      sync.backing.set('mailshade.settings', {
        ...DEFAULT_SETTINGS,
        adBlockingMode,
      });

      await expect(getSettings()).resolves.toMatchObject({ adBlockingMode: 'off' });
    },
  );

  it('migrates a legacy snapshot with no unknown-pixel action to detect-only', async () => {
    sync.backing.set('mailshade.settings', {
      ...DEFAULT_SETTINGS,
      unknownPixelAction: undefined,
      theme: 'dark',
    });

    const got = await getSettings();

    expect(got.theme).toBe('dark');
    expect(got.unknownPixelAction).toBe('detect-only');
  });

  it.each(['neutralize-all', 'block', true, null])(
    'normalizes unsupported unknown-pixel action %j to detect-only',
    async (unknownPixelAction) => {
      sync.backing.set('mailshade.settings', {
        ...DEFAULT_SETTINGS,
        unknownPixelAction,
      });

      await expect(getSettings()).resolves.toMatchObject({
        unknownPixelAction: 'detect-only',
      });
    },
  );

  it('returns a fresh copy (does not mutate DEFAULT_SETTINGS)', async () => {
    const got = await getSettings();
    got.theme = 'dark';
    expect(DEFAULT_SETTINGS.theme).toBe('auto');
  });

  it('merges stored partial with defaults', async () => {
    sync.backing.set('mailshade.settings', { theme: 'dark', clients: { gmail: true } });
    const got = await getSettings();
    expect(got.theme).toBe('dark');
    expect(got.clients.gmail).toBe(true);
    expect(got.clients.outlook).toBe(false);
    expect(got.aggressiveness).toBe(DEFAULT_SETTINGS.aggressiveness);
    expect(got.shortcuts).toEqual(DEFAULT_SETTINGS.shortcuts);
  });

  it('returns defaults when chrome.storage is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    const got = await getSettings();
    expect(got).toEqual(DEFAULT_SETTINGS);
  });
});

describe('updateSettings', () => {
  it('round-trips explicit high-confidence neutralization through sync storage', async () => {
    const next = await updateSettings({
      unknownPixelAction: 'neutralize-high-confidence',
    });

    expect(next.unknownPixelAction).toBe('neutralize-high-confidence');
    expect((sync.backing.get('mailshade.settings') as Settings).unknownPixelAction).toBe(
      'neutralize-high-confidence',
    );
    await expect(getSettings()).resolves.toMatchObject({
      unknownPixelAction: 'neutralize-high-confidence',
    });
  });

  it('preserves neutralization when a later patch changes an independent field', async () => {
    await updateSettings({ unknownPixelAction: 'neutralize-high-confidence' });

    const next = await updateSettings({ aggressiveness: 'permissive' });

    expect(next.unknownPixelAction).toBe('neutralize-high-confidence');
    expect(next.aggressiveness).toBe('permissive');
  });

  it('fails closed to detect-only for an unsupported untyped unknown-pixel action', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      unknownPixelAction: 'neutralize-high-confidence' as const,
    };

    const next = mergeSettings(current, {
      unknownPixelAction: 'neutralize-all',
    } as unknown as Parameters<typeof mergeSettings>[1]);

    expect(next.unknownPixelAction).toBe('detect-only');
  });

  it('round-trips the explicit webmail mode through sync storage', async () => {
    const next = await updateSettings({ adBlockingMode: 'webmail' });

    expect(next.adBlockingMode).toBe('webmail');
    expect((sync.backing.get('mailshade.settings') as Settings).adBlockingMode).toBe('webmail');
    await expect(getSettings()).resolves.toMatchObject({ adBlockingMode: 'webmail' });
  });

  it('preserves webmail mode when a later patch changes another field', async () => {
    await updateSettings({ adBlockingMode: 'webmail' });

    const next = await updateSettings({ theme: 'dark' });

    expect(next.adBlockingMode).toBe('webmail');
    expect(next.theme).toBe('dark');
  });

  it('fails closed to off when an untyped caller sends an unsupported mode', () => {
    const current = { ...DEFAULT_SETTINGS, adBlockingMode: 'webmail' as const };

    const next = mergeSettings(current, {
      adBlockingMode: 'all-sites',
    } as unknown as Parameters<typeof mergeSettings>[1]);

    expect(next.adBlockingMode).toBe('off');
  });

  it('persists only the patch and leaves other fields untouched', async () => {
    const next = await updateSettings({ theme: 'dark' });
    expect(next.theme).toBe('dark');
    expect(next.aggressiveness).toBe('balanced');
    expect(next.locale).toBe('auto');
    const stored = sync.backing.get('mailshade.settings') as { theme: string };
    expect(stored.theme).toBe('dark');
  });

  it('deep-merges shortcuts so partial patches do not erase the other key', async () => {
    const next = await updateSettings({ shortcuts: { openPopup: 'Ctrl+Shift+M' } });
    expect(next.shortcuts.openPopup).toBe('Ctrl+Shift+M');
    expect(next.shortcuts.openReport).toBe('Alt+Shift+M');
  });

  it('deep-merges clients toggles', async () => {
    await updateSettings({ clients: { gmail: true } });
    const next = await updateSettings({ clients: { outlook: true } });
    expect(next.clients.gmail).toBe(true);
    expect(next.clients.outlook).toBe(true);
    expect(next.clients.protonmail).toBe(false);
  });

  it('serializes concurrent patches so later changes cannot erase earlier ones', async () => {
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

    const gmailWrite = updateSettings({ clients: { gmail: true } });
    await firstStarted;
    const outlookWrite = updateSettings({ clients: { outlook: true } });
    await Promise.resolve();

    expect(sync.area.set).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([gmailWrite, outlookWrite]);

    const stored = sync.backing.get('mailshade.settings') as Settings;
    expect(stored.clients.gmail).toBe(true);
    expect(stored.clients.outlook).toBe(true);
  });

  it('keeps the queue usable after a failed write', async () => {
    const originalSet = sync.area.set;
    sync.area.set = vi
      .fn()
      .mockRejectedValueOnce(new Error('sync unavailable'))
      .mockImplementation(originalSet);

    await expect(updateSettings({ theme: 'light' })).rejects.toThrow('sync unavailable');
    const next = await updateSettings({ theme: 'dark' });

    expect(next.theme).toBe('dark');
    expect((sync.backing.get('mailshade.settings') as Settings).theme).toBe('dark');
  });

  it('does not let a delayed settings write restore data after an exclusive clear', async () => {
    const originalSet = sync.area.set;
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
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

    const delayedWrite = updateSettings({ theme: 'dark' });
    await writeStarted;
    const clear = runSettingsMutationExclusive(() => sync.area.clear());
    await Promise.resolve();

    expect(sync.area.clear).not.toHaveBeenCalled();
    releaseWrite();
    await Promise.all([delayedWrite, clear]);

    expect(sync.area.clear).toHaveBeenCalledOnce();
    expect(sync.backing.size).toBe(0);
  });

  it('computes concurrent list appends inside the mutation queue', async () => {
    await Promise.all([
      appendUniqueSetting('blockedSenders', 'first.example'),
      appendUniqueSetting('blockedSenders', 'second.example'),
    ]);

    const stored = sync.backing.get('mailshade.settings') as Settings;
    expect(stored.blockedSenders).toEqual(['first.example', 'second.example']);
  });

  it('applies a removal to current storage after a concurrent external append', async () => {
    sync.backing.set('mailshade.settings', {
      ...DEFAULT_SETTINGS,
      whitelistedDomains: ['remove.example', 'keep.example'],
    });

    await Promise.all([
      appendUniqueSetting('whitelistedDomains', 'external.example'),
      mutateSettingsList({
        field: 'whitelistedDomains',
        operation: 'remove',
        value: 'REMOVE.EXAMPLE',
      }),
    ]);

    const stored = sync.backing.get('mailshade.settings') as Settings;
    expect(stored.whitelistedDomains).toEqual(['keep.example', 'external.example']);
  });
});

describe('applySettingsListMutation', () => {
  it('normalizes additions and leaves the input snapshot untouched', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      blockedSenders: ['existing.example'],
    };

    const next = applySettingsListMutation(current, {
      field: 'blockedSenders',
      operation: 'add',
      value: '  NEW.EXAMPLE ',
    });

    expect(next.blockedSenders).toEqual(['existing.example', 'new.example']);
    expect(current.blockedSenders).toEqual(['existing.example']);
  });
});

describe('requestSettingsUpdate', () => {
  it('routes surface writes through the background writer', async () => {
    const response = { ...DEFAULT_SETTINGS, theme: 'dark' as const };
    const sendMessage = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('chrome', {
      storage: {
        sync: sync.area,
        local: makeFakeStorage().area,
      },
      runtime: { sendMessage },
    });

    await expect(requestSettingsUpdate({ theme: 'dark' })).resolves.toEqual(response);
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'settings:update',
        patch: { theme: 'dark' },
      },
      expect.any(Function),
    );
    expect(sync.backing.has('mailshade.settings')).toBe(false);
  });

  it('rejects a background error response instead of treating it as Settings', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ error: 'write-failed' });
    vi.stubGlobal('chrome', {
      storage: {
        sync: sync.area,
        local: makeFakeStorage().area,
      },
      runtime: { sendMessage },
    });

    await expect(requestSettingsUpdate({ theme: 'light' })).rejects.toThrow('write-failed');
  });
});

describe('requestSettingsListMutation', () => {
  it('sends semantic intent instead of a precomputed full array', async () => {
    const response = {
      ...DEFAULT_SETTINGS,
      whitelistedDomains: ['external.example', 'ui.example'],
    };
    const sendMessage = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('chrome', {
      storage: {
        sync: sync.area,
        local: makeFakeStorage().area,
      },
      runtime: { sendMessage },
    });

    const mutation = {
      field: 'whitelistedDomains' as const,
      operation: 'add' as const,
      value: 'ui.example',
    };
    await expect(requestSettingsListMutation(mutation)).resolves.toEqual(response);
    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'settings:list:mutate', ...mutation },
      expect.any(Function),
    );
  });
});

describe('resetSettings', () => {
  it('writes DEFAULT_SETTINGS to storage', async () => {
    await updateSettings({ theme: 'dark' });
    const fresh = await resetSettings();
    expect(fresh).toEqual(DEFAULT_SETTINGS);
    const stored = sync.backing.get('mailshade.settings');
    expect(stored).toEqual(DEFAULT_SETTINGS);
  });

  it('returns a defensive copy independent of DEFAULT_SETTINGS', async () => {
    const fresh = await resetSettings();
    fresh.clients.gmail = true;
    expect(DEFAULT_SETTINGS.clients.gmail).toBe(false);
  });
});
