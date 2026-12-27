#!/usr/bin/env node
/* global fetch, chrome */
/**
 * Automated Polar sandbox paid round-trip for Mailshade billing.
 *
 * Creates real Polar sandbox checkouts through the Mailshade billing proxy,
 * pays them with Stripe's test card, verifies /billing/activate +
 * /billing/portal, then refunds/cancels and waits for the license to stop
 * granting Pro. It prints only sanitized status; checkout URLs, license keys,
 * tokens, and raw Polar bodies stay out of stdout.
 *
 * Usage:
 *   pnpm polar:sandbox-roundtrip -- --help
 *   MAILSHADE_POLAR_ENV=test pnpm polar:sandbox-roundtrip -- --execute --plans=founders,annual
 */

import crypto, { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ROOT_ENV_URL = new URL('../../.env.local', import.meta.url);
const DEFAULT_POLAR_TEST_API_BASE = 'https://sandbox-api.polar.sh/v1';
const DEFAULT_SUCCESS_URL = 'https://mailshade.org/upgrade-success/';
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_PLANS = ['founders', 'lifetime', 'annual', 'monthly'];
const VALID_PLANS = new Set(DEFAULT_PLANS);
const SUBSCRIPTION_PLANS = new Set(['annual', 'monthly']);
const JSON_CONTENT = 'application/json';
const BUILD_DIR = fileURLToPath(new URL('../../.output/chrome-mv3', import.meta.url));

const PRODUCT_ENV_KEYS = {
  founders: ['POLAR_TEST_PRODUCT_FOUNDERS_ID', 'POLAR_TEST_PRODUCT_FOUNDER_ID'],
  lifetime: ['POLAR_TEST_PRODUCT_LIFETIME_ID'],
  annual: ['POLAR_TEST_PRODUCT_ANNUAL_ID'],
  monthly: ['POLAR_TEST_PRODUCT_MONTHLY_ID'],
};

const CARD = {
  number: '4242424242424242',
  expiry: '12 / 34',
  cvc: '123',
  postal: '10001',
};

function usage() {
  return `
Mailshade Polar sandbox paid round-trip

Runs sandbox purchase -> activate -> portal -> refund/cancel -> revoke.
Requires --execute because it creates real Polar sandbox objects.

Usage:
  MAILSHADE_POLAR_ENV=test pnpm polar:sandbox-roundtrip -- --execute --plans=founders,lifetime,annual,monthly

Options:
  --execute                  Run the side-effecting sandbox flow.
  --plans=a,b                Plans: founders,lifetime,annual,monthly.
                             Default: ${DEFAULT_PLANS.join(',')}
  --auth-base=URL            Existing Mailshade auth backend. If omitted,
                             this script starts apps/webhook locally with
                             POLAR_TEST_* values copied into POLAR_* vars.
  --success-url=URL          Checkout success URL. Default: ${DEFAULT_SUCCESS_URL}
  --headless                 Run the checkout browser headless.
  --browser=chrome|chromium  Browser channel. Default: chrome, with fallback.
  --timeout-ms=N             Per-step polling timeout. Default: ${DEFAULT_TIMEOUT_MS}
  --email-prefix=VALUE       Sandbox customer email prefix. Default: qa+mailshade
  --clean-profile            Also test a fresh extension profile: expired trial,
                             restore copy, manual license activation, and
                             Manage purchase.
  --keep-open-on-fail        Leave the checkout browser open after payment failure.
  --help                     Show this help.
`.trim();
}

function parseArgs(argv) {
  const opts = {
    authBase: '',
    browser: 'chrome',
    emailPrefix: 'qa+mailshade',
    execute: false,
    headless: false,
    cleanProfile: false,
    keepOpenOnFail: false,
    plans: DEFAULT_PLANS,
    successUrl: DEFAULT_SUCCESS_URL,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (const arg of argv) {
    if (arg === '--') {
      continue;
    } else if (arg === '--execute') {
      opts.execute = true;
    } else if (arg === '--headless') {
      opts.headless = true;
    } else if (arg === '--clean-profile') {
      opts.cleanProfile = true;
    } else if (arg === '--keep-open-on-fail') {
      opts.keepOpenOnFail = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg.startsWith('--plans=')) {
      opts.plans = arg
        .slice('--plans='.length)
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--auth-base=')) {
      opts.authBase = arg.slice('--auth-base='.length).replace(/\/+$/, '');
    } else if (arg.startsWith('--success-url=')) {
      opts.successUrl = arg.slice('--success-url='.length).trim();
    } else if (arg.startsWith('--browser=')) {
      opts.browser = arg.slice('--browser='.length).trim();
    } else if (arg.startsWith('--timeout-ms=')) {
      opts.timeoutMs = Number(arg.slice('--timeout-ms='.length));
    } else if (arg.startsWith('--email-prefix=')) {
      opts.emailPrefix = arg.slice('--email-prefix='.length).trim();
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 30_000) {
    throw new Error('--timeout-ms must be a number >= 30000');
  }
  if (opts.browser !== 'chrome' && opts.browser !== 'chromium') {
    throw new Error('--browser must be chrome or chromium');
  }
  if (opts.plans.length === 0) {
    throw new Error('--plans must include at least one plan');
  }
  for (const plan of opts.plans) {
    if (!VALID_PLANS.has(plan)) {
      throw new Error(`Unsupported plan in --plans: ${plan}`);
    }
  }
  if (!/^https?:\/\//.test(opts.successUrl)) {
    throw new Error('--success-url must be an http(s) URL');
  }
  if (opts.cleanProfile && !existsSync(`${BUILD_DIR}/manifest.json`)) {
    throw new Error('Extension build is missing. Run pnpm build before --clean-profile.');
  }

  return opts;
}

function loadEnv() {
  const out = {};
  try {
    const text = readFileSync(ROOT_ENV_URL, 'utf8');
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (!match || line.startsWith('#')) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      out[match[1]] = value;
    }
  } catch {
    // process.env may still contain everything needed.
  }
  return { ...out, ...process.env };
}

function firstEnv(env, keys) {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

function productIdForPlan(env, plan) {
  return firstEnv(env, PRODUCT_ENV_KEYS[plan]);
}

function validateEnv(env, opts) {
  const mode = env.MAILSHADE_POLAR_ENV || env.POLAR_BILLING_ENV || '';
  if (mode !== 'test') {
    throw new Error('Refusing to run: set MAILSHADE_POLAR_ENV=test or POLAR_BILLING_ENV=test.');
  }
  for (const key of [
    'POLAR_TEST_ACCESS_TOKEN',
    'POLAR_TEST_ORG_ID',
    'POLAR_TEST_BENEFIT_LICENSE_KEYS_ID',
    'POLAR_TEST_WEBHOOK_SECRET',
  ]) {
    if (!env[key]) throw new Error(`${key} is required.`);
  }
  for (const plan of opts.plans) {
    if (!productIdForPlan(env, plan)) {
      throw new Error(`Missing sandbox product id for plan "${plan}".`);
    }
  }
}

function sanitizeError(err) {
  const message = err && typeof err.message === 'string' ? err.message : String(err);
  return message
    .replace(/MS-[A-Za-z0-9_-]+/g, 'MS-[redacted]')
    .replace(/polar_[A-Za-z0-9_-]+/g, 'polar_[redacted]')
    .replace(/https:\/\/sandbox\.polar\.sh\/[^\s)]+/g, 'https://sandbox.polar.sh/[redacted]')
    .replace(/https:\/\/buy\.polar\.sh\/[^\s)]+/g, 'https://buy.polar.sh/[redacted]');
}

function nowStamp() {
  return new Date()
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(0, 14);
}

function makeActivationToken() {
  return randomBytes(36).toString('base64url');
}

function makeEmail(prefix, plan) {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9+._-]/g, '') || 'qa+mailshade';
  return `${safePrefix}-${nowStamp()}-${plan}-${randomBytes(3).toString('hex')}@mailshade.org`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, init = {}) {
  let res;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Accept: JSON_CONTENT,
        ...(init.body ? { 'Content-Type': JSON_CONTENT } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    return { ok: false, status: 0, data: { error: 'network_error' } };
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

function polarApiRoot(env) {
  const raw = (env.POLAR_TEST_API_BASE || DEFAULT_POLAR_TEST_API_BASE).replace(/\/+$/, '');
  return raw.endsWith('/v1') ? raw.slice(0, -3) : raw;
}

async function polarFetch(env, method, path, body = undefined) {
  return fetchJson(`${polarApiRoot(env)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.POLAR_TEST_ACCESS_TOKEN}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function pickArray(data) {
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.result?.items)) return data.result.items;
  if (Array.isArray(data)) return data;
  return [];
}

function nestedId(value) {
  if (!value || typeof value !== 'object') return '';
  return typeof value.id === 'string' ? value.id : '';
}

function pickOrderId(...values) {
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const id =
      value.order_id ||
      value.orderId ||
      nestedId(value.order) ||
      nestedId(value.latest_order) ||
      nestedId(value.last_order);
    if (typeof id === 'string' && id) return id;
    if (typeof value.id === 'string' && /^ord_/.test(value.id)) return value.id;
  }
  return '';
}

function pickSubscriptionId(...values) {
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const id =
      value.subscription_id ||
      value.subscriptionId ||
      nestedId(value.subscription) ||
      nestedId(value.current_subscription);
    if (typeof id === 'string' && id) return id;
    if (typeof value.id === 'string' && /^sub_/.test(value.id)) return value.id;
  }
  return '';
}

function pickAmountMinor(...values) {
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    for (const key of [
      'amount',
      'total_amount',
      'subtotal_amount',
      'net_amount',
      'price_amount',
      'subscription_amount',
    ]) {
      if (typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] > 0) {
        return Math.round(value[key]);
      }
    }
  }
  return undefined;
}

function checkoutStatus(data) {
  const status = typeof data?.status === 'string' ? data.status : '';
  const paid = data?.paid === true || data?.is_paid === true;
  if (status === 'succeeded' || status === 'paid' || paid) return 'succeeded';
  return status || 'unknown';
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startLocalBilling(env, opts) {
  if (opts.authBase) {
    return {
      baseUrl: opts.authBase,
      local: false,
      dataDir: '',
      async close() {},
    };
  }

  const port = await freePort();
  const dataDir = mkdtempSync(`${tmpdir()}/mailshade-polar-sandbox-data-`);
  const childEnv = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    FOUNDER_LIMIT: env.FOUNDER_LIMIT || '1000',
    POLAR_API_BASE: env.POLAR_TEST_API_BASE || DEFAULT_POLAR_TEST_API_BASE,
    POLAR_ACCESS_TOKEN: env.POLAR_TEST_ACCESS_TOKEN,
    POLAR_ORG_ID: env.POLAR_TEST_ORG_ID,
    POLAR_BENEFIT_LICENSE_KEYS_ID: env.POLAR_TEST_BENEFIT_LICENSE_KEYS_ID,
    POLAR_WEBHOOK_SECRET: env.POLAR_TEST_WEBHOOK_SECRET,
    POLAR_PRODUCT_FOUNDERS_ID: productIdForPlan(env, 'founders'),
    POLAR_PRODUCT_LIFETIME_ID: productIdForPlan(env, 'lifetime'),
    POLAR_PRODUCT_ANNUAL_ID: productIdForPlan(env, 'annual'),
    POLAR_PRODUCT_MONTHLY_ID: productIdForPlan(env, 'monthly'),
    POLAR_CHECKOUT_SUCCESS_URL: opts.successUrl,
    POLAR_PUBLIC_PORTAL_URL: env.POLAR_TEST_PUBLIC_PORTAL_URL || 'https://sandbox.polar.sh/',
  };
  const child = spawn('pnpm', ['--dir', 'apps/webhook', 'exec', 'tsx', 'src/server.ts'], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logLines = [];
  const remember = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      logLines.push(line.replace(/polar_[A-Za-z0-9_-]+/g, 'polar_[redacted]'));
      if (logLines.length > 20) logLines.shift();
    }
  };
  child.stdout.on('data', remember);
  child.stderr.on('data', remember);

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Local billing server exited early: ${logLines.join(' | ')}`);
    }
    const health = await fetchJson(`${baseUrl}/healthz`);
    if (health.ok) {
      return {
        baseUrl,
        dataDir,
        local: true,
        async close() {
          child.kill('SIGTERM');
          await sleep(500);
          if (child.exitCode === null) child.kill('SIGKILL');
          rmSync(dataDir, { recursive: true, force: true });
        },
      };
    }
    await sleep(400);
  }
  child.kill('SIGKILL');
  rmSync(dataDir, { recursive: true, force: true });
  throw new Error(`Local billing server did not become healthy: ${logLines.join(' | ')}`);
}

