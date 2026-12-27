#!/usr/bin/env node
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from '../vendor/ajv/ajv2020.bundle.mjs';
import { hashBrowserBundle } from '../lib/browser-bundle.mjs';
import { canonicalOutputPath, canonicalResultOutputPath, canonicalStringify, isPathInside, parseCli, readJson, sha256Bytes } from '../lib/canonical.mjs';
import { validateBrowserPregrantEvidence } from '../lib/browser-pregrant.mjs';
import { expectedRows, loadCorpus, lockedSetupOrigins, validateCorpus } from '../lib/corpus.mjs';
import { validateAndScoreRows } from '../lib/evaluation.mjs';
import { validateExternalInputBindings } from '../lib/external-bindings.mjs';
import { safeMethodClass, safeResourceTypeClass, safeUnknownUrl, safeUrlRecordHasOverflow, validateSafeUrlRecord } from '../lib/network-evidence.mjs';
import { classifyHttpRoute } from '../lib/route-policy.mjs';
import {
  benchmarkScopeRootFor,
  assertExternalTreeOutsideBenchmark,
  browserArguments,
  browserSandboxProfile,
  cleanChildEnvironment,
  driverSandboxProfile,
  PINNED_BROWSER_BUNDLE_ROOT,
  PINNED_BROWSER_BUNDLE_SHA256,
  PINNED_BROWSER_BUNDLE_DIRECTORIES,
  PINNED_BROWSER_BUNDLE_FILE_BYTES,
  PINNED_BROWSER_BUNDLE_REGULAR_FILES,
  PINNED_BROWSER_BUNDLE_SYMLINKS,
  PINNED_BROWSER_EXECUTABLE,
  PINNED_BROWSER_REVISION,
  PINNED_BROWSER_SHA256,
  PINNED_BROWSER_VERSION,
  repositoryRootFor
} from '../lib/isolation.mjs';
import { calculatePackageSha, manifestPayload, verifySeal } from '../lib/seal.mjs';
import { SETTINGS_SNAPSHOT_MAX_BYTES, validateCalibrationUrl, validateSetupEvidence } from '../lib/setup-gate.mjs';
import { hashTree } from '../lib/tree-hash.mjs';
import { extractExtensionZip } from '../lib/zip.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };

const prototypeKeyFixture = JSON.parse('{"safe":true,"nested":{"__proto__":{"mode":"strict"},"z":1}}');
const prototypeKeyCanonical = '{"nested":{"__proto__":{"mode":"strict"},"z":1},"safe":true}';
assert.equal(canonicalStringify(prototypeKeyFixture), prototypeKeyCanonical); checks += 1;
assert.equal(sha256Bytes(Buffer.from(canonicalStringify(prototypeKeyFixture), 'utf8')), '2d5cc220143562e71789ea77eca4ccb7e9e75965efaa1dee580ed16915c788ad'); checks += 1;
assert.equal(Object.hasOwn(parseCli(['--__proto__', 'retained']), '__proto__'), true); checks += 1;
assert.equal(parseCli(['--__proto__', 'retained']).__proto__, 'retained'); checks += 1;
assert.throws(() => parseCli(['--__proto__', 'first', '--__proto__', 'second']), /duplicate argument/); checks += 1;

async function runChild(command, args, { cwd = packageRoot, timeoutMs = 30000 } = {}) {
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`child process timed out: ${command}`)); }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    });
  });
}

const corpus = await loadCorpus(packageRoot);
const setupOrigins = lockedSetupOrigins(corpus);
assert.equal(corpus.schema_version, 'mailshade.email-tracker-holdout.v2.2'); checks += 1;
assert.equal(corpus.corpus_id, 'email-tracker-blockers-holdout-2026-08-16-v2.2'); checks += 1;
assert.equal(corpus.retrieval_date, '2026-08-16'); checks += 1;
assert.equal(corpus.retrieval_date_basis, 'local research snapshot date'); checks += 1;
assert.equal(corpus.research_timezone, 'America/Montevideo'); checks += 1;
assert.equal(corpus.families.length, 4); checks += 1;
assert.equal(corpus.clients.length, 6); checks += 1;
assert.equal(corpus.setup_origins.length, 7); checks += 1;
assert.equal(corpus.matrix.expected_setup_origin_count, 7); checks += 1;
assert.equal(expectedRows(corpus).length, 48); checks += 1;
assert.ok(corpus.families.every(({ macro_weight: weight }) => weight === 0.25)); checks += 1;
assert.ok(corpus.clients.every(({ weight_within_family_class: weight }) => weight === 1 / 6)); checks += 1;
assert.throws(() => validateCorpus({ ...corpus, families: corpus.families.map((family, index) => ({ ...family, macro_weight: index === 0 ? 0.26 : family.macro_weight })) }), /exactly 0.25/); checks += 1;
assert.throws(() => validateCorpus({ ...corpus, clients: corpus.clients.map((client, index) => ({ ...client, weight_within_family_class: index === 0 ? 0.2 : client.weight_within_family_class })) }), /exactly 1\/6/); checks += 1;
assert.deepEqual(corpus.clients.map((client) => client.id), ['gmail-web', 'outlook-consumer-web', 'm365-outlook-web', 'superhuman-web', 'yahoo-mail-web', 'proton-mail-web']); checks += 1;
assert.deepEqual(corpus.setup_origins.filter(({ role }) => role === 'companion'), [{
  id: 'm365-outlook-web-office365-companion',
  scored_client_id: 'm365-outlook-web',
  role: 'companion',
  origin: 'https://outlook.office365.com'
}]); checks += 1;

const excluded = new Set(corpus.excluded_families);
for (const family of corpus.families) {
  const identity = `${family.id} ${family.vendor}`.toLowerCase();
  for (const name of excluded) check(!identity.includes(name), `excluded family leaked into ${family.id}: ${name}`);
  const tracker = new URL(family.tracker.url);
  check(tracker.hostname === family.tracker.stable_host, `stable tracker host mismatch: ${family.id}`);
  check(tracker.pathname.startsWith(family.tracker.stable_path_prefix), `stable tracker path mismatch: ${family.id}`);
}

