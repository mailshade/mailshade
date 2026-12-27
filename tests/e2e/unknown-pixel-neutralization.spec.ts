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

const GMAIL_ORIGIN = 'https://mail.google.com/*';
const FIXTURE_URL = 'https://mail.google.com/mailshade-unknown-pixel-action';
const UNKNOWN_DIRECT_URL =
  'https://candidate.invalid/open.gif?recipient=person-42&campaign_id=campaign-7';
const LARGE_CONTROL_URL =
  'https://candidate.invalid/open.gif?recipient=person-42&campaign_id=large-control';
const SPACER_CONTROL_URL = 'https://candidate.invalid/assets/spacer.gif?recipient=person-42';
const GMAIL_PROXY_URL = `https://ci3.googleusercontent.com/proxy/mailshade-cache#${encodeURIComponent(UNKNOWN_DIRECT_URL)}`;

test('packed opt-in runtime neutralizes only a high-confidence direct image', async ({
  browserName: _browserName,
}, testInfo) => {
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
    await controller.goto(`chrome-extension://${extensionId}/options.html#blocking`);
    await updateSettings(controller, {
      clients: {
        gmail: true,
        outlook: false,
        office365: false,
        superhuman: false,
        yahoo: false,
        protonmail: false,
      },
      unknownPixelAction: 'neutralize-high-confidence',
    });
    await expectRegistered(controller, [
      'mailshade-content-gmail',
      'mailshade-unknown-pixel-gmail',
    ]);

    const routeHits = new Map<string, number>();
    const gmail = await context.newPage();
    await gmail.route('https://candidate.invalid/**', (route) => {
      const url = route.request().url();
      const control = url.includes('large-control')
        ? 'large'
        : url.includes('/assets/spacer.gif')
          ? 'spacer'
          : 'direct';
      routeHits.set(control, (routeHits.get(control) ?? 0) + 1);
      return fulfillPixel(route);
    });
    await gmail.route('https://ci3.googleusercontent.com/**', (route) => {
      routeHits.set('gmail-proxy', (routeHits.get('gmail-proxy') ?? 0) + 1);
      return fulfillPixel(route);
    });
    await gmail.route('https://list-manage.com/**', fulfillPixel);
    await gmail.route(FIXTURE_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: unknownPixelFixture(),
      }),
    );

    await gmail.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });

    const direct = gmail.locator('#unknown-direct');
    await expect(direct).toHaveAttribute('data-mailshade-pixel-neutralized', '', {
      timeout: 10_000,
    });
    await expect(direct).toHaveAttribute('src', /^data:image\/gif;base64,/);
    const directHtml = await direct.evaluate((image) => image.outerHTML);
    expect(directHtml).not.toContain('candidate.invalid');
    expect(directHtml).not.toContain('person-42');
    expect(
      [...directHtml.matchAll(/data-mailshade-pixel-[\w-]+/g)].map((match) => match[0]),
    ).toEqual(['data-mailshade-pixel-neutralized']);

    await expectUnchanged(gmail, '#large-control', LARGE_CONTROL_URL);
    await expectUnchanged(gmail, '#spacer-control', SPACER_CONTROL_URL);
    await expectUnchanged(gmail, '#gmail-proxy-control', GMAIL_PROXY_URL);
    await expect.poll(() => routeHits.get('large') ?? 0).toBe(1);
    await expect.poll(() => routeHits.get('spacer') ?? 0).toBe(1);
    await expect.poll(() => routeHits.get('gmail-proxy') ?? 0).toBe(1);

    const directNetworkHits = routeHits.get('direct') ?? 0;
    expect(directNetworkHits).toBeGreaterThanOrEqual(0);
    expect(directNetworkHits).toBeLessThanOrEqual(1);
    testInfo.annotations.push({
      type: 'measured-first-request',
      description: `unknown direct image network hits before DOM neutralization: ${directNetworkHits}`,
    });
    await testInfo.attach('unknown-pixel-network-measurement.json', {
      body: Buffer.from(
        JSON.stringify(
          {
            unknownDirectFirstRequestHits: directNetworkHits,
            largeControlHits: routeHits.get('large') ?? 0,
            spacerControlHits: routeHits.get('spacer') ?? 0,
            gmailProxyControlHits: routeHits.get('gmail-proxy') ?? 0,
            interpretation:
              'DOM neutralization is measured separately and does not claim the first request was prevented.',
          },
          null,
          2,
        ),
      ),
      contentType: 'application/json',
    });

    await expect
      .poll(() => candidateEvents(controller, 'direct'), { timeout: 10_000 })
      .toHaveLength(1);
    const persistedDirect = JSON.stringify(await candidateEvents(controller, 'direct'));
    expect(persistedDirect).not.toContain('/open.gif');
    expect(persistedDirect).not.toContain('recipient');
    expect(persistedDirect).not.toContain('person-42');
    expect(persistedDirect).not.toContain('campaign-7');
    expect(persistedDirect).not.toContain('data:image');
    await expect
      .poll(() => findCandidateEvent(controller, 'direct'), { timeout: 10_000 })
      .toMatchObject({
        type: 'pixel',
        domain: 'candidate.invalid',
        url: 'https://candidate.invalid/',
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        outcome: 'dom-neutralized',
        delivery: 'direct',
      });
    await expect
      .poll(() => findCandidateEvent(controller, 'gmail-proxy'), { timeout: 10_000 })
      .toMatchObject({
        type: 'pixel',
        domain: 'candidate.invalid',
        url: 'https://candidate.invalid/',
        evidenceKind: 'heuristic-pixel',
        confidence: 'suspected',
        outcome: 'detected',
        delivery: 'gmail-proxy',
      });
    await expect.poll(() => candidateEvents(controller, 'gmail-proxy')).toHaveLength(1);
    await expect
      .poll(() => storedEventsMatching(controller, 'list-manage.com', 'pixel'))
      .toHaveLength(1);
    await expect
      .poll(() => storedEventsMatching(controller, 'us15.list-manage.com', 'link'))
      .toHaveLength(1);
    await expect(
      gmail.locator('#opened-message-body .mailshade-banner'),
      'base bundle bridges exactly the scoped direct action into its opened-message banner',
    ).toHaveAttribute('data-suspected-count', '1', { timeout: 10_000 });
    await expect(gmail.locator('#proxy-message-body .mailshade-banner')).toHaveAttribute(
      'data-suspected-count',
      '1',
      { timeout: 10_000 },
    );
    await expect
      .poll(() => candidateEvents(controller, 'direct'), { timeout: 10_000 })
      .toHaveLength(1);

    // Opting out tears down only future action. It deliberately does not put a
    // recipient-bearing URL back into an already-open document.
    await updateSettings(controller, { unknownPixelAction: 'detect-only' });
    await expectRegistered(controller, ['mailshade-content-gmail']);
    await expect(direct).toHaveAttribute('src', /^data:image\/gif;base64,/);

    await gmail.reload({ waitUntil: 'domcontentloaded' });
    await expect(gmail.locator('#unknown-direct')).toHaveAttribute('src', UNKNOWN_DIRECT_URL);
    await expect(gmail.locator('#unknown-direct')).not.toHaveAttribute(
      'data-mailshade-pixel-neutralized',
      '',
    );
  } finally {
    await context?.close();
    fs.rmSync(disposable.rootDir, { recursive: true, force: true });
  }
});