async function createCheckout(authBase, plan, activationToken) {
  const res = await fetchJson(`${authBase}/billing/checkout`, {
    method: 'POST',
    body: JSON.stringify({
      plan,
      activationToken,
    }),
  });
  if (!res.ok || !res.data?.ok || typeof res.data?.url !== 'string') {
    throw new Error(`Checkout proxy failed for ${plan} (${res.status}).`);
  }
  return {
    checkoutId: typeof res.data.checkoutId === 'string' ? res.data.checkoutId : '',
    url: res.data.url,
  };
}

async function launchBrowser(opts) {
  if (opts.browser === 'chrome') {
    try {
      return await chromium.launch({ channel: 'chrome', headless: opts.headless });
    } catch {
      return chromium.launch({ headless: opts.headless });
    }
  }
  return chromium.launch({ headless: opts.headless });
}

async function launchPersistentExtensionContext(userDataDir, opts) {
  const launchOpts = {
    // Keep the extension profile headed even when the payment browser is
    // headless; MV3 service workers in persistent extension profiles are
    // less deterministic under headless Chrome on macOS.
    headless: false,
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  };
  if (opts.browser === 'chrome') {
    try {
      return await chromium.launchPersistentContext(userDataDir, {
        ...launchOpts,
        channel: 'chrome',
      });
    } catch {
      return chromium.launchPersistentContext(userDataDir, launchOpts);
    }
  }
  return chromium.launchPersistentContext(userDataDir, launchOpts);
}

