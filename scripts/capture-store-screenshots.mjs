#!/usr/bin/env node
/**
 * Build the Chrome Web Store visual pack from the production extension UI.
 *
 * Screenshots (1280×800, PNG, <1 MB):
 *   1. eye-icons-gmail.png — a real Mailshade eye + opened-message banner.
 *   2. link-warning.png    — the real warning for an Iterable redirect whose
 *                            original and direct destinations are different.
 *   3. report.png          — the populated real 30-day report.
 *   4. popup.png           — the populated real popup, centred.
 *   5. onboarding.png      — the real opt-in picker with all six webmail apps.
 *
 * Promotional images:
 *   - promo-small.png   — 440×280
 *   - promo-marquee.png — 1400×560
 *
 * The extension surfaces run from a disposable copy of the production build.
 * Gmail is promoted from optional_host_permissions to host_permissions only in
 * that copy, and clients.gmail is enabled in its fresh profile. This makes the
 * popup exercise the same active-client gate as an installed extension instead
 * of rendering a setup CTA.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { imageSize } from 'image-size';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, '.output/chrome-mv3');
const STORE_DIR = path.join(ROOT, 'marketing/store');
const localeArgument = process.argv.find((arg) => arg.startsWith('--locale='));
const LOCALE = localeArgument?.slice('--locale='.length) ?? 'en';
const SUPPORTED_LOCALES = ['en', 'ru', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt_BR', 'zh_CN'];
if (!SUPPORTED_LOCALES.includes(LOCALE)) throw new Error(`Unsupported locale: ${LOCALE}`);
const OUT_DIR = path.join(STORE_DIR, 'screenshots', ...(localeArgument ? [LOCALE] : []));
const CAPTIONS = JSON.parse(
  fs.readFileSync(path.join(STORE_DIR, 'store-locales/_locales', LOCALE, 'messages.json'), 'utf8'),
);
function screenshotCopy(surface) {
  return Object.fromEntries(
    ['eyebrow', 'headline', 'subhead'].map((field) => {
      const key = `screenshot_${surface}_${field}`;
      const text = CAPTIONS[key]?.message;
      if (!text) throw new Error(`Missing ${LOCALE} screenshot caption: ${key}`);
      return [field, text];
    }),
  );
}

async function verifyCaptureLocale(page) {
  const languageTag = LOCALE.replace('_', '-');
  await page.waitForFunction((expected) => document.documentElement.lang === expected, languageTag);
}

async function verifyCaptionGeometry(page) {
  await page.evaluate(() => document.fonts.ready);
  const clipped = await page.locator('.store-copy').evaluate((element) => {
    return [...element.children].some((child) => {
      const rect = child.getBoundingClientRect();
      return rect.left < 0 || rect.right > 1280 || rect.top < 0 || rect.bottom > 164;
    });
  });
  if (clipped) fail(`${LOCALE} caption overlaps the interface or extends outside the canvas`);
}
const GMAIL_BUNDLE = path.join(BUILD, 'content-gmail.js');
const EN_CATALOG = path.join(BUILD, '_locales/en/messages.json');
const LOCALE_CATALOG = path.join(BUILD, '_locales', LOCALE, 'messages.json');
const ICON = path.join(BUILD, 'icon.svg');

const WIDTH = 1280;
const HEIGHT = 800;
const MAX_BYTES = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const GMAIL_ORIGIN = 'https://mail.google.com/*';
const CAPTURE_NOW_ISO = '2026-10-27T12:00:00.000Z';
const CAPTURE_NOW = Date.parse(CAPTURE_NOW_ISO);

function fail(message) {
  throw new Error(`capture-store-screenshots: ${message}`);
}

function dataUrl(file, mime) {
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function bufferDataUrl(buffer, mime = 'image/png') {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

function verifyPng(file, width, height, maxBytes = MAX_BYTES) {
  if (!fs.existsSync(file)) fail(`${file} was not written`);
  const buffer = fs.readFileSync(file);
  const dimensions = imageSize(buffer);
  if (dimensions.type !== 'png') fail(`${file} is not a PNG (got ${dimensions.type})`);
  if (dimensions.width !== width || dimensions.height !== height) {
    fail(
      `${file} is ${dimensions.width}×${dimensions.height}; expected exactly ${width}×${height}`,
    );
  }
  if (buffer.byteLength >= maxBytes) {
    fail(`${file} is ${buffer.byteLength} bytes; expected < ${maxBytes}`);
  }
  console.log(
    `  ✓ ${path.relative(ROOT, file)}  ${dimensions.width}×${dimensions.height}  ${buffer.byteLength} B`,
  );
}

function prepareDisposableBuild() {
  if (!fs.existsSync(BUILD)) fail(`build directory missing: ${BUILD}; run \`pnpm build\` first`);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mailshade-store-capture-'));
  const extensionDir = path.join(tempRoot, 'extension');
  const profileDir = path.join(tempRoot, 'profile');
  fs.cpSync(BUILD, extensionDir, { recursive: true });
  fs.mkdirSync(profileDir);

  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), GMAIL_ORIGIN])];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter(
    (origin) => origin !== GMAIL_ORIGIN,
  );
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { tempRoot, extensionDir, profileDir };
}

function applyFixedClock(fixedNow) {
  const NativeDate = globalThis.Date;
  function CaptureDate(...args) {
    if (!new.target) return new NativeDate(fixedNow).toString();
    return Reflect.construct(NativeDate, args.length === 0 ? [fixedNow] : args, new.target);
  }
  Object.setPrototypeOf(CaptureDate, NativeDate);
  CaptureDate.prototype = NativeDate.prototype;
  Object.defineProperty(CaptureDate, 'now', {
    configurable: true,
    value: () => fixedNow,
  });
  Object.defineProperty(globalThis, 'Date', {
    configurable: true,
    writable: true,
    value: CaptureDate,
  });
}

async function installFixedPageClock(context) {
  await context.addInitScript(applyFixedClock, CAPTURE_NOW);
}

async function installFixedWorkerClock(worker) {
  await worker.evaluate(applyFixedClock, CAPTURE_NOW);
}

const SENDERS = [
  {
    name: 'Mailchimp News',
    email: 'news@list-manage.com',
    emailDomain: 'list-manage.com',
    vendor: 'Mailchimp',
    client: 'gmail',
  },
  {
    name: 'HubSpot Sales',
    email: 'sales@hubspot.com',
    emailDomain: 'hubspot.com',
    vendor: 'HubSpot',
    client: 'gmail',
  },
  {
    name: 'SendGrid Updates',
    email: 'updates@sendgrid.net',
    emailDomain: 'sendgrid.net',
    vendor: 'SendGrid',
    client: 'gmail',
  },
  {
    name: 'Marketo Outreach',
    email: 'outreach@marketo.com',
    emailDomain: 'marketo.com',
    vendor: 'Marketo',
    client: 'gmail',
  },
  {
    name: 'Braze Product',
    email: 'product@braze.com',
    emailDomain: 'braze.com',
    vendor: 'Braze',
    client: 'outlook',
  },
  {
    name: 'Customer.io Digest',
    email: 'digest@customer.io',
    emailDomain: 'customer.io',
    vendor: 'Customer.io',
    client: 'outlook',
  },
  {
    name: 'Iterable Weekly',
    email: 'weekly@iterable.com',
    emailDomain: 'iterable.com',
    vendor: 'Iterable',
    client: 'outlook',
  },
  {
    name: 'Klaviyo Store',
    email: 'store@klaviyo.com',
    emailDomain: 'klaviyo.com',
    vendor: 'Klaviyo',
    client: 'outlook',
  },
];

function eventFor(id, timestamp, type, sender) {
  return {
    id,
    timestamp,
    type,
    evidenceKind: type === 'pixel' ? 'known-pixel-endpoint' : 'known-link-redirect',
    confidence: 'confirmed',
    outcome: 'detected',
    delivery: 'direct',
    url: `https://${sender.emailDomain}/track/${id}`,
    domain: sender.emailDomain,
    trackerVendor: sender.vendor,
    client: sender.client,
    tabId: -1,
    tabUrl:
      sender.client === 'gmail' ? 'https://mail.google.com/' : 'https://outlook.live.com/mail/',
    sender: {
      name: sender.name,
      email: sender.email,
      emailDomain: sender.emailDomain,
      vendor: sender.vendor,
    },
  };
}

function buildSeedEvents(now) {
  const events = [];

  // Illustrative fixture: 18 confirmed signals, 4 senders, 6 links. These
  // seeded display rows are not a claim of 18 prevented network requests.
  for (let index = 0; index < 18; index += 1) {
    events.push(
      eventFor(
        `today-${String(index).padStart(2, '0')}`,
        now - index * 4 * 60_000 - 20_000,
        index % 3 === 0 ? 'link' : 'pixel',
        SENDERS[index % 4],
      ),
    );
  }

  // A varied, honest 30-day history for the production Recharts report.
  // Start at day 1 so the popup's 24-hour totals stay exactly as described.
  for (let day = 1; day < 30; day += 1) {
    const count = 2 + ((day * 7) % 6);
    for (let index = 0; index < count; index += 1) {
      const sender = SENDERS[(day + index * 3) % SENDERS.length];
      events.push(
        eventFor(
          `history-${String(day).padStart(2, '0')}-${String(index).padStart(2, '0')}`,
          now - day * DAY_MS - (index + 1) * 43 * 60_000,
          (day + index) % 4 === 0 ? 'link' : 'pixel',
          sender,
        ),
      );
    }
  }

  // Seed the immediately preceding 30-day window as a lower, non-zero
  // baseline so the real comparison KPI communicates an honest percentage.
  for (let day = 30; day < 60; day += 1) {
    const count = 2 + ((day * 5) % 3);
    for (let index = 0; index < count; index += 1) {
      const sender = SENDERS[(day + index * 2) % SENDERS.length];
      events.push(
        eventFor(
          `previous-${String(day).padStart(2, '0')}-${String(index).padStart(2, '0')}`,
          now - day * DAY_MS - (index + 1) * 37 * 60_000,
          (day + index) % 5 === 0 ? 'link' : 'pixel',
          sender,
        ),
      );
    }
  }
  return events;
}

async function configureExtension(worker) {
  await worker.evaluate(
    async ({ captureNow, locale }) => {
      const key = 'mailshade.settings';
      const stored = await chrome.storage.sync.get(key);
      const current = stored[key] ?? {};
      await chrome.storage.sync.set({
        [key]: {
          ...current,
          locale,
          theme: 'light',
          blockLinkTrackers: true,
          showInPageIndicator: true,
          showLinkWarning: true,
          reduceMotion: false,
          clients: {
            ...(current.clients ?? {}),
            gmail: true,
            outlook: false,
            office365: false,
            superhuman: false,
            yahoo: false,
            protonmail: false,
          },
        },
      });
      await chrome.storage.local.set({
        'mailshade.reviewPrompt': { impressions: 0, dismissedPermanently: true },
        'mailshade.license': {
          installedAt: captureNow - 11 * 86_400_000,
          trialEndsAt: captureNow + 3 * 86_400_000,
        },
      });
    },
    { captureNow: CAPTURE_NOW, locale: LOCALE },
  );
}

async function seedCurrentDexieDatabase(page, rows) {
  // Ask the service worker for a report first. Dexie creates its stores and
  // indices here. Dexie v1 maps to IndexedDB version 10, so explicitly opening
  // IndexedDB version 1 causes VersionError. Opening without a version always
  // uses the current database version and is safe across future Dexie upgrades.
  await page.evaluate(async (captureNow) => {
    await chrome.runtime.sendMessage({
      type: 'report:get',
      filter: { from: 0, to: captureNow, bySenderLimit: 10 },
    });
  }, CAPTURE_NOW);

  const openedVersion = await page.evaluate(
    (events) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('MailshadeDB');
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('events')) {
            db.close();
            reject(new Error('MailshadeDB.events is missing'));
            return;
          }
          const version = db.version;
          const transaction = db.transaction('events', 'readwrite');
          const store = transaction.objectStore('events');
          store.clear();
          for (const event of events) store.put(event);
          transaction.oncomplete = () => {
            db.close();
            resolve(version);
          };
          transaction.onerror = () => {
            db.close();
            reject(transaction.error ?? new Error('IndexedDB seed failed'));
          };
        };
      }),
    rows,
  );
  console.log(`  MailshadeDB current IndexedDB version: ${openedVersion}`);
}

async function addMarketingHero(page, { eyebrow, headline, subhead, iconUrl, variant = 'dark' }) {
  await page.evaluate(
    ({ eyebrowText, headlineText, subheadText, icon, colorVariant }) => {
      document.querySelector('[data-store-hero]')?.remove();
      const hero = document.createElement('header');
      hero.dataset.storeHero = '';
      hero.className = `store-hero store-hero--${colorVariant}`;

      const brand = document.createElement('div');
      brand.className = 'store-brand';
      const logo = document.createElement('img');
      logo.src = icon;
      logo.alt = '';
      const name = document.createElement('span');
      name.textContent = 'Mailshade';
      brand.append(logo, name);

      const copy = document.createElement('div');
      copy.className = 'store-copy';
      const eyebrowElement = document.createElement('p');
      eyebrowElement.className = 'store-eyebrow';
      eyebrowElement.textContent = eyebrowText;
      const title = document.createElement('h1');
      title.textContent = headlineText;
      const subtitle = document.createElement('p');
      subtitle.className = 'store-subhead';
      subtitle.textContent = subheadText;
      copy.append(eyebrowElement, title, subtitle);

      hero.append(brand, copy);
      document.body.prepend(hero);
    },
    {
      eyebrowText: eyebrow,
      headlineText: headline,
      subheadText: subhead,
      icon: iconUrl,
      colorVariant: variant,
    },
  );

  await page.addStyleTag({
    content: `
      .store-hero {
        position: absolute;
        inset: 0 0 auto 0;
        z-index: 20;
        height: 176px;
        box-sizing: border-box;
        padding: 26px 54px 22px;
        color: #f8fafc;
        pointer-events: none;
      }
      .store-brand {
        position: absolute;
        left: 54px;
        top: 28px;
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 20px;
        font-weight: 750;
        letter-spacing: -0.02em;
      }
      .store-brand img { width: 34px; height: 34px; border-radius: 9px; }
      .store-copy { margin-left: 255px; max-width: 900px; }
      .store-eyebrow {
        margin: 0 0 5px;
        color: #5eead4;
        font-size: 13px;
        font-weight: 750;
        letter-spacing: .14em;
        text-transform: uppercase;
      }
      .store-copy h1 {
        margin: 0;
        font-size: 40px;
        line-height: 1.05;
        font-weight: 780;
        letter-spacing: -0.035em;
      }
      .store-subhead {
        margin: 8px 0 0;
        max-width: 900px;
        color: #cbd5e1;
        font-size: 17px;
        line-height: 1.35;
      }
      .store-hero--light { color: #0f172a; }
      .store-hero--light .store-subhead { color: #475569; }
      .store-hero--light .store-eyebrow { color: #0f766e; }
    `,
  });
}

async function captureExtensionSurfaces(iconUrl) {
  const disposable = prepareDisposableBuild();
  let context;
  try {
    console.log('• launching a disposable configured extension …');
    context = await chromium.launchPersistentContext(disposable.profileDir, {
      headless: false,
      viewport: { width: WIDTH, height: HEIGHT },
      args: [
        `--disable-extensions-except=${disposable.extensionDir}`,
        `--load-extension=${disposable.extensionDir}`,
        '--headless=new',
        '--no-sandbox',
        '--lang=en-US',
        `--window-size=${WIDTH},${HEIGHT}`,
      ],
    });
    await installFixedPageClock(context);

    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    await installFixedWorkerClock(worker);
    const extensionId = new URL(worker.url()).host;
    console.log(`  extension id: ${extensionId}`);
    console.log(`  capture clock: ${CAPTURE_NOW_ISO}`);
    await configureExtension(worker);
    const workerNow = await worker.evaluate(() => Date.now());
    if (workerNow !== CAPTURE_NOW) {
      fail(`service-worker clock is ${workerNow}; expected ${CAPTURE_NOW}`);
    }

    const seeder = await context.newPage();
    await seeder.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const extensionPageNow = await seeder.evaluate(() => Date.now());
    if (extensionPageNow !== CAPTURE_NOW) {
      fail(`extension-page clock is ${extensionPageNow}; expected ${CAPTURE_NOW}`);
    }
    await seedCurrentDexieDatabase(seeder, buildSeedEvents(CAPTURE_NOW));
    await seeder.close();

    // Keep a real, permitted content runtime active while the extension popup
    // is captured in an inactive tab. No status text or health result is mocked.
    const activeInbox = await context.newPage();
    await activeInbox.route('https://mail.google.com/mail/u/0/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: gmailReadingFixture(iconUrl) }),
    );
    await activeInbox.goto('https://mail.google.com/mail/u/0/#inbox');

    console.log('• capturing popup.png …');
    const popup = await context.newPage();
    await popup.setViewportSize({ width: WIDTH, height: HEIGHT });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await activeInbox.bringToFront();
    await popup.reload();
    await popup.waitForSelector(
      '[data-testid="tab-health"][data-state="ready"], [data-testid="tab-health"][data-state="repaired"]',
      { timeout: 15_000 },
    );
    await popup.waitForSelector('[data-testid="kpi-grid"]', { timeout: 10_000 });
    await verifyCaptureLocale(popup);
    await popup.waitForFunction(() => {
      const values = Array.from(
        document.querySelectorAll('[data-testid="kpi-grid"] [data-testid="kpi-value"]'),
      ).map((node) => node.textContent?.trim());
      return values.join(',') === '18,4,6';
    });
    await addMarketingHero(popup, {
      ...screenshotCopy('popup'),
      iconUrl,
    });
    await popup.addStyleTag({
      content: `
        html, body {
          width: ${WIDTH}px !important;
          height: ${HEIGHT}px !important;
          margin: 0 !important;
          overflow: hidden !important;
        }
        body.popup-root {
          display: block !important;
          max-height: none !important;
          background:
            radial-gradient(760px 460px at 12% 0%, rgba(45, 212, 191, .22), transparent 62%),
            radial-gradient(640px 430px at 96% 22%, rgba(124, 58, 237, .24), transparent 65%),
            linear-gradient(145deg, #07111f 0%, #102033 52%, #0a1725 100%) !important;
        }
        body.popup-root::after {
          content: '';
          position: absolute;
          inset: 165px 34px 26px;
          border: 1px solid rgba(255,255,255,.08);
          border-radius: 28px;
          background: linear-gradient(180deg, rgba(255,255,255,.045), rgba(255,255,255,.015));
        }
        body.popup-root > #root {
          position: absolute;
          z-index: 3;
          left: 50%;
          top: 188px;
          width: 360px !important;
          transform: translateX(-50%) scale(1.07);
          transform-origin: top center;
          overflow: hidden;
          border-radius: 17px;
          background: #fff;
          box-shadow: 0 34px 85px rgba(0,0,0,.48), 0 0 0 1px rgba(255,255,255,.14);
        }
      `,
    });
    await popup.evaluate(
      () => new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve())),
    );
    await popup.locator('#root').evaluate((element) => {
      // Keep the real popup complete even when translated labels wrap.
      const scale = Math.min(1.07, (800 - 188 - 24) / element.offsetHeight);
      element.style.transform = `translateX(-50%) scale(${scale})`;
    });
    const popupGeometry = await popup.evaluate(() => {
      const body = document.body.getBoundingClientRect();
      const rootElement = document.getElementById('root');
      const root = rootElement?.getBoundingClientRect();
      const bodyStyle = globalThis.getComputedStyle(document.body);
      const rootStyle = rootElement ? globalThis.getComputedStyle(rootElement) : null;
      return {
        body: { left: body.left, top: body.top, width: body.width, height: body.height },
        root: root
          ? {
              left: root.left,
              top: root.top,
              right: root.right,
              bottom: root.bottom,
              width: root.width,
              height: root.height,
            }
          : null,
        computed: {
          bodyWidth: bodyStyle.width,
          rootTransform: rootStyle?.transform ?? null,
        },
      };
    });
    const popupBodyIsExact =
      Math.abs(popupGeometry.body.left) < 0.5 &&
      Math.abs(popupGeometry.body.top) < 0.5 &&
      Math.abs(popupGeometry.body.width - WIDTH) < 0.5 &&
      Math.abs(popupGeometry.body.height - HEIGHT) < 0.5;
    const popupRootIsCentred =
      popupGeometry.root !== null &&
      Math.abs((popupGeometry.root.left + popupGeometry.root.right) / 2 - WIDTH / 2) < 0.5;
    const popupRootIsUncropped =
      popupGeometry.root !== null &&
      popupGeometry.root.left >= 0 &&
      popupGeometry.root.top >= 0 &&
      popupGeometry.root.right <= WIDTH &&
      popupGeometry.root.bottom <= HEIGHT;
    if (!popupBodyIsExact || !popupRootIsCentred || !popupRootIsUncropped) {
      fail(`popup marketing geometry is invalid: ${JSON.stringify(popupGeometry)}`);
    }
    const popupUi = await popup.locator('#root').screenshot({ type: 'png' });
    const popupPath = path.join(OUT_DIR, 'popup.png');
    await verifyCaptionGeometry(popup);
    await popup.screenshot({ path: popupPath, type: 'png' });
    verifyPng(popupPath, WIDTH, HEIGHT);
    await popup.close();

    console.log('• capturing report.png …');
    const report = await context.newPage();
    await report.setViewportSize({ width: WIDTH, height: HEIGHT });
    await report.goto(`chrome-extension://${extensionId}/report.html`);
    await report.waitForSelector('[data-testid="filter-bar"]', { timeout: 10_000 });
    await verifyCaptureLocale(report);
    await report.locator('[data-testid="filter-range-30d"]').click();
    await report.waitForSelector('[data-testid="activity-chart"][data-points="30"]', {
      timeout: 10_000,
    });
    await report.waitForSelector('.recharts-area path', { timeout: 10_000 });
    // Recharts animates the Area path with requestAnimationFrame. Keep real
    // monotonic timers running and wait past its default animation duration;
    // freezing performance.now() would make the capture hang.
    await report.waitForTimeout(1_800);
    await addMarketingHero(report, {
      ...screenshotCopy('report'),
      iconUrl,
    });
    await report.addStyleTag({
      content: `
        html, body {
          width: ${WIDTH}px !important;
          height: ${HEIGHT}px !important;
          margin: 0 !important;
          overflow: hidden !important;
        }
        body {
          background:
            radial-gradient(760px 430px at 10% -5%, rgba(45,212,191,.20), transparent 62%),
            radial-gradient(620px 390px at 96% 15%, rgba(124,58,237,.22), transparent 68%),
            #091522 !important;
        }
        body > #root {
          position: absolute;
          z-index: 2;
          left: 32px;
          top: 170px;
          width: 1216px;
          height: 604px;
          box-sizing: border-box;
          overflow: hidden;
          border-radius: 18px;
          background: #fff;
          box-shadow: 0 28px 68px rgba(0,0,0,.38), 0 0 0 1px rgba(255,255,255,.12);
        }
        body > #root > div {
          min-height: 0 !important;
          padding-top: 22px !important;
          padding-bottom: 22px !important;
        }
      `,
    });
    const reportPath = path.join(OUT_DIR, 'report.png');
    await verifyCaptionGeometry(report);
    await report.screenshot({ path: reportPath, type: 'png' });
    verifyPng(reportPath, WIDTH, HEIGHT);
    await report.close();

    console.log('• capturing onboarding.png …');
    const onboarding = await context.newPage();
    await onboarding.setViewportSize({ width: WIDTH, height: HEIGHT });
    await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`);
    await onboarding.waitForSelector('[data-testid="onboarding-step-welcome"]', {
      timeout: 10_000,
    });
    await onboarding.locator('[data-testid="onboarding-cta-get-started"]').click();
    await onboarding.waitForSelector('[data-testid="onboarding-step-clients"]', {
      timeout: 5_000,
    });
    await verifyCaptureLocale(onboarding);
    const clientCheckboxes = onboarding.locator('[data-testid^="onboarding-client-checkbox-"]');
    if ((await clientCheckboxes.count()) !== 6) {
      fail(
        `onboarding client picker rendered ${await clientCheckboxes.count()} clients; expected 6`,
      );
    }
    for (let index = 0; index < 6; index += 1) {
      if (await clientCheckboxes.nth(index).isChecked()) {
        fail('onboarding promo must show opt-in clients unchecked');
      }
    }
    await addMarketingHero(onboarding, {
      ...screenshotCopy('onboarding'),
      iconUrl,
    });
    await onboarding.addStyleTag({
      content: `
        html, body {
          width: ${WIDTH}px !important;
          height: ${HEIGHT}px !important;
          margin: 0 !important;
          overflow: hidden !important;
        }
        body {
          background:
            radial-gradient(700px 440px at 8% 0%, rgba(45,212,191,.20), transparent 62%),
            radial-gradient(620px 390px at 96% 15%, rgba(124,58,237,.22), transparent 68%),
            #091522 !important;
        }
        body > #root {
          position: absolute;
          z-index: 2;
          left: 150px;
          top: 168px;
          width: 980px;
          height: 606px;
          overflow: hidden;
          border-radius: 20px;
          background: #fff;
          box-shadow: 0 28px 68px rgba(0,0,0,.38), 0 0 0 1px rgba(255,255,255,.12);
        }
        [data-testid="onboarding-root"] {
          min-height: 606px !important;
          max-width: 760px !important;
          gap: 22px !important;
          padding: 30px 42px !important;
          box-sizing: border-box;
        }
        [data-testid="onboarding-step-clients"] { gap: 15px !important; }
        [data-testid="onboarding-root"] *,
        [data-testid="onboarding-root"] *::before,
        [data-testid="onboarding-root"] *::after {
          animation: none !important;
          transition: none !important;
          caret-color: transparent !important;
        }
      `,
    });
    await onboarding.evaluate(async () => {
      const activeElement = document.activeElement;
      if (activeElement && 'blur' in activeElement && typeof activeElement.blur === 'function') {
        activeElement.blur();
      }
      await document.fonts.ready;
      await new Promise((resolve) =>
        globalThis.requestAnimationFrame(() =>
          globalThis.requestAnimationFrame(() => resolve(undefined)),
        ),
      );
    });
    const onboardingPath = path.join(OUT_DIR, 'onboarding.png');
    await verifyCaptionGeometry(onboarding);
    await onboarding.locator('[data-testid="onboarding-root"]').evaluate((element) => {
      const scale = Math.min(1, element.parentElement.clientHeight / element.scrollHeight);
      element.style.transform = `scale(${scale})`;
      element.style.transformOrigin = 'top center';
    });
    const clippedOnboarding = await onboarding
      .locator('[data-testid="onboarding-root"]')
      .evaluate((element) => {
        const frame = element.parentElement.getBoundingClientRect();
        return element.getBoundingClientRect().bottom > frame.bottom + 1;
      });
    if (clippedOnboarding) fail(`${LOCALE} onboarding is cropped by its screenshot frame`);
    await onboarding.screenshot({ path: onboardingPath, type: 'png' });
    verifyPng(onboardingPath, WIDTH, HEIGHT);
    await onboarding.close();

    return { popupUiUrl: bufferDataUrl(popupUi) };
  } finally {
    await context?.close();
    fs.rmSync(disposable.tempRoot, { recursive: true, force: true });
  }
}

function gmailReadingFixture(iconUrl) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mailshade — Gmail reading-pane preview</title>
  <style>
    * { box-sizing: border-box; }
    html, body { width: 1280px; height: 800px; margin: 0; overflow: hidden; }
    body {
      color: #f8fafc;
      background:
        radial-gradient(760px 430px at 10% -5%, rgba(45,212,191,.22), transparent 62%),
        radial-gradient(620px 390px at 96% 10%, rgba(124,58,237,.24), transparent 68%),
        #091522;
      font: 14px/1.4 "Google Sans", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .brand { position:absolute; left:54px; top:28px; display:flex; align-items:center; gap:10px;
      font-size:20px; font-weight:750; letter-spacing:-.02em; }
    .brand img { width:34px; height:34px; border-radius:9px; }
    .hero { position:absolute; left:309px; top:24px; }
    .eyebrow { margin:0 0 5px; color:#5eead4; font-size:13px; font-weight:750;
      letter-spacing:.14em; text-transform:uppercase; }
    h1 { margin:0; font-size:40px; line-height:1.05; letter-spacing:-.035em; }
    .sub { margin:8px 0 0; color:#cbd5e1; font-size:17px; }
    .browser-window { position:absolute; left:38px; right:38px; top:170px; height:604px;
      overflow:hidden; border-radius:19px; background:#f6f8fc;
      box-shadow:0 28px 68px rgba(0,0,0,.40), 0 0 0 1px rgba(255,255,255,.12); }
    .chrome { height:42px; display:flex; align-items:center; gap:12px; padding:0 16px;
      color:#64748b; background:#fff; border-bottom:1px solid #e5e7eb; }
    .dots { display:flex; gap:6px; }
    .dots i { width:10px; height:10px; border-radius:50%; display:block; }
    .dots i:nth-child(1){background:#fb7185}.dots i:nth-child(2){background:#fbbf24}.dots i:nth-child(3){background:#34d399}
    .address { flex:1; height:25px; display:flex; align-items:center; padding:0 12px;
      border-radius:8px; background:#f1f5f9; font-size:12px; }
    .gmail-top { height:64px; display:flex; align-items:center; gap:18px; padding:0 20px;
      color:#334155; background:#f6f8fc; border-bottom:1px solid #e6eaf0; }
    .gmail-mark { font-size:21px; font-weight:650; color:#334155; }
    .gmail-mark b { color:#ef4444; }
    .search { width:510px; padding:11px 18px; border-radius:22px; background:#eaf1fb;
      color:#64748b; }
    .avatar { margin-left:auto; width:32px; height:32px; display:grid; place-items:center;
      border-radius:50%; background:#0f766e; color:#fff; font-weight:700; }
    .mail-app { display:grid; grid-template-columns:174px 390px 1fr; height:498px; color:#202124; }
    .sidebar { padding:18px 13px; background:#f6f8fc; border-right:1px solid #e5e7eb; }
    .compose { padding:11px 14px; margin-bottom:16px; border-radius:14px; background:#c2e7ff;
      font-weight:650; }
    .nav { padding:7px 12px; border-radius:9px; margin:2px 0; color:#475569; }
    .nav.active { background:#d3e3fd; color:#1f2937; font-weight:650; }
    .inbox { background:#fff; border-right:1px solid #e5e7eb; }
    .inbox-head { height:45px; display:flex; align-items:center; padding:0 16px; color:#64748b;
      border-bottom:1px solid #e5e7eb; font-size:12px; font-weight:700; text-transform:uppercase; }
    table { width:100%; border-collapse:collapse; }
    tr.zA { height:70px; border-bottom:1px solid #e8eaed; background:#fff; }
    tr.zA.selected { background:#eaf1fb; }
    tr.zA td { padding:9px 13px; vertical-align:top; }
    td.yX.xY { width:155px; font-weight:650; white-space:nowrap; }
    .sender { display:flex; align-items:center; }
    .subject { display:block; margin-top:5px; color:#334155; font-weight:600; }
    .snippet { display:block; color:#64748b; font-size:12px; margin-top:2px; }
    .time { float:right; color:#64748b; font-size:11px; font-weight:500; }
    .reading { padding:18px 22px; background:#fff; overflow:hidden; }
    .message-actions { color:#64748b; font-size:12px; margin-bottom:10px; }
    .message-title { margin:0 0 13px; font-size:21px; font-weight:550; }
    .from { display:flex; align-items:center; gap:10px; margin-bottom:15px; color:#334155; }
    .from-avatar { width:34px; height:34px; display:grid; place-items:center; border-radius:50%;
      background:#7c3aed; color:#fff; font-weight:700; }
    .from small { display:block; color:#64748b; }
    .ii.gt { font-size:14px; color:#334155; }
    .ii.gt p { margin:13px 0; }
    .cta { display:inline-block; margin-top:4px; padding:9px 15px; border-radius:7px;
      color:#fff; background:#7c3aed; font-weight:650; }
  </style>
</head>
<body>
  <div class="brand"><img src="${iconUrl}" alt="" /><span>Mailshade</span></div>
  <div class="hero">
    <p class="eyebrow">Visible protection, inside your inbox</p>
    <h1>See which emails try to track you</h1>
    <p class="sub">A clear eye in the list. A plain-language summary when you open the message.</p>
  </div>
  <section class="browser-window">
    <div class="chrome">
      <span class="dots"><i></i><i></i><i></i></span>
      <div class="address">mail.google.com / inbox</div>
    </div>
    <div class="gmail-top">
      <div class="gmail-mark"><b>M</b> Gmail</div>
      <div class="search">Search mail</div>
      <div class="avatar">D</div>
    </div>
    <div class="mail-app">
      <aside class="sidebar">
        <div class="compose">＋ Compose</div>
        <div class="nav active">Inbox&nbsp;&nbsp; 8</div>
        <div class="nav">Starred</div>
        <div class="nav">Snoozed</div>
        <div class="nav">Sent</div>
        <div class="nav">Drafts</div>
      </aside>
      <section class="inbox">
        <div class="inbox-head">Primary</div>
        <table role="presentation"><tbody>
          <tr class="zA selected" id="row-tracked" data-legacy-message-id="message-tracked">
            <td class="yX xY">
              <span class="sender"><span class="zF" name="Mailchimp News" email="news@list-manage.com">Mailchimp News</span></span>
              <span class="subject">Your privacy guide</span>
              <span class="snippet">A practical checklist for a quieter inbox…</span>
            </td>
            <td><span class="time">9:14</span></td>
          </tr>
          <tr class="zA" data-legacy-message-id="message-clean">
            <td class="yX xY">
              <span class="sender"><span class="zF" name="Product Team" email="hello@example.com">Product Team</span></span>
              <span class="subject">Release notes</span>
              <span class="snippet">What shipped this week…</span>
            </td>
            <td><span class="time">8:42</span></td>
          </tr>
          <tr class="zA" data-legacy-message-id="message-clean-two">
            <td class="yX xY">
              <span class="sender"><span class="zF" name="Maya" email="maya@example.net">Maya</span></span>
              <span class="subject">Lunch on Thursday?</span>
              <span class="snippet">The place near the park looks good…</span>
            </td>
            <td><span class="time">8:18</span></td>
          </tr>
        </tbody></table>
      </section>
      <article class="reading">
        <div class="message-actions">← Inbox &nbsp;&nbsp; Archive &nbsp;&nbsp; Report spam</div>
        <h2 class="message-title">Your privacy guide is ready</h2>
        <div class="from">
          <span class="from-avatar">M</span>
          <span><b>Mailchimp News</b> &lt;news@list-manage.com&gt;<small>to me · 9:14 AM</small></span>
        </div>
        <div class="ii gt" id="opened-message" data-legacy-message-id="message-tracked">
          <p>Hi Danila,</p>
          <p>Here is the guide you requested. We collected a few practical ways to make your inbox calmer and more private.</p>
          <span class="cta">Read the privacy guide</span>
        </div>
      </article>
    </div>
  </section>
</body>
</html>`;
}

const LINK_REAL_URL = 'https://news.example.com/privacy-guide?source=mailshade';
const LINK_TRACKER_URL =
  'https://links.iterable.com/u/click?url=' +
  encodeURIComponent(LINK_REAL_URL) +
  '&_t=store-preview&_m=privacy-guide';
const LINK_FIXTURE_URL = 'https://mail.google.com/mailshade-store-link';

function linkWarningFixture(iconUrl) {
  const safeTrackerUrl = LINK_TRACKER_URL.replaceAll('&', '&amp;');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mailshade — Iterable link-warning preview</title>
  <style>
    * { box-sizing:border-box; }
    html, body { width:1280px; height:800px; margin:0; overflow:hidden; }
    body { color:#f8fafc; background:
      radial-gradient(760px 430px at 10% -5%, rgba(45,212,191,.22), transparent 62%),
      radial-gradient(620px 390px at 96% 10%, rgba(124,58,237,.24), transparent 68%),
      #091522; font:14px/1.45 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
    .brand { position:absolute; left:54px; top:28px; display:flex; align-items:center; gap:10px;
      font-size:20px; font-weight:750; }
    .brand img { width:34px; height:34px; border-radius:9px; }
    .hero { position:absolute; left:309px; top:24px; }
    .eyebrow { margin:0 0 5px; color:#5eead4; font-size:13px; font-weight:750;
      letter-spacing:.14em; text-transform:uppercase; }
    h1 { margin:0; font-size:40px; line-height:1.05; letter-spacing:-.035em; }
    .sub { margin:8px 0 0; color:#cbd5e1; font-size:17px; }
    .browser-window { position:absolute; left:70px; right:70px; top:176px; height:565px;
      overflow:hidden; border-radius:19px; background:#f6f8fc; color:#202124;
      box-shadow:0 28px 68px rgba(0,0,0,.40), 0 0 0 1px rgba(255,255,255,.12); }
    .chrome { height:42px; display:flex; align-items:center; gap:12px; padding:0 16px;
      color:#64748b; background:#fff; border-bottom:1px solid #e5e7eb; }
    .dots { display:flex; gap:6px; }.dots i{width:10px;height:10px;border-radius:50%;display:block}
    .dots i:nth-child(1){background:#fb7185}.dots i:nth-child(2){background:#fbbf24}.dots i:nth-child(3){background:#34d399}
    .address{flex:1;height:25px;display:flex;align-items:center;padding:0 12px;border-radius:8px;background:#f1f5f9;font-size:12px}
    .mail { width:820px; margin:34px auto; padding:25px 34px 34px; border-radius:14px;
      background:#fff; box-shadow:0 8px 30px rgba(15,23,42,.10); }
    .from { color:#64748b; font-size:12px; margin-bottom:10px; }
    .mail h2 { margin:0 0 14px; font-size:22px; }.mail p{color:#475569;line-height:1.6}
    .cta { display:inline-block; margin-top:9px; padding:10px 16px; border-radius:7px;
      color:#fff; background:#7c3aed; font-weight:650; text-decoration:none; }
  </style>
</head>
<body>
  <div class="brand"><img src="${iconUrl}" alt="" /><span>Mailshade</span></div>
  <div class="hero">
    <p class="eyebrow">A choice before the redirect</p>
    <h1>Open the destination, not the tracker</h1>
    <p class="sub">Mailshade unwraps recognized tracker links and lets you decide how to continue.</p>
  </div>
  <section class="browser-window">
    <div class="chrome"><span class="dots"><i></i><i></i><i></i></span><div class="address">mail.google.com / inbox / privacy-guide</div></div>
    <article class="mail">
      <div class="from">Iterable Weekly &lt;weekly@iterable.com&gt; · 9:14 AM</div>
      <h2>Your practical privacy guide</h2>
      <p>We put together a short, useful checklist for reducing noise and making your inbox easier to trust.</p>
      <p>Use the button below to open the guide.</p>
      <a id="tracker-cta" class="cta" href="${safeTrackerUrl}">Read the privacy guide →</a>
    </article>
  </section>
</body>
</html>`;
}

async function setupGmailContentScript(page) {
  const catalog = fs.readFileSync(LOCALE_CATALOG, 'utf8');
  const catalogJson = JSON.parse(catalog);
  const messages = Object.fromEntries(
    Object.entries(catalogJson).map(([key, value]) => {
      let message = value.message;
      for (const [name, placeholder] of Object.entries(value.placeholders ?? {})) {
        message = message.replaceAll(`$${name}$`, placeholder.content);
      }
      return [key, message];
    }),
  );
  await page.route('https://mail.google.com/_locales/**/messages.json', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: catalog }),
  );
  await page.addInitScript(
    ({ messages, locale }) => {
      const listeners = new Set();
      const settings = {
        clients: {
          gmail: true,
          outlook: false,
          office365: false,
          superhuman: false,
          yahoo: false,
          protonmail: false,
        },
        aggressiveness: 'balanced',
        blockLinkTrackers: true,
        showInPageIndicator: true,
        showLinkWarning: true,
        whitelistedSenders: [],
        blockedSenders: [],
        whitelistedDomains: [],
        defaultDateRange: '7d',
        theme: 'light',
        locale,
        reduceMotion: false,
        showToasts: true,
        telemetryEnabled: false,
        shortcuts: { openPopup: 'Alt+M', openReport: 'Alt+Shift+M' },
      };
      globalThis.__MAILSHADE_TEST__ = true;
      globalThis.chrome = {
        i18n: {
          getMessage: (key, substitutions) => {
            if (key === '@@ui_locale') return locale;
            const values = Array.isArray(substitutions)
              ? substitutions
              : substitutions
                ? [substitutions]
                : [];
            let output = messages[key] ?? '';
            values.forEach((value, index) => {
              output = output.replaceAll(`$${index + 1}`, String(value));
            });
            return output.replace(/\$([A-Z0-9_]+)\$/g, () => String(values[0] ?? ''));
          },
          getUILanguage: () => locale.replace('_', '-'),
        },
        runtime: {
          getURL: (resource) =>
            new URL(`/${String(resource).replace(/^\/+/, '')}`, globalThis.location.origin).href,
          sendMessage: (message) => {
            if (message?.type === 'settings:get') return Promise.resolve(settings);
            if (message?.type === 'report:get') return Promise.resolve({ recentActivity: [] });
            return Promise.resolve({});
          },
          onMessage: {
            addListener: (listener) => listeners.add(listener),
            removeListener: (listener) => listeners.delete(listener),
          },
        },
        storage: {
          sync: {
            get: () => Promise.resolve({ 'mailshade.settings': settings }),
            set: () => Promise.resolve(),
          },
          onChanged: { addListener: () => {}, removeListener: () => {} },
        },
      };
    },
    { messages, locale: LOCALE },
  );
  await page.addInitScript({ path: GMAIL_BUNDLE });
}

