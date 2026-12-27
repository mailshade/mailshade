import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FounderCounter } from '../founderCounter.js';
import { LemonBilling, type LemonBillingConfig, type LemonPlan } from '../lemonBilling.js';
import { buildApp } from '../app.js';

const sdk = vi.hoisted(() =>
  Object.fromEntries(
    [
      'activateLicense',
      'createCheckout',
      'getCustomer',
      'getLicenseKey',
      'getOrder',
      'lemonSqueezySetup',
      'listLicenseKeys',
      'listSubscriptionInvoices',
      'listSubscriptions',
      'validateLicense',
    ].map((name) => [name, vi.fn()]),
  ),
);
vi.mock('@lemonsqueezy/lemonsqueezy.js', () => sdk);

const NOW = Date.parse('2026-10-12T18:00:00Z');
const DAY = 86_400_000;
const KEY = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'a'.repeat(72);
const config: LemonBillingConfig = {
  apiKey: 'synthetic-test-key',
  storeId: '493219',
  webhookSecret: 'synthetic-webhook-secret',
  testMode: true,
  checkoutEnabled: true,
  products: { monthly: '201', annual: '202', lifetime: '203', founders: '204' },
  variants: { monthly: '301', annual: '302', lifetime: '303', founders: '304' },
};
const ok = (data: unknown) => ({ data, error: null, statusCode: 200 });
let directory: string;
let counter: FounderCounter;
let billing: LemonBilling;

function seed(plan: LemonPlan = 'monthly') {
  const order = {
    store_id: 493219,
    test_mode: true,
    user_email: 'buyer@example.test',
    customer_id: 90,
    status: 'paid',
    refunded: false,
    refunded_amount: 0,
    total: 399,
    first_order_item: {
      id: 1000,
      product_id: Number(config.products[plan]),
      variant_id: Number(config.variants[plan]),
    },
    updated_at: new Date(NOW).toISOString(),
  };
  const license = {
    id: 11,
    key: KEY,
    key_short: 'XXXX-555555555555',
    store_id: 493219,
    test_mode: true,
    order_id: 55,
    order_item_id: 1000,
    product_id: Number(config.products[plan]),
    customer_id: 90,
    disabled: 0,
    status: 'inactive',
    expires_at: null,
  };
  const meta = {
    store_id: 493219,
    order_id: 55,
    order_item_id: 1000,
    product_id: Number(config.products[plan]),
    variant_id: Number(config.variants[plan]),
    customer_email: 'buyer@example.test',
  };
  const subscription = {
    store_id: 493219,
    test_mode: true,
    order_id: 55,
    product_id: Number(config.products[plan]),
    variant_id: Number(config.variants[plan]),
    status: 'active',
    renews_at: new Date(NOW + 30 * DAY).toISOString(),
    trial_ends_at: null as string | null,
    ends_at: null as string | null,
  };
  const invoice = {
    subscription_id: 77,
    test_mode: true,
    status: 'paid',
    refunded: false,
    refunded_amount: 0,
    total: 399,
    created_at: new Date(NOW).toISOString(),
  };
  sdk.getOrder.mockImplementation(async () => ok({ data: { id: '55', attributes: order } }));
  sdk.getLicenseKey.mockImplementation(async () => ok({ data: { id: '11', attributes: license } }));
  sdk.validateLicense.mockImplementation(async () =>
    ok({ valid: true, license_key: license, meta }),
  );
  sdk.activateLicense.mockResolvedValue(ok({ activated: true, license_key: license }));
  sdk.listLicenseKeys.mockResolvedValue(ok({ data: [{ id: '11', attributes: license }] }));
  sdk.listSubscriptions.mockImplementation(async () =>
    ok({ data: [{ id: '77', attributes: subscription }] }),
  );
  sdk.listSubscriptionInvoices.mockImplementation(async () =>
    ok({ data: [{ id: '88', attributes: invoice }] }),
  );
  sdk.getCustomer.mockResolvedValue(
    ok({
      data: {
        id: '90',
        attributes: {
          store_id: 493219,
          test_mode: true,
          urls: { customer_portal: 'https://mailshade.lemonsqueezy.com/billing/test-customer' },
        },
      },
    }),
  );
  sdk.createCheckout.mockImplementation(async (_store, variant) =>
    ok({
      data: {
        id: 'provider-checkout',
        attributes: {
          url: 'https://mailshade.lemonsqueezy.com/checkout/custom/test',
          store_id: 493219,
          variant_id: Number(variant),
          test_mode: true,
        },
      },
    }),
  );
  return { order, license, meta, subscription, invoice };
}

