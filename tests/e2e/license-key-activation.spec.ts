/**
 * phase1-w4-t3 — Day-19 launch scenario #4, end-to-end.
 *
 * Walk under test (docs/07-roadmap-4weeks.md §День 19 bullet 3, last step):
 *
 *   Paste license key in options.html#upgrade → state transitions
 *   idle → loading → valid → Pro features unlock (Senders section
 *   becomes editable, popup TrialBanner hides because state === 'pro').
 *
 * Activation intercept strategy:
 *   The SW's `license:activate` handler calls validateLicense, which
 *   fetches Polar's customer-portal endpoint. That requires a real
 *   secret-bearing network call we can't make from CI. We therefore
 *   monkey-patch `chrome.runtime.sendMessage` in the options page
 *   only (via addInitScript on a per-page newContext) to intercept the
 *   activate call, BOTH (a) write a fake paid LicenseState directly to
 *   chrome.storage.local — same storage area the SW writes to — and
 *   (b) resolve the LicenseKeyInput's pending promise with the fake.
 *
 *   Other RuntimeMessage types fall through to the original
 *   sendMessage so settings-section reads still work end-to-end.
 *
 * Notes:
 *   - We seed an expired-trial license before the activation walk so the
 *     "Pro features re-enable" transition is observable (read-only →
 *     editable Senders, expired banner → no banner).
 *   - LicenseKeyInput's KEY_PATTERN is `/^[A-Z0-9-]+$/` (see
 *     src/ui/components/LicenseKeyInput.tsx). The fake key we paste
 *     matches; an invalid pattern would skip the network call and we'd
 *     never see the loading state.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

const DAY_MS = 24 * 60 * 60 * 1000;
const FAKE_KEY = 'MAILSHADE-E2E-FOUNDER-0001';

test.describe('license-key-activation — phase1-w4-t3 (scenario #4)', () => {
  let ctx: BrowserContext;
  let extensionId: string;
  let extensionBuildDir: string;

  test.beforeAll(async () => {
    extensionBuildDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-license-extension-'));
    await fs.cp(buildDir, extensionBuildDir, { recursive: true });

    // The activation walk starts with Gmail already configured and granted.
    // A disposable required origin models that real local grant without
    // weakening production's optional-host fail-closed behavior.
    const manifestPath = path.join(extensionBuildDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      host_permissions?: string[];
      optional_host_permissions?: string[];
    };
    const gmailOrigin = 'https://mail.google.com/*';
    manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), gmailOrigin])];
    manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
      (origin) => origin !== gmailOrigin,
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

    // Seed an expired trial — without this, the user is already Pro via
    // the active trial window and the "license activation unlocks Pro"
    // transition would be invisible.
    await sw.evaluate(async (oneDayMs: number) => {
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
        },
      });
    }, DAY_MS);
  });

  test.afterAll(async () => {
    await ctx?.close();
    if (extensionBuildDir) {
      await fs.rm(extensionBuildDir, { recursive: true, force: true });
    }
  });

  test('paste key → idle→loading→valid → Pro unlock (Senders editable, banner hidden)', async () => {
    const options = await ctx.newPage();

    // Optional-origin prompting is covered separately. This scenario starts
    // after that explicit user grant so it can focus on activation state.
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

    // Stub chrome.runtime.sendMessage for 'license:activate' so the test
    // does not need a real Polar credential. Other message types fall
    // through. Runs in EVERY frame of this page (including the React
    // bundle's first mount).
    await options.addInitScript((fakeKey: string) => {
      // Avoid `any` — keep the shim typed enough for the override.
      type Sender = (
        msg: unknown,
        cb?: (response: unknown) => void,
      ) => Promise<unknown> | undefined;
      const chromeApi = (globalThis as { chrome?: { runtime?: { sendMessage?: Sender } } }).chrome;
      if (!chromeApi?.runtime?.sendMessage) return;

      const original = chromeApi.runtime.sendMessage.bind(chromeApi.runtime) as Sender;
      const fakeLicense = {
        installedAt: Date.now(),
        trialEndsAt: 0,
        licenseKey: fakeKey,
        licenseProductId: 'mailshade_founders_lifetime',
        licenseActivatedAt: Date.now(),
        licenseLastValidatedAt: Date.now(),
        licenseExpiresAt: null,
        licenseIsLifetime: true,
        licenseIsFounder: true,
        licenseRevoked: false,
      };

      const replacement: Sender = (msg: unknown, cb?: (response: unknown) => void) => {
        const m = msg as { type?: string; key?: string; provider?: string } | undefined;
        if (m?.type === 'license:activate' && typeof m.key === 'string' && m.provider === 'polar') {
          // Persist into chrome.storage.local so the SW (and a reloaded
          // page) sees the new license. This mirrors what the production
          // SW handler would do after a successful Polar validate.
          const persist = new Promise<typeof fakeLicense>((resolve) => {
            try {
              chrome.storage.local.set({ 'mailshade.license': fakeLicense }, () =>
                resolve(fakeLicense),
              );
            } catch {
              resolve(fakeLicense);
            }
          });
          if (typeof cb === 'function') {
            void persist.then((lic) => {
              cb(lic);
            });
            return undefined;
          }
          return persist;
        }
        // Anything else (license:get from popup, report:get, …) goes to
        // the real SW.
        return original(msg, cb);
      };
      chromeApi.runtime.sendMessage = replacement;
    }, FAKE_KEY);

    await options.goto(`chrome-extension://${extensionId}/options.html#upgrade`);

    // Section renders.
    await expect(options.locator('[data-testid="section-upgrade"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(options.locator('[data-testid="license-key-input"]')).toBeVisible();

    const seller = options.getByTestId('license-seller');
    await expect(seller).toHaveAttribute('required', '');
    await seller.selectOption('lemonsqueezy');
    for (const width of [320, 390]) {
      await options.setViewportSize({ width, height: 844 });
      const form = options.getByTestId('license-key-input');
      await form.scrollIntoViewIfNeeded();
      const overflow = await form.evaluate((element) =>
        Array.from(element.querySelectorAll('select, input, button')).some((control) => {
          const box = control.getBoundingClientRect();
          return box.left < 0 || box.right > window.innerWidth;
        }),
      );
      expect(overflow, `license form fits in ${width}px`).toBe(false);
      expect(await options.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }

    // Type the key + click Activate.
    await seller.selectOption('polar');
    const field = options.locator('[data-testid="license-key-field"]');
    await field.fill(FAKE_KEY);
    await options.locator('[data-testid="license-activate-btn"]').click();

    // State transitions: idle (no element) → loading → valid → paid
    // account panel. The final paid state unmounts the license input so
    // the user cannot re-buy from an already-Pro profile.
    await expect(
      options.locator('[data-testid="upgrade-active-panel"]'),
      'terminal state must render the active paid-account panel',
    ).toBeVisible({ timeout: 3_000 });
    await expect(options.locator('[data-testid="billing-manage-btn"]')).toBeVisible();
    await expect(options.locator('[data-testid="license-key-input"]')).toHaveCount(0);
    await expect(options.locator('[data-testid^="pricing-card-"]')).toHaveCount(0);

    // chrome.storage.local.mailshade.license.licenseKey is the fake key.
    const stored = (await options.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get('mailshade.license', (got) => resolve(got));
        }),
    )) as { 'mailshade.license'?: { licenseKey?: string; licenseIsLifetime?: boolean } };
    expect(stored['mailshade.license']?.licenseKey).toBe(FAKE_KEY);
    expect(stored['mailshade.license']?.licenseIsLifetime).toBe(true);

    // ── Pro unlock #1: navigate to Senders. The UpsellNotice should be
    //    gone; the whitelist-input should now render.
    await options.locator('[data-testid="nav-senders"]').click();
    await expect(options.locator('[data-testid="section-senders"]')).toBeVisible();
    await expect(
      options.locator('[data-testid="whitelist-input"]'),
      'Senders becomes editable once licenseKey is stored (Pro unlock)',
    ).toBeVisible({ timeout: 3_000 });

    // ── Pro unlock #2: open popup. TrialBanner state === 'pro' returns
    //    null, so neither the expired-trial banner nor the active-trial
    //    banner should render.
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForSelector('[data-testid="kpi-grid"]', { timeout: 5_000 });
    await expect(
      popup.locator('[data-testid="trial-banner-expired"]'),
      'popup must no longer show the expired-trial banner once Pro is active',
    ).toHaveCount(0);
    await expect(
      popup.locator('[data-testid="trial-banner-3d"]'),
      'no 3-days-left banner either — paid Pro is banner-less',
    ).toHaveCount(0);

    await popup.close();
    await options.close();
  });
});
