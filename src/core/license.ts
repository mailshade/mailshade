/**
 * License + trial wrapper around chrome.storage.local.
 * Schema — docs/04-technical-architecture.md §10, src/core/types.ts.
 */

import type { LicenseState } from './types';
import { SerialOperationCoordinator } from './serialOperationCoordinator';

export const LICENSE_STORAGE_KEY = 'mailshade.license';
const TRIAL_DAYS = 14;
const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const THREE_DAYS_MS = 3 * DAY_MS;
const storageOperations = new SerialOperationCoordinator();

export function createDefaultLicense(now: number = Date.now()): LicenseState {
  return {
    installedAt: now,
    trialEndsAt: now + TRIAL_MS,
    trialMinDaysSeen: TRIAL_DAYS,
  };
}

function getLocalStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return chrome.storage?.local;
}

async function getStoredLicenseOnce(now: number = Date.now()): Promise<LicenseState | null> {
  const storage = getLocalStorage();
  if (!storage) return null;
  const result = await storage.get(LICENSE_STORAGE_KEY);
  const stored = result?.[LICENSE_STORAGE_KEY] as LicenseState | undefined;
  if (stored) {
    const next = withTrialHighWater(stored, now);
    if (next !== stored) await storage.set({ [LICENSE_STORAGE_KEY]: next });
    return next;
  }
  return null;
}

async function getLicenseOnce(): Promise<LicenseState> {
  const stored = await getStoredLicenseOnce();
  if (stored) return stored;
  const fresh = createDefaultLicense();
  const storage = getLocalStorage();
  if (storage) await storage.set({ [LICENSE_STORAGE_KEY]: fresh });
  return fresh;
}

/**
 * Read an existing license/trial without creating one. Privacy deletion and
 * ordinary entitlement checks use this path so `Clear all` cannot silently
 * restart a trial on the next page refresh.
 */
export function getStoredLicense(): Promise<LicenseState | null> {
  return storageOperations.run(getStoredLicenseOnce);
}

/**
 * Explicitly ensure the install trial exists. Only first-install/onboarding
 * paths should call this; ordinary readers use `getStoredLicense()`.
 */
export function getLicense(): Promise<LicenseState> {
  return storageOperations.run(getLicenseOnce);
}

export function setLicense(patch: Partial<LicenseState>): Promise<LicenseState> {
  return storageOperations.run(async () => {
    const now = Date.now();
    // A paid activation after privacy deletion must not recreate a fresh
    // trial that would become active again after later deactivation.
    const current = (await getStoredLicenseOnce(now)) ?? createExpiredLicense(now);
    const next = withTrialHighWater({ ...current, ...patch }, now);
    const storage = getLocalStorage();
    if (storage) await storage.set({ [LICENSE_STORAGE_KEY]: next });
    return next;
  });
}

/**
 * Apply a revalidation result only while the same key is still stored.
 * A delayed alarm/network response must never overwrite a newer activation,
 * deactivation, or privacy deletion.
 */
export function updateStoredLicenseForKey(
  expectedKey: string,
  patch: Partial<LicenseState>,
  now: number = Date.now(),
): Promise<LicenseState | null> {
  return storageOperations.run(async () => {
    const current = await getStoredLicenseOnce(now);
    if (!current || current.licenseKey !== expectedKey) return null;
    const next = withTrialHighWater({ ...current, ...patch }, now);
    const storage = getLocalStorage();
    if (storage) await storage.set({ [LICENSE_STORAGE_KEY]: next });
    return next;
  });
}

export function isTrialActive(license: LicenseState, now: number = Date.now()): boolean {
  if (license.licenseRevoked) return false;
  if (normalizedMinDaysSeen(license) === 0) return false;
  return now <= license.trialEndsAt;
}

/**
 * Whole days remaining in the trial, rounded UP so a user on day 13 with
 * 23h left still sees "1 day". Returns 0 once the trial has ended or when
 * the license is revoked.
 */
export function daysLeftInTrial(license: LicenseState, now: number = Date.now()): number {
  return effectiveDaysLeftInTrial(license, now);
}

export type TrialStateLabel = 'active' | '3-days-left' | 'expired';

/**
 * Coarse-grained label used by TrialBanner to pick which CTA copy to
 * render. Purely about the trial window — a paid license is handled
 * separately by featureGate.isPro and TrialBanner's `pro` branch.
 */
export function trialStateLabel(license: LicenseState, now: number = Date.now()): TrialStateLabel {
  if (!isTrialActive(license, now)) return 'expired';
  const days = daysLeftInTrial(license, now);
  return days * DAY_MS <= THREE_DAYS_MS ? '3-days-left' : 'active';
}

export { isPro } from './featureGate';

function createExpiredLicense(now: number): LicenseState {
  return {
    installedAt: now,
    trialEndsAt: now - 1,
    trialMinDaysSeen: 0,
  };
}

function withTrialHighWater(license: LicenseState, now: number = Date.now()): LicenseState {
  const rawDays = rawDaysLeftInTrial(license, now);
  const current = normalizedMinDaysSeen(license);
  const nextMin = current === undefined ? rawDays : Math.min(current, rawDays);
  if (nextMin === current) return license;
  return { ...license, trialMinDaysSeen: nextMin };
}

function effectiveDaysLeftInTrial(license: LicenseState, now: number): number {
  const rawDays = rawDaysLeftInTrial(license, now);
  const minDaysSeen = normalizedMinDaysSeen(license);
  return minDaysSeen === undefined ? rawDays : Math.min(rawDays, minDaysSeen);
}

function rawDaysLeftInTrial(license: LicenseState, now: number): number {
  if (license.licenseRevoked) return 0;
  const diff = license.trialEndsAt - now;
  if (diff <= 0) return 0;
  return Math.ceil(diff / DAY_MS);
}

function normalizedMinDaysSeen(license: LicenseState): number | undefined {
  const value = license.trialMinDaysSeen;
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.ceil(value));
}