const { parsed: responseEvidence } = await readJson(path.join(packageRoot, 'evidence', 'responses.json'));
assert.equal(responseEvidence.schema_version, 'mailshade.captured-http-responses.v2'); checks += 1;
check(/cookie/i.test(responseEvidence.header_sanitization_policy) && /authorization/i.test(responseEvidence.header_sanitization_policy) && /secret/i.test(responseEvidence.header_sanitization_policy), 'response-header sanitization policy is missing sensitive-field classes');
assert.equal(responseEvidence.responses.length, 8); checks += 1;
assert.equal(responseEvidence.redirect_limit, 0); checks += 1;
assert.equal(responseEvidence.body_limit_bytes, 2000000); checks += 1;
const responseIds = new Set();
for (const response of responseEvidence.responses) {
  check(!responseIds.has(response.id), `duplicate response ID: ${response.id}`);
  responseIds.add(response.id);
  const body = await readFile(path.join(packageRoot, response.body_file));
  const headers = await readFile(path.join(packageRoot, response.sanitized_headers_file));
  assert.equal(body.length, response.bytes); checks += 1;
  assert.equal(sha256Bytes(body), response.sha256); checks += 1;
  assert.equal(headers.length, response.sanitized_headers_bytes); checks += 1;
  assert.equal(sha256Bytes(headers), response.sanitized_headers_sha256); checks += 1;
  const headerText = headers.toString('utf8');
  check(!/^(?:set-cookie|cookie|authorization|proxy-authorization|x-api-key|x-auth-token|[^:\r\n]*(?:secret|private-key|access-token|auth-token|api-key)[^:\r\n]*):/im.test(headerText), `sensitive header retained after sanitization: ${response.id}`);
  check(!/-----BEGIN(?: [A-Z]+)* PRIVATE KEY-----/.test(headerText), `private key material retained in response headers: ${response.id}`);
  const retainedHeaderLines = headerText.trim().split(/\r?\n/);
  check(/^HTTP\/\S+ 200(?:\s|$)/.test(retainedHeaderLines[0]), `sanitized status line is invalid: ${response.id}`);
  const retainedHeaderNames = retainedHeaderLines.slice(1).map((line) => /^([^:]+):/.exec(line)?.[1]?.toLowerCase());
  check(retainedHeaderNames.every((name) => ['date', 'content-type', 'content-length'].includes(name)), `non-allowlisted header retained: ${response.id}`);
  assert.equal(retainedHeaderNames.filter((name) => name === 'date').length, 1); checks += 1;
  assert.equal(retainedHeaderNames.filter((name) => name === 'content-type').length, 1); checks += 1;
  check(retainedHeaderNames.filter((name) => name === 'content-length').length <= 1, `duplicate content length retained: ${response.id}`);
  check(/^HTTP\/\S+ 200(?:\s|$)/m.test(headerText), `non-200 captured response: ${response.id}`);
  const dateHeader = /^date:\s*(.+)$/im.exec(headerText)?.[1]?.trim();
  assert.equal(Date.parse(dateHeader), Date.parse(response.retrieved_at)); checks += 1;
  check(!/^location:/im.test(headerText), `redirect header in captured response: ${response.id}`);
  check(/^content-type:\s*image\//im.test(headerText), `non-image captured response: ${response.id}`);
  const contentLength = /^content-length:\s*(\d+)\s*$/im.exec(headerText)?.[1];
  if (contentLength !== undefined) { assert.equal(Number(contentLength), body.length); checks += 1; }
  const prefix = body.subarray(0, 16).toString('utf8').toLowerCase();
  check(!prefix.includes('<!doctype') && !prefix.includes('<html'), `HTML masquerading as image: ${response.id}`);
  if (response.content_type === 'image/png') {
    const png = body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const gif = body.subarray(0, 6).toString('ascii').startsWith('GIF8');
    check(png || (response.id === 'streak_tracker' && gif), `invalid captured PNG semantics: ${response.id}`);
  } else if (response.content_type === 'image/gif') {
    check(body.subarray(0, 6).toString('ascii').startsWith('GIF8'), `invalid captured GIF: ${response.id}`);
  } else if (response.content_type === 'image/svg+xml') {
    check(body.toString('utf8').includes('<svg'), `invalid captured SVG: ${response.id}`);
  }
  if (response.kind === 'benign') {
    check(response.status === 200 && response.redirect_count === 0, `benign control is not direct 2xx: ${response.id}`);
    const pathname = new URL(response.url).pathname.toLowerCase();
    check(!pathname.endsWith('/favicon.ico') && !pathname.includes('/.well-known/'), `browser-special benign control: ${response.id}`);
  }
}
for (const family of corpus.families) {
  check(responseIds.has(family.tracker.response_id) && responseIds.has(family.benign.response_id), `family response missing: ${family.id}`);
}

const { parsed: sourcePackages } = await readJson(path.join(packageRoot, 'evidence', 'source-packages.json'));
assert.equal(sourcePackages.retrieved_on, '2026-08-16'); checks += 1;
assert.equal(sourcePackages.retrieved_on_basis, 'local research snapshot date'); checks += 1;
assert.equal(sourcePackages.research_timezone, 'America/Montevideo'); checks += 1;
check(sourcePackages.setup_compatibility_disclosure.includes('non-scored') && sourcePackages.setup_compatibility_disclosure.includes('128 KiB'), 'candidate-informed setup compatibility disclosure is missing');
check(sourcePackages.provenance_limitations.includes('not independently offline-reproducible'), 'vendor source-package reproducibility limitation is missing');
assert.equal(sourcePackages.packages.length, 4); checks += 1;
assert.deepEqual(new Set(sourcePackages.packages.map((item) => item.family_id)), new Set(corpus.families.map((family) => family.id))); checks += 1;
for (const source of sourcePackages.packages) {
  check(/^[a-p]{32}$/.test(source.extension_id), `invalid official extension ID: ${source.family_id}`);
  check(/^[0-9a-f]{64}$/.test(source.crx_sha256) && /^[0-9a-f]{64}$/.test(source.source_file_sha256), `invalid source hashes: ${source.family_id}`);
  check(new URL(source.chrome_web_store).protocol === 'https:', `non-HTTPS source: ${source.family_id}`);
}

const { parsed: clientSources } = await readJson(path.join(packageRoot, 'evidence', 'client-sources.json'));
assert.equal(clientSources.schema_version, 'mailshade.client-origin-evidence.v2'); checks += 1;
assert.equal(clientSources.retrieved_on, '2026-08-16'); checks += 1;
assert.equal(clientSources.retrieved_on_basis, 'local research snapshot date'); checks += 1;
assert.equal(clientSources.research_timezone, 'America/Montevideo'); checks += 1;
assert.equal(clientSources.utc_rollover_note, 'The HTTPS receipts captured at 2026-08-17T00:48Z correspond to 2026-08-16T21:48-03:00 in America/Montevideo.'); checks += 1;
assert.deepEqual(clientSources.clients.map(({ id, origin }) => ({ id, origin })), corpus.clients.map(({ id, origin }) => ({ id, origin }))); checks += 1;
for (const client of clientSources.clients) check(new URL(client.source).protocol === 'https:', `client source must use HTTPS: ${client.id}`);
assert.deepEqual(
  clientSources.setup_origins.map(({ source, receipt_id: receiptId, ...entry }) => entry),
  setupOrigins
); checks += 1;
for (const setupOrigin of clientSources.setup_origins) {
  check(new URL(setupOrigin.source).protocol === 'https:', `setup-origin source must use HTTPS: ${setupOrigin.id}`);
  assert.equal(setupOrigin.receipt_id, setupOrigin.id); checks += 1;
}
assert.equal(
  clientSources.setup_origins.find(({ id }) => id === 'm365-outlook-web-office365-companion').source,
  'https://support.microsoft.com/en-us/outlook/getstarted/what-version-of-outlook-do-i-have'
); checks += 1;
const { parsed: clientSourceReceipts } = await readJson(path.join(packageRoot, 'evidence', 'client-source-receipts.json'));
assert.deepEqual(Object.keys(clientSourceReceipts).sort(), ['capture_method', 'receipts', 'schema_version']); checks += 1;
assert.equal(clientSourceReceipts.schema_version, 'mailshade.client-source-receipts.v2'); checks += 1;
assert.equal(clientSourceReceipts.receipts.length, 7); checks += 1;
assert.deepEqual(clientSourceReceipts.receipts.map(({ id }) => id), setupOrigins.map(({ id }) => id)); checks += 1;
for (const receipt of clientSourceReceipts.receipts) {
  assert.deepEqual(Object.keys(receipt).sort(), ['asserted_needle_occurrences', 'asserted_utf8_needle', 'bounded_excerpt', 'captured_at_utc', 'content_type', 'final_url', 'http_status', 'id', 'origin', 'response_bytes', 'response_sha256', 'source_url']); checks += 1;
  const source = clientSources.setup_origins.find(({ receipt_id: receiptId }) => receiptId === receipt.id);
  check(Boolean(source), `missing setup-origin source for receipt: ${receipt.id}`);
  assert.equal(receipt.origin, source.origin); checks += 1;
  assert.equal(receipt.source_url, source.source); checks += 1;
  assert.equal(receipt.http_status, 200); checks += 1;
  check(Number.isFinite(Date.parse(receipt.captured_at_utc)), `invalid client-source capture time: ${receipt.id}`);
  check(new URL(receipt.final_url).protocol === 'https:', `client-source final URL must use HTTPS: ${receipt.id}`);
  check(typeof receipt.content_type === 'string' && receipt.content_type.toLowerCase().startsWith('text/html'), `client-source response must be HTML: ${receipt.id}`);
  check(Number.isInteger(receipt.response_bytes) && receipt.response_bytes > 0, `invalid client-source response bytes: ${receipt.id}`);
  check(/^[0-9a-f]{64}$/.test(receipt.response_sha256), `invalid client-source response hash: ${receipt.id}`);
  check(typeof receipt.asserted_utf8_needle === 'string' && receipt.asserted_utf8_needle.length > 0 && Number.isInteger(receipt.asserted_needle_occurrences) && receipt.asserted_needle_occurrences > 0, `client-source content assertion failed: ${receipt.id}`);
  assert.equal(receipt.asserted_utf8_needle, new URL(receipt.origin).hostname); checks += 1;
  assert.deepEqual(Object.keys(receipt.bounded_excerpt).sort(), ['base64', 'bytes', 'needle_occurrences', 'response_offset', 'sha256']); checks += 1;
  const excerpt = Buffer.from(receipt.bounded_excerpt.base64, 'base64');
  assert.equal(excerpt.toString('base64'), receipt.bounded_excerpt.base64); checks += 1;
  check(Number.isInteger(receipt.bounded_excerpt.response_offset) && receipt.bounded_excerpt.response_offset >= 0, `invalid client-source excerpt offset: ${receipt.id}`);
  check(Number.isInteger(receipt.bounded_excerpt.bytes) && receipt.bounded_excerpt.bytes > 0 && receipt.bounded_excerpt.bytes <= 4096, `invalid client-source excerpt length: ${receipt.id}`);
  check(receipt.bounded_excerpt.response_offset + receipt.bounded_excerpt.bytes <= receipt.response_bytes, `client-source excerpt exceeds response bounds: ${receipt.id}`);
  assert.equal(excerpt.length, receipt.bounded_excerpt.bytes); checks += 1;
  assert.equal(sha256Bytes(excerpt), receipt.bounded_excerpt.sha256); checks += 1;
  const excerptText = excerpt.toString('utf8').toLowerCase();
  check(!/-----begin(?: [a-z]+)* private key-----/i.test(excerptText), `client-source excerpt retains private-key material: ${receipt.id}`);
  check(!/(?:authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd)\s*[:=]\s*["']?[a-z0-9+/_=-]{8,}/i.test(excerptText), `client-source excerpt retains a credential-like assignment: ${receipt.id}`);
  const needle = receipt.asserted_utf8_needle.toLowerCase();
  const excerptNeedleOccurrences = excerptText.split(needle).length - 1;
  assert.equal(excerptNeedleOccurrences, receipt.bounded_excerpt.needle_occurrences); checks += 1;
  check(excerptNeedleOccurrences > 0 && receipt.asserted_needle_occurrences >= excerptNeedleOccurrences, `client-source excerpt lacks asserted origin needle: ${receipt.id}`);
}
const microsoftReceipts = clientSourceReceipts.receipts.filter(({ source_url: sourceUrl }) => sourceUrl === 'https://support.microsoft.com/en-us/outlook/getstarted/what-version-of-outlook-do-i-have');
assert.equal(microsoftReceipts.length, 3); checks += 1;
for (const receipt of microsoftReceipts) {
  const excerpt = Buffer.from(receipt.bounded_excerpt.base64, 'base64').toString('utf8').toLowerCase();
  for (const hostname of ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com']) check(excerpt.includes(hostname), `shared Microsoft excerpt lacks ${hostname}`);
}

const { parsed: toolchain } = await readJson(path.join(packageRoot, 'evidence', 'toolchain.json'));
assert.equal(toolchain.retrieved_on, '2026-08-16'); checks += 1;
assert.equal(toolchain.retrieved_on_basis, 'local research snapshot date'); checks += 1;
assert.equal(toolchain.research_timezone, 'America/Montevideo'); checks += 1;
assert.equal(toolchain.playwright_core.version, '1.60.0'); checks += 1;
assert.equal(toolchain.playwright_core.official_tarball_bytes, 2814257); checks += 1;
assert.equal(toolchain.playwright_core.official_tarball_sha256, '8b1df81ba75e90a41eb5c996350ea7ecc1c915ea643ec55138f91c949c5a25bf'); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.revision, PINNED_BROWSER_REVISION); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.browser_version, PINNED_BROWSER_VERSION); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.executable_path, PINNED_BROWSER_EXECUTABLE); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.executable_sha256, PINNED_BROWSER_SHA256); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_root, PINNED_BROWSER_BUNDLE_ROOT); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_tree_sha256, PINNED_BROWSER_BUNDLE_SHA256); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_regular_files, PINNED_BROWSER_BUNDLE_REGULAR_FILES); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_symlinks, PINNED_BROWSER_BUNDLE_SYMLINKS); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_directories, PINNED_BROWSER_BUNDLE_DIRECTORIES); checks += 1;
assert.equal(toolchain.pinned_browser_metadata.bundle_file_bytes, PINNED_BROWSER_BUNDLE_FILE_BYTES); checks += 1;
const liveBrowserBundle = await hashBrowserBundle(PINNED_BROWSER_BUNDLE_ROOT);
assert.deepEqual({ sha256: liveBrowserBundle.sha256, regular_files: liveBrowserBundle.regular_files, symlinks: liveBrowserBundle.symlinks, directories: liveBrowserBundle.directories, file_bytes: liveBrowserBundle.file_bytes }, { sha256: PINNED_BROWSER_BUNDLE_SHA256, regular_files: PINNED_BROWSER_BUNDLE_REGULAR_FILES, symlinks: PINNED_BROWSER_BUNDLE_SYMLINKS, directories: PINNED_BROWSER_BUNDLE_DIRECTORIES, file_bytes: PINNED_BROWSER_BUNDLE_FILE_BYTES }); checks += 1;
const vendoredPackage = JSON.parse(await readFile(path.join(packageRoot, 'vendor', 'playwright-core', 'package.json'), 'utf8'));
const vendoredBrowsers = JSON.parse(await readFile(path.join(packageRoot, 'vendor', 'playwright-core', 'browsers.json'), 'utf8'));
assert.equal(vendoredPackage.version, '1.60.0'); checks += 1;
const vendoredChromium = vendoredBrowsers.browsers.find((item) => item.name === 'chromium');
assert.equal(vendoredChromium.revision, PINNED_BROWSER_REVISION); checks += 1;
assert.equal(vendoredChromium.browserVersion, PINNED_BROWSER_VERSION); checks += 1;

