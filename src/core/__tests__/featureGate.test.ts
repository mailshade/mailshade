/**
 * Vitest specs for src/core/featureGate.ts.
 * Pure-function tests — no chrome.storage stub needed.
 */

import { describe, expect, it } from 'vitest';
import type { LicenseState, Settings } from '../types';
import { DEFAULT_SETTINGS } from '../settings';
import {
  constrainContentSettings,
  constrainReportFilter,
  csvExportEnabled,
  hasActiveLicense,
  isPro,
  reportHistoryDays,
  senderListEnabled,
  topSendersLimit,
} from '../featureGate';

const DAY_MS = 24 * 60 * 60 * 1000;

function trial(daysLeft: number, now: number): LicenseState {
  return {
    installedAt: now - (14 - daysLeft) * DAY_MS,
    trialEndsAt: now + daysLeft * DAY_MS,
  };
}

function paid(now: number, overrides: Partial<LicenseState> = {}): LicenseState {
  return {
    installedAt: now - 30 * DAY_MS,
    trialEndsAt: now - 16 * DAY_MS, // expired trial
    licenseKey: 'KEY-XYZ',
    licenseLastValidatedAt: now - 3 * DAY_MS,
    licenseActivatedAt: now - 16 * DAY_MS,
    licenseExpiresAt: now + 365 * DAY_MS,
    ...overrides,
  };
}

const NOW = 1_700_000_000_000;

describe('hasActiveLicense', () => {
  it('returns false when there is no licenseKey', () => {
    expect(hasActiveLicense({ installedAt: 0, trialEndsAt: NOW + DAY_MS }, NOW)).toBe(false);
  });

  it('returns false when licenseRevoked is true', () => {
    expect(hasActiveLicense(paid(NOW, { licenseRevoked: true }), NOW)).toBe(false);
  });

  it('returns true for a lifetime license regardless of expiry', () => {
    expect(
      hasActiveLicense(paid(NOW, { licenseIsLifetime: true, licenseExpiresAt: NOW - 1 }), NOW),
    ).toBe(true);
  });

  it('returns true when licenseExpiresAt is null (lifetime sentinel)', () => {
    expect(hasActiveLicense(paid(NOW, { licenseExpiresAt: null }), NOW)).toBe(true);
  });

  it('returns false when a license key has never been validated', () => {
    expect(hasActiveLicense(paid(NOW, { licenseExpiresAt: undefined }), NOW)).toBe(false);
  });

  it('flips to false on the millisecond licenseExpiresAt passes', () => {
    const lic = paid(NOW, { licenseExpiresAt: NOW });
    expect(hasActiveLicense(lic, NOW)).toBe(false);
    expect(hasActiveLicense(lic, NOW - 1)).toBe(true);
  });
});

describe('isPro', () => {
  it('returns false for null license', () => {
    expect(isPro(null, NOW)).toBe(false);
    expect(isPro(undefined, NOW)).toBe(false);
  });

  it('returns true while trial is active (no licenseKey yet)', () => {
    expect(isPro(trial(11, NOW), NOW)).toBe(true);
  });

  it('flips trial→Free at trialEndsAt + 1ms (DoD scenario)', () => {
    const lic: LicenseState = { installedAt: 0, trialEndsAt: NOW };
    expect(isPro(lic, NOW)).toBe(true);
    expect(isPro(lic, NOW + 1)).toBe(false);
  });

  it('stays Pro after trial when a paid license is active', () => {
    expect(isPro(paid(NOW), NOW)).toBe(true);
  });

  it('flips to false when a paid license is revoked', () => {
    expect(isPro(paid(NOW, { licenseRevoked: true }), NOW)).toBe(false);
  });

  it('flips to false when a paid license expires AND trial is over', () => {
    expect(isPro(paid(NOW, { licenseExpiresAt: NOW - 1 }), NOW)).toBe(false);
  });

  it('stays Pro when trial is over but a lifetime license is present', () => {
    expect(isPro(paid(NOW, { licenseIsLifetime: true }), NOW)).toBe(true);
  });
});

