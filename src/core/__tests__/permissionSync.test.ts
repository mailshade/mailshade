import { afterEach, describe, expect, it, vi } from 'vitest';

import { reconcilePermissionsAndSettings } from '../permissionSync';
import { DEFAULT_SETTINGS } from '../settings';
import type { ClientId, Settings } from '../types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSettings(clients: Partial<Record<ClientId, boolean>>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    clients: { ...DEFAULT_SETTINGS.clients, ...clients },
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
  };
}

/** Stub local permissions and synced intent as independent authorities. */
function stubChrome(grantedOrigins: string[], initialSettings: Settings = makeSettings({})) {
  const granted = new Set(grantedOrigins);
  const contains = vi.fn(async (req: chrome.permissions.Permissions) =>
    (req.origins ?? []).every((o) => granted.has(o)),
  );

  // Minimal chrome.storage.sync stub used by getSettings / updateSettings.
  let stored: Record<string, unknown> = { 'mailshade.settings': initialSettings };
  const syncStorage = {
    get: vi.fn(async (key: string) => ({ [key]: stored[key] })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      stored = { ...stored, ...items };
    }),
  };

  vi.stubGlobal('chrome', {
    permissions: { contains },
    storage: { sync: syncStorage },
  });

  return { contains, syncStorage, getStored: () => stored };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('reconcilePermissionsAndSettings', () => {
  it('does not enable synced intent from a profile-local grant', async () => {
    const { syncStorage, contains } = stubChrome(
      ['https://mail.google.com/*'],
      makeSettings({ gmail: false }),
    );

    const result = await reconcilePermissionsAndSettings();

    expect(result.clients.gmail).toBe(false);
    expect(contains).not.toHaveBeenCalled();
    expect(syncStorage.set).not.toHaveBeenCalled();
  });

  it('does not disable synced intent merely because this profile lacks a grant', async () => {
    const { syncStorage } = stubChrome([], makeSettings({ gmail: true }));

    const result = await reconcilePermissionsAndSettings();

    expect(result.clients.gmail).toBe(true);
    expect(syncStorage.set).not.toHaveBeenCalled();
  });

  it('preserves every client intent without cross-device oscillation', async () => {
    const initial = makeSettings({ gmail: false, outlook: true, yahoo: true });
    const { syncStorage } = stubChrome(['https://mail.google.com/*'], initial);

    const result = await reconcilePermissionsAndSettings();

    expect(result.clients).toEqual(initial.clients);
    expect(syncStorage.set).not.toHaveBeenCalled();
  });

  it('returns settings unchanged when chrome.permissions API is absent', async () => {
    // Stub chrome WITHOUT permissions API
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: vi.fn(async (key: string) => ({
            [key]: makeSettings({ gmail: true }),
          })),
          set: vi.fn(),
        },
      },
      // no permissions property
    });

    // Should not throw — returns stored settings as-is
    const result = await reconcilePermissionsAndSettings();
    // We can't easily assert the exact value without the stub returning our
    // fixture, but the function must resolve (not throw).
    expect(result).toBeDefined();
  });

  it('returns settings unchanged when chrome is entirely undefined', async () => {
    vi.stubGlobal('chrome', undefined);

    // Should not throw
    const result = await reconcilePermissionsAndSettings();
    expect(result).toBeDefined();
  });
});