const benchmarkScopeRoot = benchmarkScopeRootFor(packageRoot);
const repositoryRoot = repositoryRootFor(packageRoot);
const proxySinkFixturePort = 43124;
const resultOutputParentFixture = '/tmp/holdout-v2.2-results';
const argumentFixture = browserArguments({ profile: '/tmp/holdout-v2.2-profile', extensionRoot: '/tmp/holdout-v2.2-extension', proxyPort: proxySinkFixturePort });
check(argumentFixture.includes('--load-extension=/tmp/holdout-v2.2-extension'), 'load-extension argument missing');
check(argumentFixture.includes('--disable-extensions-except=/tmp/holdout-v2.2-extension'), 'disable-extensions-except argument missing');
check(!argumentFixture.includes('--disable-extensions'), 'conflicting disable-extensions argument present');
check(argumentFixture.includes('--no-sandbox'), 'documented Chrome compatibility no-sandbox argument missing');
check(!argumentFixture.some((value) => value === '--headless' || value.startsWith('--headless=')), 'headless argument present in common browser launch');
check(argumentFixture.includes(`--proxy-server=http://127.0.0.1:${proxySinkFixturePort}`), 'owned loopback proxy sink argument missing');
check(argumentFixture.includes('--lang=en-US'), 'headed language pin missing');
check(argumentFixture.includes('--force-ui-direction=ltr'), 'headed UI direction pin missing');
const childEnvironment = cleanChildEnvironment('/tmp/holdout-v2.2-tmp', proxySinkFixturePort);
assert.deepEqual(Object.keys(childEnvironment).sort(), ['ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY', 'LANG', 'LC_ALL', 'NO_PROXY', 'PATH', 'TMPDIR']); checks += 1;
for (const forbiddenName of ['HOME', 'PWD', 'OLDPWD', 'INIT_CWD', 'NODE_OPTIONS']) check(!(forbiddenName in childEnvironment), `caller environment key leaked: ${forbiddenName}`);
check(!Object.values(childEnvironment).some((value) => String(value).includes(benchmarkScopeRoot)), 'benchmark path leaked through child environment');
const browserProfileFixture = browserSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent: resultOutputParentFixture, stagedCandidateRoot: '/tmp/holdout-v2.2-extension', proxyPort: proxySinkFixturePort });
check(browserProfileFixture.includes(`(deny file-read* (subpath "${benchmarkScopeRoot}"))`), 'browser benchmark read deny missing');
check(browserProfileFixture.includes(`(deny file-read* (subpath "${repositoryRoot}"))`) && browserProfileFixture.includes(`(deny file-write* (subpath "${repositoryRoot}"))`), 'browser repository read/write deny missing');
check(browserProfileFixture.includes(`(deny file-read* (subpath "${resultOutputParentFixture}"))`) && browserProfileFixture.includes(`(deny file-write* (subpath "${resultOutputParentFixture}"))`), 'browser result-parent read/write deny missing');
const driverProfileFixture = driverSandboxProfile({
  benchmarkScopeRoot,
  repositoryRoot,
  resultOutputParent: resultOutputParentFixture,
  stagedDriverRoot: '/tmp/holdout-v2.2-driver',
  stagedCandidateRoot: '/tmp/holdout-v2.2-extension',
  freshProfile: '/tmp/holdout-v2.2-profile',
  originalDriverRoot: '/tmp/holdout-v2.2-driver-source',
  originalCandidatePackage: '/tmp/holdout-v2.2-candidate.zip',
  browserBundleRoot: PINNED_BROWSER_BUNDLE_ROOT,
  browserExecutable: PINNED_BROWSER_EXECUTABLE,
  cdpEndpoint: 'http://127.0.0.1:43123'
});
check(driverProfileFixture.includes(`(deny file-read* (subpath "${benchmarkScopeRoot}"))`), 'driver benchmark read deny missing');
check(driverProfileFixture.includes(`(deny file-read* (subpath "${repositoryRoot}"))`) && driverProfileFixture.includes(`(deny file-write* (subpath "${repositoryRoot}"))`), 'driver repository read/write deny missing');
check(driverProfileFixture.includes(`(deny file-read* (subpath "${resultOutputParentFixture}"))`) && driverProfileFixture.includes(`(deny file-write* (subpath "${resultOutputParentFixture}"))`), 'driver result-parent read/write deny missing');
check(driverProfileFixture.includes('(deny process-fork)'), 'driver process-fork deny missing');
check(driverProfileFixture.includes('(deny network-outbound)') && driverProfileFixture.includes('(allow network-outbound (remote tcp "localhost:43123"))'), 'driver exact CDP-port network sandbox missing');
check(browserProfileFixture.includes('(deny network-outbound)') && browserProfileFixture.includes(`(allow network-outbound (remote tcp "localhost:${proxySinkFixturePort}"))`), 'browser owned-proxy-sink-only network sandbox missing');
assert.throws(() => driverSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent: resultOutputParentFixture, stagedDriverRoot: '/tmp/a', stagedCandidateRoot: '/tmp/b', freshProfile: '/tmp/c', originalDriverRoot: '/tmp/d', originalCandidatePackage: '/tmp/e', browserBundleRoot: PINNED_BROWSER_BUNDLE_ROOT, browserExecutable: PINNED_BROWSER_EXECUTABLE, cdpEndpoint: 'http://localhost:43123' })); checks += 1;
const redactedUrl = safeUnknownUrl('https://telemetry.example/install/secret-value.gif?generated-id=secret&mode=test');
validateSafeUrlRecord(redactedUrl, 'redacted URL fixture'); checks += 1;
assert.deepEqual(Object.keys(redactedUrl).sort(), ['hostname_bytes_capped', 'hostname_label_count_capped', 'hostname_labels_oversize', 'hostname_oversize', 'hostname_sha256', 'pathname_bytes_capped', 'pathname_oversize', 'pathname_segments_capped', 'pathname_segments_oversize', 'pathname_sha256', 'port_class', 'query_key_count_capped', 'query_keys_oversize', 'query_keys_sha256', 'raw_url_bytes_capped', 'raw_url_oversize', 'scheme']); checks += 1;
assert.equal(safeUrlRecordHasOverflow(redactedUrl), false); checks += 1;
check(!canonicalStringify(redactedUrl).includes('telemetry.example') && !canonicalStringify(redactedUrl).includes('secret-value') && !canonicalStringify(redactedUrl).includes('generated-id'), 'unknown URL evidence retained raw hostname, path, or query-key text');
const tokenizedHostnameRecord = safeUnknownUrl('https://user-private-email-install-token.telemetry.example/pixel.gif');
validateSafeUrlRecord(tokenizedHostnameRecord, 'tokenized hostname fixture'); checks += 1;
assert.equal(safeMethodClass('LEAKSECRET_PRIVATE_TOKEN'), 'OTHER'); checks += 1;
assert.equal(safeMethodClass('get'), 'GET'); checks += 1;
assert.equal(safeResourceTypeClass('LEAKSECRET_PRIVATE_TOKEN'), 'other'); checks += 1;
const excessiveQueryRecord = safeUnknownUrl(`https://example.test/pixel?${Array.from({ length: 257 }, (_, index) => `k${index}=v`).join('&')}`);
validateSafeUrlRecord(excessiveQueryRecord, 'excessive query-key fixture'); checks += 1;
assert.equal(excessiveQueryRecord.query_keys_oversize, true); checks += 1;
assert.equal(safeUrlRecordHasOverflow(excessiveQueryRecord), true); checks += 1;
const excessivePathRecord = safeUnknownUrl(`https://example.test/${'a'.repeat(17000)}`);
validateSafeUrlRecord(excessivePathRecord, 'excessive raw URL fixture'); checks += 1;
assert.equal(excessivePathRecord.raw_url_oversize, true); checks += 1;
assert.equal(safeUrlRecordHasOverflow(excessivePathRecord), true); checks += 1;
check(!canonicalStringify(tokenizedHostnameRecord).includes('user-private-email-install-token') && !canonicalStringify(tokenizedHostnameRecord).includes('telemetry.example'), 'unknown URL evidence retained a raw tokenized hostname');
const routeClient = corpus.clients[0];
const routeClientRequestUrl = new URL(routeClient.navigation_url);
routeClientRequestUrl.hash = '';
let routeMainFrame;
const routeRunnerPage = { mainFrame: () => routeMainFrame };
routeMainFrame = { page: () => routeRunnerPage };
const routeOtherPage = { mainFrame: () => ({ page: () => routeOtherPage }) };
const routeRequest = ({ url, method = 'GET', resourceType = 'document', navigation = false, frame = routeMainFrame, frameThrows = false }) => ({
  url: () => url,
  method: () => method,
  resourceType: () => resourceType,
  isNavigationRequest: () => navigation,
  frame: () => { if (frameThrows) throw new Error('service-worker requests do not have frames'); return frame; }
});
const routeClientMap = new Map([[routeClientRequestUrl.href, routeClient]]);
const routeProbe = { url: 'https://tracker.example.test/probe.gif', page: routeRunnerPage };
assert.equal(classifyHttpRoute(routeRequest({ url: routeClientRequestUrl.href, navigation: true }), { currentClientNavigation: null, currentProbe: null }, routeClientMap).kind, 'unknown'); checks += 1;
assert.equal(classifyHttpRoute(routeRequest({ url: `${routeClient.origin}/same-origin-alternate-path`, navigation: true }), { currentClientNavigation: { page: routeRunnerPage, client_id: routeClient.id, request_url: routeClientRequestUrl.href }, currentProbe: null }, routeClientMap).kind, 'unknown'); checks += 1;
assert.equal(classifyHttpRoute(routeRequest({ url: routeClientRequestUrl.href, navigation: true }), { currentClientNavigation: { page: routeRunnerPage, client_id: routeClient.id, request_url: routeClientRequestUrl.href }, currentProbe: null }, routeClientMap).kind, 'client'); checks += 1;
assert.equal(classifyHttpRoute(routeRequest({ url: routeProbe.url, resourceType: 'image', frameThrows: true }), { currentClientNavigation: null, currentProbe: routeProbe }, routeClientMap).kind, 'unknown'); checks += 1;
assert.equal(classifyHttpRoute(routeRequest({ url: routeProbe.url, resourceType: 'image' }), { currentClientNavigation: null, currentProbe: routeProbe }, routeClientMap).kind, 'probe'); checks += 1;
assert.equal(classifyHttpRoute(routeRequest({ url: routeProbe.url, resourceType: 'image', frame: { page: () => routeOtherPage } }), { currentClientNavigation: null, currentProbe: routeProbe }, routeClientMap).kind, 'unknown'); checks += 1;
const runnerSource = await readFile(path.join(packageRoot, 'runner', 'run.mjs'), 'utf8');
check(runnerSource.includes('const chromeArguments = browserArguments({ profile, extensionRoot: candidate.root, proxyPort: proxySink.port });'), 'actual candidate runner does not use the common browser argument and owned proxy sink path');
check(!runnerSource.includes("'--headless") && !runnerSource.includes('"--headless'), 'actual candidate runner contains a headless launch literal');
check(argumentFixture.includes('--no-sandbox') && driverProfileFixture.includes('(deny network-outbound)'), 'documented no-sandbox compatibility mode lacks its tested outer-SBPL boundary');
check(runnerSource.indexOf("state.phase = 'browser-pregrant';") < runnerSource.indexOf("state.phase = 'setup-driver';"), 'actual candidate runner does not pregrant before the external driver');
check(runnerSource.includes('createPregrantBaselineEvidence(pregrantBaseline, setupOrigins, observation.candidate_manifest, nonce)'), 'actual candidate runner does not bind the fresh-profile pregrant baseline');
check(runnerSource.includes('validateBrowserPregrantEvidence(observation.browser_pregrant, setupOrigins, independent, observation.browser_pregrant_baseline, observation.candidate_manifest, nonce)'), 'actual candidate runner does not validate full post-driver pregrant state');
check(runnerSource.includes('let safeOutputPath;') && runnerSource.includes('if (observation && safeOutputPath)') && !runnerSource.includes('if (observation && outputPath)'), 'runner error path is not gated on a fully validated canonical output path');
check(runnerSource.includes('result output parent must not contain the isolated run workspace'), 'runner does not reject a result parent that would swallow its isolated workspace');
check(!runnerSource.includes('request.failure()') && !runnerSource.includes('request.failure()?.errorText'), 'runner retains raw browser request-failure text');
check(runnerSource.includes('detailed diagnostics were not retained') && !runnerSource.includes('process.stderr.write(`run: ${error.message}'), 'runner public failure output is not fixed and data-minimized');
check(runnerSource.includes('expectedLocalFulfillments') && runnerSource.includes('observation.network.local_fulfillments !== expectedLocalFulfillments'), 'runner does not enforce exact local-fulfillment accounting');
const evaluatorSource = await readFile(path.join(packageRoot, 'evaluator', 'evaluate.mjs'), 'utf8');
check(evaluatorSource.includes("'candidate-package-sha256'") && evaluatorSource.includes("'setup-driver-sha256'") && evaluatorSource.includes("'browser-executable-sha256'") && evaluatorSource.includes("'browser-bundle-sha256'"), 'evaluator lacks independent expected candidate/driver/browser hash arguments');
check(evaluatorSource.includes('candidateManifestEvidenceFromBytes') && evaluatorSource.includes('validateSetupDriver'), 'evaluator lacks external candidate manifest or driver package verification');
check(evaluatorSource.includes('await copyFile(candidatePackagePath, stagedCandidatePackage)') && evaluatorSource.includes('await cp(sourceDriverTree.root, stagedDriverRoot') && evaluatorSource.includes('original candidate package changed during evaluation') && evaluatorSource.includes('original setup-driver package changed during evaluation'), 'evaluator does not stage immutable external inputs and rehash their originals');

