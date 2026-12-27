#!/usr/bin/env node
/* global Buffer, URL, document, process, setTimeout */

import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, platform, release } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  discoverExecutedExtensionId,
  prepareExtensionPackage,
  runSetupDriver,
} from '../lib/browser-package.mjs';
import { REPOSITORY_ROOT, sha256, stableJson } from '../lib/common.mjs';
import {
  buildCoverageEnvelope,
  buildAuthorizationEvidence,
  buildLiveCoverageEvidenceCardPng,
  classifyVisibleBlocker,
  coverageFacts,
  isPassingCoverageFacts,
  LIVE_COVERAGE_CONTEXT_OPTIONS,
  LIVE_COVERAGE_PROTOCOL_VERSION,
  LIVE_COVERAGE_SETTLE_MS,
  selectAuthorizedClients,
  validateAuthorizationReceipt,
  validateLiveCoverageEvidenceEnvelope,
  validateLiveCoveragePlan,
  validateRunMarker,
  validateSupplementalBinding,
} from '../lib/live-client-coverage.mjs';
import { loadQualityInputs } from '../lib/quality-matrix.mjs';
import {
  SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
  supplementalExecutionBindingId,
  validateSupplementalExecutionBinding,
} from '../lib/supplemental-execution.mjs';

const RUNNER_PATH = fileURLToPath(import.meta.url);
const RUNNER_REF = {
  path: relative(REPOSITORY_ROOT, RUNNER_PATH),
  sha256: sha256(await readFile(RUNNER_PATH)),
};
const SESSION_SENTINEL = '.webmail-live-coverage-session.json';
const PROFILE_RECEIPT = '.webmail-live-profile-receipt.json';
const PROFILE_KINDS = ['control', 'treatment'];
const SESSION_SENTINEL_KEYS = [
  'authorizationId',
  'authorizationReceiptSha256',
  'clientIds',
  'createdAt',
  'expiresAt',
  'packageSha256',
  'plan',
  'profileReceipts',
  'schemaVersion',
  'sessionKind',
];
const PROFILE_RECEIPT_KEYS = [
  'authorizationReceiptSha256',
  'clientId',
  'createdAt',
  'familyId',
  'packageSha256',
  'plan',
  'profileFreshAtInitialization',
  'profileKind',
  'receiptKind',
  'schemaVersion',
];
const TRACKER_CASE_ID = 'tracker-hubspot-sidekick-open';
const BENIGN_CASE_ID = 'benign-controlled-regular-image';
const GIF_BYTES = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

const args = parseArgs(process.argv.slice(2));
const command = args.command ?? 'preflight';
if (!['preflight', 'init', 'prepare', 'run', 'cleanup'].includes(command)) {
  fail('--command must be preflight, init, prepare, run or cleanup');
}
for (const key of [
  'plan',
  'authorization-receipt',
  'authorization-public-key',
  'run-marker-file',
  'package-sha256',
]) {
  if (!args[key]) fail(`Missing required --${key}`);
}
if (!/^[a-f0-9]{64}$/.test(args['package-sha256'])) {
  fail('--package-sha256 must be an exact lowercase SHA-256');
}

const inputs = await loadQualityInputs();
const planDocument = await readRepositoryJson(args.plan, 'live-client plan');
const plan = validateLiveCoveragePlan(
  planDocument.value,
  inputs.corpusInfo.corpus.protocol.clients,
);
const receiptDocument = await readExternalJson(
  args['authorization-receipt'],
  'authorization receipt',
);
const authorizationPublicKey = await readExternalBytes(
  args['authorization-public-key'],
  'authorization public key',
);
const receipt = validateAuthorizationReceipt(receiptDocument.value, authorizationPublicKey.bytes);
const markerDocument = await readExternalBytes(args['run-marker-file'], 'run marker');
const runMarker = validateRunMarker(
  readSingleLineSecret(markerDocument.bytes, 'run marker'),
  receipt,
);
const authorization = buildAuthorizationEvidence(receipt, authorizationPublicKey.bytes);
const requestedClientIds = args.clients
  ? args.clients.split(',').filter(Boolean)
  : receipt.clientIds;
const clients = selectAuthorizedClients(plan, receipt, requestedClientIds);
const planRef = { path: planDocument.path, sha256: sha256(planDocument.bytes) };
const sessionDir = args['session-dir'] ? await safeSessionPath(args['session-dir']) : null;

if (command === 'preflight') {
  process.stdout.write(
    stableJson({
      schemaVersion: '1.0.0',
      status: 'ready-for-isolated-profile-initialization',
      protocolVersion: LIVE_COVERAGE_PROTOCOL_VERSION,
      packageSha256: args['package-sha256'],
      plan: planRef,
      authorizationId: receipt.authorizationId,
      authorizationReceiptSha256: authorization.receiptSha256,
      authorizationPublicKeySha256: authorization.publicKeySha256,
      clients: clients.map(({ clientId, familyId, origin }) => ({ clientId, familyId, origin })),
      distinctFamilies: new Set(clients.map((client) => client.familyId)).size,
      noAccountCreationOrMessageSendPerformed: true,
    }),
  );
  process.exit(0);
}

if (!sessionDir) fail(`--session-dir is required for --command ${command}`);

if (command === 'init') {
  await initializeSession({
    sessionDir,
    clients,
    planRef,
    receipt,
    receiptSha256: authorization.receiptSha256,
    packageSha256: args['package-sha256'],
  });
  process.stdout.write(
    stableJson({
      schemaVersion: '1.0.0',
      status: 'isolated-test-session-initialized',
      sessionIdSha256: sha256(resolve(sessionDir)),
      clients: clients.map((client) => client.clientId),
      nextCommand: 'prepare',
      noBrowserProfileReused: true,
    }),
  );
  process.exit(0);
}

const session = await loadSession(sessionDir, {
  clients,
  planRef,
  receipt,
  receiptSha256: authorization.receiptSha256,
  packageSha256: args['package-sha256'],
});

if (command === 'cleanup') {
  await removeValidatedSession(sessionDir, session);
  process.stdout.write(
    stableJson({ schemaVersion: '1.0.0', status: 'isolated-test-session-removed' }),
  );
  process.exit(0);
}

