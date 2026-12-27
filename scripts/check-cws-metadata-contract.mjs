#!/usr/bin/env node
/* global console, process */

/**
 * Verify the repository-side contract that an operator must mirror in the
 * Chrome Web Store Developer Dashboard.
 *
 * The CWS API cannot read listing/privacy fields, so this gate deliberately
 * reports remote_dashboard_verified=false. It prevents manifest permissions
 * and canonical paste instructions from drifting before an upload.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = path.join(ROOT, '.output/chrome-mv3/manifest.json');
const PERMISSIONS = path.join(ROOT, 'docs/permissions-justification.md');
const PASTE_GUIDE = path.join(ROOT, 'docs/CWS-LISTING-PASTE.md');
const PRIVACY = path.join(ROOT, 'marketing/store/privacy-practices.md');
const LISTING = path.join(ROOT, 'marketing/store/store-listing.md');
const SITE_PRIVACY_MARKDOWN = path.join(ROOT, 'site/legal/privacy.md');
const SITE_PRIVACY_HTML = path.join(ROOT, 'site/privacy/index.html');
const DEFAULT_REPORT = path.join(ROOT, '.output/cws-metadata-contract.json');

const readOption = (name) => {
  const equals = process.argv.slice(2).find((arg) => arg.startsWith(`${name}=`));
  if (equals) return equals.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) {
    console.error(`cws-metadata-contract: ${name} requires a value`);
    process.exit(1);
  }
  return value;
};

const manifestArg = readOption('--manifest');
const zipArg = readOption('--zip');
const reportArg = readOption('--report');
const expectedVersionArg = readOption('--expected-version');
if (manifestArg && zipArg) {
  console.error('cws-metadata-contract: choose --manifest or --zip, not both');
  process.exit(1);
}

const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const expectedVersion = expectedVersionArg ?? packageJson.version;
const manifestPath = path.resolve(ROOT, manifestArg ?? DEFAULT_MANIFEST);
const zipPath = zipArg ? path.resolve(ROOT, zipArg) : undefined;
const reportPath = path.resolve(ROOT, reportArg ?? DEFAULT_REPORT);

const errors = [];
const requireText = (text, pattern, label) => {
  if (!pattern.test(text)) errors.push(`missing ${label}`);
};
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const extractListingField = (text, heading) => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(
    (line) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase(),
  );
  if (start === -1) return '';
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body
    .join('\n')
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
};
const extractFencedBlockAfterHeading = (text, headingPrefix) => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) =>
    new RegExp(`^#{2,6}\\s+${escapeRegex(headingPrefix)}(?:\\s|\\(|$)`, 'i').test(line),
  );
  if (start === -1) return '';
  const fenceStart = lines.findIndex(
    (line, index) => index > start && /^```[a-z0-9_-]*$/i.test(line.trim()),
  );
  if (fenceStart === -1) return '';
  const fenceEnd = lines.findIndex((line, index) => index > fenceStart && line.trim() === '```');
  return fenceEnd === -1
    ? ''
    : lines
        .slice(fenceStart + 1, fenceEnd)
        .join('\n')
        .trim();
};
const canonicalFullToDashboardText = (text) =>
  text
    .replace(/^###\s+(.+)$/gm, (_, heading) => heading.toUpperCase())
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

if (!zipPath && !fs.existsSync(manifestPath)) {
  console.error('cws-metadata-contract: build output missing; run pnpm build first');
  process.exit(1);
}
if (zipPath && !fs.existsSync(zipPath)) {
  console.error(`cws-metadata-contract: ZIP not found: ${zipPath}`);
  process.exit(1);
}

const manifest = JSON.parse(
  zipPath
    ? execFileSync('unzip', ['-p', zipPath, 'manifest.json'], {
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      })
    : fs.readFileSync(manifestPath, 'utf8'),
);
const artifactText = (relativePath) =>
  zipPath
    ? execFileSync('unzip', ['-p', zipPath, relativePath], {
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      })
    : fs.readFileSync(path.join(path.dirname(manifestPath), relativePath), 'utf8');
let enMessages;
try {
  enMessages = JSON.parse(artifactText('_locales/en/messages.json'));
} catch (error) {
  errors.push(
    `cannot read built English locale metadata: ${error instanceof Error ? error.message : String(error)}`,
  );
  enMessages = {};
}
const permissionsCopy = fs.readFileSync(PERMISSIONS, 'utf8');
const pasteGuide = fs.readFileSync(PASTE_GUIDE, 'utf8');
const privacyCopy = fs.readFileSync(PRIVACY, 'utf8');
const listingCopy = fs.readFileSync(LISTING, 'utf8');
const sitePrivacyMarkdown = fs.readFileSync(SITE_PRIVACY_MARKDOWN, 'utf8');
const sitePrivacyHtml = fs.readFileSync(SITE_PRIVACY_HTML, 'utf8');
const canonicalTitle = extractListingField(listingCopy, 'Title');
const canonicalShortDescription = extractListingField(listingCopy, 'Short description');
const canonicalFullDescription = extractListingField(listingCopy, 'Full description');
const canonicalCopy = `${permissionsCopy}\n${pasteGuide}\n${privacyCopy}\n${listingCopy}`;

const permissionSinglePurpose = extractFencedBlockAfterHeading(permissionsCopy, 'Single purpose');
const pasteSinglePurpose = extractFencedBlockAfterHeading(pasteGuide, 'Single purpose');
const permissionDnr = extractFencedBlockAfterHeading(permissionsCopy, 'declarativeNetRequest');
const pasteDnr = extractFencedBlockAfterHeading(pasteGuide, '`declarativeNetRequest`');
const permissionStorage = extractFencedBlockAfterHeading(permissionsCopy, 'storage');
const pasteStorage = extractFencedBlockAfterHeading(pasteGuide, '`storage`');

if (!permissionSinglePurpose || permissionSinglePurpose !== pasteSinglePurpose) {
  errors.push('Shield candidate Single purpose must be present and identical in canonical docs');
}
if (!permissionDnr || permissionDnr !== pasteDnr) {
  errors.push('declarativeNetRequest justification must be identical in canonical docs');
}
if (!permissionStorage || permissionStorage !== pasteStorage) {
  errors.push('storage justification must be identical in canonical docs');
}
for (const [text, pattern, label] of [
  [permissionSinglePurpose, /supported webmail inboxes/i, 'webmail-scoped single purpose'],
  [permissionSinglePurpose, /Ad blocking is off by default/i, 'default-off disclosure'],
  [permissionDnr, /six static ad-blocking rulesets/i, 'six static Shield rulesets'],
  [permissionDnr, /disabled by default/i, 'static rulesets disabled by default'],
  [permissionDnr, /exclude main_frame navigation/i, 'main-frame exclusion'],
  [permissionDnr, /adds no new permission/i, 'no-new-permission disclosure'],
  [permissionDnr, /downloads no remote filter at runtime/i, 'no remote rule feed'],
  [
    permissionDnr,
    /provider-native ad row or placeholder can remain visible/i,
    'network-only limitation',
  ],
  [permissionStorage, /Shield is off by default/i, 'stored Shield mode default'],
]) {
  requireText(text, pattern, `Shield candidate ${label}`);
}

for (const [text, label] of [
  [canonicalFullDescription, 'canonical detailed description'],
  [privacyCopy, 'CWS privacy declaration'],
  [sitePrivacyMarkdown, 'public privacy Markdown'],
  [sitePrivacyHtml, 'public privacy HTML'],
]) {
  for (const [pattern, claim] of [
    [/(?:Mailshade )?Shield/i, 'Shield identity'],
    [/off by default/i, 'default-off Shield mode'],
    [/known ad-server/i, 'known ad-server request scope'],
    [/detect-only/i, 'unknown-pixel default/proxy limitation'],
    [/high-confidence direct/i, 'conservative unknown-pixel action'],
    [
      /(?:not proof|does not prove|cannot prove)[^.]{0,160}(?:network request|request)[^.]{0,80}(?:prevented|blocked)/i,
      'DOM timing limitation',
    ],
  ]) {
    requireText(text, pattern, `${label}: ${claim}`);
  }
}

for (const [text, label] of [
  [canonicalFullDescription, 'canonical detailed description'],
  [privacyCopy, 'CWS privacy declaration'],
  [sitePrivacyMarkdown, 'public privacy Markdown'],
  [sitePrivacyHtml, 'public privacy HTML'],
]) {
  requireText(
    text,
    /(?:does not download|downloads no|no)[^.]{0,100}(?:remote )?filter[^.]{0,80}(?:runtime)?/i,
    `${label}: no runtime remote filter`,
  );
}

for (const [pattern, label] of [
  [/adBlockingMode/, 'synced Shield setting'],
  [/unknownPixelAction/, 'synced unknown-pixel setting'],
  [/\boutcome\b/, 'persisted event outcome'],
  [/\bdelivery\b/, 'persisted delivery classification'],
  [/Peter Lowe/i, 'pinned filter provenance'],
  [/rendered (?:image )?(?:size|dimensions)|image dimensions/i, 'local image-size processing'],
  [/visibility/i, 'local image-visibility processing'],
]) {
  requireText(privacyCopy, pattern, `CWS privacy declaration: ${label}`);
  requireText(sitePrivacyMarkdown, pattern, `public privacy Markdown: ${label}`);
  requireText(sitePrivacyHtml, pattern, `public privacy HTML: ${label}`);
}

for (const [text, label] of [
  [sitePrivacyMarkdown, 'public privacy Markdown'],
  [sitePrivacyHtml, 'public privacy HTML'],
]) {
  const policyDate = text.match(/Last updated:\s*(\d{4}-\d{2}-\d{2})/)?.[1];
  // A later policy revision must not fail merely because the August rollout
  // date was replaced. Keep checking the Shield disclosures below.
  if (!policyDate || !Number.isFinite(Date.parse(policyDate)) || policyDate < '2026-08-23') {
    errors.push(`missing ${label}: Shield policy date or a later revision`);
  }
  requireText(text, /(?:<all_urls>|&lt;all_urls&gt;)/, `${label}: no all-sites access disclosure`);
  requireText(
    text,
    /(?:no new permission|adds no new permission|without new permissions)/i,
    `${label}: no-new-permission disclosure`,
  );
}

if (extractFencedBlockAfterHeading(pasteGuide, 'Title') !== canonicalTitle) {
  errors.push('CWS paste-guide Title does not match store-listing.md');
}
if (extractFencedBlockAfterHeading(pasteGuide, 'Short description') !== canonicalShortDescription) {
  errors.push('CWS paste-guide Short description does not match store-listing.md');
}
if (
  extractFencedBlockAfterHeading(pasteGuide, 'Detailed description') !==
  canonicalFullToDashboardText(canonicalFullDescription)
) {
  errors.push('CWS paste-guide Detailed description does not match store-listing.md');
}

const requiredPermissions = manifest.permissions ?? [];
const optionalPermissions = manifest.optional_permissions ?? [];
const requiredHosts = manifest.host_permissions ?? [];
const optionalHosts = manifest.optional_host_permissions ?? [];

if (manifest.version !== expectedVersion) {
  errors.push(
    `manifest version ${String(manifest.version ?? '(missing)')} does not match expected ${String(expectedVersion)}`,
  );
}

if (manifest.name !== '__MSG_extName__') {
  errors.push(`manifest name must use __MSG_extName__; got ${String(manifest.name)}`);
}
if (manifest.description !== '__MSG_extDescription__') {
  errors.push(
    `manifest description must use __MSG_extDescription__; got ${String(manifest.description)}`,
  );
}
if (manifest.commands?._execute_action?.description !== '__MSG_commandOpenPopup__') {
  errors.push(
    `manifest action command description must use __MSG_commandOpenPopup__; got ${String(manifest.commands?._execute_action?.description)}`,
  );
}
if (manifest.commands?.['open-report']?.description !== '__MSG_commandOpenReport__') {
  errors.push(
    `manifest report command description must use __MSG_commandOpenReport__; got ${String(manifest.commands?.['open-report']?.description)}`,
  );
}
if (enMessages?.appName?.message !== 'Mailshade') {
  errors.push('English appName must remain the short in-product name "Mailshade"');
}
if (enMessages?.extName?.message !== canonicalTitle) {
  errors.push('built English extName does not match store-listing.md Title');
}
if (enMessages?.extDescription?.message !== canonicalShortDescription) {
  errors.push('built English extDescription does not match store-listing.md Short description');
}

if (requiredHosts.length > 0) {
  errors.push(`manifest host_permissions must stay empty; got ${requiredHosts.join(', ')}`);
}

for (const permission of requiredPermissions) {
  requireText(
    permissionsCopy,
    new RegExp(`^## ${escapeRegex(permission)}\\s*$`, 'm'),
    `permission justification heading for ${permission}`,
  );
}
for (const permission of optionalPermissions) {
  requireText(
    permissionsCopy,
    new RegExp(`^## ${escapeRegex(permission)}\\s*$`, 'm'),
    `optional permission justification heading for ${permission}`,
  );
}

for (const origin of optionalHosts) {
  let hostname;
  try {
    hostname = new URL(origin.replace(/\*$/, '')).hostname;
  } catch {
    errors.push(`invalid optional host permission in manifest: ${origin}`);
    continue;
  }
  requireText(
    canonicalCopy,
    new RegExp(escapeRegex(hostname), 'i'),
    `Dashboard justification for optional host ${origin}`,
  );
}

const dataTypes = new Map([
  ['Personally identifiable information', 'YES'],
  ['Health information', 'NO'],
  ['Financial / payment information', 'YES'],
  ['Authentication information', 'YES'],
  ['Personal communications', 'YES'],
  ['Location', 'YES'],
  ['Web history', 'YES'],
  ['User activity (clicks, navigation)', 'YES'],
  ['Website content', 'YES'],
]);
for (const [label, classification] of dataTypes) {
  const escaped = escapeRegex(label);
  requireText(
    pasteGuide,
    new RegExp(`^\\|\\s*${escaped}\\s*\\|\\s*${classification}\\s*\\|`, 'm'),
    `Dashboard data declaration ${label}=${classification}`,
  );
}

for (const [pattern, label] of [
  [/I do not sell or transfer user data/i, 'Limited Use certification: no sale/transfer'],
  [/unrelated to the item's single purpose/i, 'Limited Use certification: single purpose'],
  [/creditworthiness or for lending purposes/i, 'Limited Use certification: creditworthiness'],
  [/Contains in-app purchases/i, 'Distribution: in-app purchases disclosure'],
  [/`Public`/i, 'Distribution: Public visibility'],
  [/`All regions`/i, 'Distribution: all regions'],
  [/https:\/\/mailshade\.org\/privacy/i, 'privacy policy URL'],
  [/support@mailshade\.org/i, 'support contact'],
]) {
  requireText(pasteGuide, pattern, label);
}

const report = {
  schema_version: 1,
  checked_at: new Date().toISOString(),
  ok: errors.length === 0,
  errors,
  manifest: {
    source: zipPath ? path.relative(ROOT, zipPath) : path.relative(ROOT, manifestPath),
    version: manifest.version ?? null,
    expected_version: expectedVersion,
    required_permissions: requiredPermissions,
    optional_permissions: optionalPermissions,
    required_hosts: requiredHosts,
    optional_hosts: optionalHosts,
    localized_name: enMessages?.extName?.message ?? null,
    localized_description: enMessages?.extDescription?.message ?? null,
  },
  canonical_sources: [
    path.relative(ROOT, PERMISSIONS),
    path.relative(ROOT, PASTE_GUIDE),
    path.relative(ROOT, PRIVACY),
    path.relative(ROOT, LISTING),
    path.relative(ROOT, SITE_PRIVACY_MARKDOWN),
    path.relative(ROOT, SITE_PRIVACY_HTML),
  ],
  remote_dashboard_verified: false,
  operator_action_required:
    'Save and review every Developer Dashboard tab after upload and before approving publish.',
};
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);

if (errors.length > 0) {
  console.error(`cws-metadata-contract: FAIL\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `cws-metadata-contract: OK permissions=${requiredPermissions.length}+${optionalPermissions.length} optionalHosts=${optionalHosts.length} remoteDashboard=operator-required`,
);
