import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const gmailFixture = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/gmail-tracker-row.html'),
  'utf8',
);
const outlookFixture = fs.readFileSync(
  path.resolve(__dirname, '../fixtures/outlook-inbox.html'),
  'utf8',
);
interface CatalogEntry {
  message: string;
  placeholders?: Record<string, { content: string }>;
}
const localeCatalogs = {
  ja: JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../src/public/_locales/ja/messages.json'), 'utf8'),
  ) as Record<string, CatalogEntry>,
  ru: JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../src/public/_locales/ru/messages.json'), 'utf8'),
  ) as Record<string, CatalogEntry>,
};

const GMAIL_ORIGIN = 'https://mail.google.com/*';
const OUTLOOK_ORIGIN = 'https://outlook.live.com/*';
const GMAIL_URL = 'https://mail.google.com/mailshade-dynamic-registration';
const OUTLOOK_URL = 'https://outlook.live.com/mailshade-dynamic-registration';

type ClientSettings = Record<
  'gmail' | 'outlook' | 'office365' | 'superhuman' | 'yahoo' | 'protonmail',
  boolean
>;

test('real host grants register early Gmail + Outlook iframe runtimes', async () => {
  const disposable = makeDisposableGrantedExtension();
  let context: BrowserContext | undefined;

  try {
    context = await chromium.launchPersistentContext(disposable.profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${disposable.extensionDir}`,
        `--load-extension=${disposable.extensionDir}`,
        '--no-sandbox',
      ],
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extensionId = new URL(worker.url()).host;
    expect(extensionId).toMatch(/^[a-z]{32}$/);

    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html#clients`);

    await expect(
      controller.evaluate(
        (origins) => chrome.permissions.contains({ origins }),
        [GMAIL_ORIGIN, OUTLOOK_ORIGIN],
      ),
    ).resolves.toBe(true);

    // Start from a known disabled state while keeping the disposable manifest
    // grants. Enabling below therefore exercises settings -> background sync ->
    // chrome.scripting.registerContentScripts, without faking the API.
    await setClients(controller, clients());
    await expectRegistered(controller, []);

    // Keep Gmail open before the client is enabled. A late executeScript could
    // not beat provider Window-capture handlers, so production registers the
    // document_start bundle first and reloads this existing document once.
    const gmail = await context.newPage();
    let gmailDocumentRequests = 0;
    let trackerRouteHits = 0;
    await gmail.route('https://list-manage.com/**', (route) => {
      trackerRouteHits += 1;
      return route.fulfill({
        status: 200,
        contentType: 'image/gif',
        body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
      });
    });
    await gmail.route(GMAIL_URL, (route) => {
      gmailDocumentRequests += 1;
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: gmailFixture
          .replace(
            '</head>',
            `<script>
              window.__providerCapturedTrackerClicks = 0;
              window.addEventListener('click', (event) => {
                const target = event.target instanceof Element ? event.target.closest('a') : null;
                if (target?.id === 'early-order-tracker') {
                  window.__providerCapturedTrackerClicks += 1;
                }
              }, true);
            </script></head>`,
          )
          .replace(
            '<tr class="zA" id="row-mailchimp">',
            '<tr class="zA" id="row-mailchimp" aria-selected="true" data-legacy-message-id="gmail-e2e-message">',
          )
          .replace(
            '<div class="ii gt" id="opened-message-body">',
            '<div class="ii gt" id="opened-message-body" data-legacy-message-id="gmail-e2e-message">',
          )
          .replace(
            '<p>Open the deal now — limited time.</p>',
            '<p>Open the deal now — limited time. <a id="early-order-tracker" href="https://example.us2.list-manage.com/track/click?u=fixture&id=early&e=42">Tracked offer</a></p>',
          ),
      });
    });
    await gmail.goto(GMAIL_URL, { waitUntil: 'domcontentloaded' });
    await expect(gmail.locator('.mailshade-eye, .mailshade-banner')).toHaveCount(0);
    await expect.poll(() => trackerRouteHits, { timeout: 2_000 }).toBe(1);
    await gmail.evaluate(() => {
      document.body.dataset.mailshadePreEnableDocument = 'stale-document';
    });

    await setClients(controller, clients({ gmail: true, outlook: true }));
    await expectRegistered(controller, ['mailshade-content-gmail', 'mailshade-content-outlook']);

    await expect(gmail.locator('#row-mailchimp .mailshade-eye')).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(gmail.locator('#opened-message-body .mailshade-banner')).toHaveCount(1);
    await expect(gmail.locator('body')).not.toHaveAttribute('data-mailshade-pre-enable-document');
    await expect.poll(() => gmailDocumentRequests, { timeout: 5_000 }).toBe(2);
    await gmail.waitForTimeout(500);
    expect(gmailDocumentRequests, 'catch-up must issue exactly one guarded reload').toBe(2);

    // The page registers this Window-capture handler in its inline head script.
    // On the replacement document Mailshade's persistent document_start script
    // must run first and stop the activation before the provider observes it.
    const earlyOrdering = await gmail.evaluate(() => {
      const anchor = document.querySelector<HTMLAnchorElement>('#early-order-tracker');
      if (!anchor) throw new Error('Early-order tracker link missing');
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);
      return {
        defaultPrevented: event.defaultPrevented,
        providerCaptureCount: (window as Window & { __providerCapturedTrackerClicks?: number })
          .__providerCapturedTrackerClicks,
      };
    });
    expect(earlyOrdering).toEqual({ defaultPrevented: true, providerCaptureCount: 0 });

    // The first pixel loaded while Gmail was disabled. A second request made
    // after enabling must be stopped by the newly-active Gmail DNR rules.
    await gmail.evaluate(() => {
      const pixel = document.createElement('img');
      pixel.id = 'post-enable-pixel';
      pixel.src = 'https://list-manage.com/track/open.php?u=fixture&id=post-enable';
      document.body.appendChild(pixel);
    });
    await gmail.waitForTimeout(300);
    expect(trackerRouteHits, 'granted Gmail DNR blocks before a network route').toBe(1);
    await expect.poll(() => storedEventCount(controller), { timeout: 5_000 }).toBeGreaterThan(0);

    // The popup uses this sanitized RPC. Activate the already-open Gmail tab
    // and verify the background sees the caught-up content runtime as ready.
    const gmailTabId = await controller.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({ url }))[0];
      if (typeof tab?.id !== 'number') throw new Error('Gmail fixture tab missing');
      await chrome.tabs.update(tab.id, { active: true });
      return tab.id;
    }, GMAIL_URL);
    expect(gmailTabId).toBeGreaterThan(0);
    await expect
      .poll(
        () => controller.evaluate(() => chrome.runtime.sendMessage({ type: 'tab-health:get' })),
        { timeout: 5_000 },
      )
      .toEqual({ state: 'ready', client: 'gmail' });

    await setClients(controller, clients({ outlook: true }));
    await expectRegistered(controller, ['mailshade-content-outlook']);
    await expect(gmail.locator('.mailshade-eye, .mailshade-banner')).toHaveCount(0, {
      timeout: 5_000,
    });

    const outlook = await context.newPage();
    let outlookTrackerRouteHits = 0;
    await outlook.route('https://list-manage.com/**', (route) => {
      outlookTrackerRouteHits += 1;
      return route.fulfill({
        status: 200,
        contentType: 'image/gif',
        body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
      });
    });
    await outlook.route(OUTLOOK_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: outlookFrameHost(),
      }),
    );
    await outlook.goto(OUTLOOK_URL, { waitUntil: 'domcontentloaded' });
    const messageFrame = outlook.frameLocator('#message-frame');
    await expect(
      messageFrame.locator('[data-message-id="outlook-e2e-message"] .mailshade-eye'),
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(messageFrame.locator('[role="document"] .mailshade-banner')).toHaveCount(1);
    expect(
      outlookTrackerRouteHits,
      'granted Outlook DNR blocks a tracker requested from its opaque srcdoc frame',
    ).toBe(0);

    await setLocale(controller, 'ja');
    await expect(messageFrame.locator('.mailshade-banner .body')).toHaveText(
      renderMessage(localeCatalogs.ja.in_page_banner_confirmed!, ['1', '0']),
    );
    await expect(messageFrame.locator('.mailshade-eye')).toHaveAttribute(
      'title',
      renderMessage(localeCatalogs.ja.in_page_eye_confirmed!, ['Mailchimp']),
    );

    await setLocale(controller, 'ru');
    await expect(messageFrame.locator('.mailshade-banner .body')).toHaveText(
      renderMessage(localeCatalogs.ru.in_page_banner_confirmed!, ['1', '0']),
    );
    await expect(messageFrame.locator('.mailshade-eye')).toHaveAttribute(
      'title',
      renderMessage(localeCatalogs.ru.in_page_eye_confirmed!, ['Mailchimp']),
    );

    await setClients(controller, clients());
    await expectRegistered(controller, []);
    await expect(messageFrame.locator('.mailshade-eye, .mailshade-banner')).toHaveCount(0, {
      timeout: 5_000,
    });
  } finally {
    await context?.close();
    fs.rmSync(disposable.rootDir, { recursive: true, force: true });
  }
});

