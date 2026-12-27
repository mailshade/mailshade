import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type AppConfig } from '../app.js';
import { FounderCounter } from '../founderCounter.js';
import { signForTesting } from '../signature.js';

const SECRET = 'whsec_test_polar_secret';
const FOUNDERS_PRODUCT = 'prod_founders_lifetime_001';
const OTHER_PRODUCT = 'prod_lifetime_main_002';
const FIXED_NOW = 1_700_500_000;
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const BENEFIT_ID = '22222222-2222-4222-8222-222222222222';
const CHECKOUT_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_ID = '55555555-5555-4555-8555-555555555555';

async function mkTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-srv-'));
}

interface PolarEventInit {
  type: string;
  productId?: string;
  orderId?: string;
  createdAt?: string;
}

function polarEvent(init: PolarEventInit): string {
  return JSON.stringify({
    type: init.type,
    data: {
      id: init.orderId ?? 'ord_default',
      product_id: init.productId ?? FOUNDERS_PRODUCT,
      created_at: init.createdAt ?? new Date(FIXED_NOW * 1000).toISOString(),
      status: 'paid',
    },
  });
}

interface PostInit {
  body: string;
  ts?: number;
  secret?: string;
  signature?: string;
  timestamp?: string;
  id?: string | null;
  omitSignature?: boolean;
}

