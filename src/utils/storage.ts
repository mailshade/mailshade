/**
 * chrome.storage wrappers с типизацией.
 */

import type { LicenseState, Settings, ClientId } from '../core/types';

const DEFAULT_SETTINGS: Settings = {
  clients: {
    gmail: false,
    outlook: false,
    office365: false,
    superhuman: false,
    yahoo: false,
    protonmail: false,
  },
  adBlockingMode: 'off',
  unknownPixelAction: 'detect-only',
  aggressiveness: 'balanced',
  blockLinkTrackers: true,
  showInPageIndicator: true,
  showLinkWarning: true,
  whitelistedSenders: [],
  blockedSenders: [],
  whitelistedDomains: [],
  defaultDateRange: '7d',
  theme: 'auto',
  locale: 'auto',
  reduceMotion: false,
  showToasts: true,
  telemetryEnabled: false,
  shortcuts: {
    openPopup: 'Alt+M',
    openReport: 'Alt+Shift+M',
  },
};

export async function getSettings(): Promise<Settings> {
  const data = await browser.storage.sync.get('settings');
  return { ...DEFAULT_SETTINGS, ...((data.settings as Partial<Settings>) ?? {}) };
}

export async function setSettings(patch: Partial<Settings>): Promise<void> {
  const current = await getSettings();
  await browser.storage.sync.set({ settings: { ...current, ...patch } });
}

export async function toggleClient(clientId: ClientId, enabled: boolean): Promise<void> {
  const current = await getSettings();
  await setSettings({ clients: { ...current.clients, [clientId]: enabled } });
}

export async function getLicense(): Promise<LicenseState | null> {
  const data = await browser.storage.local.get('license');
  return (data.license as LicenseState) ?? null;
}

export async function setLicense(license: LicenseState | null): Promise<void> {
  if (license === null) {
    await browser.storage.local.remove('license');
  } else {
    await browser.storage.local.set({ license });
  }
}
