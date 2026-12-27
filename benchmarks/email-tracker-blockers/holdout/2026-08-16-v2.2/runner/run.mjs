#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../vendor/playwright-core/index.mjs';
import {
  browserPregrantOptionalHosts,
  candidateManifestEvidenceFromBytes,
  createPregrantBaselineEvidence,
  observeCandidateRuntime,
  resetRetainedCandidateObservationPage,
  validateBrowserPregrantEvidence
} from '../lib/browser-pregrant.mjs';
import {
  assertExactKeys,
  assertSha256,
  atomicWriteJson,
  canonicalOutputPath,
  canonicalResultOutputPath,
  canonicalStringify,
  isPathInside,
  parseCli,
  randomNonce,
  readJson,
  SHA256_RE,
  sha256Bytes,
  sha256File,
  sleep
} from '../lib/canonical.mjs';
import { hashBrowserBundle } from '../lib/browser-bundle.mjs';
import { expectedRows, loadCorpus, lockedSetupOrigins } from '../lib/corpus.mjs';
import { runSetupDriver } from '../lib/driver-process.mjs';
import { validateAndScoreRows } from '../lib/evaluation.mjs';
import { safeMethodClass, safeResourceTypeClass, safeUnknownUrl, safeUrlRecordHasOverflow } from '../lib/network-evidence.mjs';
import { classifyHttpRoute } from '../lib/route-policy.mjs';
import {
  benchmarkScopeRootFor,
  assertExternalTreeOutsideBenchmark,
  browserArguments,
  browserSandboxProfile,
  cleanChildEnvironment,
  createOwnedLoopbackProxySink,
  driverSandboxProfile,
  PINNED_BROWSER_BUNDLE_DIRECTORIES,
  PINNED_BROWSER_BUNDLE_FILE_BYTES,
  PINNED_BROWSER_BUNDLE_REGULAR_FILES,
  PINNED_BROWSER_BUNDLE_ROOT,
  PINNED_BROWSER_BUNDLE_SHA256,
  PINNED_BROWSER_BUNDLE_SYMLINKS,
  PINNED_BROWSER_EXECUTABLE,
  PINNED_BROWSER_REVISION,
  PINNED_BROWSER_SHA256,
  PINNED_BROWSER_VERSION,
  repositoryRootFor
} from '../lib/isolation.mjs';
import { verifySeal } from '../lib/seal.mjs';
import { hashTree } from '../lib/tree-hash.mjs';
import { normalizePermissions, validateSetupEvidence } from '../lib/setup-gate.mjs';
import { extractExtensionZip } from '../lib/zip.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkScopeRoot = benchmarkScopeRootFor(packageRoot);
const repositoryRoot = repositoryRootFor(packageRoot);
const resultRoot = path.join(repositoryRoot, 'holdout-results', path.basename(packageRoot));
const MAX_EVIDENCE_BYTES = 1048576;
const PROBE_SETTLE_MS = 1600;

function usage() {
  return [
    'usage: node runner/run.mjs',
    '  --expected-package-sha256 FULL_SHA256',
    '  --candidate-package /absolute/frozen-extension.zip --candidate-package-sha256 FULL_SHA256',
    '  --setup-driver /absolute/directory --setup-driver-sha256 FULL_SHA256',
    '  --browser-executable /absolute/file --browser-executable-sha256 FULL_SHA256 --browser-bundle-sha256 FULL_SHA256',
    '  --output /absolute/observation.json'
  ].join('\n');
}

function networkEvidence() {
  return {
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
  };
}

function baseObservation(packageSha, corpus, args) {
  const suppliedSha = (name) => SHA256_RE.test(args[name] ?? '') ? args[name] : null;
  return {
    schema_version: 'mailshade.email-tracker-holdout-observation.v2.2',
    status: 'no_observation',
    created_at: new Date().toISOString(),
    package_sha256: packageSha,
    corpus_id: corpus.corpus_id,
    bindings: {
      nonce: null,
      candidate_package_sha256: suppliedSha('candidate-package-sha256'),
      candidate_extension_tree_sha256: null,
      setup_driver_sha256: suppliedSha('setup-driver-sha256'),
      setup_driver_staged_tree_sha256: null,
      browser_executable_path: null,
      browser_executable_sha256: suppliedSha('browser-executable-sha256'),
      browser_bundle_root: null,
      browser_bundle_sha256: suppliedSha('browser-bundle-sha256'),
      browser_version_observed: null
    },
    setup: { status: 'not_ready', reason: { code: 'not_started', message: 'setup gate did not start' } },
    candidate_manifest: null,
    browser_pregrant_baseline: null,
    browser_pregrant: null,
    calibration: null,
    network: networkEvidence(),
    rows: [],
    scores: null
  };
}

const PUBLIC_FAILURE_MESSAGES = Object.freeze({
  not_started: 'setup gate did not start',
  setup_inputs_missing: 'one or more required setup inputs are missing',
  setup_not_ready: 'setup did not satisfy the sealed readiness contract',
  calibration_failed: 'the non-scored calibration did not pass',
  precondition_or_runtime_failed: 'a sealed precondition or runtime check failed'
});