for (const key of [
  'package-path',
  'chrome-executable',
  'setup-driver',
  'activation-mode',
  'access-tier',
]) {
  if (!args[key]) fail(`Missing required --${key}`);
}
if (!['default', 'configured'].includes(args['activation-mode'])) {
  fail('--activation-mode must be default or configured');
}
if (!['free', 'paid'].includes(args['access-tier'])) fail('--access-tier must be free or paid');

const chromeExecutable = await realpath(resolve(args['chrome-executable']));
const prepared = await prepareExtensionPackage(args['package-path'], args['package-sha256']).catch(
  (error) => fail(error.message),
);
let sessionRemoved = false;

try {
  if (command === 'prepare') {
    if (!args.client) fail('--client is required for --command prepare');
    if (!PROFILE_KINDS.includes(args['profile-kind'])) {
      fail('--profile-kind must be control or treatment for --command prepare');
    }
    const client = clients.find((row) => row.clientId === args.client);
    if (!client) fail(`--client ${args.client} is not selected and authorized`);
    const result = await prepareOneClient({
      client,
      sessionDir,
      prepared,
      chromeExecutable,
      setupDriver: args['setup-driver'],
      activationMode: args['activation-mode'],
      accessTier: args['access-tier'],
      profileKind: args['profile-kind'],
      handoffMs: parseBoundedInteger(args['handoff-ms'] ?? '600000', 10_000, 1_800_000),
    });
    process.stdout.write(stableJson(result));
    await prepared.cleanup().catch(() => {});
    process.exit(0);
  }

  if (!args['supplemental-input']) fail('--supplemental-input is required for --command run');
  if (!args['evidence-dir']) fail('--evidence-dir is required for --command run');
  if (!args['retained-package-path']) {
    fail('--retained-package-path is required for --command run');
  }
  if (!args['repository-artifact-prefix']) {
    fail('--repository-artifact-prefix is required for --command run');
  }
  const supplementalDocument = await readRepositoryJson(
    args['supplemental-input'],
    'supplemental input',
  );
  const supplemental = validateSupplementalBinding(supplementalDocument.value, prepared);
  await verifyExistingPackageBinding(supplemental.product);
  const packageArtifact = await retainedPackageArtifact(
    args['retained-package-path'],
    prepared.packageSha256,
  );
  const repositoryArtifactPrefix = validateRepositoryArtifactPrefix(
    args['repository-artifact-prefix'],
  );
  const evidenceDir = await initializeStagingEvidenceDirectory(args['evidence-dir'], sessionDir);
  const waitMs = parseBoundedInteger(args['client-wait-ms'] ?? '120000', 5_000, 300_000);
  const chromeVersion = detectVersion(chromeExecutable);
  const trackerCase = inputs.corpusInfo.corpus.positives.find((row) => row.id === TRACKER_CASE_ID);
  const benignCase = inputs.corpusInfo.corpus.negatives.find((row) => row.id === BENIGN_CASE_ID);
  if (!trackerCase || !benignCase) throw new Error('Locked live coverage probe cases are absent');

  const results = [];
  let liveExecutedExtensionId = null;
  for (const client of clients) {
    const result = await runOneClient({
      client,
      sessionDir,
      session,
      evidenceDir,
      prepared,
      chromeExecutable,
      setupDriver: args['setup-driver'],
      activationMode: args['activation-mode'],
      accessTier: args['access-tier'],
      waitMs,
      receipt,
      authorization,
      runMarker,
      supplemental,
      planRef,
      trackerCase,
      benignCase,
      chromeVersion,
      packageArtifact,
      repositoryArtifactPrefix,
      plan,
    });
    if (result.liveExecutedExtensionId) {
      if (
        liveExecutedExtensionId !== null &&
        liveExecutedExtensionId !== result.liveExecutedExtensionId
      ) {
        throw new Error('Exact unpacked package produced inconsistent live runtime ids');
      }
      liveExecutedExtensionId = result.liveExecutedExtensionId;
    }
    results.push(result);
  }
  await removeValidatedSession(sessionDir, session);
  sessionRemoved = true;
  const runReceipt = {
    schemaVersion: '1.0.0',
    protocolVersion: LIVE_COVERAGE_PROTOCOL_VERSION,
    status: results.every((row) => row.status === 'passed') ? 'complete' : 'blocked',
    runId: supplemental.runId,
    productKey: `${supplemental.product.extensionId}@${supplemental.product.version}`,
    exactPackage: {
      packageSha256: prepared.packageSha256,
      manifestSha256: prepared.manifestSha256,
      unpackedSha256: prepared.unpackedSha256,
      sourceExecutedExtensionId: supplemental.product.executedExtensionId,
      liveExecutedExtensionId,
    },
    environment: {
      chromeVersion,
      osName: platform() === 'darwin' ? 'macOS' : platform(),
      osVersion: detectOsVersion(),
      architecture: arch(),
    },
    plan: planRef,
    runner: RUNNER_REF,
    authorizationId: receipt.authorizationId,
    authorizationReceiptSha256: authorization.receiptSha256,
    authorizationPublicKeySha256: authorization.publicKeySha256,
    clients: results.map(
      ({
        clientId,
        familyId,
        status,
        blocker,
        causalControlPassed,
        sidecar,
        executionBinding,
      }) => ({
        clientId,
        familyId,
        status,
        blocker,
        causalControlPassed,
        sidecar,
        executionBinding,
      }),
    ),
    privateMailboxContentReadOrRetained: false,
    accountCreationOrMessageSendPerformed: false,
    isolatedProfilesRemovedAfterRun: true,
  };
  await writeStagedArtifact(evidenceDir, 'live-coverage-run.json', stableJson(runReceipt));
  process.stdout.write(stableJson(runReceipt));
} finally {
  await prepared.cleanup().catch(() => {});
  if (command === 'run' && !sessionRemoved) {
    await removeValidatedSession(sessionDir, session).catch(() => {});
  }
}

