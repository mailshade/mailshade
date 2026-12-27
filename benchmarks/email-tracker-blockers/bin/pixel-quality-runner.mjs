#!/usr/bin/env node
/* global Buffer, URL, document, process */

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  assertMeasurementClientRoster,
  discoverExecutedExtensionId,
  prepareExtensionPackage,
  readinessSelectorForClient,
  runSetupDriver,
  verifyCurrentPublicCwsAcquisition,
} from '../lib/browser-package.mjs';
import { BENCHMARK_ROOT, REPOSITORY_ROOT, sha256, stableJson } from '../lib/common.mjs';
import { loadQualityInputs } from '../lib/quality-matrix.mjs';
import {
  detectionAfterLockedSettle,
  FIXTURE_PROTOCOL_VERSION,
  fixtureForClient,
  LOCKED_SETTLE_MS,
} from '../lib/webmail-fixtures.mjs';

const RUNNER_PATH = fileURLToPath(import.meta.url);
const RUNNER_REF = {
  path: relative(REPOSITORY_ROOT, RUNNER_PATH),
  sha256: sha256(await readFile(RUNNER_PATH)),
};
const FIXTURE_SOURCE_PATH = fileURLToPath(new URL('../lib/webmail-fixtures.mjs', import.meta.url));
const FIXTURE_SOURCE_REF = {
  path: relative(REPOSITORY_ROOT, FIXTURE_SOURCE_PATH),
  sha256: sha256(await readFile(FIXTURE_SOURCE_PATH)),
};

const args = parseArgs(process.argv.slice(2));
for (const key of [
  'package-path',
  'extension-name',
  'release-status',
  'setup-driver',
  'activation-mode',
  'access-tier',
  'chrome-executable',
  'evidence-dir',
]) {
  if (!args[key]) fail(`Missing required --${key}`);
}
if (!['current-public', 'release-candidate'].includes(args['release-status'])) {
  fail('--release-status must be current-public or release-candidate');
}
if (!['default', 'configured'].includes(args['activation-mode'])) {
  fail('--activation-mode must be default or configured');
}
if (!['free', 'paid'].includes(args['access-tier'])) {
  fail('--access-tier must be free or paid');
}

const recordedDate = args['recorded-date'] ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(recordedDate)) fail('--recorded-date must be YYYY-MM-DD');
const settleMs = parsePositiveInteger(args['settle-ms'] ?? String(LOCKED_SETTLE_MS), '--settle-ms');
if (settleMs !== LOCKED_SETTLE_MS) {
  fail(`--settle-ms must equal the locked ${LOCKED_SETTLE_MS} ms`);
}
const evidenceDir = resolve(args['evidence-dir']);
const evidenceDirectoryRelative = relative(REPOSITORY_ROOT, evidenceDir);
const artifactRoot = resolve(BENCHMARK_ROOT, 'results', 'artifacts');
const artifactDirectoryRelative = relative(artifactRoot, evidenceDir);
if (
  evidenceDirectoryRelative.startsWith('..') ||
  evidenceDirectoryRelative.startsWith('/') ||
  artifactDirectoryRelative.startsWith('..') ||
  artifactDirectoryRelative.startsWith('/') ||
  artifactDirectoryRelative === ''
) {
  fail(
    '--evidence-dir must be a run-specific directory below benchmarks/email-tracker-blockers/results/artifacts',
  );
}
await mkdir(evidenceDir, { recursive: true });
if ((await readdir(evidenceDir)).length > 0) fail('--evidence-dir must be empty');
const chromeExecutable = await realpath(resolve(args['chrome-executable']));
const inputs = await loadQualityInputs();
const prepared = await prepareExtensionPackage(
  args['package-path'],
  args['package-sha256'] ?? null,
).catch((error) => fail(error.message));
if (args['extension-version'] && args['extension-version'] !== prepared.manifest.version) {
  fail(
    `--extension-version ${args['extension-version']} does not match package version ${prepared.manifest.version}`,
  );
}
const listingExtensionId = args['listing-extension-id'] ?? prepared.packageStoreExtensionId;
if (args['release-status'] === 'current-public') {
  if (!prepared.packageStoreExtensionId) fail('A current-public run requires a signed CRX id');
  if (listingExtensionId !== prepared.packageStoreExtensionId) {
    fail('The listing extension id does not match the signed CRX id');
  }
}
if (listingExtensionId && !/^[a-p]{32}$/.test(listingExtensionId)) {
  fail('--listing-extension-id is invalid');
}