function event(checkoutId: string, eventName = 'order_created', token = TOKEN) {
  const raw = JSON.stringify({
    meta: {
      event_name: eventName,
      custom_data: { mailshade_checkout_id: checkoutId, activation_token: token },
    },
    data: { type: 'orders', id: '55', attributes: { store_id: 493219, test_mode: true } },
  });
  return { raw, signature: createHmac('sha256', config.webhookSecret).update(raw).digest('hex') };
}

beforeEach(async () => {
  Object.values(sdk).forEach((mock) => mock.mockReset());
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-lemon-'));
  counter = new FounderCounter({ dataDir: directory });
  billing = new LemonBilling(config, counter, () => NOW);
  seed();
});
afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

describe('Lemon Squeezy checkout and automatic activation', () => {
  it('persists a nonce hash before creating a checkout and binds the exact variant', async () => {
    sdk.createCheckout.mockImplementationOnce(async (_store, variant, options) => {
      const state = await fs.readFile(path.join(directory, 'lemon-checkouts.json'), 'utf8');
      expect(state).toContain(options.checkoutData.custom.mailshade_checkout_id);
      expect(state).not.toContain(TOKEN);
      expect(variant).toBe(config.variants.monthly);
      expect(options.productOptions.enabledVariants).toEqual([301]);
      expect(options.testMode).toBe(true);
      expect(options.productOptions.redirectUrl).toContain(
        'https://mailshade.org/upgrade-success/?checkout_id=',
      );
      return ok({
        data: {
          attributes: {
            store_id: 493219,
            variant_id: 301,
            test_mode: true,
            url: 'https://mailshade.lemonsqueezy.com/checkout/custom/test',
          },
        },
      });
    });
    const checkout = await billing.checkout('monthly', TOKEN);
    expect(await billing.activate(checkout.checkoutId, TOKEN)).toMatchObject({
      ok: false,
      reason: 'order-not-ready',
    });
  });

  it('a signed paid order survives server restart and automatically yields the native key', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const message = event(checkout.checkoutId);
    await billing.webhook(message.raw, message.signature);
    const restarted = new LemonBilling(config, counter, () => NOW);
    const result = await restarted.activate(checkout.checkoutId, TOKEN);
    expect(result).toMatchObject({
      ok: true,
      key: KEY,
      productId: '201',
      expiresAt: new Date(NOW + 30 * DAY).toISOString(),
    });
    expect(sdk.activateLicense).toHaveBeenCalledWith(KEY, 'Mailshade');
  });

  it('rejects a forged signature and mismatched activation nonce', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const message = event(checkout.checkoutId);
    await expect(billing.webhook(message.raw, '0'.repeat(64))).rejects.toMatchObject({
      code: 'invalid-signature',
    });
    await billing.webhook(message.raw, message.signature);
    await expect(billing.activate(checkout.checkoutId, 'b'.repeat(72))).rejects.toMatchObject({
      code: 'activation-token-mismatch',
    });
    expect(sdk.listLicenseKeys).not.toHaveBeenCalled();
  });

  it('does not bind a paid order with different signed custom data', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const message = event(checkout.checkoutId, 'order_created', 'b'.repeat(72));
    await billing.webhook(message.raw, message.signature);
    expect(await billing.activate(checkout.checkoutId, TOKEN)).toMatchObject({
      ok: false,
      reason: 'order-not-ready',
    });
  });

  it('rejects another store, test/live mismatch and another SKU before native activation', async () => {
    const fixtures = seed();
    fixtures.order.store_id = 999;
    await expect(billing.validate(KEY)).rejects.toMatchObject({ code: 'license-product-mismatch' });
    fixtures.order.store_id = 493219;
    fixtures.order.test_mode = false;
    await expect(billing.validate(KEY)).rejects.toMatchObject({ code: 'license-product-mismatch' });
    fixtures.order.test_mode = true;
    fixtures.meta.variant_id = 304;
    await expect(billing.validate(KEY)).rejects.toMatchObject({ code: 'license-product-mismatch' });
    expect(sdk.activateLicense).not.toHaveBeenCalled();
  });

  it('returns pending while the native key has not been issued yet', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const message = event(checkout.checkoutId);
    await billing.webhook(message.raw, message.signature);
    sdk.listLicenseKeys.mockResolvedValueOnce(ok({ data: [] }));
    expect(await billing.activate(checkout.checkoutId, TOKEN)).toMatchObject({
      ok: false,
      reason: 'license-not-ready',
    });
  });

  it('expires abandoned checkouts after 48h and fails closed on corrupt durable state', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const later = new LemonBilling(config, counter, () => NOW + 3 * DAY);
    expect(await later.hasCheckout(checkout.checkoutId)).toBe(false);
    await fs.writeFile(path.join(directory, 'lemon-checkouts.json'), '{}');
    await expect(later.hasCheckout(checkout.checkoutId)).rejects.toMatchObject({
      code: 'checkout-state-unavailable',
    });
  });

  it('does not send an expired Lemon checkout to Polar when the client names its provider', async () => {
    const checkout = await billing.checkout('monthly', TOKEN);
    const polarFetch = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response('null', { status: 200 }));
    const app = buildApp({
      counter,
      secret: 'synthetic-polar-webhook-secret',
      founderProductId: 'synthetic-founders',
      polarAccessToken: 'synthetic-polar-api-token',
      polarOrganizationId: 'synthetic-organization',
      polarLicenseBenefitId: 'synthetic-license-benefit',
      polarFetch,
      lemon: config,
      now: () => (NOW + 3 * DAY) / 1000,
      rateLimitStore: { hit: () => 1 },
    });
    const activation = { checkoutId: checkout.checkoutId, activationToken: TOKEN };
    const postActivation = (body: typeof activation & { provider?: string }) =>
      app.request('/billing/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const current = await postActivation({ ...activation, provider: 'lemonsqueezy' });
    expect(current.status).toBe(404);
    expect(await current.json()).toEqual({ ok: false, error: 'checkout-not-found' });
    expect(polarFetch).not.toHaveBeenCalled();
    expect(sdk.getOrder).not.toHaveBeenCalled();

    const unknown = await postActivation({ ...activation, provider: 'another-provider' });
    expect(unknown.status).toBe(400);
    expect(polarFetch).not.toHaveBeenCalled();

    const legacy = await postActivation(activation);
    expect(legacy.status).toBe(404);
    const polar = await postActivation({ ...activation, provider: 'polar' });
    expect(polar.status).toBe(404);
    expect(polarFetch.mock.calls.map(([url]) => String(url))).toEqual([
      `https://api.polar.sh/v1/checkouts/${checkout.checkoutId}`,
      `https://api.polar.sh/v1/checkouts/${checkout.checkoutId}`,
    ]);
  });
});