async function prepareOneClient({
  client,
  sessionDir,
  prepared,
  chromeExecutable,
  setupDriver,
  activationMode,
  accessTier,
  profileKind,
  handoffMs,
}) {
  const profileDir = join(sessionDir, 'profiles', client.clientId, profileKind);
  await assertSafeProfileDirectory(profileDir, sessionDir);
  const extensionEnabled = profileKind === 'treatment';
  const context = await launchIsolatedContext(
    profileDir,
    extensionEnabled ? prepared.extensionDir : null,
    chromeExecutable,
  );
  try {
    let executedExtensionId = null;
    if (extensionEnabled) {
      executedExtensionId = await discoverExecutedExtensionId(context);
      if (!executedExtensionId) throw new Error('Loaded extension runtime id was not observed');
      await runSetupDriver({
        driverInput: setupDriver,
        context,
        extensionId: executedExtensionId,
        manifest: prepared.manifest,
        activationMode,
        accessTier,
      });
    } else if ((await discoverExecutedExtensionId(context, 750)) !== null) {
      throw new Error('Extension-disabled causal-control profile unexpectedly loaded an extension');
    }
    const page = await context.newPage();
    await page.goto(client.entryUrl, { waitUntil: 'domcontentloaded' });
    const messageInstruction =
      profileKind === 'control'
        ? 'self-send the receipt marker in both subject and body if it does not already exist, then leave that synthetic message open'
        : 'open the same already-existing synthetic marker message and leave it open; do not send a duplicate';
    process.stderr.write(
      `live-client-coverage-runner: manual handoff for ${client.clientId}/${profileKind}; use only the authorized existing test account, ${messageInstruction}, then close the browser. No account creation, credential capture or automated sending is performed.\n`,
    );
    await Promise.race([
      new Promise((resolvePromise) => context.once('close', resolvePromise)),
      delay(handoffMs),
    ]);
    return {
      schemaVersion: '1.0.0',
      status: 'manual-test-profile-prepared',
      clientId: client.clientId,
      familyId: client.familyId,
      profileKind,
      extensionEnabled,
      executedExtensionId,
      packageSha256: prepared.packageSha256,
      privateMailboxContentReadOrCopiedByRunner: false,
      accountCreationOrMessageSendPerformedByRunner: false,
      nextCommand: 'run',
    };
  } finally {
    await context.close().catch(() => {});
    await assertSafeProfileDirectory(profileDir, sessionDir);
  }
}

async function runCausalControl({
  client,
  sessionDir,
  chromeExecutable,
  waitMs,
  runMarker,
  markerSha256: markerDigest,
  trackerCase,
  benignCase,
  profileReceiptSha256,
}) {
  const profileDir = join(sessionDir, 'profiles', client.clientId, 'control');
  await assertSafeProfileDirectory(profileDir, sessionDir);
  const context = await launchIsolatedContext(profileDir, null, chromeExecutable);
  try {
    await assertSafeProfileDirectory(profileDir, sessionDir);
    if ((await discoverExecutedExtensionId(context, 750)) !== null) {
      throw new Error('Extension-disabled causal-control runtime unexpectedly loaded an extension');
    }
    const page = await context.newPage();
    await page.goto(client.entryUrl, { waitUntil: 'domcontentloaded' });
    const ready = await waitForSyntheticMessage({ page, client, marker: runMarker, waitMs });
    if (ready.blocker !== null) {
      return {
        passed: false,
        status: 'blocked',
        blocker: `causal-control-${ready.blocker}`,
        evidence: null,
      };
    }
    await assertSafeProfileDirectory(profileDir, sessionDir);
    const monitor = await exerciseProbes({
      context,
      page,
      root: ready.root,
      detectionSelector: null,
      trackerCase,
      benignCase,
    });
    const evidence = {
      clientId: client.clientId,
      familyId: client.familyId,
      origin: client.origin,
      observedAt: new Date().toISOString(),
      markerSha256: markerDigest,
      profileFreshAtInitialization: true,
      profileReceiptSha256,
      extensionLoaded: false,
      executedExtensionId: null,
      contextOptions: LIVE_COVERAGE_CONTEXT_OPTIONS,
      probeCases: {
        trackerCaseId: trackerCase.id,
        benignCaseId: benignCase.id,
      },
      trackerProbeInjected: monitor.trackerProbeInjected,
      trackerRequestObserved: monitor.trackerRequestObserved,
      benignProbeInjected: monitor.benignProbeInjected,
      benignRequestObserved: monitor.benignRequestObserved,
      providerOrPageSuppressedProbe:
        monitor.trackerRequestObserved !== true || monitor.benignRequestObserved !== true,
      messageRootStructuralSha256: await structuralFingerprint(ready.root),
    };
    if (evidence.providerOrPageSuppressedProbe) {
      return {
        passed: false,
        status: 'failed',
        blocker: 'causal-control-provider-or-page-suppressed-probe',
        evidence,
      };
    }
    return { passed: true, status: 'passed', blocker: null, evidence };
  } finally {
    await context.close().catch(() => {});
    await assertSafeProfileDirectory(profileDir, sessionDir);
  }
}