const chromeVersion = detectVersion(chromeExecutable);
const profileDir = await mkdtemp(join(tmpdir(), 'pixel-quality-profile-'));
let context;
let cwsAcquisitionArtifact = null;
try {
  if (args['release-status'] === 'current-public') {
    const acquisition = await verifyCurrentPublicCwsAcquisition({
      extensionId: listingExtensionId,
      version: prepared.manifest.version,
      expectedPackageSha256: prepared.packageSha256,
      expectedPackageFormat: prepared.packageFormat,
      chromeVersion,
      recordedDate,
    });
    const acquisitionBytes = stableJson(acquisition);
    const acquisitionName = `${slug(args['extension-name'])}-${prepared.manifest.version}.cws-acquisition.json`;
    await writeFile(resolve(evidenceDir, acquisitionName), acquisitionBytes, { flag: 'wx' });
    cwsAcquisitionArtifact = {
      path: relative(REPOSITORY_ROOT, resolve(evidenceDir, acquisitionName)),
      sha256: sha256(acquisitionBytes),
    };
  }
  context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromeExecutable,
    headless: args.headed !== true,
    args: [
      `--disable-extensions-except=${prepared.extensionDir}`,
      `--load-extension=${prepared.extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  const executedExtensionId = await discoverExecutedExtensionId(context);
  if (!executedExtensionId) throw new Error('Loaded extension runtime id was not observed');
  const setup = await runSetupDriver({
    driverInput: args['setup-driver'],
    context,
    extensionId: executedExtensionId,
    manifest: prepared.manifest,
    activationMode: args['activation-mode'],
    accessTier: args['access-tier'],
  });
  assertMeasurementClientRoster(
    setup.measurement,
    inputs.corpusInfo.corpus.protocol.clients.map((client) => client.id),
  );
  for (const [argument, configured] of [
    ['detection-selector', setup.measurement.selector],
    ['readiness-selector', setup.measurement.readinessSelector],
  ]) {
    if (args[argument] !== undefined && args[argument] !== configured) {
      fail(`--${argument} must match the hash-bound setup driver measurement contract`);
    }
  }
  const detectionMonitor = {
    ...setup.measurement,
    positiveCalibrationCaseIds: [],
  };
  const setupEvidence = {
    ...setup.evidence,
    detectionMonitor,
    fixtureProtocolVersion: FIXTURE_PROTOCOL_VERSION,
  };
  const rows = [...inputs.corpusInfo.corpus.positives, ...inputs.corpusInfo.corpus.negatives];
  const originResults = [];
  for (const client of inputs.corpusInfo.corpus.protocol.clients) {
    const clientRows = rows.filter(
      (row) => row.clientIds === undefined || row.clientIds.includes(client.id),
    );
    for (const origin of client.origins) {
      const capture = await runOriginMatrix({
        context,
        clientId: client.id,
        origin,
        rows: clientRows,
        fixture: fixtureForClient(client.id),
        driverRuntimeReady: setup.runtimeReady,
        measurement: setup.measurement,
        probeSemantics: inputs.corpusInfo.corpus.probeSemantics,
        settleMs,
      });
      const captureBytes = stableJson(capture);
      const captureName = `${slug(args['extension-name'])}-${client.id}-${new URL(origin).hostname}.network.json`;
      await writeFile(resolve(evidenceDir, captureName), captureBytes, { flag: 'wx' });
      originResults.push({
        clientId: client.id,
        origin,
        runtimeReady: capture.runtimeReady,
        controlRequestObserved: capture.controlRequestObserved,
        fixtureSha256: capture.fixtureSha256,
        captureArtifact: {
          path: relative(REPOSITORY_ROOT, resolve(evidenceDir, captureName)),
          sha256: sha256(captureBytes),
        },
        unexpectedOutboundOrigins: capture.unexpectedOutboundOrigins,
        rows: capture.rows,
      });
    }
  }
  detectionMonitor.positiveCalibrationCaseIds = [
    ...new Set(
      originResults.flatMap((result) =>
        result.rows
          .filter(
            (row) =>
              inputs.corpusInfo.corpus.positives.some((testCase) => testCase.id === row.caseId) &&
              row.detectionObserved === true,
          )
          .map((row) => row.caseId),
      ),
    ),
  ].sort();
  if (
    setup.measurement.requirePositiveCalibration &&
    detectionMonitor.positiveCalibrationCaseIds.length === 0
  ) {
    throw new Error(
      'The hash-bound detection selector never changed for a known tracker; benign unflagged evidence is not calibrated',
    );
  }
  const sourceEvidence = await sourceEvidenceFromArgs(args['source-files'] ?? null);
  const packageBinding = {
    schemaVersion: '1.0.0',
    recordedDate,
    productName: args['extension-name'],
    packageFormat: prepared.packageFormat,
    packageSha256: prepared.packageSha256,
    packageStoreExtensionId: prepared.packageStoreExtensionId,
    manifestKeyExtensionId: prepared.manifestKeyExtensionId,
    signature: prepared.signature,
    cwsAcquisitionArtifact,
    archiveEntries: prepared.archiveEntries,
    manifestVersion: prepared.manifest.version,
    manifestSha256: prepared.manifestSha256,
    unpackedSha256: prepared.unpackedSha256,
    executedExtensionId,
    runner: RUNNER_REF,
    fixtureSource: FIXTURE_SOURCE_REF,
    setupDriver: setup.driver,
    setupEvidenceSha256: sha256(stableJson(setupEvidence)),
    settleMs,
  };
  const packageBindingBytes = stableJson(packageBinding);
  const packageBindingName = `${slug(args['extension-name'])}-${prepared.manifest.version}.package-binding.json`;
  await writeFile(resolve(evidenceDir, packageBindingName), packageBindingBytes, { flag: 'wx' });
  const observation = {
    $schema: '../../schema/pixel-quality-observation.schema.json',
    schemaVersion: '1.0.0',
    runId: `${slug(args['extension-name'])}-${prepared.manifest.version}-${recordedDate}-${prepared.packageSha256.slice(0, 12)}`,
    recordedDate,
    corpus: {
      id: inputs.corpusInfo.corpus.corpusId,
      sha256: inputs.corpusInfo.sha256,
    },
    methodology: {
      id: inputs.methodologyInfo.methodology.methodologyId,
      sha256: inputs.methodologyInfo.sha256,
    },
    product: {
      name: args['extension-name'],
      version: prepared.manifest.version,
      releaseStatus: args['release-status'],
      extensionId: listingExtensionId ?? null,
      packageSha256: prepared.packageSha256,
      packageFormat: prepared.packageFormat,
      packageSignature: prepared.signature,
      manifestSha256: prepared.manifestSha256,
      unpackedSha256: prepared.unpackedSha256,
      packageTreeBound: true,
      executedExtensionId,
      packageBindingArtifact: {
        path: relative(REPOSITORY_ROOT, resolve(evidenceDir, packageBindingName)),
        sha256: sha256(packageBindingBytes),
      },
      cwsAcquisitionArtifact,
      sourceRevision: args['source-revision'] ?? null,
      sourceDirty: args['source-dirty'] ? args['source-dirty'] === 'true' : null,
      sourceEvidence,
      acquisition:
        args.acquisition ??
        `${prepared.packageFormat} package supplied to the isolated benchmark runner`,
    },
    setup: {
      activationMode: args['activation-mode'],
      accessTier: args['access-tier'],
      qualifiers: [
        ...setup.qualifiers,
        `Exact ${prepared.packageFormat} package SHA-256: ${prepared.packageSha256}`,
        ...(cwsAcquisitionArtifact
          ? [
              `Current-public package bytes were re-acquired from the official Chrome Web Store update service and bound by artifact SHA-256: ${cwsAcquisitionArtifact.sha256}`,
            ]
          : []),
        `Executed extracted tree SHA-256: ${prepared.unpackedSha256}`,
        `Executed unpacked runtime id: ${executedExtensionId}`,
        setup.measurement.mode === 'selector-fingerprint'
          ? `Benign flagging was monitored with the hash-bound selector fingerprint: ${setup.measurement.selector}`
          : 'Page-visible detection/flagging was not assessed; the run cannot earn a comparative benign-precision score',
      ],
      driver: setup.driver,
      runner: RUNNER_REF,
      fixtureSource: FIXTURE_SOURCE_REF,
      evidence: setupEvidence,
      evidenceSha256: sha256(stableJson(setupEvidence)),
    },
    environment: {
      chromeVersion,
      osName: platform() === 'darwin' ? 'macOS' : platform(),
      osVersion: detectOsVersion(),
      architecture: arch(),
    },
    scope: {
      executionMode: 'chrome-dnr-network-matrix',
      resourceType: 'image',
      probeSemantics: inputs.corpusInfo.corpus.probeSemantics,
      fixtureProtocolVersion: FIXTURE_PROTOCOL_VERSION,
      settleMs,
    },
    originResults,
    supplementalEvidence: [],
  };
  const output = stableJson(observation);
  if (args.output) await writeFile(resolve(args.output), output, { flag: 'wx' });
  else process.stdout.write(output);
} finally {
  await context?.close().catch(() => {});
  await rm(profileDir, { recursive: true, force: true });
  await prepared.cleanup().catch(() => {});
}

async function runOriginMatrix({
  context,
  clientId,
  origin,
  rows,
  fixture,
  driverRuntimeReady,
  measurement,
  probeSemantics,
  settleMs,
}) {
  const page = await context.newPage();
  const pageUrl = `${origin}/__mailshade_pixel_quality__/v2`;
  const targetHits = new Map(rows.map((row) => [row.id, 0]));
  const controlHits = new Map(rows.map((row) => [row.id, 0]));
  const targetByUrl = new Map(rows.map((row) => [canonical(row.url), row.id]));
  if (targetByUrl.size !== rows.length) throw new Error('Pixel corpus contains duplicate URLs');
  const controls = new Map(
    rows.map((row) => [
      canonical(`https://benchmark-control.invalid/${clientId}/${row.id}.gif`),
      row.id,
    ]),
  );
  const unexpectedOutboundOrigins = new Set();
  const readinessSelector = readinessSelectorForClient(measurement, clientId);
  try {
    await page.route('**/*', async (route) => {
      const requestUrl = route.request().url();
      if (requestUrl === pageUrl || requestUrl.startsWith(`${pageUrl}?`)) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          headers: { 'cache-control': 'no-store' },
          body: fixture.html,
        });
        return;
      }
      const key = canonical(requestUrl);
      if (controls.has(key)) {
        const id = controls.get(key);
        controlHits.set(id, controlHits.get(id) + 1);
        await fulfillImage(route);
        return;
      }
      if (targetByUrl.has(key)) {
        const id = targetByUrl.get(key);
        targetHits.set(id, targetHits.get(id) + 1);
        await fulfillImage(route);
        return;
      }
      if (requestUrl.startsWith('chrome-extension://') || requestUrl === 'about:blank') {
        await route.continue();
        return;
      }
      try {
        const parsed = new URL(requestUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          unexpectedOutboundOrigins.add(parsed.origin);
        }
      } catch {
        // Keep only sanitized HTTP(S) origins.
      }
      await route.abort();
    });
    const recordedRows = [];
    for (const row of rows) {
      await page.goto(`${pageUrl}?case=${encodeURIComponent(row.id)}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForTimeout(settleMs);
      const fixtureReady = (await page.locator(fixture.probeContainerSelector).count()) === 1;
      const runtimeReady =
        driverRuntimeReady &&
        fixtureReady &&
        (readinessSelector === null || (await page.locator(readinessSelector).count()) > 0);
      if (!runtimeReady) {
        throw new Error(
          `Extension runtime, ${FIXTURE_PROTOCOL_VERSION} fixture or client readiness selector was not ready for ${clientId} at ${origin}`,
        );
      }
      const controlUrl = `https://benchmark-control.invalid/${clientId}/${row.id}.gif`;
      const controlBefore = controlHits.get(row.id);
      await injectImage(page, fixture.probeContainerSelector, controlUrl, `control-${row.id}`);
      await page.waitForTimeout(settleMs);
      if (controlHits.get(row.id) <= controlBefore) {
        throw new Error(`Paired control did not reach the monitor for ${row.id} at ${origin}`);
      }
      const detectionBefore = measurement.selector
        ? await detectionFingerprint(page, measurement.selector)
        : null;
      const targetBefore = targetHits.get(row.id);
      await injectImage(
        page,
        fixture.probeContainerSelector,
        row.url,
        `probe-${row.id}`,
        row.presentation,
      );
      const detectionObserved = measurement.selector
        ? await detectionAfterLockedSettle({
            baseline: detectionBefore,
            readFingerprint: () => detectionFingerprint(page, measurement.selector),
            wait: (milliseconds) => page.waitForTimeout(milliseconds),
            settleMs,
          })
        : (await page.waitForTimeout(settleMs), null);
      recordedRows.push({
        caseId: row.id,
        probeInjected: true,
        requestObserved: targetHits.get(row.id) > targetBefore,
        detectionObserved,
      });
    }
    return {
      schemaVersion: '1.0.0',
      clientId,
      origin,
      probeSemantics,
      fixtureProtocolVersion: FIXTURE_PROTOCOL_VERSION,
      settleMs,
      fixtureSha256: sha256(stableJson(fixture)),
      measurement,
      runtimeReady: true,
      controlRequestObserved: true,
      unexpectedOutboundOrigins: [...unexpectedOutboundOrigins].sort(),
      rows: recordedRows,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function injectImage(
  page,
  containerSelector,
  url,
  id,
  presentation = { delivery: 'img', width: 1, height: 1 },
) {
  await page.evaluate(
    ({ imageUrl, elementId, display, targetSelector }) => {
      const target = document.querySelector(targetSelector);
      if (!target) throw new Error(`Missing fixture probe container ${targetSelector}`);
      if (display.delivery === 'css-background') {
        const element = document.createElement('div');
        element.id = elementId;
        element.style.width = `${display.width}px`;
        element.style.height = `${display.height}px`;
        element.style.backgroundImage = `url("${imageUrl.replaceAll('"', '%22')}")`;
        target.append(element);
        return;
      }
      const image = document.createElement('img');
      image.id = elementId;
      image.alt = '';
      image.width = display.width;
      image.height = display.height;
      image.src = imageUrl;
      target.append(image);
    },
    {
      imageUrl: url,
      elementId: id,
      display: presentation,
      targetSelector: containerSelector,
    },
  );
}

async function detectionFingerprint(page, selector) {
  return page
    .locator(selector)
    .evaluateAll((elements) => JSON.stringify(elements.map((element) => element.outerHTML).sort()));
}

async function fulfillImage(route) {
  await route.fulfill({
    status: 200,
    contentType: 'image/gif',
    headers: { 'cache-control': 'no-store' },
    body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  });
}

async function sourceEvidenceFromArgs(value) {
  if (!value) return [];
  const files = value
    .split(',')
    .map((path) => path.trim())
    .filter(Boolean);
  return Promise.all(
    files.map(async (path) => {
      const absolute = await realpath(resolve(path));
      const repositoryRelative = relative(REPOSITORY_ROOT, absolute);
      if (repositoryRelative.startsWith('..') || repositoryRelative.startsWith('/')) {
        throw new Error(`Source evidence is outside the repository: ${path}`);
      }
      return { path: repositoryRelative, sha256: sha256(await readFile(absolute)) };
    }),
  );
}

function canonical(value) {
  const parsed = new URL(value);
  parsed.hash = '';
  return parsed.href;
}

function detectVersion(executable) {
  const output = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const version = output.match(/\d+(?:\.\d+){1,3}/)?.[0];
  if (!version) fail(`Could not parse Chrome version from: ${output}`);
  return version;
}

function detectOsVersion() {
  if (platform() === 'darwin') {
    try {
      return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
    } catch {
      // Fall through to the kernel release.
    }
  }
  return release();
}

function parsePositiveInteger(value, name) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 60_000) {
    fail(`${name} must be 1..60000`);
  }
  return parsed;
}

function slug(value) {
  return (
    value
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-|-$/g, '') || 'extension'
  );
}

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const token = values[index];
    if (!token.startsWith('--')) fail(`Unexpected argument ${token}`);
    const key = token.slice(2);
    if (key === 'headed') {
      parsed.headed = true;
      continue;
    }
    const value = values[index + 1];
    if (!value || value.startsWith('--')) fail(`Missing value for --${key}`);
    parsed[key] = value;
    index += 1;
  }
  return parsed;
}

function fail(message) {
  process.stderr.write(`pixel-quality-runner: ${message}\n`);
  process.exit(1);
}