async function updateSettings(page: Page, patch: Record<string, unknown>): Promise<void> {
  const response = await page.evaluate(
    (value) => chrome.runtime.sendMessage({ type: 'settings:update', patch: value }),
    patch,
  );
  expect(response).not.toMatchObject({ error: expect.any(String) });
}

async function expectRegistered(page: Page, expectedIds: string[]): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registrations = await chrome.scripting.getRegisteredContentScripts();
          return registrations
            .map((registration) => registration.id)
            .filter(
              (id) => id.startsWith('mailshade-content-') || id.startsWith('mailshade-unknown-'),
            )
            .sort();
        }),
      { timeout: 10_000 },
    )
    .toEqual([...expectedIds].sort());
}

async function findCandidateEvent(
  page: Page,
  delivery: 'direct' | 'gmail-proxy',
): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(async (expectedDelivery) => {
    const events = (await chrome.runtime.sendMessage({
      type: 'event:list',
      filter: { from: 0, to: Date.now() },
    })) as Array<Record<string, unknown>>;
    return events.find(
      (event) => event.domain === 'candidate.invalid' && event.delivery === expectedDelivery,
    );
  }, delivery);
}

async function candidateEvents(
  page: Page,
  delivery: 'direct' | 'gmail-proxy',
): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(async (expectedDelivery) => {
    const events = (await chrome.runtime.sendMessage({
      type: 'event:list',
      filter: { from: 0, to: Date.now() },
    })) as Array<Record<string, unknown>>;
    return events.filter(
      (event) => event.domain === 'candidate.invalid' && event.delivery === expectedDelivery,
    );
  }, delivery);
}

