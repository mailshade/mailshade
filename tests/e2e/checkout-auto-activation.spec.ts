/**
 * Checkout success auto-activation.
 *
 * Loads the built extension, serves the first-party success page at the real
 * mailshade.org origin, returns a fixture checkout activation response from
 * auth, and verifies the content-script bridge activates Pro through the
 * production background `billing:activate` path.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Worker } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const sourceBuildDir = path.resolve(repoRoot, '.output/chrome-mv3');
let extensionBuildDir = sourceBuildDir;
const checkoutId = '33333333-3333-4333-8333-333333333333';
const activationToken = 'activation_token_e2e_checkout_1234567890';
const fakeKey = 'MAILSHADE-E2E-CHECKOUT-0001';

test.describe('checkout auto-activation', () => {
  let ctx: BrowserContext;
  let userDataDir: string;

  test.beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-checkout-e2e-'));
    extensionBuildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-checkout-extension-'));
    await fs.cp(sourceBuildDir, extensionBuildDir, { recursive: true });

    // This fixture promotes the optional first-party grant to a pre-granted
    // host permission. Production obtains the same grant from the explicit
    // checkout gesture; the bridge itself is still registered dynamically.
    const manifestPath = path.join(extensionBuildDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      host_permissions?: string[];
      optional_host_permissions?: string[];
    };
    manifest.host_permissions = [
      ...new Set([...(manifest.host_permissions ?? []), 'https://mailshade.org/*']),
    ];
    manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
      (origin) => origin !== 'https://mailshade.org/*',
    );
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    ctx = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionBuildDir}`,
        `--load-extension=${extensionBuildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    const sw = await getServiceWorker(ctx, userDataDir);
    await expect
      .poll(
        () =>
          sw.evaluate(async () =>
            (
              await chrome.scripting.getRegisteredContentScripts({
                ids: ['mailshade-checkout-success'],
              })
            ).some((script) => script.id === 'mailshade-checkout-success'),
          ),
        { timeout: 8_000 },
      )
      .toBe(true);

    await sw.evaluate(
      async ({
        key,
        checkoutId,
        activationToken,
      }: {
        key: string;
        checkoutId: string;
        activationToken: string;
      }) => {
        const g = globalThis as unknown as {
          __MAILSHADE_E2E_POLAR_VALIDATE_COUNT__?: number;
          __MAILSHADE_E2E_ACTIVATE_COUNT__?: number;
          fetch: typeof fetch;
        };
        g.__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__ = 0;
        g.__MAILSHADE_E2E_ACTIVATE_COUNT__ = 0;

        await chrome.storage.local.set({
          'mailshade.pendingCheckoutActivation': {
            activationToken,
            checkoutId,
            plan: 'founders',
            createdAt: Date.now(),
          },
        });

        const originalFetch = g.fetch.bind(globalThis);
        g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url === 'https://auth.mailshade.org/billing/activate') {
            g.__MAILSHADE_E2E_ACTIVATE_COUNT__ = (g.__MAILSHADE_E2E_ACTIVATE_COUNT__ ?? 0) + 1;
            const bodyText = typeof init?.body === 'string' ? init.body : '';
            const body = bodyText
              ? (JSON.parse(bodyText) as { checkoutId?: string; activationToken?: string })
              : {};
            if (body.checkoutId !== checkoutId || body.activationToken !== activationToken) {
              return new Response(
                JSON.stringify({ ok: false, error: 'activation-token-mismatch' }),
                {
                  status: 403,
                  headers: { 'content-type': 'application/json' },
                },
              );
            }
            // Real provider lookups can exceed the page's 3.5-second detection
            // timeout. The bridge must acknowledge work before the final result.
            await new Promise((resolve) => setTimeout(resolve, 4000));
            return new Response(
              JSON.stringify({
                ok: true,
                checkoutId,
                orderId: 'order_checkout_e2e',
                productId: 'mailshade_founders_lifetime',
                productName: 'Mailshade Founders Lifetime',
                key,
                displayKey: 'MAILSHADE-E2E-****',
                expiresAt: null,
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              },
            );
          }
          if (url === 'https://api.polar.sh/v1/customer-portal/license-keys/validate') {
            g.__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__ =
              (g.__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__ ?? 0) + 1;
            const bodyText = typeof init?.body === 'string' ? init.body : '';
            const body = bodyText
              ? (JSON.parse(bodyText) as { key?: string; organization_id?: string })
              : {};
            if (body.organization_id !== 'b824d739-287b-4020-817d-00aeb7645302') {
              throw new Error('Packed checkout activation is missing the production organization');
            }
            if (body.key !== key) {
              return new Response(JSON.stringify({ status: 'revoked' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(
              JSON.stringify({
                id: 'lk_checkout_e2e',
                status: 'granted',
                expires_at: null,
                product_id: 'mailshade_founders_lifetime',
                metadata: { founder: true, lifetime: true },
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              },
            );
          }
          if (url === 'https://auth.mailshade.org/billing/license/validate') {
            g.__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__ =
              (g.__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__ ?? 0) + 1;
            const body = JSON.parse(String(init?.body)) as { key?: string };
            return new Response(
              JSON.stringify({
                provider: 'lemonsqueezy',
                status: body.key === key ? 'granted' : 'revoked',
                expires_at: null,
                product_id: 'mailshade_founders_lifetime',
                meta: { founder: true, lifetime: true },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return originalFetch(input, init);
        }) as typeof fetch;
      },
      { key: fakeKey, checkoutId, activationToken },
    );

    await routeSuccessPage(ctx);
  });

  test.afterEach(async () => {
    await ctx?.close();
    if (userDataDir) await fs.rm(userDataDir, { recursive: true, force: true });
    if (extensionBuildDir) await fs.rm(extensionBuildDir, { recursive: true, force: true });
  });

  test('success page waits for a slow checkout and activates the installed extension', async () => {
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      consoleErrors.push(err.message);
    });

    await page.goto(`https://mailshade.org/upgrade-success/?checkout_id=${checkoutId}`);

    await expect(page.locator('#activation-status')).toHaveText(
      'Mailshade Pro is active in your browser.',
      { timeout: 15_000 },
    );
    await expect(page.locator('#manual-activation')).toBeHidden();

    const sw = await getServiceWorker(ctx, userDataDir);
    const stored = (await sw.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get('mailshade.license', (got) => resolve(got));
        }),
    )) as {
      'mailshade.license'?: {
        licenseKey?: string;
        licenseIsFounder?: boolean;
        licenseIsLifetime?: boolean;
        licenseRevoked?: boolean;
        licenseProvider?: string;
      };
    };

    expect(stored['mailshade.license']?.licenseKey).toBe(fakeKey);
    expect(stored['mailshade.license']?.licenseIsFounder).toBe(true);
    expect(stored['mailshade.license']?.licenseIsLifetime).toBe(true);
    expect(stored['mailshade.license']?.licenseRevoked).toBe(false);
    expect(stored['mailshade.license']?.licenseProvider).toBe(
      process.env.VITE_BILLING_PROVIDER === 'lemonsqueezy' ? 'lemonsqueezy' : undefined,
    );

    const validateCount = await sw.evaluate(
      () =>
        (globalThis as unknown as { __MAILSHADE_E2E_POLAR_VALIDATE_COUNT__?: number })
          .__MAILSHADE_E2E_POLAR_VALIDATE_COUNT__,
    );
    expect(validateCount).toBe(1);
    const activateCount = await sw.evaluate(
      () =>
        (globalThis as unknown as { __MAILSHADE_E2E_ACTIVATE_COUNT__?: number })
          .__MAILSHADE_E2E_ACTIVATE_COUNT__,
    );
    expect(activateCount).toBe(1);
    expect(consoleErrors).toEqual([]);

    await page.close();
  });

  test('delayed order confirmation activates Pro within the production request limit', async () => {
    const sw = await getServiceWorker(ctx, userDataDir);
    await sw.evaluate(
      async ({ checkoutId, activationToken }) => {
        await chrome.storage.local.remove('mailshade.license');
        await chrome.storage.local.set({
          'mailshade.pendingCheckoutActivation': {
            checkoutId,
            activationToken,
            plan: 'founders',
            createdAt: Date.now(),
          },
        });
        const originalFetch = globalThis.fetch.bind(globalThis);
        const started = Date.now();
        const hits = [started]; // The checkout request also consumes one hit.
        const state = { limited: false };
        Object.assign(globalThis, { __MAILSHADE_DELAYED_ORDER_TEST__: state });
        globalThis.fetch = async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (
            url === 'https://auth.mailshade.org/billing/activate' ||
            url === 'https://auth.mailshade.org/billing/license/validate'
          ) {
            const now = Date.now();
            while (hits[0] !== undefined && hits[0] < now - 60_000) hits.shift();
            hits.push(now);
            if (hits.length > 10) {
              state.limited = true;
              return new Response(JSON.stringify({ ok: false, error: 'rate-limited' }), {
                status: 429,
              });
            }
            if (url.endsWith('/activate') && now - started < 31_000) {
              return new Response(JSON.stringify({ ok: false, state: 'pending' }), { status: 202 });
            }
          }
          return originalFetch(input, init);
        };
      },
      { checkoutId, activationToken },
    );

    const page = await ctx.newPage();
    await page.goto(`https://mailshade.org/upgrade-success/?checkout_id=${checkoutId}`);
    await expect(page.locator('#activation-status')).toHaveText(
      'Mailshade Pro is active in your browser.',
      { timeout: 50_000 },
    );
    expect(
      await sw.evaluate(
        () =>
          (globalThis as unknown as { __MAILSHADE_DELAYED_ORDER_TEST__: { limited: boolean } })
            .__MAILSHADE_DELAYED_ORDER_TEST__.limited,
      ),
    ).toBe(false);
    const license = await sw.evaluate(
      async () => (await chrome.storage.local.get('mailshade.license'))['mailshade.license'],
    );
    expect(license.licenseKey).toBe(fakeKey);
    expect(license.licenseRevoked).toBe(false);
    await page.close();
  });

  test('retries a known Lemon checkout without sending its key to Polar', async () => {
    const sw = await getServiceWorker(ctx, userDataDir);
    await sw.evaluate(
      async ({ checkoutId, activationToken }) => {
        await chrome.storage.local.remove('mailshade.license');
        await chrome.storage.local.set({
          'mailshade.pendingCheckoutActivation': {
            checkoutId,
            activationToken,
            plan: 'founders',
            provider: 'lemonsqueezy',
            createdAt: Date.now(),
          },
        });

        const counts = { lemon: 0, polar: 0, activationProviders: [] as string[] };
        Object.assign(globalThis, {
          __MAILSHADE_BILLING_PROVIDER__: 'lemonsqueezy',
          __MAILSHADE_CHECKOUT_PROVIDER_TEST__: counts,
        });
        const originalFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (
            url === 'https://auth.mailshade.org/billing/activate' &&
            typeof init?.body === 'string'
          ) {
            const body = JSON.parse(init.body) as { provider?: string };
            counts.activationProviders.push(body.provider ?? 'omitted');
          }
          if (url === 'https://auth.mailshade.org/billing/license/validate') {
            counts.lemon++;
            if (counts.lemon === 1) return new Response(null, { status: 404 });
          }
          if (url === 'https://api.polar.sh/v1/customer-portal/license-keys/validate') {
            counts.polar++;
          }
          return originalFetch(input, init);
        };
      },
      { checkoutId, activationToken },
    );

    const page = await ctx.newPage();
    await page.goto(`https://mailshade.org/upgrade-success/?checkout_id=${checkoutId}`);
    await expect(page.locator('#activation-status')).toHaveText(
      'Mailshade Pro is active in your browser.',
      { timeout: 30_000 },
    );
    expect(
      await sw.evaluate(
        () =>
          (
            globalThis as unknown as {
              __MAILSHADE_CHECKOUT_PROVIDER_TEST__: {
                lemon: number;
                polar: number;
                activationProviders: string[];
              };
            }
          ).__MAILSHADE_CHECKOUT_PROVIDER_TEST__,
      ),
    ).toEqual({ lemon: 2, polar: 0, activationProviders: ['lemonsqueezy', 'lemonsqueezy'] });
    await expect(page.locator('#manual-activation')).toBeHidden();
    await page.close();
  });

  test('keeps the selected price and waits for a separate USD checkout choice', async () => {
    const testInfo = test.info();
    const sw = await getServiceWorker(ctx, userDataDir);
    const origin = `chrome-extension://${new URL(sw.url()).host}`;
    const fixtureUrl = `${origin}/options.html#general`;
    type CheckoutRequest = { currency?: string; expectedAmount?: number; activationToken: string };
    type WorkerGlobals = typeof globalThis & { regionalCheckoutCalls: CheckoutRequest[] };
    const checkoutCalls = () =>
      sw.evaluate(() => (globalThis as WorkerGlobals).regionalCheckoutCalls);
    await sw.evaluate(
      ({ checkoutId, fixtureUrl }) => {
        const globals = globalThis as WorkerGlobals;
        globals.regionalCheckoutCalls = [];
        const previousFetch = globals.fetch.bind(globalThis);
        globals.fetch = (async (input, init) => {
          if (String(input) !== 'https://auth.mailshade.org/billing/checkout') {
            return previousFetch(input, init);
          }
          const payload = JSON.parse(String(init?.body)) as CheckoutRequest;
          globals.regionalCheckoutCalls.push(payload);
          const ok = payload.currency === 'usd' && payload.expectedAmount === 3145;
          return new Response(
            JSON.stringify(
              ok
                ? { ok: true, url: fixtureUrl, checkoutId, provider: 'polar' }
                : { ok: false, error: 'checkout-price-unavailable' },
            ),
            { status: ok ? 200 : 503 },
          );
        }) as typeof fetch;
      },
      { checkoutId, fixtureUrl },
    );
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    let releaseFirstQuote!: () => void;
    const waitForFirstQuote = new Promise<void>((resolve) => {
      releaseFirstQuote = resolve;
    });
    let regionalReads = 0;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'language', { value: 'en-US' });
      // Native permission UI is outside this checkout test. The quote itself
      // still runs with the auth origin optional and without credentials.
      Object.defineProperty(chrome.permissions, 'request', {
        value: (_: unknown, done?: (granted: boolean) => void) => {
          done?.(true);
          return Promise.resolve(true);
        },
      });
    });
    await page.route(
      (url) => url.origin === 'https://auth.mailshade.org' && url.pathname === '/billing/checkout',
      async (route) => {
        const country = new URL(route.request().url()).searchParams.get('country');
        const quotes: Record<string, { amount: number; currency: string }> = {
          DE: { amount: 2500, currency: 'eur' },
          ID: { amount: 52663000, currency: 'idr' },
          JP: { amount: 4599, currency: 'jpy' },
          MX: { amount: 52256, currency: 'mxn' },
          US: { amount: 3145, currency: 'usd' },
        };
        const quote = quotes[country ?? 'US'];
        expect(quote).toBeDefined();
        if (country === 'DE' && ++regionalReads === 1) {
          await waitForFirstQuote;
          await route.fulfill({
            status: 503,
            headers: { 'Access-Control-Allow-Origin': origin },
            json: { available: false, prices: {} },
          });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: { 'Access-Control-Allow-Origin': origin },
          json: {
            available: true,
            prices: {
              annual: quote,
            },
          },
        });
      },
    );
    await page.goto(`${origin}/options.html#upgrade`);
    const annual = page.getByTestId('pricing-cta-annual');
    const price = page.getByTestId('pricing-price-annual');
    const country = page.getByLabel('Billing country or region', { exact: true });
    await expect(country).toHaveValue('US');
    await expect(country.locator('option')).toHaveCount(55);
    await expect(price).toHaveText(/USD\s31\.45/);
    for (const [code, quote] of [
      ['JP', /JPY\s4,599/],
      ['MX', /MXN\s522\.56/],
      ['ID', /IDR\s526,630/],
      ['', /USD\s31\.45/],
    ] as const) {
      await country.selectOption(code);
      await expect(price).toHaveText(quote);
    }
    await country.focus();
    await country.selectOption('DE');
    await expect(country).toBeFocused();
    await expect(annual).toBeDisabled();
    await expect(price).toHaveText('—');
    releaseFirstQuote();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    await expect(annual).toBeDisabled();
    expect(await checkoutCalls()).toHaveLength(0);
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(country).toBeFocused();
    await expect(price).toHaveText(/EUR\s25/);
    await expect(country).toBeFocused();
    await expect(page.getByTestId('pricing-cta-lifetime')).toBeDisabled();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await country.scrollIntoViewIfNeeded();
      const countryScreenshot = testInfo.outputPath(`billing-country-${width}.png`);
      const priceScreenshot = testInfo.outputPath(`selected-price-${width}.png`);
      await page.screenshot({ path: countryScreenshot });
      await page.getByTestId('pricing-card-annual').screenshot({ path: priceScreenshot });
      await testInfo.attach(`billing-country-${width}`, {
        path: countryScreenshot,
        contentType: 'image/png',
      });
      await testInfo.attach(`selected-price-${width}`, {
        path: priceScreenshot,
        contentType: 'image/png',
      });
    }
    await annual.click();
    const usd = page.getByTestId('checkout-use-usd');
    await expect(usd).toBeFocused();
    await expect(usd).toHaveText(/USD\s31\.45/);
    expect(await checkoutCalls()).toEqual([
      expect.objectContaining({ currency: 'eur', expectedAmount: 2500 }),
    ]);
    expect(ctx.pages().some((tab) => tab.url() === fixtureUrl)).toBe(false);

    const checkoutPage = ctx.waitForEvent('page', { timeout: 8_000 });
    await usd.click();
    const checkout = await checkoutPage;
    await expect(checkout).toHaveURL(fixtureUrl);
    const sent = await checkoutCalls();
    expect(sent).toEqual([
      expect.objectContaining({ currency: 'eur', expectedAmount: 2500 }),
      expect.objectContaining({ currency: 'usd', expectedAmount: 3145 }),
    ]);
    expect(sent[1]?.activationToken).toBe(sent[0]?.activationToken);
  });

  test('requires Resume when a lost USD response is recovered after selecting EUR', async () => {
    const sw = await getServiceWorker(ctx, userDataDir);
    const origin = `chrome-extension://${new URL(sw.url()).host}`;
    const fixtureUrl = `${origin}/options.html#general`;
    type Request = { method?: string; payload: Record<string, unknown> };
    type WorkerGlobals = typeof globalThis & { lostCheckoutCalls: Request[] };
    await sw.evaluate(
      ({ checkoutId, fixtureUrl }) => {
        const globals = globalThis as WorkerGlobals;
        globals.lostCheckoutCalls = [];
        const originalFetch = globals.fetch.bind(globalThis);
        globals.fetch = async (input, init) => {
          if (String(input) !== 'https://auth.mailshade.org/billing/checkout') {
            return originalFetch(input, init);
          }
          globals.lostCheckoutCalls.push({
            method: init?.method,
            payload: JSON.parse(String(init?.body)),
          });
          if (globals.lostCheckoutCalls.length === 1) throw new Error('checkout response lost');
          return Response.json({ ok: true, checkoutId, url: fixtureUrl, provider: 'polar' });
        };
      },
      { checkoutId, fixtureUrl },
    );
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'language', { value: 'en-US' });
      Object.defineProperty(chrome.permissions, 'request', {
        value: () => Promise.resolve(true),
      });
    });
    await page.route(
      (url) => url.origin === 'https://auth.mailshade.org' && url.pathname === '/billing/checkout',
      async (route) => {
        const eur = new URL(route.request().url()).searchParams.get('country') === 'DE';
        await route.fulfill({
          headers: { 'Access-Control-Allow-Origin': origin },
          json: {
            available: true,
            prices: {
              annual: eur ? { amount: 2500, currency: 'eur' } : { amount: 2900, currency: 'usd' },
            },
          },
        });
      },
    );
    await page.goto(`${origin}/options.html#upgrade`);
    const annual = page.getByTestId('pricing-cta-annual');
    const price = page.getByTestId('pricing-price-annual');
    const country = page.getByLabel('Billing country or region', { exact: true });
    const openTabs = ctx.pages().length;
    await expect(price).toHaveText(/USD\s29/);
    await annual.click();
    await expect(annual).toBeEnabled();
    await country.selectOption('DE');
    await expect(price).toHaveText(/EUR\s25/);
    await annual.click();
    const resume = page.getByTestId('checkout-resume-annual');
    await expect(resume).toBeFocused();
    expect(ctx.pages()).toHaveLength(openTabs);
    const paymentPage = ctx.waitForEvent('page');
    await page.keyboard.press('Enter');
    await expect(await paymentPage).toHaveURL(fixtureUrl);
    const calls = await sw.evaluate(() => (globalThis as WorkerGlobals).lostCheckoutCalls);
    expect(calls.map(({ method }) => method)).toEqual(['POST', 'PATCH', 'PATCH']);
    expect(new Set(calls.map(({ payload }) => payload.activationToken)).size).toBe(1);
    expect(calls[0]?.payload).toMatchObject({ currency: 'usd', expectedAmount: 2900 });
    expect(calls[1]?.payload).toMatchObject({ currency: 'eur', expectedAmount: 2500 });
    expect(calls[2]?.payload).toMatchObject({ expectedCheckoutId: checkoutId });
    expect(calls[2]?.payload).not.toHaveProperty('currency');
  });

  for (const width of [1280, 390]) {
    test(`announces a changed USD price before opening checkout at ${width}px`, async () => {
      const testInfo = test.info();
      const sw = await getServiceWorker(ctx, userDataDir);
      const origin = `chrome-extension://${new URL(sw.url()).host}`;
      const receiptUrl = `${origin}/options.html#general`;
      const checkoutCalls = () => sw.evaluate(() => (globalThis as WorkerGlobals).requoteCalls);
      type WorkerGlobals = typeof globalThis & { requoteCalls: number[] };
      await sw.evaluate(
        ({ checkoutId, receiptUrl }) => {
          const globals = globalThis as WorkerGlobals;
          globals.requoteCalls = [];
          const previousFetch = globals.fetch.bind(globalThis);
          globals.fetch = (async (input, init) => {
            if (String(input) !== 'https://auth.mailshade.org/billing/checkout') {
              return previousFetch(input, init);
            }
            const amount = (JSON.parse(String(init?.body)) as { expectedAmount: number })
              .expectedAmount;
            globals.requoteCalls.push(amount);
            if (amount === 2500) {
              return Response.json(
                { ok: false, error: 'checkout-price-unavailable' },
                { status: 503 },
              );
            }
            const ok = amount === 3245;
            return Response.json(
              ok
                ? { ok: true, url: receiptUrl, checkoutId, provider: 'polar' }
                : { ok: false, error: 'checkout-price-changed' },
              { status: ok ? 200 : 409 },
            );
          }) as typeof fetch;
        },
        { checkoutId, receiptUrl },
      );
      const page = await ctx.newPage();
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'language', { value: 'en-DE' });
        Object.defineProperty(chrome.permissions, 'request', {
          value: (_: unknown, done?: (granted: boolean) => void) => {
            done?.(true);
            return Promise.resolve(true);
          },
        });
      });
      let quoteReads = 0;
      await page.route(
        (url) =>
          url.origin === 'https://auth.mailshade.org' && url.pathname === '/billing/checkout',
        (route) => {
          const country = new URL(route.request().url()).searchParams.get('country');
          const annual =
            country === 'US'
              ? { amount: ++quoteReads === 1 ? 3145 : 3245, currency: 'usd' }
              : { amount: 2500, currency: 'eur' };
          return route.fulfill({
            headers: { 'Access-Control-Allow-Origin': origin },
            json: { available: true, prices: { annual } },
          });
        },
      );
      await page.goto(`${origin}/options.html#upgrade`);
      await expect(page.getByTestId('pricing-price-annual')).toHaveText(/EUR\s25/);
      const status = page.locator('[role="status"][aria-live="polite"][aria-atomic="true"]');
      await expect(status).toBeEmpty();
      const originalStatus = await status.elementHandle();
      const annual = page.getByTestId('pricing-cta-annual');
      await annual.focus();
      await page.keyboard.press('Enter');

      const confirm = page.getByTestId('checkout-use-usd');
      await expect(confirm).toHaveAccessibleName(/Continue for USD\s31\.45/);
      await expect(confirm).toBeFocused();
      await expect(status).toBeEmpty();
      await page.keyboard.press('Enter');

      const announcement =
        /The checkout price changed\. Review the updated price of USD\s32\.45 before continuing\./;
      await expect(status).toHaveText(announcement);
      expect(await originalStatus?.textContent()).toMatch(announcement);
      await expect(page.locator('p:not([role])').filter({ hasText: announcement })).toBeVisible();
      await expect(confirm).toHaveAccessibleName(/Continue for USD\s32\.45/);
      await expect(confirm).toBeFocused();
      expect(await checkoutCalls()).toEqual([2500, 3145]);
      expect(ctx.pages().some((tab) => tab.url() === receiptUrl)).toBe(false);
      await testInfo.attach(`changed-price-${width}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      const checkoutPage = ctx.waitForEvent('page', { timeout: 8_000 });
      await page.keyboard.press('Enter');
      await expect(await checkoutPage).toHaveURL(receiptUrl);
      expect(await checkoutCalls()).toEqual([2500, 3145, 3245]);
    });
  }

  test('reopens an issued Lemon checkout after reloading Upgrade when pricing is unavailable', async () => {
    const sw = await getServiceWorker(ctx, userDataDir);
    const origin = `chrome-extension://${new URL(sw.url()).host}`;
    const receiptUrl = `${origin}/options.html#general`;
    type CheckoutRequest = { method?: string; payload: Record<string, unknown> };
    type WorkerGlobals = typeof globalThis & { resumeCalls: CheckoutRequest[] };
    await sw.evaluate(
      async ({ checkoutId, activationToken, receiptUrl }) => {
        await chrome.storage.local.set({
          'mailshade.checkoutAttempts': [
            {
              checkoutId,
              activationToken,
              plan: 'monthly',
              provider: 'lemonsqueezy',
              createdAt: Date.now(),
            },
          ],
        });
        const globals = globalThis as WorkerGlobals;
        globals.resumeCalls = [];
        const originalFetch = globals.fetch.bind(globalThis);
        globals.fetch = async (input, init) => {
          if (String(input) !== 'https://auth.mailshade.org/billing/checkout') {
            return originalFetch(input, init);
          }
          globals.resumeCalls.push({
            method: init?.method,
            payload: JSON.parse(String(init?.body)),
          });
          if (globals.resumeCalls.length === 1) {
            return Response.json(
              { ok: false, error: 'checkout-state-unavailable' },
              { status: 503 },
            );
          }
          return Response.json({ ok: true, url: receiptUrl, checkoutId, provider: 'lemonsqueezy' });
        };
      },
      { checkoutId, activationToken, receiptUrl },
    );

    const page = await ctx.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(chrome.permissions, 'request', {
        value: (_: unknown, done?: (granted: boolean) => void) => {
          done?.(true);
          return Promise.resolve(true);
        },
      });
    });
    await page.route('https://auth.mailshade.org/billing/checkout*', (route) =>
      route.fulfill({
        status: 503,
        headers: { 'Access-Control-Allow-Origin': origin },
        json: { available: false, prices: {} },
      }),
    );
    await page.goto(`${origin}/options.html#upgrade`);
    await expect(page.getByTestId('checkout-resume-monthly')).toBeEnabled();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    const country = page.getByLabel('Billing country or region', { exact: true });
    await expect(country).toHaveAccessibleDescription(
      'This choice applies to new checkouts. An existing checkout keeps its original currency.',
    );
    await country.selectOption('JP');
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(page.getByTestId('pricing-cta-annual')).toBeDisabled();
    await expect(page.getByTestId('pricing-cta-monthly')).toHaveCount(0);
    await expect(page.getByTestId('pricing-price-monthly')).toHaveText('—');
    const resume = page.getByTestId('checkout-resume-monthly');
    await resume.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Could not start checkout. Try again.');
    await expect(resume).toBeFocused();
    await expect(resume).toBeEnabled();
    expect(await sw.evaluate(() => (globalThis as WorkerGlobals).resumeCalls.length)).toBe(1);

    const reopened = ctx.waitForEvent('page', { timeout: 8_000 });
    await page.keyboard.press('Enter');
    await expect(await reopened).toHaveURL(receiptUrl);
    const request = {
      method: 'PATCH',
      payload: {
        plan: 'monthly',
        activationToken,
        provider: 'lemonsqueezy',
        acceptsCheckoutProvider: true,
        requirePolarQuote: true,
        expectedCheckoutId: checkoutId,
      },
    };
    expect(await sw.evaluate(() => (globalThis as WorkerGlobals).resumeCalls)).toEqual([
      request,
      request,
    ]);
  });
});

async function routeSuccessPage(ctx: BrowserContext): Promise<void> {
  await ctx.route(/https:\/\/mailshade\.org\/upgrade-success\/?\?.*/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: await fs.readFile(path.join(repoRoot, 'site/upgrade-success/index.html'), 'utf8'),
    });
  });

  await ctx.route('https://mailshade.org/assets/upgrade-success.js', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: await fs.readFile(path.join(repoRoot, 'site/assets/upgrade-success.js'), 'utf8'),
    });
  });

  await ctx.route('https://mailshade.org/assets/style.css', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/css; charset=utf-8',
      body: await fs.readFile(path.join(repoRoot, 'site/assets/style.css'), 'utf8'),
    });
  });
}