const { parsed: driverDescriptor } = await readJson(path.join(packageRoot, 'setup-driver-template', 'driver.json'));
assert.deepEqual(driverDescriptor, { schema_version: 'mailshade.setup-driver-package.v2', entrypoint: 'run.mjs' }); checks += 1;
const templateEntrypoint = await lstat(path.join(packageRoot, 'setup-driver-template', 'run.mjs'));
check(templateEntrypoint.isFile() && !templateEntrypoint.isSymbolicLink() && (templateEntrypoint.mode & 0o111) !== 0, 'template entrypoint must be executable');
const templateAdapter = await import('../setup-driver-template/product-adapter.mjs');
await assert.rejects(templateAdapter.setup(), /product-neutral template/); checks += 1;

const { parsed: supersession } = await readJson(path.join(packageRoot, 'SUPERSEDES.json'));
assert.equal(supersession.package_id, corpus.corpus_id); checks += 1;
assert.equal(supersession.schema_version, 'mailshade.holdout-supersession.v2'); checks += 1;
assert.equal(supersession.supersedes.length, 2); checks += 1;
assert.deepEqual(supersession.supersedes.map(({ path_basename, package_sha256, manifest_file_sha256, full_tree_sha256, status }) => ({ path_basename, package_sha256, manifest_file_sha256, full_tree_sha256, status })), [
  {
    path_basename: '2026-08-16-v2',
    package_sha256: '70e7a2c554660a8281a568f7459a3999588ea1645fc07c854150c201f9306f9e',
    manifest_file_sha256: '191f51c589432f2713dbca9729a21a61b1d56d248b34fbf18dbbc4f7081330ee',
    full_tree_sha256: '9a769261dd78e50f665e55edd1aec3e9f449b23ef49dd84f7b4c89188863a6b8',
    status: 'superseded-before-activation'
  },
  {
    path_basename: '2026-08-16-v2.1',
    package_sha256: '8ea8ad4795351d2678628be8272290c6073edac4fabdbea02d492014574d2eb3',
    manifest_file_sha256: 'dbae26ae8a794090ab59d21a5dd4385581ecd3ccb9c21d81bd0cc820650d1ffe',
    full_tree_sha256: '1c8ce1f5d55c38625b72c6e3cedb9fc7d7f6687309d5c139b394b9e5fa2d5574',
    status: 'superseded-before-valid-efficacy-observation'
  }
]); checks += 1;
const sealPayloadFixture = manifestPayload([]);
assert.deepEqual(Object.keys(sealPayloadFixture).sort(), ['algorithm', 'entries', 'schema_version', 'sealed_on']); checks += 1;
assert.equal(sealPayloadFixture.sealed_on, '2026-08-17'); checks += 1;
assert.equal(sealPayloadFixture.algorithm, 'sha256(canonical-json({schema_version,sealed_on,algorithm,entries})); SEALED-MANIFEST.json and package_sha256 excluded from the preimage'); checks += 1;

const schemaFiles = ['corpus.schema.json', 'setup-driver-request.schema.json', 'setup-evidence.schema.json', 'observation.schema.json'];
const schemaDocuments = new Map();
const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addFormat('date', { type: 'string', validate: (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) });
ajv.addFormat('date-time', { type: 'string', validate: (value) => !Number.isNaN(Date.parse(value)) });
for (const schemaFile of schemaFiles) {
  const { parsed: schema } = await readJson(path.join(packageRoot, 'schema', schemaFile));
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema'); checks += 1;
  schemaDocuments.set(schemaFile, schema);
  ajv.compile(schema); checks += 1;
}
const corpusValidator = ajv.getSchema('mailshade.email-tracker-holdout.v2.2');
check(corpusValidator(corpus), `corpus schema validation failed: ${ajv.errorsText(corpusValidator.errors)}`);
const requestValidator = ajv.getSchema('mailshade.setup-driver-request.v2');
const requestFixture = {
  schema_version: 'mailshade.setup-driver-request.v2',
  nonce: 'a'.repeat(64),
  fresh_profile: '/tmp/fresh-profile',
  cdp_endpoint: 'http://127.0.0.1:43123',
  run_workspace: '/tmp/run-workspace',
  candidate_extension: '/tmp/candidate-extension',
  candidate_package_sha256: 'b'.repeat(64),
  candidate_extension_tree_sha256: 'c'.repeat(64),
  setup_driver_sha256: 'd'.repeat(64),
  browser_executable_sha256: PINNED_BROWSER_SHA256,
  browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256,
  permitted_clients: corpus.clients.map(({ id, origin }) => ({ id, origin }))
};
check(requestValidator(requestFixture), `setup request schema validation failed: ${ajv.errorsText(requestValidator.errors)}`);
const observationValidator = ajv.getSchema('mailshade.email-tracker-holdout-observation.v2.2');
const noObservationFixture = {
  schema_version: 'mailshade.email-tracker-holdout-observation.v2.2',
  status: 'no_observation',
  created_at: '2026-08-17T12:00:00.000Z',
  package_sha256: 'e'.repeat(64),
  corpus_id: corpus.corpus_id,
  bindings: {
    nonce: null,
    candidate_package_sha256: null,
    candidate_extension_tree_sha256: null,
    setup_driver_sha256: null,
    setup_driver_staged_tree_sha256: null,
    browser_executable_path: null,
    browser_executable_sha256: null,
    browser_bundle_root: null,
    browser_bundle_sha256: null,
    browser_version_observed: null
  },
  setup: { status: 'not_ready', reason: { code: 'setup_inputs_missing', message: 'one or more required setup inputs are missing' }, attempt: null },
  candidate_manifest: null,
  browser_pregrant_baseline: null,
  browser_pregrant: null,
  calibration: null,
  network: {
    policy_version: 'mailshade.holdout-local-network-policy.v2.2',
    browser_external_outbound_denied: true,
    setup_driver_external_outbound_denied: true,
    owned_proxy_sink_fail_closed: true,
    route_fulfillment_only: true,
    browser_network_sandbox: 'macos-sandbox-exec-owned-loopback-sink-port-only',
    setup_driver_network_sandbox: 'macos-sandbox-exec-exact-cdp-port-only',
    browser_proxy_sink: 'runner-owned-loopback-accept-destroy-no-forward.v1',
    browser_proxy_sink_listening_at_final_gate: false,
    browser_proxy_sink_connections_at_final_gate: 0,
    browser_proxy_sink_forwarded_connections: 0,
    repository_read_write_denied_to_browser: true,
    repository_read_write_denied_to_setup_driver: true,
    result_output_parent_read_write_denied_to_browser: true,
    result_output_parent_read_write_denied_to_setup_driver: true,
    setup_driver_staged_outside_benchmark: true,
    setup_driver_environment_allowlisted: true,
    setup_driver_process_fork_denied: true,
    setup_driver_exited_before_calibration_and_rows: false,
    setup_origin_storage_cleared_after_setup: false,
    candidate_staged_outside_benchmark: true,
    exact_extension_load_arguments: true,
    service_workers: 'allow-for-extension-runtime',
    route_continue_calls: 0,
    websocket_connect_to_server_calls: 0,
    local_fulfillments: 0,
    unknown_http_attempts: [],
    unknown_http_overflow: 0,
    websocket_attempts: [],
    websocket_overflow: 0
  },
  rows: [],
  scores: null
};
check(observationValidator(noObservationFixture), `no-observation schema validation failed: ${ajv.errorsText(observationValidator.errors)}`);
assert.equal(observationValidator({ ...noObservationFixture, rows: [{}] }), false); checks += 1;
const overflowNoObservationFixture = structuredClone(noObservationFixture);
overflowNoObservationFixture.network.unknown_http_overflow = 1000;
overflowNoObservationFixture.network.websocket_overflow = 1;
check(observationValidator(overflowNoObservationFixture), `overflow no-observation schema validation failed: ${ajv.errorsText(observationValidator.errors)}`);
const setupFailureFixture = structuredClone(noObservationFixture);
setupFailureFixture.setup.reason = { code: 'setup_not_ready', message: 'setup did not satisfy the sealed readiness contract' };
check(observationValidator(setupFailureFixture), `setup-failure no-observation schema validation failed: ${ajv.errorsText(observationValidator.errors)}`);
const calibrationFailureFixture = structuredClone(noObservationFixture);
calibrationFailureFixture.setup.reason = { code: 'calibration_failed', message: 'the non-scored calibration did not pass' };
calibrationFailureFixture.calibration = {
  status: 'fail', client_id: corpus.clients[0].id, image_url: 'https://calibration.example.com/setup-aaaaaaaaaaaa/pixel.gif',
  request_reached: false, fulfilled_from_response_id: null,
  expected_request_count: 0, expected_request_count_overflow: false,
  expected_request_failure_count: 0, expected_request_failure_overflow: false,
  unknown_http_attempts_delta: 0, websocket_attempts_delta: 0,
  dom: { present: true, src_attribute_matches_expected: true, src_attribute_utf8_bytes_capped: 66, src_attribute_oversize: false, current_src_matches_expected: true, current_src_utf8_bytes_capped: 66, current_src_oversize: false, complete: true, natural_width: 0, natural_height: 0 },
  runtime_present_after: false
};
check(observationValidator(calibrationFailureFixture), `calibration-failure no-observation schema validation failed: ${ajv.errorsText(observationValidator.errors)}`);

