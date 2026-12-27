/**
 * Fail-closed production smoke for service-worker boot without host grants.
 *
 * A synced `clients.gmail=true` value is not authority to inspect or block a
 * local Gmail profile. With no optional host grant, DNR stays empty and a
 * forged event report from an extension page is rejected. The granted path is
 * covered by dynamic-content-registration.spec.ts.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

test.describe('extension production pipeline', () => {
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
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    extensionId = new URL(sw.url()).host;
    expect(extensionId, 'extension id discovered from SW url').toMatch(/^[a-z]{32}$/);
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test('does not block or accept reports before the Gmail host grant exists', async () => {
    const reader = await ctx.newPage();
    await reader.goto(`chrome-extension://${extensionId}/options.html`);
    expect(await readEventCount(reader), 'IDB starts empty').toBe(0);
    // Simulate a true value arriving through Chrome Sync without the optional
    // permission ever being granted in this profile.
    await reader.evaluate(async () => {
      await chrome.runtime.sendMessage({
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
      });
    });

    const fixturePage = await ctx.newPage();
    let trackerRouteHits = 0;
    await fixturePage.route('https://list-manage.com/**', async (route) => {
      trackerRouteHits += 1;
      await route.fulfill({
        status: 200,
        contentType: 'image/gif',
        body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
      });
    });
    await fixturePage.route('https://mail.google.com/mailshade-fixture', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body:
          '<!doctype html><html><head><meta charset="utf-8">' +
          '<title>mailshade-fixture</title></head><body>' +
          '<img id="pixel" data-status="pending" ' +
          'onload="this.dataset.status=\'loaded\'" onerror="this.dataset.status=\'blocked\'" ' +
          'src="https://list-manage.com/track/open.php?u=fixture&id=fixture" alt="">' +
          '</body></html>',
      });
    });
    await fixturePage.goto('https://mail.google.com/mailshade-fixture', { waitUntil: 'load' });

    await expect
      .poll(() => fixturePage.locator('#pixel').getAttribute('data-status'), {
        timeout: 2_000,
        message: 'Expected the image to remain unblocked without a Gmail grant',
      })
      .toBe('loaded');
    expect(trackerRouteHits, 'No host grant means no Gmail-scoped DNR rule').toBe(1);

    const permissions = await reader.evaluate(() => chrome.runtime.getManifest().permissions ?? []);
    expect(permissions).not.toContain('declarativeNetRequestFeedback');
    expect(permissions).toContain('declarativeNetRequest');

    await expectReportRejected(reader, 'extension-load-forged-report');
    expect(await readEventCount(reader)).toBe(0);
  });
});

async function expectReportRejected(page: Page, id: string): Promise<void> {
  const response = await page.evaluate(async (eventId) => {
    return chrome.runtime.sendMessage({
      type: 'event:report',
      event: {
        id: eventId,
        timestamp: Date.now(),
        type: 'pixel',
        url: 'https://list-manage.com/',
        domain: 'list-manage.com',
        client: 'gmail',
        tabId: -1,
        message: { messageId: 'fixture-message' },
        occurrenceId: 'fixture-open',
      },
    });
  }, id);
  expect(response).toEqual({ ok: false, error: 'unauthorized-sender' });
}

async function readEventCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        if (!('databases' in indexedDB)) {
          resolve(0);
          return;
        }
        void indexedDB
          .databases()
          .then((dbs) => {
            const exists = dbs.some((d) => d.name === 'MailshadeDB');
            if (!exists) {
              resolve(0);
              return;
            }
            const req = indexedDB.open('MailshadeDB');
            req.onerror = () => reject(req.error ?? new Error('idb open failed'));
            req.onsuccess = () => {
              const db = req.result;
              if (!db.objectStoreNames.contains('events')) {
                db.close();
                resolve(0);
                return;
              }
              const tx = db.transaction('events', 'readonly');
              const countReq = tx.objectStore('events').count();
              countReq.onsuccess = () => {
                resolve(countReq.result);
                db.close();
              };
              countReq.onerror = () => reject(countReq.error ?? new Error('count failed'));
            };
          })
          .catch(reject);
      }),
  );
}