function postWebhook(app: ReturnType<typeof buildApp>, init: PostInit): Promise<Response> {
  const ts = init.ts ?? FIXED_NOW;
  const signed = signForTesting(init.body, init.secret ?? SECRET, ts, 'evt_test');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (!init.omitSignature) {
    headers['webhook-signature'] = init.signature ?? signed.signature;
    headers['webhook-timestamp'] = init.timestamp ?? signed.timestamp;
    if (init.id !== null) {
      headers['webhook-id'] = init.id ?? signed.id ?? 'evt_test';
    }
  }
  return app.request('http://localhost/polar/webhook', {
    method: 'POST',
    headers,
    body: init.body,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('POST /polar/webhook', () => {
  let dataDir: string;
  let counter: FounderCounter;
  let app: ReturnType<typeof buildApp>;
  let config: AppConfig;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
    counter = new FounderCounter({ dataDir, limit: 1000 });
    config = {
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      counter,
      now: () => FIXED_NOW,
    };
    app = buildApp(config);
  });
  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('accepts a valid signature on order.created and returns founderCount=1', async () => {
    const body = polarEvent({ type: 'order.created', orderId: 'ord_1' });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.eventType).toBe('order.created');
    expect(json.founderCount).toBe(1);
    expect(json.deactivate).toBeUndefined();
  });

  it('returns 401 when the signature header is missing', async () => {
    const body = polarEvent({ type: 'order.created' });
    const res = await postWebhook(app, { body, omitSignature: true });
    expect(res.status).toBe(401);
  });

  it('returns 401 when the signature does not match the secret', async () => {
    const body = polarEvent({ type: 'order.created' });
    const res = await postWebhook(app, {
      body,
      signature: 'v1,deadbeefnotvalid',
    });
    expect(res.status).toBe(401);
  });

  it('returns 401 for a replayed delivery older than the window', async () => {
    const body = polarEvent({ type: 'order.created' });
    const res = await postWebhook(app, { body, ts: FIXED_NOW - 600 });
    expect(res.status).toBe(401);
  });

  it('does NOT increment for a non-Founders product (other lifetime tier)', async () => {
    const body = polarEvent({
      type: 'order.created',
      productId: OTHER_PRODUCT,
      orderId: 'ord_lifetime_1',
    });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.founderCounted).toBe(false);
    expect(json.founderCount).toBeUndefined();
    const snap = await counter.snapshot();
    expect(snap.used).toBe(0);
  });

  it('increments on subscription.created for the Founders product', async () => {
    const body = polarEvent({ type: 'subscription.created', orderId: 'sub_1' });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.founderCount).toBe(1);
  });

  it('the 1001st Founders purchase response includes deactivate:true', async () => {
    // Seed state to count=1000 directly on disk — exercising the actual
    // server.write path 1000 times would just measure fsync, not behaviour.
    await fs.writeFile(
      path.join(dataDir, 'founder-counter.json'),
      JSON.stringify({ count: 1000, lastUpdated: FIXED_NOW - 1, ledger: [] }),
    );
    const snapBefore = await counter.snapshot();
    expect(snapBefore.used).toBe(1000);

    const body = polarEvent({ type: 'order.created', orderId: 'ord_1001' });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.founderCount).toBe(1001);
    expect(json.deactivate).toBe(true);
  });

  it('refund of a Founders order decrements the counter and reports license.revoked', async () => {
    await counter.apply({
      ts: FIXED_NOW - 10,
      orderId: 'ord_refund_me',
      productId: FOUNDERS_PRODUCT,
      delta: 1,
      eventType: 'order.created',
    });
    const body = polarEvent({ type: 'order.refunded', orderId: 'ord_refund_me' });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.founderCount).toBe(0);
    expect(json.license).toEqual({ revoked: true });
    expect(json.deactivate).toBeUndefined();
  });

  it('refund.created without product_id resolves the original Founders order by order_id', async () => {
    await counter.apply({
      ts: FIXED_NOW - 10,
      orderId: 'ord_real_refund',
      productId: FOUNDERS_PRODUCT,
      delta: 1,
      eventType: 'order.created',
    });
    const body = JSON.stringify({
      type: 'refund.created',
      data: {
        id: 'ref_real_refund',
        order_id: 'ord_real_refund',
        created_at: new Date(FIXED_NOW * 1000).toISOString(),
      },
    });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.founderCount).toBe(0);
    expect(json.founderApplied).toBe(true);
    expect(json.license).toEqual({ revoked: true });
  });

  it('refund.created without a matching Founders order leaves the counter untouched', async () => {
    const body = JSON.stringify({
      type: 'refund.created',
      data: {
        id: 'ref_unknown',
        order_id: 'ord_unknown',
        created_at: new Date(FIXED_NOW * 1000).toISOString(),
      },
    });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.founderCounted).toBe(false);
    expect(json.founderCount).toBeUndefined();
    expect(json.license).toEqual({ revoked: true });
    const snap = await counter.snapshot();
    expect(snap.used).toBe(0);
  });

  it('keeps a product-less refund-before-purchase tombstone order-independent', async () => {
    const refundBody = JSON.stringify({
      type: 'refund.created',
      data: {
        id: 'ref_before_purchase',
        order_id: 'ord_delayed_founder',
        created_at: new Date((FIXED_NOW - 1) * 1000).toISOString(),
      },
    });
    const refund = await postWebhook(app, { body: refundBody, ts: FIXED_NOW - 1 });
    expect(refund.status).toBe(200);
    expect(await refund.json()).toMatchObject({
      ok: true,
      founderCounted: false,
      license: { revoked: true },
    });

    const purchaseBody = polarEvent({
      type: 'order.created',
      orderId: 'ord_delayed_founder',
    });
    const purchase = await postWebhook(app, { body: purchaseBody });
    expect(purchase.status).toBe(200);
    expect(await purchase.json()).toMatchObject({
      ok: true,
      founderCount: 0,
      founderApplied: true,
    });
    expect(await counter.snapshot()).toEqual({ used: 0, limit: 1000, remaining: 1000 });
  });

  it('a non-Founders refund still surfaces license.revoked without touching the counter', async () => {
    const body = polarEvent({
      type: 'subscription.canceled',
      productId: OTHER_PRODUCT,
      orderId: 'sub_lifetime_x',
    });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.license).toEqual({ revoked: true });
    expect(json.founderCount).toBeUndefined();
  });

  it('unknown event types are 200 ignored:true (Polar would retry on non-2xx)', async () => {
    const body = polarEvent({ type: 'checkout.created' });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ignored).toBe(true);
    expect(json.eventType).toBe('checkout.created');
  });

  it('returns 400 on signed-but-invalid JSON', async () => {
    const body = 'not-json-{{{';
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(400);
  });

  it('returns 400 on a Founders event missing the order id', async () => {
    const body = JSON.stringify({
      type: 'order.created',
      data: { product_id: FOUNDERS_PRODUCT, created_at: new Date(FIXED_NOW * 1000).toISOString() },
    });
    const res = await postWebhook(app, { body });
    expect(res.status).toBe(400);
  });

  it('returns 503 and preserves a corrupt founder ledger for operator recovery', async () => {
    const file = path.join(dataDir, 'founder-counter.json');
    const corrupt = '{broken-ledger';
    await fs.writeFile(file, corrupt);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const body = polarEvent({ type: 'order.created', orderId: 'ord_retry_later' });
      const res = await postWebhook(app, { body });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ ok: false, error: 'founder-ledger-unavailable' });
      expect(await fs.readFile(file, 'utf8')).toBe(corrupt);
      expect(consoleSpy.mock.calls).toEqual([['[mailshade-webhook] founder-ledger-unavailable']]);
    } finally {
      consoleSpy.mockRestore();
    }
  });
});

