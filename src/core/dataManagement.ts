/**
 * User-facing data portability and deletion operations.
 *
 * JSON export is deliberately available on every tier. CSV remains a Pro
 * report feature, but privacy access to the complete locally stored dataset
 * must not depend on a license.
 */

import { clearAll, db, pruneEventsBefore } from './db';
import { reportHistoryDays } from './featureGate';
import { isHistoryRetentionGraceActive } from './historyRetention';
import { getSettings, runSettingsMutationExclusive } from './settings';
import type { LicenseState, MailshadeDataExport } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function createDataExport(now: number = Date.now()): Promise<MailshadeDataExport> {
  // Export is a read-only privacy operation. Scheduled boot/alarm maintenance
  // owns destructive retention so opening a report or export can never erase
  // recoverable rows before the user has a chance to save or upgrade them.
  const [[events, senderStats], settings, syncStorage, localStorage] = await Promise.all([
    db.transaction('r', db.events, db.senderStats, () =>
      Promise.all([db.events.toArray(), db.senderStats.toArray()]),
    ),
    getSettings(),
    readStorageArea(chrome.storage?.sync),
    readStorageArea(chrome.storage?.local),
  ]);

  events.sort((a, b) => b.timestamp - a.timestamp);
  senderStats.sort((a, b) => b.lastSeen - a.lastSeen);

  return {
    mailshade: {
      version: 1,
      exportedAt: new Date(now).toISOString(),
      extensionVersion: getExtensionVersion(),
      events,
      senderStats,
      settings,
      storage: {
        sync: syncStorage,
        local: localStorage,
      },
    },
  };
}

/** Delete tracker history while preserving settings, onboarding and license. */
export async function clearHistory(): Promise<void> {
  await clearAll();
}

/**
 * Free visibly keeps a rolling seven-day dataset; Pro/trial keeps complete
 * history. Physical deletion waits through the post-entitlement recovery and
 * export grace, without extending any visible or paid feature entitlement.
 * Returns the number of deleted event rows.
 */
export async function pruneHistoryForLicense(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): Promise<number> {
  const days = reportHistoryDays(license, now);
  if (!Number.isFinite(days)) return 0;
  if (isHistoryRetentionGraceActive(license, now)) return 0;
  return pruneEventsBefore(now - days * DAY_MS, now);
}

/**
 * Delete all data owned by the extension: IndexedDB history plus sync/local
 * storage (settings, onboarding, license and pending checkout state). Browser
 * host permissions are controlled by Chrome and are not a stored Mailshade
 * data record.
 */
export function clearAllStoredData(): Promise<void> {
  return runSettingsMutationExclusive(async () => {
    await clearAll();
    await Promise.all([
      clearStorageArea(chrome.storage?.sync),
      clearStorageArea(chrome.storage?.local),
    ]);
  });
}

function getExtensionVersion(): string {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return 'unknown';
  }
}

async function clearStorageArea(area: chrome.storage.StorageArea | undefined): Promise<void> {
  if (!area) return;
  await area.clear();
}

async function readStorageArea(
  area: chrome.storage.StorageArea | undefined,
): Promise<Record<string, unknown>> {
  if (!area) return {};
  return area.get(null);
}