async function getServiceWorker(ctx: BrowserContext, profileDir: string): Promise<Worker> {
  let [sw] = ctx.serviceWorkers();
  if (sw) return sw;

  try {
    return await ctx.waitForEvent('serviceworker', { timeout: 5_000 });
  } catch {
    // On cold Chromium starts the extension SW can stay asleep until an
    // extension page is opened. Discover the unpacked extension id from the
    // profile and wake it explicitly.
  }

  const extensionId = await discoverExtensionId(profileDir);
  const wakePage = await ctx.newPage();
  await wakePage.goto(`chrome-extension://${extensionId}/options.html`);
  await wakePage.close();

  [sw] = ctx.serviceWorkers();
  if (sw) return sw;
  return ctx.waitForEvent('serviceworker', { timeout: 15_000 });
}

async function discoverExtensionId(profileDir: string): Promise<string> {
  const preferencesPath = path.join(profileDir, 'Default', 'Preferences');
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      const preferences = JSON.parse(await fs.readFile(preferencesPath, 'utf8')) as {
        extensions?: {
          settings?: Record<string, { path?: string; manifest?: { name?: string } }>;
        };
      };
      for (const [id, entry] of Object.entries(preferences.extensions?.settings ?? {})) {
        if (
          entry.path === extensionBuildDir ||
          entry.manifest?.name === '__MSG_extName__' ||
          entry.manifest?.name === 'Mailshade — Email Tracker Blocker'
        ) {
          expect(id).toMatch(/^[a-z]{32}$/);
          return id;
        }
      }
    } catch {
      // Preferences may not have been flushed yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('could not discover extension id from Chromium profile');
}