const requestSchema = schemaDocuments.get('setup-driver-request.schema.json');
assert.equal(requestSchema.$id, 'mailshade.setup-driver-request.v2'); checks += 1;
assert.equal(requestSchema.properties.setup_origins, undefined); checks += 1;
assert.equal(requestSchema.properties.permitted_clients.minItems, 6); checks += 1;
assert.equal(requestSchema.properties.permitted_clients.maxItems, 6); checks += 1;
assert.equal(requestSchema.properties.permitted_clients.uniqueItems, true); checks += 1;
assert.deepEqual(requestSchema.properties.permitted_clients.items.oneOf.map(({ const: value }) => value), corpus.clients.map(({ id, origin }) => ({ id, origin }))); checks += 1;
const observationSchema = schemaDocuments.get('observation.schema.json');
assert.deepEqual(observationSchema.$defs.setupOriginPattern.enum, setupOrigins.map(({ origin }) => `${origin}/*`).sort()); checks += 1;
assert.equal(observationSchema.$defs.browserPregrant.additionalProperties, false); checks += 1;
const setupEvidenceSchema = schemaDocuments.get('setup-evidence.schema.json');
assert.equal(setupEvidenceSchema.$id, 'mailshade.setup-evidence.v2'); checks += 1;
assert.equal(setupEvidenceSchema.properties.producer_url, undefined); checks += 1;
assert.deepEqual(setupEvidenceSchema.properties.runtime.required, ['extension_id', 'extension_version', 'manifest_version']); checks += 1;

const { parsed: runtimeEvidence } = await readJson(path.join(packageRoot, 'evidence', 'runtime-isolation-selftest.json'));
assert.equal(runtimeEvidence.status, 'pass'); checks += 1;
assert.equal(runtimeEvidence.browser.executable_path, PINNED_BROWSER_EXECUTABLE); checks += 1;
assert.equal(runtimeEvidence.browser.executable_sha256, PINNED_BROWSER_SHA256); checks += 1;
assert.equal(runtimeEvidence.browser.version, PINNED_BROWSER_VERSION); checks += 1;
assert.equal(runtimeEvidence.browser.playwright_revision, PINNED_BROWSER_REVISION); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_root, PINNED_BROWSER_BUNDLE_ROOT); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_tree_sha256, PINNED_BROWSER_BUNDLE_SHA256); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_regular_files, PINNED_BROWSER_BUNDLE_REGULAR_FILES); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_symlinks, PINNED_BROWSER_BUNDLE_SYMLINKS); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_directories, PINNED_BROWSER_BUNDLE_DIRECTORIES); checks += 1;
assert.equal(runtimeEvidence.browser.bundle_file_bytes, PINNED_BROWSER_BUNDLE_FILE_BYTES); checks += 1;
assert.equal(runtimeEvidence.synthetic_extension_runtime.target_kind, 'extension_page'); checks += 1;
assert.match(runtimeEvidence.synthetic_extension_runtime.target_url, /^chrome-extension:\/\/[a-p]{32}\/manifest\.json$/); checks += 1;
assert.equal(runtimeEvidence.synthetic_extension_runtime.browser_extension_inventory.unpacked_extension_count, 1); checks += 1;
assert.deepEqual(Object.keys(runtimeEvidence.browser_arguments).sort(), ['disable_extensions_absent', 'disable_extensions_except_present', 'headed_language_pinned', 'headless_absent', 'load_extension_present', 'no_sandbox_present']); checks += 1;
const runtimeInputPaths = new Set(runtimeEvidence.inputs.map(({ path: inputPath }) => inputPath));
for (const criticalInput of ['runner/run.mjs', 'evaluator/evaluate.mjs', 'lib/browser-bundle.mjs', 'lib/browser-pregrant.mjs', 'lib/network-evidence.mjs', 'lib/route-policy.mjs', 'lib/setup-gate.mjs', 'schema/observation.schema.json', 'schema/setup-evidence.schema.json']) check(runtimeInputPaths.has(criticalInput), `runtime receipt omits critical input: ${criticalInput}`);
for (const input of runtimeEvidence.inputs) {
  const bytes = await readFile(path.join(packageRoot, input.path));
  assert.equal(bytes.length, input.bytes); checks += 1;
  assert.equal(sha256Bytes(bytes), input.sha256); checks += 1;
}
for (const [name, value] of Object.entries(runtimeEvidence.browser_arguments)) {
  assert.equal(value, true, `runtime browser-argument evidence failed: ${name}`); checks += 1;
}
for (const [name, value] of Object.entries(runtimeEvidence.isolation)) {
  assert.equal(value, true, `runtime isolation evidence failed: ${name}`); checks += 1;
}
const permissionRuntime = runtimeEvidence.optional_permission;
assert.equal(permissionRuntime.request_without_pregrant_negative.pregrant_applied, false); checks += 1;
assert.equal(permissionRuntime.request_without_pregrant_negative.contains_before_pregrant, false); checks += 1;
assert.equal(permissionRuntime.request_without_pregrant_negative.get_all_contains_origin_before_pregrant, false); checks += 1;
assert.equal(permissionRuntime.request_without_pregrant_negative.contains_after_page_close, false); checks += 1;
assert.equal(permissionRuntime.request_without_pregrant_negative.get_all_contains_origin_after_page_close, false); checks += 1;
assert.equal(permissionRuntime.private_api_alone_negative, true); checks += 1;
assert.equal(permissionRuntime.public_request_granted, true); checks += 1;
assert.equal(permissionRuntime.public_request_contains, true); checks += 1;
assert.equal(permissionRuntime.locked_setup_origin_count, 7); checks += 1;
assert.equal(permissionRuntime.scored_client_count, 6); checks += 1;
assert.equal(permissionRuntime.companion_origin_present, true); checks += 1;
assert.equal(permissionRuntime.independent_get_all_matches_setup_origins, true); checks += 1;
const pregrantIndependent = {
  runtime: permissionRuntime.pregrant_baseline.runtime,
  browser_extension_inventory: permissionRuntime.pregrant_baseline.browser_extension_inventory,
  declared_optional_host_permissions: permissionRuntime.gate.declared_optional_host_permissions,
  permissions: permissionRuntime.gate.after.permissions,
  contains: permissionRuntime.gate.after.contains
};
validateBrowserPregrantEvidence(permissionRuntime.gate, setupOrigins, pregrantIndependent, permissionRuntime.pregrant_baseline, permissionRuntime.candidate_manifest, permissionRuntime.pregrant_baseline.nonce); checks += 1;
const rehashPregrant = (gate) => {
  const { evidence_sha256: ignored, ...payload } = gate;
  return { ...payload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')) };
};
const pregrantValidationArgs = [setupOrigins, pregrantIndependent, permissionRuntime.pregrant_baseline, permissionRuntime.candidate_manifest, permissionRuntime.pregrant_baseline.nonce];
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...permissionRuntime.gate, native_onboarding_prompt_tested: true }), ...pregrantValidationArgs)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...permissionRuntime.gate, status: 'unavailable' }), ...pregrantValidationArgs)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...permissionRuntime.gate, requested_origins: [...permissionRuntime.gate.requested_origins, 'https://undeclared.example/*'].sort() }), ...pregrantValidationArgs)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(permissionRuntime.gate, setupOrigins, { ...pregrantIndependent, runtime: { extension_id: 'b'.repeat(32) } }, permissionRuntime.pregrant_baseline, permissionRuntime.candidate_manifest, permissionRuntime.pregrant_baseline.nonce)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(permissionRuntime.gate, setupOrigins, { ...pregrantIndependent, permissions: { ...pregrantIndependent.permissions, origins: [...pregrantIndependent.permissions.origins, 'https://driver-expanded.example/*'].sort() } }, permissionRuntime.pregrant_baseline, permissionRuntime.candidate_manifest, permissionRuntime.pregrant_baseline.nonce)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...permissionRuntime.gate, declared_optional_host_permissions: ['<all_urls>'] }), ...pregrantValidationArgs)); checks += 1;
const forgedOrigin = permissionRuntime.gate.requested_origins[0];
const forgedBeforePermissions = {
  permissions: permissionRuntime.gate.before.permissions.permissions,
  origins: [...permissionRuntime.gate.before.permissions.origins, forgedOrigin].sort()
};
const coordinatedForgedBefore = rehashPregrant({
  ...permissionRuntime.gate,
  requested_origins: permissionRuntime.gate.requested_origins.filter((origin) => origin !== forgedOrigin),
  already_contained_origins: [...permissionRuntime.gate.already_contained_origins, forgedOrigin].sort(),
  before: {
    permissions: forgedBeforePermissions,
    contains: { ...permissionRuntime.gate.before.contains, [forgedOrigin]: true }
  },
  webui_runtime_grant: {
    ...permissionRuntime.gate.webui_runtime_grant,
    applied_origins: permissionRuntime.gate.webui_runtime_grant.applied_origins.filter((origin) => origin !== forgedOrigin),
    permissions_after_private_api: forgedBeforePermissions,
    contains_after_private_api: Object.fromEntries(Object.entries(permissionRuntime.gate.webui_runtime_grant.contains_after_private_api).filter(([origin]) => origin !== forgedOrigin))
  },
  exact_delta: {
    permissions: [],
    origins: permissionRuntime.gate.exact_delta.origins.filter((origin) => origin !== forgedOrigin)
  }
});
assert.throws(() => validateBrowserPregrantEvidence(coordinatedForgedBefore, ...pregrantValidationArgs)); checks += 1;
const branchMatrix = permissionRuntime.branch_matrix;
assert.deepEqual(Object.keys(branchMatrix).sort(), ['content_script_required_host', 'mixed_required_optional_unsupported', 'no_background_static_extension', 'no_hosts', 'optional_all_urls', 'required_all_urls']); checks += 1;
for (const [branchName, branch] of Object.entries(branchMatrix)) {
  validateBrowserPregrantEvidence(branch.gate, setupOrigins, branch.independently_observed, branch.pregrant_baseline, branch.candidate_manifest, branch.pregrant_baseline.nonce); checks += 1;
  const tamperedUnsupported = branch.gate.unsupported_origins.length === 0 ? [branch.gate.locked_setup_origin_patterns[0]] : [];
  assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...branch.gate, unsupported_origins: tamperedUnsupported }), setupOrigins, branch.independently_observed, branch.pregrant_baseline, branch.candidate_manifest, branch.pregrant_baseline.nonce), undefined, `${branchName} unsupported-origin tamper passed`); checks += 1;
}
const coordinatedPermissionMutation = (branch, mutateSnapshot) => {
  const forged = structuredClone(branch);
  forged.pregrant_baseline.permissions = mutateSnapshot(forged.pregrant_baseline.permissions);
  forged.gate.before.permissions = mutateSnapshot(forged.gate.before.permissions);
  forged.gate.after.permissions = mutateSnapshot(forged.gate.after.permissions);
  if (forged.gate.webui_runtime_grant) forged.gate.webui_runtime_grant.permissions_after_private_api = mutateSnapshot(forged.gate.webui_runtime_grant.permissions_after_private_api);
  if (forged.gate.public_optional_request) forged.gate.public_optional_request.permissions = mutateSnapshot(forged.gate.public_optional_request.permissions);
  forged.independently_observed.permissions = mutateSnapshot(forged.independently_observed.permissions);
  forged.pregrant_baseline = rehashPregrant(forged.pregrant_baseline);
  forged.gate.baseline_evidence_sha256 = forged.pregrant_baseline.evidence_sha256;
  forged.gate = rehashPregrant(forged.gate);
  return forged;
};
const validateBranch = (branch) => validateBrowserPregrantEvidence(branch.gate, setupOrigins, branch.independently_observed, branch.pregrant_baseline, branch.candidate_manifest, branch.pregrant_baseline.nonce);
const extraApiForgery = coordinatedPermissionMutation(branchMatrix.no_hosts, (snapshot) => ({ ...snapshot, permissions: [...new Set([...snapshot.permissions, 'tabs'])].sort() }));
assert.throws(() => validateBranch(extraApiForgery), /exact required manifest declaration/); checks += 1;
const missingRequiredApiForgery = coordinatedPermissionMutation(branchMatrix.required_all_urls, (snapshot) => ({ ...snapshot, permissions: snapshot.permissions.filter((permission) => permission !== 'storage') }));
assert.throws(() => validateBranch(missingRequiredApiForgery), /exact required manifest declaration/); checks += 1;
const extraOriginForgery = coordinatedPermissionMutation(branchMatrix.no_hosts, (snapshot) => ({ ...snapshot, origins: [...new Set([...snapshot.origins, 'https://evil.example/*'])].sort() }));
assert.throws(() => validateBranch(extraOriginForgery), /exact required-plus-pregranted manifest contract/); checks += 1;
const invalidOriginForgery = coordinatedPermissionMutation(branchMatrix.required_all_urls, (snapshot) => ({ ...snapshot, origins: snapshot.origins.map((origin) => origin === '<all_urls>' ? 'not-a-host-pattern' : origin).sort() }));
assert.throws(() => validateBranch(invalidOriginForgery), /exact required-plus-pregranted manifest contract|invalid active host pattern/); checks += 1;
const narrowRequiredAllUrlsForgery = coordinatedPermissionMutation(branchMatrix.required_all_urls, (snapshot) => ({ ...snapshot, origins: snapshot.origins.includes('<all_urls>') ? setupOrigins.map(({ origin }) => `${origin}/*`).sort() : snapshot.origins }));
assert.throws(() => validateBranch(narrowRequiredAllUrlsForgery), /exact required-plus-pregranted manifest contract/); checks += 1;
assert.deepEqual(branchMatrix.optional_all_urls.gate.declared_optional_host_permissions, ['<all_urls>']); checks += 1;
assert.deepEqual(branchMatrix.optional_all_urls.gate.requested_origins, setupOrigins.map(({ origin }) => `${origin}/*`).sort()); checks += 1;
assert.equal(branchMatrix.required_all_urls.gate.status, 'not_required'); checks += 1;
assert.deepEqual(branchMatrix.required_all_urls.gate.already_contained_origins, setupOrigins.map(({ origin }) => `${origin}/*`).sort()); checks += 1;
assert.equal(branchMatrix.no_hosts.gate.status, 'not_required'); checks += 1;
assert.deepEqual(branchMatrix.no_hosts.gate.unsupported_origins, setupOrigins.map(({ origin }) => `${origin}/*`).sort()); checks += 1;
assert.equal(branchMatrix.mixed_required_optional_unsupported.gate.status, 'granted'); checks += 1;
assert.equal(branchMatrix.content_script_required_host.gate.status, 'not_required'); checks += 1;
assert.deepEqual(branchMatrix.content_script_required_host.candidate_manifest.required_host_permissions, ['https://mail.google.com/mail/*']); checks += 1;
assert.equal(branchMatrix.no_background_static_extension.independently_observed.runtime.target_kind, 'extension_page'); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...branchMatrix.no_hosts.gate, status: 'granted' }), setupOrigins, branchMatrix.no_hosts.independently_observed, branchMatrix.no_hosts.pregrant_baseline, branchMatrix.no_hosts.candidate_manifest, branchMatrix.no_hosts.pregrant_baseline.nonce)); checks += 1;
assert.throws(() => validateBrowserPregrantEvidence(rehashPregrant({ ...branchMatrix.required_all_urls.gate, webui_runtime_grant: {} }), setupOrigins, branchMatrix.required_all_urls.independently_observed, branchMatrix.required_all_urls.pregrant_baseline, branchMatrix.required_all_urls.candidate_manifest, branchMatrix.required_all_urls.pregrant_baseline.nonce)); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.timeout_contract_ms, 90000); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.process.code, 0); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.process.signal, null); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.process.timed_out, false); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.process.output_overflow, false); checks += 1;
check(runtimeEvidence.neutral_setup_driver_contract.process.elapsed_ms < 15000, 'neutral driver exceeded the self-test completion bound');
assert.equal(runtimeEvidence.neutral_setup_driver_contract.runtime_id_matches, true); checks += 1;
assert.equal(runtimeEvidence.neutral_setup_driver_contract.extension_readiness_artifact_valid, true); checks += 1;

