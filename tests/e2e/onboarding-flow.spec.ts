/**
 * phase1-w3-t4 — Onboarding flow under the real unpacked MV3 build.
 *
 * What we verify end-to-end:
 *
 *   1. The onboarding page loads at chrome-extension://<id>/onboarding.html
 *      and starts on step 1 ("Welcome").
 *   2. Clicking "Get started" → ClientsPicker (step 2). Checking the Gmail
 *      box and clicking Continue invokes chrome.permissions.request with
 *      `https://mail.google.com/*`.
 *      Under `--load-extension=<dir>` Chromium grants every optional_host
 *      permission listed in the manifest without showing a prompt — that is
 *      the documented harness behaviour. To insulate the assertion from
 *      that auto-grant heuristic changing in future Chromium builds we
 *      ALSO addInitScript-monkey-patch chrome.permissions.request to
 *      resolve `true` and record the origins it was called with.
 *   3. The ClientsPicker writes `clients.gmail = true` into
 *      chrome.storage.sync.mailshade.settings.
 *   4. Continue → TrialActivated → Continue → FirstAction. Clicking
 *      "View dashboard" triggers markFirstRunComplete + getLicense.
 *   5. After the flow ends, chrome.storage.local has:
 *        - `mailshade.onboarding.firstRunCompletedAt` > 0
 *        - `mailshade.license.trialEndsAt` > Date.now() (seeded by
 *          createDefaultLicense — proves trialEndsAt was seeded as the
 *          task DoD demands).
 *
 * Harness mirrors tests/e2e/extension-load.spec.ts: launchPersistentContext
 * + `--headless=new` so MV3 spawns, extension id discovered from the SW URL.
 *
 * Registration: this spec is intentionally NOT listed in playwright.config.ts
 * — phase1-w3-t8 owns the registration update.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

interface ChromeStorageLocalShape {
  'mailshade.onboarding'?: { firstRunCompletedAt: number; selectedClients: string[] };
  'mailshade.license'?: { installedAt: number; trialEndsAt: number };
}

interface ChromeStorageSyncShape {
  'mailshade.settings'?: { clients: Record<string, boolean> };
}

test.describe('onboarding-flow — phase1-w3-t4', () => {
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

    // Monkey-patch chrome.permissions.request in every page so the spec is
    // robust to harness behaviour changing. Records calls onto window so
    // we can assert on them. addInitScript fires before any extension
    // page script (the onboarding bundle attaches its handlers at mount).
    await ctx.addInitScript(() => {
      const w = window as typeof window & {
        __mailshadeOnboardingPermissionCalls?: { origins: string[] }[];
      };
      w.__mailshadeOnboardingPermissionCalls = [];
      try {
        const api = (
          window as unknown as {
            chrome?: { permissions?: { request?: unknown } };
          }
        ).chrome;
        if (api && api.permissions) {
          api.permissions.request = function (
            opts: { origins?: string[] },
            cb?: (granted: boolean) => void,
          ): Promise<boolean> | undefined {
            w.__mailshadeOnboardingPermissionCalls!.push({
              origins: Array.isArray(opts?.origins) ? [...opts.origins] : [],
            });
            if (typeof cb === 'function') {
              cb(true);
              return undefined;
            }
            return Promise.resolve(true);
          };
        }
      } catch {
        // best-effort — assertion below still proves storage was written
      }
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    extensionId = new URL(sw.url()).host;
    expect(extensionId, 'extension id discovered from SW url').toMatch(/^[a-z]{32}$/);
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test('walks all 4 steps and ends with firstRunCompletedAt > 0 + trial seeded', async () => {
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extensionId}/onboarding.html`);

    // Step 1 — Welcome
    await expect(page.locator('[data-testid="onboarding-step-welcome"]')).toBeVisible();
    await expect(page.locator('[data-testid="onboarding-root"]')).toHaveAttribute(
      'data-step',
      '0',
    );
    await page.locator('[data-testid="onboarding-cta-get-started"]').click();

    // Step 2 — ClientsPicker
    await expect(page.locator('[data-testid="onboarding-step-clients"]')).toBeVisible();
    await page.locator('[data-testid="onboarding-client-checkbox-gmail"]').check();
    await page.locator('[data-testid="onboarding-continue"]').click();

    // Patch records exactly the Gmail origins.
    const calls = await page.evaluate(
      () =>
        (
          window as typeof window & {
            __mailshadeOnboardingPermissionCalls?: { origins: string[] }[];
          }
        ).__mailshadeOnboardingPermissionCalls ?? [],
    );
    expect(calls.length, 'one chrome.permissions.request call per checked client').toBe(1);
    expect(calls[0]?.origins).toEqual(['https://mail.google.com/*']);

    // Step 3 — TrialActivated
    await expect(page.locator('[data-testid="onboarding-step-trial"]')).toBeVisible();
    await page.locator('[data-testid="onboarding-continue"]').click();

    // Step 4 — FirstAction
    await expect(page.locator('[data-testid="onboarding-step-first-action"]')).toBeVisible();
    await page.locator('[data-testid="onboarding-cta-view-dashboard"]').click();

    // Storage was written. Read it from a chrome-extension origin (same
    // chrome.storage instance the onboarding page used — confirms the data
    // is durable across contexts, not just a stub in the page that just
    // closed).
    await expect
      .poll(
        async () => {
          const reader = await ctx.newPage();
          await reader.goto(`chrome-extension://${extensionId}/onboarding.html`);
          const localData = (await reader.evaluate(
            () =>
              new Promise((resolve) => {
                chrome.storage.local.get(
                  ['mailshade.onboarding', 'mailshade.license'],
                  (got) => resolve(got),
                );
              }),
          )) as ChromeStorageLocalShape;
          const syncData = (await reader.evaluate(
            () =>
              new Promise((resolve) => {
                chrome.storage.sync.get(['mailshade.settings'], (got) => resolve(got));
              }),
          )) as ChromeStorageSyncShape;
          await reader.close();
          const ob = localData['mailshade.onboarding'];
          const lic = localData['mailshade.license'];
          const settings = syncData['mailshade.settings'];
          return {
            firstRunCompletedAt: ob?.firstRunCompletedAt ?? 0,
            selectedClients: ob?.selectedClients ?? [],
            trialEndsAt: lic?.trialEndsAt ?? 0,
            gmailEnabled: settings?.clients?.gmail === true,
          };
        },
        {
          timeout: 5_000,
          intervals: [200, 400, 800],
          message:
            'Expected firstRunCompletedAt > 0, trialEndsAt > now, and clients.gmail === true after onboarding finishes',
        },
      )
      .toMatchObject({
        firstRunCompletedAt: expect.any(Number),
        selectedClients: ['gmail'],
        gmailEnabled: true,
      });

    // Final hard assertions on the numeric guarantees the DoD spells out.
    const reader = await ctx.newPage();
    await reader.goto(`chrome-extension://${extensionId}/onboarding.html`);
    const local = (await reader.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get(
            ['mailshade.onboarding', 'mailshade.license'],
            (got) => resolve(got),
          );
        }),
    )) as ChromeStorageLocalShape;
    expect(local['mailshade.onboarding']?.firstRunCompletedAt ?? 0).toBeGreaterThan(0);
    expect(local['mailshade.license']?.trialEndsAt ?? 0).toBeGreaterThan(Date.now());
    await reader.close();
  });
});