async function localizeMailFixture(page, surface, iconUrl) {
  await page.evaluate(
    ({ captions, locale }) => {
      document.documentElement.lang = locale.replace('_', '-');
      document.querySelectorAll('body > .brand, body > .hero').forEach((node) => node.remove());
      const replace = (selector, key) => {
        const text = captions[`preview_${key}`]?.message;
        if (!text) throw new Error(`Missing fixture translation: ${key}`);
        document.querySelectorAll(selector).forEach((node) => {
          node.textContent = text;
        });
      };
      for (const [selector, key] of [
        ['.search', 'search'],
        ['.compose', 'compose'],
        ['.nav.active', 'inbox'],
        ['.nav:nth-of-type(3)', 'starred'],
        ['.nav:nth-of-type(4)', 'snoozed'],
        ['.nav:nth-of-type(5)', 'sent'],
        ['.nav:nth-of-type(6)', 'drafts'],
        ['.inbox-head', 'primary'],
        ['.subject, .message-title, .mail h2', 'subject'],
        ['.snippet, .from small, .message-actions', 'sample'],
        ['.cta', 'cta'],
        ['#opened-message > p, .mail > p', 'body'],
      ])
        replace(selector, key);
      const greeting = document.querySelector('#opened-message > p');
      if (greeting) greeting.textContent = captions.preview_hello.message;
    },
    { captions: CAPTIONS, locale: LOCALE },
  );
  await addMarketingHero(page, { ...screenshotCopy(surface), iconUrl });
  await verifyCaptureLocale(page);
  await verifyCaptionGeometry(page);
}