describe('current paid entitlement and legacy coexistence', () => {
  it('does not grant an unpaid renewal even when the provider advances its next payment date', async () => {
    const fixtures = seed();
    fixtures.subscription.renews_at = new Date(NOW + 60 * DAY).toISOString();
    fixtures.subscription.status = 'past_due';
    fixtures.invoice.status = 'pending';
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
    fixtures.subscription.status = 'active';
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
    expect(sdk.activateLicense).not.toHaveBeenCalled();
    fixtures.invoice.status = 'paid';
    expect(await billing.validate(KEY)).toMatchObject({
      status: 'granted',
      expires_at: fixtures.subscription.renews_at,
    });
  });

  it('waits for the subscription invoice instead of granting an unproven period', async () => {
    sdk.listSubscriptionInvoices.mockResolvedValue(ok({ data: [] }));
    await expect(billing.validate(KEY)).rejects.toMatchObject({
      code: 'license-not-ready',
      status: 409,
    });
    expect(sdk.activateLicense).not.toHaveBeenCalled();
  });

  it('extends Pro from the renewed provider period and does not activate after its finite end', async () => {
    const fixtures = seed();
    fixtures.subscription.renews_at = new Date(NOW + 60 * DAY).toISOString();
    expect(await billing.validate(KEY)).toMatchObject({
      status: 'granted',
      expires_at: fixtures.subscription.renews_at,
    });
    fixtures.subscription.renews_at = new Date(NOW - 1).toISOString();
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
  });

  it('keeps cancelled subscriptions active only until the confirmed paid end', async () => {
    const fixtures = seed();
    fixtures.subscription.status = 'cancelled';
    fixtures.subscription.ends_at = new Date(NOW + DAY).toISOString();
    expect(await billing.validate(KEY)).toMatchObject({
      status: 'granted',
      expires_at: fixtures.subscription.ends_at,
    });
    fixtures.subscription.ends_at = new Date(NOW - 1).toISOString();
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
  });

  it('revokes a refunded renewal and a disabled native license', async () => {
    const fixtures = seed();
    fixtures.invoice.refunded = true;
    fixtures.invoice.refunded_amount = 399;
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
    fixtures.invoice.refunded = false;
    fixtures.license.disabled = 1;
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
  });

  it('preserves perpetual Lifetime and rejects a full order refund', async () => {
    const fixtures = seed('lifetime');
    expect(await billing.validate(KEY)).toMatchObject({
      status: 'granted',
      expires_at: null,
      meta: { lifetime: true },
    });
    fixtures.order.refunded = true;
    fixtures.order.refunded_amount = 399;
    expect(await billing.validate(KEY)).toMatchObject({ status: 'revoked' });
  });

  it('duplicate and out-of-order founder events use the existing durable counter', async () => {
    const fixtures = seed('founders');
    const checkout = await billing.checkout('founders', TOKEN);
    const message = event(checkout.checkoutId);
    await billing.webhook(message.raw, message.signature);
    await billing.webhook(message.raw, message.signature);
    expect((await counter.snapshot()).used).toBe(1);
    fixtures.order.status = 'refunded';
    fixtures.order.updated_at = new Date(NOW + 1000).toISOString();
    const refunded = event(checkout.checkoutId, 'order_refunded');
    await billing.webhook(refunded.raw, refunded.signature);
    await billing.webhook(message.raw, message.signature); // reads the current refunded order
    expect((await counter.snapshot()).used).toBe(0);
    await expect(billing.activate(checkout.checkoutId, TOKEN)).rejects.toMatchObject({
      code: 'license-not-active',
    });
  });

  it('opens only the verified Lemon customer portal', async () => {
    expect(await billing.portal(KEY)).toMatchObject({
      portalUrl: 'https://mailshade.lemonsqueezy.com/billing/test-customer',
    });
  });

  it('does not classify rate limits as an invalid license', async () => {
    sdk.validateLicense.mockResolvedValueOnce({
      error: new Error('rate limit'),
      statusCode: 429,
      data: { error: 'Too many requests' },
    });
    await expect(billing.validate(KEY)).rejects.toMatchObject({
      code: 'lemon-upstream-error',
      status: 502,
    });
  });

  it('legacy clients keep using Polar even when Lemon checkout is enabled', async () => {
    const polarFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          url: 'https://checkout.polar.sh/test',
        }),
        { status: 200 },
      ),
    );
    const app = buildApp({
      counter,
      secret: 'old-secret',
      founderProductId: 'old-founders',
      polarProductIds: { monthly: 'old-monthly' },
      polarAccessToken: 'old-api-token',
      polarFetch,
      lemon: config,
      rateLimitStore: { hit: () => 1 },
    });
    const legacy = await app.request('/billing/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'monthly', activationToken: TOKEN }),
    });
    expect(await legacy.json()).toMatchObject({ ok: true, url: 'https://checkout.polar.sh/test' });
    expect(sdk.createCheckout).not.toHaveBeenCalled();
    const modern = await app.request('/billing/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'monthly', activationToken: TOKEN, provider: 'lemonsqueezy' }),
    });
    expect(modern.status).toBe(200);
    expect(sdk.createCheckout).toHaveBeenCalledOnce();
  });
});
