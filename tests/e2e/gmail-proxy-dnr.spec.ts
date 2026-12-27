import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const GMAIL_ORIGIN = 'https://mail.google.com/*';
const FIXTURE_URL = 'https://mail.google.com/mailshade-gmail-proxy-dnr';
const PROXY_ORIGIN = 'https://ci5.googleusercontent.com';
const TRACKER_PROXY_URL =
  `${PROXY_ORIGIN}/proxy/mailshade-tracker-cache=s0-d-e1-ft` +
  '#https://list-manage.com/track/open.php?u=fixture&id=recipient';
const BENIGN_PROXY_URL =
  `${PROXY_ORIGIN}/proxy/mailshade-benign-cache=s0-d-e1-ft` +
  '#https://cdn.example.test/newsletter-logo.png';
const SAME_HOST_BENIGN_PROXY_URL =
  `${PROXY_ORIGIN}/proxy/mailshade-same-host-benign-cache=s0-d-e1-ft` +
  '#https://list-manage.com/images/brand-logo.png';
const RUN_REAL_PERMISSION_E2E = process.env.MAILSHADE_REAL_PERMISSION_E2E === '1';

const ONE_PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

test('production build blocks only a known endpoint embedded in a Gmail proxy URL', async () => {
  test.skip(
    !RUN_REAL_PERMISSION_E2E,
    'Set MAILSHADE_REAL_PERMISSION_E2E=1 and accept the native Gmail host-permission prompt',
  );

  let context: BrowserContext | undefined;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-gmail-proxy-e2e-'));
  try {
    // Load the exact production output. Unlike legacy registration fixtures,
    // this test neither copies nor edits manifest.json to turn Gmail into a
    // required host permission.
    context = await chromium.launchPersistentContext(profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${buildDir}`,
        `--load-extension=${buildDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--no-sandbox',
      ],
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extensionId = new URL(worker.url()).host;
    expect(extensionId).toMatch(/^[a-z]{32}$/);

    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/onboarding.html`);
    const manifestScope = await controller.evaluate(() => {
      const manifest = chrome.runtime.getManifest();
      return {
        required: manifest.host_permissions ?? [],
        optional: manifest.optional_host_permissions ?? [],
      };
    });
    expect(manifestScope.required).not.toContain(GMAIL_ORIGIN);
    expect(manifestScope.optional).toContain(GMAIL_ORIGIN);
    await expect(
      controller.evaluate(
        (origin) => chrome.permissions.contains({ origins: [origin] }),
        GMAIL_ORIGIN,
      ),
    ).resolves.toBe(false);

    await controller.locator('[data-testid="onboarding-cta-get-started"]').click();
    await controller.locator('[data-testid="onboarding-client-checkbox-gmail"]').check();
    await controller.locator('[data-testid="onboarding-continue"]').click({ noWaitAfter: true });

    await expect
      .poll(
        () =>
          controller.evaluate(
            (origin) => chrome.permissions.contains({ origins: [origin] }),
            GMAIL_ORIGIN,
          ),
        {
          timeout: 60_000,
          message: 'The real optional Gmail host request must be granted in this clean profile',
        },
      )
      .toBe(true);

    const settingsResponse = await controller.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'settings:update',
        patch: {
          clients: {
            gmail: true,
            outlook: false,
            office365: false,
            superhuman: false,
            yahoo: false,
            protonmail: false,
          },
        },
      }),
    );
    expect(settingsResponse).not.toMatchObject({ error: expect.any(String) });
    await expect
      .poll(
        () =>
          controller.evaluate(async () => {
            const rules = await chrome.declarativeNetRequest.getDynamicRules();
            return {
              direct: rules.filter((rule) => rule.id > 10_000 && rule.id < 15_000).length,
              gmailProxy: rules.filter((rule) => rule.id > 15_000 && rule.id < 20_000).length,
            };
          }),
        { timeout: 10_000 },
      )
      .toEqual({ direct: 86, gmailProxy: 86 });

    const inbox = await context.newPage();
    const proxyRouteHits: string[] = [];
    await inbox.route(`${PROXY_ORIGIN}/**`, async (route) => {
      proxyRouteHits.push(route.request().url());
      await route.fulfill({ status: 200, contentType: 'image/gif', body: ONE_PIXEL_GIF });
    });
    await inbox.route(FIXTURE_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: fixtureHtml(),
      }),
    );
    await inbox.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });

    await expect.poll(() => imageStatus(inbox, '#benign'), { timeout: 5_000 }).toBe('loaded');
    await expect
      .poll(() => imageStatus(inbox, '#same-host-benign'), { timeout: 5_000 })
      .toBe('loaded');
    await expect.poll(() => imageStatus(inbox, '#tracker'), { timeout: 5_000 }).toBe('blocked');

    expect(
      proxyRouteHits.some((url) => url.includes('/proxy/mailshade-tracker-cache=')),
      'known tracker proxy must be cancelled before the network route',
    ).toBe(false);
    expect(
      proxyRouteHits.some((url) => url.includes('/proxy/mailshade-benign-cache=')),
      'ordinary Gmail-proxied image must reach the network route',
    ).toBe(true);
    expect(
      proxyRouteHits.some((url) => url.includes('/proxy/mailshade-same-host-benign-cache=')),
      'a benign sibling path on the tracker vendor host must not be broad-blocked',
    ).toBe(true);
  } finally {
    await context?.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

async function imageStatus(page: Page, selector: string): Promise<string | null> {
  return page.locator(selector).getAttribute('data-status');
}

function fixtureHtml(): string {
  const image = (id: string, src: string) =>
    `<img id="${id}" data-status="pending" ` +
    `onload="this.dataset.status='loaded'" onerror="this.dataset.status='blocked'" ` +
    `src="${src.replaceAll('&', '&amp;')}" alt="">`;
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>Gmail proxy DNR</title></head>' +
    '<body>' +
    image('tracker', TRACKER_PROXY_URL) +
    image('benign', BENIGN_PROXY_URL) +
    image('same-host-benign', SAME_HOST_BENIGN_PROXY_URL) +
    '</body></html>'
  );
}
