#!/usr/bin/env node
/* global fetch */
/**
 * Bulk-fill Mailshade Polar products with explicit localized prices.
 *
 * Polar does not auto-convert a USD-only product into local checkout
 * currencies. It geolocates the buyer and selects a price only among
 * currencies explicitly present on the product. This script reads each
 * active USD fixed price, converts it with a live FX snapshot, and PATCHes
 * the product with USD + derived local prices.
 *
 * Usage:
 *   node scripts/polar/sync-currencies.mjs --dry-run
 *   node scripts/polar/sync-currencies.mjs
 *   node scripts/polar/sync-currencies.mjs --prod
 */

import { readFileSync } from 'node:fs';

const CURRENCIES = [
  'usd',
  'eur',
  'gbp',
  'cad',
  'aud',
  'nzd',
  'chf',
  'sek',
  'nok',
  'dkk',
  'pln',
  'czk',
  'huf',
  'ron',
  'bgn',
  'jpy',
  'cny',
  'hkd',
  'sgd',
  'inr',
  'idr',
  'myr',
  'thb',
  'php',
  'krw',
  'twd',
  'brl',
  'mxn',
  'clp',
  'cop',
  'zar',
  'aed',
  'sar',
  'ils',
  'try',
];

const ZERO_DECIMAL = new Set([
  'bif',
  'clp',
  'djf',
  'gnf',
  'jpy',
  'kmf',
  'krw',
  'mga',
  'pyg',
  'rwf',
  'ugx',
  'vnd',
  'vuv',
  'xaf',
  'xof',
  'xpf',
]);

const PRODUCT_KEYS = [
  {
    label: 'Founders',
    prod: ['POLAR_PRODUCT_FOUNDERS_ID', 'POLAR_PRODUCT_FOUNDER_ID'],
    test: ['POLAR_TEST_PRODUCT_FOUNDERS_ID', 'POLAR_TEST_PRODUCT_FOUNDER_ID'],
  },
  {
    label: 'Lifetime',
    prod: ['POLAR_PRODUCT_LIFETIME_ID'],
    test: ['POLAR_TEST_PRODUCT_LIFETIME_ID'],
  },
  {
    label: 'Annual',
    prod: ['POLAR_PRODUCT_ANNUAL_ID'],
    test: ['POLAR_TEST_PRODUCT_ANNUAL_ID'],
  },
  {
    label: 'Monthly',
    prod: ['POLAR_PRODUCT_MONTHLY_ID'],
    test: ['POLAR_TEST_PRODUCT_MONTHLY_ID'],
  },
];

const FX_URL = 'https://open.er-api.com/v6/latest/USD';
const DRY = process.argv.includes('--dry-run');
const PROD = process.argv.includes('--prod');

function loadEnv() {
  const out = {};
  try {
    const txt = readFileSync(new URL('../../.env.local', import.meta.url), 'utf8');
    for (const line of txt.split('\n')) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (!match) continue;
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
    // Fall back to process.env only.
  }
  return { ...out, ...process.env };
}

const ENV = loadEnv();
const TOKEN = PROD ? ENV.POLAR_ACCESS_TOKEN : ENV.POLAR_TEST_ACCESS_TOKEN;
const API = (
  PROD
    ? ENV.POLAR_API_BASE || 'https://api.polar.sh'
    : ENV.POLAR_TEST_API_BASE || 'https://sandbox-api.polar.sh'
)
  .replace(/\/+$/, '')
  .replace(/\/v1$/, '');