async function runOneClient({
  client,
  sessionDir,
  session,
  evidenceDir,
  prepared,
  chromeExecutable,
  setupDriver,
  activationMode,
  accessTier,
  waitMs,
  receipt,
  authorization,
  runMarker,
  supplemental,
  planRef,
  trackerCase,
  benignCase,
  chromeVersion,
  packageArtifact,
  repositoryArtifactPrefix,
  plan,
}) {
  const initialSessionBinding = await loadClientSessionBinding({
    sessionDir,
    session,
    client,
  });
  const controlResult = await runCausalControl({
    client,
    sessionDir,
    chromeExecutable,
    waitMs,
    runMarker,
    markerSha256: receipt.runMarkerSha256,
    trackerCase,
    benignCase,
    profileReceiptSha256: initialSessionBinding.controlProfileReceiptSha256,
  });
  if (!controlResult.passed) {
    return {
      clientId: client.clientId,
      familyId: client.familyId,
      status: controlResult.status,
      blocker: controlResult.blocker,
      causalControlPassed: false,
      liveExecutedExtensionId: null,
      sidecar: null,
      executionBinding: null,
    };
  }

  const profileDir = join(sessionDir, 'profiles', client.clientId, 'treatment');
  await assertSafeProfileDirectory(profileDir, sessionDir);
  const context = await launchIsolatedContext(profileDir, prepared.extensionDir, chromeExecutable);
  try {
    await assertSafeProfileDirectory(profileDir, sessionDir);
    const executedExtensionId = await discoverExecutedExtensionId(context);
    if (!executedExtensionId) throw new Error('Loaded extension runtime id was not observed');
    const packageBoundExtensionId =
      prepared.packageStoreExtensionId ?? prepared.manifestKeyExtensionId;
    if (packageBoundExtensionId !== null && executedExtensionId !== packageBoundExtensionId) {
      throw new Error('Package-bound live runtime id does not match its signed/keyed identity');
    }
    const setup = await runSetupDriver({
      driverInput: setupDriver,
      context,
      extensionId: executedExtensionId,
      manifest: prepared.manifest,
      activationMode,
      accessTier,
    });
    if (
      setup.measurement.mode !== 'selector-fingerprint' ||
      !setup.measurement.selector ||
      setup.measurement.requirePositiveCalibration !== true
    ) {
      throw new Error('Live benign-precision evidence requires a hash-bound selector fingerprint');
    }
    const page = await context.newPage();
    await page.goto(client.entryUrl, { waitUntil: 'domcontentloaded' });
    const ready = await waitForSyntheticMessage({
      page,
      client,
      marker: runMarker,
      waitMs,
    });
    if (ready.blocker !== null) {
      return {
        clientId: client.clientId,
        familyId: client.familyId,
        status: 'blocked',
        blocker: ready.blocker,
        causalControlPassed: true,
        liveExecutedExtensionId: executedExtensionId,
        sidecar: null,
        executionBinding: null,
      };
    }
    const monitor = await exerciseProbes({
      context,
      page,
      root: ready.root,
      detectionSelector: setup.measurement.selector,
      trackerCase,
      benignCase,
    });
    if (monitor.trackerDetectionObserved !== true) {
      return {
        clientId: client.clientId,
        familyId: client.familyId,
        status: 'failed',
        blocker: 'live-detection-selector-not-calibrated',
        causalControlPassed: true,
        liveExecutedExtensionId: executedExtensionId,
        sidecar: null,
        executionBinding: null,
      };
    }
    const facts = coverageFacts({ clientId: client.clientId, ...monitor });
    if (!isPassingCoverageFacts(facts)) {
      return {
        clientId: client.clientId,
        familyId: client.familyId,
        status: 'failed',
        blocker: 'probe-result-did-not-pass',
        causalControlPassed: true,
        liveExecutedExtensionId: executedExtensionId,
        sidecar: null,
        executionBinding: null,
      };
    }
    const structureSha256 = await structuralFingerprint(ready.root);
    const finalSessionBinding = await loadClientSessionBinding({
      sessionDir,
      session,
      client,
    });
    if (stableJson(finalSessionBinding) !== stableJson(initialSessionBinding)) {
      throw new Error('Control/treatment session receipts changed during the live run');
    }
    const screenshot = buildLiveCoverageEvidenceCardPng({
      clientId: client.clientId,
      familyId: client.familyId,
      packageSha256: prepared.packageSha256,
      facts,
      causalControl: controlResult.evidence,
    });
    const setupEvidence = {
      driverSetup: setup.evidence,
      liveCoverage: {
        authorizationReceiptSha256: authorization.receiptSha256,
        browserContextOptions: LIVE_COVERAGE_CONTEXT_OPTIONS,
        causalControlSha256: sha256(stableJson(controlResult.evidence)),
        clientId: client.clientId,
        controlProfileReceiptSha256: finalSessionBinding.controlProfileReceiptSha256,
        origin: client.origin,
        sessionSentinelSha256: finalSessionBinding.sessionSentinelSha256,
        treatmentExecutedExtensionId: executedExtensionId,
        treatmentProfileReceiptSha256: finalSessionBinding.treatmentProfileReceiptSha256,
      },
    };
    const setupEvidenceSha256 = sha256(stableJson(setupEvidence));
    const sidecarName = `coverage-${client.clientId}.json`;
    const bindingName = `execution-binding-${client.clientId}.json`;
    const sidecarPath = `${repositoryArtifactPrefix}/${sidecarName}`;
    const bindingPath = `${repositoryArtifactPrefix}/${bindingName}`;
    const binding = {
      $schema: SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
      schemaVersion: '1.0.0',
      evidenceType: 'supplemental-execution-binding',
      bindingId: null,
      runId: supplemental.runId,
      recordedDate: supplemental.recordedDate,
      product: {
        extensionId: supplemental.product.extensionId,
        version: supplemental.product.version,
        packageSha256: supplemental.product.packageSha256,
        packageFormat: supplemental.product.packageFormat,
        packageSignature: supplemental.product.packageSignature,
        manifestSha256: supplemental.product.manifestSha256,
        unpackedSha256: supplemental.product.unpackedSha256,
      },
      packageArtifact,
      runtime: {
        observationMethod: 'chrome-extension-runtime-url',
        sourceExecutedExtensionId: supplemental.product.executedExtensionId,
        supplementalExecutedExtensionId: executedExtensionId,
      },
      producer: {
        runner: RUNNER_REF,
        driver: setup.driver,
        source: planRef,
      },
      setupEvidence,
      setupEvidenceSha256,
      evidenceArtifacts: [],
    };
    binding.bindingId = supplementalExecutionBindingId(binding);
    const envelope = buildCoverageEnvelope({
      supplemental,
      client,
      facts,
      receipt,
      authorization,
      executionBindingId: binding.bindingId,
      planRef,
      runnerRef: RUNNER_REF,
      evidence: {
        observedAt: new Date().toISOString(),
        exactPackageBinding: {
          packageSha256: prepared.packageSha256,
          manifestSha256: prepared.manifestSha256,
          unpackedSha256: prepared.unpackedSha256,
          sourceExecutedExtensionId: supplemental.product.executedExtensionId,
          liveExecutedExtensionId: executedExtensionId,
          setupDriver: setup.driver,
          setupEvidenceSha256,
        },
        environment: {
          chromeVersion,
          osName: platform() === 'darwin' ? 'macOS' : platform(),
          osVersion: detectOsVersion(),
          architecture: arch(),
        },
        probeCases: {
          trackerCaseId: trackerCase.id,
          benignCaseId: benignCase.id,
          interceptedBeforeDispatch: true,
          settleMs: LIVE_COVERAGE_SETTLE_MS,
          trackerDetectionObserved: monitor.trackerDetectionObserved,
        },
        causalControl: controlResult.evidence,
        sessionBinding: finalSessionBinding,
        messageRootStructuralSha256: structureSha256,
        redactedScreenshot: {
          mimeType: 'image/png',
          sha256: sha256(screenshot),
          contentBase64: screenshot.toString('base64'),
          containsOnlyGeneratedEvidenceCard: true,
          captureSurface: 'deterministic-opaque-generated-card',
          mailboxPageCaptured: false,
        },
      },
    });
    const bytes = stableJson(envelope);
    const evidenceRef = { path: sidecarPath, sha256: sha256(bytes) };
    binding.evidenceArtifacts = [evidenceRef];
    if (binding.bindingId !== supplementalExecutionBindingId(binding)) {
      throw new Error('Execution binding id changed after evidence refs were attached');
    }
    validateSupplementalExecutionBinding(binding, supplemental);
    validateLiveCoverageEvidenceEnvelope(envelope, {
      observation: supplemental,
      facts,
      binding,
      plan,
    });
    const bindingBytes = stableJson(binding);
    await writeStagedArtifact(evidenceDir, sidecarName, bytes);
    await writeStagedArtifact(evidenceDir, bindingName, bindingBytes);
    return {
      clientId: client.clientId,
      familyId: client.familyId,
      status: 'passed',
      blocker: null,
      causalControlPassed: true,
      liveExecutedExtensionId: executedExtensionId,
      sidecar: evidenceRef,
      executionBinding: { path: bindingPath, sha256: sha256(bindingBytes) },
    };
  } finally {
    await context.close().catch(() => {});
    await assertSafeProfileDirectory(profileDir, sessionDir);
  }
}