async function captureGmailSurfaces(iconUrl) {
  console.log('• launching Gmail-shaped production-widget captures …');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  try {
    await installFixedPageClock(context);
    console.log('• capturing eye-icons-gmail.png …');
    const eyePage = await context.newPage();
    await eyePage.route('https://mail.google.com/mailshade-store-eye', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: gmailReadingFixture(iconUrl),
      }),
    );
    await setupGmailContentScript(eyePage);
    await eyePage.goto('https://mail.google.com/mailshade-store-eye');
    await eyePage.waitForFunction(() => Boolean(window.__mailshade), undefined, {
      timeout: 5_000,
    });
    await eyePage.evaluate((captureNow) => {
      const api = window.__mailshade;
      const tracked = {
        id: 'store-tracked-pixel',
        timestamp: captureNow,
        type: 'pixel',
        evidenceKind: 'known-pixel-endpoint',
        confidence: 'confirmed',
        outcome: 'detected',
        delivery: 'direct',
        url: 'https://list-manage.com/track/open.php?id=store',
        domain: 'list-manage.com',
        trackerVendor: 'Mailchimp',
        client: 'gmail',
        tabId: -1,
        messageId: 'message-tracked',
        sender: {
          name: 'Mailchimp News',
          email: 'news@list-manage.com',
          emailDomain: 'list-manage.com',
          vendor: 'Mailchimp',
        },
      };
      const link = {
        ...tracked,
        id: 'store-tracked-link',
        type: 'link',
        evidenceKind: 'known-link-redirect',
        url: 'https://links.iterable.com/u/click?url=https%3A%2F%2Fnews.example.com',
        domain: 'links.iterable.com',
        trackerVendor: 'Iterable',
      };
      const row = document.getElementById('row-tracked');
      const opened = document.getElementById('opened-message');
      api.adapter.insertEyeIndicator(row, tracked);
      api.adapter.insertOpenedBanner(opened, [tracked, link]);
    }, CAPTURE_NOW);
    await eyePage.waitForSelector('#row-tracked .mailshade-eye');
    await eyePage.waitForSelector('#opened-message .mailshade-banner');
    const bannerCounts = await eyePage
      .locator('#opened-message .mailshade-banner')
      .evaluate((banner) => [
        banner.dataset.pixelCount,
        banner.dataset.linkCount,
        banner.dataset.suspectedCount,
      ]);
    if (JSON.stringify(bannerCounts) !== JSON.stringify(['1', '1', '0'])) {
      fail(`known-signal screenshot fixture drifted: ${JSON.stringify(bannerCounts)}`);
    }
    if ((await eyePage.locator('.mailshade-eye').count()) !== 1) {
      fail('eye screenshot must distinguish exactly one tracked message');
    }
    await localizeMailFixture(eyePage, 'inbox', iconUrl);
    const gmailUi = await eyePage.locator('.browser-window').screenshot({ type: 'png' });
    const eyePath = path.join(OUT_DIR, 'eye-icons-gmail.png');
    await eyePage.screenshot({ path: eyePath, type: 'png' });
    verifyPng(eyePath, WIDTH, HEIGHT);
    await eyePage.close();

    console.log('• capturing link-warning.png …');
    const linkPage = await context.newPage();
    await linkPage.route(LINK_FIXTURE_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: linkWarningFixture(iconUrl),
      }),
    );
    await linkPage.route('https://links.iterable.com/**', (route) => route.abort('aborted'));
    await setupGmailContentScript(linkPage);
    await linkPage.goto(LINK_FIXTURE_URL);
    await localizeMailFixture(linkPage, 'link', iconUrl);
    await linkPage.waitForFunction(() => Boolean(window.__mailshade), undefined, {
      timeout: 5_000,
    });
    await linkPage.waitForTimeout(250);
    await linkPage.locator('#tracker-cta').click();
    await linkPage.waitForSelector('.mailshade-link-warning', {
      state: 'attached',
      timeout: 4_000,
    });
    const modalValues = await linkPage.evaluate(() => {
      const shadow = document.querySelector('.mailshade-link-warning')?.shadowRoot;
      return {
        original: shadow?.querySelector('.url-value:not(.real)')?.textContent ?? '',
        real: shadow?.querySelector('.url-value.real')?.textContent ?? '',
        vendor: shadow?.querySelector('.vendor')?.textContent ?? '',
      };
    });
    if (
      modalValues.original !== LINK_TRACKER_URL ||
      modalValues.real !== LINK_REAL_URL ||
      modalValues.original === modalValues.real ||
      modalValues.vendor !== 'Iterable'
    ) {
      fail(`Iterable modal did not unwrap correctly: ${JSON.stringify(modalValues)}`);
    }
    const linkPath = path.join(OUT_DIR, 'link-warning.png');
    await linkPage.screenshot({ path: linkPath, type: 'png' });
    verifyPng(linkPath, WIDTH, HEIGHT);
    await linkPage.close();

    return { gmailUiUrl: bufferDataUrl(gmailUi) };
  } finally {
    await context.close();
    await browser.close();
  }
}

