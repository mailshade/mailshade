/**
 * phase1-w3-fix-popup-e2e — closes phase1-w2 DoD #3.
 *
 * What is verified, end-to-end against the real built bundle:
 *
 *   1. The popup loads at chrome-extension://<id>/popup.html and the three
 *      KPI tiles (today blocked / unique senders / link trackers) render
 *      with numeric values driven by data persisted in MailshadeDB.events
 *      — NOT the loading state, NOT zero-by-default.
 *
 *   2. After a fresh BlockedEvent lands and the SW broadcasts
 *      `{type:'blockedEvent:new'}` over chrome.runtime, the popup re-renders
 *      with the updated count within 500 ms (the DoD SLA).
 *
 * Harness: a disposable copy of `.output/chrome-mv3` promotes only the Gmail
 * optional origin to a required grant. Chromium therefore supplies a real
 * authorized sender when the test injects the report call into a Gmail tab;
 * production sender validation is exercised unchanged. The extension id is
 * discovered from the service-worker URL under `--headless=new`.
 *
 * Both seed events use the production `event:report` message emitted by
 * content scripts. The background persists each event and broadcasts
 * `blockedEvent:new`, so the 500 ms assertion covers the real message path.
 *
 * Assertion uses Playwright's `expect.toHaveText(value, { timeout: 500 })`
 * which polls the DOM until either the value matches or 500 ms elapses.
 * That is the literal Playwright translation of "re-renders within 500 ms".
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import { SUPPORTED_LOCALES } from '../../src/core/locales';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const GMAIL_ORIGIN = 'https://mail.google.com/*';
const GMAIL_SENDER_URL = 'https://mail.google.com/mailshade-popup-sender';

test.describe('popup — DoD #3 (KPI ≤500 ms re-render on blockedEvent:new)', () => {
  let ctx: BrowserContext;
  let extensionId: string;
  let disposable: ReturnType<typeof makeDisposableGrantedExtension>;

  test.beforeAll(async () => {
    // The production message path requires both a real mail-client tab and a
    // live host grant. Keep the grant inside a disposable copy/profile; the
    // shipping manifest remains optional-permission-only.
    disposable = makeDisposableGrantedExtension();
    // MV3 only spawns under `--headless=new`; see chrome-mv3.md §5.
    ctx = await chromium.launchPersistentContext(disposable.profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${disposable.extensionDir}`,
        `--load-extension=${disposable.extensionDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) {
      sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    extensionId = new URL(sw.url()).host;
    expect(extensionId, 'extension id discovered from SW url').toMatch(/^[a-z]{32}$/);
  });

  test.afterAll(async () => {
    await ctx?.close();
    if (disposable) fs.rmSync(disposable.rootDir, { recursive: true, force: true });
  });

  test('renders 3 KPI cards with Dexie-seeded values and re-renders within 500ms of broadcast', async () => {
    // ── Step 1: open a chrome-extension://<id> controller page. It reads the
    //    extension's IndexedDB and asks chrome.scripting to execute inside the
    //    Gmail fixture; it is deliberately not the sender of event:report.
    const messenger = await ctx.newPage();
    await messenger.goto(`chrome-extension://${extensionId}/options.html`);

    await expect(
      messenger.evaluate(
        (origin) => chrome.permissions.contains({ origins: [origin] }),
        GMAIL_ORIGIN,
      ),
      'disposable profile has the Gmail host grant required by sender validation',
    ).resolves.toBe(true);

    // This scenario covers an already-configured inbox. With every client
    // disabled the popup intentionally renders the setup CTA instead of KPIs.
    await messenger.evaluate(async () => {
      await chrome.runtime.sendMessage({
        type: 'settings:update',
        patch: { clients: { gmail: true } },
      });
    });

    // Fresh persistent-context dir → IDB starts empty. Any row we observe
    // afterwards is caused by our explicit production report.
    expect(await readEventCount(messenger), 'IDB starts empty').toBe(0);

    // `event:report` is accepted only from the isolated world of an enabled,
    // granted mail-client tab. A blank Gmail fixture avoids incidental
    // tracker detections while still giving Chrome a genuine sender.tab/url.
    const gmail = await ctx.newPage();
    await gmail.route(GMAIL_SENDER_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>Mailshade popup sender fixture</body></html>',
      }),
    );
    await gmail.goto(GMAIL_SENDER_URL, { waitUntil: 'domcontentloaded' });

    // ── Step 2: report one event through the same RPC used by content scripts.
    await reportOneEvent(messenger, gmail, 'popup-production-event-1');

    // SW write is async — poll until row #1 lands (2 s budget, same as
    // extension-load.spec.ts).
    await expect
      .poll(() => readEventCount(messenger), {
        timeout: 2_000,
        intervals: [50, 100, 200],
        message: 'SW did not persist event:report within 2 s',
      })
      .toBeGreaterThanOrEqual(1);

    // ── Step 3: open the popup. Wait until loading state is replaced by the
    //    KPI grid — that DOM only appears once `report:get` has resolved.
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForSelector('[data-testid="kpi-grid"]', { timeout: 5_000 });

    const kpiValues = popup.locator('[data-testid="kpi-grid"] [data-testid="kpi-value"]');
    await expect(kpiValues, '3 KPI cards (today blocked / senders / link trackers)').toHaveCount(3);

    // The reported event has type='pixel', no sender → totalBlocked=1,
    // uniqueSenders=0, linkTrackers=0. KPI ordering in App.tsx:
    //   nth(0) = totalBlocked, nth(1) = uniqueSenders, nth(2) = linkTrackers.
    await expect(kpiValues.nth(0), 'totalBlocked from seeded event').toHaveText('1', {
      timeout: 3_000,
    });
    await expect(kpiValues.nth(1), 'uniqueSenders').toHaveText('0');
    await expect(kpiValues.nth(2), 'linkTrackers').toHaveText('0');

    // ── Step 4: report event #2. The background persists it and immediately
    //    broadcasts blockedEvent:new to the already-open popup.
    await reportOneEvent(messenger, gmail, 'popup-production-event-2');

    // ── Step 5: the literal DoD assertion — KPI #0 transitions 1 → 2 within
    //    500 ms. Playwright's toHaveText auto-polls; the timeout is the
    //    upper bound on the broadcast → onMessage → refresh → render path.
    await expect(kpiValues.nth(0), 'totalBlocked re-renders within 500 ms').toHaveText('2', {
      timeout: 500,
    });
  });

  test('shows real per-client Shield rules, persists the setting, and opens blocking controls', async () => {
    // Controlled Gmail HTML and a disposable pre-granted profile are not
    // authenticated live-mail or native permission-prompt evidence.
    await ctx.route('https://**/*', (route) => route.abort());
    const controller = await ctx.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html#blocking`);
    await controller.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'settings:update',
        patch: { clients: { gmail: true }, adBlockingMode: 'off', locale: 'ru' },
      }),
    );
    const gmail = await ctx.newPage();
    const gmailUrl = 'https://mail.google.com/mailshade-popup-shield';
    await gmail.route(gmailUrl, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>Mailshade Shield status fixture</body></html>',
      }),
    );
    await gmail.goto(gmailUrl, { waitUntil: 'domcontentloaded' });
    const popup = await ctx.newPage();
    await popup.setViewportSize({ width: 360, height: 720 });
    await gmail.bringToFront();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    const shield = popup.getByTestId('popup-shield');
    await expect(shield).toHaveAttribute('data-state', 'off');
    await expect(popup.locator('html')).toHaveAttribute('lang', 'ru');
    const screenshotDir = path.resolve(__dirname, '../../.output/qa');
    fs.mkdirSync(screenshotDir, { recursive: true });
    await popup.screenshot({
      path: path.join(screenshotDir, 'popup-shield-off.png'),
      fullPage: true,
    });
    await expect
      .poll(() => controller.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
      .not.toContain('inbox-ads-gmail');

    await controller.getByTestId('ad-blocking-webmail').check();
    await expect
      .poll(() => controller.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
      .toContain('inbox-ads-gmail');
    await gmail.bringToFront();
    await popup.reload();
    await expect(shield).toHaveAttribute('data-state', 'enabled');
    await popup.screenshot({
      path: path.join(screenshotDir, 'popup-shield-enabled.png'),
      fullPage: true,
    });
    await expect
      .poll(() =>
        popup.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          return stored['mailshade.settings']?.adBlockingMode;
        }),
      )
      .toBe('webmail');
    await popup.reload();
    await expect(shield).toHaveAttribute('data-state', 'enabled');

    // A checked preference alone must not claim that missing DNR rules are on.
    await controller.evaluate(() =>
      chrome.declarativeNetRequest.updateEnabledRulesets({
        disableRulesetIds: ['inbox-ads-gmail'],
      }),
    );
    await expect(shield).toHaveAttribute('data-state', 'inactive');

    const opened = ctx.waitForEvent('page');
    await popup.getByTestId('popup-shield-manage').click();
    const blocking = await opened;
    await expect(blocking).toHaveURL(`chrome-extension://${extensionId}/options.html#blocking`);
    await blocking.getByTestId('ad-blocking-off').check();
    await expect(shield).toHaveAttribute('data-state', 'off');
    await popup.reload();
    await expect(shield).toHaveAttribute('data-state', 'off');
    await expect
      .poll(() => controller.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
      .not.toContain('inbox-ads-gmail');
    await expect
      .poll(() =>
        popup.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          return stored['mailshade.settings']?.adBlockingMode;
        }),
      )
      .toBe('off');

    await gmail.bringToFront();
    const geometryEvidence = [];
    for (const locale of SUPPORTED_LOCALES) {
      const messages = JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, `../../src/public/_locales/${locale}/messages.json`),
          'utf8',
        ),
      ) as Record<string, { message: string }>;
      await controller.evaluate(
        (nextLocale) =>
          chrome.runtime.sendMessage({
            type: 'settings:update',
            patch: { locale: nextLocale },
          }),
        locale,
      );
      await expect(popup.locator('html')).toHaveAttribute('lang', locale.replace('_', '-'));
      const kpiLabel = messages.kpi_trackers_blocked?.message;
      if (!kpiLabel) throw new Error(`Missing KPI translation for ${locale}`);
      await expect(popup.getByTestId('kpi-label').first()).toHaveText(kpiLabel);
      await expect(shield).toHaveAttribute('data-state', 'off');
      await expect(popup.getByTestId('popup-shield-manage')).toBeVisible();
      const geometry = await popup.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        const errors: string[] = [];
        const tolerance = 0.75;
        const inside = (inner: DOMRect, outer: DOMRect) =>
          inner.left >= outer.left - tolerance &&
          inner.right <= outer.right + tolerance &&
          inner.top >= outer.top - tolerance &&
          inner.bottom <= outer.bottom + tolerance;
        const textRects = (node: Element) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
        };
        const labels = [...document.querySelectorAll('[data-testid="kpi-label"]')];
        labels.forEach((label, index) => {
          const box = label.parentElement!.getBoundingClientRect();
          if (textRects(label).some((rect) => !inside(rect, box)))
            errors.push(`kpi-${index}-text-overflow`);
        });
        const message = document.querySelector('[data-testid="trial-message"]')!;
        const trial = message.parentElement!.getBoundingClientRect();
        const button = document
          .querySelector('[data-testid="trial-upgrade"]')!
          .getBoundingClientRect();
        const messageRects = textRects(message);
        if (messageRects.some((rect) => !inside(rect, trial)))
          errors.push('trial-message-overflow');
        if (!inside(button, trial)) errors.push('trial-button-overflow');
        if (
          messageRects.some(
            (rect) =>
              Math.min(rect.right, button.right) - Math.max(rect.left, button.left) > tolerance &&
              Math.min(rect.bottom, button.bottom) - Math.max(rect.top, button.top) > tolerance,
          )
        )
          errors.push('trial-message-button-overlap');
        const manage = document
          .querySelector('[data-testid="popup-shield-manage"]')!
          .getBoundingClientRect();
        if (manage.left < 0 || manage.right > innerWidth + tolerance)
          errors.push('shield-button-overflow');
        if (document.documentElement.scrollWidth > innerWidth)
          errors.push('page-horizontal-overflow');
        return {
          language: document.documentElement.lang,
          width: innerWidth,
          kpiLabels: labels.length,
          trialTextLines: messageRects.length,
          errors,
        };
      });
      expect(geometry.kpiLabels, `${locale}: all KPI labels measured`).toBe(3);
      expect(
        geometry.errors,
        `${locale}: real text ranges stay inside cards and do not overlap`,
      ).toEqual([]);
      geometryEvidence.push(geometry);
      if (locale === 'ru')
        await popup.screenshot({
          path: path.join(screenshotDir, 'popup-shield-off.png'),
          fullPage: true,
        });
    }
    fs.writeFileSync(
      path.join(screenshotDir, 'popup-layout-10-locales.json'),
      `${JSON.stringify(geometryEvidence, null, 2)}\n`,
    );
    await Promise.all([controller.close(), gmail.close(), popup.close(), blocking.close()]);
  });
});