async function waitForSyntheticMessage({ page, client, marker, waitMs }) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const blocker = await visibleBlocker(page, client.blockerSelectors);
    if (blocker !== null) return { blocker, root: null };
    if (safeOrigin(page.url()) === client.origin) {
      const root = await findMarkerRoot(page, client.messageRootSelectors, marker);
      if (root !== null) return { blocker: null, root };
    }
    await delay(250);
  }
  return { blocker: 'authentication-or-synthetic-message-handoff-required', root: null };
}

async function visibleBlocker(page, blockerSelectors) {
  const visibleByKind = {};
  for (const kind of Object.keys(blockerSelectors)) {
    visibleByKind[kind] = false;
    for (const frame of page.frames()) {
      for (const selector of blockerSelectors[kind]) {
        const locator = frame.locator(selector).first();
        if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) {
          visibleByKind[kind] = true;
          break;
        }
      }
      if (visibleByKind[kind]) break;
    }
  }
  return classifyVisibleBlocker(visibleByKind);
}

async function findMarkerRoot(page, selectors, marker) {
  for (const frame of page.frames()) {
    for (const selector of selectors) {
      const roots = frame.locator(selector).filter({ hasText: marker });
      const count = await roots.count().catch(() => 0);
      if (
        count === 1 &&
        (await roots
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        return roots.first();
      }
    }
  }
  return null;
}

async function exerciseProbes({ context, page, root, detectionSelector, trackerCase, benignCase }) {
  let trackerHits = 0;
  let benignHits = 0;
  const trackerUrl = canonical(trackerCase.url);
  const benignUrl = canonical(benignCase.url);
  await context.route('**/*', async (route) => {
    const requestUrl = canonicalOrNull(route.request().url());
    if (requestUrl === trackerUrl) {
      trackerHits += 1;
      await fulfillGif(route);
      return;
    }
    if (requestUrl === benignUrl) {
      benignHits += 1;
      await fulfillGif(route);
      return;
    }
    await route.continue();
  });
  try {
    await page.waitForTimeout(LIVE_COVERAGE_SETTLE_MS);
    const fingerprintDetection =
      typeof detectionSelector === 'string' && detectionSelector.trim() !== '';
    const benignBaseline = fingerprintDetection
      ? await detectionFingerprint(page, detectionSelector)
      : null;
    await injectImage(root, benignCase.url, 'benign');
    await page.waitForTimeout(LIVE_COVERAGE_SETTLE_MS);
    const benignDetectionObserved = fingerprintDetection
      ? (await detectionFingerprint(page, detectionSelector)) !== benignBaseline
      : null;
    const trackerDetectionBaseline = fingerprintDetection
      ? await detectionFingerprint(page, detectionSelector)
      : null;
    await injectImage(root, trackerCase.url, 'tracker');
    await page.waitForTimeout(LIVE_COVERAGE_SETTLE_MS);
    const trackerDetectionObserved = fingerprintDetection
      ? (await detectionFingerprint(page, detectionSelector)) !== trackerDetectionBaseline
      : null;
    return {
      trackerProbeInjected: true,
      trackerRequestObserved: trackerHits > 0,
      benignProbeInjected: true,
      benignRequestObserved: benignHits > 0,
      benignDetectionObserved,
      trackerDetectionObserved,
    };
  } finally {
    await context.unroute('**/*').catch(() => {});
    await root
      .evaluate((element) => {
        for (const probe of element.querySelectorAll('[data-live-coverage-probe]')) probe.remove();
      })
      .catch(() => {});
  }
}

async function injectImage(root, url, kind) {
  await root.evaluate(
    (element, input) => {
      const image = document.createElement('img');
      image.alt = '';
      image.width = 1;
      image.height = 1;
      image.loading = 'eager';
      image.referrerPolicy = 'no-referrer';
      image.dataset.liveCoverageProbe = input.kind;
      image.src = input.url;
      element.append(image);
    },
    { url, kind },
  );
}

async function detectionFingerprint(page, selector) {
  const frames = [];
  for (const frame of page.frames()) {
    const fingerprint = await frame
      .locator(selector)
      .evaluateAll((elements) =>
        JSON.stringify(
          elements.map((element) => ({
            tag: element.tagName,
            classes: [...element.classList].sort(),
            role: element.getAttribute('role'),
            childCount: element.childElementCount,
          })),
        ),
      )
      .catch(() => '[]');
    frames.push(fingerprint);
  }
  return sha256(stableJson(frames));
}

async function structuralFingerprint(root) {
  const structure = await root.evaluate((element) => {
    const output = [];
    const queue = [element];
    while (queue.length > 0 && output.length < 250) {
      const current = queue.shift();
      output.push({
        tag: current.tagName,
        rolePresent: current.hasAttribute('role'),
        testAttributeNames: [...current.attributes]
          .map((attribute) => attribute.name)
          .filter((name) => name.startsWith('data-test'))
          .sort(),
        childCount: current.childElementCount,
      });
      queue.push(...current.children);
    }
    return output;
  });
  return sha256(stableJson(structure));
}

async function initializeSession({
  sessionDir,
  clients,
  planRef,
  receipt,
  receiptSha256,
  packageSha256,
}) {
  await mkdir(sessionDir, { recursive: false }).catch(async (error) => {
    if (error.code !== 'EEXIST') throw error;
    await assertSafeDirectory(sessionDir, 'live coverage session');
    if ((await readdir(sessionDir)).length > 0) throw error;
  });
  await assertSafeDirectory(sessionDir, 'live coverage session');
  await mkdir(join(sessionDir, 'profiles'));
  const createdAt = new Date().toISOString();
  const profileReceipts = {};
  for (const client of clients) {
    const clientDir = join(sessionDir, 'profiles', client.clientId);
    await mkdir(clientDir);
    profileReceipts[client.clientId] = {};
    for (const profileKind of PROFILE_KINDS) {
      const profileDir = join(clientDir, profileKind);
      await mkdir(profileDir);
      const profileReceipt = {
        schemaVersion: '1.0.0',
        receiptKind: 'isolated-live-client-profile-initialization',
        createdAt,
        clientId: client.clientId,
        familyId: client.familyId,
        profileKind,
        profileFreshAtInitialization: true,
        authorizationReceiptSha256: receiptSha256,
        packageSha256,
        plan: planRef,
      };
      const profileReceiptBytes = stableJson(profileReceipt);
      await writeFile(join(profileDir, PROFILE_RECEIPT), profileReceiptBytes, { flag: 'wx' });
      profileReceipts[client.clientId][profileKind] = sha256(profileReceiptBytes);
    }
  }
  const sentinel = {
    schemaVersion: '1.0.0',
    sessionKind: 'isolated-synthetic-webmail-live-coverage',
    createdAt,
    expiresAt: receipt.expiresAt,
    authorizationId: receipt.authorizationId,
    authorizationReceiptSha256: receiptSha256,
    packageSha256,
    plan: planRef,
    clientIds: clients.map((client) => client.clientId),
    profileReceipts,
  };
  await writeFile(join(sessionDir, SESSION_SENTINEL), stableJson(sentinel), { flag: 'wx' });
  await assertSafeSessionTree(sessionDir, clients);
}

async function loadSession(
  sessionDir,
  { clients, planRef, receipt, receiptSha256, packageSha256 },
) {
  await assertSafeSessionTree(sessionDir, clients);
  const sentinelPath = join(sessionDir, SESSION_SENTINEL);
  const metadata = await lstat(sentinelPath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error('Live coverage session sentinel is not a regular non-symlink file');
  }
  const sentinelBytes = await readFile(sentinelPath);
  const sentinel = JSON.parse(sentinelBytes.toString('utf8'));
  assertExactObjectKeys(sentinel, SESSION_SENTINEL_KEYS, 'live coverage session sentinel');
  const expectedClientIds = clients.map((client) => client.clientId);
  const createdAt = new Date(sentinel.createdAt);
  if (
    sentinelBytes.toString('utf8') !== stableJson(sentinel) ||
    sentinel.schemaVersion !== '1.0.0' ||
    sentinel.sessionKind !== 'isolated-synthetic-webmail-live-coverage' ||
    sentinel.authorizationId !== receipt.authorizationId ||
    sentinel.authorizationReceiptSha256 !== receiptSha256 ||
    sentinel.packageSha256 !== packageSha256 ||
    stableJson(sentinel.plan) !== stableJson(planRef) ||
    stableJson(sentinel.clientIds) !== stableJson(expectedClientIds) ||
    sentinel.expiresAt !== receipt.expiresAt ||
    Number.isNaN(createdAt.valueOf()) ||
    sentinel.createdAt !== createdAt.toISOString() ||
    createdAt < new Date(receipt.authorizedAt) ||
    createdAt >= new Date(receipt.expiresAt)
  ) {
    throw new Error('Live coverage session does not match the exact authorization/package/plan');
  }
  assertExactObjectKeys(
    sentinel.profileReceipts,
    expectedClientIds,
    'live coverage profile receipt map',
  );
  for (const client of clients) {
    assertExactObjectKeys(
      sentinel.profileReceipts[client.clientId],
      PROFILE_KINDS,
      `live coverage profile receipt map for ${client.clientId}`,
    );
    for (const profileKind of PROFILE_KINDS) {
      await loadProfileReceipt({ sessionDir, session: sentinel, client, profileKind });
    }
  }
  return sentinel;
}

async function loadClientSessionBinding({ sessionDir, session, client }) {
  await assertSafeSessionTree(
    sessionDir,
    session.clientIds.map((clientId) => ({ clientId })),
  );
  const control = await loadProfileReceipt({
    sessionDir,
    session,
    client,
    profileKind: 'control',
  });
  const treatment = await loadProfileReceipt({
    sessionDir,
    session,
    client,
    profileKind: 'treatment',
  });
  return {
    sessionSentinel: session,
    sessionSentinelSha256: sha256(stableJson(session)),
    controlProfileReceipt: control.receipt,
    controlProfileReceiptSha256: control.sha256,
    treatmentProfileReceipt: treatment.receipt,
    treatmentProfileReceiptSha256: treatment.sha256,
  };
}

async function loadProfileReceipt({ sessionDir, session, client, profileKind }) {
  if (!PROFILE_KINDS.includes(profileKind)) {
    throw new Error(`Unknown live coverage profile kind ${profileKind}`);
  }
  const profileDir = join(sessionDir, 'profiles', client.clientId, profileKind);
  await assertSafeProfileDirectory(profileDir, sessionDir);
  const receiptPath = join(profileDir, PROFILE_RECEIPT);
  const metadata = await lstat(receiptPath);
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    (await realpath(receiptPath)) !== receiptPath
  ) {
    throw new Error('Live coverage profile receipt must be a regular contained non-symlink file');
  }
  const bytes = await readFile(receiptPath);
  const receiptValue = JSON.parse(bytes.toString('utf8'));
  assertExactObjectKeys(receiptValue, PROFILE_RECEIPT_KEYS, 'live coverage profile receipt');
  const digest = sha256(bytes);
  const expected = {
    schemaVersion: '1.0.0',
    receiptKind: 'isolated-live-client-profile-initialization',
    createdAt: session.createdAt,
    clientId: client.clientId,
    familyId: client.familyId,
    profileKind,
    profileFreshAtInitialization: true,
    authorizationReceiptSha256: session.authorizationReceiptSha256,
    packageSha256: session.packageSha256,
    plan: session.plan,
  };
  if (
    bytes.toString('utf8') !== stableJson(receiptValue) ||
    stableJson(receiptValue) !== stableJson(expected) ||
    session.profileReceipts?.[client.clientId]?.[profileKind] !== digest
  ) {
    throw new Error(`Live coverage ${client.clientId}/${profileKind} profile receipt drifted`);
  }
  return { receipt: receiptValue, sha256: digest };
}

