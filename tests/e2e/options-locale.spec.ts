/**
 * Runtime locale contract across every extension-owned UI surface.
 *
 * This exercises the packaged catalogs and chrome.storage synchronization in
 * a real unpacked MV3 context. No browser page-translation feature is used.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');
interface Messages {
  section_general: { message: string };
  theme_auto: { message: string };
  theme_light: { message: string };
  theme_dark: { message: string };
  range_last_7_days: { message: string };
  range_last_30_days: { message: string };
  range_last_90_days: { message: string };
  range_all: { message: string };
  report_title: { message: string };
  onboarding_welcome_title: { message: string };
  popup_setup_incomplete_cta: { message: string };
  onboarding_first_action_inactive_title: { message: string };
  onboarding_first_action_inactive_body: { message: string };
  onboarding_clients_title: { message: string };
}
const readMessages = (locale: string): Messages =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../../src/public/_locales/${locale}/messages.json`),
      'utf8',
    ),
  ) as Messages;
const jaMessages = readMessages('ja');
const ruMessages = readMessages('ru');

test.describe('runtime locale', () => {
  let context: BrowserContext;
  let extensionId: string;

  test.beforeAll(async () => {
    context = await chromium.launchPersistentContext('', {
      headless: false,
      args: [
        `--disable-extensions-except=${buildDir}`,
        `--load-extension=${buildDir}`,
        '--headless=new',
        '--no-sandbox',
      ],
    });

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    extensionId = new URL(worker.url()).host;
    expect(extensionId).toMatch(/^[a-z]{32}$/);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test('switches immediately, persists, and updates all owned pages', async () => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html#general`);
    await expect(options.locator('[data-testid="locale-auto"]')).toBeChecked();

    await options.locator('[data-testid="locale-ja"]').click();
    await expect(options.locator('[data-testid="locale-ja"]')).toBeChecked();
    await expect(options.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(options.locator('[data-testid="nav-general"]')).toHaveText(
      jaMessages.section_general.message,
    );
    await expect
      .poll(() =>
        options.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          return stored['mailshade.settings']?.locale;
        }),
      )
      .toBe('ja');

    await options.reload();
    await expect(options.locator('[data-testid="locale-ja"]')).toBeChecked();
    await expect(options.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(options.locator('[data-testid="theme-auto"] + span')).toHaveText(
      jaMessages.theme_auto.message,
    );
    await expect(options.locator('[data-testid="theme-light"] + span')).toHaveText(
      jaMessages.theme_light.message,
    );
    await expect(options.locator('[data-testid="theme-dark"] + span')).toHaveText(
      jaMessages.theme_dark.message,
    );

    await options.locator('[data-testid="nav-reports"]').click();
    await assertReportRanges(options, jaMessages);
    await options.locator('[data-testid="nav-general"]').click();

    const report = await context.newPage();
    await report.goto(`chrome-extension://${extensionId}/report.html`);
    await expect(report.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(report.locator('body')).toContainText(jaMessages.report_title.message);

    const onboarding = await context.newPage();
    await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`);
    await expect(onboarding.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(onboarding.locator('body')).toContainText(
      jaMessages.onboarding_welcome_title.message,
    );

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(popup.locator('[data-testid="popup-setup-cta"]')).toHaveText(
      jaMessages.popup_setup_incomplete_cta.message,
    );

    await options.locator('[data-testid="locale-ru"]').click();
    await expect(options.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(options.locator('[data-testid="nav-general"]')).toHaveText(
      ruMessages.section_general.message,
    );
    await expect(options.locator('[data-testid="theme-auto"] + span')).toHaveText(
      ruMessages.theme_auto.message,
    );
    await expect(options.locator('[data-testid="theme-light"] + span')).toHaveText(
      ruMessages.theme_light.message,
    );
    await expect(options.locator('[data-testid="theme-dark"] + span')).toHaveText(
      ruMessages.theme_dark.message,
    );

    await options.locator('[data-testid="nav-reports"]').click();
    await assertReportRanges(options, ruMessages);

    await expect(report.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(report.locator('body')).toContainText(ruMessages.report_title.message);
    await expect(onboarding.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(onboarding.locator('body')).toContainText(
      ruMessages.onboarding_welcome_title.message,
    );
    await expect(popup.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(popup.locator('[data-testid="popup-setup-cta"]')).toHaveText(
      ruMessages.popup_setup_incomplete_cta.message,
    );

    await Promise.all([options.close(), report.close(), onboarding.close(), popup.close()]);
  });

  for (const locale of ['en', 'ru', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt_BR', 'zh_CN']) {
    test(`explains inactive protection and returns to client selection in ${locale}`, async () => {
      const messages = readMessages(locale);
      const options = await context.newPage();
      await options.goto(`chrome-extension://${extensionId}/options.html#general`);
      await options.locator(`[data-testid="locale-${locale}"]`).click();
      const onboarding = await context.newPage();
      await onboarding.setViewportSize({ width: 1280, height: 800 });
      // Explicit denial in an isolated QA page, never in a user's profile.
      await onboarding.addInitScript(() => {
        chrome.permissions.contains = (_permissions, callback?: (result: boolean) => void) => {
          callback?.(false);
          return Promise.resolve(false);
        };
        chrome.permissions.request = (_permissions, callback?: (result: boolean) => void) => {
          callback?.(false);
          return Promise.resolve(false);
        };
      });
      await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`);
      await expect(onboarding.locator('html')).toHaveAttribute('lang', locale.replace('_', '-'));
      await onboarding.locator('[data-testid="onboarding-cta-get-started"]').click();
      await onboarding.locator('[data-testid="onboarding-client-checkbox-gmail"]').check();
      await onboarding.locator('[data-testid="onboarding-continue"]').click();
      await expect(
        onboarding.locator('[data-testid="onboarding-permission-warning"]'),
      ).toBeVisible();
      await onboarding.locator('[data-testid="onboarding-continue"]').click();
      await expect(onboarding.locator('[data-testid="onboarding-step-trial"]')).toBeVisible();
      await onboarding.locator('[data-testid="onboarding-continue"]').click();
      const finalStep = onboarding.locator('[data-testid="onboarding-step-first-action"]');
      await expect(finalStep).toContainText(
        messages.onboarding_first_action_inactive_title.message,
      );
      await expect(finalStep).toContainText(messages.onboarding_first_action_inactive_body.message);
      await expect(onboarding.locator('[data-testid="onboarding-cta-open-inbox"]')).toHaveCount(0);
      const chooseClients = onboarding.locator('[data-testid="onboarding-cta-choose-clients"]');
      await expect(chooseClients).toHaveText(messages.onboarding_clients_title.message);
      await expect(chooseClients).toBeInViewport();
      await chooseClients.click();
      await expect(onboarding.locator('[data-testid="onboarding-step-clients"]')).toBeVisible();
      await Promise.all([options.close(), onboarding.close()]);
    });
  }
});

async function assertReportRanges(
  page: import('@playwright/test').Page,
  messages: Messages,
): Promise<void> {
  const expected = {
    '7d': messages.range_last_7_days.message,
    '30d': messages.range_last_30_days.message,
    '90d': messages.range_last_90_days.message,
    all: messages.range_all.message,
  };
  for (const [range, label] of Object.entries(expected)) {
    await expect(page.locator(`[data-testid="default-range-label-${range}"]`)).toContainText(label);
  }
}
