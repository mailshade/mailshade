/**
 * phase1-w4-t3 — Day-19 launch scenario #3, end-to-end.
 *
 * Walk under test (docs/07-roadmap-4weeks.md §День 19 bullet 3):
 *
 *   Trial expiry → auto-downgrade → upgrade prompt → checkout link
 *
 * What we assert against the real built MV3 bundle:
 *
 *   (a) After seeding an expired-trial license payload
 *       (trialEndsAt = now - 1 day, no licenseKey), the popup renders the
 *       expired banner at data-testid="trial-banner-expired".
 *   (b) On options.html, the Senders section renders in read-only state
 *       (the whitelist add-input is absent — UpsellNotice is shown
 *       instead). This is the user-visible "Pro features disabled"
 *       symptom — see src/entrypoints/options/sections/Senders.tsx for
 *       the readOnly=!isPro branch.
 *   (c) Clicking the Founders pricing CTA asks the background service
 *       worker to create a billing-proxy checkout, persists a pending
 *       activation token and its issuing provider, and opens the returned URL.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Worker } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourceBuildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

const DAY_MS = 24 * 60 * 60 * 1000;

async function waitForInitialTrialSeed(sw: Worker): Promise<void> {
  await expect
    .poll(
      () =>
        sw.evaluate(async () => {
          const stored = await chrome.storage.local.get('mailshade.license');
          return Boolean(stored['mailshade.license']);
        }),
      {
        timeout: 10_000,
        intervals: [25, 50, 100, 200],
        message: 'the first-install handler must finish its default trial seed before the fixture',
      },
    )
    .toBe(true);
}

function expectedDocumentLocale(uiLocale: string): string {
  const normalized = uiLocale.replace('_', '-').toLowerCase();
  const language = normalized.split('-')[0] ?? 'en';
  if (normalized === 'pt-br') return 'pt-BR';
  if (normalized === 'zh-cn' || normalized === 'zh-sg' || normalized.startsWith('zh-hans')) {
    return 'zh-CN';
  }
  return ['en', 'ru', 'es', 'de', 'fr', 'ja', 'it', 'ko'].includes(language) ? language : 'en';
}

test.describe('trial-expiry-upgrade — phase1-w4-t3 (scenario #3)', () => {
  let ctx: BrowserContext;
  let extensionId: string;
  let testFoundersCheckoutUrl: string;
  let extensionBuildDir: string;

  test.beforeAll(async () => {
    extensionBuildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-trial-extension-'));
    await fs.cp(sourceBuildDir, extensionBuildDir, { recursive: true });

    // The fixture starts after the user accepted the paid-flow origins.
    // Promoting them in this disposable manifest gives the background real
    // host grants while production keeps every origin optional.
    const manifestPath = path.join(extensionBuildDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      host_permissions?: string[];
      optional_host_permissions?: string[];
    };
    const promoted = [
      'https://mail.google.com/*',
      'https://mailshade.org/*',
      'https://auth.mailshade.org/*',
      'https://api.polar.sh/*',
    ];
    manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), ...promoted])];
    manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
      (origin) => !promoted.includes(origin),
    );
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    ctx = await chromium.launchPersistentContext('', {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionBuildDir}`,
        `--load-extension=${extensionBuildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    extensionId = new URL(sw.url()).host;
    expect(extensionId).toMatch(/^[a-z]{32}$/);
    testFoundersCheckoutUrl = `chrome-extension://${extensionId}/options.html#checkout-stub`;

    await sw.evaluate((checkoutUrl: string) => {
      const g = globalThis as unknown as {
        __MAILSHADE_E2E_CHECKOUT_BODY__?: unknown;
        fetch: typeof fetch;
      };
      const originalFetch = g.fetch.bind(globalThis);
      g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'https://auth.mailshade.org/billing/checkout') {
          g.__MAILSHADE_E2E_CHECKOUT_BODY__ =
            typeof init?.body === 'string' ? JSON.parse(init.body) : null;
          return new Response(
            JSON.stringify({
              ok: true,
              url: checkoutUrl,
              checkoutId: 'checkout_e2e_founders',
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        return originalFetch(input, init);
      }) as typeof fetch;
    }, testFoundersCheckoutUrl);

    // A fresh unpacked install seeds the default trial asynchronously from its
    // onInstalled handler. Wait for that one-time write before replacing it;
    // otherwise the handler can win the race and restore a fresh 14-day trial.
    await waitForInitialTrialSeed(sw);

    // Seed an expired-trial license payload via the SW. trialEndsAt is in
    // the past, no licenseKey → featureGate.isPro() returns false →
    // popup shows trial-banner-expired and Senders shows the UpsellNotice.
    const seededTrial = await sw.evaluate(async (oneDayMs: number) => {
      const now = Date.now();
      const settingsKey = 'mailshade.settings';
      const storedSettings = await chrome.storage.sync.get(settingsKey);
      const currentSettings = (storedSettings[settingsKey] ?? {}) as {
        clients?: Record<string, boolean>;
      };
      await chrome.storage.sync.set({
        [settingsKey]: {
          ...currentSettings,
          clients: { ...(currentSettings.clients ?? {}), gmail: true },
        },
      });
      await chrome.storage.local.set({
        'mailshade.license': {
          installedAt: now - 15 * oneDayMs,
          trialEndsAt: now - oneDayMs,
          // No licenseKey — user never bought; trial just ran out.
        },
      });
      const storedLicense = await chrome.storage.local.get('mailshade.license');
      return storedLicense['mailshade.license'] as {
        installedAt?: number;
        trialEndsAt?: number;
        licenseKey?: string;
      };
    }, DAY_MS);
    expect(seededTrial.installedAt).toBeLessThan(Date.now() - 14 * DAY_MS);
    expect(seededTrial.trialEndsAt).toBeLessThan(Date.now());
    expect(seededTrial.licenseKey).toBeUndefined();
  });

  test.afterAll(async () => {
    await ctx?.close();
    if (extensionBuildDir) await fs.rm(extensionBuildDir, { recursive: true, force: true });
  });

  test('expired trial → popup banner + Senders Pro-disabled + upgrade CTA', async () => {
    // ── (a) Popup renders the expired banner.
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);

    // Wait for the kpi-grid to mount — that's the signal that the popup's
    // first refresh() completed and license + report are both loaded.
    await popup.waitForSelector('[data-testid="kpi-grid"]', { timeout: 5_000 });

    const expiredBanner = popup.locator('[data-testid="trial-banner-expired"]');
    await expect(expiredBanner, 'popup must show the expired-trial banner').toBeVisible({
      timeout: 3_000,
    });
    await expect(expiredBanner).toHaveAttribute('data-state', 'expired');

    // ── (b) Senders section on options.html is read-only (UpsellNotice
    //    is shown; the whitelist add-input is NOT present).
    const options = await ctx.newPage();
    await options.addInitScript(() => {
      const permissions = chrome.permissions as unknown as {
        request: (
          options: { origins?: string[] },
          callback?: (granted: boolean) => void,
        ) => Promise<boolean> | void;
      };
      permissions.request = (_options, callback) => {
        callback?.(true);
        return Promise.resolve(true);
      };
    });
    await options.goto(`chrome-extension://${extensionId}/options.html#senders`);
    await options.locator('[data-testid="nav-senders"]').click();
    await expect(options.locator('[data-testid="section-senders"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(
      options.locator('[data-testid="whitelist-input"]'),
      'whitelist add-input must NOT render when trial is expired (UpsellNotice replaces it)',
    ).toHaveCount(0);

    // ── (c) Upgrade section: Founders pricing card present with the
    //    billing-proxy checkout CTA. The "Coming soon" placeholder must
    //    not render; checkout creation happens in the background worker.
    await options.locator('[data-testid="nav-upgrade"]').click();
    await expect(options.locator('[data-testid="section-upgrade"]')).toBeVisible({
      timeout: 5_000,
    });
    const card = options.locator('[data-testid="pricing-card-founders"]');
    await expect(card, 'Founders pricing card must render on the Upgrade section').toBeVisible();
    // data-coming-soon flips to "false" when the billing checkout
    // handler is wired.
    await expect(card).toHaveAttribute('data-coming-soon', 'false');
    await expect(
      options.locator('[data-testid="pricing-price-founders"]'),
      'Founders card carries the $19 price label',
    ).toHaveText('$19');

    const cta = options.locator('[data-testid="pricing-cta-founders"]');
    await expect(cta, 'Checkout CTA must render (coming-soon placeholder forbidden)').toBeVisible();
    await expect(
      options.locator('[data-testid="pricing-coming-soon-founders"]'),
      'coming-soon placeholder must NOT render once billing checkout is wired',
    ).toHaveCount(0);
    const localeProbe = await options.evaluate(() => ({
      messageLocale: chrome.i18n.getMessage('@@ui_locale'),
      buyLabel: chrome.i18n.getMessage('pricing_cta_buy'),
      documentLanguage: document.documentElement.lang,
    }));
    expect(localeProbe.documentLanguage).toBe(expectedDocumentLocale(localeProbe.messageLocale));
    const buyLabel = localeProbe.buyLabel;
    await expect(cta).toHaveText(buyLabel);

    // ── Click the CTA and assert the background-opened tab navigates to
    //    the URL returned by auth.mailshade.org/billing/checkout.
    const popupPromise = ctx.waitForEvent('page', { timeout: 5_000 });
    await cta.click();
    const checkoutTab = await popupPromise;
    // The new tab's URL must be exactly the URL returned by the billing proxy.
    await checkoutTab.waitForLoadState('domcontentloaded', { timeout: 5_000 });
    expect(checkoutTab.url(), 'new tab must navigate to the returned checkout URL').toBe(
      testFoundersCheckoutUrl,
    );

    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    const { checkoutBody, pending } = await sw.evaluate(async () => {
      const key = 'mailshade.pendingCheckoutActivation';
      const stored = await chrome.storage.local.get(key);
      const globals = globalThis as unknown as {
        __MAILSHADE_E2E_CHECKOUT_BODY__?: { activationToken?: string; provider?: string };
      };
      return { checkoutBody: globals.__MAILSHADE_E2E_CHECKOUT_BODY__, pending: stored[key] };
    });
    expect(checkoutBody).toMatchObject({
      plan: 'founders',
    });
    expect(checkoutBody?.activationToken).toMatch(/^[a-f0-9]{72}$/);
    const expectedProvider =
      process.env.VITE_BILLING_PROVIDER === 'lemonsqueezy' ? 'lemonsqueezy' : 'polar';
    expect(checkoutBody?.provider).toBe(
      expectedProvider === 'lemonsqueezy' ? 'lemonsqueezy' : undefined,
    );
    expect(pending).toMatchObject({
      checkoutId: 'checkout_e2e_founders',
      plan: 'founders',
      activationToken: checkoutBody?.activationToken,
      provider: expectedProvider,
    });
    await checkoutTab.close();

    await options.close();
    await popup.close();
  });
});