function firstEnv(keys) {
  for (const key of keys) {
    const value = ENV[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

function resolveProducts() {
  return PRODUCT_KEYS.map((entry) => ({
    label: entry.label,
    id: firstEnv(PROD ? entry.prod : entry.test),
  })).filter((entry) => entry.id);
}

function minorToMajor(minor, currency) {
  return ZERO_DECIMAL.has(currency) ? minor : minor / 100;
}

function majorToMinor(major, currency) {
  return ZERO_DECIMAL.has(currency) ? Math.round(major) : Math.round(major * 100);
}

function roundNice(major, currency) {
  if (ZERO_DECIMAL.has(currency)) {
    return Math.max(100, Math.round(major / 100) * 100);
  }
  return Math.max(1, Math.round(major));
}

async function polar(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, json };
}

async function loadRates() {
  const fx = await (await fetch(FX_URL)).json();
  if (fx.result !== 'success' || !fx.rates) throw new Error(fx.result || 'bad body');
  return fx.rates;
}

async function main() {
  if (!TOKEN) {
    const want = PROD ? 'POLAR_ACCESS_TOKEN' : 'POLAR_TEST_ACCESS_TOKEN';
    console.error(`${want} missing in .env.local or process.env`);
    process.exit(1);
  }

  const products = resolveProducts();
  if (products.length === 0) {
    console.error(`No ${PROD ? 'prod' : 'sandbox'} product IDs found.`);
    process.exit(1);
  }

  console.log(
    `Polar currency sync - ${PROD ? 'PRODUCTION' : 'SANDBOX'}${DRY ? ' dry-run' : ''}`,
  );
  console.log(`API: ${API}`);

  let rates;
  try {
    rates = await loadRates();
  } catch (err) {
    console.error(`FX rate fetch failed: ${err?.message || err}`);
    process.exit(1);
  }

  let updated = 0;
  for (const productRef of products) {
    const got = await polar('GET', `/v1/products/${productRef.id}`);
    if (!got.ok) {
      console.log(`${productRef.label}: GET failed (${got.status})`);
      continue;
    }
    const product = got.json;
    const usd = (product.prices || []).find(
      (price) =>
        price.price_currency === 'usd' && !price.is_archived && price.amount_type === 'fixed',
    );
    if (!usd) {
      console.log(`${productRef.label}: no active USD fixed price, skipped`);
      continue;
    }

    const baseUsd = minorToMajor(usd.price_amount, 'usd');
    let desired = [{ id: usd.id }];
    const preview = [`usd:${baseUsd}(base)`];
    for (const currency of CURRENCIES) {
      if (currency === 'usd') continue;
      const rate = rates[currency.toUpperCase()];
      if (!rate) continue;
      const major = roundNice(baseUsd * rate, currency);
      desired.push({
        amount_type: 'fixed',
        price_amount: majorToMinor(major, currency),
        price_currency: currency,
      });
      preview.push(`${currency}:${major}`);
    }
    console.log(
      `${productRef.label}: ${desired.length} currencies -> ${preview.slice(0, 10).join(' ')} ...`,
    );
    if (DRY) continue;

    let done = false;
    for (let attempt = 1; attempt <= 6 && !done; attempt += 1) {
      const res = await polar('PATCH', `/v1/products/${productRef.id}`, { prices: desired });
      if (res.ok) {
        console.log(`${productRef.label}: updated ${desired.length} currencies`);
        updated += 1;
        done = true;
        break;
      }
      if (res.status === 422 && Array.isArray(res.json?.detail)) {
        const bad = new Set();
        for (const detail of res.json.detail) {
          const loc = Array.isArray(detail.loc) ? detail.loc : [];
          const index = loc[loc.indexOf('prices') + 1];
          if (typeof index === 'number') bad.add(index);
        }
        if (bad.size > 0) {
          const dropped = [...bad]
            .map((index) => desired[index]?.price_currency || 'usd-base')
            .join(', ');
          console.log(`${productRef.label}: Polar rejected ${dropped}; retry ${attempt}`);
          desired = desired.filter((_, index) => !bad.has(index));
          continue;
        }
      }
      console.log(
        `${productRef.label}: PATCH failed (${res.status}) ${JSON.stringify(res.json).slice(0, 220)}`,
      );
      break;
    }
  }

  console.log(
    DRY
      ? 'Dry-run complete; nothing written.'
      : `Done. Updated ${updated}/${products.length} products.`,
  );
}

main().catch((err) => {
  console.error(err?.stack || err?.message || err);
  process.exit(1);
});