function clients(patch: Partial<ClientSettings> = {}): ClientSettings {
  return {
    gmail: false,
    outlook: false,
    office365: false,
    superhuman: false,
    yahoo: false,
    protonmail: false,
    ...patch,
  };
}

async function setClients(page: Page, next: ClientSettings): Promise<void> {
  const response = await page.evaluate(
    (value) => chrome.runtime.sendMessage({ type: 'settings:update', patch: { clients: value } }),
    next,
  );
  expect(response).not.toMatchObject({ error: expect.any(String) });
}

async function setLocale(page: Page, locale: 'ja' | 'ru'): Promise<void> {
  const response = await page.evaluate(
    (value) => chrome.runtime.sendMessage({ type: 'settings:update', patch: { locale: value } }),
    locale,
  );
  expect(response).not.toMatchObject({ error: expect.any(String) });
}

function renderMessage(entry: CatalogEntry, substitutions: string[]): string {
  let message = entry.message;
  for (const [name, placeholder] of Object.entries(entry.placeholders ?? {})) {
    const content = placeholder.content.replace(/\$(\d+)/g, (_match, index: string) => {
      return substitutions[Number(index) - 1] ?? '';
    });
    message = message.replace(new RegExp(`\\$${name}\\$`, 'gi'), content);
  }
  return message.replace(/\$(\d+)/g, (_match, index: string) => {
    return substitutions[Number(index) - 1] ?? '';
  });
}

