/**
 * Regression coverage for Proton Mail's production message-body shape.
 *
 * Proton renders the decrypted body into an about:blank, same-origin iframe
 * and can attach its own Window-capture link handler before a top-frame
 * observer discovers the nested document. Mailshade's origin-fallback
 * document_start registration must already own the child Window, cancel the
 * activation there, and show exactly one decision dialog.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
const PROTON_ORIGIN = 'https://mail.proton.me/*';
const PROTON_URL = 'https://mail.proton.me/u/1/inbox/mailshade-proton-iframe-message';
const MESSAGE_ID = 'mailshade-proton-iframe-message';
const TRACKER_URL =
  'https://links.iterable.com/u/click?url=https%3A%2F%2Fexample.com%2Fmailshade-proton-e2e';
const DIRECT_DESTINATION_URL = 'https://mail.proton.me/u/1/inbox/mailshade-direct-destination';
const DIRECT_TRACKER_URL =
  'https://links.iterable.com/u/click?url=' + encodeURIComponent(DIRECT_DESTINATION_URL);
// Structurally mirrors the reported /e/c/tk1/<opaque-token> redirect without
// naming or special-casing the originating retailer. The token is a valid,
// deterministic mixed/high-entropy base64 value with real-world `==` padding.
const POSSIBLE_TRACKER_TOKEN =
  'bWFpbHNoYWRlLW9wYXF1ZS1jbGljay10b2tlbi0wMTIzNDU2Nzg5LUFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaLWFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6LQ==';
const POSSIBLE_TRACKER_URL = `https://link.example-shop.test/e/c/tk1/${POSSIBLE_TRACKER_TOKEN}`;

test('detects, attributes and intercepts a tracker inside Proton #proton-root', async () => {
  const disposable = makeDisposableGrantedExtension();
  let context: BrowserContext | undefined;

  try {
    context = await chromium.launchPersistentContext(disposable.profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${disposable.extensionDir}`,
        `--load-extension=${disposable.extensionDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extensionId = new URL(worker.url()).host;

    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html#clients`);
    await setProtonEnabled(controller);

    const page = await context.newPage();
    await page.route(PROTON_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: protonFixture(),
      }),
    );
    await page.goto(PROTON_URL, { waitUntil: 'domcontentloaded' });

    const row = page.locator(
      `[data-shortcut-target="item-container"][data-element-id="${MESSAGE_ID}"]`,
    );
    // The production-like selector is deliberately withheld until after the
    // first click. That prevents the top-frame adapter/poll from discovering
    // this document, so the first interception can only come from the
    // allFrames + matchOriginAsFallback child runtime.
    const message = page.frameLocator('#proton-message-frame');
    await expect(page.locator('body')).toHaveAttribute(
      'data-proton-window-capture-registered',
      'true',
    );

    await message.locator('#tracked-link').click();
    const topModal = page.locator('.mailshade-link-warning');
    await expect(page.locator('body')).toHaveAttribute('data-proton-window-capture-count', '0');
    await expect(topModal).toHaveCount(1);
    await expect(message.locator('.mailshade-link-warning')).toHaveCount(0);
    await expect(topModal.locator('.vendor')).toHaveText('Iterable');
    await expect(page.locator('#proton-own-link-dialog')).toHaveCount(0);
    // "Open original" re-clicks the child anchor. The early allFrames runtime
    // must let Proton's own handler receive that continuation exactly once.
    await topModal.locator('[data-action="open-original"]').click();
    await expect(topModal).toHaveCount(0);
    await expect(page.locator('#proton-own-link-dialog')).toHaveCount(1);
    await expect(page.locator('body')).toHaveAttribute('data-proton-window-capture-count', '1');
    await page.locator('#proton-own-link-dialog').evaluate((dialog) => dialog.remove());
    await page.locator('body').evaluate((body) => {
      body.dataset.protonWindowCaptureCount = '0';
    });

    await page.locator('#proton-message-frame').evaluate((frame) => {
      frame.setAttribute('data-testid', 'content-iframe');
    });
    await expect(message.locator('#proton-root .mailshade-banner')).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(message.locator('.mailshade-banner')).toHaveAttribute('data-pixel-count', '0');
    await expect(message.locator('.mailshade-banner')).toHaveAttribute('data-link-count', '1');
    await expect(row.locator('.mailshade-eye')).toHaveCount(1);

    // Once the production selector is visible, the top runtime installs its
    // document.write fallback on the same child Window. Re-run the original
    // continuation with both extension realms active: neither may turn the
    // synthetic click into a second warning.
    await page.waitForTimeout(1_100);
    await message.locator('#tracked-link').click();
    await expect(topModal).toHaveCount(1);
    await topModal.locator('[data-action="open-original"]').click();
    await expect(topModal).toHaveCount(0);
    await expect(page.locator('#proton-own-link-dialog')).toHaveCount(1);
    await expect(page.locator('body')).toHaveAttribute('data-proton-window-capture-count', '1');
    await page.locator('#proton-own-link-dialog').evaluate((dialog) => dialog.remove());
    await page.locator('body').evaluate((body) => {
      body.dataset.protonWindowCaptureCount = '0';
    });

    const confirmedEventsBeforePossibleClick = await storedProtonEvents(controller);
    expect(confirmedEventsBeforePossibleClick.length).toBeGreaterThan(0);

    await message.locator('#possible-tracked-link').click();
    const possibleModal = page.locator('.mailshade-link-warning');
    await expect(possibleModal).toHaveCount(1);
    await expect(possibleModal.locator('#mailshade-link-warning-title')).toHaveText(
      'Possible tracking redirect',
    );
    await expect(possibleModal.locator('.url-value')).toHaveText(POSSIBLE_TRACKER_URL);
    await expect(possibleModal.locator('.vendor')).toHaveCount(0);
    await expect(possibleModal.locator('.url-value.real')).toHaveCount(0);
    await expect(possibleModal.locator('[data-action="open-directly"]')).toHaveCount(0);
    await expect(possibleModal.locator('[data-action="open-original"]')).toHaveText(
      'Continue to link',
    );
    await expect(page.locator('body')).toHaveAttribute('data-proton-window-capture-count', '0');
    await expect(page.locator('#proton-own-link-dialog')).toHaveCount(0);
    await possibleModal.locator('[data-action="cancel"]').click();

    // A generic structural match is warning-only: it must not inflate the
    // confirmed tracker history/KPIs until a real vendor pattern is known.
    await page.waitForTimeout(300);
    const confirmedEventsAfterPossibleClick = await storedProtonEvents(controller);
    expect(confirmedEventsAfterPossibleClick).toHaveLength(
      confirmedEventsBeforePossibleClick.length,
    );
    expect(confirmedEventsAfterPossibleClick).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ domain: 'link.example-shop.test' })]),
    );

    // Proton reuses the iframe and calls document.open/write again when the
    // opened message changes. That operation can clear listeners without
    // replacing the Document object, so verify Mailshade re-arms itself.
    await page.evaluate((trackerUrl) => {
      const frame = document.querySelector<HTMLIFrameElement>(
        'iframe[data-testid="content-iframe"]',
      )!;
      const doc = frame.contentDocument!;
      doc.open();
      doc.write(
        `<!doctype html><html><body><div id="proton-root"><a id="tracked-link-2" href="${trackerUrl}">Tracked again</a></div></body></html>`,
      );
      doc.close();
      doc.querySelector('#proton-root')!.addEventListener('click', (event) => {
        if (!(event.target as Element).closest('a')) return;
        event.preventDefault();
        const dialog = document.createElement('div');
        dialog.id = 'proton-own-link-dialog-2';
        document.body.appendChild(dialog);
      });
    }, TRACKER_URL);
    await page.waitForTimeout(1_100);
    await message.locator('#tracked-link-2').click();
    await expect(page.locator('.mailshade-link-warning')).toHaveCount(1);
    await expect(page.locator('#proton-own-link-dialog-2')).toHaveCount(0);

    await expect
      .poll(() => storedProtonEvents(controller), { timeout: 5_000 })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'link',
            client: 'protonmail',
            sender: expect.objectContaining({ email: 'news@example.com' }),
            message: expect.objectContaining({ messageId: MESSAGE_ID }),
          }),
        ]),
      );
  } finally {
    await context?.close();
    fs.rmSync(disposable.rootDir, { recursive: true, force: true });
  }
});

test('warning-off decoded iframe navigation replaces the mailbox tab and sends no referrer', async () => {
  const disposable = makeDisposableGrantedExtension();
  let context: BrowserContext | undefined;

  try {
    context = await chromium.launchPersistentContext(disposable.profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${disposable.extensionDir}`,
        `--load-extension=${disposable.extensionDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extensionId = new URL(worker.url()).host;

    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html#clients`);
    await setProtonEnabled(controller, false);

    const page = await context.newPage();
    let destinationReferrer: string | undefined;
    const destinationFrames: boolean[] = [];
    page.on('framenavigated', (frame) => {
      if (frame.url() === DIRECT_DESTINATION_URL) {
        destinationFrames.push(frame === page.mainFrame());
      }
    });
    await page.route(PROTON_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: protonFixture(true),
      }),
    );
    await page.route(DIRECT_DESTINATION_URL, (route) => {
      destinationReferrer = route.request().headers().referer;
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Mailshade direct destination</title><p>arrived</p>',
      });
    });
    await page.goto(PROTON_URL, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toHaveAttribute(
      'data-proton-window-capture-registered',
      'true',
    );

    const message = page.frameLocator('#proton-message-frame');
    await Promise.all([
      page.waitForURL(DIRECT_DESTINATION_URL),
      message.locator('#direct-no-warning-link').click(),
    ]);

    await expect(page).toHaveTitle('Mailshade direct destination');
    expect(destinationFrames).toEqual([true]);
    expect(destinationReferrer).toBeUndefined();
  } finally {
    await context?.close();
    fs.rmSync(disposable.rootDir, { recursive: true, force: true });
  }
});

async function setProtonEnabled(page: Page, showLinkWarning = true): Promise<void> {
  const clients = {
    gmail: false,
    outlook: false,
    office365: false,
    superhuman: false,
    yahoo: false,
    protonmail: true,
  };
  const response = await page.evaluate(
    (value) =>
      chrome.runtime.sendMessage({
        type: 'settings:update',
        patch: { clients: value.clients, locale: 'en', showLinkWarning: value.showLinkWarning },
      }),
    { clients, showLinkWarning },
  );
  expect(response).not.toMatchObject({ error: expect.any(String) });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        return scripts.find((script) => script.id === 'mailshade-content-protonmail');
      }),
    )
    .toMatchObject({
      id: 'mailshade-content-protonmail',
      runAt: 'document_start',
      allFrames: true,
      matchOriginAsFallback: true,
    });
}

async function storedProtonEvents(page: Page): Promise<unknown[]> {
  return page.evaluate(async () => {
    const events = await chrome.runtime.sendMessage({
      type: 'event:list',
      filter: { from: 0, to: Date.now(), client: 'protonmail' },
    });
    return Array.isArray(events) ? events : [];
  });
}

function protonFixture(includeDirectLink = false): string {
  const directLink = includeDirectLink
    ? `<a id="direct-no-warning-link" href="${DIRECT_TRACKER_URL}"
         rel="noreferrer" referrerpolicy="no-referrer">Private direct destination</a>`
    : '';
  const iframeContent = `
    <div id="proton-root">
      <p>Controlled Proton iframe message</p>
      <a id="tracked-link" href="${TRACKER_URL}">Tracked destination</a>
      ${directLink}
      <a id="possible-tracked-link" href="${POSSIBLE_TRACKER_URL}">Possible tracked destination</a>
    </div>`;

  return `<!doctype html>
  <html>
    <body>
      <div data-shortcut-target="item-container" data-shortcut-target-selected="true"
           aria-selected="true" data-element-id="${MESSAGE_ID}">
        <span data-testid="message-row:sender">News</span>
        <span data-testid="message-row:sender-address" title="news@example.com">news@example.com</span>
      </div>
      <article data-shortcut-target="message-container" data-message-id="${MESSAGE_ID}"
               data-expanded="true" data-hasfocus="true">
        <a data-testid="recipients:sender" href="mailto:news@example.com"
           title="News &lt;news@example.com&gt;">
          <bdi data-testid="recipient-label">News</bdi>
        </a>
        <iframe id="proton-message-frame" title="Email content"
                sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                src="about:blank"></iframe>
      </article>
      <script>
        (() => {
          const frame = document.getElementById('proton-message-frame');
          setTimeout(() => {
            const doc = frame.contentDocument;
            doc.body.innerHTML = ${JSON.stringify(iframeContent)};
            document.body.dataset.protonWindowCaptureCount = '0';
            frame.contentWindow.addEventListener('click', (event) => {
              if (!event.target.closest('a')) return;
              document.body.dataset.protonWindowCaptureCount = String(
                Number(document.body.dataset.protonWindowCaptureCount) + 1
              );
              event.preventDefault();
              const dialog = document.createElement('div');
              dialog.id = 'proton-own-link-dialog';
              document.body.appendChild(dialog);
            }, true);
            document.body.dataset.protonWindowCaptureRegistered = 'true';
          }, 300);
        })();
      </script>
    </body>
  </html>`;
}

function makeDisposableGrantedExtension(): {
  rootDir: string;
  extensionDir: string;
  profileDir: string;
} {
  if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    throw new Error('Missing .output/chrome-mv3; run pnpm build before Playwright');
  }

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-proton-iframe-e2e-'));
  const extensionDir = path.join(rootDir, 'extension');
  const profileDir = path.join(rootDir, 'profile');
  fs.cpSync(buildDir, extensionDir, { recursive: true });
  fs.mkdirSync(profileDir);

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    host_permissions?: string[];
    optional_host_permissions?: string[];
  };
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), PROTON_ORIGIN])];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
    (origin) => origin !== PROTON_ORIGIN,
  );
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { rootDir, extensionDir, profileDir };
}
