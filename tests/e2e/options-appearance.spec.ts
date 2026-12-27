/**
 * Options appearance regression:
 * - Auto follows the operating-system color scheme.
 * - Explicit Light/Dark override it and persist across reload.
 * - translated option labels are regular DOM nodes, not native <option>
 *   popup content that page-translation tools skip.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../../.output/chrome-mv3');

function expectedDocumentLocale(uiLocale: string): string {
  const normalized = uiLocale.replace('_', '-').toLowerCase();
  const language = normalized.split('-')[0] ?? 'en';
  if (normalized === 'pt-br') return 'pt-BR';
  if (normalized === 'zh-cn' || normalized === 'zh-sg' || normalized.startsWith('zh-hans')) {
    return 'zh-CN';
  }
  return ['en', 'ru', 'es', 'de', 'fr', 'ja', 'it', 'ko'].includes(language) ? language : 'en';
}

test.describe('options appearance', () => {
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

  test('applies, persists, and restores Auto/Light/Dark correctly', async () => {
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(page.locator('[data-testid="theme-auto"]')).toBeChecked();

    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(14, 16, 20)');

    // These labels remain part of the regular DOM, so both extension i18n
    // and browser page-translation can update every visible value.
    await expect(page.locator('[data-testid="theme-select"] option')).toHaveCount(0);
    await expect(page.locator('[data-testid="theme-select"] input[type="radio"]')).toHaveCount(3);

    await page.locator('[data-testid="theme-light"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(255, 255, 255)');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          return stored['mailshade.settings']?.theme;
        }),
      )
      .toBe('light');

    await page.reload();
    await expect(page.locator('[data-testid="theme-light"]')).toBeChecked();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(255, 255, 255)');

    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="theme-dark"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(14, 16, 20)');

    await page.locator('[data-testid="theme-auto"]').click();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(255, 255, 255)');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(14, 16, 20)');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          const settings = stored['mailshade.settings'];
          return { theme: settings?.theme, reduceMotion: settings?.reduceMotion };
        }),
      )
      .toEqual({ theme: 'auto', reduceMotion: false });

    await page.close();
  });

  test('synchronizes theme and reduced motion across already-open extension surfaces', async () => {
    const optionsPage = await context.newPage();
    const reportPage = await context.newPage();
    const onboardingPage = await context.newPage();
    const popupPage = await context.newPage();
    const surfaces = [optionsPage, reportPage, onboardingPage, popupPage];

    await Promise.all([
      optionsPage.goto(`chrome-extension://${extensionId}/options.html#general`),
      reportPage.goto(`chrome-extension://${extensionId}/report.html`),
      onboardingPage.goto(`chrome-extension://${extensionId}/onboarding.html`),
      popupPage.goto(`chrome-extension://${extensionId}/popup.html`),
    ]);

    await optionsPage.evaluate(async () => {
      const key = 'mailshade.settings';
      const stored = await chrome.storage.sync.get(key);
      await chrome.storage.sync.set({
        [key]: {
          ...(stored[key] ?? {}),
          theme: 'light',
          reduceMotion: false,
        },
      });
    });
    await expect
      .poll(() =>
        optionsPage.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          const settings = stored['mailshade.settings'];
          return { theme: settings?.theme, reduceMotion: settings?.reduceMotion };
        }),
      )
      .toEqual({ theme: 'light', reduceMotion: false });
    for (const surface of surfaces) {
      await expect(surface.locator('html')).toHaveAttribute('data-theme', 'light');
      await expect(surface.locator('html')).toHaveAttribute('data-reduce-motion', 'false');
    }

    await optionsPage.locator('[data-testid="theme-dark"]').click();
    await optionsPage.locator('[data-testid="reduce-motion-toggle"]').check();
    await expect
      .poll(() =>
        optionsPage.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          const settings = stored['mailshade.settings'];
          return { theme: settings?.theme, reduceMotion: settings?.reduceMotion };
        }),
      )
      .toEqual({ theme: 'dark', reduceMotion: true });
    for (const surface of surfaces) {
      await expect(surface.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(surface.locator('html')).toHaveAttribute('data-reduce-motion', 'true');
    }

    // Restore defaults without reloading any page and verify the reverse edge.
    await optionsPage.locator('[data-testid="theme-auto"]').click();
    await optionsPage.locator('[data-testid="reduce-motion-toggle"]').uncheck();
    await expect
      .poll(() =>
        optionsPage.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          const settings = stored['mailshade.settings'];
          return { theme: settings?.theme, reduceMotion: settings?.reduceMotion };
        }),
      )
      .toEqual({ theme: 'auto', reduceMotion: false });
    for (const surface of surfaces) {
      await expect(surface.locator('html')).toHaveAttribute('data-theme', 'auto');
      await expect(surface.locator('html')).toHaveAttribute('data-reduce-motion', 'false');
    }

    await Promise.all(surfaces.map((surface) => surface.close()));
  });

  test('explicit theme also controls semantic warning surfaces', async () => {
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`chrome-extension://${extensionId}/options.html#general`);
    await page.locator('[data-testid="theme-light"]').click();
    await page.locator('[data-testid="nav-clients"]').click();

    const banner = page.locator('[data-testid="clients-setup-banner"]');
    await expect(banner).toBeVisible();
    await expect
      .poll(() => banner.evaluate((element) => getComputedStyle(element).color))
      .toBe('rgb(120, 53, 15)');

    await page.locator('[data-testid="nav-general"]').click();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-testid="theme-dark"]').click();
    await page.locator('[data-testid="nav-clients"]').click();
    await expect
      .poll(() => banner.evaluate((element) => getComputedStyle(element).color))
      .toBe('rgb(253, 230, 138)');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const stored = await chrome.storage.sync.get('mailshade.settings');
          return stored['mailshade.settings']?.theme;
        }),
      )
      .toBe('dark');

    await page.close();
  });

  test('keeps official client brands stable under page translation and RTL', async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html#clients`);

    const messageLocale = await page.evaluate(
      () => chrome.i18n.getMessage('@@ui_locale') || chrome.i18n.getUILanguage(),
    );
    await expect(page.locator('html')).toHaveAttribute(
      'lang',
      expectedDocumentLocale(messageLocale),
    );

    const expected = {
      gmail: 'Gmail',
      outlook: 'Outlook',
      office365: 'Microsoft 365',
      superhuman: 'Superhuman Mail',
      yahoo: 'Yahoo Mail',
      protonmail: 'Proton Mail',
    };

    for (const [client, brand] of Object.entries(expected)) {
      const name = page.locator(`[data-testid="client-name-${client}"]`);
      await expect(name).toHaveText(brand);
      await expect(name).toHaveAttribute('translate', 'no');
      await expect(name).toHaveAttribute('lang', 'en');
      await expect(name).toHaveAttribute('dir', 'ltr');
      await expect(page.locator(`[data-testid="client-toggle-${client}"]`)).toHaveAccessibleName(
        brand,
      );
    }

    // Deterministic stand-in for a page translator: translate every text node
    // except standard `translate=no` / Google `notranslate` islands.
    await page.evaluate(() => {
      document.documentElement.lang = 'he';
      document.documentElement.dir = 'rtl';
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      for (let current = walker.nextNode(); current; current = walker.nextNode()) {
        if (current instanceof Text && current.data.trim()) nodes.push(current);
      }
      for (const node of nodes) {
        const parent = node.parentElement;
        if (parent?.closest('[translate="no"], .notranslate')) continue;
        node.data = 'טקסט מתורגם';
      }
    });

    for (const [client, brand] of Object.entries(expected)) {
      const name = page.locator(`[data-testid="client-name-${client}"]`);
      await expect(name).toHaveText(brand);
      await expect
        .poll(() => name.evaluate((element) => getComputedStyle(element).direction))
        .toBe('ltr');
      await expect(page.locator(`[data-testid="client-toggle-${client}"]`)).toHaveAccessibleName(
        brand,
      );
    }

    await page.close();
  });
});