async function expectRegistered(page: Page, expectedIds: string[]): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registrations = await chrome.scripting.getRegisteredContentScripts();
          return registrations
            .map((registration) => registration.id)
            .filter((id) => id.startsWith('mailshade-content-'))
            .sort();
        }),
      { timeout: 10_000 },
    )
    .toEqual([...expectedIds].sort());
}

async function storedEventCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const events = (await chrome.runtime.sendMessage({
      type: 'event:list',
      filter: { from: 0, to: Date.now() },
    })) as unknown[];
    return Array.isArray(events) ? events.length : 0;
  });
}

function outlookFrameHost(): string {
  const frame = outlookFixture
    .replace(
      '<div role="option" aria-label="Mailchimp News,',
      '<div role="option" aria-selected="true" data-message-id="outlook-e2e-message" aria-label="Mailchimp News,',
    )
    .replace(
      '<div role="document">',
      '<div role="document" data-message-id="outlook-e2e-message">',
    );
  return `<!doctype html><html><body><iframe id="message-frame" srcdoc="${escapeAttribute(frame)}"></iframe></body></html>`;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function makeDisposableGrantedExtension(): {
  rootDir: string;
  extensionDir: string;
  profileDir: string;
} {
  if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    throw new Error('Missing .output/chrome-mv3; run pnpm build before Playwright');
  }
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-e2e-'));
  const extensionDir = path.join(rootDir, 'extension');
  const profileDir = path.join(rootDir, 'profile');
  fs.cpSync(buildDir, extensionDir, { recursive: true });
  fs.mkdirSync(profileDir);

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    host_permissions?: string[];
    optional_host_permissions?: string[];
  };
  const granted = [GMAIL_ORIGIN, OUTLOOK_ORIGIN];
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), ...granted])];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
    (origin) => !granted.includes(origin),
  );
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { rootDir, extensionDir, profileDir };
}
