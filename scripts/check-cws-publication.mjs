#!/usr/bin/env node
/* global AbortController, fetch */

import fs from 'node:fs';

const EXTENSION_ID = 'opdjbaphkkfkngiaafcdaommanebfamn';
const STORE_URL = `https://chromewebstore.google.com/detail/mailshade/${EXTENSION_ID}`;
const CANONICAL_LISTING = new URL('../marketing/store/store-listing.md', import.meta.url);
const CANONICAL_HOOK = 'See the tracking hidden inside your inbox';
const TIMEOUT_MS = 15_000;

function fail(message) {
  console.error(`cws-publication: ${message}`);
  process.exit(1);
}

function usage() {
  return [
    'Usage:',
    '  node scripts/check-cws-publication.mjs',
    '  node scripts/check-cws-publication.mjs --expected-version X.Y.Z',
    '  node scripts/check-cws-publication.mjs --identity-only',
    '',
    'Default: compare the public version with package.json and verify canonical copy.',
    '--expected-version: compare with an explicit release version.',
    '--identity-only: verify only fixed item identity and public installability.',
  ].join('\n');
}

function readCanonicalSection(markdown, heading) {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markdown.match(
    new RegExp(`^##\\s+${escapedHeading}\\s*$\\r?\\n([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, 'm'),
  );
  const value = match?.[1]?.trim();
  if (!value) fail(`canonical listing section "${heading}" is missing or empty`);
  return value;
}

let identityOnly = false;
let expectedVersion;
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--help' || arg === '-h') {
    console.log(usage());
    process.exit(0);
  }
  if (arg === '--identity-only') {
    identityOnly = true;
    continue;
  }
  if (arg === '--expected-version') {
    expectedVersion = argv[index + 1];
    index += 1;
    if (!expectedVersion) fail('--expected-version requires X.Y.Z');
    continue;
  }
  if (arg?.startsWith('--expected-version=')) {
    expectedVersion = arg.slice('--expected-version='.length);
    continue;
  }
  fail(`unknown option: ${arg}`);
}

if (identityOnly && expectedVersion) {
  fail('--identity-only and --expected-version are mutually exclusive');
}
if (expectedVersion && !/^\d+\.\d+\.\d+$/.test(expectedVersion)) {
  fail(`invalid expected version: ${expectedVersion}`);
}
if (!identityOnly && !expectedVersion) {
  expectedVersion = JSON.parse(
    fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
}

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

let response;
let html;
try {
  response = await fetch(STORE_URL, {
    redirect: 'follow',
    signal: controller.signal,
    headers: {
      'accept-language': 'en-US,en;q=0.9',
      'user-agent': 'Mailshade release publication check',
    },
  });
  html = await response.text();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  fail(`cannot fetch the public item: ${reason}`);
} finally {
  clearTimeout(timeout);
}

if (!response.ok) fail(`public item returned HTTP ${response.status}`);

let finalUrl;
try {
  finalUrl = new URL(response.url);
} catch {
  fail(`store returned an invalid final URL: ${response.url}`);
}

if (
  finalUrl.origin !== 'https://chromewebstore.google.com' ||
  !finalUrl.pathname.endsWith(`/${EXTENSION_ID}`)
) {
  fail(`identity mismatch after redirect: ${response.url}`);
}
if (!/<title>Mailshade(?: — Email Tracker Blocker)? - Chrome Web Store<\/title>/.test(html)) {
  fail('public page title does not identify Mailshade');
}
if (!html.includes(EXTENSION_ID)) {
  fail(`public page does not contain the expected extension id ${EXTENSION_ID}`);
}
if (!html.includes('Add to Chrome')) {
  fail('item is not publicly installable ("Add to Chrome" marker is absent)');
}

const version = html.match(/>Version<\/div>\s*<div[^>]*>([^<]+)<\/div>/i)?.[1]?.trim() ?? 'unknown';
if (expectedVersion && version !== expectedVersion) {
  fail(`public version ${version} does not match expected version ${expectedVersion}`);
}

if (!identityOnly) {
  const canonicalMarkdown = fs.readFileSync(CANONICAL_LISTING, 'utf8');
  const canonicalTitle = readCanonicalSection(canonicalMarkdown, 'Title');
  const canonicalShortDescription = readCanonicalSection(canonicalMarkdown, 'Short description');
  const canonicalFullDescription = readCanonicalSection(canonicalMarkdown, 'Full description');
  const staleClaims = [
    /nothing leaves your machine/i,
    /no analytics,? no telemetry/i,
    /github\.com\/mailshade\/mailshade/i,
  ];
  const copyErrors = [];
  if (!html.includes(canonicalTitle)) {
    copyErrors.push(`does not contain the exact canonical title "${canonicalTitle}"`);
  }
  if (!html.includes(canonicalShortDescription)) {
    copyErrors.push('does not contain the exact canonical short description');
  }
  if (!canonicalFullDescription.includes(CANONICAL_HOOK)) {
    fail(`canonical full description does not contain the required hook "${CANONICAL_HOOK}"`);
  }
  if (!html.includes(CANONICAL_HOOK)) {
    copyErrors.push(`does not contain the exact canonical hook "${CANONICAL_HOOK}"`);
  }
  for (const claim of staleClaims) {
    if (claim.test(html)) copyErrors.push(`contains stale claim ${claim}`);
  }
  if (!/mailshade\.org\/source\/?/i.test(html)) {
    copyErrors.push('does not expose the corresponding-source page');
  }
  if (!/(?:opt-in crash reports|optional crash reporting)/i.test(html)) {
    copyErrors.push('does not disclose optional crash reporting');
  }
  if (copyErrors.length > 0) {
    fail(`public listing copy drift:\n- ${copyErrors.join('\n- ')}`);
  }
}

const mode = identityOnly ? 'identity-only' : `expected=${expectedVersion}`;
console.log(`cws-publication: OK ${EXTENSION_ID} public version=${version} mode=${mode}`);