describe('GET /healthz', () => {
  it('returns 200 {status:"ok"}', async () => {
    const dataDir = await mkTmpDir();
    try {
      const app = buildApp({
        secret: SECRET,
        founderProductId: FOUNDERS_PRODUCT,
        counter: new FounderCounter({ dataDir }),
      });
      const res = await app.request('http://localhost/healthz');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toEqual({ status: 'ok' });
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('GET /polar/founder-quota', () => {
  it('returns {used, limit:1000, remaining}', async () => {
    const dataDir = await mkTmpDir();
    try {
      await fs.writeFile(
        path.join(dataDir, 'founder-counter.json'),
        JSON.stringify({ count: 17, lastUpdated: 1, ledger: [] }),
      );
      const counter = new FounderCounter({ dataDir, limit: 1000 });
      const app = buildApp({
        secret: SECRET,
        founderProductId: FOUNDERS_PRODUCT,
        counter,
      });
      const res = await app.request('http://localhost/polar/founder-quota');
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      const json = await res.json();
      expect(json).toEqual({ used: 17, limit: 1000, remaining: 983 });
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('returns 503 instead of silently reporting zero for a corrupt ledger', async () => {
    const dataDir = await mkTmpDir();
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const counter = new FounderCounter({ dataDir, limit: 1000 });
      await fs.writeFile(path.join(dataDir, 'founder-counter.json'), '{broken-ledger');
      const app = buildApp({
        secret: SECRET,
        founderProductId: FOUNDERS_PRODUCT,
        counter,
      });
      const res = await app.request('http://localhost/polar/founder-quota');
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ ok: false, error: 'founder-ledger-unavailable' });
    } finally {
      consoleSpy.mockRestore();
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('billing checkout activation', () => {
  let dataDir: string;
  let counter: FounderCounter;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
    counter = new FounderCounter({ dataDir, limit: 1000 });
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  function appWithPolar(
    fetchImpl: typeof fetch,
    polarApiBaseUrl = 'https://polar.test',
    polarRequestTimeoutMs?: number,
  ): ReturnType<typeof buildApp> {
    return buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarProductIds: {
        founders: FOUNDERS_PRODUCT,
        lifetime: OTHER_PRODUCT,
        annual: 'prod_annual',
        monthly: 'prod_monthly',
      },
      polarAccessToken: 'polar_oat_test',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl,
      polarRequestTimeoutMs,
      polarCheckoutSuccessUrl: 'https://mailshade.org/upgrade-success/',
      polarFetch: fetchImpl,
      counter,
    });
  }

  it('keeps the legacy checkout-license route from exposing keys', async () => {
    const app = appWithPolar(async () => jsonResponse({}));
    const res = await app.request(
      `http://localhost/polar/checkout-license?checkout_id=${CHECKOUT_ID}`,
    );
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'checkout-license-replaced-by-billing-activate',
    });
  });

  it('rejects missing or malformed legacy checkout_id before the 410', async () => {
    const app = appWithPolar(async () => jsonResponse({}));
    const res = await app.request('http://localhost/polar/checkout-license?checkout_id=bad');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid-checkout-id' });
  });

  it('creates a Polar checkout with activation-token metadata', async () => {
    const seen: Array<{ url: string; init?: RequestInit; body: Record<string, unknown> }> = [];
    const app = appWithPolar(async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seen.push({ url: String(input), init, body });
      return jsonResponse({
        id: CHECKOUT_ID,
        url: 'https://buy.polar.sh/session_123',
      });
    });

    const res = await app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.4, 10.0.0.1',
      },
      body: JSON.stringify({
        plan: 'annual',
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      url: 'https://buy.polar.sh/session_123',
      checkoutId: CHECKOUT_ID,
    });
    expect(seen[0]?.url).toBe('https://polar.test/v1/checkouts/');
    expect(seen[0]?.init?.method).toBe('POST');
    expect(seen[0]?.body).toEqual({
      products: ['prod_annual'],
      success_url: 'https://mailshade.org/upgrade-success/?checkout_id={CHECKOUT_ID}',
      // X-Real-IP is overwritten by our trusted nginx hop; a client can
      // prepend arbitrary values to X-Forwarded-For, so the service must not
      // forward that first value to Polar.
      customer_ip_address: '10.0.0.1',
      metadata: {
        mailshade_activation_token: 'activation_token_1234567890',
        mailshade_plan: 'annual',
      },
    });
  });

  it('accepts POLAR_API_BASE values with the /v1 suffix without doubling it', async () => {
    const seenUrls: string[] = [];
    const app = appWithPolar(async (input) => {
      seenUrls.push(String(input));
      return jsonResponse({
        id: CHECKOUT_ID,
        url: 'https://buy.polar.sh/session_123',
      });
    }, 'https://sandbox-api.polar.sh/v1');

    const res = await app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        plan: 'monthly',
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(200);
    expect(seenUrls).toEqual(['https://sandbox-api.polar.sh/v1/checkouts/']);
  });

  it('aborts a stalled Polar request at the configured deadline', async () => {
    let observedSignal: AbortSignal | null = null;
    const fetchImpl: typeof fetch = async (_input, init) => {
      observedSignal = init?.signal ?? null;
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener('abort', () => reject(observedSignal?.reason), {
          once: true,
        });
      });
    };
    const app = appWithPolar(fetchImpl, 'https://polar.test', 10);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await app.request('http://localhost/billing/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          plan: 'monthly',
          activationToken: 'activation_token_1234567890',
        }),
      });

      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ ok: false, error: 'polar-upstream-error' });
      expect(observedSignal?.aborted).toBe(true);
      expect(consoleSpy.mock.calls).toEqual([['[mailshade-webhook] checkout-create-failed']]);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('rejects checkout activation when the local token does not match metadata', async () => {
    const app = appWithPolar(async (input) => {
      expect(String(input)).toBe(`https://polar.test/v1/checkouts/${CHECKOUT_ID}`);
      return jsonResponse({
        id: CHECKOUT_ID,
        status: 'succeeded',
        metadata: { mailshade_activation_token: 'expected_token_1234567890' },
      });
    });

    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: CHECKOUT_ID,
        activationToken: 'wrong_activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: 'activation-token-mismatch' });
  });

  it('returns pending while the checkout is paid but the license key is not issued yet', async () => {
    const app = appWithPolar(async (input) => {
      const url = String(input);
      if (url === `https://polar.test/v1/checkouts/${CHECKOUT_ID}`) {
        return jsonResponse({
          id: CHECKOUT_ID,
          status: 'succeeded',
          customer_id: CUSTOMER_ID,
          metadata: { mailshade_activation_token: 'activation_token_1234567890' },
        });
      }
      if (url.startsWith('https://polar.test/v1/orders?')) {
        return jsonResponse({
          items: [
            {
              id: ORDER_ID,
              status: 'paid',
              paid: true,
              checkout_id: CHECKOUT_ID,
              customer_id: CUSTOMER_ID,
              product_id: FOUNDERS_PRODUCT,
            },
          ],
          pagination: { max_page: 1 },
        });
      }
      if (url.startsWith('https://polar.test/v1/license-keys/?')) {
        return jsonResponse({ items: [], pagination: { max_page: 1 } });
      }
      return jsonResponse({ error: 'unexpected-url', url }, 500);
    });

    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: CHECKOUT_ID,
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      ok: false,
      state: 'pending',
      reason: 'license-not-ready',
    });
  });

  it('returns the granted Mailshade license only after checkout and local token match', async () => {
    const seenUrls: string[] = [];
    const app = appWithPolar(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url === `https://polar.test/v1/checkouts/${CHECKOUT_ID}`) {
        return jsonResponse({
          id: CHECKOUT_ID,
          status: 'succeeded',
          customer_id: CUSTOMER_ID,
          product_id: FOUNDERS_PRODUCT,
          metadata: { mailshade_activation_token: 'activation_token_1234567890' },
        });
      }
      if (url.startsWith('https://polar.test/v1/orders?')) {
        expect(url).toContain(`organization_id=${ORG_ID}`);
        expect(url).toContain(`checkout_id=${CHECKOUT_ID}`);
        return jsonResponse({
          items: [
            {
              id: ORDER_ID,
              status: 'paid',
              paid: true,
              checkout_id: CHECKOUT_ID,
              customer_id: CUSTOMER_ID,
              product_id: FOUNDERS_PRODUCT,
              product: { id: FOUNDERS_PRODUCT, name: 'Mailshade Founders Lifetime' },
            },
          ],
          pagination: { max_page: 1 },
        });
      }
      if (url.startsWith('https://polar.test/v1/license-keys/?')) {
        expect(url).toContain(`organization_id=${ORG_ID}`);
        expect(url).toContain(`benefit_id=${BENEFIT_ID}`);
        return jsonResponse({
          items: [
            {
              id: 'lk_1',
              customer_id: 'someone_else',
              key: 'NOPE',
              status: 'granted',
            },
            {
              id: 'lk_2',
              customer_id: CUSTOMER_ID,
              key: 'MS-FOUNDER-KEY',
              display_key: 'MS-****-KEY',
              status: 'granted',
              expires_at: null,
            },
          ],
          pagination: { max_page: 1 },
        });
      }
      return jsonResponse({ error: 'unexpected-url', url }, 500);
    });

    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: CHECKOUT_ID,
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      checkoutId: CHECKOUT_ID,
      orderId: ORDER_ID,
      productId: FOUNDERS_PRODUCT,
      productName: 'Mailshade Founders Lifetime',
      key: 'MS-FOUNDER-KEY',
      displayKey: 'MS-****-KEY',
      expiresAt: null,
    });
    expect(seenUrls.length).toBe(3);
  });
});

