import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paidHostPatterns, requestPaidPermissions } from '../paidPermissions';

beforeEach(() => vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'polar'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).__MAILSHADE_BILLING_API_BASE_URL__;
  delete (globalThis as Record<string, unknown>).__MAILSHADE_POLAR_API_BASE_URL__;
});

describe('paidHostPatterns', () => {
  it('uses the existing Mailshade auth grant for native keys and retains Polar restoration', () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    expect(paidHostPatterns('license')).toEqual([
      'https://auth.mailshade.org/*',
      'https://api.polar.sh/*',
    ]);
  });
  it('limits each paid action to the origins it needs', () => {
    expect(paidHostPatterns('license')).toEqual(['https://api.polar.sh/*']);
    expect(paidHostPatterns('portal')).toEqual(['https://auth.mailshade.org/*']);
    expect(paidHostPatterns('checkout')).toEqual([
      'https://auth.mailshade.org/*',
      'https://api.polar.sh/*',
      'https://mailshade.org/*',
    ]);
  });

  it('requests only the selected seller’s validation origin', () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    expect(paidHostPatterns('license', 'polar')).toEqual(['https://api.polar.sh/*']);
    expect(paidHostPatterns('license', 'lemonsqueezy')).toEqual(['https://auth.mailshade.org/*']);
  });

  it('uses configured sandbox origins without retaining paths', () => {
    (globalThis as Record<string, unknown>).__MAILSHADE_BILLING_API_BASE_URL__ =
      'https://billing.example.test/api';
    (globalThis as Record<string, unknown>).__MAILSHADE_POLAR_API_BASE_URL__ =
      'https://sandbox-api.polar.sh/v1';
    expect(paidHostPatterns('checkout')).toEqual([
      'https://billing.example.test/*',
      'https://sandbox-api.polar.sh/*',
      'https://mailshade.org/*',
    ]);
  });

  it('normalizes a local sandbox URL to a valid port-free Chrome match pattern', () => {
    (globalThis as Record<string, unknown>).__MAILSHADE_BILLING_API_BASE_URL__ =
      'http://127.0.0.1:3001/api';
    expect(paidHostPatterns('portal')).toEqual(['http://127.0.0.1/*']);
  });
});

describe('requestPaidPermissions', () => {
  it('requests optional origins through the callback API', async () => {
    const request = vi.fn(
      (options: { origins: string[] }, callback: (granted: boolean) => void) => {
        expect(options.origins).toEqual(['https://api.polar.sh/*']);
        callback(true);
      },
    );
    vi.stubGlobal('chrome', { permissions: { request } });
    await expect(requestPaidPermissions('license')).resolves.toBe(true);
  });

  it('returns false when the API is unavailable or the request is rejected', async () => {
    await expect(requestPaidPermissions('portal')).resolves.toBe(false);
    vi.stubGlobal('chrome', {
      permissions: { request: vi.fn(async () => Promise.reject(new Error('denied'))) },
    });
    await expect(requestPaidPermissions('portal')).resolves.toBe(false);
  });
});
