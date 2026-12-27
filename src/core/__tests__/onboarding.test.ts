/**
 * Vitest specs for src/core/onboarding.ts.
 * chrome.storage.local + chrome.permissions are stubbed in-memory.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ONBOARDING_STATE,
  getOnboardingState,
  hasAnyActiveClient,
  hasClientPermission,
  hostPatternsForClient,
  markFirstRunComplete,
  removeClientPermission,
  requestClientPermission,
  requestClientsPermissions,
  requestOnboardingCompletion,
  restoreClientPermission,
  resetOnboardingState,
  snapshotClientPermission,
} from '../onboarding';
import type { ClientId, Settings } from '../types';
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

let local: ReturnType<typeof makeFakeStorage>;

beforeEach(() => {
  local = makeFakeStorage();
  vi.stubGlobal('chrome', {
    storage: { local: local.area },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getOnboardingState', () => {
  it('returns defaults on empty storage', async () => {
    const got = await getOnboardingState();
    expect(got).toEqual(DEFAULT_ONBOARDING_STATE);
    expect(got.firstRunCompletedAt).toBe(0);
    expect(got.selectedClients).toEqual([]);
  });

  it('returns a fresh copy (mutating the result does not poison the default)', async () => {
    const got = await getOnboardingState();
    got.selectedClients.push('gmail');
    expect(DEFAULT_ONBOARDING_STATE.selectedClients).toEqual([]);
  });

  it('round-trips firstRunCompletedAt + selectedClients from storage', async () => {
    local.backing.set('mailshade.onboarding', {
      firstRunCompletedAt: 1_700_000_000_000,
      selectedClients: ['gmail', 'outlook'],
    });
    const got = await getOnboardingState();
    expect(got.firstRunCompletedAt).toBe(1_700_000_000_000);
    expect(got.selectedClients).toEqual(['gmail', 'outlook']);
  });

  it('coerces a malformed stored value back to safe defaults', async () => {
    local.backing.set('mailshade.onboarding', {
      firstRunCompletedAt: 'not-a-number',
      selectedClients: 'not-an-array',
    });
    const got = await getOnboardingState();
    expect(got.firstRunCompletedAt).toBe(0);
    expect(got.selectedClients).toEqual([]);
  });

  it('falls back to defaults when chrome.storage is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    const got = await getOnboardingState();
    expect(got).toEqual(DEFAULT_ONBOARDING_STATE);
  });
});

describe('markFirstRunComplete', () => {
  it('persists firstRunCompletedAt > 0 and the selected clients', async () => {
    const now = 1_700_000_000_000;
    const next = await markFirstRunComplete(['gmail', 'protonmail'], now);
    expect(next.firstRunCompletedAt).toBe(now);
    expect(next.selectedClients).toEqual(['gmail', 'protonmail']);
    const stored = local.backing.get('mailshade.onboarding') as {
      firstRunCompletedAt: number;
      selectedClients: ClientId[];
    };
    expect(stored.firstRunCompletedAt).toBe(now);
    expect(stored.selectedClients).toEqual(['gmail', 'protonmail']);
  });

  it('defaults `now` to Date.now() when omitted', async () => {
    const before = Date.now();
    const next = await markFirstRunComplete([]);
    const after = Date.now();
    expect(next.firstRunCompletedAt).toBeGreaterThanOrEqual(before);
    expect(next.firstRunCompletedAt).toBeLessThanOrEqual(after);
  });

  it('takes a defensive copy of the selectedClients argument', async () => {
    const selected: ClientId[] = ['gmail'];
    const next = await markFirstRunComplete(selected, 1);
    selected.push('outlook');
    expect(next.selectedClients).toEqual(['gmail']);
  });
});

describe('requestOnboardingCompletion', () => {
  it('routes production completion through one background message', async () => {
    const response = {
      onboarding: {
        firstRunCompletedAt: 1_700_000_000_000,
        selectedClients: ['gmail'] as ClientId[],
      },
      license: {
        installedAt: 1_700_000_000_000,
        trialEndsAt: 1_700_000_000_000 + 14 * 24 * 60 * 60 * 1000,
      },
    };
    const sendMessage = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      runtime: { sendMessage },
    });

    await expect(requestOnboardingCompletion(['gmail'])).resolves.toEqual(response);
    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'onboarding:complete', selectedClients: ['gmail'] },
      expect.any(Function),
    );
    expect(local.backing.size).toBe(0);
  });
});

describe('resetOnboardingState', () => {
  it('clears firstRunCompletedAt and selectedClients back to defaults', async () => {
    await markFirstRunComplete(['gmail'], 1_700_000_000_000);
    const fresh = await resetOnboardingState();
    expect(fresh.firstRunCompletedAt).toBe(0);
    expect(fresh.selectedClients).toEqual([]);
  });
});

describe('hostPatternsForClient', () => {
  it('returns the canonical host pattern(s) per client and matches wxt optional_host_permissions', () => {
    expect(hostPatternsForClient('gmail')).toEqual(['https://mail.google.com/*']);
    expect(hostPatternsForClient('outlook')).toEqual(['https://outlook.live.com/*']);
    expect(hostPatternsForClient('office365')).toEqual([
      'https://outlook.office.com/*',
      'https://outlook.office365.com/*',
    ]);
    expect(hostPatternsForClient('superhuman')).toEqual(['https://mail.superhuman.com/*']);
    expect(hostPatternsForClient('yahoo')).toEqual(['https://mail.yahoo.com/*']);
    expect(hostPatternsForClient('protonmail')).toEqual(['https://mail.proton.me/*']);
  });
});

describe('requestClientPermission', () => {
  it('returns false when chrome.permissions is missing', async () => {
    const ok = await requestClientPermission('gmail');
    expect(ok).toBe(false);
  });

  it('resolves with the boolean Chrome callback supplies', async () => {
    const request = vi.fn((opts: { origins: string[] }, cb: (granted: boolean) => void) => {
      expect(opts.origins).toEqual(['https://mail.google.com/*']);
      cb(true);
    });
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { request },
    });
    const ok = await requestClientPermission('gmail');
    expect(ok).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      { origins: ['https://mail.google.com/*'] },
      expect.any(Function),
    );
  });

  it('returns false when Chrome resolves denied', async () => {
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: {
        request: (_opts: { origins: string[] }, cb: (granted: boolean) => void) => cb(false),
      },
    });
    const ok = await requestClientPermission('outlook');
    expect(ok).toBe(false);
  });

  it('passes both office365 origins together (atomic request)', async () => {
    const request = vi.fn((opts: { origins: string[] }, cb: (granted: boolean) => void) => {
      expect(opts.origins).toEqual([
        'https://outlook.office.com/*',
        'https://outlook.office365.com/*',
      ]);
      cb(true);
    });
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { request },
    });
    const ok = await requestClientPermission('office365');
    expect(ok).toBe(true);
    expect(request).toHaveBeenCalledWith(
      {
        origins: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
      },
      expect.any(Function),
    );
  });

  it('requests all selected client origins in one atomic prompt', async () => {
    const request = vi.fn(
      (_opts: { origins: string[]; permissions?: string[] }, cb: (granted: boolean) => void) => {
        cb(true);
      },
    );
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { request },
    });

    await expect(requestClientsPermissions(['gmail', 'outlook', 'office365'])).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      {
        origins: [
          'https://mail.google.com/*',
          'https://outlook.live.com/*',
          'https://outlook.office.com/*',
          'https://outlook.office365.com/*',
        ],
      },
      expect.any(Function),
    );
  });
});

describe('profile-local client grant state', () => {
  it('checks the exact host patterns without mutating synced intent', async () => {
    const contains = vi.fn((_opts: unknown, cb: (granted: boolean) => void) => cb(true));
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { contains },
    });

    await expect(hasClientPermission('office365')).resolves.toBe(true);
    expect(contains).toHaveBeenCalledWith(
      {
        origins: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
      },
      expect.any(Function),
    );
  });

  it('requires both synced intent and a profile-local grant', async () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      clients: { ...DEFAULT_SETTINGS.clients, gmail: true },
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    };
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: {
        contains: (_opts: unknown, cb: (granted: boolean) => void) => cb(false),
      },
    });
    await expect(hasAnyActiveClient(settings)).resolves.toBe(false);

    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: {
        contains: (_opts: unknown, cb: (granted: boolean) => void) => cb(true),
      },
    });
    await expect(hasAnyActiveClient(settings)).resolves.toBe(true);
  });
});

describe('removeClientPermission', () => {
  it('returns false when chrome.permissions.remove is missing', async () => {
    vi.stubGlobal('chrome', { storage: { local: local.area }, permissions: {} });
    await expect(removeClientPermission('gmail')).resolves.toBe(false);
  });

  it('removes every origin for the selected client', async () => {
    const remove = vi.fn((opts: { origins: string[] }, cb: (removed: boolean) => void) => {
      expect(opts.origins).toEqual([
        'https://outlook.office.com/*',
        'https://outlook.office365.com/*',
      ]);
      cb(true);
    });
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: {
        remove,
        contains: (_opts: unknown, cb: (granted: boolean) => void) => cb(false),
      },
    });
    await expect(removeClientPermission('office365')).resolves.toBe(true);
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith(
      {
        origins: ['https://outlook.office.com/*', 'https://outlook.office365.com/*'],
      },
      expect.any(Function),
    );
  });
});

describe('transactional client permission snapshots', () => {
  it('captures each host origin independently', async () => {
    const contains = vi.fn(
      (opts: { origins?: string[]; permissions?: string[] }, cb: (granted: boolean) => void) =>
        cb(Boolean(opts.origins?.length)),
    );
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { contains },
    });

    await expect(snapshotClientPermission('outlook')).resolves.toEqual({
      grantedOrigins: ['https://outlook.live.com/*'],
    });
    expect(contains).toHaveBeenCalledWith(
      { origins: ['https://outlook.live.com/*'] },
      expect.any(Function),
    );
  });

  it('does not remove an origin that was already present in the snapshot', async () => {
    const remove = vi.fn((_opts: unknown, cb: (removed: boolean) => void) => cb(true));
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { remove },
    });

    await expect(
      restoreClientPermission('outlook', {
        grantedOrigins: ['https://outlook.live.com/*'],
      }),
    ).resolves.toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });

  it('preserves a partial pre-existing Microsoft 365 origin grant', async () => {
    const existingOrigin = 'https://outlook.office.com/*';
    const missingOrigin = 'https://outlook.office365.com/*';
    const contains = vi.fn(
      (opts: { origins?: string[]; permissions?: string[] }, cb: (granted: boolean) => void) =>
        cb(opts.origins?.[0] === existingOrigin),
    );
    const remove = vi.fn((_opts: unknown, cb: (removed: boolean) => void) => cb(true));
    vi.stubGlobal('chrome', {
      storage: { local: local.area },
      permissions: { contains, remove },
    });

    const snapshot = await snapshotClientPermission('office365');
    expect(snapshot).toEqual({
      grantedOrigins: [existingOrigin],
    });
    await expect(restoreClientPermission('office365', snapshot)).resolves.toBe(true);
    expect(remove).toHaveBeenCalledWith({ origins: [missingOrigin] }, expect.any(Function));
  });
});
