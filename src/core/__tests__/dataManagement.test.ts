import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BlockedEvent, LicenseState, SenderStat } from '../types';

const mocks = vi.hoisted(() => ({
  clearAll: vi.fn(async () => undefined),
  pruneEventsBefore: vi.fn(async () => 3),
  eventsToArray: vi.fn<() => Promise<BlockedEvent[]>>(),
  statsToArray: vi.fn<() => Promise<SenderStat[]>>(),
  getSettings: vi.fn(),
  runSettingsMutationExclusive: vi.fn(async <T>(operation: () => Promise<T>) => operation()),
}));

vi.mock('../db', () => ({
  clearAll: mocks.clearAll,
  pruneEventsBefore: mocks.pruneEventsBefore,
  db: {
    events: { toArray: mocks.eventsToArray },
    senderStats: { toArray: mocks.statsToArray },
    transaction: async (...args: unknown[]) => {
      const callback = args.at(-1) as () => Promise<unknown>;
      return callback();
    },
  },
}));

vi.mock('../settings', () => ({
  getSettings: mocks.getSettings,
  runSettingsMutationExclusive: mocks.runSettingsMutationExclusive,
}));

import {
  clearAllStoredData,
  clearHistory,
  createDataExport,
  pruneHistoryForLicense,
} from '../dataManagement';

const NOW = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS = { theme: 'auto', clients: {} };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ version: '1.2.3' }) },
    storage: {},
  });
  mocks.eventsToArray.mockResolvedValue([
    {
      id: 'old',
      timestamp: 1,
      type: 'pixel',
      url: 'https://tracker.test/p',
      domain: 'tracker.test',
      client: 'gmail',
      tabId: 1,
    },
    {
      id: 'new',
      timestamp: 2,
      type: 'link',
      url: 'https://tracker.test/l',
      domain: 'tracker.test',
      client: 'outlook',
      tabId: 2,
    },
  ]);
  mocks.statsToArray.mockResolvedValue([]);
  mocks.getSettings.mockResolvedValue(SETTINGS);
});

