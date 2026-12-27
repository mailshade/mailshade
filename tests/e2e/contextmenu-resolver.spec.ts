/**
 * phase1-w4-fix-contextmenu-resolver — chrome.contextMenus round-trip
 * closes phase1-w3 DoD#8.
 *
 * What this spec proves end-to-end:
 *
 *   1. Each content-*.ts entrypoint really registers a
 *      `chrome.runtime.onMessage('content:resolveSenderAtElement')`
 *      handler that the SW can reach via `chrome.tabs.sendMessage`.
 *   2. The right-click cache + `resolveSenderFromPoint(el)` walk
 *      surfaces the sender's email domain.
 *   3. `handleContextMenuClick({menuItemId:'mailshade-block-sender'})`
 *      mutates the real `chrome.storage.sync.Settings.blockedSenders`.
 *
 * Harness: launchPersistentContext + --load-extension gives us real
 * chrome.storage, chrome.runtime, chrome.tabs and chrome.contextMenus.
 *
 * Why we patch the built `manifest.json`: WXT classifies content-gmail.ts
 * as an unlisted-script (filename doesn't match `*.content.[jt]s?(x)`)
 * so the production manifest has no `content_scripts` entry. That gap
 * is owned by phase1-w2-t7 (`wxt.config.ts`) which is outside this
 * task's allowed_paths. For the e2e we splice the entry into the
 * already-built `.output/chrome-mv3/manifest.json` before launching
 * Chrome — auto-injects the bundle on the fixture origin, grants
 * the implicit host permission a `content_scripts` entry carries, and
 * leaves the gitignored build artifact untouched on disk for callers
 * that don't run this spec (test.afterAll restores the original).
 *
 * Fixture origin is mail.google.com (route-stubbed) — the host
 * gmailAdapter actually matches in production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const manifestPath = path.resolve(buildDir, 'manifest.json');
const fixtureHtml = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/contextmenu-host.html'),
  'utf-8',
);
const FIXTURE_URL = 'https://mail.google.com/mailshade-contextmenu-fixture';

interface SyncShape {
  'mailshade.settings'?: { blockedSenders?: string[] };
}

interface ManifestShape {
  content_scripts?: Array<{ matches: string[]; js: string[]; run_at?: string }>;
  [k: string]: unknown;
}

// phase2-w1-fix-contextmenu-flake — strategy (b) variant: fresh
// persistent context per test invocation (beforeEach/afterEach + serial
// describe) PLUS a tab-discovery loop that doesn't trust
// `chrome.tabs.query({active:true,lastFocusedWindow:true})` and reloads
// the page if Chromium's content-script auto-injection didn't fire.
//
// Why the original beforeAll/afterAll shape flaked:
//   * Under `--repeat-each=3` (the canonical reproducer), the 1st
//     iteration's `chrome.tabs.query({active:true,
//     lastFocusedWindow:true})` resolved to the fixture page and the
//     content script's `chrome.runtime.onMessage('content:resolveSenderAt
//     Element')` listener answered. The 2nd+ iterations either landed
//     on the persistent context's residual about:blank tab (different
//     window, no content script), or saw Chromium take 800-1500 ms
//     longer than `document.readyState === 'complete'` to inject
//     `content-gmail.js` on the recycled extension path — and
//     occasionally never inject it at all until a reload.
//   * Symptom in both cases: `chrome.tabs.sendMessage(tabId, ...)`
//     rejected with `Could not establish connection. Receiving end
//     does not exist.`, the SW hook returned `undefined`, and the
//     5 s storage poll timed out on `blockedSenders === []`.
//
// Three changes harden this against `--repeat-each` AND full-suite
// back-to-back co-scheduling:
//   1. `test.describe.configure({mode: 'serial'})` + `beforeEach` /
//      `afterEach` — every test invocation (including each
//      `--repeat-each` iteration) starts from a fresh
//      `launchPersistentContext` with the manifest re-patched, and the
//      SW lifecycle is re-bootstrapped from scratch.
//   2. `await page.bringToFront()` after `goto` — makes the fixture
//      tab the focused window, so on the happy path the first probe
//      tried by the loop below is already the right one.
//   3. Iterative tab probing + reload fallback (lines 137-189) — find
//      the tab whose `chrome.runtime.onMessage` listener is actually
//      installed by sending a probe message to each tab and keeping
//      the one that replies non-"Receiving end does not exist". If no
//      tab responds within ~5 s, reload the page once to force
//      Chromium to re-evaluate content_scripts. The 30 s overall
//      deadline is comfortably above the worst-case observed delay
//      (~3 s including reload) but well below Playwright's 60 s test
//      timeout.
//
// See docs/e2e-contextmenu-resolver.md "How to debug a flake" §0.
test.describe.configure({ mode: 'serial' });

test.describe('contextmenu-resolver — phase1-w4-fix-contextmenu-resolver', () => {
  let ctx: BrowserContext;
  let extensionId: string;
  let originalManifest: string;

  test.beforeEach(async () => {
    // Patch the built manifest to auto-inject content-gmail.js on
    // mail.google.com. Restored in afterEach.
    originalManifest = fs.readFileSync(manifestPath, 'utf-8');
    const m = JSON.parse(originalManifest) as ManifestShape;
    m.content_scripts = [
      ...(m.content_scripts ?? []),
      {
        matches: ['https://mail.google.com/*'],
        js: ['content-gmail.js'],
        run_at: 'document_idle',
      },
    ];
    fs.writeFileSync(manifestPath, JSON.stringify(m));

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
    expect(extensionId).toMatch(/^[a-z]{32}$/);
  });

  test.afterEach(async () => {
    await ctx?.close();
    if (originalManifest) fs.writeFileSync(manifestPath, originalManifest);
  });

  test('right-click → SW hook fires → chrome.storage.sync.blockedSenders mutates', async () => {
    const page = await ctx.newPage();
    await page.route(FIXTURE_URL, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml }),
    );
    await page.goto(FIXTURE_URL);
    await page.bringToFront();
    await page.waitForFunction(
      () => document.readyState === 'complete',
      undefined,
      { timeout: 2_000 },
    );

    // phase2-w1-fix-contextmenu-flake: find the tab whose content
    // script's `chrome.runtime.onMessage` listener is actually
    // installed, by probing each tab and keeping the one that replies
    // without "Receiving end does not exist". This sidesteps two flake
    // sources at once:
    //   (1) `chrome.tabs.query({active:true,lastFocusedWindow:true})`
    //       sometimes returns the persistent context's residual
    //       about:blank tab on the 2nd+ `launchPersistentContext` of a
    //       worker (`--repeat-each=3` reproducer).
    //   (2) Chromium's MV3 content-script injection is asynchronous and
    //       not gated on `document.readyState === 'complete'`. On a
    //       cold-start (2nd+ persistent context with the same extension
    //       path) the gap between page-ready and listener-registered
    //       has been observed up to ~1.5 s.
    // Page reload as a last resort if the bundle didn't inject within
    // the first 5 s — a known Chromium quirk when the user-data-dir is
    // fresh but the `--load-extension` path is recycled across launches.
    const [sw] = ctx.serviceWorkers();
    let tabId = -1;
    let preProbe: unknown = null;
    const overallDeadline = Date.now() + 30_000;
    let reloaded = false;
    while (Date.now() < overallDeadline) {
      const found = await sw!.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        for (const t of tabs) {
          if (typeof t.id !== 'number') continue;
          try {
            const r = await chrome.tabs.sendMessage(t.id, {
              type: 'content:resolveSenderAtElement',
            });
            if (r && typeof r === 'object') return { id: t.id, reply: r };
          } catch {
            // try next tab
          }
        }
        return null;
      });
      if (found) {
        tabId = found.id;
        preProbe = found.reply;
        break;
      }
      // Try a hard reload after 5 s — content-script auto-injection
      // sometimes never fires on the initial navigation of a 2nd+
      // persistent context in the same Node process.
      if (!reloaded && Date.now() > overallDeadline - 25_000) {
        reloaded = true;
        await page.reload({ waitUntil: 'load' });
      }
      await page.waitForTimeout(250);
    }
    console.info('[spec] resolved tabId:', tabId, 'pre-click probe:', JSON.stringify(preProbe));
    expect(tabId).toBeGreaterThan(0);

    // Real right-click — the bundle's capture-phase contextmenu listener
    // caches the target.
    await page.locator('#spec-chip').click({ button: 'right' });

    const postProbe = await sw!.evaluate(
      async (tid) =>
        chrome.tabs
          .sendMessage(tid as number, { type: 'content:resolveSenderAtElement' })
          .catch((e: Error) => ({ err: e.message })),
      tabId,
    );
    console.info('[spec] post-click probe:', JSON.stringify(postProbe));

    // Synthesise chrome.contextMenus.onClicked via the SW test hook.
    const hookResult = await sw!.evaluate(
      async ([tid, url]) => {
        type G = {
          __mailshadeHandleContextMenuClick?: (
            info: { menuItemId: string; frameId?: number },
            tab?: { id?: number; url?: string },
          ) => Promise<string | undefined>;
        };
        const hook = (globalThis as unknown as G).__mailshadeHandleContextMenuClick;
        if (typeof hook !== 'function') return { err: 'hook missing', has: false };
        try {
          const domain = await hook(
            { menuItemId: 'mailshade-block-sender', frameId: 0 },
            { id: tid as number, url: url as string },
          );
          return { domain, has: true };
        } catch (e) {
          return { err: String((e as Error).message), has: false };
        }
      },
      [tabId, FIXTURE_URL] as const,
    );
    console.info('[spec] hook result:', JSON.stringify(hookResult));
    const storage = await sw!.evaluate(async () => chrome.storage.sync.get(null));
    console.info('[spec] sync storage:', JSON.stringify(storage));

    // Read chrome.storage.sync from the SW — the mail.google.com fixture
    // page is a regular web page with no chrome.* API access.
    await expect
      .poll(
        async () => {
          const [freshSw] = ctx.serviceWorkers();
          const got = (await freshSw!.evaluate(async () =>
            chrome.storage.sync.get(null),
          )) as SyncShape;
          const list = got['mailshade.settings']?.blockedSenders ?? [];
          console.info('[spec] poll iteration sees:', JSON.stringify(list));
          return list;
        },
        {
          timeout: 5_000,
          intervals: [100, 200, 400, 800],
          message: 'Expected chrome.storage.sync.blockedSenders to contain news.list-manage.com',
        },
      )
      .toContain('news.list-manage.com');

    await page.close();
  });
});