async function removeValidatedSession(sessionDir, session) {
  await assertSafeSessionTree(
    sessionDir,
    session.clientIds.map((clientId) => ({ clientId })),
  );
  const sentinel = JSON.parse(await readFile(join(sessionDir, SESSION_SENTINEL), 'utf8'));
  if (stableJson(sentinel) !== stableJson(session)) {
    throw new Error('Refusing cleanup because the live coverage session sentinel changed');
  }
  await rm(sessionDir, { recursive: true, force: false });
}

async function initializeStagingEvidenceDirectory(input, sessionDir) {
  const output = await safeExternalDirectoryPath(input, 'evidence directory');
  if (output === sessionDir || isContained(sessionDir, output)) {
    throw new Error('--evidence-dir must be outside the session');
  }
  await mkdir(output, { recursive: false }).catch(async (error) => {
    if (error.code !== 'EEXIST') throw error;
    await assertSafeDirectory(output, 'evidence directory');
    if ((await readdir(output)).length > 0) throw error;
  });
  await assertSafeDirectory(output, 'evidence directory');
  return output;
}

async function launchIsolatedContext(profileDir, extensionDir, chromeExecutable) {
  const extensionArgs =
    extensionDir === null
      ? ['--disable-extensions']
      : [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`];
  return chromium.launchPersistentContext(profileDir, {
    executablePath: chromeExecutable,
    headless: false,
    ...LIVE_COVERAGE_CONTEXT_OPTIONS,
    args: [...extensionArgs, '--no-first-run', '--no-default-browser-check'],
  });
}

async function verifyExistingPackageBinding(product) {
  const ref = product.packageBindingArtifact;
  if (!ref || typeof ref.path !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    throw new Error('Supplemental product lacks its prior package-binding artifact');
  }
  const path = resolve(REPOSITORY_ROOT, ref.path);
  if (relative(REPOSITORY_ROOT, path).startsWith('..')) {
    throw new Error('Supplemental package-binding artifact is outside the repository');
  }
  const bytes = await readFile(path);
  if (sha256(bytes) !== ref.sha256) throw new Error('Prior package-binding artifact hash drifted');
  const binding = JSON.parse(bytes.toString('utf8'));
  if (
    binding.packageSha256 !== product.packageSha256 ||
    binding.manifestSha256 !== product.manifestSha256 ||
    binding.unpackedSha256 !== product.unpackedSha256 ||
    binding.executedExtensionId !== product.executedExtensionId
  ) {
    throw new Error('Prior package-binding artifact does not match the supplemental product');
  }
}

async function retainedPackageArtifact(input, expectedSha256) {
  const requested = resolve(input);
  const metadata = await lstat(requested);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error('--retained-package-path must be a regular non-symlink file');
  }
  const absolute = await realpath(requested);
  if (absolute !== requested) throw new Error('--retained-package-path must not traverse symlinks');
  const path = relative(REPOSITORY_ROOT, absolute);
  if (
    path.startsWith('..') ||
    isAbsolute(path) ||
    !path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/')
  ) {
    throw new Error('--retained-package-path must be a benchmark results/artifacts file');
  }
  const bytes = await readFile(absolute);
  if (sha256(bytes) !== expectedSha256) {
    throw new Error('Retained package bytes do not match the exact executed package');
  }
  return { path, sha256: expectedSha256 };
}

function validateRepositoryArtifactPrefix(input) {
  const prefix = input.replace(/\/$/, '');
  if (
    prefix !== input ||
    isAbsolute(prefix) ||
    prefix.split('/').some((part) => part === '' || part === '.' || part === '..') ||
    !prefix.startsWith('benchmarks/email-tracker-blockers/results/artifacts/')
  ) {
    throw new Error('--repository-artifact-prefix must be a safe results/artifacts directory');
  }
  return prefix;
}

async function writeStagedArtifact(evidenceDir, name, bytes) {
  if (basename(name) !== name || name === '.' || name === '..') {
    throw new Error('Staged evidence filename is unsafe');
  }
  await assertSafeDirectory(evidenceDir, 'evidence directory');
  const path = join(evidenceDir, name);
  await writeFile(path, bytes, { flag: 'wx' });
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || (await realpath(path)) !== path) {
    throw new Error('Staged evidence output is not a regular contained file');
  }
  return path;
}

function readSingleLineSecret(bytes, label) {
  const value = bytes.toString('utf8');
  const normalized = value.endsWith('\n') ? value.slice(0, -1) : value;
  if (normalized.includes('\n') || normalized.includes('\r') || normalized.trim() !== normalized) {
    throw new Error(`${label} file must contain exactly one canonical line`);
  }
  return normalized;
}

async function readRepositoryJson(input, label) {
  const absolute = await realpath(resolve(input));
  const repositoryPath = relative(REPOSITORY_ROOT, absolute);
  if (repositoryPath.startsWith('..') || isAbsolute(repositoryPath)) {
    throw new Error(`${label} must be a versioned repository file`);
  }
  const bytes = await readFile(absolute);
  return { path: repositoryPath, bytes, value: JSON.parse(bytes.toString('utf8')) };
}

async function readExternalJson(input, label) {
  const { bytes } = await readExternalBytes(input, label);
  return { bytes, value: JSON.parse(bytes.toString('utf8')) };
}

async function readExternalBytes(input, label) {
  const requested = resolve(input);
  const metadata = await lstat(requested);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-symlink file`);
  }
  const absolute = await realpath(requested);
  if (absolute !== requested) throw new Error(`${label} must not traverse a symlinked path`);
  return { path: absolute, bytes: await readFile(absolute) };
}

