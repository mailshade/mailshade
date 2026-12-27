/**
 * phase1-w3-t5 — Options page Senders/whitelist persistence.
 *
 * DoD line being verified end-to-end:
 *   "Settings page renders all 8 sections; toggling whitelist persists
 *   across reload."
 *
 * What the spec does, against the real unpacked MV3 build:
 *
 *   1. Launch persistent context with --load-extension=.output/chrome-mv3
 *      and --headless=new (MV3 cannot run in pure headless).
 *   2. Force-seed a Pro license into chrome.storage.local via the SW
 *      ServiceWorker context so the Senders section is editable. The
 *      Senders section is Pro-gated; without this seed the form is
 *      read-only and the test would only prove the upsell shows.
 *   3. Navigate to chrome-extension://<id>/options.html, click into the
 *      Senders sidebar entry, type 'example.com' into the whitelist
 *      input, click Add.
 *   4. Assert chrome.storage.sync now contains 'example.com' in
 *      whitelistedSenders.
 *   5. Reload the page (same MV3 storage area, same SW), reselect
 *      Senders, and assert 'example.com' renders as a list item again
 *      — proving the toggle survived a reload.
 *
 * Registration: this spec is intentionally NOT listed in
 * playwright.config.ts — phase1-w3-t8 owns the registration update.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

interface ChromeStorageSyncShape {
  'mailshade.settings'?: { whitelistedSenders?: string[] };
}

test.describe('options-whitelist — phase1-w3-t5', () => {
  let ctx: BrowserContext;
  let extensionId: string;

  test.beforeAll(async () => {
    ctx = await chromium.launchPersistentContext('', {
      headless: false,
      args: [
        `--disable-extensions-except=${buildDir}`,
        `--load-extension=${buildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const swUrl = new URL(sw.url());
    extensionId = swUrl.hostname;

    // Seed a paid lifetime license so Senders is editable.
    await sw.evaluate(async () => {
      await chrome.storage.local.set({
        'mailshade.license': {
          installedAt: 1,
          trialEndsAt: 0,
          licenseKey: 'E2E-AAAA-BBBB-CCCC',
          licenseIsLifetime: true,
          licenseRevoked: false,
        },
      });
    });
  });

  test.afterAll(async () => {
    await ctx.close();
  });

  test('toggling whitelist on Senders persists across reload', async () => {
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);

    // Sidebar renders all 9 nav entries (8 visible sections + about).
    const navIds = [
      'nav-general',
      'nav-clients',
      'nav-blocking',
      'nav-senders',
      'nav-domains',
      'nav-reports',
      'nav-privacy',
      'nav-upgrade',
      'nav-about',
    ];
    for (const id of navIds) {
      await expect(page.locator(`[data-testid="${id}"]`)).toBeVisible({ timeout: 5_000 });
    }

    // Navigate into Senders.
    await page.locator('[data-testid="nav-senders"]').click();
    await expect(page.locator('[data-testid="section-senders"]')).toBeVisible();

    // Should be editable (paid lifetime license was seeded).
    const input = page.locator('[data-testid="whitelist-input"]');
    await expect(input).toBeVisible();

    await input.fill('example.com');
    await page.locator('[data-testid="whitelist-add"]').click();

    // The new item is rendered.
    await expect(page.locator('[data-testid="whitelist-item"]')).toContainText('example.com');

    // Storage was mutated.
    const stored = (await page.evaluate(
      async () => chrome.storage.sync.get('mailshade.settings'),
    )) as ChromeStorageSyncShape;
    expect(stored['mailshade.settings']?.whitelistedSenders ?? []).toContain('example.com');

    // Reload — Persistence proof.
    await page.reload();
    await page.locator('[data-testid="nav-senders"]').click();
    await expect(page.locator('[data-testid="whitelist-item"]')).toContainText('example.com');

    await page.close();
  });
});
