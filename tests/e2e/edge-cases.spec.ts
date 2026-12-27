/**
 * phase1-w4-t3 — Day-19 launch scenario #5, edge cases.
 *
 * Two sub-cases per docs/07-roadmap-4weeks.md §День 19 bullet 5:
 *
 *   (a) 0 trackers in a Gmail inbox:
 *       - adapter renders ZERO `.mailshade-eye` icons (no events fed in,
 *         no rows tagged).
 *       - popup KPI tiles all show 0.
 *       - popup `data-testid="empty-today"` empty state is visible.
 *
 *   (b) 1000+ tracker pixels in a single opened message:
 *       - adapter does NOT crash when 1000 synthesised events are passed
 *         through `insertOpenedBanner`. (The eye-icon loop runs once per
 *         row, so the row-count is bounded at 1; the BANNER aggregation
 *         is where the 1000-event path lives.)
 *       - the rendered banner records the correct pixel + link counts
 *         and the wallclock to mount stays under 1 s (acceptance limit).
 *
 *   Note on the "1000+" formatting nuance: the production banner today
 *   prints the raw integer (`String(pixelCount)` in gmail.adapter.ts).
 *   The DoD-aspirational "1000+" cap is documented as a follow-up in
 *   docs/e2e-edge-cases.md (forbidden_paths covers src/content/, so the
 *   formatting change cannot land in this spec's scope). The spec
 *   asserts the COUNT was aggregated correctly, which is the underlying
 *   correctness check the DoD line is gating.
 *
 * Harness: plain headless + addInitScript, identical pattern to
 * gmail-adapter.spec.ts. No persistent context — the popup KPI assertion
 * for sub-case (a) needs the real extension chrome.storage; we add a
 * second `launchPersistentContext` for that read.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const gmailBundlePath = path.resolve(__dirname, '../../.output/chrome-mv3/content-gmail.js');

const cleanFixture = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/gmail-edge-0-trackers.html'),
  'utf-8',
);
const stressFixture = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/gmail-edge-1000-trackers.html'),
  'utf-8',
);

const CLEAN_FIXTURE_URL = 'https://mail.google.com/mailshade-w4-edge-clean';
const STRESS_FIXTURE_URL = 'https://mail.google.com/mailshade-w4-edge-stress';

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

test.describe('edge-cases — phase1-w4-t3 (scenario #5)', () => {
  test('(a) 0 trackers — no eye icons, popup KPIs all zero with empty-today state', async () => {
    // Adapter-side: drive the bundle against the clean fixture, assert
    // ZERO eye icons rendered after one tick.
    const browser = await chromium.launch({ headless: true });
    const adapterCtx = await browser.newContext();
    const adapterPage = await adapterCtx.newPage();
    await adapterPage.route(CLEAN_FIXTURE_URL, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: cleanFixture }),
    );
    await adapterPage.addInitScript((messages: Record<string, string>) => {
      (globalThis as { __MAILSHADE_TEST__?: boolean }).__MAILSHADE_TEST__ = true;
      (globalThis as { chrome?: unknown }).chrome = {
        i18n: {
          getMessage: (key: string, subs?: string | string[]) => {
            const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
            let out = messages[key] ?? '';
            list.forEach((s, i) => {
              out = out.replace('$' + (i + 1), s);
            });
            return out;
          },
          getUILanguage: () => 'en',
        },
        runtime: { sendMessage: () => Promise.resolve({ recentActivity: [] }) },
      };
    }, GMAIL_I18N);
    await adapterPage.addInitScript({ path: gmailBundlePath });
    await adapterPage.goto(CLEAN_FIXTURE_URL);

    await adapterPage.waitForFunction(
      () => Boolean((window as { __mailshade?: unknown }).__mailshade),
      undefined,
      { timeout: 2_000 },
    );

    // Production path: the polling tick in main() calls findEmailRows ↦
    // insertEyeIndicator only when there are BlockedEvent rows in Dexie
    // for that row's sender. With zero events fed in, no icons should
    // ever appear.
    await adapterPage.waitForTimeout(300);
    expect(await adapterPage.locator('.mailshade-eye').count(), '0 events → 0 eye icons').toBe(0);
    expect(
      await adapterPage.locator('.mailshade-banner').count(),
      '0 events → 0 opened banners',
    ).toBe(0);

    await adapterPage.close();
    await adapterCtx.close();
    await browser.close();

    // Popup side: open the real MV3 build with a fresh persistent context
    // (zero events ever recorded in Dexie). Assert KPIs == 0 and the
    // EmptyToday block is shown.
    const extensionBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-edge-extension-'));
    fs.cpSync(buildDir, extensionBuildDir, { recursive: true });

    // This scenario starts after Gmail was configured and its optional host
    // prompt was accepted. Promote that one origin only in the disposable
    // test manifest so chrome.permissions.contains observes a real grant.
    const manifestPath = path.join(extensionBuildDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      host_permissions?: string[];
      optional_host_permissions?: string[];
    };
    const gmailOrigin = 'https://mail.google.com/*';
    manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), gmailOrigin])];
    manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
      (origin) => origin !== gmailOrigin,
    );
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const ctx = await chromium.launchPersistentContext('', {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionBuildDir}`,
        `--load-extension=${extensionBuildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });
    try {
      let [sw] = ctx.serviceWorkers();
      if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
      const extensionId = new URL(sw.url()).host;
      expect(extensionId).toMatch(/^[a-z]{32}$/);

      // The zero-event assertion is for a configured Gmail inbox. A truly
      // fresh profile shows the onboarding CTA instead of the KPI surface.
      await sw.evaluate(async () => {
        const key = 'mailshade.settings';
        const stored = await chrome.storage.sync.get(key);
        const current = (stored[key] ?? {}) as { clients?: Record<string, boolean> };
        await chrome.storage.sync.set({
          [key]: {
            ...current,
            clients: { ...(current.clients ?? {}), gmail: true },
          },
        });
      });

      const popup = await ctx.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      await popup.waitForSelector('[data-testid="kpi-grid"]', { timeout: 5_000 });

      const kpis = popup.locator('[data-testid="kpi-grid"] [data-testid="kpi-value"]');
      await expect(kpis).toHaveCount(3);
      await expect(kpis.nth(0), 'totalBlocked == 0').toHaveText('0');
      await expect(kpis.nth(1), 'uniqueSenders == 0').toHaveText('0');
      await expect(kpis.nth(2), 'linkTrackers == 0').toHaveText('0');
      await expect(
        popup.locator('[data-testid="empty-today"]'),
        'EmptyToday block renders when there are no events today',
      ).toBeVisible();
    } finally {
      await ctx.close();
      fs.rmSync(extensionBuildDir, { recursive: true, force: true });
    }
  });

  test('(b) 1000+ trackers — adapter does not crash, banner aggregates count, < 1s render', async () => {
    const browser = await chromium.launch({ headless: true });
    const ctx2 = await browser.newContext();
    const page = await ctx2.newPage();
    await page.route(STRESS_FIXTURE_URL, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: stressFixture }),
    );
    await page.addInitScript((messages: Record<string, string>) => {
      (globalThis as { __MAILSHADE_TEST__?: boolean }).__MAILSHADE_TEST__ = true;
      (globalThis as { chrome?: unknown }).chrome = {
        i18n: {
          getMessage: (key: string, subs?: string | string[]) => {
            const list = Array.isArray(subs) ? subs : subs ? [subs] : [];
            let out = messages[key] ?? '';
            list.forEach((s, i) => {
              out = out.replace('$' + (i + 1), s);
            });
            return out;
          },
          getUILanguage: () => 'en',
        },
        runtime: { sendMessage: () => Promise.resolve({ recentActivity: [] }) },
      };
    }, GMAIL_I18N);
    await page.addInitScript({ path: gmailBundlePath });
    await page.goto(STRESS_FIXTURE_URL);

    await page.waitForFunction(
      () => Boolean((window as { __mailshade?: unknown }).__mailshade),
      undefined,
      { timeout: 2_000 },
    );

    // Drive the adapter with 1000 pixel events + 50 link events. The
    // banner aggregation is the hot loop under stress; `insertOpenedBanner`
    // counts events.filter(...).length, builds one banner DOM node, and
    // prepends it. We assert it (a) doesn't crash, (b) commits the
    // banner under the 1000ms budget, (c) the banner body reflects the
    // correct aggregate counts (1000 pixel / 50 link).
    const elapsedMs = await page.evaluate(() => {
      type Adapter = {
        findEmailRows: () => HTMLElement[];
        insertEyeIndicator: (row: HTMLElement, event: unknown) => void;
        findOpenedEmail: () => HTMLElement | null;
        insertOpenedBanner: (opened: HTMLElement, events: unknown[]) => void;
      };
      const api = (window as unknown as { __mailshade: { adapter: Adapter } }).__mailshade;

      const events: unknown[] = [];
      const base = {
        domain: 'list-manage.com',
        trackerVendor: 'Mailchimp',
        confidence: 'confirmed' as const,
        outcome: 'detected' as const,
        client: 'gmail' as const,
        tabId: -1,
        sender: {
          name: 'MegaSend',
          email: 'blast@list-manage.com',
          emailDomain: 'list-manage.com',
          vendor: 'Mailchimp',
        },
      };
      const now = Date.now();
      for (let i = 0; i < 1000; i++) {
        events.push({
          ...base,
          id: 'evt-pixel-' + i,
          timestamp: now,
          type: 'pixel' as const,
          evidenceKind: 'known-pixel-endpoint' as const,
          url: 'https://list-manage.com/track/open.php?u=' + i + '&id=' + i,
        });
      }
      for (let i = 0; i < 50; i++) {
        events.push({
          ...base,
          id: 'evt-link-' + i,
          timestamp: now,
          type: 'link' as const,
          evidenceKind: 'known-link-redirect' as const,
          url: 'https://list-manage.com/track/click?u=' + i + '&id=' + i,
        });
      }

      const start = performance.now();
      // Run the row + banner path. The row path is bounded at 1 row
      // (the fixture has 1); the banner path is where the 1050 events
      // are aggregated.
      const rows = api.adapter.findEmailRows();
      rows.forEach((row) => api.adapter.insertEyeIndicator(row, events[0]));
      const opened = api.adapter.findOpenedEmail();
      if (!opened) throw new Error('opened message body (.ii.gt) missing in stress fixture');
      api.adapter.insertOpenedBanner(opened, events);
      const end = performance.now();
      return end - start;
    });

    // Wall-time budget — generous because CI is often slow; the local
    // dev machine sees <50 ms.
    expect(elapsedMs, 'adapter must render the 1050-event banner in < 1s').toBeLessThan(1000);

    // Banner is in the DOM.
    const banner = page.locator('.ii.gt .mailshade-banner');
    await expect(banner).toHaveCount(1);
    // Banner aggregation counts the events — the host element exposes
    // dataset.pixelCount / dataset.linkCount so adapters and tests can
    // assert idempotency / aggregation without piercing shadow DOM.
    // The production banner currently prints the raw integer in the
    // shadow body; the "1000+" cap is a documented follow-up in
    // docs/e2e-edge-cases.md (forbidden_paths covers src/content/).
    expect(await banner.first().getAttribute('data-pixel-count')).toBe('1000');
    expect(await banner.first().getAttribute('data-link-count')).toBe('50');

    await page.close();
    await ctx2.close();
    await browser.close();
  });
});
