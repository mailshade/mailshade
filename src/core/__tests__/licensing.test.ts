/**
 * Vitest specs for src/core/licensing.ts.
 *
 * Polar API is stubbed via global.fetch; chrome.storage.local is
 * stubbed with an in-memory map (mirrors license.test.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LicenseState } from '../types';
import { refreshStoredLicense, revalidateIfStale, validateLicense } from '../licensing';
import { isPro } from '../featureGate';
import { setLicense } from '../license';
import { historyRetentionGraceEndsAtFrom } from '../historyRetention';
import { SerialOperationCoordinator } from '../serialOperationCoordinator';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const STORAGE_KEY = 'mailshade.license';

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
let fetchMock: ReturnType<typeof vi.fn>;

const NOW = 1_700_000_000_000;

beforeEach(() => {
  vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'polar');
  local = makeFakeStorage();
  vi.stubGlobal('chrome', {
    storage: { local: local.area, sync: makeFakeStorage().area },
  });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  (globalThis as unknown as { __MAILSHADE_POLAR_ORG_ID__?: string }).__MAILSHADE_POLAR_ORG_ID__ =
    'org_test_1234';
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { __MAILSHADE_POLAR_ORG_ID__?: string })
    .__MAILSHADE_POLAR_ORG_ID__;
  delete (globalThis as unknown as { __MAILSHADE_POLAR_API_BASE_URL__?: string })
    .__MAILSHADE_POLAR_API_BASE_URL__;
});

function okResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('validateLicense', () => {
  it('returns null when VITE_POLAR_ORG_ID is missing', async () => {
    (globalThis as unknown as { __MAILSHADE_POLAR_ORG_ID__?: string }).__MAILSHADE_POLAR_ORG_ID__ =
      '';
    const result = await validateLicense('KEY-A', NOW);
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns null when fetch throws (network failure)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    const result = await validateLicense('KEY-A', NOW);
    expect(result).toBeNull();
  });

  it('persists a successful Polar response and marks isPro=true', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        id: 'lk_1',
        status: 'granted',
        expires_at: null,
        product_id: 'prod_lifetime',
        metadata: { lifetime: true, founder: true },
      }),
    );
    const result = await validateLicense('KEY-LIFE', NOW);
    expect(result).not.toBeNull();
    expect(result!.licenseKey).toBe('KEY-LIFE');
    expect(result!.licenseIsLifetime).toBe(true);
    expect(result!.licenseIsFounder).toBe(true);
    expect(result!.licenseRevoked).toBe(false);
    expect(result!.licenseLastValidatedAt).toBe(NOW);
    expect(isPro(result!, NOW)).toBe(true);
    // Persisted to storage.
    const stored = local.backing.get(STORAGE_KEY) as LicenseState;
    expect(stored.licenseKey).toBe('KEY-LIFE');
  });

  it('clears a prior recovery deadline when an upgrade succeeds', async () => {
    local.backing.set(STORAGE_KEY, {
      installedAt: NOW - 28 * DAY_MS,
      trialEndsAt: NOW - 13 * DAY_MS,
      trialMinDaysSeen: 0,
      historyRetentionGraceEndsAt: historyRetentionGraceEndsAtFrom(NOW - 13 * DAY_MS),
    } satisfies LicenseState);
    fetchMock.mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: new Date(NOW + 365 * DAY_MS).toISOString(),
        product_id: 'prod_annual',
      }),
    );

    const result = await validateLicense('KEY-UPGRADED', NOW);

    expect(isPro(result, NOW)).toBe(true);
    expect(result?.historyRetentionGraceEndsAt).toBeUndefined();
    expect(
      (local.backing.get(STORAGE_KEY) as LicenseState).historyRetentionGraceEndsAt,
    ).toBeUndefined();
  });

  it('keeps a later deactivation final when an earlier validation is deferred', async () => {
    const operations = new SerialOperationCoordinator();
    const response = deferred<Response>();
    fetchMock.mockReturnValueOnce(response.promise);

    const activation = operations.run(() => validateLicense('KEY-SLOW', NOW));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const deactivation = operations.run(() =>
      setLicense({
        licenseKey: undefined,
        licenseRevoked: false,
        licenseLastValidatedAt: undefined,
        licenseProductId: undefined,
        licenseCustomerId: undefined,
        licenseActivatedAt: undefined,
        licenseExpiresAt: undefined,
        licenseIsLifetime: undefined,
        licenseIsFounder: undefined,
      }),
    );

    response.resolve(
      okResponse({
        status: 'granted',
        expires_at: null,
        product_id: 'prod_lifetime',
      }),
    );
    await Promise.all([activation, deactivation]);

    const stored = local.backing.get(STORAGE_KEY) as LicenseState;
    expect(stored.licenseKey).toBeUndefined();
    expect(stored.licenseIsLifetime).toBeUndefined();
    expect(stored.licenseRevoked).toBe(false);
  });

  it('validates against the configured sandbox API base', async () => {
    (
      globalThis as unknown as { __MAILSHADE_POLAR_API_BASE_URL__?: string }
    ).__MAILSHADE_POLAR_API_BASE_URL__ = 'https://sandbox-api.polar.sh/v1';
    fetchMock.mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: null,
        product_id: 'prod_sandbox_lifetime',
      }),
    );

    await expect(validateLicense('KEY-SANDBOX', NOW)).resolves.toMatchObject({
      licenseKey: 'KEY-SANDBOX',
      licenseProductId: 'prod_sandbox_lifetime',
      licenseRevoked: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/validate',
      expect.objectContaining({
        method: 'POST',
      }),
    );
  });

  it('parses expires_at into a millisecond timestamp', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: '2026-12-31T00:00:00.000Z',
        product_id: 'prod_annual',
      }),
    );
    const result = await validateLicense('KEY-ANN', NOW);
    expect(typeof result!.licenseExpiresAt).toBe('number');
    expect(result!.licenseExpiresAt).toBe(Date.parse('2026-12-31T00:00:00.000Z'));
  });

  it('flips licenseRevoked=true on HTTP 404', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 } as unknown as Response);
    const result = await validateLicense('KEY-GONE', NOW);
    expect(result!.licenseRevoked).toBe(true);
    expect(result!.historyRetentionGraceEndsAt).toBe(historyRetentionGraceEndsAtFrom(NOW));
    expect(isPro(result!, NOW)).toBe(false);
  });

  it('does not replace an active trial when a manually entered key is gone', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const trial: LicenseState = {
      installedAt: NOW,
      trialEndsAt: NOW + 10 * DAY_MS,
      trialMinDaysSeen: 10,
    };
    local.backing.set(STORAGE_KEY, trial);
    fetchMock.mockResolvedValue({ ok: false, status: 404 } as unknown as Response);

    const preview = await validateLicense('KEY-GONE', NOW);

    expect(preview).toMatchObject({ licenseKey: 'KEY-GONE', licenseRevoked: true });
    const stored = local.backing.get(STORAGE_KEY) as LicenseState;
    expect(stored.licenseKey).toBeUndefined();
    expect(stored.licenseRevoked).not.toBe(true);
    expect(isPro(stored, NOW)).toBe(true);
  });

  it('does not replace an active paid key when a different manual key is revoked', async () => {
    const paid: LicenseState = {
      installedAt: NOW - 30 * DAY_MS,
      trialEndsAt: NOW - 16 * DAY_MS,
      trialMinDaysSeen: 0,
      licenseKey: 'KEY-ACTIVE',
      licenseIsLifetime: true,
      licenseRevoked: false,
    };
    local.backing.set(STORAGE_KEY, paid);
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'revoked', product_id: 'prod_revoked' }));

    const preview = await validateLicense('KEY-REVOKED', NOW);

    expect(preview).toMatchObject({ licenseKey: 'KEY-REVOKED', licenseRevoked: true });
    expect(local.backing.get(STORAGE_KEY)).toEqual(paid);
    expect(isPro(local.backing.get(STORAGE_KEY) as LicenseState, NOW)).toBe(true);
  });

  it('returns null on transient 5xx (caller falls back to cache)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 } as unknown as Response);
    const result = await validateLicense('KEY-A', NOW);
    expect(result).toBeNull();
  });

  it('returns null when response body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('bad json');
      },
    } as unknown as Response);
    const result = await validateLicense('KEY-A', NOW);
    expect(result).toBeNull();
  });

  it('flips licenseRevoked when Polar replies status:"revoked"', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ id: 'lk_x', status: 'revoked', product_id: 'p' }));
    const result = await validateLicense('KEY-R', NOW);
    expect(result!.licenseRevoked).toBe(true);
    expect(local.backing.has(STORAGE_KEY)).toBe(false);
  });

  it('flips licenseRevoked when Polar replies status:"disabled"', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ id: 'lk_x', status: 'disabled', product_id: 'p' }),
    );
    const result = await validateLicense('KEY-D', NOW);
    expect(result!.licenseRevoked).toBe(true);
    expect(isPro(result!, NOW)).toBe(false);
  });

  it('does not grant or persist a malformed granted response without a usable expiry', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ id: 'lk_x', status: 'granted', product_id: 'p' }));
    const result = await validateLicense('KEY-UNKNOWN', NOW);
    expect(result!.licenseRevoked).toBe(true);
    expect(result!.licenseExpiresAt).toBeUndefined();
    expect(isPro(result!, NOW)).toBe(false);
    expect(local.backing.has(STORAGE_KEY)).toBe(false);
  });
});

describe('revalidateIfStale', () => {
  it('returns the license unchanged when no key is set', async () => {
    const lic: LicenseState = { installedAt: 0, trialEndsAt: NOW + DAY_MS };
    const result = await revalidateIfStale(lic, NOW);
    expect(result).toBe(lic);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns cached state when licenseLastValidatedAt is < 24h old', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-A',
      licenseLastValidatedAt: NOW - 23 * HOUR_MS,
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    const result = await revalidateIfStale(lic, NOW);
    expect(result).toBe(lic);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('revalidates when cache is 24h+ old (success path)', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-A',
      licenseLastValidatedAt: NOW - 25 * HOUR_MS,
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: new Date(NOW + 400 * DAY_MS).toISOString(),
        product_id: 'prod_annual',
      }),
    );
    const result = await revalidateIfStale(lic, NOW);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.licenseLastValidatedAt).toBe(NOW);
    expect(result.licenseExpiresAt).toBe(Date.parse(new Date(NOW + 400 * DAY_MS).toISOString()));
    expect(isPro(result, NOW)).toBe(true);
  });

  it('preserves the same active key metadata when Polar omits it during refresh', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-FOUNDER',
      licenseLastValidatedAt: NOW - 25 * HOUR_MS,
      licenseExpiresAt: null,
      licenseIsLifetime: true,
      licenseIsFounder: true,
      licenseProductId: 'prod_founder',
      licenseCustomerId: 'customer_founder',
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));

    const result = await revalidateIfStale(lic, NOW);

    expect(result.licenseIsFounder).toBe(true);
    expect(result.licenseProductId).toBe('prod_founder');
    expect(result.licenseCustomerId).toBe('customer_founder');
    expect(result.licenseLastValidatedAt).toBe(NOW);
    expect(local.backing.get(STORAGE_KEY)).toEqual(result);
  });

  it('keeps cached Pro state within the 7-day grace window when fetch fails', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-A',
      licenseLastValidatedAt: NOW - (6 * DAY_MS + 23 * HOUR_MS), // 6d 23h
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    const result = await revalidateIfStale(lic, NOW);
    expect(result.licenseRevoked).not.toBe(true);
    expect(isPro(result, NOW)).toBe(true);
  });

  it('revokes when cache is > 7 days old AND fetch fails (DoD scenario)', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-A',
      licenseLastValidatedAt: NOW - (7 * DAY_MS + HOUR_MS),
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    const result = await revalidateIfStale(lic, NOW);
    expect(result.licenseRevoked).toBe(true);
    expect(result.historyRetentionGraceEndsAt).toBe(historyRetentionGraceEndsAtFrom(NOW));
    expect(isPro(result, NOW)).toBe(false);
  });

  it('attempts validation once when licenseLastValidatedAt is undefined (fresh activation)', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-NEW',
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockResolvedValueOnce(
      okResponse({ status: 'granted', expires_at: null, product_id: 'p' }),
    );
    const result = await revalidateIfStale(lic, NOW);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.licenseLastValidatedAt).toBe(NOW);
  });

  it.each([404, 410])(
    'persistently revokes the same stored key when revalidation returns HTTP %s',
    async (status) => {
      const lic: LicenseState = {
        installedAt: 0,
        trialEndsAt: NOW - 30 * DAY_MS,
        licenseKey: 'KEY-GONE',
        licenseLastValidatedAt: NOW - 48 * HOUR_MS,
        licenseExpiresAt: NOW + 365 * DAY_MS,
      };
      local.backing.set(STORAGE_KEY, lic);
      fetchMock.mockResolvedValueOnce({ ok: false, status } as unknown as Response);

      const result = await revalidateIfStale(lic, NOW);

      expect(result.licenseRevoked).toBe(true);
      expect(result.historyRetentionGraceEndsAt).toBe(historyRetentionGraceEndsAtFrom(NOW));
      const stored = local.backing.get(STORAGE_KEY) as LicenseState;
      expect(stored.licenseRevoked).toBe(true);
      expect(stored.historyRetentionGraceEndsAt).toBe(historyRetentionGraceEndsAtFrom(NOW));
    },
  );

  it('persistently revokes the same stored key when Polar reports revoked', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-REVOKED',
      licenseLastValidatedAt: NOW - 48 * HOUR_MS,
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'revoked', product_id: 'p' }));

    const result = await revalidateIfStale(lic, NOW);

    expect(result.licenseRevoked).toBe(true);
    expect((local.backing.get(STORAGE_KEY) as LicenseState).licenseRevoked).toBe(true);
  });
});

describe('license metadata boundaries', () => {
  let founder: LicenseState;

  beforeEach(() => {
    founder = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-FOUNDER',
      licenseLastValidatedAt: NOW - 25 * HOUR_MS,
      licenseExpiresAt: null,
      licenseIsLifetime: true,
      licenseIsFounder: true,
      licenseProductId: 'prod_founder',
      licenseCustomerId: 'customer_founder',
    };
    local.backing.set(STORAGE_KEY, founder);
  });

  it('also preserves omitted metadata during manual validation of the same active key', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));

    const result = await validateLicense('KEY-FOUNDER', NOW);

    expect(result?.licenseIsFounder).toBe(true);
    expect(result?.licenseProductId).toBe('prod_founder');
    expect(result?.licenseCustomerId).toBe('customer_founder');
  });

  it('does not carry previous metadata into a replacement key', async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));

    const result = await validateLicense('KEY-REPLACEMENT', NOW);

    expect(result?.licenseIsFounder).toBe(false);
    expect(result?.licenseProductId).toBeUndefined();
    expect(result?.licenseCustomerId).toBeUndefined();
    expect(result?.licenseKey).toBe('KEY-REPLACEMENT');
  });

  it('honors an explicit false Founder value and a fresh subscription expiry', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: new Date(NOW + DAY_MS).toISOString(),
        metadata: { founder: false, lifetime: false },
      }),
    );

    const result = await revalidateIfStale(founder, NOW);

    expect(result.licenseIsFounder).toBe(false);
    expect(result.licenseIsLifetime).toBe(false);
    expect(result.licenseExpiresAt).toBe(NOW + DAY_MS);
    expect(isPro(result, NOW)).toBe(true);
    expect(isPro(result, NOW + DAY_MS + 1)).toBe(false);
  });

  it.each([{ product_id: 'prod_changed' }, { customer_id: 'customer_changed' }])(
    'does not preserve metadata when the same key identity changes: %j',
    async (identity) => {
      fetchMock.mockResolvedValueOnce(
        okResponse({ status: 'granted', expires_at: null, ...identity }),
      );

      const result = await revalidateIfStale(founder, NOW);

      expect(result.licenseIsFounder).toBe(false);
      expect(result.licenseProductId).toBe('product_id' in identity ? 'prod_changed' : undefined);
      expect(result.licenseCustomerId).toBe(
        'customer_id' in identity ? 'customer_changed' : undefined,
      );
    },
  );

  it.each([undefined, 'not-a-date', new Date(NOW - 1).toISOString()])(
    'does not reuse old lifetime or expiry to rescue an invalid entitlement (%s)',
    async (expiresAt) => {
      fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: expiresAt }));

      const result = await revalidateIfStale(founder, NOW);

      expect(result.licenseRevoked).toBe(true);
      expect(result.licenseIsLifetime).toBe(false);
      expect(result.licenseIsFounder).toBe(false);
      expect(result.licenseProductId).toBeUndefined();
      expect(result.licenseCustomerId).toBeUndefined();
      expect(isPro(result, NOW)).toBe(false);
    },
  );

  it.each(['revoked', 'disabled'])(
    'clears previous display metadata when Polar returns %s',
    async (status) => {
      fetchMock.mockResolvedValueOnce(okResponse({ status, expires_at: null }));

      const result = await revalidateIfStale(founder, NOW);

      expect(result.licenseIsFounder).toBe(false);
      expect(result.licenseProductId).toBeUndefined();
      expect(result.licenseCustomerId).toBeUndefined();
      expect(isPro(result, NOW)).toBe(false);
    },
  );

  it.each([404, 410])('clears previous metadata when Polar returns HTTP %s', async (status) => {
    fetchMock.mockResolvedValueOnce({ ok: false, status } as Response);

    const result = await revalidateIfStale(founder, NOW);

    expect(result.licenseIsFounder).toBe(false);
    expect(result.licenseProductId).toBeUndefined();
    expect(result.licenseCustomerId).toBeUndefined();
    expect(isPro(result, NOW)).toBe(false);
  });

  it('does not recover omitted metadata from a previously revoked key', async () => {
    founder.licenseRevoked = true;
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));

    const result = await revalidateIfStale(founder, NOW);

    expect(result.licenseIsFounder).toBe(false);
    expect(result.licenseProductId).toBeUndefined();
    expect(result.licenseCustomerId).toBeUndefined();
    expect(isPro(result, NOW)).toBe(true);
  });

  it('clears previous metadata when offline grace expires', async () => {
    founder.licenseLastValidatedAt = NOW - 8 * DAY_MS;
    fetchMock.mockRejectedValueOnce(new Error('offline'));

    const result = await revalidateIfStale(founder, NOW);

    expect(result.licenseIsFounder).toBe(false);
    expect(result.licenseProductId).toBeUndefined();
    expect(result.licenseCustomerId).toBeUndefined();
    expect(isPro(result, NOW)).toBe(false);
  });
});

describe('refreshStoredLicense', () => {
  it('reads from storage and revalidates if stale', async () => {
    const lic: LicenseState = {
      installedAt: 0,
      trialEndsAt: NOW - 30 * DAY_MS,
      licenseKey: 'KEY-S',
      licenseLastValidatedAt: NOW - 48 * HOUR_MS,
      licenseExpiresAt: NOW + 365 * DAY_MS,
    };
    local.backing.set(STORAGE_KEY, lic);
    fetchMock.mockResolvedValueOnce(
      okResponse({ status: 'granted', expires_at: null, product_id: 'p' }),
    );
    const result = await refreshStoredLicense(NOW);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result?.licenseKey).toBe('KEY-S');
    expect(result?.licenseLastValidatedAt).toBe(NOW);
  });

  it('does not seed a trial when no stored license exists', async () => {
    await expect(refreshStoredLicense(NOW)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(local.backing.has(STORAGE_KEY)).toBe(false);
  });
});

describe('Lemon Squeezy licenses and renewal', () => {
  const key = '11111111-2222-4333-8444-555555555555';
  const granted = () => ({
    provider: 'lemonsqueezy',
    status: 'granted',
    product_id: '201',
    customer_id: '90',
    expires_at: new Date(NOW + 30 * DAY_MS).toISOString(),
    meta: { lifetime: false, founder: false },
  });

  it('validates a native key through Mailshade and persists its provider', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    fetchMock.mockResolvedValueOnce(okResponse(granted()));
    const result = await validateLicense(key, NOW);
    expect(result).toMatchObject({
      licenseKey: key,
      licenseProvider: 'lemonsqueezy',
      licenseIsLifetime: false,
    });
    expect(isPro(result, NOW)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/license/validate',
      expect.objectContaining({ body: JSON.stringify({ key }) }),
    );
  });

  it.each([404, 410])(
    'does not send a known checkout key to Polar after HTTP %s',
    async (status) => {
      vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
      fetchMock.mockResolvedValue(okResponse({}, status));

      const result = await validateLicense(key, NOW, 'lemonsqueezy');

      expect(result?.licenseRevoked).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://auth.mailshade.org/billing/license/validate',
        expect.objectContaining({ body: JSON.stringify({ key }) }),
      );
      expect(local.backing.has(STORAGE_KEY)).toBe(false);
    },
  );

  it('keeps a pending Polar checkout on Polar after the default changes', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));

    const result = await validateLicense('LEGACY-CHECKOUT-KEY', NOW, 'polar');

    expect(isPro(result, NOW)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.polar.sh/v1/customer-portal/license-keys/validate',
    );
  });

  it.each([404, 410])('keeps explicit Polar validation on Polar after HTTP %s', async (status) => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    fetchMock.mockResolvedValue(okResponse({}, status));

    const result = await validateLicense('LEGACY-KEY', NOW, 'polar');

    expect(result?.licenseRevoked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.polar.sh/v1/customer-portal/license-keys/validate',
    );
    expect(local.backing.has(STORAGE_KEY)).toBe(false);
  });

  it('restores a legacy Polar key when a new key is unknown to Lemon', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    fetchMock.mockResolvedValueOnce(okResponse({}, 404)).mockResolvedValueOnce(
      okResponse({
        status: 'granted',
        expires_at: null,
        meta: { lifetime: true },
      }),
    );
    const result = await validateLicense('LEGACY-KEY', NOW);
    expect(isPro(result, NOW)).toBe(true);
    expect(result?.licenseProvider).toBeUndefined();
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://api.polar.sh/v1/customer-portal/license-keys/validate',
    );
  });

  it('keeps an existing Polar key on Polar after the new default changes', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    local.backing.set(STORAGE_KEY, {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: 'LEGACY-KEY',
      licenseLastValidatedAt: NOW - 2 * DAY_MS,
      licenseExpiresAt: NOW + DAY_MS,
    });
    fetchMock.mockResolvedValueOnce(okResponse({ status: 'granted', expires_at: null }));
    expect(isPro(await refreshStoredLicense(NOW), NOW)).toBe(true);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.polar.sh/v1/customer-portal/license-keys/validate',
    );
  });

  it('renews an expired native period immediately even if the cache is younger than 24h', async () => {
    local.backing.set(STORAGE_KEY, {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: key,
      licenseProvider: 'lemonsqueezy',
      licenseExpiresAt: NOW - 1,
      licenseLastValidatedAt: NOW - HOUR_MS,
    });
    fetchMock.mockResolvedValueOnce(okResponse(granted()));
    const result = await refreshStoredLicense(NOW);
    expect(isPro(result, NOW)).toBe(true);
    expect(result?.licenseExpiresAt).toBe(NOW + 30 * DAY_MS);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not keep an expired native entitlement Pro while offline', async () => {
    local.backing.set(STORAGE_KEY, {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: key,
      licenseProvider: 'lemonsqueezy',
      licenseExpiresAt: NOW - 1,
      licenseLastValidatedAt: NOW - HOUR_MS,
    });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(isPro(await refreshStoredLicense(NOW), NOW)).toBe(false);
  });

  it('a refunded known native key cannot become a Polar fallback grant', async () => {
    local.backing.set(STORAGE_KEY, {
      installedAt: 1,
      trialEndsAt: 0,
      licenseKey: key,
      licenseProvider: 'lemonsqueezy',
      licenseExpiresAt: NOW + DAY_MS,
      licenseLastValidatedAt: NOW - 2 * DAY_MS,
    });
    fetchMock.mockResolvedValueOnce(
      okResponse({
        provider: 'lemonsqueezy',
        status: 'revoked',
        expires_at: new Date(NOW).toISOString(),
        meta: { lifetime: false },
      }),
    );
    expect(isPro(await refreshStoredLicense(NOW), NOW)).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('refuses another-product response without replacing the current purchase', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    const old = { installedAt: 1, trialEndsAt: 0, licenseKey: 'OLD-KEY', licenseIsLifetime: true };
    local.backing.set(STORAGE_KEY, old);
    fetchMock.mockResolvedValueOnce(okResponse({ error: 'license-product-mismatch' }, 403));
    expect((await validateLicense(key, NOW))?.licenseRevoked).toBe(true);
    expect((local.backing.get(STORAGE_KEY) as LicenseState).licenseKey).toBe('OLD-KEY');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe('DoD scenario — trial→free flip at trialEndsAt + 1ms', () => {
  it('setting now to trialEndsAt+1ms causes isPro to flip false', async () => {
    const trialEndsAt = NOW + 1000;
    const lic: LicenseState = { installedAt: NOW, trialEndsAt };
    expect(isPro(lic, trialEndsAt)).toBe(true);
    expect(isPro(lic, trialEndsAt + 1)).toBe(false);
  });
});