describe('data management', () => {
  it('exports the complete schema with events newest-first', async () => {
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '1.2.3' }) },
      storage: {
        sync: { get: vi.fn(async () => ({ 'mailshade.settings': SETTINGS })) },
        local: {
          get: vi.fn(async () => ({
            'mailshade.license': {
              installedAt: NOW,
              trialEndsAt: NOW + DAY_MS,
              trialMinDaysSeen: 1,
            },
            'mailshade.onboarding': { completed: true },
          })),
          set: vi.fn(async () => undefined),
        },
      },
    });
    const result = await createDataExport(NOW);
    expect(result.mailshade).toMatchObject({
      version: 1,
      exportedAt: new Date(NOW).toISOString(),
      extensionVersion: '1.2.3',
      settings: SETTINGS,
      storage: {
        sync: { 'mailshade.settings': SETTINGS },
        local: {
          'mailshade.license': {
            installedAt: NOW,
            trialEndsAt: NOW + DAY_MS,
            trialMinDaysSeen: 1,
          },
          'mailshade.onboarding': { completed: true },
        },
      },
    });
    expect(result.mailshade.events.map((event) => event.id)).toEqual(['new', 'old']);
  });

  it('exports retained history during the post-trial recovery grace without pruning it', async () => {
    const expiredTrial: LicenseState = {
      installedAt: NOW - 28 * DAY_MS,
      trialEndsAt: NOW - 13 * DAY_MS,
      trialMinDaysSeen: 0,
    };
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '1.2.3' }) },
      storage: {
        sync: { get: vi.fn(async () => ({ 'mailshade.settings': SETTINGS })) },
        local: {
          get: vi.fn(async () => ({ 'mailshade.license': expiredTrial })),
        },
      },
    });

    const result = await createDataExport(NOW);

    expect(result.mailshade.events.map((event) => event.id)).toEqual(['new', 'old']);
    expect(result.mailshade.storage.local['mailshade.license']).toEqual(expiredTrial);
    expect(mocks.pruneEventsBefore).not.toHaveBeenCalled();
  });

  it('clears history without touching storage', async () => {
    await clearHistory();
    expect(mocks.clearAll).toHaveBeenCalledOnce();
  });

  it('clears owned storage inside the settings mutation barrier', async () => {
    const syncClear = vi.fn(async () => undefined);
    const localClear = vi.fn(async () => undefined);
    vi.stubGlobal('chrome', {
      runtime: { getManifest: () => ({ version: '1.2.3' }) },
      storage: {
        sync: { clear: syncClear },
        local: { clear: localClear },
      },
    });

    await clearAllStoredData();

    expect(mocks.runSettingsMutationExclusive).toHaveBeenCalledOnce();
    expect(mocks.clearAll).toHaveBeenCalledOnce();
    expect(syncClear).toHaveBeenCalledOnce();
    expect(localClear).toHaveBeenCalledOnce();
  });

  it('prunes Free history at seven days when there is no prior entitlement', async () => {
    await expect(pruneHistoryForLicense(null, NOW)).resolves.toBe(3);
    expect(mocks.pruneEventsBefore).toHaveBeenCalledWith(NOW - 7 * DAY_MS, NOW);
  });

  it.each([
    [
      'trial',
      {
        installedAt: NOW - 28 * DAY_MS,
        trialEndsAt: NOW - 14 * DAY_MS,
        trialMinDaysSeen: 0,
      } satisfies LicenseState,
    ],
    [
      'paid subscription',
      {
        installedAt: NOW - 60 * DAY_MS,
        trialEndsAt: NOW - 46 * DAY_MS,
        trialMinDaysSeen: 0,
        licenseKey: 'KEY-EXPIRED',
        licenseExpiresAt: NOW - 14 * DAY_MS,
        licenseRevoked: false,
      } satisfies LicenseState,
    ],
  ])(
    'keeps expired %s history through the exact 14-day boundary, then prunes',
    async (_, license) => {
      await expect(pruneHistoryForLicense(license, NOW)).resolves.toBe(0);
      expect(mocks.pruneEventsBefore).not.toHaveBeenCalled();

      await expect(pruneHistoryForLicense(license, NOW + 1)).resolves.toBe(3);
      expect(mocks.pruneEventsBefore).toHaveBeenCalledWith(NOW + 1 - 7 * DAY_MS, NOW + 1);
    },
  );

  it('uses the fixed deactivation grace deadline without extending it on later checks', async () => {
    const deactivated: LicenseState = {
      installedAt: NOW - 60 * DAY_MS,
      trialEndsAt: NOW - 46 * DAY_MS,
      trialMinDaysSeen: 0,
      historyRetentionGraceEndsAt: NOW,
    };

    await expect(pruneHistoryForLicense(deactivated, NOW)).resolves.toBe(0);
    expect(mocks.pruneEventsBefore).not.toHaveBeenCalled();

    await expect(pruneHistoryForLicense(deactivated, NOW + 1)).resolves.toBe(3);
    expect(mocks.pruneEventsBefore).toHaveBeenCalledWith(NOW + 1 - 7 * DAY_MS, NOW + 1);
  });

  it('preserves recovery-grace history when the user upgrades before pruning', async () => {
    const upgraded: LicenseState = {
      installedAt: NOW - 28 * DAY_MS,
      trialEndsAt: NOW - 13 * DAY_MS,
      trialMinDaysSeen: 0,
      licenseKey: 'KEY-UPGRADED',
      licenseExpiresAt: NOW + 365 * DAY_MS,
      licenseRevoked: false,
      historyRetentionGraceEndsAt: NOW - 1,
    };

    await expect(pruneHistoryForLicense(upgraded, NOW)).resolves.toBe(0);
    expect(mocks.pruneEventsBefore).not.toHaveBeenCalled();
  });
});