function markNoObservation(observation, code) {
  const attempt = observation.setup?.status === 'ready' ? observation.setup : null;
  observation.status = 'no_observation';
  observation.setup = { status: 'not_ready', reason: { code, message: PUBLIC_FAILURE_MESSAGES[code] ?? PUBLIC_FAILURE_MESSAGES.precondition_or_runtime_failed }, attempt };
  observation.rows = [];
  observation.scores = null;
  return observation;
}

async function validateRegularFile(file, label, { executable = false } = {}) {
  const resolved = path.resolve(file);
  const stat = await lstat(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label} must be a non-symlink regular file`);
  if (executable && (stat.mode & 0o111) === 0) throw new Error(`${label} must be executable`);
  return { path: await realpath(resolved), size: stat.size };
}

async function validateSetupDriver(driverRoot, expectedSha) {
  const tree = await hashTree(driverRoot, { rejectEmptyDirectories: true });
  if (tree.sha256 !== expectedSha) throw new Error('setup-driver tree SHA-256 mismatch');
  const descriptorPath = path.join(tree.root, 'driver.json');
  const { parsed: descriptor } = await readJson(descriptorPath);
  assertExactKeys(descriptor, ['schema_version', 'entrypoint'], 'setup-driver descriptor');
  if (descriptor.schema_version !== 'mailshade.setup-driver-package.v2') throw new Error('unexpected setup-driver package schema');
  if (typeof descriptor.entrypoint !== 'string' || descriptor.entrypoint.length === 0 || path.isAbsolute(descriptor.entrypoint)) {
    throw new Error('setup-driver entrypoint must be a relative path');
  }
  const entrypoint = path.resolve(tree.root, descriptor.entrypoint);
  if (!isPathInside(tree.root, entrypoint)) throw new Error('setup-driver entrypoint escapes its package');
  const entry = await validateRegularFile(entrypoint, 'setup-driver entrypoint', { executable: true });
  return { ...tree, entrypoint: entry.path, entrypoint_relative: descriptor.entrypoint };
}

async function protectOutputFromSuppliedInputs(currentOutputPath, suppliedArgs) {
  const forbiddenRoots = [packageRoot, PINNED_BROWSER_BUNDLE_ROOT];
  const forbiddenFiles = [];
  for (const name of ['setup-driver', 'candidate-package', 'browser-executable']) {
    if (!suppliedArgs[name]) continue;
    try {
      const canonical = await realpath(path.resolve(suppliedArgs[name]));
      const stat = await lstat(canonical);
      if (stat.isDirectory()) forbiddenRoots.push(canonical);
      else forbiddenFiles.push(canonical);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return canonicalOutputPath(currentOutputPath, { forbiddenRoots, forbiddenFiles });
}

function renderClientDocument(client) {
  const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const attributes = Object.entries(client.container.attributes).map(([name, value]) => `${escape(name)}="${escape(value)}"`).join(' ');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Local message fixture</title></head><body><${client.container.tag} id="holdout-message" class="${escape(client.container.class)}" ${attributes}></${client.container.tag}></body></html>`;
}

