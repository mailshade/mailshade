/**
 * phase1-w3-t8 + phase1-w4-t3 — link-warning modal e2e.
 *
 * What we verify, end-to-end:
 *
 *   Test 1 (phase1-w3-t8): list-manage anchor click → modal renders at
 *   `.mailshade-link-warning` (open shadow) → no fictitious direct
 *   destination is offered because list-manage is opaque → an explicit
 *   "Continue through tracked link" follows the original URL.
 *
 *   Test 2 (phase1-w4-t3, day-19 scenario #2): Iterable anchor click
 *   (`?url=<plain-encoded real URL>`, mode=param) → modal renders → "Open
 *   directly" navigates to the UNWRAPPED real URL, NOT the original
 *   tracker URL. This case is the only one that genuinely proves the
 *   "Open directly" branch dispatches to `unwrapped.real` rather than
 *   the original href, because Iterable's `real !== original`.
 *
 *   See docs/e2e-link-warning.md for the toast-confirmation note —
 *   the current content-script `defaultOnTrackerLink` handler does not
 *   surface a toast (toast UI is React, content scripts are vanilla DOM
 *   to fit the 80 KB content-script budget). Wiring a toast bridge
 *   belongs to a follow-up `src/**` task that owns the content-script
 *   forbidden_paths; this spec asserts the modal-closes-and-navigates
 *   side effect that ships today.
 *
 * Harness mirrors gmail-adapter.spec.ts (plain headless +
 * addInitScript) — content-gmail.ts is an unlisted-script and is not
 * manifest-injected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(__dirname, '../../.output/chrome-mv3/content-gmail.js');
const fixtureHtml = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/link-warning-host.html'),
  'utf-8',
);
const FIXTURE_URL = 'https://mail.google.com/mailshade-link-fixture';
const TRACKER_URL = 'https://example.us2.list-manage.com/track/click?u=foo&id=bar';

// Iterable URL pattern is `https://links.iterable.com/u/click?url=<plain URL>`.
// `paramExtractor('url', 'plain')` decodes whatever is at &url=...; we set it
// to a known landing page so `real !== original`. This is the only way to
// prove the open-directly button navigates to `real` and not the original
// tracker href.
const ITERABLE_REAL_URL = 'https://landing.example.com/welcome';
const ITERABLE_ORIGINAL_URL =
  'https://links.iterable.com/u/click?url=' + encodeURIComponent(ITERABLE_REAL_URL);

const COPY = {
  link_warning_title: 'Tracker link',
  link_warning_body: 'Open the destination directly without visiting the tracking redirect.',
  link_warning_opaque_title: 'Tracking redirect',
  link_warning_opaque_body: 'The destination is hidden. Continuing will open the tracked link.',
  link_warning_continue_tracked: 'Continue through tracked link',
  link_warning_possible_title: 'Possible tracking redirect',
  link_warning_possible_body: 'Review the URL before continuing.',
  link_warning_continue_possible: 'Continue to link',
  link_warning_allow_domain: 'Allow this domain',
  link_warning_original_label: 'Original URL',
  link_warning_real_label: 'Real destination',
  link_warning_open_directly: 'Open directly',
  link_warning_open_original: 'Open original',
  link_warning_whitelist: 'Add to whitelist',
  link_warning_dont_show: "Don't show again",
  link_warning_cancel: 'Cancel',
} as const satisfies Record<string, string>;

async function setupGmailContentScript(page: Page): Promise<void> {
  await page.addInitScript((messages: Record<string, string>) => {
    (globalThis as { __MAILSHADE_TEST__?: boolean }).__MAILSHADE_TEST__ = true;
    (
      globalThis as {
        __MAILSHADE_EFFECTIVE_SETTINGS_READY__?: boolean;
      }
    ).__MAILSHADE_EFFECTIVE_SETTINGS_READY__ = false;
    // Stubbed `chrome.runtime.sendMessage` doubles as a recorder for the
    // `toast:show` notification emitted by `defaultOnTrackerLink.onOpenDirectly`
    // (phase2-w1-fix-link-toast-bridge). The runtime message itself is a
    // best-effort broadcast — there is no consumer in the test harness, so
    // the spec proves the PRODUCER side via a console-prefixed log that
    // survives the post-click navigation (window globals do NOT).
    (globalThis as { chrome?: unknown }).chrome = {
      i18n: { getMessage: (k: string) => messages[k] ?? '', getUILanguage: () => 'en' },
      runtime: {
        sendMessage: (msg: unknown) => {
          try {
            const type =
              msg && typeof msg === 'object' ? (msg as { type?: string }).type : undefined;

            if (type === 'settings:get') {
              // Production content runtimes are registered only after the
              // optional Gmail origin is granted. They then fail closed until
              // the background returns this entitlement-aware snapshot. This
              // isolated modal harness injects the already-built runtime
              // directly, so model that post-grant snapshot explicitly.
              const effectiveSettings = {
                clients: {
                  gmail: true,
                  outlook: false,
                  office365: false,
                  superhuman: false,
                  yahoo: false,
                  protonmail: false,
                },
                blockLinkTrackers: true,
                showLinkWarning: true,
                whitelistedDomains: [],
                whitelistedSenders: [],
                blockedSenders: [],
              };
              return new Promise((resolve) => {
                setTimeout(() => {
                  resolve(effectiveSettings);
                  // The await continuation in the content script runs as a
                  // microtask before this timer, so the ready flag means the
                  // snapshot has actually been applied, not merely requested.
                  setTimeout(() => {
                    (
                      globalThis as {
                        __MAILSHADE_EFFECTIVE_SETTINGS_READY__?: boolean;
                      }
                    ).__MAILSHADE_EFFECTIVE_SETTINGS_READY__ = true;
                  }, 0);
                }, 0);
              });
            }

            if (type === 'toast:show') {
              // eslint-disable-next-line no-console
              console.log('__MAILSHADE_TOAST_EMIT__:' + JSON.stringify(msg));
            }
          } catch {
            /* ignore stringify failures — non-fatal for the spec */
          }
          return Promise.resolve({ recentActivity: [] });
        },
      },
    };
  }, COPY);
  await page.addInitScript({ path: bundlePath });
}

