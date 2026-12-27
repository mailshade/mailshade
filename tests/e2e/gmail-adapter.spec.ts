/**
 * phase1-w2-t3 DoD — Gmail adapter Playwright fixture spec.
 *
 * Loads the built content-gmail.js bundle into a static Gmail-like fixture
 * page via `page.addInitScript` (no live extension, no real network),
 * exercises the adapter through the runtime test hook, and asserts that
 * at least one `.mailshade-eye` host element appears within 1000ms.
 *
 * Why addInitScript and not extension auto-injection: WXT 0.19.x classifies
 * `content-gmail.ts` as an unlisted-script (filename does not match the
 * `*.content.[jt]s?(x)` glob; see find-entrypoints.mjs:364). The build
 * still produces `.output/chrome-mv3/content-gmail.js`; we just load it
 * ourselves. Manifest auto-injection on `https://mail.google.com/*` is
 * wired by phase1-w2-t7 (the task with write access to wxt.config.ts).
 *
 * This file is authored here; t7 registers it in playwright.config.ts
 * under a second project entry.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(__dirname, '../../.output/chrome-mv3/content-gmail.js');
const fixturePath = path.resolve(__dirname, '../fixtures/gmail-inbox.html');

test.describe('gmail-adapter — fixture inbox', () => {
  let ctx: BrowserContext;

  test.beforeAll(async () => {
    const browser = await chromium.launch({ headless: true });
    ctx = await browser.newContext();
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test('inserts ≥1 .mailshade-eye on the fixture inbox within 1000ms', async () => {
    const page = await ctx.newPage();

    // Pre-load: flag the runtime test hook + shim chrome.i18n so the
    // adapter's t() call resolves to a deterministic string. Must run
    // before the bundle loads so the hook is observed during main().
    await page.addInitScript(() => {
      (globalThis as { __MAILSHADE_TEST__?: boolean }).__MAILSHADE_TEST__ = true;
      const messages: Record<string, string> = {
        in_page_eye_confirmed: 'Confirmed tracker signal from $1',
        in_page_banner_confirmed:
          'Mailshade found $1 confirmed tracking pixels and $2 confirmed tracking links in this email.',
        gmail_banner_sender_prefix: 'Sender:',
        gmail_banner_details: 'Details',
        gmail_banner_dismiss: 'Dismiss',
      };
      (globalThis as { chrome?: unknown }).chrome = {
        i18n: {
          getMessage: (key: string, subs?: string | string[]) => {
            const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
            let out = messages[key] ?? '';
            list.forEach((s, i) => {
              out = out.replace(`$${i + 1}`, s);
            });
            out = out.replace(/\$([A-Z0-9_]+)\$/g, () => list[0] ?? '');
            return out;
          },
          getUILanguage: () => 'en',
        },
      };
    });

    await page.addInitScript({ path: bundlePath });

    await page.goto(`file://${fixturePath}`);

    // The bundle's main() exposes the adapter on window.__mailshade when
    // the test hook is set. Wait for it before driving the adapter.
    await page.waitForFunction(
      () => Boolean((window as { __mailshade?: unknown }).__mailshade),
      undefined,
      { timeout: 1000 },
    );

    // Drive the adapter directly — equivalent to what the production
    // poll-and-apply loop does once recordEvent has logged a hit.
    await page.evaluate(() => {
      type Adapter = {
        findEmailRows: () => HTMLElement[];
        insertEyeIndicator: (row: HTMLElement, event: unknown) => void;
      };
      const api = (window as unknown as { __mailshade: { adapter: Adapter } }).__mailshade;
      const rows = api.adapter.findEmailRows();
      rows.forEach((row, i) => {
        api.adapter.insertEyeIndicator(row, {
          id: 'evt-' + i,
          timestamp: Date.now(),
          type: 'pixel',
          evidenceKind: 'known-pixel-endpoint',
          confidence: 'confirmed',
          outcome: 'detected',
          url: 'https://list-manage.com/track/open',
          domain: 'list-manage.com',
          trackerVendor: 'Mailchimp',
          client: 'gmail',
          tabId: -1,
        });
      });
    });

    await expect
      .poll(() => page.locator('.mailshade-eye').count(), {
        timeout: 1_000,
        intervals: [50, 100, 200],
        message: 'Expected ≥1 .mailshade-eye element within 1000ms of bundle init',
      })
      .toBeGreaterThanOrEqual(1);
    await expect(page.locator('.mailshade-eye').first()).toHaveAttribute(
      'title',
      'Confirmed tracker signal from Mailchimp',
    );

    await page.close();
  });
});
