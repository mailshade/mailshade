/**
 * Security fix tests — C.1 CORS whitelist, C.2 rate limiting, C.3 PII log scrubbing, C.4 UUID validation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp, InMemoryRateLimitStore, type RateLimitStore } from '../app.js';
import { FounderCounter } from '../founderCounter.js';

const SECRET = 'whsec_test_polar_secret';
const FOUNDERS_PRODUCT = 'prod_founders_lifetime_001';
const CHECKOUT_ID = '33333333-3333-4333-8333-333333333333';
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const BENEFIT_ID = '22222222-2222-4222-8222-222222222222';

async function mkTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-sec-'));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// ─── C.1: CORS whitelist ──────────────────────────────────────────────────────

describe('C.1: applyBillingCors — echo-back known origins', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
    const counter = new FounderCounter({ dataDir, limit: 1000 });
    app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarFetch: async () => jsonResponse({ customer_portal_url: null }),
      counter,
    });
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('OPTIONS /billing/checkout: echoes back https://mailshade.org', async () => {
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'OPTIONS',
      headers: { Origin: 'https://mailshade.org' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://mailshade.org');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('OPTIONS /billing/checkout: echoes back a valid chrome-extension origin', async () => {
    const extOrigin = 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef';
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'OPTIONS',
      headers: { Origin: extOrigin },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(extOrigin);
  });

  it('OPTIONS /billing/checkout: does NOT set ACAO for an unknown origin', async () => {
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.com' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('OPTIONS /billing/portal: echoes back https://mailshade.org', async () => {
    const res = await app.request('http://localhost/billing/portal', {
      method: 'OPTIONS',
      headers: { Origin: 'https://mailshade.org' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://mailshade.org');
  });

  it('OPTIONS /billing/portal: does NOT set ACAO for https://evil.com', async () => {
    const res = await app.request('http://localhost/billing/portal', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.com' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('OPTIONS /billing/activate: echoes back https://mailshade.org', async () => {
    const res = await app.request('http://localhost/billing/activate', {
      method: 'OPTIONS',
      headers: { Origin: 'https://mailshade.org' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://mailshade.org');
  });

  it('POST /billing/checkout: does NOT set ACAO header for evil.com', async () => {
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Origin: 'https://evil.com',
      },
      body: JSON.stringify({ plan: 'annual', activationToken: 'activation_token_1234567890' }),
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('chrome-extension origin with wrong length (31 chars) is NOT echoed back', async () => {
    const shortExt = 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcde'; // 31 chars
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'OPTIONS',
      headers: { Origin: shortExt },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

// ─── C.2: Rate limiting ───────────────────────────────────────────────────────

describe('C.2: /billing/* rate limiter — 10 req/min per IP', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  function makeStore(): RateLimitStore & { reset(): void } {
    const buckets = new Map<string, number[]>();
    let fakeNow = 0;
    return {
      reset() {
        buckets.clear();
        fakeNow = 0;
      },
      hit(key: string, windowMs: number): number {
        fakeNow += 1; // advance slightly each call so timestamps differ
        const cutoff = fakeNow - windowMs;
        const existing = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
        existing.push(fakeNow);
        buckets.set(key, existing);
        return existing.length;
      },
    };
  }

  function appWithStore(store: RateLimitStore): ReturnType<typeof buildApp> {
    const counter = new FounderCounter({ dataDir, limit: 1000 });
    return buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarFetch: async (input) => {
        const url = String(input);
        if (url.includes('/v1/checkouts/'))
          return jsonResponse({ id: CHECKOUT_ID, url: 'https://buy.polar.sh/x' });
        return jsonResponse({ items: [], pagination: { max_page: 1 } });
      },
      polarProductIds: {
        founders: FOUNDERS_PRODUCT,
        lifetime: 'prod_lifetime',
        annual: 'prod_annual',
        monthly: 'prod_monthly',
      },
      polarCheckoutSuccessUrl: 'https://mailshade.org/upgrade-success/',
      rateLimitStore: store,
      counter,
    });
  }

  async function hitBillingCheckout(
    app: ReturnType<typeof buildApp>,
    ip: string,
  ): Promise<Response> {
    return app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
      },
      body: JSON.stringify({ plan: 'annual', activationToken: 'activation_token_1234567890' }),
    });
  }

  it('first 10 requests from the same IP succeed (< 429)', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    for (let i = 0; i < 10; i++) {
      const res = await hitBillingCheckout(app, '1.2.3.4');
      expect(res.status).not.toBe(429);
    }
  });

  it('11th request from the same IP returns 429 with rate-limited error', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    for (let i = 0; i < 10; i++) {
      await hitBillingCheckout(app, '1.2.3.4');
    }
    const res = await hitBillingCheckout(app, '1.2.3.4');
    expect(res.status).toBe(429);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe('rate-limited');
    expect(typeof body.retry_after).toBe('number');
    expect(body.retry_after).toBeGreaterThan(0);
  });

  it('different IPs have independent counters', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    // exhaust ip1
    for (let i = 0; i < 10; i++) {
      await hitBillingCheckout(app, '1.2.3.4');
    }
    // ip2 should still succeed
    const res = await hitBillingCheckout(app, '5.6.7.8');
    expect(res.status).not.toBe(429);
  });

  it('uses the trusted proxy address instead of a spoofed first forwarded value', async () => {
    const keys: string[] = [];
    const store: RateLimitStore = {
      hit(key) {
        keys.push(key);
        return 1;
      },
    };
    const app = appWithStore(store);
    await app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-real-ip': '203.0.113.20',
        'x-forwarded-for': '198.51.100.1, 203.0.113.20',
      },
      body: JSON.stringify({ plan: 'annual', activationToken: 'activation_token_1234567890' }),
    });
    expect(keys).toEqual(['203.0.113.20']);
  });

  it('bounds the default in-memory rate-limit store', () => {
    let now = 1_000;
    const store = new InMemoryRateLimitStore(3, () => now++);
    store.hit('one', 60_000);
    store.hit('two', 60_000);
    store.hit('three', 60_000);
    store.hit('four', 60_000);
    expect(store.size).toBe(3);
  });

  it('/billing/activate is also rate-limited', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    for (let i = 0; i < 10; i++) {
      await app.request('http://localhost/billing/activate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' },
        body: JSON.stringify({
          checkoutId: CHECKOUT_ID,
          activationToken: 'activation_token_1234567890',
        }),
      });
    }
    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' },
      body: JSON.stringify({
        checkoutId: CHECKOUT_ID,
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(429);
  });

  it('/billing/portal is also rate-limited', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    for (let i = 0; i < 10; i++) {
      await app.request('http://localhost/billing/portal', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '7.7.7.7' },
        body: JSON.stringify({ licenseKey: 'MS-FOUNDER-KEY' }),
      });
    }
    const res = await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '7.7.7.7' },
      body: JSON.stringify({ licenseKey: 'MS-FOUNDER-KEY' }),
    });
    expect(res.status).toBe(429);
  });

  it('OPTIONS preflight requests are NOT rate-limited', async () => {
    const store = makeStore();
    const app = appWithStore(store);
    // Exhaust limit via POST
    for (let i = 0; i < 10; i++) {
      await hitBillingCheckout(app, '2.2.2.2');
    }
    // OPTIONS should still return 204 (not subject to rate limit)
    const res = await app.request('http://localhost/billing/checkout', {
      method: 'OPTIONS',
      headers: { 'x-forwarded-for': '2.2.2.2', Origin: 'https://mailshade.org' },
    });
    expect(res.status).toBe(204);
  });
});

// ─── C.3: PII scrubbing in console.error ─────────────────────────────────────

describe('C.3: console.error does not leak PII from Error objects', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('unhandled request errors log only a stable operation code', async () => {
    const logged: unknown[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logged.push(...args);
    });
    const counter = new FounderCounter({ dataDir, limit: 1000 });
    vi.spyOn(counter, 'snapshot').mockRejectedValue(
      new Error('email=user@example.com checkout=33333333-3333-4333-8333-333333333333'),
    );
    const app = buildApp({ secret: SECRET, founderProductId: FOUNDERS_PRODUCT, counter });

    const response = await app.request('http://localhost/polar/founder-quota');
    consoleSpy.mockRestore();

    const loggedStr = logged.join(' ');
    expect(response.status).toBe(500);
    expect(logged).toEqual(['[mailshade-webhook] unhandled-request-error']);
    expect(loggedStr).not.toContain('user@example.com');
    expect(loggedStr).not.toContain('33333333-3333-4333-8333-333333333333');
  });

  it('checkout create error logs only a stable operation code', async () => {
    const logged: unknown[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logged.push(...args);
    });

    const counter = new FounderCounter({ dataDir, limit: 1000 });
    const app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarProductIds: {
        founders: FOUNDERS_PRODUCT,
        lifetime: 'prod_lifetime',
        annual: 'prod_annual',
        monthly: 'prod_monthly',
      },
      polarCheckoutSuccessUrl: 'https://mailshade.org/upgrade-success/',
      polarFetch: async () => {
        throw new Error('customer_id=cus_sensitive email=user@example.com polar API error');
      },
      counter,
    });

    await app.request('http://localhost/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ plan: 'annual', activationToken: 'activation_token_1234567890' }),
    });

    consoleSpy.mockRestore();

    const loggedStr = logged.join(' ');
    expect(logged).toEqual(['[mailshade-webhook] checkout-create-failed']);
    expect(loggedStr).not.toContain('cus_sensitive');
    expect(loggedStr).not.toContain('user@example.com');
    expect(loggedStr).not.toContain('polar API error');
  });

  it('checkout activate error logs only a stable operation code', async () => {
    const logged: unknown[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logged.push(...args);
    });

    const counter = new FounderCounter({ dataDir, limit: 1000 });
    const app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarFetch: async () => {
        throw new Error('PII: product_id=prod_123 customer_id=cus_abc');
      },
      counter,
    });

    await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: CHECKOUT_ID,
        activationToken: 'activation_token_1234567890',
      }),
    });

    consoleSpy.mockRestore();

    const loggedStr = logged.join(' ');
    expect(logged).toEqual(['[mailshade-webhook] checkout-activate-failed']);
    expect(loggedStr).not.toContain('prod_123');
    expect(loggedStr).not.toContain('cus_abc');
  });

  it('billing portal error logs only a stable operation code', async () => {
    const logged: unknown[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      logged.push(...args);
    });

    const counter = new FounderCounter({ dataDir, limit: 1000 });
    const app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarFetch: async () => {
        throw new Error('license=MS-FOUNDER-KEY customer=cus_portal_sensitive');
      },
      counter,
    });

    await app.request('http://localhost/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: 'MS-FOUNDER-KEY' }),
    });

    consoleSpy.mockRestore();

    const loggedStr = logged.join(' ');
    expect(logged).toEqual(['[mailshade-webhook] billing-portal-lookup-failed']);
    expect(loggedStr).not.toContain('MS-FOUNDER-KEY');
    expect(loggedStr).not.toContain('cus_portal_sensitive');
  });
});

// ─── C.4: normalizeCheckoutId UUID validation ─────────────────────────────────

describe('C.4: normalizeCheckoutId — UUID validation', () => {
  let dataDir: string;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    dataDir = await mkTmpDir();
    const counter = new FounderCounter({ dataDir, limit: 1000 });
    app = buildApp({
      secret: SECRET,
      founderProductId: FOUNDERS_PRODUCT,
      polarAccessToken: 'tok',
      polarOrganizationId: ORG_ID,
      polarLicenseBenefitId: BENEFIT_ID,
      polarApiBaseUrl: 'https://polar.test',
      polarFetch: async () => jsonResponse({ items: [], pagination: { max_page: 1 } }),
      counter,
    });
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const validUuid = CHECKOUT_ID;

  it('accepts a valid UUID v4 checkout_id', async () => {
    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: validUuid,
        activationToken: 'activation_token_1234567890',
      }),
    });
    // Not 400 (validation passes, could be 404/503/202)
    expect(res.status).not.toBe(400);
  });

  it('rejects a non-UUID string as checkout_id (SQL injection attempt)', async () => {
    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: "' OR '1'='1",
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid-checkout-id' });
  });

  it('rejects a long arbitrary string as checkout_id', async () => {
    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        checkoutId: 'a'.repeat(201),
        activationToken: 'activation_token_1234567890',
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid-checkout-id' });
  });

  it('rejects an empty string checkout_id', async () => {
    const res = await app.request('http://localhost/billing/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ checkoutId: '', activationToken: 'activation_token_1234567890' }),
    });
    expect(res.status).toBe(400);
  });
});
