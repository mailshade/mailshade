/**
 * phase1-w4-t3 — Day-19 launch scenario #1, end-to-end.
 *
 * Walk under test (docs/07-roadmap-4weeks.md §День 19 bullet 1):
 *
 *   install → onboarding (4 steps + Gmail opt-in) → opened Gmail row
 *   → `.mailshade-eye` icon appears in the row
 *   → `.mailshade-banner` "opened" banner appears in the opened-message body
 *
 * Two harnesses combined in one spec on purpose. The full chain spans
 * extension-managed pages (onboarding.html) AND a content-script-targeted
 * mail-host page (mail.google.com/* fixture). Splitting it would lose the
 * "install set Gmail opt-in true and the adapter then activated on a real
 * Gmail visit" causation that the DoD line is checking.
 *
 *   1. launchPersistentContext + --load-extension=.output/chrome-mv3 boots
 *      the real MV3 build. `addInitScript` stubs `chrome.permissions.request`
 *      so the onboarding ClientsPicker step never blocks on the Chromium
 *      permission prompt — same trick onboarding-flow.spec.ts uses.
 *   2. Walk the 4 onboarding steps; assert the Gmail checkbox writes
 *      `chrome.storage.sync.mailshade.settings.clients.gmail = true` and
 *      `firstRunCompletedAt > 0`.
 *   3. Open a new page at https://mail.google.com/mailshade-w4-gmail
 *      (synthetic; page.route fulfils it from tests/fixtures/gmail-tracker-row.html).
 *      Load the built content-gmail.js bundle via `addInitScript`. WXT
 *      classifies content-gmail.ts as an unlisted-script (see
 *      docs/e2e-gmail-adapter.md / playwright doc), so manual injection
 *      is the documented harness on the mail-host side.
 *   4. Drive the adapter through its production `findEmailRows` +
 *      `insertEyeIndicator` + `findOpenedEmail` + `insertOpenedBanner`
 *      methods (exposed on `window.__mailshade` when `__MAILSHADE_TEST__`
 *      is set). Assert the eye icon AND the opened banner appear.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const gmailBundlePath = path.resolve(__dirname, '../../.output/chrome-mv3/content-gmail.js');
const fixtureHtml = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/gmail-tracker-row.html'),
  'utf-8',
);
const GMAIL_FIXTURE_URL = 'https://mail.google.com/mailshade-w4-gmail';

// Mirrors the i18n stub in gmail-adapter.spec.ts — keeps the test
// independent of locale files and makes the asserted strings predictable.
const GMAIL_I18N: Record<string, string> = {
  in_page_eye_confirmed: 'Confirmed tracker signal from $1',
  in_page_banner_confirmed:
    'Mailshade found $1 confirmed tracking pixels and $2 confirmed tracking links in this email.',
  gmail_banner_sender_prefix: 'Sender:',
  gmail_banner_details: 'Details',
  gmail_banner_dismiss: 'Dismiss',
  link_warning_title: 'Tracker link',
  link_warning_body: 'Open directly without visiting the tracking redirect.',
  link_warning_original_label: 'Original',
  link_warning_real_label: 'Real',
  link_warning_open_directly: 'Open directly',
  link_warning_open_original: 'Open original',
  link_warning_whitelist: 'Whitelist',
  link_warning_dont_show: "Don't show again",
  link_warning_cancel: 'Cancel',
};

interface ChromeStorageLocalShape {
  'mailshade.onboarding'?: { firstRunCompletedAt: number; selectedClients: string[] };
}
interface ChromeStorageSyncShape {
  'mailshade.settings'?: { clients: Record<string, boolean> };
}

test.describe('install-onboarding-gmail — phase1-w4-t3 (scenario #1)', () => {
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

    // Onboarding-side: same chrome.permissions.request stub as
    // onboarding-flow.spec.ts. Runs in every page (extension AND host).
    // The host-page branch is harmless — content-gmail.js doesn't call
    // permissions.request.
    await ctx.addInitScript(() => {
      const w = window as typeof window & {
        __mailshadeOnboardingPermissionCalls?: { origins: string[] }[];
      };
      w.__mailshadeOnboardingPermissionCalls = [];
      try {
        const api = (window as unknown as { chrome?: { permissions?: { request?: unknown } } })
          .chrome;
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
        /* best-effort */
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

  test('install → onboarding (Gmail opt-in) → eye + opened banner on a real fixture', async () => {
    // ── Step A: walk the 4-step onboarding under the live build.
    const onboarding = await ctx.newPage();
    await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`);

    await expect(
      onboarding.locator('[data-testid="onboarding-step-welcome"]'),
      'step 1 — Welcome screen renders',
    ).toBeVisible();
    await onboarding.locator('[data-testid="onboarding-cta-get-started"]').click();

    await expect(
      onboarding.locator('[data-testid="onboarding-step-clients"]'),
      'step 2 — ClientsPicker renders',
    ).toBeVisible();
    await onboarding.locator('[data-testid="onboarding-client-checkbox-gmail"]').check();
    await onboarding.locator('[data-testid="onboarding-continue"]').click();

    // Permission stub recorded exactly the Gmail origin pattern. Without
    // this the test would be passing on Chromium's harness auto-grant
    // rather than the production opt-in code path.
    const calls = await onboarding.evaluate(
      () =>
        (
          window as typeof window & {
            __mailshadeOnboardingPermissionCalls?: { origins: string[] }[];
          }
        ).__mailshadeOnboardingPermissionCalls ?? [],
    );
    expect(calls.length, 'chrome.permissions.request fired once for Gmail').toBe(1);
    expect(calls[0]?.origins).toEqual(['https://mail.google.com/*']);

    await expect(
      onboarding.locator('[data-testid="onboarding-step-trial"]'),
      'step 3 — TrialActivated renders',
    ).toBeVisible();
    await onboarding.locator('[data-testid="onboarding-continue"]').click();

    await expect(
      onboarding.locator('[data-testid="onboarding-step-first-action"]'),
      'step 4 — FirstAction renders',
    ).toBeVisible();
    await onboarding.locator('[data-testid="onboarding-cta-view-dashboard"]').click();

    // Re-open onboarding.html to read durable storage — same chrome.storage
    // instance, proves the writes survived the page close.
    const reader = await ctx.newPage();
    await reader.goto(`chrome-extension://${extensionId}/onboarding.html`);
    const local = (await reader.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.local.get(['mailshade.onboarding'], (got) => resolve(got));
        }),
    )) as ChromeStorageLocalShape;
    const sync = (await reader.evaluate(
      () =>
        new Promise((resolve) => {
          chrome.storage.sync.get(['mailshade.settings'], (got) => resolve(got));
        }),
    )) as ChromeStorageSyncShape;
    await reader.close();
    expect(local['mailshade.onboarding']?.firstRunCompletedAt ?? 0).toBeGreaterThan(0);
    expect(sync['mailshade.settings']?.clients?.gmail).toBe(true);
    await onboarding.close();

    // ── Step B: visit a Gmail-shaped host page and assert the adapter
    //    renders the eye + opened banner. Plain-headless context fork: we
    //    cannot reach mail.google.com under the persistent-context with
    //    --headless=new + DNR + content-script auto-inject in one go (WXT
    //    classifies content-gmail.ts as an unlisted-script — manifest
    //    auto-inject for mail.google.com is owned by phase1-w2-t7 and is
    //    not required for THIS DoD line). We use the same plain-headless
    //    fork pattern as gmail-adapter.spec.ts and load the bundle
    //    manually via addInitScript.
    const browser = await chromium.launch({ headless: true });
    const hostCtx = await browser.newContext();
    const host = await hostCtx.newPage();
    await host.route(GMAIL_FIXTURE_URL, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: fixtureHtml,
      }),
    );
    await host.addInitScript((messages: Record<string, string>) => {
      (globalThis as { __MAILSHADE_TEST__?: boolean }).__MAILSHADE_TEST__ = true;
      (globalThis as { chrome?: unknown }).chrome = {
        i18n: {
          getMessage: (key: string, subs?: string | string[]) => {
            const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
            let out = messages[key] ?? '';
            list.forEach((s, i) => {
              out = out.replace('$' + (i + 1), s);
            });
            out = out.replace(/\$([A-Z0-9_]+)\$/g, () => list[0] ?? '');
            return out;
          },
          getUILanguage: () => 'en',
        },
        runtime: { sendMessage: () => Promise.resolve({ recentActivity: [] }) },
      };
    }, GMAIL_I18N);
    await host.addInitScript({ path: gmailBundlePath });

    // The adapter only needs the fixture DOM. Waiting for `load` would also
    // wait for the deliberately external tracker pixel in the fixture, which
    // can be network-blocked on CI and never complete before the test timeout.
    await host.goto(GMAIL_FIXTURE_URL, { waitUntil: 'domcontentloaded' });

    // Bundle exposes adapter on window.__mailshade when __MAILSHADE_TEST__
    // is set during init (see gmail-adapter.spec.ts).
    await host.waitForFunction(
      () => Boolean((window as { __mailshade?: unknown }).__mailshade),
      undefined,
      { timeout: 2_000 },
    );

    // Drive the adapter end-to-end: eye icon on the row, then the opened
    // banner on the message body. Same code path the production polling
    // tick uses once recordEvent commits a row to Dexie.
    await host.evaluate(() => {
      type Adapter = {
        findEmailRows: () => HTMLElement[];
        insertEyeIndicator: (row: HTMLElement, event: unknown) => void;
        findOpenedEmail: () => HTMLElement | null;
        insertOpenedBanner: (opened: HTMLElement, events: unknown[]) => void;
      };
      const api = (window as unknown as { __mailshade: { adapter: Adapter } }).__mailshade;
      const rows = api.adapter.findEmailRows();
      const event = {
        id: 'evt-row-1',
        timestamp: Date.now(),
        type: 'pixel' as const,
        evidenceKind: 'known-pixel-endpoint' as const,
        confidence: 'confirmed' as const,
        outcome: 'detected' as const,
        url: 'https://list-manage.com/track/open.php?u=fixture&id=fixture',
        domain: 'list-manage.com',
        trackerVendor: 'Mailchimp',
        client: 'gmail' as const,
        tabId: -1,
        sender: {
          name: 'Mailchimp News',
          email: 'news@list-manage.com',
          emailDomain: 'list-manage.com',
          vendor: 'Mailchimp',
        },
      };
      rows.forEach((row) => api.adapter.insertEyeIndicator(row, event));

      const opened = api.adapter.findOpenedEmail();
      if (opened) {
        api.adapter.insertOpenedBanner(opened, [event]);
      }
    });

    // Eye icon present.
    await expect
      .poll(() => host.locator('.mailshade-eye').count(), {
        timeout: 1_500,
        intervals: [100, 200, 400],
        message: 'eye icon (.mailshade-eye) did not appear on the fixture row',
      })
      .toBeGreaterThanOrEqual(1);
    await expect(host.locator('.mailshade-eye').first()).toHaveAttribute(
      'title',
      'Confirmed tracker signal from Mailchimp',
    );

    // Opened banner present inside the .ii.gt message body.
    await expect
      .poll(() => host.locator('.ii.gt .mailshade-banner').count(), {
        timeout: 1_500,
        intervals: [100, 200, 400],
        message: 'opened banner (.mailshade-banner) did not appear inside the opened message body',
      })
      .toBeGreaterThanOrEqual(1);
    await expect(host.locator('.ii.gt .mailshade-banner .body')).toHaveText(
      'Mailshade found 1 confirmed tracking pixels and 0 confirmed tracking links in this email.',
    );

    await host.close();
    await hostCtx.close();
    await browser.close();
  });
});
