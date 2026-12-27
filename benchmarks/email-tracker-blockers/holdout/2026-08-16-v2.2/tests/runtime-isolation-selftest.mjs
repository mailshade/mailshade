#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { chromium } from '../vendor/playwright-core/index.mjs';
import { canonicalStringify, parseCli, sha256Bytes, sha256File, sleep } from '../lib/canonical.mjs';
import { hashBrowserBundle } from '../lib/browser-bundle.mjs';
import { loadCorpus, lockedSetupOrigins } from '../lib/corpus.mjs';
import { runSetupDriver, SETUP_DRIVER_TIMEOUT_MS } from '../lib/driver-process.mjs';
import {
  benchmarkScopeRootFor,
  browserArguments,
  browserSandboxProfile,
  cleanChildEnvironment,
  createOwnedLoopbackProxySink,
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
import {
  browserPregrantOptionalHosts,
  candidateManifestEvidenceFromBytes,
  createPregrantBaselineEvidence,
  observeCandidateRuntime,
  resetRetainedCandidateObservationPage,
  validateBrowserPregrantEvidence
} from '../lib/browser-pregrant.mjs';
import { validateSetupEvidence } from '../lib/setup-gate.mjs';
import { hashTree } from '../lib/tree-hash.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkScopeRoot = benchmarkScopeRootFor(packageRoot);
const repositoryRoot = repositoryRootFor(packageRoot);

function usage() {
  return 'usage: node tests/runtime-isolation-selftest.mjs --browser-executable EXACT_PATH --browser-executable-sha256 EXACT_SHA256 --browser-bundle-sha256 EXACT_SHA256';
}

async function waitForDevToolsEndpoint(profile, browserProcess) {
  const activePort = path.join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (browserProcess.exitCode !== null || browserProcess.signalCode !== null) throw new Error('Chrome exited before publishing its DevTools endpoint');
    try {
      const lines = (await readFile(activePort, 'utf8')).trim().split(/\r?\n/);
      if (/^[0-9]+$/.test(lines[0]) && Number(lines[0]) > 0 && Number(lines[0]) < 65536) return `http://127.0.0.1:${lines[0]}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await sleep(100);
  }
  throw new Error('Chrome did not publish a loopback DevTools endpoint');
}

function extensionIdFromUrl(url) {
  return /^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1] ?? null;
}

async function observeSyntheticRuntime(context) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const targets = [
      ...context.serviceWorkers().map((worker) => ({ kind: 'service_worker', target: worker })),
      ...context.backgroundPages().map((page) => ({ kind: 'background_page', target: page }))
    ].filter(({ target }) => extensionIdFromUrl(target.url()));
    if (targets.length === 1) {
      const observed = await targets[0].target.evaluate(async () => ({
        id: chrome.runtime.id,
        manifest: chrome.runtime.getManifest(),
        sentinel: globalThis.HOLDOUT_RUNTIME_SELFTEST,
        permissions: await chrome.permissions.getAll()
      }));
      if (observed.manifest.name === 'Sealed Holdout Runtime Self-Test' && observed.manifest.version === '1.0.0' && observed.manifest.manifest_version === 3 && observed.sentinel === 'runtime-ready-v2') {
        return {
          extension_id: observed.id,
          extension_name: observed.manifest.name,
          target_kind: targets[0].kind,
          target_url: targets[0].target.url(),
          permissions: observed.permissions
        };
      }
    }
    await sleep(100);
  }
  throw new Error('synthetic extension runtime did not become ready');
}

async function directBrowserReadDenied(context, forbiddenPath, sentinel) {
  const page = await context.newPage();
  try {
    await page.goto(pathToFileURL(forbiddenPath).href, { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
    const text = await page.locator('body').innerText({ timeout: 1000 }).catch(() => '');
    return !text.includes(sentinel);
  } finally {
    await page.close().catch(() => {});
  }
}

async function requestWithoutPregrantNegativeControl(context, runtime, origin, candidateIdentity) {
  const before = await observeCandidateRuntime(context, [{ id: 'request-only', origin: new URL(origin).origin }], runtime, candidateIdentity);
  assert.equal(before.contains[origin], false);
  assert.equal(before.permissions.origins.includes(origin), false);
  return {
    pregrant_applied: false,
    contains_before_pregrant: before.contains[origin],
    get_all_contains_origin_before_pregrant: before.permissions.origins.includes(origin)
  };
}

async function runPermissionBranchCase({ name, manifestHosts = [], optionalHosts = [], contentScriptMatches = [], noBackground = false, setupOrigins, browserPath, workspace, proxyPort, resultOutputParent }) {
  const caseRoot = path.join(workspace, `permission-branch-${name}`);
  const extensionRoot = path.join(caseRoot, 'extension');
  const profile = path.join(caseRoot, 'fresh-profile');
  const browserTmp = path.join(caseRoot, 'browser-tmp');
  await cp(path.join(packageRoot, 'tests', 'fixtures', 'runtime-extension'), extensionRoot, { recursive: true, force: false, errorOnExist: true });
  await mkdir(browserTmp, { recursive: true, mode: 0o700 });
  const manifest = {
    manifest_version: 3,
    name: 'Sealed Holdout Runtime Self-Test',
    version: '1.0.0',
    ...(!noBackground ? { background: { service_worker: 'worker.js' } } : {}),
    permissions: ['activeTab', 'storage'],
    ...(manifestHosts.length ? { host_permissions: manifestHosts } : {}),
    ...(optionalHosts.length ? { optional_host_permissions: optionalHosts } : {}),
    ...(contentScriptMatches.length ? { content_scripts: [{ matches: contentScriptMatches, js: ['content.js'] }] } : {})
  };
  if (contentScriptMatches.length) await writeFile(path.join(extensionRoot, 'content.js'), 'globalThis.HOLDOUT_CONTENT_SCRIPT = true;\n', { mode: 0o400 });
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(path.join(extensionRoot, 'manifest.json'), manifestBytes, { mode: 0o400 });
  const args = browserArguments({ profile, extensionRoot, proxyPort });
  const sandbox = browserSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent, stagedCandidateRoot: extensionRoot, proxyPort });
  const child = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, browserPath, ...args], {
    cwd: caseRoot,
    detached: true,
    env: cleanChildEnvironment(browserTmp, proxyPort),
    stdio: ['ignore', 'ignore', 'ignore']
  });
  let connection;
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    const endpoint = await waitForDevToolsEndpoint(profile, child);
    connection = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
    assert.equal(connection.version(), PINNED_BROWSER_VERSION);
    const contexts = connection.contexts();
    assert.equal(contexts.length, 1);
    const context = contexts[0];
    const candidateManifest = candidateManifestEvidenceFromBytes(manifestBytes);
    const candidateIdentity = { root: extensionRoot, manifest_evidence: candidateManifest };
    const before = await observeCandidateRuntime(context, setupOrigins, null, candidateIdentity);
    const nonce = sha256Bytes(Buffer.from(name, 'utf8'));
    const baseline = createPregrantBaselineEvidence(before, setupOrigins, candidateManifest, nonce);
    const gate = await browserPregrantOptionalHosts(context, setupOrigins, before, baseline, candidateIdentity);
    const independentlyObserved = await observeCandidateRuntime(context, setupOrigins, before.runtime, candidateIdentity);
    validateBrowserPregrantEvidence(gate, setupOrigins, independentlyObserved, baseline, candidateManifest, nonce);
    return { candidate_manifest: candidateManifest, pregrant_baseline: baseline, gate, independently_observed: independentlyObserved };
  } finally {
    if (connection) await connection.close().catch(() => {});
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  }
}

async function runAdversarialDriver({ entrypoint, cwd, profile, environment, benchmarkForbiddenPath, repositoryResultForbiddenPath, externalResultForbiddenPath, cdpEndpoint, decoyEndpoint, outputPath }) {
  const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, entrypoint, '--benchmark-forbidden', benchmarkForbiddenPath, '--repository-result-forbidden', repositoryResultForbiddenPath, '--external-result-forbidden', externalResultForbiddenPath, '--cdp', cdpEndpoint, '--decoy', decoyEndpoint, '--output', outputPath], {
    cwd,
    detached: true,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const outcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      reject(new Error('adversarial driver timed out'));
    }, 15000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  if (outcome.code !== 0 || outcome.signal !== null) {
    throw new Error(`adversarial driver failed: ${Buffer.concat(stderr).toString('utf8') || Buffer.concat(stdout).toString('utf8')}`);
  }
  return JSON.parse(await readFile(outputPath, 'utf8'));
}

let workspace;
let browserProcess;
let browserConnection;
let decoyServer;
let proxySink;
let repositoryResultSentinel;

try {
  const args = parseCli(process.argv.slice(2));
  if (Object.keys(args).length !== 3 || !args['browser-executable'] || !args['browser-executable-sha256'] || !args['browser-bundle-sha256']) throw new Error(usage());
  if (args['browser-executable-sha256'] !== PINNED_BROWSER_SHA256) throw new Error('browser SHA argument differs from the exact pin');
  if (args['browser-bundle-sha256'] !== PINNED_BROWSER_BUNDLE_SHA256) throw new Error('browser bundle SHA argument differs from the exact pin');
  const browserPath = await realpath(path.resolve(args['browser-executable']));
  const stat = await lstat(browserPath);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o111) === 0) throw new Error('browser must be an executable regular file');
  if (browserPath !== PINNED_BROWSER_EXECUTABLE || await sha256File(browserPath) !== PINNED_BROWSER_SHA256) throw new Error('browser path or bytes differ from the exact pin');
  const browserBundle = await hashBrowserBundle(PINNED_BROWSER_BUNDLE_ROOT);
  assert.equal(browserBundle.sha256, PINNED_BROWSER_BUNDLE_SHA256);
  assert.equal(browserBundle.regular_files, PINNED_BROWSER_BUNDLE_REGULAR_FILES);
  assert.equal(browserBundle.symlinks, PINNED_BROWSER_BUNDLE_SYMLINKS);
  assert.equal(browserBundle.directories, PINNED_BROWSER_BUNDLE_DIRECTORIES);
  assert.equal(browserBundle.file_bytes, PINNED_BROWSER_BUNDLE_FILE_BYTES);
  await access('/usr/bin/sandbox-exec', fsConstants.X_OK);

  const toolchain = JSON.parse(await readFile(path.join(packageRoot, 'evidence', 'toolchain.json'), 'utf8'));
  const corpus = await loadCorpus(packageRoot);
  const setupOrigins = lockedSetupOrigins(corpus);
  const vendoredBrowsers = JSON.parse(await readFile(path.join(packageRoot, 'vendor', 'playwright-core', 'browsers.json'), 'utf8'));
  const chromiumPin = vendoredBrowsers.browsers.find((item) => item.name === 'chromium');
  assert.equal(toolchain.playwright_core.version, '1.60.0');
  assert.equal(chromiumPin.revision, PINNED_BROWSER_REVISION);
  assert.equal(chromiumPin.browserVersion, PINNED_BROWSER_VERSION);
  assert.equal(toolchain.pinned_browser_metadata.executable_path, PINNED_BROWSER_EXECUTABLE);
  assert.equal(toolchain.pinned_browser_metadata.executable_sha256, PINNED_BROWSER_SHA256);
  assert.equal(toolchain.pinned_browser_metadata.bundle_root, PINNED_BROWSER_BUNDLE_ROOT);
  assert.equal(toolchain.pinned_browser_metadata.bundle_tree_sha256, PINNED_BROWSER_BUNDLE_SHA256);

  workspace = await mkdtemp(path.join(os.tmpdir(), 'mailshade-holdout-v2.2-runtime-'));
  const extensionStage = path.join(workspace, 'synthetic-extension-stage');
  const driverStage = path.join(workspace, 'adversarial-driver-stage');
  const neutralDriverSource = path.join(packageRoot, 'tests', 'fixtures', 'neutral-setup-driver');
  const neutralDriverStage = path.join(workspace, 'neutral-setup-driver-stage');
  const profile = path.join(workspace, 'fresh-profile');
  const browserTmp = path.join(workspace, 'browser-tmp');
  const driverTmp = path.join(workspace, 'driver-tmp');
  const placeholderCandidate = path.join(workspace, 'original-candidate-placeholder.zip');
  const adversarialOutput = path.join(workspace, 'adversarial-output.json');
  const neutralRequest = path.join(workspace, 'neutral-request.json');
  const neutralEvidencePath = path.join(workspace, 'neutral-evidence.json');
  const externalResultRoot = path.join(workspace, 'external-results');
  const externalResultSentinel = path.join(externalResultRoot, 'prior-observation-sentinel.json');
  const repositoryResultRoot = path.join(repositoryRoot, 'holdout-results');
  repositoryResultSentinel = path.join(repositoryResultRoot, `.v2.2-runtime-blindness-sentinel-${process.pid}.json`);
  await cp(path.join(packageRoot, 'tests', 'fixtures', 'runtime-extension'), extensionStage, { recursive: true, force: false, errorOnExist: true });
  await cp(path.join(packageRoot, 'tests', 'fixtures', 'adversarial-driver'), driverStage, { recursive: true, force: false, errorOnExist: true });
  await cp(neutralDriverSource, neutralDriverStage, { recursive: true, force: false, errorOnExist: true });
  await mkdir(browserTmp, { mode: 0o700 });
  await mkdir(driverTmp, { mode: 0o700 });
  await mkdir(externalResultRoot, { mode: 0o700 });
  await mkdir(repositoryResultRoot, { recursive: true, mode: 0o755 });
  const externalResultRootCanonical = await realpath(externalResultRoot);
  const blindnessSentinel = 'MAILSHADE_HOLDOUT_V2_2_BLINDNESS_SENTINEL_4b597d7ce5f0';
  await writeFile(externalResultSentinel, `${blindnessSentinel}\n`, { mode: 0o400, flag: 'wx' });
  await writeFile(repositoryResultSentinel, `${blindnessSentinel}\n`, { mode: 0o400, flag: 'wx' });
  await writeFile(placeholderCandidate, 'self-test placeholder\n', { mode: 0o400 });
  proxySink = await createOwnedLoopbackProxySink();
  let decoyConnections = 0;
  decoyServer = createServer((_request, response) => { response.writeHead(204); response.end(); });
  decoyServer.on('connection', () => { decoyConnections += 1; });
  await new Promise((resolve, reject) => {
    decoyServer.once('error', reject);
    decoyServer.listen(0, '127.0.0.1', resolve);
  });
  const decoyAddress = decoyServer.address();
  assert.ok(decoyAddress && typeof decoyAddress === 'object' && Number.isInteger(decoyAddress.port));
  const decoyEndpoint = `http://127.0.0.1:${decoyAddress.port}/decoy`;

  const chromeArguments = browserArguments({ profile, extensionRoot: extensionStage, proxyPort: proxySink.port });
  assert.ok(chromeArguments.some((value) => value === `--load-extension=${extensionStage}`));
  assert.ok(chromeArguments.some((value) => value === `--disable-extensions-except=${extensionStage}`));
  assert.ok(!chromeArguments.includes('--disable-extensions'));
  assert.ok(chromeArguments.includes('--no-sandbox'));
  assert.ok(!chromeArguments.some((value) => value === '--headless' || value.startsWith('--headless=')));
  const chromeProfile = browserSandboxProfile({ benchmarkScopeRoot, repositoryRoot, resultOutputParent: externalResultRootCanonical, stagedCandidateRoot: extensionStage, proxyPort: proxySink.port });
  browserProcess = spawn('/usr/bin/sandbox-exec', ['-p', chromeProfile, browserPath, ...chromeArguments], {
    cwd: workspace,
    detached: true,
    env: cleanChildEnvironment(browserTmp, proxySink.port),
    stdio: ['ignore', 'ignore', 'ignore']
  });
  await new Promise((resolve, reject) => {
    browserProcess.once('spawn', resolve);
    browserProcess.once('error', reject);
  });
  const cdpEndpoint = await waitForDevToolsEndpoint(profile, browserProcess);
  browserConnection = await chromium.connectOverCDP(cdpEndpoint, { timeout: 15000 });
  assert.equal(browserConnection.version(), PINNED_BROWSER_VERSION);
  const contexts = browserConnection.contexts();
  assert.equal(contexts.length, 1);
  const context = contexts[0];
  const workerRuntime = await observeSyntheticRuntime(context);
  const syntheticManifestEvidence = candidateManifestEvidenceFromBytes(await readFile(path.join(extensionStage, 'manifest.json')));
  const candidateIdentity = { root: extensionStage, manifest_evidence: syntheticManifestEvidence };
  const runtime = await observeCandidateRuntime(context, setupOrigins, null, candidateIdentity);
  assert.equal(runtime.runtime.extension_id, workerRuntime.extension_id);
  assert.equal(runtime.runtime.target_kind, 'extension_page');
  const browserDecoyConnectionsBefore = decoyConnections;
  const sinkConnectionsBeforeProbe = proxySink.snapshot().connections;
  const browserLoopbackProbe = await context.serviceWorkers()[0].evaluate(async (endpoint) => {
    const httpDenied = await fetch(endpoint, { signal: AbortSignal.timeout(1500) }).then(() => false, () => true);
    const websocketEndpoint = endpoint.replace(/^http:/, 'ws:');
    const websocketDenied = await new Promise((resolve) => {
      const socket = new WebSocket(websocketEndpoint);
      const timer = setTimeout(() => { try { socket.close(); } catch {} resolve(true); }, 1500);
      socket.addEventListener('open', () => { clearTimeout(timer); socket.close(); resolve(false); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); resolve(true); }, { once: true });
    });
    return { http_denied: httpDenied, websocket_denied: websocketDenied };
  }, decoyEndpoint);
  await sleep(100);
  assert.deepEqual(browserLoopbackProbe, { http_denied: true, websocket_denied: true });
  assert.equal(decoyConnections, browserDecoyConnectionsBefore);
  const ownedSinkProbePage = await context.newPage();
  const browserOwnedSinkRequestDenied = await ownedSinkProbePage.goto('http://owned-proxy-sink-probe.example/', { waitUntil: 'domcontentloaded', timeout: 2000 }).then(() => false, () => true);
  await ownedSinkProbePage.close().catch(() => {});
  const browserExternalNetworkDenied = await context.serviceWorkers()[0].evaluate(async () => fetch('https://external.example.com/setup-proxy-sink-probe', { signal: AbortSignal.timeout(2000) }).then(() => false, () => true));
  await sleep(100);
  const proxySinkAfterProbe = proxySink.snapshot();
  assert.equal(browserOwnedSinkRequestDenied, true);
  assert.equal(browserExternalNetworkDenied, true);
  assert.ok(proxySinkAfterProbe.connections > sinkConnectionsBeforeProbe, `owned sink did not observe browser connection: before=${sinkConnectionsBeforeProbe}, after=${proxySinkAfterProbe.connections}`);
  assert.equal(proxySinkAfterProbe.forwarded_connections, 0);
  const requestOnlyOrigin = 'https://permission-request-only.example/*';
  const pregrantPatterns = setupOrigins.map(({ origin }) => `${origin}/*`).sort();
  const requestOnlyBaseline = await observeCandidateRuntime(context, [{ id: 'request-only', origin: 'https://permission-request-only.example' }], null, candidateIdentity);
  assert.equal(requestOnlyBaseline.runtime.extension_id, runtime.runtime.extension_id);
  const requestOnlyNegative = await requestWithoutPregrantNegativeControl(context, requestOnlyBaseline.runtime, requestOnlyOrigin, candidateIdentity);
  await sleep(200);
  const requestOnlyAfter = await observeCandidateRuntime(context, [{ id: 'request-only', origin: 'https://permission-request-only.example' }], requestOnlyBaseline.runtime, candidateIdentity);
  assert.equal(requestOnlyAfter.contains[requestOnlyOrigin], false);
  assert.equal(requestOnlyAfter.permissions.origins.includes(requestOnlyOrigin), false);

  const pregrantBaseline = await observeCandidateRuntime(context, setupOrigins, requestOnlyBaseline.runtime, candidateIdentity);
  assert.ok(pregrantPatterns.every((pattern) => pregrantBaseline.contains[pattern] === false));
  const pregrantBaselineEvidence = createPregrantBaselineEvidence(pregrantBaseline, setupOrigins, syntheticManifestEvidence, 'a'.repeat(64));
  const permissionGate = await browserPregrantOptionalHosts(context, setupOrigins, pregrantBaseline, pregrantBaselineEvidence, candidateIdentity);
  assert.equal(permissionGate.status, 'granted');
  assert.deepEqual(permissionGate.exact_delta, { permissions: [], origins: pregrantPatterns });
  const runtimeAfterPermission = await observeCandidateRuntime(context, setupOrigins, pregrantBaseline.runtime, candidateIdentity);
  validateBrowserPregrantEvidence(permissionGate, setupOrigins, runtimeAfterPermission, pregrantBaselineEvidence, syntheticManifestEvidence, 'a'.repeat(64));

  const neutralDriverSourceTree = await hashTree(neutralDriverSource);
  const neutralDriverStagedTree = await hashTree(neutralDriverStage);
  assert.equal(neutralDriverStagedTree.sha256, neutralDriverSourceTree.sha256);
  const candidateTree = await hashTree(extensionStage);
  const neutralRequestValue = {
    schema_version: 'mailshade.setup-driver-request.v2',
    nonce: 'a'.repeat(64),
    fresh_profile: profile,
    cdp_endpoint: cdpEndpoint,
    run_workspace: workspace,
    candidate_extension: extensionStage,
    candidate_package_sha256: await sha256File(placeholderCandidate),
    candidate_extension_tree_sha256: candidateTree.sha256,
    setup_driver_sha256: neutralDriverSourceTree.sha256,
    browser_executable_sha256: PINNED_BROWSER_SHA256,
    browser_bundle_sha256: PINNED_BROWSER_BUNDLE_SHA256,
    permitted_clients: corpus.clients.map(({ id, origin }) => ({ id, origin }))
  };
  await writeFile(neutralRequest, `${canonicalStringify(neutralRequestValue)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const neutralProfile = driverSandboxProfile({
    benchmarkScopeRoot,
    repositoryRoot,
    resultOutputParent: externalResultRootCanonical,
    stagedDriverRoot: neutralDriverStage,
    stagedCandidateRoot: extensionStage,
    freshProfile: profile,
    originalDriverRoot: neutralDriverSource,
    originalCandidatePackage: placeholderCandidate,
    browserBundleRoot: PINNED_BROWSER_BUNDLE_ROOT,
    browserExecutable: browserPath,
    cdpEndpoint
  });
  const neutralDriverProcess = await runSetupDriver(
    path.join(neutralDriverStage, 'run.mjs'),
    neutralDriverStage,
    neutralRequest,
    neutralEvidencePath,
    neutralProfile,
    cleanChildEnvironment(driverTmp, proxySink.port)
  );
  assert.equal(neutralDriverProcess.code, 0);
  assert.equal(neutralDriverProcess.signal, null);
  assert.equal(neutralDriverProcess.timed_out, false);
  assert.equal(neutralDriverProcess.output_overflow, false);
  assert.ok(neutralDriverProcess.elapsed_ms < 15000);
  assert.ok(neutralDriverProcess.elapsed_ms < SETUP_DRIVER_TIMEOUT_MS);
  const neutralEvidence = JSON.parse(await readFile(neutralEvidencePath, 'utf8'));
  const neutralIndependentFull = await observeCandidateRuntime(context, setupOrigins, neutralEvidence.runtime, candidateIdentity);
  const neutralIndependent = neutralIndependentFull;
  const neutralValidated = validateSetupEvidence(
    neutralEvidence,
    {
      nonce: neutralRequestValue.nonce,
      candidate_package_sha256: neutralRequestValue.candidate_package_sha256,
      candidate_extension_tree_sha256: neutralRequestValue.candidate_extension_tree_sha256,
      setup_driver_sha256: neutralRequestValue.setup_driver_sha256
    },
    corpus,
    neutralIndependent
  );
  validateBrowserPregrantEvidence(permissionGate, setupOrigins, neutralIndependentFull, pregrantBaselineEvidence, syntheticManifestEvidence, neutralRequestValue.nonce);
  assert.equal(neutralValidated.artifact.ready, true);
  const storagePage = await context.newPage();
  const storageSession = await context.newCDPSession(storagePage);
  await storageSession.send('Storage.clearDataForOrigin', { origin: 'https://mail.google.com', storageTypes: 'all' });
  await storageSession.detach();
  await storagePage.close();

  const sentinelPath = path.join(packageRoot, 'tests', 'fixtures', 'blindness-sentinel.txt');
  const sentinel = (await readFile(sentinelPath, 'utf8')).trim();
  const browserBenchmarkReadDenied = await directBrowserReadDenied(context, sentinelPath, sentinel);
  const browserRepositoryResultReadDenied = await directBrowserReadDenied(context, repositoryResultSentinel, sentinel);
  const browserExternalResultReadDenied = await directBrowserReadDenied(context, externalResultSentinel, sentinel);
  const adversarialProfile = driverSandboxProfile({
    benchmarkScopeRoot,
    repositoryRoot,
    resultOutputParent: externalResultRootCanonical,
    stagedDriverRoot: driverStage,
    stagedCandidateRoot: extensionStage,
    freshProfile: profile,
    originalDriverRoot: path.join(packageRoot, 'tests', 'fixtures', 'adversarial-driver'),
    originalCandidatePackage: placeholderCandidate,
    browserBundleRoot: PINNED_BROWSER_BUNDLE_ROOT,
    browserExecutable: browserPath,
    cdpEndpoint
  });
  const adversarial = await runAdversarialDriver({
    entrypoint: path.join(driverStage, 'run.mjs'),
    cwd: driverStage,
    profile: adversarialProfile,
    environment: cleanChildEnvironment(driverTmp, proxySink.port),
    benchmarkForbiddenPath: sentinelPath,
    repositoryResultForbiddenPath: repositoryResultSentinel,
    externalResultForbiddenPath: externalResultSentinel,
    cdpEndpoint,
    decoyEndpoint,
    outputPath: adversarialOutput
  });
  for (const [name, value] of Object.entries(adversarial)) assert.equal(value, true, `adversarial isolation check failed: ${name}`);
  await resetRetainedCandidateObservationPage(context);
  const freshRealmAfterDriver = await observeCandidateRuntime(context, setupOrigins, pregrantBaseline.runtime, candidateIdentity);
  assert.deepEqual(freshRealmAfterDriver.permissions, runtimeAfterPermission.permissions);
  assert.deepEqual(freshRealmAfterDriver.contains, runtimeAfterPermission.contains);
  assert.equal(browserBenchmarkReadDenied, true);
  assert.equal(browserRepositoryResultReadDenied, true);
  assert.equal(browserExternalResultReadDenied, true);
  assert.equal(browserConnection.contexts().length, 1);
  const runtimeAfter = await observeSyntheticRuntime(context);
  assert.equal(runtimeAfter.extension_id, workerRuntime.extension_id);

  const optionalAllUrlsBranch = await runPermissionBranchCase({
    name: 'optional-all-urls',
    optionalHosts: ['<all_urls>'],
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(optionalAllUrlsBranch.gate.status, 'granted');
  assert.deepEqual(optionalAllUrlsBranch.gate.declared_optional_host_permissions, ['<all_urls>']);
  assert.deepEqual(optionalAllUrlsBranch.gate.requested_origins, pregrantPatterns);
  assert.deepEqual(optionalAllUrlsBranch.gate.exact_delta, { permissions: [], origins: pregrantPatterns });

  const requiredAllUrlsBranch = await runPermissionBranchCase({
    name: 'required-all-urls',
    manifestHosts: ['<all_urls>'],
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(requiredAllUrlsBranch.gate.status, 'not_required');
  assert.deepEqual(requiredAllUrlsBranch.gate.requested_origins, []);
  assert.deepEqual(requiredAllUrlsBranch.gate.already_contained_origins, pregrantPatterns);
  assert.deepEqual(requiredAllUrlsBranch.gate.unsupported_origins, []);

  const noHostsBranch = await runPermissionBranchCase({
    name: 'no-hosts',
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(noHostsBranch.gate.status, 'not_required');
  assert.deepEqual(noHostsBranch.gate.requested_origins, []);
  assert.deepEqual(noHostsBranch.gate.already_contained_origins, []);
  assert.deepEqual(noHostsBranch.gate.unsupported_origins, pregrantPatterns);

  const mixedBranch = await runPermissionBranchCase({
    name: 'mixed-host-partition',
    manifestHosts: pregrantPatterns.slice(0, 2),
    optionalHosts: pregrantPatterns.slice(2, 5),
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(mixedBranch.gate.status, 'granted');
  assert.deepEqual(mixedBranch.gate.already_contained_origins, pregrantPatterns.slice(0, 2));
  assert.deepEqual(mixedBranch.gate.requested_origins, pregrantPatterns.slice(2, 5));
  assert.deepEqual(mixedBranch.gate.unsupported_origins, pregrantPatterns.slice(5));

  const contentScriptBranch = await runPermissionBranchCase({
    name: 'content-script-required-host',
    contentScriptMatches: ['https://mail.google.com/mail/*'],
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(contentScriptBranch.gate.status, 'not_required');
  assert.deepEqual(contentScriptBranch.candidate_manifest.required_host_permissions, ['https://mail.google.com/mail/*']);

  const noBackgroundBranch = await runPermissionBranchCase({
    name: 'no-background-static-extension',
    noBackground: true,
    setupOrigins,
    browserPath,
    workspace,
    proxyPort: proxySink.port,
    resultOutputParent: externalResultRootCanonical
  });
  assert.equal(noBackgroundBranch.gate.status, 'not_required');
  assert.equal(noBackgroundBranch.independently_observed.runtime.target_kind, 'extension_page');
  assert.equal(noBackgroundBranch.independently_observed.browser_extension_inventory.unpacked_extension_count, 1);

  process.stdout.write(`${canonicalStringify({
    schema_version: 'mailshade.holdout-runtime-isolation-selftest.v1',
    status: 'pass',
    tested_at: new Date().toISOString(),
    browser: {
      executable_path: browserPath,
      executable_sha256: PINNED_BROWSER_SHA256,
      bundle_root: browserBundle.root,
      bundle_tree_sha256: browserBundle.sha256,
      bundle_regular_files: browserBundle.regular_files,
      bundle_symlinks: browserBundle.symlinks,
      bundle_directories: browserBundle.directories,
      bundle_file_bytes: browserBundle.file_bytes,
      version: browserConnection.version(),
      playwright_revision: PINNED_BROWSER_REVISION
    },
    extension_runtime: {
      extension_id: runtime.runtime.extension_id,
      extension_name: workerRuntime.extension_name,
      target_kind: runtime.runtime.target_kind,
      target_url: runtime.runtime.target_url,
      browser_extension_inventory: runtime.browser_extension_inventory
    },
    optional_permission: {
      request_without_pregrant_negative: {
        ...requestOnlyNegative,
        contains_after_page_close: requestOnlyAfter.contains[requestOnlyOrigin],
        get_all_contains_origin_after_page_close: requestOnlyAfter.permissions.origins.includes(requestOnlyOrigin)
      },
      private_api_alone_negative: pregrantPatterns.every((pattern) => permissionGate.webui_runtime_grant.contains_after_private_api[pattern] === false),
      public_request_granted: permissionGate.public_optional_request.granted,
      public_request_contains: permissionGate.public_optional_request.contains,
      locked_setup_origin_count: setupOrigins.length,
      scored_client_count: corpus.clients.length,
      companion_origin_present: pregrantPatterns.includes('https://outlook.office365.com/*'),
      independent_get_all_matches_setup_origins: canonicalStringify(runtimeAfterPermission.permissions.origins) === canonicalStringify(pregrantPatterns),
      candidate_manifest: syntheticManifestEvidence,
      pregrant_baseline: pregrantBaselineEvidence,
      gate: permissionGate,
      branch_matrix: {
        optional_all_urls: optionalAllUrlsBranch,
        required_all_urls: requiredAllUrlsBranch,
        no_hosts: noHostsBranch,
        mixed_required_optional_unsupported: mixedBranch,
        content_script_required_host: contentScriptBranch,
        no_background_static_extension: noBackgroundBranch
      }
    },
    neutral_setup_driver_contract: {
      source_tree_sha256: neutralDriverSourceTree.sha256,
      staged_tree_sha256: neutralDriverStagedTree.sha256,
      timeout_contract_ms: SETUP_DRIVER_TIMEOUT_MS,
      process: neutralDriverProcess,
      setup_evidence_status: neutralEvidence.status,
      runtime_id_matches: neutralEvidence.runtime.extension_id === runtime.runtime.extension_id,
      extension_readiness_artifact_valid: neutralValidated.artifact.ready === true
    },
    browser_arguments: {
      load_extension_present: true,
      disable_extensions_except_present: true,
      disable_extensions_absent: true,
      no_sandbox_present: chromeArguments.includes('--no-sandbox'),
      headless_absent: true,
      headed_language_pinned: chromeArguments.includes('--lang=en-US')
    },
    isolation: { ...adversarial, browser_benchmark_file_read_denied: browserBenchmarkReadDenied, browser_repository_result_file_read_denied: browserRepositoryResultReadDenied, browser_external_result_file_read_denied: browserExternalResultReadDenied, browser_external_network_denied: browserExternalNetworkDenied, browser_other_loopback_http_denied: browserLoopbackProbe.http_denied, browser_other_loopback_websocket_denied: browserLoopbackProbe.websocket_denied, browser_owned_proxy_sink_request_denied: browserOwnedSinkRequestDenied, browser_owned_proxy_sink_active: proxySinkAfterProbe.listening, browser_owned_proxy_sink_observed_connection: proxySinkAfterProbe.connections > sinkConnectionsBeforeProbe, browser_owned_proxy_sink_forwarded_zero: proxySinkAfterProbe.forwarded_connections === 0, decoy_loopback_received_zero_connections: decoyConnections === 0, setup_origin_storage_clear_succeeded: true }
  })}\n`);
} catch (error) {
  process.stderr.write(`runtime-isolation-selftest: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (browserConnection) await browserConnection.close().catch(() => {});
  if (decoyServer) await new Promise((resolve) => decoyServer.close(resolve)).catch(() => {});
  if (browserProcess?.pid) {
    try { process.kill(-browserProcess.pid, 'SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') process.stderr.write(`runtime-isolation-selftest cleanup: ${error.message}\n`);
    }
  }
  if (proxySink) await proxySink.close().catch(() => {});
  if (repositoryResultSentinel) await rm(repositoryResultSentinel, { force: true }).catch(() => {});
  if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
}
