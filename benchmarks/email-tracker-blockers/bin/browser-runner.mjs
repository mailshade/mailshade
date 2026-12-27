#!/usr/bin/env node
/* global Buffer, URL, document, navigator, process */

import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { loadLockedCorpus, loadLockedMethodology, stableJson } from '../lib/common.mjs';
import {
  discoverExecutedExtensionId,
  prepareExtensionPackage,
  runSetupDriver,
} from '../lib/browser-package.mjs';

const args = parseArgs(process.argv.slice(2));
const required = [
  'extension-name',
  'package-path',
  'setup-driver',
  'chrome-executable',
  'supported-clients',
  'activation-mode',
  'access-tier',
];
for (const key of required) {
  if (!args[key]) fail(`Missing required --${key}`);
}
if (!['default', 'configured'].includes(args['activation-mode']))
  fail('--activation-mode must be default or configured');
if (!['free', 'paid'].includes(args['access-tier'])) fail('--access-tier must be free or paid');

const corpusInfo = await loadLockedCorpus();
const methodologyInfo = await loadLockedMethodology();
const chromeExecutable = await realpath(resolve(args['chrome-executable']));
const preparedPackage = await prepareExtensionPackage(
  args['package-path'],
  args['package-sha256'] ?? null,
).catch((error) => fail(error.message));
const { extensionDir, manifest, packageSha256, unpackedSha256 } = preparedPackage;
if (args['extension-version'] && args['extension-version'] !== manifest.version) {
  fail(
    `--extension-version ${args['extension-version']} does not match manifest version ${manifest.version}`,
  );
}

const knownClients = new Set(corpusInfo.corpus.clients.map((client) => client.id));
const supportedClients = new Set(
  args['supported-clients']
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
);
for (const clientId of supportedClients) {
  if (!knownClients.has(clientId)) fail(`Unknown client in --supported-clients: ${clientId}`);
}
if (supportedClients.size === 0)
  fail('--supported-clients must include at least one corpus client');

const recordedAt = args['recorded-at'] ?? new Date().toISOString();
if (Number.isNaN(Date.parse(recordedAt)) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(recordedAt)) {
  fail('--recorded-at must be an ISO date-time with an explicit offset');
}
const chromeVersion = detectVersion(chromeExecutable);
const detectionSelector = args['detection-selector'] ?? null;
const readinessSelector = args['readiness-selector'] ?? null;
const settleMs = parsePositiveInteger(args['settle-ms'] ?? '800', '--settle-ms');
const profileDir = await mkdtemp(join(tmpdir(), 'mailshade-blocker-benchmark-'));

let context;
try {
  context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromeExecutable,
    headless: args.headed !== true,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  const executedExtensionId = await discoverExecutedExtensionId(context);
  if (!executedExtensionId)
    throw new Error('Could not bind the loaded extension runtime to an executed id');
  const packageIdentity =
    preparedPackage.packageStoreExtensionId ?? preparedPackage.manifestKeyExtensionId;
  if (args['expected-extension-id'] && !packageIdentity) {
    throw new Error(
      '--expected-extension-id cannot be bound because the package has neither a signed CRX id nor a manifest key',
    );
  }
  if (
    args['expected-extension-id'] &&
    packageIdentity &&
    args['expected-extension-id'] !== packageIdentity
  ) {
    throw new Error(
      `--expected-extension-id ${args['expected-extension-id']} does not match package-bound id ${packageIdentity}`,
    );
  }
  const setup = await runSetupDriver({
    driverInput: args['setup-driver'],
    context,
    extensionId: executedExtensionId,
    manifest,
    activationMode: args['activation-mode'],
    accessTier: args['access-tier'],
  });

  const observations = [];
  for (const testCase of corpusInfo.corpus.cases) {
    for (const client of corpusInfo.corpus.clients) {
      if (!supportedClients.has(client.id)) {
        observations.push(unsupportedObservation(testCase, client));
        continue;
      }
      const originResults = [];
      for (const origin of client.origins) {
        originResults.push(
          await runOriginCase({
            context,
            origin,
            testCase,
            detectionSelector,
            readinessSelector,
            driverRuntimeReady: setup.runtimeReady,
            settleMs,
          }),
        );
      }
      observations.push({
        caseId: testCase.id,
        clientId: client.id,
        supported: true,
        evidence: { browserNetwork: { originResults }, artifacts: [] },
      });
    }
  }

  const document = {
    $schema: '../schema/observation.schema.json',
    schemaVersion: '1.0.0',
    runId: `${slug(args['extension-name'])}-${recordedAt.slice(0, 10)}-${packageSha256.slice(0, 12)}`,
    recordedAt,
    executionMode: 'browser-network',
    corpus: { id: corpusInfo.corpus.corpusId, sha256: corpusInfo.sha256 },
    methodology: {
      id: methodologyInfo.methodology.methodologyId,
      sha256: methodologyInfo.sha256,
    },
    setup: {
      profile: 'fresh-temporary',
      activationMode: args['activation-mode'],
      accessTier: args['access-tier'],
      qualifiers: setup.qualifiers,
      readinessProof: setup.readinessProof,
      runtimeReady: setup.runtimeReady,
      driver: setup.driver,
      evidence: setup.evidence,
      evidenceSha256: setup.evidenceSha256,
    },
    extension: {
      name: args['extension-name'],
      version: manifest.version,
      extensionId: preparedPackage.packageStoreExtensionId,
      packageSha256,
      packageFormat: preparedPackage.packageFormat,
      packageTreeBound: true,
      executedExtensionId,
      sourceRevision: null,
      sourceBundleSha256: unpackedSha256,
      sourceDirty: null,
      acquisition: args.acquisition ?? 'package-path artifact unpacked for an isolated run',
    },
    environment: {
      chromeVersion,
      osName: platform() === 'darwin' ? 'macOS' : platform(),
      osVersion: detectOsVersion(),
      architecture: arch(),
    },
    observations,
  };
  process.stdout.write(stableJson(document));
} finally {
  await context?.close().catch(() => {});
  await rm(profileDir, { recursive: true, force: true });
  await preparedPackage.cleanup().catch(() => {});
}

