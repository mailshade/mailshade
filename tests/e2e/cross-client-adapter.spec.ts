/**
 * Production MV3 fixture coverage for every non-Gmail mail client.
 *
 * The fixture pages are fulfilled locally on the providers' real origins, so
 * Chrome can exercise the same optional host grants, dynamic content-script
 * registration, DNR rules and extension messaging used in production without
 * depending on a live account or brittle provider authentication.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
interface CatalogEntry {
  message: string;
  placeholders?: Record<string, { content: string }>;
}
const localizedMessages = {
  ja: JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../src/public/_locales/ja/messages.json'), 'utf8'),
  ) as Record<string, CatalogEntry>,
  ru: JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../src/public/_locales/ru/messages.json'), 'utf8'),
  ) as Record<string, CatalogEntry>,
};

type ClientId = 'outlook' | 'office365' | 'superhuman' | 'yahoo' | 'protonmail';
type ClientSettings = Record<
  'gmail' | 'outlook' | 'office365' | 'superhuman' | 'yahoo' | 'protonmail',
  boolean
>;

interface Scenario {
  label: string;
  client: ClientId;
  registrationId: string;
  url: string;
  fixture: string;
  rowSelector: string;
  openedSelector: string;
  senderEmail: string;
}

const fixture = (name: string): string =>
  fs.readFileSync(path.resolve(__dirname, `../fixtures/${name}`), 'utf8');

const scenarios: readonly Scenario[] = [
  {
    label: 'Outlook consumer',
    client: 'outlook',
    registrationId: 'mailshade-content-outlook',
    url: 'https://outlook.live.com/mailshade-cross-client',
    fixture: fixture('outlook-inbox.html'),
    rowSelector: '[role="option"][data-message-id="mailshade-outlook-message"]',
    openedSelector: '[role="document"][data-message-id="mailshade-outlook-message"]',
    senderEmail: 'news1@list-manage.com',
  },
  {
    label: 'Microsoft 365',
    client: 'office365',
    registrationId: 'mailshade-content-office365',
    url: 'https://outlook.office365.com/mailshade-cross-client',
    fixture: fixture('outlook-inbox.html'),
    rowSelector: '[role="option"][data-message-id="mailshade-office365-message"]',
    openedSelector: '[role="document"][data-message-id="mailshade-office365-message"]',
    senderEmail: 'news1@list-manage.com',
  },
  {
    label: 'Superhuman',
    client: 'superhuman',
    registrationId: 'mailshade-content-superhuman',
    url: 'https://mail.superhuman.com/mailshade-cross-client',
    fixture: fixture('superhuman-inbox.html'),
    rowSelector: '[data-testid="thread-row"][data-message-id="mailshade-superhuman-message"]',
    openedSelector: '[data-testid="conversation"][data-message-id="mailshade-superhuman-message"]',
    senderEmail: 'news1@list-manage.com',
  },
  {
    label: 'Yahoo Mail',
    client: 'yahoo',
    registrationId: 'mailshade-content-yahoo',
    url: 'https://mail.yahoo.com/n/folders/33/messages/mailshade-yahoo-message',
    fixture: fixture('yahoo-inbox.html'),
    rowSelector: '#mailshade-yahoo-message-row',
    openedSelector: '[data-test-id="message-view-body"][data-message-id="mailshade-yahoo-message"]',
    senderEmail: 'news1@list-manage.com',
  },
  {
    label: 'Proton Mail',
    client: 'protonmail',
    registrationId: 'mailshade-content-protonmail',
    url: 'https://mail.proton.me/mailshade-cross-client',
    fixture: fixture('protonmail-inbox.html'),
    rowSelector:
      '[data-shortcut-target="item-container"][data-message-id="mailshade-protonmail-message"]',
    openedSelector: '[data-testid="message-view"][data-message-id="mailshade-protonmail-message"]',
    senderEmail: 'news1@list-manage.com',
  },
] as const;

const grantedOrigins = [
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://mail.superhuman.com/*',
  'https://mail.yahoo.com/*',
  'https://mail.proton.me/*',
] as const;

test('real MV3 runtimes mount and persist tracker UI across all non-Gmail clients', async () => {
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
    expect(extensionId).toMatch(/^[a-z]{32}$/);

    const controller = await context.newPage();
    await controller.goto(`chrome-extension://${extensionId}/options.html#clients`);
    await expect(
      controller.evaluate(
        (origins) => chrome.permissions.contains({ origins }),
        [...grantedOrigins],
      ),
    ).resolves.toBe(true);

    await setClients(controller, clients());
    await expectRegistered(controller, []);

    for (const scenario of scenarios) {
      await test.step(scenario.label, async () => {
        await clearHistory(controller);
        await setClients(controller, clients({ [scenario.client]: true }));
        await expectRegistered(controller, [scenario.registrationId]);

        const page = await context!.newPage();
        const pageErrors: string[] = [];
        let trackerRouteHits = 0;
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await page.route('https://list-manage.com/**', async (route) => {
          trackerRouteHits += 1;
          await route.fulfill({
            status: 200,
            contentType: 'image/gif',
            body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
          });
        });
        await page.route(scenario.url, (route) =>
          route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: prepareFixture(scenario),
          }),
        );

        await page.goto(scenario.url, { waitUntil: 'domcontentloaded' });

        const row = page.locator(scenario.rowSelector);
        const opened = page.locator(scenario.openedSelector);
        await expect(row.locator('.mailshade-eye')).toHaveCount(1, { timeout: 10_000 });
        await expect(opened.locator('.mailshade-banner')).toHaveCount(1);
        await expect(opened.locator('.mailshade-banner')).toHaveAttribute('data-pixel-count', '1');
        await expect(opened.locator('.mailshade-banner')).toHaveAttribute('data-link-count', '0');

        if (scenario.client === 'outlook') {
          await setLocale(controller, 'ja');
          await expect(opened.locator('.mailshade-banner .body')).toHaveText(
            renderMessage(localizedMessages.ja.in_page_banner_confirmed!, ['1', '0']),
          );
          await expect(row.locator('.mailshade-eye')).toHaveAttribute(
            'title',
            renderMessage(localizedMessages.ja.in_page_eye_confirmed!, ['Mailchimp']),
          );

          // The already-running isolated content world must consume the
          // storage revision and rebuild its shadow-DOM widgets in place.
          await setLocale(controller, 'ru');
          await expect(opened.locator('.mailshade-banner .body')).toHaveText(
            renderMessage(localizedMessages.ru.in_page_banner_confirmed!, ['1', '0']),
          );
          await expect(row.locator('.mailshade-eye')).toHaveAttribute(
            'title',
            renderMessage(localizedMessages.ru.in_page_eye_confirmed!, ['Mailchimp']),
          );
        }

        // Reconciliation is observer- and timer-driven. Waiting past the
        // debounce verifies repeated passes remain idempotent.
        await page.waitForTimeout(400);
        await expect(row.locator('.mailshade-eye')).toHaveCount(1);
        await expect(opened.locator('.mailshade-banner')).toHaveCount(1);

        expect(
          trackerRouteHits,
          `${scenario.label}: the enabled client's DNR rule blocks before network routing`,
        ).toBe(0);
        expect(pageErrors, `${scenario.label}: no uncaught page errors`).toEqual([]);

        await expect
          .poll(() => storedEvents(controller, scenario.client), {
            timeout: 5_000,
            message: `${scenario.label}: detected tracker event was not persisted`,
          })
          .toEqual([
            expect.objectContaining({
              type: 'pixel',
              client: scenario.client,
              sender: expect.objectContaining({ email: scenario.senderEmail }),
              message: expect.objectContaining({
                messageId: `mailshade-${scenario.client}-message`,
              }),
            }),
          ]);

        await page.close();
      });
    }

    await setClients(controller, clients());
    await expectRegistered(controller, []);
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

async function clearHistory(page: Page): Promise<void> {
  await expect(
    page.evaluate(() => chrome.runtime.sendMessage({ type: 'data:clear-history' })),
  ).resolves.toEqual({ ok: true });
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

async function storedEvents(page: Page, client: ClientId): Promise<unknown[]> {
  return page.evaluate(async (clientId) => {
    const events = await chrome.runtime.sendMessage({
      type: 'event:list',
      filter: { from: 0, to: Date.now(), client: clientId },
    });
    return Array.isArray(events) ? events : [];
  }, client);
}

function prepareFixture(scenario: Scenario): string {
  const messageId = `mailshade-${scenario.client}-message`;
  let html = scenario.fixture;

  if (scenario.client === 'outlook' || scenario.client === 'office365') {
    html = replaceRequired(
      html,
      '<div role="option" aria-label="Mailchimp News,',
      `<div role="option" aria-selected="true" data-message-id="${messageId}" aria-label="Mailchimp News,`,
    );
    return replaceRequired(
      html,
      '<div role="document">',
      `<div role="document" data-message-id="${messageId}">`,
    );
  }

  if (scenario.client === 'superhuman') {
    html = replaceRequired(
      html,
      '<div role="row" aria-selected="true" data-testid="thread-row"',
      `<div role="row" aria-selected="true" data-message-id="${messageId}" data-testid="thread-row"`,
    );
    return replaceRequired(
      html,
      '<div data-testid="conversation">',
      `<div data-testid="conversation" data-message-id="${messageId}">`,
    );
  }

  if (scenario.client === 'yahoo') {
    return replaceRequired(
      html,
      '<article data-test-id="message-view-body"',
      `<article data-test-id="message-view-body" data-message-id="${messageId}"`,
    );
  }

  html = replaceRequired(
    html,
    '<div data-shortcut-target="item-container"\n         aria-label="Mailchimp News',
    `<div data-shortcut-target="item-container" aria-selected="true" data-message-id="${messageId}"\n         aria-label="Mailchimp News`,
  );
  return replaceRequired(
    html,
    '<section data-testid="message-view">',
    `<section data-testid="message-view" data-message-id="${messageId}">`,
  );
}

function replaceRequired(value: string, search: string, replacement: string): string {
  if (!value.includes(search)) {
    throw new Error(`Fixture marker changed or missing: ${JSON.stringify(search)}`);
  }
  return value.replace(search, replacement);
}

function makeDisposableGrantedExtension(): {
  rootDir: string;
  extensionDir: string;
  profileDir: string;
} {
  if (!fs.existsSync(path.join(buildDir, 'manifest.json'))) {
    throw new Error('Missing .output/chrome-mv3; run pnpm build before Playwright');
  }

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-cross-client-e2e-'));
  const extensionDir = path.join(rootDir, 'extension');
  const profileDir = path.join(rootDir, 'profile');
  fs.cpSync(buildDir, extensionDir, { recursive: true });
  fs.mkdirSync(profileDir);

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    host_permissions?: string[];
    optional_host_permissions?: string[];
  };
  manifest.host_permissions = [
    ...new Set([...(manifest.host_permissions ?? []), ...grantedOrigins]),
  ];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
    (origin) => !grantedOrigins.includes(origin as (typeof grantedOrigins)[number]),
  );
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { rootDir, extensionDir, profileDir };
}