async function storedEventsMatching(
  page: Page,
  domain: string,
  type: 'pixel' | 'link',
): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(
    async ({ expectedDomain, expectedType }) => {
      const events = (await chrome.runtime.sendMessage({
        type: 'event:list',
        filter: { from: 0, to: Date.now() },
      })) as Array<Record<string, unknown>>;
      return events.filter(
        (event) => event.domain === expectedDomain && event.type === expectedType,
      );
    },
    { expectedDomain: domain, expectedType: type },
  );
}

async function expectUnchanged(page: Page, selector: string, expectedUrl: string): Promise<void> {
  const image = page.locator(selector);
  await expect(image).toHaveAttribute('src', expectedUrl);
  await expect(image).not.toHaveAttribute('data-mailshade-pixel-neutralized', '');
}

function fulfillPixel(route: Parameters<Parameters<Page['route']>[1]>[0]) {
  return route.fulfill({
    status: 200,
    contentType: 'image/gif',
    body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  });
}

function unknownPixelFixture(): string {
  return gmailFixture
    .replace(
      '<div class="ii gt" id="opened-message-body">',
      `<div class="ii gt" id="opened-message-body" data-legacy-message-id="unknown-pixel-message">
        <span class="gD" name="Fixture Sender" email="sender@example.com">Fixture Sender</span>`,
    )
    .replace(
      '</div>\n    </section>',
      `<img id="unknown-direct" alt="" src="${UNKNOWN_DIRECT_URL}" width="1" height="1" />
        <img id="large-control" alt="large" src="${LARGE_CONTROL_URL}" width="640" height="320" />
        <img id="spacer-control" alt="" src="${SPACER_CONTROL_URL}" width="1" height="1" />
        <a id="known-tracker-link" href="https://us15.list-manage.com/track/click?u=fixture&id=fixture">Known link</a>
      </div>
    </section>`,
    )
    .replace(
      '</body>',
      `<section class="opened" aria-label="opened proxied email body">
        <div class="ii gt" id="proxy-message-body" data-legacy-message-id="proxy-message">
          <span class="gD" name="Proxy Sender" email="proxy@example.com">Proxy Sender</span>
          <img id="gmail-proxy-control" alt="" src="${GMAIL_PROXY_URL}" width="1" height="1" />
        </div>
      </section>
    </body>`,
    );
}

function makeDisposableGrantedExtension(): {
  rootDir: string;
  extensionDir: string;
  profileDir: string;
} {
  if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    throw new Error('Missing .output/chrome-mv3; run pnpm build before Playwright');
  }
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-unknown-pixel-e2e-'));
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