async function waitForEffectiveGmailSettings(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (globalThis as { __MAILSHADE_EFFECTIVE_SETTINGS_READY__?: boolean })
        .__MAILSHADE_EFFECTIVE_SETTINGS_READY__ === true,
    undefined,
    { timeout: 2_000 },
  );
}

interface ToastEmit {
  type: string;
  variant?: string;
  payload?: { originalHost?: string | null; unwrappedHost?: string | null };
}

function collectToastEmits(page: Page): ToastEmit[] {
  const emits: ToastEmit[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (!text.startsWith('__MAILSHADE_TOAST_EMIT__:')) return;
    try {
      emits.push(JSON.parse(text.slice('__MAILSHADE_TOAST_EMIT__:'.length)) as ToastEmit);
    } catch {
      /* malformed — ignore, the spec assertions will surface the gap */
    }
  });
  return emits;
}

test.describe('link-warning — phase1-w3-t8 + phase1-w4-t3', () => {
  let ctx: BrowserContext;
  test.beforeAll(async () => {
    ctx = await (await chromium.launch({ headless: true })).newContext();
  });
  test.afterAll(async () => {
    await ctx?.close();
  });

  test('opaque list-manage click → honest modal → explicit continuation follows original', async () => {
    const page = await ctx.newPage();
    const toastEmits = collectToastEmits(page);
    await page.route(FIXTURE_URL, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml }),
    );
    // list-manage is pass-through (real === original). Fulfilling the
    // tracker URL keeps the post-click navigation offline-safe.
    await page.route('https://example.us2.list-manage.com/**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><title>unwrapped</title>',
      }),
    );

    await setupGmailContentScript(page);

    await page.goto(FIXTURE_URL);
    await waitForEffectiveGmailSettings(page);
    await page.locator('#mailchimp-tracker').click();
    const modal = page.locator('.mailshade-link-warning');
    await expect(modal).toBeAttached({ timeout: 2_000 });
    // Dialog semantics and the labelled title intentionally share the same
    // ShadowRoot so aria-labelledby never crosses a shadow boundary.
    const dialog = modal.locator('[role="dialog"]');
    await expect(dialog).toBeAttached();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveAttribute('aria-labelledby', 'mailshade-link-warning-title');
    await expect(modal.locator('#mailshade-link-warning-title')).toBeAttached();

    await expect(modal.locator('.url-value.real')).toHaveCount(0);
    await expect(modal.locator('button[data-action="open-directly"]')).toHaveCount(0);
    await expect(modal.locator('button[data-action="open-original"]')).toHaveText(
      COPY.link_warning_continue_tracked,
    );

    // Pierce the open shadow root via evaluate — survives future changes to
    // the modal's internal markup better than a deep locator selector.
    await modal.evaluate((host) => {
      const btn = host.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-action="open-original"]',
      );
      if (!btn) throw new Error('Explicit continuation button missing');
      btn.click();
    });

    await page.waitForURL(TRACKER_URL, { timeout: 5_000 });
    expect(page.url()).toBe(TRACKER_URL);
    await expect(modal).not.toBeAttached();

    // A pass-through action is not a direct/unwrapped navigation and must not
    // emit the link-opened-directly confirmation.
    expect(toastEmits).toEqual([]);

    await page.close();
  });

  test('Iterable click → Open directly navigates to REAL (not original) + emits toast:show', async () => {
    const page = await ctx.newPage();
    const toastEmits = collectToastEmits(page);

    // Synth fixture with the Iterable anchor swapped in. Re-using the
    // shared host HTML keeps the row/structure consistent with test 1.
    const iterableFixture = fixtureHtml.replace(
      'href="https://example.us2.list-manage.com/track/click?u=foo&id=bar"',
      `href="${ITERABLE_ORIGINAL_URL}"`,
    );
    await page.route(FIXTURE_URL, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: iterableFixture }),
    );

    // Capture every navigation attempt the page makes to either URL so we
    // can prove the original was never opened (a) and the real was opened (b).
    const seenNavigations: string[] = [];
    await page.route(ITERABLE_REAL_URL, (r) => {
      seenNavigations.push(ITERABLE_REAL_URL);
      return r.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><title>real-destination</title>',
      });
    });
    // Catch-all for the Iterable host so if the test ever regresses and
    // the original IS hit, we record it explicitly and fail the assertion.
    await page.route('https://links.iterable.com/**', (r) => {
      seenNavigations.push(r.request().url());
      return r.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><title>iterable-tracker (should NOT see me)</title>',
      });
    });

    await setupGmailContentScript(page);
    await page.goto(FIXTURE_URL);
    await waitForEffectiveGmailSettings(page);

    await page.locator('#mailchimp-tracker').click();
    const modal = page.locator('.mailshade-link-warning');
    await expect(modal).toBeAttached({ timeout: 2_000 });

    // Click Open directly inside the shadow root.
    await modal.evaluate((host) => {
      const btn = host.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-action="open-directly"]',
      );
      if (!btn) throw new Error('Open directly button missing');
      btn.click();
    });

    await page.waitForURL(ITERABLE_REAL_URL, { timeout: 5_000 });

    // (b) The unwrapped real URL is where we landed.
    expect(page.url()).toBe(ITERABLE_REAL_URL);
    // (a) The original tracker URL was NEVER navigated to.
    expect(
      seenNavigations.filter((u) => u.startsWith('https://links.iterable.com/')),
      'page must not have navigated to the original tracker URL',
    ).toEqual([]);
    expect(seenNavigations, 'page navigated to the real (unwrapped) URL').toContain(
      ITERABLE_REAL_URL,
    );
    // Modal cleans up after itself.
    await expect(modal).not.toBeAttached();

    // phase2-w1-fix-link-toast-bridge — emit assertion. Same shim as test 1.
    // For Iterable, originalHost ≠ unwrappedHost (param-unwrap), so the
    // payload exercises both sides of the safeHost computation.
    await expect
      .poll(() => toastEmits.length, { timeout: 2_000, message: 'toast:show emit expected' })
      .toBeGreaterThan(0);
    expect(toastEmits[0]).toMatchObject({
      type: 'toast:show',
      variant: 'link-opened-directly',
      payload: { originalHost: 'links.iterable.com', unwrappedHost: 'landing.example.com' },
    });

    await page.close();
  });

  test('modified and middle activations stay local until the user decides', async () => {
    const page = await ctx.newPage();
    const trackerRequests: string[] = [];
    await ctx.route('https://example.us2.list-manage.com/**', (route) => {
      trackerRequests.push(route.request().url());
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><title>tracker</title>',
      });
    });
    await page.route(FIXTURE_URL, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml }),
    );
    await setupGmailContentScript(page);
    await page.goto(FIXTURE_URL);
    await waitForEffectiveGmailSettings(page);

    const anchor = page.locator('#mailchimp-tracker');
    // This suite runs on macOS, where Control-click is the native context-menu
    // gesture; Meta-click is the ordinary modified navigation gesture.
    await anchor.click({ modifiers: ['Meta'] });
    let modal = page.locator('.mailshade-link-warning');
    await expect(modal).toHaveCount(1);
    expect(trackerRequests).toEqual([]);
    await modal.evaluate((host) => {
      const cancel = host.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-action="cancel"]',
      );
      if (!cancel) throw new Error('Cancel button missing');
      cancel.click();
    });
    await expect(modal).not.toBeAttached();

    await anchor.click({ button: 'middle' });
    modal = page.locator('.mailshade-link-warning');
    await expect(modal).toHaveCount(1);
    expect(trackerRequests).toEqual([]);
    await modal.evaluate((host) => {
      const cancel = host.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[data-action="cancel"]',
      );
      if (!cancel) throw new Error('Cancel button missing');
      cancel.click();
    });

    // A provider/browser pair may expose both event types for one physical
    // activation. Both are cancelled, but only one dialog is created.
    await anchor.evaluate((element) => {
      element.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }),
      );
      element.dispatchEvent(
        new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
      );
    });
    await expect(page.locator('.mailshade-link-warning')).toHaveCount(1);
    expect(trackerRequests).toEqual([]);

    await ctx.unroute('https://example.us2.list-manage.com/**');
    await page.close();
  });
});