/**
 * Read MailshadeDB.events row count from a chrome-extension://<id>/* page.
 * Mirrors readEventCount in extension-load.spec.ts. Resolves 0 when the DB
 * does not exist yet, so we never create an empty v1 DB that would later
 * block Dexie's upgrade (chrome-mv3.md §11).
 */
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

async function reportOneEvent(controller: Page, senderTab: Page, id: string): Promise<void> {
  const response = await controller.evaluate(
    async ({ eventId, senderUrl }) => {
      const tabs = await chrome.tabs.query({});
      const sender = tabs.find((tab) => tab.url === senderUrl);
      if (typeof sender?.id !== 'number') {
        return { ok: false, error: 'sender-tab-not-found' };
      }

      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: sender.id },
        world: 'ISOLATED',
        func: async (injectedEventId: string) =>
          chrome.runtime.sendMessage({
            type: 'event:report',
            event: {
              id: injectedEventId,
              timestamp: Date.now(),
              type: 'pixel',
              evidenceKind: 'known-pixel-endpoint',
              confidence: 'confirmed',
              outcome: 'detected',
              url: 'https://list-manage.com/',
              domain: 'list-manage.com',
              client: 'gmail',
              tabId: -1,
              message: { messageId: injectedEventId },
              occurrenceId: injectedEventId,
            },
          }),
        args: [eventId],
      });
      return injection?.result;
    },
    { eventId: id, senderUrl: senderTab.url() },
  );
  expect(response).toEqual({ ok: true });
}

function makeDisposableGrantedExtension(): {
  rootDir: string;
  extensionDir: string;
  profileDir: string;
} {
  if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    throw new Error('Missing .output/chrome-mv3; run pnpm build before Playwright');
  }

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-popup-e2e-'));
  const extensionDir = path.join(rootDir, 'extension');
  const profileDir = path.join(rootDir, 'profile');
  fs.cpSync(buildDir, extensionDir, { recursive: true });
  fs.mkdirSync(profileDir);

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    host_permissions?: string[];
    optional_host_permissions?: string[];
  };
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), GMAIL_ORIGIN])];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
    (origin) => origin !== GMAIL_ORIGIN,
  );
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  return { rootDir, extensionDir, profileDir };
}