describe('POST /billing/portal', () => {
  let dataDir: string;
  let counter: FounderCounter;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
    counter = new FounderCounter({ dataDir, limit: 1000 });
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  function appWithPolar(fetchImpl: typeof fetch): ReturnType<typeof buildApp> {
    return buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'polar_oat_test',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarPublicPortalUrl: 'https://polar.test/mailshade/portal',
      polarFetch: fetchImpl,
      counter,
    });
  }

  it('rejects missing or malformed license keys', async () => {
    const app = appWithPolar(async () => jsonResponse({}));
    const res = await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: 'bad key' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'invalid-license-key',
      fallbackUrl: 'https://polar.test/mailshade/portal',
    });
  });

  it('returns fallback portal URL when Polar portal env is not configured', async () => {
    const app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarPublicPortalUrl: 'https://polar.test/mailshade/portal',
      counter,
    });
    const res = await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: 'MS-FOUNDER-KEY' }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'polar-portal-not-configured',
      fallbackUrl: 'https://polar.test/mailshade/portal',
    });
  });

  it('creates a Polar customer-session URL from the local license key', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const app = appWithPolar(async (input, init) => {
      const url = String(input);
      seen.push({ url, init });
      if (url.startsWith('https://polar.test/v1/license-keys/?')) {
        expect(url).toContain(`organization_id=${ORG_ID}`);
        expect(url).toContain(`benefit_id=${BENEFIT_ID}`);
        return jsonResponse({
          items: [
            {
              id: 'lk_1',
              customer_id: CUSTOMER_ID,
              key: 'MS-FOUNDER-KEY',
              status: 'granted',
            },
          ],
          pagination: { max_page: 1 },
        });
      }
      if (url === 'https://polar.test/v1/customer-sessions') {
        expect(init?.method).toBe('POST');
        expect(init?.body).toBe(
          JSON.stringify({
            customer_id: CUSTOMER_ID,
            return_url: 'https://mailshade.org/',
          }),
        );
        return jsonResponse({
          customer_portal_url: 'https://polar.test/customer-session/session_123',
        });
      }
      return jsonResponse({ error: 'unexpected-url', url }, 500);
    });

    const res = await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: 'ms-founder-key' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      portalUrl: 'https://polar.test/customer-session/session_123',
      fallbackUrl: 'https://polar.test/mailshade/portal',
    });
    expect(seen.map((item) => item.url)).toEqual([
      expect.stringContaining('https://polar.test/v1/license-keys/?'),
      'https://polar.test/v1/customer-sessions',
    ]);
  });

  it('falls back when the matching license is revoked', async () => {
    const app = appWithPolar(async (input) => {
      const url = String(input);
      if (url.startsWith('https://polar.test/v1/license-keys/?')) {
        return jsonResponse({
          items: [
            {
              id: 'lk_revoked',
              customer_id: CUSTOMER_ID,
              key: 'MS-REVOKED-KEY',
              status: 'revoked',
            },
          ],
          pagination: { max_page: 1 },
        });
      }
      return jsonResponse({ error: 'unexpected-url', url }, 500);
    });
    const res = await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: 'MS-REVOKED-KEY' }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'license-not-active',
      fallbackUrl: 'https://polar.test/mailshade/portal',
    });
  });
});