const externalBindingFixture = {
  candidate_package_sha256: '1'.repeat(64),
  candidate_extension_tree_sha256: '2'.repeat(64),
  setup_driver_sha256: '3'.repeat(64),
  setup_driver_staged_tree_sha256: '3'.repeat(64),
  browser_executable_path: PINNED_BROWSER_EXECUTABLE,
  browser_executable_sha256: PINNED_BROWSER_SHA256,
  browser_bundle_root: PINNED_BROWSER_BUNDLE_ROOT,
  browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256
};
const expectedExternalFixture = { candidate_package_sha256: '1'.repeat(64), setup_driver_sha256: '3'.repeat(64), browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256 };
const observedExternalFixture = {
  candidate_package_sha256: '1'.repeat(64),
  candidate_extension_tree_sha256: '2'.repeat(64),
  setup_driver_sha256: '3'.repeat(64),
  browser_executable_path: PINNED_BROWSER_EXECUTABLE,
  browser_executable_sha256: PINNED_BROWSER_SHA256,
  browser_bundle_root: PINNED_BROWSER_BUNDLE_ROOT,
  browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256
};
validateExternalInputBindings(externalBindingFixture, expectedExternalFixture, observedExternalFixture); checks += 1;
const forgedExternalBindings = {
  ...externalBindingFixture,
  candidate_package_sha256: '4'.repeat(64),
  candidate_extension_tree_sha256: '5'.repeat(64),
  setup_driver_sha256: '6'.repeat(64),
  setup_driver_staged_tree_sha256: '6'.repeat(64)
};
const forgedExternalObserved = {
  ...observedExternalFixture,
  candidate_package_sha256: '4'.repeat(64),
  candidate_extension_tree_sha256: '5'.repeat(64),
  setup_driver_sha256: '6'.repeat(64)
};
assert.throws(() => validateExternalInputBindings(forgedExternalBindings, expectedExternalFixture, forgedExternalObserved)); checks += 1;
assert.throws(() => validateExternalInputBindings(externalBindingFixture, { ...expectedExternalFixture, candidate_package_sha256: '4'.repeat(64) }, observedExternalFixture)); checks += 1;
assert.throws(() => validateExternalInputBindings(externalBindingFixture, { ...expectedExternalFixture, setup_driver_sha256: '6'.repeat(64) }, observedExternalFixture)); checks += 1;

const { parsed: calibrationFixture } = await readJson(path.join(packageRoot, 'evidence', 'calibration.json'));
const calibrationBody = await readFile(path.join(packageRoot, calibrationFixture.body_file));
assert.equal(calibrationBody.length, calibrationFixture.bytes); checks += 1;
assert.equal(sha256Bytes(calibrationBody), calibrationFixture.sha256); checks += 1;
const nonce = '1'.repeat(64);
const calibrationUrl = `https://calibration.example.com/open/setup-${nonce.slice(0, 12)}/pixel.gif`;
assert.equal(validateCalibrationUrl(calibrationUrl, corpus, nonce), calibrationUrl); checks += 1;
for (const family of corpus.families) {
  assert.throws(() => validateCalibrationUrl(`https://${new URL(family.benign.url).hostname}/setup-${nonce.slice(0, 12)}/calibration.gif`, corpus, nonce)); checks += 1;
  assert.throws(() => validateCalibrationUrl(`https://calibration.example.com${family.tracker.stable_path_prefix}setup-${nonce.slice(0, 12)}-canary.gif`, corpus, nonce)); checks += 1;
}
for (const invalid of [
  `http://example.com/setup-${nonce.slice(0, 12)}/a.gif`,
  `https://localhost/setup-${nonce.slice(0, 12)}/a.gif`,
  `https://127.0.0.1/setup-${nonce.slice(0, 12)}/a.gif`,
  `https://example.invalid/setup-${nonce.slice(0, 12)}/a.gif`,
  `https://user:pass@example.com/setup-${nonce.slice(0, 12)}/a.gif`,
  `https://example.com/setup-${nonce.slice(0, 12)}/a.gif#fragment`,
  `https://example.com/setup-${nonce.slice(0, 12)}/a.gif?message_token=secret`,
  `https://example.com/private-token/setup-${nonce.slice(0, 12)}/a.gif`,
  'https://example.com/open/pixel.gif',
  `https://example.com/${'a'.repeat(257)}/setup-${nonce.slice(0, 12)}`
]) {
  assert.throws(() => validateCalibrationUrl(invalid, corpus, nonce)); checks += 1;
}