async function waitForServiceWorker(ctx) {
  let [sw] = ctx.serviceWorkers();
  if (!sw) {
    sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  return sw;
}

async function waitForExtensionPage(ctx, pattern, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = ctx.pages().find((page) => pattern.test(page.url()));
    if (found) return found;
    await sleep(100);
  }
  return null;
}

async function fillLocator(locator, value) {
  if ((await locator.count()) === 0) return false;
  const first = locator.first();
  try {
    if (!(await first.isVisible({ timeout: 800 }))) return false;
    await first.fill(value, { timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

async function fillByLabel(page, labels, value) {
  for (const label of labels) {
    if (await fillLocator(page.getByLabel(new RegExp(label, 'i')), value)) return true;
  }
  return false;
}

async function fillByPlaceholder(page, placeholders, value) {
  for (const placeholder of placeholders) {
    if (await fillLocator(page.getByPlaceholder(new RegExp(placeholder, 'i')), value)) return true;
  }
  return false;
}

async function fillIfPresent(page, labels, placeholders, value) {
  return (
    (await fillByLabel(page, labels, value)) || (await fillByPlaceholder(page, placeholders, value))
  );
}

async function fillByCss(page, selectors, value) {
  for (const selector of selectors) {
    if (await fillLocator(page.locator(selector), value)) return true;
  }
  return false;
}

async function selectStateIfPresent(page) {
  const chooseStateOption = async () => {
    for (const option of [/New York/i, /\bNY\b/i]) {
      try {
        await page.getByRole('option', { name: option }).first().click({ timeout: 1800 });
        return true;
      } catch {
        // Try the next option shape.
      }
    }
    return false;
  };

  for (const label of [/state/i, /province/i, /region/i]) {
    const field = page.getByLabel(label);
    if ((await field.count()) === 0) continue;
    try {
      if (!(await field.first().isVisible({ timeout: 800 }))) continue;
      await field.first().selectOption({ label: 'New York' }, { timeout: 1500 });
      return true;
    } catch {
      try {
        await field.first().selectOption({ value: 'NY' }, { timeout: 1500 });
        return true;
      } catch {
        try {
          await field.first().click({ timeout: 1500 });
          if (await chooseStateOption()) return true;
        } catch {
          // Keep looking.
        }
      }
    }
  }

  for (const locator of [
    page.getByRole('combobox', { name: /state|province|region/i }),
    page.getByRole('combobox').filter({ hasText: /^state$/i }),
    page.locator('button[role="combobox"]').filter({ hasText: /^state$/i }),
  ]) {
    if ((await locator.count()) === 0) continue;
    try {
      const first = locator.first();
      if (!(await first.isVisible({ timeout: 800 }))) continue;
      await first.click({ timeout: 1500 });
      if (await chooseStateOption()) return true;
    } catch {
      // Try the next state field shape.
    }
  }

  return false;
}

async function selectCountryIfPresent(page) {
  const chooseCountryOption = async () => {
    for (const option of [/United States/i, /United States of America/i, /\bUS\b/i]) {
      try {
        await page.getByRole('option', { name: option }).first().click({ timeout: 1800 });
        return true;
      } catch {
        // Try the next option shape.
      }
    }
    return false;
  };

  for (const label of [/country/i]) {
    const field = page.getByLabel(label);
    if ((await field.count()) === 0) continue;
    try {
      if (!(await field.first().isVisible({ timeout: 800 }))) continue;
      await field.first().selectOption({ label: 'United States' }, { timeout: 1500 });
      return true;
    } catch {
      try {
        await field.first().selectOption({ value: 'US' }, { timeout: 1500 });
        return true;
      } catch {
        try {
          await field.first().click({ timeout: 1500 });
          if (await chooseCountryOption()) return true;
        } catch {
          // Keep looking.
        }
      }
    }
  }

  for (const locator of [
    page.getByRole('combobox', { name: /country/i }),
    page.getByRole('combobox').filter({ hasText: /^country$/i }),
    page.locator('button[role="combobox"]').filter({ hasText: /^country$/i }),
  ]) {
    if ((await locator.count()) === 0) continue;
    try {
      const first = locator.first();
      if (!(await first.isVisible({ timeout: 800 }))) continue;
      await first.click({ timeout: 1500 });
      if (await chooseCountryOption()) return true;
    } catch {
      // Try the next country field shape.
    }
  }

  return false;
}

async function fillBillingAddressIfPresent(page) {
  await selectCountryIfPresent(page);
  await page.waitForTimeout(1500);
  await fillByCss(
    page,
    [
      'input[placeholder*="Street" i]',
      'input[placeholder*="Address" i]',
      'input[name*="address" i]',
    ],
    '123 Test St',
  );
  await fillByCss(
    page,
    ['input[placeholder*="City" i]', 'input[name*="city" i]'],
    'New York',
  );
  await selectStateIfPresent(page);
  await fillByCss(
    page,
    [
      'input[placeholder*="ZIP" i]',
      'input[placeholder*="Postal" i]',
      'input[name*="postal" i]',
      'input[name*="zip" i]',
    ],
    CARD.postal,
  );
}

async function fillFrameInput(page, selectors, value) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      for (const selector of selectors) {
        const locator = frame.locator(selector);
        try {
          if ((await locator.count()) === 0) continue;
          const first = locator.first();
          if (!(await first.isVisible({ timeout: 300 }))) continue;
          await first.fill(value, { timeout: 1500 });
          return true;
        } catch {
          // Try the next selector/frame.
        }
      }
    }
    await sleep(300);
  }
  return false;
}

async function fillStripeCard(page) {
  const numberOk = await fillFrameInput(
    page,
    [
      'input[name="number"]',
      'input[name="cardnumber"]',
      'input[autocomplete="cc-number"]',
      'input[placeholder*="Card number" i]',
      'input[aria-label*="Card number" i]',
    ],
    CARD.number,
  );
  const expiryOk = await fillFrameInput(
    page,
    [
      'input[name="expiry"]',
      'input[name="exp-date"]',
      'input[autocomplete="cc-exp"]',
      'input[placeholder*="MM" i]',
      'input[aria-label*="expiration" i]',
      'input[aria-label*="expiry" i]',
    ],
    CARD.expiry,
  );
  const cvcOk = await fillFrameInput(
    page,
    [
      'input[name="cvc"]',
      'input[name="securityCode"]',
      'input[autocomplete="cc-csc"]',
      'input[placeholder*="CVC" i]',
      'input[aria-label*="security" i]',
      'input[aria-label*="CVC" i]',
    ],
    CARD.cvc,
  );
  await fillFrameInput(
    page,
    [
      'input[name="postal"]',
      'input[name="postalCode"]',
      'input[autocomplete="postal-code"]',
      'input[placeholder*="ZIP" i]',
      'input[placeholder*="Postal" i]',
    ],
    CARD.postal,
  );
  if (!numberOk || !expiryOk || !cvcOk) {
    throw new Error('Could not fill Stripe card fields.');
  }
}

async function clickSubmit(page, plan) {
  const labels = SUBSCRIPTION_PLANS.has(plan)
    ? [/subscribe now/i, /start subscription/i, /pay/i, /buy/i, /complete/i]
    : [/pay now/i, /buy now/i, /complete/i, /purchase/i, /subscribe now/i];
  for (const label of labels) {
    const button = page.getByRole('button', { name: label });
    if ((await button.count()) === 0) continue;
    try {
      await button.first().scrollIntoViewIfNeeded({ timeout: 1500 });
      await button.first().click({ timeout: 3000 });
      return true;
    } catch {
      // Try the next button.
    }
  }
  const submit = page.locator('button[type="submit"], input[type="submit"]');
  if ((await submit.count()) > 0) {
    await submit.first().scrollIntoViewIfNeeded({ timeout: 1500 });
    await submit.first().click({ timeout: 3000 });
    return true;
  }
  await page.keyboard.press('Enter');
  return true;
}

async function pollCheckout(env, checkoutId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    const res = await polarFetch(env, 'GET', `/v1/checkouts/${encodeURIComponent(checkoutId)}`);
    if (res.ok) {
      latest = res.data;
      if (checkoutStatus(res.data) === 'succeeded') return res.data;
    }
    await sleep(2500);
  }
  return latest;
}

