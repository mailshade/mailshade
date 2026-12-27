#!/usr/bin/env node
/* global console, process */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_URL =
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&mimetype=plaintext&showintro=1&notrackers=1';
const SOURCE_SNAPSHOT = join(
  ROOT,
  'third_party',
  'peter-lowe',
  'adservers-2026-08-17-ads-only.txt',
);
// The upstream response echoes its query parameters in a comment and varies
// that comment's ordering by HTTP client. Pin the security-relevant,
// canonicalized domain set instead of unstable presentation bytes.
const SOURCE_CANONICAL_DOMAIN_SHA256 =
  'bedf5632895dc626703f25565055dc29c89cc16a828e6b755183364b817990b9';
const SOURCE_LAST_MODIFIED = 'Mon, 17 Aug 2026 15:23:00 GMT';
const EXPECTED_DOMAIN_COUNT = 2_275;
const OUTPUT_DIR = join(ROOT, 'src', 'public', 'rules');
const PROVENANCE_FILE = join(OUTPUT_DIR, 'inbox-ads.provenance.json');

const CLIENT_DOMAINS = Object.freeze({
  gmail: ['mail.google.com'],
  outlook: ['outlook.live.com'],
  office365: ['outlook.office.com', 'outlook.office365.com'],
  superhuman: ['mail.superhuman.com'],
  yahoo: ['mail.yahoo.com'],
  protonmail: ['mail.proton.me'],
});

const RESOURCE_TYPES = Object.freeze([
  'font',
  'image',
  'media',
  'object',
  'other',
  'ping',
  'script',
  'stylesheet',
  'sub_frame',
  'websocket',
  'xmlhttprequest',
]);

// Blocking a provider root or a webmail origin would break mail rather than
// clean it. Ad-specific provider subdomains such as ads.yahoo.com are allowed:
// they are exactly the network destinations this scoped list is meant to stop.
const FORBIDDEN_PROVIDER_DOMAINS = Object.freeze([
  'google.com',
  'googleusercontent.com',
  'gstatic.com',
  'live.com',
  'mail.google.com',
  'mail.proton.me',
  'mail.superhuman.com',
  'mail.yahoo.com',
  'microsoft.com',
  'office.com',
  'office365.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'outlook.com',
  'proton.me',
  'protonmail.ch',
  'protonmail.com',
  'superhuman.com',
  'yahoo.com',
  'yimg.com',
]);

const flags = new Set(process.argv.slice(2));
const checking = flags.has('--check');
const importing = flags.has('--import-source');

function fail(message) {
  console.error(`generate-inbox-ad-rules: ${message}`);
  process.exit(1);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function validDomain(value) {
  return (
    value.length <= 253 &&
    value.includes('.') &&
    !value.startsWith('.') &&
    !value.endsWith('.') &&
    !value.includes('..') &&
    /^[a-z0-9.-]+$/.test(value)
  );
}

function conflictsWithProvider(domain) {
  return FORBIDDEN_PROVIDER_DOMAINS.includes(domain);
}

function parseDomains(source) {
  const domains = [];
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('!') || line === '[Adblock Plus 1.1]') continue;
    const match = /^\|\|([a-z0-9.-]+)\^$/.exec(line);
    if (!match) fail(`unsupported source line ${index + 1}: ${line.slice(0, 120)}`);
    const domain = match[1];
    if (!validDomain(domain)) fail(`invalid domain on source line ${index + 1}: ${domain}`);
    if (conflictsWithProvider(domain)) {
      fail(`provider-content domain is forbidden in Inbox Shield: ${domain}`);
    }
    domains.push(domain);
  }
  const unique = [...new Set(domains)].sort();
  if (unique.length !== domains.length) fail('source contains duplicate domains');
  if (unique.length !== EXPECTED_DOMAIN_COUNT) {
    fail(`expected ${EXPECTED_DOMAIN_COUNT} domains, found ${unique.length}`);
  }
  return unique;
}

function canonicalDomainSource(domains) {
  return `${domains.join('\n')}\n`;
}