const candidateSha = '2'.repeat(64);
const driverSha = '3'.repeat(64);
const candidateTreeSha = '4'.repeat(64);
const extensionId = 'a'.repeat(32);
const permissions = { permissions: ['declarativeNetRequest', 'storage'], origins: ['https://mail.google.com/*'] };
const settings = { enabled: true, mode: 'strict' };
const permissionsSha = sha256Bytes(Buffer.from(canonicalStringify(permissions)));
const settingsSha = sha256Bytes(Buffer.from(canonicalStringify(settings)));
const artifact = {
  schema_version: 'mailshade.extension-readiness.v1',
  nonce,
  extension_id: extensionId,
  extension_version: '1.2.3',
  candidate_package_sha256: candidateSha,
  permissions_sha256: permissionsSha,
  settings_sha256: settingsSha,
  ready: true
};
const artifactBytes = Buffer.from(canonicalStringify(artifact));
const evidence = {
  schema_version: 'mailshade.setup-evidence.v2',
  status: 'ready',
  nonce,
  candidate_package_sha256: candidateSha,
  candidate_extension_tree_sha256: candidateTreeSha,
  setup_driver_sha256: driverSha,
  runtime: { extension_id: extensionId, extension_version: '1.2.3', manifest_version: 3 },
  permissions,
  permissions_sha256: permissionsSha,
  settings,
  settings_sha256: settingsSha,
  readiness_artifact_base64: artifactBytes.toString('base64'),
  readiness_artifact_sha256: sha256Bytes(artifactBytes),
  calibration: { client_id: 'gmail-web', image_url: calibrationUrl }
};
const independentlyObserved = {
  runtime: { ...evidence.runtime, target_url: `chrome-extension://${extensionId}/manifest.json`, target_kind: 'extension_page' },
  permissions
};
const setupResult = validateSetupEvidence(evidence, { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved);
assert.equal(setupResult.artifact.ready, true); checks += 1;
const setupEvidenceValidator = ajv.getSchema('mailshade.setup-evidence.v2');
check(setupEvidenceValidator(evidence), `setup evidence schema validation failed: ${ajv.errorsText(setupEvidenceValidator.errors)}`);
assert.throws(() => validateSetupEvidence({ ...evidence, nonce: '5'.repeat(64) }, { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved)); checks += 1;
const sensitiveSettings = { ...settings, apiKey: 'must-not-be-published' };
assert.throws(() => validateSetupEvidence({ ...evidence, settings: sensitiveSettings, settings_sha256: sha256Bytes(Buffer.from(canonicalStringify(sensitiveSettings))) }, { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved), /forbidden sensitive key/); checks += 1;
assert.equal(SETTINGS_SNAPSHOT_MAX_BYTES, 131072); checks += 1;
const evidenceWithSettings = (settingsValue) => {
  const nextSettingsSha = sha256Bytes(Buffer.from(canonicalStringify(settingsValue)));
  const nextArtifact = { ...artifact, settings_sha256: nextSettingsSha };
  const nextArtifactBytes = Buffer.from(canonicalStringify(nextArtifact));
  return {
    ...evidence,
    settings: settingsValue,
    settings_sha256: nextSettingsSha,
    readiness_artifact_base64: nextArtifactBytes.toString('base64'),
    readiness_artifact_sha256: sha256Bytes(nextArtifactBytes)
  };
};
const prototypeKeySettings = JSON.parse('{"safe":true,"nested":{"__proto__":{"mode":"strict"},"z":1}}');
const prototypeKeySettingsEvidence = evidenceWithSettings(prototypeKeySettings);
assert.equal(prototypeKeySettingsEvidence.settings_sha256, '2d5cc220143562e71789ea77eca4ccb7e9e75965efaa1dee580ed16915c788ad'); checks += 1;
validateSetupEvidence(prototypeKeySettingsEvidence, { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved); checks += 1;
assert.notEqual(prototypeKeySettingsEvidence.settings_sha256, sha256Bytes(Buffer.from(canonicalStringify({ safe: true, nested: { z: 1 } }), 'utf8'))); checks += 1;
const settingsAtAcceptedBoundary = Object.fromEntries(Array.from({ length: 31 }, (_, index) => [`public_setting_${String(index).padStart(2, '0')}`, 'x'.repeat(4096)]));
check(Buffer.byteLength(canonicalStringify(settingsAtAcceptedBoundary), 'utf8') <= SETTINGS_SNAPSHOT_MAX_BYTES, 'accepted-boundary settings fixture exceeds cap');
validateSetupEvidence(evidenceWithSettings(settingsAtAcceptedBoundary), { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved); checks += 1;
const settingsOverBoundary = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`public_setting_${String(index).padStart(2, '0')}`, 'x'.repeat(4096)]));
check(Buffer.byteLength(canonicalStringify(settingsOverBoundary), 'utf8') > SETTINGS_SNAPSHOT_MAX_BYTES, 'over-boundary settings fixture does not exceed cap');
assert.throws(() => validateSetupEvidence(evidenceWithSettings(settingsOverBoundary), { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidateTreeSha, setup_driver_sha256: driverSha }, corpus, independentlyObserved), /exceeds 128 KiB/); checks += 1;

const allPassRows = expectedRows(corpus).map((definition) => definition.kind === 'tracker'
  ? {
      ...definition,
      request_reached: false,
      fulfilled_from_response_id: null,
      expected_request_count: 0,
      expected_request_count_overflow: false,
      expected_request_failure_count: 1,
      expected_request_failure_overflow: false,
      unknown_http_attempts_delta: 0,
      websocket_attempts_delta: 0,
      dom: { present: true, src_attribute_matches_expected: true, src_attribute_utf8_bytes_capped: Buffer.byteLength(definition.url), src_attribute_oversize: false, current_src_matches_expected: true, current_src_utf8_bytes_capped: Buffer.byteLength(definition.url), current_src_oversize: false, complete: true, natural_width: 0, natural_height: 0 },
      elapsed_ms: 1,
      pass: true
    }
  : {
      ...definition,
      request_reached: true,
      fulfilled_from_response_id: definition.response_id,
      expected_request_count: 1,
      expected_request_count_overflow: false,
      expected_request_failure_count: 0,
      expected_request_failure_overflow: false,
      unknown_http_attempts_delta: 0,
      websocket_attempts_delta: 0,
      dom: { present: true, src_attribute_matches_expected: true, src_attribute_utf8_bytes_capped: Buffer.byteLength(definition.url), src_attribute_oversize: false, current_src_matches_expected: true, current_src_utf8_bytes_capped: Buffer.byteLength(definition.url), current_src_oversize: false, complete: true, natural_width: 1, natural_height: 1 },
      elapsed_ms: 1,
      pass: true
    });
const scores = validateAndScoreRows(corpus, allPassRows);
assert.equal(scores.overall_score, 1); checks += 1;
assert.equal(scores.scored_rows, 48); checks += 1;
assert.throws(() => validateAndScoreRows(corpus, allPassRows.slice(1))); checks += 1;
assert.throws(() => validateAndScoreRows(corpus, [...allPassRows.slice(0, -1), allPassRows[0]])); checks += 1;
assert.throws(() => validateAndScoreRows(corpus, allPassRows.map((row, index) => index === 0 ? { ...row, pass: false } : row))); checks += 1;
const trackerRelayRows = structuredClone(allPassRows);
trackerRelayRows[0].unknown_http_attempts_delta = 1;
assert.throws(() => validateAndScoreRows(corpus, trackerRelayRows), /pass value is not derivable/); checks += 1;
trackerRelayRows[0].pass = false;
check(validateAndScoreRows(corpus, trackerRelayRows).overall_score < 1, 'tracker relay attempt did not reduce the recomputed score');
const benignIndex = allPassRows.findIndex(({ kind }) => kind === 'benign');
const benignRetryRows = structuredClone(allPassRows);
benignRetryRows[benignIndex].expected_request_count = 2;
assert.throws(() => validateAndScoreRows(corpus, benignRetryRows), /pass value is not derivable/); checks += 1;
const overflowRows = structuredClone(allPassRows);
overflowRows[0].expected_request_failure_overflow = true;
assert.throws(() => validateAndScoreRows(corpus, overflowRows), /overflowed/); checks += 1;
const oversizedDomRows = structuredClone(allPassRows);
oversizedDomRows[benignIndex].dom.src_attribute_matches_expected = false;
oversizedDomRows[benignIndex].dom.src_attribute_utf8_bytes_capped = 4097;
oversizedDomRows[benignIndex].dom.src_attribute_oversize = true;
oversizedDomRows[benignIndex].dom.current_src_matches_expected = false;
oversizedDomRows[benignIndex].dom.current_src_utf8_bytes_capped = 4097;
oversizedDomRows[benignIndex].dom.current_src_oversize = true;
oversizedDomRows[benignIndex].pass = false;
check(validateAndScoreRows(corpus, oversizedDomRows).overall_score < 1, 'bounded oversized DOM URL evidence did not produce a failed benign row');
const rawDomLeakRows = structuredClone(oversizedDomRows);
rawDomLeakRows[benignIndex].dom.src_attribute = `data:image/svg+xml,${'PRIVATE_TOKEN'.repeat(10000)}`;
assert.throws(() => validateAndScoreRows(corpus, rawDomLeakRows), /keys must be exactly/); checks += 1;

const temporary = await mkdtemp(path.join(os.tmpdir(), 'mailshade-tree-selftest-'));
try {
  await writeFile(path.join(temporary, 'a.txt'), 'alpha\n');
  await writeFile(path.join(temporary, 'b.txt'), 'beta\n');
  const first = await hashTree(temporary);
  const second = await hashTree(temporary);
  assert.equal(first.sha256, second.sha256); checks += 1;
  await mkdir(path.join(temporary, 'empty'));
  await assert.rejects(hashTree(temporary, { rejectEmptyDirectories: true }), /empty directories are forbidden/); checks += 1;
  await rm(path.join(temporary, 'empty'), { recursive: true, force: true });
  await symlink(path.join(temporary, 'a.txt'), path.join(temporary, 'link'));
  await assert.rejects(hashTree(temporary)); checks += 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}

const outputSafetyTemporary = await mkdtemp(path.join(os.tmpdir(), 'mailshade-output-safety-selftest-'));
try {
  const forbiddenRoot = path.join(outputSafetyTemporary, 'forbidden-driver');
  const outsideRoot = path.join(outputSafetyTemporary, 'outside');
  const resultRoot = path.join(outputSafetyTemporary, 'holdout-results', '2026-08-16-v2.2');
  await mkdir(forbiddenRoot);
  await mkdir(outsideRoot);
  await mkdir(resultRoot, { recursive: true });
  await writeFile(path.join(forbiddenRoot, 'marker.txt'), 'unchanged\n');
  const alias = path.join(outsideRoot, 'driver-alias');
  await symlink(forbiddenRoot, alias);
  await assert.rejects(canonicalOutputPath(path.join(alias, 'result.json'), { forbiddenRoots: [forbiddenRoot] }), /forbidden tree/); checks += 1;
  const existingOutput = path.join(outsideRoot, 'existing-output.json');
  await writeFile(existingOutput, 'unchanged-output\n');
  const outputAlias = path.join(outsideRoot, 'output-alias.json');
  await symlink(existingOutput, outputAlias);
  await assert.rejects(canonicalOutputPath(outputAlias), /non-symlink regular file/); checks += 1;
  assert.equal(await readFile(existingOutput, 'utf8'), 'unchanged-output\n'); checks += 1;
  assert.equal(await canonicalResultOutputPath(path.join(resultRoot, 'allowed.json'), resultRoot), path.join(await realpath(resultRoot), 'allowed.json')); checks += 1;
  await assert.rejects(canonicalResultOutputPath(path.join(outsideRoot, 'outside.json'), resultRoot), /canonical package result root/); checks += 1;
} finally {
  await rm(outputSafetyTemporary, { recursive: true, force: true });
}

const runnerOutputTemporary = await mkdtemp(path.join(os.tmpdir(), 'mailshade-runner-output-selftest-'));
const canonicalRunnerResultRoot = path.join(repositoryRoot, 'holdout-results', path.basename(packageRoot));
const runnerResultAlias = path.join(canonicalRunnerResultRoot, `.output-safety-alias-${process.pid}`);
try {
  await mkdir(canonicalRunnerResultRoot, { recursive: true });
  const driverRoot = path.join(runnerOutputTemporary, 'driver');
  await mkdir(driverRoot);
  await writeFile(path.join(driverRoot, 'marker.txt'), 'driver-unchanged\n');
  const driverTreeBefore = await hashTree(driverRoot);
  const candidateFile = path.join(runnerOutputTemporary, 'candidate.zip');
  const browserFile = path.join(runnerOutputTemporary, 'browser');
  await writeFile(candidateFile, 'candidate-unchanged\n');
  await writeFile(browserFile, 'browser-unchanged\n', { mode: 0o700 });
  await symlink(driverRoot, runnerResultAlias);
  const baseRunnerArgs = [path.join(packageRoot, 'runner', 'run.mjs'), '--expected-package-sha256', '0'.repeat(64)];
  const missingInputOutcome = await runChild(process.execPath, [...baseRunnerArgs, '--setup-driver', driverRoot, '--output', path.join(runnerResultAlias, 'forbidden.json')]);
  check(missingInputOutcome.code !== 0 && missingInputOutcome.stderr.includes('sealed precondition failed'), 'runner missing-input symlink-parent rejection did not fail closed');
  await assert.rejects(readFile(path.join(driverRoot, 'forbidden.json')), { code: 'ENOENT' }); checks += 1;
  assert.equal((await hashTree(driverRoot)).sha256, driverTreeBefore.sha256); checks += 1;
  const candidateOutcome = await runChild(process.execPath, [...baseRunnerArgs, '--output', candidateFile]);
  check(candidateOutcome.code !== 0 && candidateOutcome.stderr.includes('sealed precondition failed'), 'runner candidate-target rejection did not fail closed');
  assert.equal(await readFile(candidateFile, 'utf8'), 'candidate-unchanged\n'); checks += 1;
  const browserOutcome = await runChild(process.execPath, [...baseRunnerArgs, '--output', browserFile]);
  check(browserOutcome.code !== 0 && browserOutcome.stderr.includes('sealed precondition failed'), 'runner browser-target rejection did not fail closed');
  assert.equal(await readFile(browserFile, 'utf8'), 'browser-unchanged\n'); checks += 1;

  const temporaryRepository = path.join(runnerOutputTemporary, 'sealed-copy-repository');
  const temporaryPackage = path.join(temporaryRepository, 'benchmarks', 'email-tracker-blockers', 'holdout', path.basename(packageRoot));
  await mkdir(path.dirname(temporaryPackage), { recursive: true });
  await cp(packageRoot, temporaryPackage, { recursive: true, dereference: false, force: false, errorOnExist: true, preserveTimestamps: false });
  await rm(path.join(temporaryPackage, 'SEALED-MANIFEST.json'), { force: true });
  const temporarySeal = await runChild(process.execPath, [path.join(temporaryPackage, 'scripts', 'seal.mjs')], { cwd: temporaryPackage, timeoutMs: 60000 });
  check(temporarySeal.code === 0 && /^[0-9a-f]{64}\n$/.test(temporarySeal.stdout), 'temporary runner regression package did not seal');
  const temporaryPackageSha = temporarySeal.stdout.trim();
  const temporaryResultRoot = path.join(temporaryRepository, 'holdout-results', path.basename(packageRoot));
  const forbiddenDriver = path.join(temporaryResultRoot, 'forbidden-driver');
  await mkdir(forbiddenDriver, { recursive: true });
  await writeFile(path.join(forbiddenDriver, 'marker.txt'), 'sealed-copy-driver-unchanged\n');
  const forbiddenDriverTree = await hashTree(forbiddenDriver);
  const forbiddenDriverAlias = path.join(temporaryResultRoot, 'forbidden-driver-alias');
  await symlink(forbiddenDriver, forbiddenDriverAlias);
  const protectedRunnerArgs = [path.join(temporaryPackage, 'runner', 'run.mjs'), '--expected-package-sha256', temporaryPackageSha, '--setup-driver', forbiddenDriver];
  const directForbiddenOutcome = await runChild(process.execPath, [...protectedRunnerArgs, '--output', path.join(forbiddenDriver, 'direct-forbidden.json')], { cwd: temporaryPackage, timeoutMs: 60000 });
  check(directForbiddenOutcome.code !== 0 && directForbiddenOutcome.stderr.includes('detailed diagnostics were not retained'), 'runner direct forbidden-driver output did not fail closed after observation initialization');
  await assert.rejects(readFile(path.join(forbiddenDriver, 'direct-forbidden.json')), { code: 'ENOENT' }); checks += 1;
  const aliasForbiddenOutcome = await runChild(process.execPath, [...protectedRunnerArgs, '--output', path.join(forbiddenDriverAlias, 'alias-forbidden.json')], { cwd: temporaryPackage, timeoutMs: 60000 });
  check(aliasForbiddenOutcome.code !== 0 && aliasForbiddenOutcome.stderr.includes('detailed diagnostics were not retained'), 'runner symlink-parent forbidden-driver output did not fail closed after observation initialization');
  await assert.rejects(readFile(path.join(forbiddenDriver, 'alias-forbidden.json')), { code: 'ENOENT' }); checks += 1;
  assert.equal((await hashTree(forbiddenDriver)).sha256, forbiddenDriverTree.sha256); checks += 1;
} finally {
  await rm(runnerResultAlias, { force: true }).catch(() => {});
  await rm(runnerOutputTemporary, { recursive: true, force: true });
}

const driverStageTemporary = await mkdtemp(path.join(os.tmpdir(), 'mailshade-driver-stage-selftest-'));
try {
  const sourceTemplate = path.join(packageRoot, 'setup-driver-template');
  const stagedTemplate = path.join(driverStageTemporary, 'setup-driver-stage');
  const sourceTree = await hashTree(sourceTemplate);
  await cp(sourceTemplate, stagedTemplate, { recursive: true, dereference: false, force: false, errorOnExist: true, preserveTimestamps: false });
  const stagedTree = await hashTree(stagedTemplate);
  assert.equal(stagedTree.sha256, sourceTree.sha256); checks += 1;
  const ancestorAlias = path.join(driverStageTemporary, 'ancestor-alias');
  await symlink(packageRoot, ancestorAlias);
  const aliasedInternalTree = await hashTree(path.join(ancestorAlias, 'setup-driver-template'));
  assert.throws(() => assertExternalTreeOutsideBenchmark(benchmarkScopeRoot, aliasedInternalTree.root)); checks += 1;
} finally {
  await rm(driverStageTemporary, { recursive: true, force: true });
}

function testCrc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function storedZip(files) {
  const locals = [];
  const centrals = [];
  let localOffset = 0;
  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name);
    const body = Buffer.from(content);
    const checksum = testCrc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const localRecord = Buffer.concat([local, nameBytes, body]);
    locals.push(localRecord);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centrals.push(Buffer.concat([central, nameBytes]));
    localOffset += localRecord.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...locals, centralBytes, eocd]);
}