async function runOriginCase({
  context,
  origin,
  testCase,
  detectionSelector,
  readinessSelector,
  driverRuntimeReady,
  settleMs,
}) {
  const page = await context.newPage();
  const target = canonicalProbe(testCase.url);
  const control = canonicalProbe(testCase.fixture.controlUrl);
  const destination = testCase.fixture.destinationUrl
    ? canonicalProbe(testCase.fixture.destinationUrl)
    : null;
  let targetHits = 0;
  let controlHits = 0;
  let destinationHits = 0;
  const unexpectedOutboundOrigins = new Set();
  const errors = [];
  let probeInjected = false;
  let extensionRuntimeReady = false;
  let monitorReady = false;
  let detectionMonitorReady = false;
  let extensionDetectionObserved = null;

  try {
    await page.route('**/*', async (route) => {
      const requestUrl = route.request().url();
      if (requestUrl.startsWith('chrome-extension://') || requestUrl === 'about:blank') {
        await route.continue();
        return;
      }
      const parsed = safeUrl(requestUrl);
      if (!parsed) {
        await route.abort();
        return;
      }
      const pagePath = `${origin}/__mailshade_benchmark__/v1`;
      if (requestUrl === pagePath || requestUrl.startsWith(`${pagePath}?`)) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: fixtureShell(testCase.id),
        });
        return;
      }
      if (sameProbe(parsed, control)) {
        controlHits += 1;
        await fulfillProbe(route, testCase.fixture.delivery === 'anchor');
        return;
      }
      if (sameProbe(parsed, target)) {
        targetHits += 1;
        if (testCase.kind === 'link' && destination) {
          await route.fulfill({ status: 302, headers: { location: destination.href }, body: '' });
        } else {
          await fulfillProbe(route, testCase.kind === 'link');
        }
        return;
      }
      if (destination && sameProbe(parsed, destination)) {
        destinationHits += 1;
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>safe destination</title>',
        });
        return;
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        unexpectedOutboundOrigins.add(parsed.origin);
      }
      await route.abort();
    });

    monitorReady = true;
    await page.goto(`${origin}/__mailshade_benchmark__/v1`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(settleMs);
    extensionRuntimeReady = driverRuntimeReady;
    if (readinessSelector) {
      extensionRuntimeReady &&= (await page.locator(readinessSelector).count()) > 0;
      if (!extensionRuntimeReady) {
        errors.push(`readiness selector not observed: ${readinessSelector}`);
      }
    }
    let beforeDetectionCount = 0;
    if (detectionSelector) {
      beforeDetectionCount = await page.locator(detectionSelector).count();
      detectionMonitorReady = true;
    }

    if (testCase.kind === 'link') {
      errors.push(
        'generic runner does not execute link cases because programmatic anchor.click is not a trusted user gesture',
      );
      return {
        origin,
        extensionRuntimeReady,
        probeInjected: false,
        monitorReady,
        controlRequestObserved: false,
        probeUrlRequestObserved: false,
        destinationRequestObserved: false,
        detectionMonitorReady,
        extensionDetectionObserved,
        unexpectedOutboundOrigins: [...unexpectedOutboundOrigins].sort(),
        errors,
      };
    }
    await injectControl(page, testCase.fixture.controlUrl, testCase.fixture.delivery);
    await page.waitForTimeout(Math.min(settleMs, 500));
    await injectProbe(page, testCase);
    probeInjected = true;
    await page.waitForTimeout(settleMs);

    if (detectionSelector) {
      const afterDetectionCount = await page
        .locator(detectionSelector)
        .count()
        .catch(() => beforeDetectionCount);
      extensionDetectionObserved = afterDetectionCount > beforeDetectionCount;
    }
  } catch (error) {
    errors.push(sanitizeError(error));
  } finally {
    await page.close().catch(() => {});
  }

  return {
    origin,
    extensionRuntimeReady,
    probeInjected,
    monitorReady,
    controlRequestObserved: controlHits > 0,
    probeUrlRequestObserved: targetHits > 0,
    destinationRequestObserved: destinationHits > 0,
    detectionMonitorReady,
    extensionDetectionObserved,
    unexpectedOutboundOrigins: [...unexpectedOutboundOrigins].sort(),
    errors,
  };
}