function promoSmallHtml(iconUrl, popupUiUrl) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{width:440px;height:280px;margin:0;overflow:hidden}
    body{position:relative;color:#f8fafc;background:
      radial-gradient(260px 210px at 12% 5%,rgba(45,212,191,.30),transparent 65%),
      radial-gradient(250px 220px at 98% 90%,rgba(124,58,237,.35),transparent 68%),
      linear-gradient(145deg,#07111f,#102b3b);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    .brand{position:absolute;left:24px;top:20px;display:flex;align-items:center;gap:9px;font-size:17px;font-weight:750}
    .brand img{width:30px;height:30px;border-radius:8px}
    .copy{position:absolute;left:24px;top:72px;width:225px}
    .eyebrow{margin:0 0 7px;color:#5eead4;font-size:9px;font-weight:800;letter-spacing:.13em;text-transform:uppercase}
    h1{margin:0;font-size:29px;line-height:1.02;letter-spacing:-.04em}
    p{margin:10px 0 0;color:#cbd5e1;font-size:12px;line-height:1.45}
    .ui{position:absolute;left:270px;top:31px;width:170px;height:208px;overflow:hidden;border-radius:12px 0 0 12px;
      background:#fff;box-shadow:0 18px 44px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.16)}
    .ui img{display:block;width:170px;height:auto}
    .line{position:absolute;left:24px;bottom:21px;width:190px;height:3px;border-radius:9px;background:linear-gradient(90deg,#2dd4bf,#a78bfa)}
  </style></head><body>
    <div class="brand"><img src="${iconUrl}" alt=""><span>Mailshade</span></div>
    <div class="copy"><div class="eyebrow">Email privacy, made visible</div><h1>Know who tried to track you</h1>
      <p>Clear inbox indicators, link choices, and local activity reports.</p></div>
    <div class="ui"><img src="${popupUiUrl}" alt=""></div><div class="line"></div>
  </body></html>`;
}

function promoMarqueeHtml(iconUrl, popupUiUrl, gmailUiUrl) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{width:1400px;height:560px;margin:0;overflow:hidden}
    body{position:relative;color:#f8fafc;background:
      radial-gradient(720px 500px at 5% 0%,rgba(45,212,191,.25),transparent 65%),
      radial-gradient(640px 520px at 96% 88%,rgba(124,58,237,.32),transparent 70%),
      linear-gradient(145deg,#07111f 0%,#102033 58%,#0a1725 100%);
      font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    .brand{position:absolute;left:72px;top:54px;display:flex;align-items:center;gap:15px;font-size:28px;font-weight:770;letter-spacing:-.025em}
    .brand img{width:48px;height:48px;border-radius:13px}
    .copy{position:absolute;left:72px;top:154px;width:610px}
    .eyebrow{margin:0 0 14px;color:#5eead4;font-size:14px;font-weight:800;letter-spacing:.15em;text-transform:uppercase}
    h1{margin:0;font-size:61px;line-height:.99;letter-spacing:-.045em}
    .sub{margin:22px 0 0;width:570px;color:#cbd5e1;font-size:20px;line-height:1.42}
    .clients{display:flex;flex-wrap:wrap;gap:8px;margin-top:24px;width:590px}
    .clients span{padding:7px 11px;border:1px solid rgba(255,255,255,.13);border-radius:999px;
      background:rgba(255,255,255,.06);color:#e2e8f0;font-size:12px;font-weight:650}
    .gmail{position:absolute;left:742px;top:96px;width:600px;height:398px;overflow:hidden;border-radius:20px;
      transform:rotate(-1.5deg);background:#fff;box-shadow:0 28px 74px rgba(0,0,0,.44),0 0 0 1px rgba(255,255,255,.13)}
    .gmail img{width:780px;height:auto;transform:translate(-38px,-2px)}
    .popup{position:absolute;right:66px;top:35px;width:292px;height:350px;overflow:hidden;border-radius:18px;
      background:#fff;box-shadow:0 32px 75px rgba(0,0,0,.52),0 0 0 1px rgba(255,255,255,.18)}
    .popup img{display:block;width:292px;height:auto}
    .spark{position:absolute;right:376px;top:74px;width:92px;height:6px;border-radius:99px;background:linear-gradient(90deg,#2dd4bf,#a78bfa)}
  </style></head><body>
    <div class="brand"><img src="${iconUrl}" alt=""><span>Mailshade</span></div>
    <section class="copy"><div class="eyebrow">Email privacy, with clear choices</div>
      <h1>See trackers.<br>Stay in control.</h1>
      <p class="sub">Mailshade marks messages with detected tracking attempts, unwraps recognized tracker links, and works only in the webmail clients you enable.</p>
      <div class="clients"><span>Gmail</span><span>Outlook</span><span>Microsoft 365</span><span>Superhuman</span><span>Yahoo</span><span>Proton Mail</span></div>
    </section>
    <div class="gmail"><img src="${gmailUiUrl}" alt=""></div>
    <div class="spark"></div>
    <div class="popup"><img src="${popupUiUrl}" alt=""></div>
  </body></html>`;
}

async function capturePromoAssets(iconUrl, popupUiUrl, gmailUiUrl) {
  console.log('• generating promotional images from the captured real UI …');
  const browser = await chromium.launch({ headless: true });
  try {
    const small = await browser.newPage({ viewport: { width: 440, height: 280 } });
    await small.setContent(promoSmallHtml(iconUrl, popupUiUrl), { waitUntil: 'load' });
    const smallPath = path.join(STORE_DIR, 'promo-small.png');
    await small.screenshot({ path: smallPath, type: 'png' });
    verifyPng(smallPath, 440, 280);
    await small.close();

    const marquee = await browser.newPage({ viewport: { width: 1400, height: 560 } });
    await marquee.setContent(promoMarqueeHtml(iconUrl, popupUiUrl, gmailUiUrl), {
      waitUntil: 'load',
    });
    const marqueePath = path.join(STORE_DIR, 'promo-marquee.png');
    await marquee.screenshot({ path: marqueePath, type: 'png' });
    verifyPng(marqueePath, 1400, 560);
    await marquee.close();
  } finally {
    await browser.close();
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const required of [BUILD, GMAIL_BUNDLE, EN_CATALOG, ICON]) {
    if (!fs.existsSync(required)) fail(`required build artifact missing: ${required}`);
  }

  const iconUrl = dataUrl(ICON, 'image/svg+xml');
  console.log(`capture-store-screenshots → ${path.relative(ROOT, OUT_DIR)}`);
  const extensionAssets = await captureExtensionSurfaces(iconUrl);
  const gmailAssets = await captureGmailSurfaces(iconUrl);
  if (!localeArgument) {
    await capturePromoAssets(iconUrl, extensionAssets.popupUiUrl, gmailAssets.gmailUiUrl);
  }
  console.log('Chrome Web Store visual pack captured and verified.');
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exit(1);
});