async function fillCheckoutPage(page, email) {
  await fillIfPresent(page, ['email'], ['email'], email);
  await fillIfPresent(
    page,
    ['full name', 'name', 'cardholder'],
    ['full name', 'name on card', 'cardholder'],
    'Mailshade Sandbox QA',
  );
  await fillBillingAddressIfPresent(page);
  await fillIfPresent(
    page,
    ['address line 1', 'address', 'street'],
    ['address line 1', 'address', 'street'],
    '123 Test St',
  );
  await fillIfPresent(page, ['city'], ['city'], 'New York');
  await selectStateIfPresent(page);
  await fillIfPresent(page, ['zip', 'postal'], ['zip', 'postal'], CARD.postal);
  await fillStripeCard(page);
  await fillBillingAddressIfPresent(page);
}

async function payCheckout(env, opts, plan, checkoutUrl, checkoutId, email) {
  let browser = null;
  let page = null;
  let screenshotPath = '';
  try {
    browser = await launchBrowser(opts);
    const context = await browser.newContext();
    page = await context.newPage();
    await page.goto(checkoutUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForLoadState('networkidle', { timeout: 45_000 }).catch(() => {});
    await page.waitForTimeout(2000);
    await fillCheckoutPage(page, email);
    await page.waitForTimeout(3500);

    let paidCheckout = null;
    for (let attempt = 1; attempt <= 3 && !paidCheckout; attempt += 1) {
      await clickSubmit(page, plan);
      const checkout = await pollCheckout(env, checkoutId, attempt === 1 ? 25_000 : 35_000);
      if (checkoutStatus(checkout) === 'succeeded') paidCheckout = checkout;
      if (!paidCheckout) {
        await page.keyboard.press('Enter').catch(() => {});
        await page.waitForTimeout(2500);
      }
    }

    if (!paidCheckout) {
      screenshotPath = `/tmp/mailshade-${plan}-checkout-timeout-${Date.now()}.png`;
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
      throw new Error(`Checkout payment did not complete. Screenshot: ${screenshotPath}`);
    }

    return paidCheckout;
  } finally {
    if (browser && (!opts.keepOpenOnFail || !screenshotPath)) {
      await browser.close().catch(() => {});
    }
  }
}

async function pollActivation(authBase, checkoutId, activationToken, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latestError = 'pending';
  while (Date.now() < deadline) {
    const res = await fetchJson(`${authBase}/billing/activate`, {
      method: 'POST',
      body: JSON.stringify({
        checkoutId,
        activationToken,
      }),
    });
    if (res.ok && res.data?.ok && typeof res.data.key === 'string') {
      return {
        licenseKey: res.data.key,
        productId: typeof res.data.productId === 'string' ? res.data.productId : '',
        expiresAt: res.data.expiresAt ?? undefined,
      };
    }
    latestError = String(res.data?.reason || res.data?.error || res.status);
    await sleep(3000);
  }
  throw new Error(`Activation did not return a license (${latestError}).`);
}

async function verifyPortal(authBase, licenseKey) {
  const res = await fetchJson(`${authBase}/billing/portal`, {
    method: 'POST',
    body: JSON.stringify({ licenseKey }),
  });
  if (!res.ok || !res.data?.ok || typeof res.data?.portalUrl !== 'string') {
    throw new Error(`Portal did not open for active license (${res.status}).`);
  }
  return true;
}

async function configureSandboxExtensionServiceWorker(ctx, env, authBase) {
  const sw = await waitForServiceWorker(ctx);
  await sw.evaluate(
    ({ polarApiBase, polarOrgId, billingApiBase }) => {
      globalThis.__MAILSHADE_POLAR_API_BASE_URL__ = polarApiBase;
      globalThis.__MAILSHADE_POLAR_ORG_ID__ = polarOrgId;
      globalThis.__MAILSHADE_BILLING_API_BASE_URL__ = billingApiBase;
    },
    {
      polarApiBase: env.POLAR_TEST_API_BASE || DEFAULT_POLAR_TEST_API_BASE,
      polarOrgId: env.POLAR_TEST_ORG_ID,
      billingApiBase: authBase,
    },
  );
  return sw;
}

async function seedExpiredFreeProfileFromPage(page) {
  await page.evaluate(async () => {
    const expiredAt = Date.now() - 15 * 24 * 60 * 60 * 1000;
    await chrome.storage.local.set({
      'mailshade.license': {
        installedAt: expiredAt,
        trialEndsAt: expiredAt - 1000,
        trialMinDaysSeen: 0,
      },
    });
    await chrome.storage.local.remove('mailshade.pendingCheckoutActivation');
  });
}

async function readProfileLicenseStateFromPage(page) {
  return page.evaluate(async () => {
    const data = await chrome.storage.local.get('mailshade.license');
    const license = data['mailshade.license'] || {};
    return {
      hasLicenseKey:
        typeof license.licenseKey === 'string' && license.licenseKey.trim().length > 0,
      revoked: license.licenseRevoked === true,
      isLifetime: license.licenseIsLifetime === true,
      expiresAt:
        typeof license.licenseExpiresAt === 'number' || license.licenseExpiresAt === null
          ? license.licenseExpiresAt
          : undefined,
    };
  });
}

async function exerciseCleanProfile(env, opts, authBase, plan, licenseKey) {
  const userDataDir = mkdtempSync(`${tmpdir()}/mailshade-clean-profile-${plan}-`);
  let ctx = null;
  try {
    ctx = await launchPersistentExtensionContext(userDataDir, { ...opts, browser: 'chromium' });
    const onboarding = await waitForExtensionPage(ctx, /onboarding\.html(\?.*)?(#.*)?$/, 5_000);
    let extId = onboarding ? new URL(onboarding.url()).host : '';
    const sw = await configureSandboxExtensionServiceWorker(ctx, env, authBase);
    if (!extId) extId = new URL(sw.url()).host;
    await onboarding?.close().catch(() => {});

    const optionsPage = await ctx.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/options.html#upgrade`, {
      waitUntil: 'domcontentloaded',
    });
    await seedExpiredFreeProfileFromPage(optionsPage);
    await optionsPage.reload({ waitUntil: 'domcontentloaded' });

    const beforeState = await readProfileLicenseStateFromPage(optionsPage);
    const restoreCopy = optionsPage.getByTestId('upgrade-restore-copy');
    await restoreCopy.waitFor({ state: 'visible', timeout: 15_000 });
    const restoreText = (await restoreCopy.textContent()) || '';

    const input = optionsPage.getByTestId('license-key-field');
    await input.waitFor({ state: 'visible', timeout: 15_000 });
    await optionsPage.getByTestId('license-seller').selectOption('polar');
    await input.fill(licenseKey);
    await optionsPage.getByTestId('license-activate-btn').click();
    await optionsPage.getByTestId('upgrade-active-panel').waitFor({
      state: 'visible',
      timeout: 20_000,
    });

    const inputVisibleAfterActivation = await optionsPage
      .getByTestId('license-key-field')
      .isVisible()
      .catch(() => false);
    if (inputVisibleAfterActivation) {
      throw new Error('License input stayed visible after manual activation.');
    }

    const afterState = await readProfileLicenseStateFromPage(optionsPage);
    const newPagePromise = ctx.waitForEvent('page', { timeout: 20_000 });
    await optionsPage.getByTestId('billing-manage-btn').click();
    const portalPage = await newPagePromise;
    await portalPage.waitForLoadState('domcontentloaded', { timeout: 20_000 }).catch(() => {});
    const portalUrl = portalPage.url();
    await portalPage.close().catch(() => {});

    return {
      noProInitially: beforeState.hasLicenseKey === false,
      restoreCopyVisible:
        /Polar|license|receipt|restore|account|аккаунт|лиценз/i.test(restoreText),
      manualActivationGranted:
        afterState.hasLicenseKey === true &&
        afterState.revoked === false &&
        (afterState.isLifetime === true || afterState.expiresAt !== undefined),
      licenseInputHiddenAfterActivation: !inputVisibleAfterActivation,
      managePurchaseOpened: /^https:\/\/(sandbox\.)?polar\.sh\//.test(portalUrl),
    };
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

function signWebhook(rawBody, secret) {
  const ts = Math.floor(Date.now() / 1000);
  const id = `evt_sandbox_${randomBytes(6).toString('hex')}`;
  const signedPayload = `${id}.${ts}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secret).update(signedPayload).digest('base64');
  return {
    'webhook-signature': `v1,${sig}`,
    'webhook-timestamp': String(ts),
    'webhook-id': id,
  };
}

async function postLocalWebhook(env, auth, type, data) {
  if (!auth.local) return { skipped: true };
  const body = JSON.stringify({ type, data });
  const res = await fetchJson(`${auth.baseUrl}/polar/webhook`, {
    method: 'POST',
    headers: signWebhook(body, env.POLAR_TEST_WEBHOOK_SECRET),
    body,
  });
  if (!res.ok || !res.data?.ok) {
    throw new Error(`Local webhook fixture failed for ${type} (${res.status}).`);
  }
  return res.data;
}

async function resolveOrder(env, checkout, checkoutId) {
  let orderId = pickOrderId(checkout);
  let order = null;

  if (!orderId) {
    const listed = await polarFetch(
      env,
      'GET',
      `/v1/orders?checkout_id=${encodeURIComponent(checkoutId)}`,
    );
    if (listed.ok) {
      const items = pickArray(listed.data);
      order =
        items.find(
          (item) => item?.checkout_id === checkoutId || nestedId(item?.checkout) === checkoutId,
        ) ??
        items[0] ??
        null;
      orderId = pickOrderId(order) || (typeof order?.id === 'string' ? order.id : '');
    }
  }

  if (!order && orderId) {
    const got = await polarFetch(env, 'GET', `/v1/orders/${encodeURIComponent(orderId)}`);
    if (got.ok) order = got.data;
  }
  if (!orderId) throw new Error('Could not resolve Polar order for paid checkout.');
  return { orderId, order };
}

async function resolveSubscription(env, checkout, order) {
  let subscriptionId = pickSubscriptionId(checkout, order);
  let subscription = null;
  if (!subscriptionId && typeof order?.customer_id === 'string') {
    const listed = await polarFetch(
      env,
      'GET',
      `/v1/subscriptions?customer_id=${encodeURIComponent(order.customer_id)}`,
    );
    if (listed.ok) {
      subscription = pickArray(listed.data).find((item) => pickSubscriptionId(item)) ?? null;
      subscriptionId = pickSubscriptionId(subscription);
    }
  }
  if (subscriptionId) {
    const got = await polarFetch(
      env,
      'GET',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    );
    if (got.ok) subscription = got.data;
  }
  return { subscriptionId, subscription };
}

async function cancelSubscription(env, subscriptionId) {
  const res = await polarFetch(
    env,
    'DELETE',
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  if (!res.ok && res.status !== 404)
    throw new Error(`Subscription cancellation failed (${res.status}).`);
  return true;
}

async function refundOrder(env, orderId, amountMinor, { revokeBenefits } = { revokeBenefits: true }) {
  const body = {
    order_id: orderId,
    reason: 'customer_request',
    revoke_benefits: revokeBenefits,
    ...(typeof amountMinor === 'number' ? { amount: amountMinor } : {}),
  };
  let res = await polarFetch(env, 'POST', '/v1/refunds/', body);
  if (!res.ok && typeof amountMinor === 'number') {
    const retryBody = { ...body };
    delete retryBody.amount;
    res = await polarFetch(env, 'POST', '/v1/refunds/', retryBody);
  }
  if (!res.ok && revokeBenefits === false) {
    const retryBody = { ...body };
    delete retryBody.revoke_benefits;
    delete retryBody.amount;
    res = await polarFetch(env, 'POST', '/v1/refunds/', retryBody);
  }
  if (!res.ok) throw new Error(`Refund failed (${res.status}).`);
  return true;
}

async function cleanupPurchase(env, plan, checkout, checkoutId) {
  const { orderId, order } = await resolveOrder(env, checkout, checkoutId);
  const subscriptionInfo = SUBSCRIPTION_PLANS.has(plan)
    ? await resolveSubscription(env, checkout, order)
    : { subscriptionId: '', subscription: null };
  if (SUBSCRIPTION_PLANS.has(plan)) {
    if (!subscriptionInfo.subscriptionId) {
      throw new Error('Could not resolve subscription for recurring checkout cleanup.');
    }
    await cancelSubscription(env, subscriptionInfo.subscriptionId);
    await sleep(2500);
  }
  await refundOrder(env, orderId, pickAmountMinor(order, checkout, subscriptionInfo.subscription), {
    revokeBenefits: !SUBSCRIPTION_PLANS.has(plan),
  });
  return {
    orderId,
    order,
    orderResolved: Boolean(orderId),
    subscriptionIdPresent: Boolean(subscriptionInfo.subscriptionId),
    subscriptionRevoked: SUBSCRIPTION_PLANS.has(plan)
      ? Boolean(subscriptionInfo.subscriptionId)
      : null,
    refundCreated: true,
  };
}

async function validateSandboxLicense(env, licenseKey) {
  const res = await polarFetch(env, 'POST', '/v1/customer-portal/license-keys/validate', {
    key: licenseKey,
    organization_id: env.POLAR_TEST_ORG_ID,
  });
  return res.ok && res.data?.status === 'granted';
}

async function waitRevoked(env, authBase, checkoutId, activationToken, licenseKey, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const activation = await fetchJson(`${authBase}/billing/activate`, {
      method: 'POST',
      body: JSON.stringify({ checkoutId, activationToken }),
    });
    const portal = await fetchJson(`${authBase}/billing/portal`, {
      method: 'POST',
      body: JSON.stringify({ licenseKey }),
    });
    const directGranted = await validateSandboxLicense(env, licenseKey);
    if (!activation.data?.ok && !portal.data?.ok && !directGranted) return true;
    await sleep(3000);
  }
  throw new Error('Revoked state did not propagate to activation/portal/license validation.');
}

function productIdFromCheckoutOrOrder(env, plan, checkout, order) {
  return (
    order?.product_id ||
    checkout?.product_id ||
    nestedId(order?.product) ||
    nestedId(checkout?.product) ||
    productIdForPlan(env, plan)
  );
}

function log(plan, message) {
  console.log(`[${plan}] ${message}`);
}

function summaryFor(plan, state) {
  return {
    plan,
    checkoutCreated: Boolean(state.checkoutCreated),
    checkoutPaid: Boolean(state.checkoutPaid),
    activationGranted: Boolean(state.activationGranted),
    portalOk: Boolean(state.portalOk),
    localWebhookPurchaseOk: Boolean(state.localWebhookPurchaseOk),
    orderResolved: Boolean(state.orderResolved),
    subscriptionIdPresent:
      state.subscriptionIdPresent === null ? null : Boolean(state.subscriptionIdPresent),
    subscriptionRevoked:
      state.subscriptionRevoked === null ? null : Boolean(state.subscriptionRevoked),
    refundCreated: Boolean(state.refundCreated),
    localWebhookRefundOk: Boolean(state.localWebhookRefundOk),
    cleanProfile: state.cleanProfile ?? null,
    revoked: Boolean(state.revoked),
  };
}

async function runPlan(env, opts, auth, plan) {
  const state = {
    checkoutCreated: false,
    checkoutPaid: false,
    activationGranted: false,
    portalOk: false,
    localWebhookPurchaseOk: false,
    orderResolved: false,
    subscriptionIdPresent: null,
    subscriptionRevoked: null,
    refundCreated: false,
    localWebhookRefundOk: false,
    cleanProfile: null,
    revoked: false,
  };
  const activationToken = makeActivationToken();
  const email = makeEmail(opts.emailPrefix, plan);
  let checkoutId = '';
  let paidCheckout = null;
  let licenseKey = '';
  let orderId = '';
  let productId = productIdForPlan(env, plan);

  log(plan, 'create sandbox checkout through billing proxy');
  const created = await createCheckout(auth.baseUrl, plan, activationToken);
  checkoutId = created.checkoutId;
  state.checkoutCreated = Boolean(checkoutId);
  if (!checkoutId) throw new Error('Billing proxy did not return a checkout id.');

  try {
    log(plan, 'pay sandbox checkout with Stripe test card');
    paidCheckout = await payCheckout(env, opts, plan, created.url, checkoutId, email);
    state.checkoutPaid = true;

    const resolvedBeforeWebhook = await resolveOrder(env, paidCheckout, checkoutId);
    orderId = resolvedBeforeWebhook.orderId;
    productId = productIdFromCheckoutOrOrder(env, plan, paidCheckout, resolvedBeforeWebhook.order);
    const purchaseWebhook = await postLocalWebhook(env, auth, 'order.created', {
      id: orderId,
      product_id: productId,
      created_at: new Date().toISOString(),
      status: 'paid',
    });
    state.localWebhookPurchaseOk = purchaseWebhook.skipped === true || purchaseWebhook.ok === true;

    log(plan, 'wait for checkout activation');
    const activation = await pollActivation(
      auth.baseUrl,
      checkoutId,
      activationToken,
      opts.timeoutMs,
    );
    licenseKey = activation.licenseKey;
    state.activationGranted = true;

    log(plan, 'verify customer portal');
    state.portalOk = await verifyPortal(auth.baseUrl, licenseKey);

    if (opts.cleanProfile) {
      log(plan, 'verify clean-profile restore + manage purchase');
      state.cleanProfile = await exerciseCleanProfile(env, opts, auth.baseUrl, plan, licenseKey);
    }

    log(
      plan,
      SUBSCRIPTION_PLANS.has(plan) ? 'cancel subscription and refund order' : 'refund order',
    );
    const cleanup = await cleanupPurchase(env, plan, paidCheckout, checkoutId);
    Object.assign(state, cleanup);
    orderId = cleanup.orderId;
    const refundWebhook = await postLocalWebhook(env, auth, 'refund.created', {
      id: `ref_sandbox_${randomBytes(5).toString('hex')}`,
      order_id: orderId,
      created_at: new Date().toISOString(),
    });
    state.localWebhookRefundOk = refundWebhook.skipped === true || refundWebhook.ok === true;

    log(plan, 'wait for revoked state');
    state.revoked = await waitRevoked(
      env,
      auth.baseUrl,
      checkoutId,
      activationToken,
      licenseKey,
      opts.timeoutMs,
    );
  } catch (err) {
    if (paidCheckout && !state.refundCreated) {
      try {
        log(plan, 'best-effort refund after failure');
        const cleanup = await cleanupPurchase(env, plan, paidCheckout, checkoutId);
        Object.assign(state, cleanup);
      } catch (cleanupErr) {
        console.error(`[${plan}] cleanup warning: ${sanitizeError(cleanupErr)}`);
      }
    }
    throw err;
  }

  return summaryFor(plan, state);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (!opts.execute) {
    console.log(usage());
    console.log('\nDry guard: no checkout or payment was created. Add --execute to run.');
    return;
  }

  const env = loadEnv();
  validateEnv(env, opts);
  if (!existsSync(new URL('../../apps/webhook/src/server.ts', import.meta.url))) {
    throw new Error('apps/webhook/src/server.ts is missing.');
  }

  console.log(
    `[start] sandbox round-trip plans=${opts.plans.join(',')} browser=${opts.browser}${opts.headless ? ' headless' : ' headed'}${opts.cleanProfile ? ' clean-profile' : ''} auth=${opts.authBase || 'local'}`,
  );
  const auth = await startLocalBilling(env, opts);
  const results = [];
  try {
    for (const plan of opts.plans) {
      results.push(await runPlan(env, opts, auth, plan));
    }
  } finally {
    await auth.close().catch(() => {});
  }
  console.log(`[done] ${JSON.stringify({ ok: true, results }, null, 2)}`);
}

main().catch((err) => {
  console.error(`[failed] ${sanitizeError(err)}`);
  process.exitCode = 1;
});