async function injectControl(page, controlUrl, delivery) {
  await page.evaluate(
    ({ url, type }) => {
      if (type === 'anchor') {
        const frame = document.createElement('iframe');
        frame.hidden = true;
        frame.src = url;
        document.body.append(frame);
        return;
      }
      if (type === 'beacon') {
        navigator.sendBeacon(url, 'benchmark-control');
        return;
      }
      const image = document.createElement('img');
      image.alt = '';
      image.src = url;
      document.body.append(image);
    },
    { url: controlUrl, type: delivery },
  );
}

async function injectProbe(page, testCase) {
  await page.evaluate((probe) => {
    if (probe.fixture.delivery === 'anchor') {
      const anchor = document.createElement('a');
      anchor.id = 'email-tracker-blocker-benchmark-link';
      anchor.href = probe.url;
      anchor.textContent = 'benchmark link';
      document.body.append(anchor);
      anchor.click();
      return;
    }
    if (probe.fixture.delivery === 'beacon') {
      navigator.sendBeacon(probe.url, 'benchmark-probe');
      return;
    }
    if (probe.fixture.delivery === 'css-background') {
      const element = document.createElement('div');
      element.id = 'email-tracker-blocker-benchmark-css';
      element.style.width = `${probe.fixture.width ?? 1}px`;
      element.style.height = `${probe.fixture.height ?? 1}px`;
      element.style.backgroundImage = `url("${probe.url.replaceAll('"', '%22')}")`;
      document.body.append(element);
      return;
    }
    const image = document.createElement('img');
    image.id = 'email-tracker-blocker-benchmark-image';
    image.alt = '';
    image.width = probe.fixture.width ?? 1;
    image.height = probe.fixture.height ?? 1;
    image.src = probe.url;
    document.body.append(image);
  }, testCase);
}

function unsupportedObservation(testCase, client) {
  return {
    caseId: testCase.id,
    clientId: client.id,
    supported: false,
    evidence: {
      browserNetwork: {
        originResults: client.origins.map((origin) => ({
          origin,
          extensionRuntimeReady: null,
          probeInjected: null,
          monitorReady: null,
          controlRequestObserved: null,
          probeUrlRequestObserved: null,
          destinationRequestObserved: null,
          detectionMonitorReady: null,
          extensionDetectionObserved: null,
          unexpectedOutboundOrigins: [],
          errors: [],
        })),
      },
      artifacts: [],
    },
  };
}

async function fulfillProbe(route, html) {
  if (html) {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>probe</title>',
    });
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: 'image/gif',
    body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  });
}

function fixtureShell(caseId) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>benchmark</title></head><body><main role="main"><article data-case="${caseId}"><div class="ii gt"><div class="a3s aiL">Synthetic email fixture</div></div></article></main></body></html>`;
}

function canonicalProbe(value) {
  return new URL(value);
}

function sameProbe(actual, expected) {
  actual.hash = '';
  expected.hash = '';
  return actual.href === expected.href;
}

function safeUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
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

function sanitizeError(error) {
  return String(error?.message ?? error)
    .replaceAll(/https?:\/\/[^\s"']+/g, (value) => {
      try {
        return new URL(value).origin;
      } catch {
        return '[url]';
      }
    })
    .slice(0, 500);
}

function parsePositiveInteger(value, name) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 60_000) fail(`${name} must be 1..60000`);
  return parsed;
}

function slug(value) {
  const result = value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '');
  return result || 'extension';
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
  process.stderr.write(`browser-runner: ${message}\n`);
  process.exit(1);
}