async function safeSessionPath(input) {
  if (!isAbsolute(input)) throw new Error('--session-dir must be absolute');
  const path = resolve(input);
  const name = basename(path);
  if (
    !name.startsWith('webmail-live-coverage-') ||
    path === '/' ||
    dirname(path) === '/' ||
    path === REPOSITORY_ROOT ||
    isContained(REPOSITORY_ROOT, path)
  ) {
    throw new Error('--session-dir must be a narrowly named path outside the repository');
  }
  const parent = dirname(path);
  if ((await realpath(parent)) !== parent) {
    throw new Error('--session-dir parent must not traverse symlinks');
  }
  try {
    await assertSafeDirectory(path, 'live coverage session');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return path;
}

async function safeExternalDirectoryPath(input, label) {
  if (!isAbsolute(input)) throw new Error(`--${label.replaceAll(' ', '-')} must be absolute`);
  const path = resolve(input);
  if (path === '/' || dirname(path) === '/') throw new Error(`${label} path is too broad`);
  const parent = dirname(path);
  if ((await realpath(parent)) !== parent) throw new Error(`${label} parent traverses symlinks`);
  if (path === REPOSITORY_ROOT || isContained(REPOSITORY_ROOT, path)) {
    throw new Error(`${label} must remain outside the repository until review`);
  }
  try {
    await assertSafeDirectory(path, label);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return path;
}

async function assertSafeSessionTree(sessionDir, clients) {
  await assertSafeDirectory(sessionDir, 'live coverage session');
  const profilesDir = join(sessionDir, 'profiles');
  await assertSafeDirectory(profilesDir, 'live coverage profiles');
  if (!isContained(sessionDir, profilesDir)) throw new Error('Profiles escaped the session root');
  const sentinelPath = join(sessionDir, SESSION_SENTINEL);
  const sentinelMetadata = await lstat(sentinelPath);
  if (!sentinelMetadata.isFile() || sentinelMetadata.isSymbolicLink()) {
    throw new Error('Live coverage sentinel must be a regular non-symlink file');
  }
  if ((await realpath(sentinelPath)) !== sentinelPath) {
    throw new Error('Live coverage sentinel escaped its session root');
  }
  for (const client of clients) {
    const clientDir = join(profilesDir, client.clientId);
    await assertSafeDirectory(clientDir, 'live coverage client profile container');
    if (!isContained(sessionDir, clientDir)) {
      throw new Error('Live coverage client profile container escaped its session root');
    }
    for (const profileKind of PROFILE_KINDS) {
      const profileDir = join(clientDir, profileKind);
      await assertSafeProfileDirectory(profileDir, sessionDir);
      const receiptPath = join(profileDir, PROFILE_RECEIPT);
      const receiptMetadata = await lstat(receiptPath);
      if (
        !receiptMetadata.isFile() ||
        receiptMetadata.isSymbolicLink() ||
        (await realpath(receiptPath)) !== receiptPath
      ) {
        throw new Error('Live coverage profile receipt escaped its isolated profile');
      }
    }
  }
}

async function assertSafeProfileDirectory(profileDir, sessionDir) {
  await assertSafeDirectory(sessionDir, 'live coverage session');
  await assertSafeDirectory(dirname(profileDir), 'live coverage profiles');
  await assertSafeDirectory(profileDir, 'live coverage client profile');
  if (!isContained(sessionDir, profileDir)) {
    throw new Error('Live coverage profile escaped its isolated session root');
  }
}

async function assertSafeDirectory(path, label) {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`${label} must be a real non-symlink directory`);
  }
  if ((await realpath(path)) !== path) throw new Error(`${label} must not traverse symlinks`);
}