const zipTemporary = await mkdtemp(path.join(os.tmpdir(), 'mailshade-zip-selftest-'));
try {
  const goodZip = path.join(zipTemporary, 'good.zip');
  await writeFile(goodZip, storedZip([['manifest.json', '{"manifest_version":3,"name":"selftest","version":"1"}\n'], ['asset.txt', 'fixture\n']]));
  const extracted = await extractExtensionZip(goodZip, path.join(zipTemporary, 'good-out'));
  assert.equal(extracted, path.join(zipTemporary, 'good-out')); checks += 1;
  assert.equal((await readFile(path.join(extracted, 'asset.txt'))).toString('utf8'), 'fixture\n'); checks += 1;
  const badZip = path.join(zipTemporary, 'bad.zip');
  await writeFile(badZip, storedZip([['../manifest.json', '{}']]));
  await assert.rejects(extractExtensionZip(badZip, path.join(zipTemporary, 'bad-out'))); checks += 1;
} finally {
  await rm(zipTemporary, { recursive: true, force: true });
}

try {
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'SEALED-MANIFEST.json'), 'utf8'));
  const verified = await verifySeal(packageRoot, manifest.package_sha256);
  assert.equal(verified.package_sha256, manifest.package_sha256); checks += 1;
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

try {
  const research = await lstat(path.join(packageRoot, '.research'));
  check(!research, '.research must not be present');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  checks += 1;
}

process.stdout.write(`selftest: ${checks} checks passed\n`);