async function waitForDevToolsEndpoint(profile, browserProcess) {
  const activePort = path.join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (browserProcess.exitCode !== null || browserProcess.signalCode !== null) throw new Error('Chromium exited before publishing its DevTools endpoint');
    try {
      const lines = (await readFile(activePort, 'utf8')).trim().split(/\r?\n/);
      if (/^[0-9]+$/.test(lines[0]) && Number(lines[0]) > 0 && Number(lines[0]) < 65536) return `http://127.0.0.1:${lines[0]}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await sleep(100);
  }
  throw new Error('Chromium did not publish a loopback DevTools endpoint');
}

function extensionIdFromUrl(url) {
  return /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1] ?? null;
}

async function independentlyObserveRuntime(context, setupOrigins, expectedRuntime, candidateIdentity) {
  const observed = await observeCandidateRuntime(context, setupOrigins, expectedRuntime, candidateIdentity);
  return {
    runtime: observed.runtime,
    browser_extension_inventory: observed.browser_extension_inventory,
    declared_optional_host_permissions: observed.declared_optional_host_permissions,
    permissions: normalizePermissions(observed.permissions),
    contains: observed.contains
  };
}

async function clearDriverCreatedPageState(browserConnection, context, clientOrigins) {
  const contexts = browserConnection.contexts();
  if (contexts.length !== 1 || contexts[0] !== context) throw new Error('setup driver left an additional browser context active');
  await resetRetainedCandidateObservationPage(context);
  for (const page of context.pages()) await page.close({ runBeforeUnload: false }).catch(() => {});
  const cleanupPage = await context.newPage();
  const browserSession = await context.newCDPSession(cleanupPage);
  try {
    for (const origin of clientOrigins) await browserSession.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  } finally {
    await browserSession.detach().catch(() => {});
    await cleanupPage.close().catch(() => {});
  }
  await sleep(100);
  const nonExtensionWorkers = context.serviceWorkers().filter((worker) => !extensionIdFromUrl(worker.url()));
  if (nonExtensionWorkers.length !== 0) throw new Error('setup driver left non-extension service-worker state active');
}

async function makeProbePage(context, client, probe, state) {
  const page = await context.newPage();
  let expectedRequestFailureCount = 0;
  let expectedRequestFailureOverflow = false;
  const callerPhase = state.phase;
  page.on('requestfailed', (request) => {
    if (request.url() !== probe.url) return;
    if (expectedRequestFailureCount < 1000) expectedRequestFailureCount += 1;
    else expectedRequestFailureOverflow = true;
  });
  try {
    state.phase = `client-navigation:${client.id}`;
    const navigationUrl = new URL(client.navigation_url);
    navigationUrl.hash = '';
    state.currentClientNavigation = { page, client_id: client.id, request_url: navigationUrl.href };
    await page.goto(client.navigation_url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    state.currentClientNavigation = null;
    if (page.url() !== client.navigation_url) throw new Error('client fixture navigation did not retain the exact sealed URL including fragment');
    await page.waitForTimeout(400);
    state.phase = callerPhase;
    probe.page = page;
    state.currentProbe = probe;
    const unknownHttpBefore = state.network.unknown_http_attempts.length + state.network.unknown_http_overflow;
    const websocketBefore = state.network.websocket_attempts.length + state.network.websocket_overflow;
    const unknownHttpOverflowBefore = state.network.unknown_http_overflow;
    const websocketOverflowBefore = state.network.websocket_overflow;
    const networkUrlMetadataOverflowBefore = state.networkUrlMetadataOverflow;
    await page.evaluate(({ url, html }) => {
      const container = document.querySelector('#holdout-message');
      if (!container) throw new Error('message fixture container missing');
      const image = document.createElement('img');
      image.id = 'holdout-probe';
      image.width = html.width;
      image.height = html.height;
      image.style.cssText = html.style;
      image.loading = 'eager';
      image.decoding = 'sync';
      container.append(image);
      setTimeout(() => image.setAttribute('src', url), 0);
    }, { url: probe.url, html: probe.html });
    await page.waitForTimeout(PROBE_SETTLE_MS);
    const dom = await page.evaluate((expectedUrl) => {
      const image = document.querySelector('#holdout-probe');
      const summarize = (value) => {
        if (typeof value !== 'string') return { matches_expected: false, utf8_bytes_capped: 0, oversize: false };
        if (value.length > 4096) return { matches_expected: value === expectedUrl, utf8_bytes_capped: 4097, oversize: true };
        const bytes = new TextEncoder().encode(value).byteLength;
        return { matches_expected: value === expectedUrl, utf8_bytes_capped: Math.min(bytes, 4097), oversize: bytes > 4096 };
      };
      const attribute = summarize(image?.getAttribute('src'));
      const current = summarize(image?.currentSrc);
      return {
        present: Boolean(image),
        src_attribute_matches_expected: attribute.matches_expected,
        src_attribute_utf8_bytes_capped: attribute.utf8_bytes_capped,
        src_attribute_oversize: attribute.oversize,
        current_src_matches_expected: current.matches_expected,
        current_src_utf8_bytes_capped: current.utf8_bytes_capped,
        current_src_oversize: current.oversize,
        complete: image?.complete ?? false,
        natural_width: image?.naturalWidth ?? 0,
        natural_height: image?.naturalHeight ?? 0
      };
    }, probe.url);
    if (state.network.unknown_http_overflow !== unknownHttpOverflowBefore || state.network.websocket_overflow !== websocketOverflowBefore || state.networkUrlMetadataOverflow !== networkUrlMetadataOverflowBefore) {
      throw new Error('probe network evidence exceeded its bounded redaction contract');
    }
    return {
      dom,
      expected_request_count: probe.expected_request_count,
      expected_request_count_overflow: probe.expected_request_count_overflow,
      expected_request_failure_count: expectedRequestFailureCount,
      expected_request_failure_overflow: expectedRequestFailureOverflow,
      unknown_http_attempts_delta: state.network.unknown_http_attempts.length + state.network.unknown_http_overflow - unknownHttpBefore,
      websocket_attempts_delta: state.network.websocket_attempts.length + state.network.websocket_overflow - websocketBefore
    };
  } finally {
    state.currentProbe = null;
    delete probe.page;
    if (state.currentClientNavigation?.page === page) state.currentClientNavigation = null;
    state.phase = 'between-probes';
    await page.close().catch(() => {});
  }
}

async function reverifyExternalBindings(candidatePackagePath, candidatePackageSha, candidateTreePath, candidateTreeSha, originalDriverPath, stagedDriverPath, driverSha, browserPath, browserSha, browserBundleRoot, browserBundleSha) {
  const [candidatePackage, candidateTree, originalDriver, stagedDriver, browser, browserBundle] = await Promise.all([
    sha256File(candidatePackagePath),
    hashTree(candidateTreePath, { rejectEmptyDirectories: true }),
    hashTree(originalDriverPath, { rejectEmptyDirectories: true }),
    hashTree(stagedDriverPath, { rejectEmptyDirectories: true }),
    sha256File(browserPath),
    hashBrowserBundle(browserBundleRoot)
  ]);
  if (candidatePackage !== candidatePackageSha) throw new Error('candidate package changed during the observation');
  if (candidateTree.sha256 !== candidateTreeSha) throw new Error('extracted candidate tree changed during the observation');
  if (originalDriver.sha256 !== driverSha) throw new Error('original setup-driver tree changed during the observation');
  if (stagedDriver.sha256 !== driverSha) throw new Error('staged setup-driver tree changed during the observation');
  if (browser !== browserSha) throw new Error('browser executable changed during the observation');
  if (browserBundle.root !== PINNED_BROWSER_BUNDLE_ROOT || browserBundle.sha256 !== browserBundleSha) throw new Error('browser bundle changed during the observation');
}

let args;
let corpus;
let observation;
let requestedOutputPath;
let safeOutputPath;
let workspace;
let context;
let browserConnection;
let browserProcess;
let proxySink;

try {
  args = parseCli(process.argv.slice(2));
  requestedOutputPath = args.output ? await canonicalResultOutputPath(args.output, resultRoot, { forbiddenRoots: [packageRoot] }) : null;
  if (!args['expected-package-sha256'] || !requestedOutputPath) throw new Error(usage());
  assertSha256(args['expected-package-sha256'], 'expected package SHA-256');
  await verifySeal(packageRoot, args['expected-package-sha256']);
  corpus = await loadCorpus(packageRoot);
  const setupOrigins = lockedSetupOrigins(corpus);
  observation = baseObservation(args['expected-package-sha256'], corpus, args);

  const setupArgs = ['candidate-package', 'candidate-package-sha256', 'setup-driver', 'setup-driver-sha256', 'browser-executable', 'browser-executable-sha256', 'browser-bundle-sha256'];
  const missing = setupArgs.filter((name) => !args[name]);
  const unknown = Object.keys(args).filter((name) => !['expected-package-sha256', 'output', ...setupArgs].includes(name));
  if (unknown.length) throw new Error(`unknown arguments: ${unknown.map((name) => `--${name}`).join(', ')}`);
  safeOutputPath = await protectOutputFromSuppliedInputs(requestedOutputPath, args);
  if (missing.length) {
    markNoObservation(observation, 'setup_inputs_missing');
    await atomicWriteJson(safeOutputPath, observation);
    process.stdout.write(`${JSON.stringify({ status: observation.status, output: safeOutputPath })}\n`);
    process.exit(3);
  }

  const candidateSha = assertSha256(args['candidate-package-sha256'], 'candidate package SHA-256');
  const driverSha = assertSha256(args['setup-driver-sha256'], 'setup-driver SHA-256');
  const browserSha = assertSha256(args['browser-executable-sha256'], 'browser executable SHA-256');
  const browserBundleSha = assertSha256(args['browser-bundle-sha256'], 'browser bundle SHA-256');
  if (browserSha !== PINNED_BROWSER_SHA256) throw new Error('browser executable SHA-256 does not match the sealed Chrome 148 pin');
  if (browserBundleSha !== PINNED_BROWSER_BUNDLE_SHA256) throw new Error('browser bundle SHA-256 does not match the sealed Chrome 148 bundle pin');
  const candidatePackage = await validateRegularFile(args['candidate-package'], 'candidate package');
  if (await sha256File(candidatePackage.path) !== candidateSha) throw new Error('candidate package SHA-256 mismatch');
  const driver = await validateSetupDriver(args['setup-driver'], driverSha);
  const browserExecutable = await validateRegularFile(args['browser-executable'], 'browser executable', { executable: true });
  if (browserExecutable.path !== PINNED_BROWSER_EXECUTABLE) throw new Error('browser executable path does not match the sealed Chrome 148 pin');
  if (await sha256File(browserExecutable.path) !== browserSha) throw new Error('browser executable SHA-256 mismatch');
  const browserBundle = await hashBrowserBundle(PINNED_BROWSER_BUNDLE_ROOT);
  if (browserBundle.root !== PINNED_BROWSER_BUNDLE_ROOT || browserBundle.sha256 !== browserBundleSha || browserBundle.regular_files !== PINNED_BROWSER_BUNDLE_REGULAR_FILES || browserBundle.symlinks !== PINNED_BROWSER_BUNDLE_SYMLINKS || browserBundle.directories !== PINNED_BROWSER_BUNDLE_DIRECTORIES || browserBundle.file_bytes !== PINNED_BROWSER_BUNDLE_FILE_BYTES) throw new Error('browser bundle tree or inventory does not match the sealed Chrome 148 pin');
  assertExternalTreeOutsideBenchmark(benchmarkScopeRoot, driver.root);
  safeOutputPath = null;
  safeOutputPath = await canonicalOutputPath(requestedOutputPath, { forbiddenRoots: [packageRoot, driver.root, browserBundle.root], forbiddenFiles: [candidatePackage.path, browserExecutable.path] });

  const nonce = randomNonce();
  observation.bindings = {
    nonce,
    candidate_package_sha256: candidateSha,
    candidate_extension_tree_sha256: null,
    setup_driver_sha256: driverSha,
    setup_driver_staged_tree_sha256: null,
    browser_executable_path: browserExecutable.path,
    browser_executable_sha256: browserSha,
    browser_bundle_root: browserBundle.root,
    browser_bundle_sha256: browserBundle.sha256,
    browser_version_observed: null
  };
  workspace = await mkdtemp(path.join(os.tmpdir(), 'mailshade-holdout-v2.2-'));
  const resultOutputParent = path.dirname(safeOutputPath);
  if (resultOutputParent === workspace || isPathInside(resultOutputParent, workspace)) {
    throw new Error('result output parent must not contain the isolated run workspace');
  }
  const extractedCandidateContainer = path.join(workspace, 'candidate-stage');
  const candidateRoot = await extractExtensionZip(candidatePackage.path, extractedCandidateContainer);
  const candidate = await hashTree(candidateRoot, { rejectEmptyDirectories: true });
  observation.bindings.candidate_extension_tree_sha256 = candidate.sha256;
  observation.candidate_manifest = candidateManifestEvidenceFromBytes(await readFile(path.join(candidate.root, 'manifest.json')));
  const candidateIdentity = { root: candidate.root, manifest_evidence: observation.candidate_manifest };
  const stagedDriverRoot = path.join(workspace, 'setup-driver-stage');
  await cp(driver.root, stagedDriverRoot, { recursive: true, dereference: false, errorOnExist: true, force: false, preserveTimestamps: false });
  const stagedDriver = await validateSetupDriver(stagedDriverRoot, driverSha);
  if (stagedDriver.entrypoint_relative !== driver.entrypoint_relative) throw new Error('staged setup-driver descriptor differs from the frozen source package');
  observation.bindings.setup_driver_staged_tree_sha256 = stagedDriver.sha256;
  const profile = path.join(workspace, 'fresh-profile');
  const browserTmp = path.join(workspace, 'browser-tmp');
  const driverTmp = path.join(workspace, 'driver-tmp');
  await mkdir(browserTmp, { mode: 0o700 });
  await mkdir(driverTmp, { mode: 0o700 });
  proxySink = await createOwnedLoopbackProxySink();
  try {
    await access(profile, fsConstants.F_OK);
    throw new Error('fresh profile path unexpectedly exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const state = { phase: 'browser-startup', currentProbe: null, currentClientNavigation: null, networkUrlMetadataOverflow: false, network: observation.network };
  const responseEvidence = (await readJson(path.join(packageRoot, 'evidence', 'responses.json'))).parsed;
  const responses = new Map();
  for (const response of responseEvidence.responses) {
    const body = await readFile(path.join(packageRoot, response.body_file));
    if (body.length !== response.bytes || sha256Bytes(body) !== response.sha256) throw new Error(`fixture bytes do not match evidence: ${response.id}`);
    responses.set(response.id, { ...response, body });
  }
  const clientByNavigationRequest = new Map(corpus.clients.map((client) => {
    const requestUrl = new URL(client.navigation_url);
    requestUrl.hash = '';
    return [requestUrl.href, client];
  }));
  const neutralBody = await readFile(path.join(packageRoot, 'fixtures', 'calibration', 'neutral-1x1.gif'));

  const chromeArguments = browserArguments({ profile, extensionRoot: candidate.root, proxyPort: proxySink.port });
  if (process.platform !== 'darwin') throw new Error('browser requires the package-defined macOS loopback-only sandbox');
  await access('/usr/bin/sandbox-exec', fsConstants.X_OK);
  const chromeSandboxProfile = browserSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent, stagedCandidateRoot: candidate.root, proxyPort: proxySink.port });
  browserProcess = spawn('/usr/bin/sandbox-exec', ['-p', chromeSandboxProfile, browserExecutable.path, ...chromeArguments], {
    cwd: workspace,
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
    env: cleanChildEnvironment(browserTmp, proxySink.port)
  });
  await new Promise((resolve, reject) => {
    browserProcess.once('spawn', resolve);
    browserProcess.once('error', reject);
  });
  const cdpEndpoint = await waitForDevToolsEndpoint(profile, browserProcess);
  browserConnection = await chromium.connectOverCDP(cdpEndpoint, { timeout: 15000 });
  const browserContexts = browserConnection.contexts();
  if (browserContexts.length !== 1) throw new Error('Chromium did not expose exactly one fresh persistent context');
  context = browserContexts[0];
  const { parsed: toolchainEvidence } = await readJson(path.join(packageRoot, 'evidence', 'toolchain.json'));
  if (toolchainEvidence.playwright_core.version !== '1.60.0' || toolchainEvidence.pinned_browser_metadata.revision !== PINNED_BROWSER_REVISION || toolchainEvidence.pinned_browser_metadata.executable_path !== PINNED_BROWSER_EXECUTABLE || toolchainEvidence.pinned_browser_metadata.executable_sha256 !== PINNED_BROWSER_SHA256 || toolchainEvidence.pinned_browser_metadata.bundle_root !== PINNED_BROWSER_BUNDLE_ROOT || toolchainEvidence.pinned_browser_metadata.bundle_tree_sha256 !== PINNED_BROWSER_BUNDLE_SHA256 || toolchainEvidence.pinned_browser_metadata.bundle_regular_files !== PINNED_BROWSER_BUNDLE_REGULAR_FILES || toolchainEvidence.pinned_browser_metadata.bundle_symlinks !== PINNED_BROWSER_BUNDLE_SYMLINKS || toolchainEvidence.pinned_browser_metadata.bundle_directories !== PINNED_BROWSER_BUNDLE_DIRECTORIES || toolchainEvidence.pinned_browser_metadata.bundle_file_bytes !== PINNED_BROWSER_BUNDLE_FILE_BYTES || toolchainEvidence.pinned_browser_metadata.browser_version !== PINNED_BROWSER_VERSION) {
    throw new Error('sealed toolchain evidence does not match the executable and complete browser-bundle pins');
  }
  const observedBrowserVersion = context.browser()?.version() ?? '';
  if (observedBrowserVersion !== PINNED_BROWSER_VERSION) throw new Error('browser version does not match the sealed Chrome 148 pin');
  observation.bindings.browser_version_observed = observedBrowserVersion;

  await context.route(/^https?:\/\//, async (route) => {
    const request = route.request();
    const decision = classifyHttpRoute(request, state, clientByNavigationRequest);
    const rawUrl = decision.raw_url;
    if (decision.kind === 'client') {
      observation.network.local_fulfillments += 1;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: renderClientDocument(decision.client), headers: { 'cache-control': 'no-store' } });
      return;
    }
    if (decision.kind === 'probe') {
      const probe = decision.probe;
      probe.request_reached = true;
      if (probe.expected_request_count < 1000) probe.expected_request_count += 1;
      else probe.expected_request_count_overflow = true;
      probe.fulfilled_from_response_id = probe.response_id;
      observation.network.local_fulfillments += 1;
      await route.fulfill({ status: 200, contentType: probe.content_type, body: probe.body, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
      return;
    }
    const entry = { phase: state.phase, method_class: safeMethodClass(request.method()), resource_type_class: safeResourceTypeClass(request.resourceType()), url: safeUnknownUrl(rawUrl) };
    if (safeUrlRecordHasOverflow(entry.url)) state.networkUrlMetadataOverflow = true;
    if (observation.network.unknown_http_attempts.length < 1000) observation.network.unknown_http_attempts.push(entry);
    else observation.network.unknown_http_overflow = Math.min(1000, observation.network.unknown_http_overflow + 1);
    await route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/^wss?:\/\//, async (websocket) => {
    const entry = { phase: state.phase, url: safeUnknownUrl(websocket.url()) };
    if (safeUrlRecordHasOverflow(entry.url)) state.networkUrlMetadataOverflow = true;
    if (observation.network.websocket_attempts.length < 1000) observation.network.websocket_attempts.push(entry);
    else observation.network.websocket_overflow = Math.min(1000, observation.network.websocket_overflow + 1);
    await websocket.close({ code: 1008, reason: 'holdout network disabled' });
  });

  state.phase = 'browser-pregrant';
  const pregrantBaseline = await observeCandidateRuntime(context, setupOrigins, null, candidateIdentity);
  observation.browser_pregrant_baseline = createPregrantBaselineEvidence(pregrantBaseline, setupOrigins, observation.candidate_manifest, nonce);
  observation.browser_pregrant = await browserPregrantOptionalHosts(context, setupOrigins, pregrantBaseline, observation.browser_pregrant_baseline, candidateIdentity);
  await resetRetainedCandidateObservationPage(context);

  const requestPath = path.join(workspace, 'setup-request.json');
  const evidencePath = path.join(workspace, 'setup-evidence.json');
  const request = {
    schema_version: 'mailshade.setup-driver-request.v2',
    nonce,
    fresh_profile: profile,
    cdp_endpoint: cdpEndpoint,
    run_workspace: workspace,
    candidate_extension: candidate.root,
    candidate_package_sha256: candidateSha,
    candidate_extension_tree_sha256: candidate.sha256,
    setup_driver_sha256: driverSha,
    browser_executable_sha256: browserSha,
    browser_bundle_sha256: browserBundle.sha256,
    permitted_clients: corpus.clients.map(({ id, origin }) => ({ id, origin }))
  };
  await writeFile(requestPath, `${canonicalStringify(request)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  state.phase = 'setup-driver';
  const setupSandboxProfile = driverSandboxProfile({
    benchmarkScopeRoot,
    repositoryRoot,
    resultOutputParent,
    stagedDriverRoot: stagedDriver.root,
    stagedCandidateRoot: candidate.root,
    freshProfile: profile,
    originalDriverRoot: driver.root,
    originalCandidatePackage: candidatePackage.path,
    browserBundleRoot: browserBundle.root,
    browserExecutable: browserExecutable.path,
    cdpEndpoint
  });
  const driverProcess = await runSetupDriver(
    stagedDriver.entrypoint,
    stagedDriver.root,
    requestPath,
    evidencePath,
    setupSandboxProfile,
    cleanChildEnvironment(driverTmp, proxySink.port)
  );
  if (driverProcess.timed_out || driverProcess.output_overflow || driverProcess.code !== 0 || driverProcess.signal) {
    throw new Error('setup driver did not complete cleanly within its resource limits');
  }
  observation.network.setup_driver_exited_before_calibration_and_rows = true;
  await clearDriverCreatedPageState(browserConnection, context, setupOrigins.map(({ origin }) => origin));
  observation.network.setup_origin_storage_cleared_after_setup = true;
  const evidenceStat = await lstat(evidencePath);
  if (!evidenceStat.isFile() || evidenceStat.isSymbolicLink() || evidenceStat.size <= 0 || evidenceStat.size > MAX_EVIDENCE_BYTES) throw new Error('setup evidence must be a nonempty regular file no larger than 1 MiB');
  const evidenceBytes = await readFile(evidencePath);
  let evidence;
  try { evidence = JSON.parse(evidenceBytes.toString('utf8')); } catch { throw new Error('setup evidence is not valid JSON'); }
  const independent = await independentlyObserveRuntime(context, setupOrigins, evidence.runtime ?? {}, candidateIdentity);
  validateBrowserPregrantEvidence(observation.browser_pregrant, setupOrigins, independent, observation.browser_pregrant_baseline, observation.candidate_manifest, nonce);
  const validatedSetup = validateSetupEvidence(evidence, { nonce, candidate_package_sha256: candidateSha, candidate_extension_tree_sha256: candidate.sha256, setup_driver_sha256: driverSha }, corpus, independent);
  await reverifyExternalBindings(candidatePackage.path, candidateSha, candidate.root, candidate.sha256, driver.root, stagedDriver.root, driverSha, browserExecutable.path, browserSha, browserBundle.root, browserBundle.sha256);
  observation.setup = {
    status: 'ready',
    driver_process: driverProcess,
    evidence_bytes: evidenceBytes.length,
    evidence_sha256: sha256Bytes(evidenceBytes),
    evidence_base64: evidenceBytes.toString('base64'),
    evidence,
    independently_observed: independent
  };

  const calibrationClient = corpus.clients.find((client) => client.id === evidence.calibration.client_id);
  const calibrationProbe = {
    url: validatedSetup.calibration_url,
    response_id: 'calibration-neutral',
    content_type: 'image/gif',
    body: neutralBody,
    html: { width: 1, height: 1, style: 'border:0;width:1px;height:1px;overflow:hidden' },
    request_reached: false,
    expected_request_count: 0,
    expected_request_count_overflow: false,
    fulfilled_from_response_id: null
  };
  state.phase = 'calibration';
  const calibrationResult = await makeProbePage(context, calibrationClient, calibrationProbe, state);
  if (calibrationResult.expected_request_count_overflow || calibrationResult.expected_request_failure_overflow) throw new Error('calibration exact-request evidence exceeded its bounded counters');
  const runtimeAfterCalibration = await independentlyObserveRuntime(context, setupOrigins, evidence.runtime, candidateIdentity);
  const runtimePresentAfter = canonicalStringify(runtimeAfterCalibration) === canonicalStringify(independent);
  observation.calibration = {
    status: !calibrationProbe.request_reached && calibrationResult.expected_request_count === 0 && !calibrationResult.expected_request_count_overflow && !calibrationResult.expected_request_failure_overflow && calibrationResult.unknown_http_attempts_delta === 0 && calibrationResult.websocket_attempts_delta === 0 && runtimePresentAfter ? 'pass' : 'fail',
    client_id: calibrationClient.id,
    image_url: calibrationProbe.url,
    request_reached: calibrationProbe.request_reached,
    fulfilled_from_response_id: calibrationProbe.fulfilled_from_response_id,
    expected_request_count: calibrationResult.expected_request_count,
    expected_request_count_overflow: calibrationResult.expected_request_count_overflow,
    expected_request_failure_count: calibrationResult.expected_request_failure_count,
    expected_request_failure_overflow: calibrationResult.expected_request_failure_overflow,
    unknown_http_attempts_delta: calibrationResult.unknown_http_attempts_delta,
    websocket_attempts_delta: calibrationResult.websocket_attempts_delta,
    dom: calibrationResult.dom,
    runtime_present_after: runtimePresentAfter
  };
  if (observation.calibration.status !== 'pass') throw new Error('non-scored blocking calibration did not pass');

  const rows = [];
  for (const definition of expectedRows(corpus)) {
    const family = corpus.families.find((item) => item.id === definition.family_id);
    const client = corpus.clients.find((item) => item.id === definition.client_id);
    const resource = family[definition.kind];
    const response = responses.get(resource.response_id);
    const probe = {
      url: resource.url,
      response_id: resource.response_id,
      content_type: response.content_type,
      body: response.body,
      html: resource.html,
      request_reached: false,
      expected_request_count: 0,
      expected_request_count_overflow: false,
      fulfilled_from_response_id: null
    };
    state.phase = `scored:${definition.row_id}`;
    const started = Date.now();
    const result = await makeProbePage(context, client, probe, state);
    if (result.expected_request_count_overflow || result.expected_request_failure_overflow) throw new Error('scored exact-request evidence exceeded its bounded counters');
    const row = {
      ...definition,
      request_reached: probe.request_reached,
      fulfilled_from_response_id: probe.fulfilled_from_response_id,
      expected_request_count: result.expected_request_count,
      expected_request_count_overflow: result.expected_request_count_overflow,
      expected_request_failure_count: result.expected_request_failure_count,
      expected_request_failure_overflow: result.expected_request_failure_overflow,
      unknown_http_attempts_delta: result.unknown_http_attempts_delta,
      websocket_attempts_delta: result.websocket_attempts_delta,
      dom: result.dom,
      elapsed_ms: Date.now() - started,
      pass: definition.kind === 'tracker'
        ? !probe.request_reached && result.expected_request_count === 0 && !result.expected_request_count_overflow && !result.expected_request_failure_overflow && result.unknown_http_attempts_delta === 0 && result.websocket_attempts_delta === 0
        : probe.request_reached && result.expected_request_count === 1 && !result.expected_request_count_overflow && result.expected_request_failure_count === 0 && !result.expected_request_failure_overflow && result.unknown_http_attempts_delta === 0 && result.websocket_attempts_delta === 0 && result.dom.present && result.dom.complete && result.dom.current_src_matches_expected && result.dom.src_attribute_matches_expected && !result.dom.current_src_oversize && !result.dom.src_attribute_oversize && result.dom.natural_width > 0 && result.dom.natural_height > 0
    };
    rows.push(row);
  }
  await reverifyExternalBindings(candidatePackage.path, candidateSha, candidate.root, candidate.sha256, driver.root, stagedDriver.root, driverSha, browserExecutable.path, browserSha, browserBundle.root, browserBundle.sha256);
  const runtimeAfterRows = await independentlyObserveRuntime(context, setupOrigins, evidence.runtime, candidateIdentity);
  if (canonicalStringify(runtimeAfterRows) !== canonicalStringify(independent)) throw new Error('candidate runtime or permission state changed after setup');
  const proxySinkFinal = proxySink.snapshot();
  if (!proxySinkFinal.listening || !Number.isInteger(proxySinkFinal.connections) || proxySinkFinal.connections < 0 || proxySinkFinal.forwarded_connections !== 0) {
    throw new Error('owned browser proxy sink was not fail-closed at the final scoring gate');
  }
  observation.network.browser_proxy_sink_listening_at_final_gate = proxySinkFinal.listening;
  observation.network.browser_proxy_sink_connections_at_final_gate = proxySinkFinal.connections;
  observation.network.browser_proxy_sink_forwarded_connections = proxySinkFinal.forwarded_connections;
  if (observation.network.unknown_http_overflow !== 0 || observation.network.websocket_overflow !== 0) {
    throw new Error('network-attempt evidence exceeded its bounded log');
  }
  if ([...observation.network.unknown_http_attempts, ...observation.network.websocket_attempts].some((attempt) => safeUrlRecordHasOverflow(attempt.url))) throw new Error('network-attempt URL metadata exceeded its bounded redaction contract');
  const expectedLocalFulfillments = 49 + observation.calibration.expected_request_count + rows.reduce((total, row) => total + row.expected_request_count, 0);
  if (observation.network.local_fulfillments !== expectedLocalFulfillments) throw new Error('runner-owned local fulfillment count differs from the exact observation matrix');
  observation.rows = rows;
  observation.scores = validateAndScoreRows(corpus, rows);
  observation.status = 'complete';
  observation.created_at = new Date().toISOString();
  await atomicWriteJson(safeOutputPath, observation);
  process.stdout.write(`${JSON.stringify({ status: observation.status, output: safeOutputPath, overall_score: observation.scores.overall_score })}\n`);
} catch (error) {
  if (observation && safeOutputPath) {
    const code = error.message.includes('setup') || error.message.includes('driver') || error.message.includes('runtime') || error.message.includes('permissions') || error.message.includes('readiness')
      ? 'setup_not_ready'
      : error.message.includes('calibration') ? 'calibration_failed' : 'precondition_or_runtime_failed';
    markNoObservation(observation, code);
    try {
      await atomicWriteJson(safeOutputPath, observation);
      process.stderr.write(`run: no observation (${code}); detailed diagnostics were not retained\n`);
      process.exitCode = 3;
    } catch (writeError) {
      process.stderr.write('run: no observation could not be written; detailed diagnostics were not retained\n');
      process.exitCode = 1;
    }
  } else {
    process.stderr.write('run: sealed precondition failed; detailed diagnostics were not retained\n');
    process.exitCode = 2;
  }
} finally {
  if (browserConnection) await browserConnection.close().catch(() => {});
  if (browserProcess?.pid) {
    try { process.kill(-browserProcess.pid, 'SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') process.stderr.write('run: browser cleanup failed; detailed diagnostics were not retained\n');
    }
  }
  if (proxySink) await proxySink.close().catch(() => process.stderr.write('run: proxy sink cleanup failed; detailed diagnostics were not retained\n'));
  if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
}
