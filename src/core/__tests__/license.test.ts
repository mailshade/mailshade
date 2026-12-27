/**
 * Vitest specs for src/core/license.ts.
 * chrome.storage.local is stubbed with an in-memory map.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultLicense,
  daysLeftInTrial,
  getLicense,
  getStoredLicense,
  isPro,
  isTrialActive,
  setLicense,
  trialStateLabel,
  updateStoredLicenseForKey,
} from '../license';

const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_MS = 14 * DAY_MS;

interface FakeStorage {
  get: (keys: string | string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

function makeFakeStorage(): { area: FakeStorage; backing: Map<string, unknown> } {
  const backing = new Map<string, unknown>();
  const area: FakeStorage = {
    get: vi.fn(async (keys) => {
      if (typeof keys === 'string') {
        return backing.has(keys) ? { [keys]: backing.get(keys) } : {};
      }
      const out: Record<string, unknown> = {};
      for (const k of keys as string[]) if (backing.has(k)) out[k] = backing.get(k);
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
    storage: {
      local: local.area,
      sync: makeFakeStorage().area,
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createDefaultLicense', () => {
  it('returns a license with trialEndsAt = now + 14d', () => {
    const now = 1_700_000_000_000;
    const lic = createDefaultLicense(now);
    expect(lic.installedAt).toBe(now);
    expect(lic.trialEndsAt).toBe(now + TRIAL_MS);
    expect(lic.trialMinDaysSeen).toBe(14);
  });

  it('defaults `now` to Date.now() when omitted', () => {
    const before = Date.now();
    const lic = createDefaultLicense();
    const after = Date.now();
    expect(lic.installedAt).toBeGreaterThanOrEqual(before);
    expect(lic.installedAt).toBeLessThanOrEqual(after);
  });
});

describe('getLicense', () => {
  it('seeds defaults on empty storage with trialEndsAt ~ now + 14d (within 1s)', async () => {
    const before = Date.now();
    const lic = await getLicense();
    const after = Date.now();
    expect(lic.trialEndsAt).toBeGreaterThanOrEqual(before + TRIAL_MS);
    expect(lic.trialEndsAt).toBeLessThanOrEqual(after + TRIAL_MS + 1000);
    // and persists so re-read is stable
    const again = await getLicense();
    expect(again).toEqual(lic);
  });

  it('returns the stored license and seeds the trial high-water mark when missing', async () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const stored = {
      installedAt: now,
      trialEndsAt: now + 10 * DAY_MS,
      licenseKey: 'KEY-AAA',
    };
    local.backing.set('mailshade.license', stored);
    const got = await getLicense();
    expect(got).toEqual({ ...stored, trialMinDaysSeen: 10 });
  });

  it('returns a fresh in-memory default when chrome.storage is unavailable', async () => {
    vi.stubGlobal('chrome', undefined);
    const lic = await getLicense();
    expect(lic.trialEndsAt - lic.installedAt).toBe(TRIAL_MS);
  });

  it('does not let a clock rollback grow the trial after expiry was observed', async () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const fresh = await getLicense();
    expect(fresh.trialMinDaysSeen).toBe(14);

    vi.setSystemTime(now + 15 * DAY_MS);
    const expired = await getLicense();
    expect(expired.trialMinDaysSeen).toBe(0);
    expect(isTrialActive(expired, now + 15 * DAY_MS)).toBe(false);

    vi.setSystemTime(now + DAY_MS);
    const rolledBack = await getLicense();
    expect(rolledBack.trialMinDaysSeen).toBe(0);
    expect(daysLeftInTrial(rolledBack, now + DAY_MS)).toBe(0);
    expect(isTrialActive(rolledBack, now + DAY_MS)).toBe(false);
  });
});

describe('getStoredLicense', () => {
  it('returns null without recreating a deleted trial', async () => {
    await expect(getStoredLicense()).resolves.toBeNull();
    expect(local.backing.has('mailshade.license')).toBe(false);
    expect(local.area.set).not.toHaveBeenCalled();
  });

  it('advances the high-water mark only for an existing trial', async () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    local.backing.set('mailshade.license', {
      installedAt: now - 10 * DAY_MS,
      trialEndsAt: now + 2 * DAY_MS,
      trialMinDaysSeen: 5,
    });

    await expect(getStoredLicense()).resolves.toMatchObject({ trialMinDaysSeen: 2 });
    expect(local.area.set).toHaveBeenCalledOnce();
  });
});

describe('setLicense', () => {
  it('merges patch onto current license', async () => {
    await getLicense();
    const next = await setLicense({ licenseKey: 'KEY-1', licenseIsLifetime: true });
    expect(next.licenseKey).toBe('KEY-1');
    expect(next.licenseIsLifetime).toBe(true);
    expect(next.trialEndsAt).toBeGreaterThan(0);
    const stored = local.backing.get('mailshade.license') as typeof next;
    expect(stored.licenseKey).toBe('KEY-1');
  });

  it('does not create a fresh trial when writing a license after deletion', async () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const activated = await setLicense({
      licenseKey: 'KEY-AFTER-CLEAR',
      licenseIsLifetime: true,
      licenseRevoked: false,
    });
    expect(activated.trialMinDaysSeen).toBe(0);
    expect(isTrialActive(activated, now)).toBe(false);

    const deactivated = await setLicense({
      licenseKey: undefined,
      licenseIsLifetime: undefined,
    });
    expect(isPro(deactivated, now)).toBe(false);
  });
});

describe('updateStoredLicenseForKey', () => {
  it('does not apply a delayed revalidation patch to a newer key', async () => {
    const now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    local.backing.set('mailshade.license', {
      installedAt: now,
      trialEndsAt: now - 1,
      trialMinDaysSeen: 0,
      licenseKey: 'KEY-NEW',
      licenseIsLifetime: true,
      licenseRevoked: false,
    });

    await expect(
      updateStoredLicenseForKey(
        'KEY-OLD',
        { licenseRevoked: true, licenseLastValidatedAt: now },
        now,
      ),
    ).resolves.toBeNull();

    expect(local.backing.get('mailshade.license')).toMatchObject({
      licenseKey: 'KEY-NEW',
      licenseIsLifetime: true,
      licenseRevoked: false,
    });
  });
});

describe('isTrialActive', () => {
  it('returns true at trialEndsAt - 1ms', () => {
    const lic = { installedAt: 0, trialEndsAt: 1000 };
    expect(isTrialActive(lic, 999)).toBe(true);
  });

  it('returns true at exactly trialEndsAt (inclusive boundary)', () => {
    const lic = { installedAt: 0, trialEndsAt: 1000 };
    expect(isTrialActive(lic, 1000)).toBe(true);
  });

  it('returns false at trialEndsAt + 1ms', () => {
    const lic = { installedAt: 0, trialEndsAt: 1000 };
    expect(isTrialActive(lic, 1001)).toBe(false);
  });

  it('returns false when licenseRevoked even with trial in the future', () => {
    const future = Date.now() + 1_000_000;
    const lic = { installedAt: 0, trialEndsAt: future, licenseRevoked: true };
    expect(isTrialActive(lic)).toBe(false);
  });

  it('flips to false when setLicense({licenseRevoked:true}) is applied', async () => {
    const fresh = await getLicense();
    expect(isTrialActive(fresh)).toBe(true);
    const revoked = await setLicense({ licenseRevoked: true });
    expect(isTrialActive(revoked)).toBe(false);
  });

  it('defaults `now` to Date.now()', () => {
    const future = Date.now() + 60_000;
    expect(isTrialActive({ installedAt: 0, trialEndsAt: future })).toBe(true);
    const past = Date.now() - 60_000;
    expect(isTrialActive({ installedAt: 0, trialEndsAt: past })).toBe(false);
  });
});

describe('daysLeftInTrial', () => {
  it('rounds UP — 23h remaining → 1 day', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: now, trialEndsAt: now + 23 * 60 * 60 * 1000 };
    expect(daysLeftInTrial(lic, now)).toBe(1);
  });

  it('returns 14 on a fresh install (boundary check on createDefaultLicense)', () => {
    const now = 1_700_000_000_000;
    const lic = createDefaultLicense(now);
    expect(daysLeftInTrial(lic, now)).toBe(14);
  });

  it('returns 0 once trialEndsAt has passed', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now - 1 };
    expect(daysLeftInTrial(lic, now)).toBe(0);
  });

  it('returns 0 when licenseRevoked even if trial in future', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now + 5 * DAY_MS, licenseRevoked: true };
    expect(daysLeftInTrial(lic, now)).toBe(0);
  });

  it('clamps to trialMinDaysSeen so the displayed days cannot grow', () => {
    const now = 1_700_000_000_000;
    const lic = {
      installedAt: 0,
      trialEndsAt: now + 10 * DAY_MS,
      trialMinDaysSeen: 2,
    };
    expect(daysLeftInTrial(lic, now)).toBe(2);
    expect(trialStateLabel(lic, now)).toBe('3-days-left');
  });
});

describe('trialStateLabel', () => {
  it('returns "active" when more than 3 days remain', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now + 4 * DAY_MS };
    expect(trialStateLabel(lic, now)).toBe('active');
  });

  it('returns "3-days-left" at exactly 3 days remaining', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now + 3 * DAY_MS };
    expect(trialStateLabel(lic, now)).toBe('3-days-left');
  });

  it('returns "3-days-left" with 1ms remaining', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now + 1 };
    expect(trialStateLabel(lic, now)).toBe('3-days-left');
  });

  it('returns "expired" once trialEndsAt has passed', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now - 1 };
    expect(trialStateLabel(lic, now)).toBe('expired');
  });

  it('returns "expired" when licenseRevoked, regardless of trial window', () => {
    const now = 1_700_000_000_000;
    const lic = { installedAt: 0, trialEndsAt: now + 10 * DAY_MS, licenseRevoked: true };
    expect(trialStateLabel(lic, now)).toBe('expired');
  });
});

describe('isPro (re-exported from featureGate)', () => {
  it('is the same function exported by featureGate', () => {
    expect(typeof isPro).toBe('function');
    const now = 1_700_000_000_000;
    expect(isPro({ installedAt: 0, trialEndsAt: now + DAY_MS }, now)).toBe(true);
    expect(isPro({ installedAt: 0, trialEndsAt: now - 1 }, now)).toBe(false);
  });
});