describe('reportHistoryDays', () => {
  it('returns 7 for Free (null license)', () => {
    expect(reportHistoryDays(null, NOW)).toBe(7);
  });

  it('returns Infinity for an active trial', () => {
    expect(reportHistoryDays(trial(5, NOW), NOW)).toBe(Number.POSITIVE_INFINITY);
  });

  it('returns Infinity for a paid Pro license', () => {
    expect(reportHistoryDays(paid(NOW), NOW)).toBe(Number.POSITIVE_INFINITY);
  });

  it('flips back to 7 once both trial and license expire', () => {
    const lic = paid(NOW, { licenseExpiresAt: NOW - 1 });
    expect(reportHistoryDays(lic, NOW)).toBe(7);
  });
});

describe('constrainReportFilter / csvExportEnabled', () => {
  it('clamps a Free request to seven days and ten senders', () => {
    const constrained = constrainReportFilter(
      { from: 0, to: NOW + DAY_MS, bySenderLimit: 999, clients: ['gmail', 'outlook'] },
      null,
      NOW,
    );
    expect(constrained).toMatchObject({
      from: NOW - 7 * DAY_MS,
      to: NOW,
      bySenderLimit: 10,
      clients: ['gmail', 'outlook'],
    });
    expect(csvExportEnabled(null, NOW)).toBe(false);
  });

  it('keeps Free visibility limits during the physical recovery grace', () => {
    const expiredTrial: LicenseState = {
      installedAt: NOW - 28 * DAY_MS,
      trialEndsAt: NOW - 13 * DAY_MS,
      trialMinDaysSeen: 0,
    };
    const constrained = constrainReportFilter(
      { from: 0, to: NOW, bySenderLimit: 999 },
      expiredTrial,
      NOW,
    );

    expect(constrained).toMatchObject({
      from: NOW - 7 * DAY_MS,
      to: NOW,
      bySenderLimit: 10,
    });
    expect(reportHistoryDays(expiredTrial, NOW)).toBe(7);
    expect(csvExportEnabled(expiredTrial, NOW)).toBe(false);
  });

  it('does not expose an entirely historical Free window', () => {
    const constrained = constrainReportFilter({ from: 0, to: NOW - 30 * DAY_MS }, null, NOW);
    expect(constrained.from).toBe(NOW - 7 * DAY_MS);
    expect(constrained.to).toBe(NOW - 7 * DAY_MS);
  });

  it('preserves a Pro range and allows CSV', () => {
    const constrained = constrainReportFilter(
      { from: 0, to: NOW, bySenderLimit: 30 },
      paid(NOW),
      NOW,
    );
    expect(constrained).toMatchObject({ from: 0, to: NOW, bySenderLimit: 30 });
    expect(csvExportEnabled(paid(NOW), NOW)).toBe(true);
  });
});

describe('topSendersLimit', () => {
  it('returns 10 for Free', () => {
    expect(topSendersLimit(null, NOW)).toBe(10);
  });

  it('returns 30 for Pro (trial)', () => {
    expect(topSendersLimit(trial(7, NOW), NOW)).toBe(30);
  });

  it('returns 30 for Pro (paid)', () => {
    expect(topSendersLimit(paid(NOW), NOW)).toBe(30);
  });
});

describe('senderListEnabled', () => {
  it('is false for Free', () => {
    expect(senderListEnabled(null, NOW)).toBe(false);
  });

  it('is true for Pro', () => {
    expect(senderListEnabled(paid(NOW), NOW)).toBe(true);
  });

  it('is true while trial is active', () => {
    const lic = trial(2, NOW);
    expect(senderListEnabled(lic, NOW)).toBe(true);
  });
});

describe('constrainContentSettings', () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    whitelistedSenders: ['example.com'],
    blockedSenders: ['strict.example'],
  };

  it('keeps sender controls active for Pro', () => {
    expect(constrainContentSettings(settings, paid(NOW), NOW)).toBe(settings);
  });

  it('disables sender controls for Free without mutating stored settings', () => {
    const constrained = constrainContentSettings(settings, null, NOW);
    expect(constrained.whitelistedSenders).toEqual([]);
    expect(constrained.blockedSenders).toEqual([]);
    expect(settings.whitelistedSenders).toEqual(['example.com']);
    expect(settings.blockedSenders).toEqual(['strict.example']);
  });
});
