import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBillingPortalUrl, POLAR_PUBLIC_PORTAL_URL } from '../billingPortal';
import type { LicenseState } from '../types';

function license(over: Partial<LicenseState> = {}): LicenseState {
  return {
    installedAt: 1,
    trialEndsAt: 0,
    licenseKey: 'MS-FOUNDER-KEY',
    licenseIsLifetime: true,
    ...over,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  delete (globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string })
    .__MAILSHADE_BILLING_API_BASE_URL__;
});

describe('createBillingPortalUrl', () => {
  it('opens the Lemon portal and uses its own fallback for native purchases', async () => {
    const native = license({ licenseProvider: 'lemonsqueezy' });
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ok: true, portalUrl: 'https://mailshade.lemonsqueezy.com/billing/test' }),
    );
    expect(await createBillingPortalUrl(native, fetchMock)).toMatchObject({
      usedFallback: false,
      url: 'https://mailshade.lemonsqueezy.com/billing/test',
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({ licenseKey: native.licenseKey, provider: 'lemonsqueezy' }),
    });
    const offline = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await createBillingPortalUrl(native, offline)).toMatchObject({
      usedFallback: true,
      url: 'https://app.lemonsqueezy.com/my-orders',
    });
  });
  it('returns the private Polar customer-session URL when auth succeeds', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ok: true,
        portalUrl: 'https://polar.sh/session/customer_123',
        fallbackUrl: POLAR_PUBLIC_PORTAL_URL,
      }),
    );

    await expect(createBillingPortalUrl(license(), fetchMock)).resolves.toEqual({
      ok: true,
      url: 'https://polar.sh/session/customer_123',
      usedFallback: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/portal',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: 'MS-FOUNDER-KEY' }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('uses the configured sandbox billing proxy for customer portal sessions', async () => {
    (
      globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string }
    ).__MAILSHADE_BILLING_API_BASE_URL__ = 'http://127.0.0.1:3001/';
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ok: true,
        portalUrl: 'https://sandbox.polar.sh/session/customer_123',
        fallbackUrl: POLAR_PUBLIC_PORTAL_URL,
      }),
    );

    await expect(createBillingPortalUrl(license(), fetchMock)).resolves.toEqual({
      ok: true,
      url: 'https://sandbox.polar.sh/session/customer_123',
      usedFallback: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/billing/portal',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('falls back to the public portal when the user has no active license key', async () => {
    const fetchMock = vi.fn();
    await expect(
      createBillingPortalUrl(license({ licenseKey: undefined }), fetchMock),
    ).resolves.toEqual({
      ok: false,
      url: POLAR_PUBLIC_PORTAL_URL,
      usedFallback: true,
      error: 'missing-active-license',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the server-provided fallback URL when auth cannot create a session', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          error: 'license-not-found',
          fallbackUrl: 'https://polar.test/mailshade/portal',
        },
        404,
      ),
    );

    await expect(createBillingPortalUrl(license(), fetchMock)).resolves.toEqual({
      ok: false,
      url: 'https://polar.test/mailshade/portal',
      usedFallback: true,
      error: 'license-not-found',
    });
  });
});