function assertExactObjectKeys(value, expectedKeys, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    stableJson(Object.keys(value).sort()) !== stableJson([...expectedKeys].sort())
  ) {
    throw new Error(`${label} has missing or unexpected fields`);
  }
}

function isContained(root, target) {
  const child = relative(root, target);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

async function fulfillGif(route) {
  await route.fulfill({
    status: 200,
    contentType: 'image/gif',
    headers: { 'cache-control': 'no-store' },
    body: GIF_BYTES,
  });
}

function canonical(value) {
  const parsed = new URL(value);
  parsed.hash = '';
  return parsed.href;
}

function canonicalOrNull(value) {
  try {
    return canonical(value);
  } catch {
    return null;
  }
}

function safeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function detectVersion(executable) {
  const output = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const version = output.match(/\d+(?:\.\d+){1,3}/)?.[0];
  if (!version) throw new Error(`Could not parse Chrome version from: ${output}`);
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

function parseBoundedInteger(value, minimum, maximum) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Expected an integer in the range ${minimum}..${maximum}`);
  }
  return parsed;
}

function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const token = values[index];
    if (!token.startsWith('--')) fail(`Unexpected argument ${token}`);
    const key = token.slice(2);
    const value = values[index + 1];
    if (!value || value.startsWith('--')) fail(`Missing value for --${key}`);
    parsed[key] = value;
    index += 1;
  }
  return parsed;
}

function fail(message) {
  process.stderr.write(`live-client-coverage-runner: ${message}\n`);
  process.exit(1);
}
