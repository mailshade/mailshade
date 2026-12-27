import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activateCheckout,
  createCheckout,
  formatCheckoutPrice,
  readCheckoutPrices,
} from '../billingCheckout';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'polar'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string })
    .__MAILSHADE_BILLING_API_BASE_URL__;
});

describe('billing checkout client', () => {
  it('reads published fixed quotes for the selected country and without credentials', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        available: true,
        prices: {
          annual: { amount: 4600, currency: 'jpy' },
          monthly: { amount: 399, currency: 'usd' },
          lifetime: { amount: -1, currency: 'jpy' },
          founders: null,
        },
      }),
    );
    await expect(readCheckoutPrices('JP', fetchMock)).resolves.toEqual({
      status: 'polar',
      prices: {
        annual: { amount: 4600, currency: 'jpy' },
        monthly: { amount: 399, currency: 'usd' },
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout?country=JP',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' }),
    );
    expect(formatCheckoutPrice({ amount: 4600, currency: 'jpy' }, 'en-US')).toMatch(/JPY\s4,600/);
    expect(formatCheckoutPrice({ amount: 399, currency: 'usd' }, 'en-US')).toMatch(/USD\s3\.99/);
  });

  it('uses the default quote for Other without inferring a country', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ available: true, prices: {} }));
    await readCheckoutPrices('', fetchMock);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' }),
    );
  });

  it('distinguishes an explicit Lemon response from a failed price lookup', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ available: false }))
      .mockResolvedValueOnce(jsonResponse({ available: false }, 503));
    await expect(readCheckoutPrices('US', fetchMock)).resolves.toEqual({ status: 'lemon' });
    await expect(readCheckoutPrices('US', fetchMock)).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('passes the selected currency and surfaces a recoverable price failure', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: false, error: 'checkout-price-unavailable' }, 503),
    );
    await expect(
      createCheckout(
        { plan: 'annual', activationToken: 'a'.repeat(72), currency: 'eur', expectedAmount: 2500 },
        fetchMock,
      ),
    ).resolves.toEqual({ ok: false, error: 'checkout-price-unavailable', httpStatus: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          plan: 'annual',
          activationToken: 'a'.repeat(72),
          acceptsCheckoutProvider: true,
          currency: 'eur',
          expectedAmount: 2500,
        }),
      }),
    );
  });

  it('advertises issuer selection and accepts the requested Lemon issuer from a previous server', async () => {
    vi.stubGlobal('__MAILSHADE_BILLING_PROVIDER__', 'lemonsqueezy');
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, url: 'https://mailshade.lemonsqueezy.com/checkout/test' }),
    );
    await expect(
      createCheckout({ plan: 'monthly', activationToken: 'a'.repeat(72) }, fetchMock),
    ).resolves.toMatchObject({ ok: true, provider: 'lemonsqueezy' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({
        body: JSON.stringify({
          plan: 'monthly',
          activationToken: 'a'.repeat(72),
          provider: 'lemonsqueezy',
          acceptsCheckoutProvider: true,
        }),
      }),
    );
  });

  it('prefers the caller’s issuer on the wire and uses the authenticated server selection', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, url: 'https://buy.polar.sh/test', provider: 'polar' }),
    );
    const input = {
      plan: 'monthly',
      activationToken: 'a'.repeat(72),
      provider: 'lemonsqueezy',
    } as const;

    await expect(createCheckout(input, fetchMock)).resolves.toMatchObject({
      ok: true,
      url: 'https://buy.polar.sh/test',
      provider: 'polar',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({
        body: JSON.stringify({ ...input, acceptsCheckoutProvider: true }),
      }),
    );
  });

  it('rejects an unrecognized issuer before opening checkout', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, url: 'https://buy.polar.sh/test', provider: 'unknown' }),
    );
    await expect(
      createCheckout({ plan: 'monthly', activationToken: 'a'.repeat(72) }, fetchMock),
    ).resolves.toEqual({ ok: false, error: 'invalid-checkout-provider', httpStatus: 200 });
  });

  it('creates a checkout through the auth proxy with the activation token', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ok: true,
        url: 'https://buy.polar.sh/session',
        checkoutId: 'checkout_123',
      }),
    );

    await expect(
      createCheckout({ plan: 'annual', activationToken: 'token_12345678901234567890' }, fetchMock),
    ).resolves.toEqual({
      ok: true,
      url: 'https://buy.polar.sh/session',
      checkoutId: 'checkout_123',
      provider: 'polar',
      httpStatus: 200,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          plan: 'annual',
          activationToken: 'token_12345678901234567890',
          acceptsCheckoutProvider: true,
        }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('uses the configured sandbox billing proxy base', async () => {
    (
      globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string }
    ).__MAILSHADE_BILLING_API_BASE_URL__ = 'http://127.0.0.1:3001/';
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ok: true,
        url: 'https://sandbox.polar.sh/checkout/session',
        checkoutId: 'checkout_sandbox',
      }),
    );

    await expect(
      createCheckout({ plan: 'monthly', activationToken: 'token_12345678901234567890' }, fetchMock),
    ).resolves.toMatchObject({
      ok: true,
      checkoutId: 'checkout_sandbox',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/billing/checkout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('does not fall back to starting a purchase when an older server cannot handle a retry', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    await expect(
      createCheckout(
        {
          plan: 'monthly',
          activationToken: 'a'.repeat(72),
          retry: true,
        },
        fetchMock,
      ),
    ).resolves.toMatchObject({ ok: false, httpStatus: 404 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.mailshade.org/billing/checkout',
      expect.objectContaining({ method: 'PATCH' }),
    );
  });

  it('activates checkout through the auth proxy and surfaces pending', async () => {
    const grantedFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        ok: true,
        key: 'MAILSHADE-KEY',
        displayKey: 'MAILSHADE-****',
        productId: 'prod_annual',
        expiresAt: null,
      }),
    );
    await expect(
      activateCheckout(
        { checkoutId: 'checkout_123', activationToken: 'token_12345678901234567890' },
        grantedFetch,
      ),
    ).resolves.toMatchObject({
      ok: true,
      key: 'MAILSHADE-KEY',
      productId: 'prod_annual',
      expiresAt: null,
    });
    expect(JSON.parse(String(grantedFetch.mock.calls[0]?.[1]?.body))).toEqual({
      checkoutId: 'checkout_123',
      activationToken: 'token_12345678901234567890',
    });

    const pendingFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ ok: false, error: 'license-not-ready' }, 202),
    );
    await expect(
      activateCheckout(
        {
          checkoutId: 'checkout_123',
          activationToken: 'token_12345678901234567890',
          provider: 'lemonsqueezy',
        },
        pendingFetch,
      ),
    ).resolves.toMatchObject({
      ok: false,
      pending: true,
      error: 'license-not-ready',
      httpStatus: 202,
    });
    expect(JSON.parse(String(pendingFetch.mock.calls[0]?.[1]?.body))).toEqual({
      checkoutId: 'checkout_123',
      activationToken: 'token_12345678901234567890',
      provider: 'lemonsqueezy',
    });
  });
});