function canonicalSnapshot(domains) {
  return [
    '[Adblock Plus 1.1]',
    "! Mailshade pinned canonical tracker-excluded snapshot of Peter Lowe's list.",
    `! Source: ${SOURCE_URL}`,
    `! Upstream Last modified: ${SOURCE_LAST_MODIFIED}`,
    `! Canonical domain SHA-256: ${SOURCE_CANONICAL_DOMAIN_SHA256}`,
    '! Trackers excluded upstream: true',
    ...domains.map((domain) => `||${domain}^`),
    '',
  ].join('\n');
}

function verifyCanonicalDomains(domains) {
  const hash = sha256(canonicalDomainSource(domains));
  if (hash !== SOURCE_CANONICAL_DOMAIN_SHA256) {
    fail(
      `source domain set changed: expected canonical SHA-256 ${SOURCE_CANONICAL_DOMAIN_SHA256}, received ${hash}`,
    );
  }
}

function buildRules(domains, initiatorDomains) {
  return domains.map((domain, index) => ({
    id: index + 1,
    priority: 1,
    action: { type: 'block' },
    condition: {
      requestDomains: [domain],
      initiatorDomains,
      resourceTypes: RESOURCE_TYPES,
    },
  }));
}

function json(value) {
  return `${JSON.stringify(value)}\n`;
}

function compareOrWrite(path, content) {
  if (checking) {
    if (!existsSync(path)) fail(`${path.slice(ROOT.length + 1)} is missing`);
    if (readFileSync(path, 'utf8') !== content) {
      fail(`${path.slice(ROOT.length + 1)} is stale; regenerate Inbox Shield rules`);
    }
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

async function importSource() {
  const response = await fetch(SOURCE_URL, { redirect: 'error' });
  if (!response.ok) fail(`source fetch returned HTTP ${response.status}`);
  const source = await response.text();
  if (!source.includes(`!Last modified: ${SOURCE_LAST_MODIFIED}`)) {
    fail('upstream source Last modified header mismatch');
  }
  // Parse before writing so malformed upstream data never enters the tree.
  const domains = parseDomains(source);
  verifyCanonicalDomains(domains);
  mkdirSync(dirname(SOURCE_SNAPSHOT), { recursive: true });
  writeFileSync(SOURCE_SNAPSHOT, canonicalSnapshot(domains));
}

if (importing) await importSource();
if (!existsSync(SOURCE_SNAPSHOT)) {
  fail('pinned source snapshot is missing; run with --import-source once');
}

const source = readFileSync(SOURCE_SNAPSHOT, 'utf8');
const domains = parseDomains(source);
verifyCanonicalDomains(domains);
if (source !== canonicalSnapshot(domains)) fail('pinned canonical source snapshot mismatch');

const rulesetHashes = {};
for (const [client, initiatorDomains] of Object.entries(CLIENT_DOMAINS)) {
  const content = json(buildRules(domains, initiatorDomains));
  const path = join(OUTPUT_DIR, `inbox-ads-${client}.json`);
  rulesetHashes[client] = sha256(content);
  compareOrWrite(path, content);
}

const provenance = {
  version: 1,
  source: {
    name: "Peter Lowe's ad server list",
    url: SOURCE_URL,
    homepage: 'https://pgl.yoyo.org/adservers/',
    policy: 'https://pgl.yoyo.org/adservers/policy.php',
    lastModified: SOURCE_LAST_MODIFIED,
    canonicalDomainSha256: SOURCE_CANONICAL_DOMAIN_SHA256,
    snapshot: 'third_party/peter-lowe/adservers-2026-08-17-ads-only.txt',
    trackersExcluded: true,
  },
  ruleSemantics: {
    action: 'block',
    mainFrameExcluded: true,
    optInScope: 'enabled client plus live optional host permission',
    domainCount: domains.length,
    resourceTypes: RESOURCE_TYPES,
  },
  clients: CLIENT_DOMAINS,
  rulesetSha256: rulesetHashes,
};
compareOrWrite(PROVENANCE_FILE, `${JSON.stringify(provenance, null, 2)}\n`);

console.log(
  `generate-inbox-ad-rules: ${checking ? 'verified' : 'wrote'} ${domains.length} domains × ${Object.keys(CLIENT_DOMAINS).length} scoped rulesets`,
);
