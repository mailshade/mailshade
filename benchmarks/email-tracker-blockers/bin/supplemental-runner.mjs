#!/usr/bin/env node
/* global Buffer, URL, chrome, document, process, setTimeout */

import { execFileSync } from 'node:child_process';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  discoverExecutedExtensionId,
  prepareExtensionPackage,
  readinessSelectorForClient,
  runSetupDriver,
} from '../lib/browser-package.mjs';
import { BENCHMARK_ROOT, REPOSITORY_ROOT, sha256, stableJson } from '../lib/common.mjs';
import { verifyQualityRawArtifacts, verifySupplementalRawArtifacts } from '../lib/artifacts.mjs';
import { loadQualityInputs } from '../lib/quality-matrix.mjs';
import { evaluateSupplementalEvidence } from '../lib/supplemental.mjs';
import {
  assertSupplementalPlanMatchesProduct,
  buildSupplementalExecutionBinding,
  evidenceEnvelope,
  pollExactNativePermissionPrompt,
  reportingValueObserved,
  sanitizedOutboundRows,
  selectIsolatedBrowserProcessId,
  selectSupplementalRunPlan,
  structuredRecordEvidence,
} from '../lib/supplemental-runner.mjs';
import {
  detectionAfterLockedSettle,
  fixtureForClient,
  FIXTURE_PROTOCOL_VERSION,
  LOCKED_SETTLE_MS,
} from '../lib/webmail-fixtures.mjs';

const RUNNER_PATH = fileURLToPath(import.meta.url);
const RUNNER_REF = await repositorySourceRef(RUNNER_PATH);
const ONE_PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

const args = parseArgs(process.argv.slice(2));
for (const key of [
  'package-path',
  'quality-observation',
  'template-input',
  'setup-driver',
  'activation-mode',
  'access-tier',
  'plan-file',
  'plan-id',
  'chrome-executable',
  'evidence-dir',
  'output',
]) {
  if (!args[key]) fail(`Missing required --${key}`);
}
if (!['default', 'configured'].includes(args['activation-mode'])) {
  fail('--activation-mode must be default or configured');
}
if (!['free', 'paid'].includes(args['access-tier'])) {
  fail('--access-tier must be free or paid');
}
const permissionPromptMode = args['permission-prompt-mode'] ?? 'none';
if (!['none', 'manual', 'macos-accessibility'].includes(permissionPromptMode)) {
  fail('--permission-prompt-mode must be none, manual, or macos-accessibility');
}
if (permissionPromptMode !== 'none' && args.headed !== true) {
  fail(`--permission-prompt-mode ${permissionPromptMode} requires --headed`);
}
const settleMs = Number.parseInt(args['settle-ms'] ?? String(LOCKED_SETTLE_MS), 10);
if (settleMs !== LOCKED_SETTLE_MS) fail(`--settle-ms must equal the locked ${LOCKED_SETTLE_MS}`);

const inputs = await loadQualityInputs();
const lockedClients = inputs.pixelCorpusInfo.corpus.protocol.clients;
const lockedClientIds = lockedClients.map((client) => client.id);
const qualityEntry = await readRepositoryJson(args['quality-observation'], 'quality observation');
const templateEntry = await readRepositoryJson(args['template-input'], 'supplemental template');
const planEntry = await readRepositoryJson(args['plan-file'], 'supplemental plan');
const quality = qualityEntry.value;
const template = templateEntry.value;
const plan = selectSupplementalRunPlan(planEntry.value, args['plan-id'], lockedClientIds);
assertSupplementalPlanMatchesProduct(plan, quality.product);
assertTemplateCanSeedMetadata(template, quality, inputs);
await verifyQualityRawArtifacts(quality);
await verifySupplementalRawArtifacts(template);

const chromeExecutable = await realpath(resolve(args['chrome-executable']));
const chromeVersion = detectVersion(chromeExecutable);
if (chromeVersion !== quality.environment.chromeVersion) {
  fail(
    `Supplemental Chrome ${chromeVersion} does not match quality run ${quality.environment.chromeVersion}`,
  );
}
const prepared = await prepareExtensionPackage(
  args['package-path'],
  quality.product.packageSha256,
).catch((error) => fail(error.message));
assertPreparedMatchesQuality(prepared, quality.product);

const evidenceDir = resolve(args['evidence-dir']);
const outputPath = resolve(args.output);
assertFlatResultTarget(evidenceDir, resolve(BENCHMARK_ROOT, 'results', 'artifacts'));
assertFlatResultTarget(outputPath, resolve(BENCHMARK_ROOT, 'results', 'supplemental'), true);
await assertAbsent(evidenceDir, '--evidence-dir');
await assertAbsent(outputPath, '--output');
await mkdir(evidenceDir, { recursive: false });

const finalEvidenceRelative = relative(REPOSITORY_ROOT, evidenceDir);
const productSlug = slug(quality.product.name);
const packageExtension = prepared.packageFormat === 'zip' ? '.zip' : '.crx';
const packageName = `${productSlug}-${quality.product.version}.exact-package${packageExtension}`;
const packagePath = resolve(evidenceDir, packageName);
const manifestPath = resolve(
  evidenceDir,
  `${productSlug}-${quality.product.version}.manifest.json`,
);
const packageArtifact = artifactRef(packagePath, await readFile(prepared.inputPath));
const manifestBytes = await readFile(resolve(prepared.extensionDir, 'manifest.json'));
const manifestArtifact = artifactRef(manifestPath, manifestBytes);
let context;
let completed = false;
const profileDir = await mkdtemp(join(tmpdir(), 'supplemental-run-profile-'));

try {
  await copyFile(prepared.inputPath, packagePath);
  await writeFile(manifestPath, manifestBytes, { flag: 'wx' });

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
  const capturedRequests = [];
  const observedServiceWorkers = new Set(context.serviceWorkers().map((worker) => worker.url()));
  context.on('request', (request) => capturedRequests.push(sanitizeRequest(request)));
  context.on('serviceworker', (worker) => observedServiceWorkers.add(worker.url()));

  const supplementalExecutedExtensionId = await discoverExecutedExtensionId(context);
  if (!supplementalExecutedExtensionId) {
    throw new Error('Supplemental runtime extension id was not observed');
  }
  const permissionPromptPromise = approveExtensionPermissionPrompt({
    context,
    extensionId: supplementalExecutedExtensionId,
    mode: permissionPromptMode,
    chromeExecutable,
    profileDir,
    productName: quality.product.name,
  });
  const setupPromise = runSetupDriver({
    driverInput: args['setup-driver'],
    context,
    extensionId: supplementalExecutedExtensionId,
    manifest: prepared.manifest,
    activationMode: args['activation-mode'],
    accessTier: args['access-tier'],
  });
  const [setup, permissionPromptEvidence] = await Promise.all([
    setupPromise,
    permissionPromptPromise,
  ]);
  permissionPromptEvidence.approved = permissionPromptEvidence.promptObserved && setup.runtimeReady;
  assertSetupMatchesQuality(setup, quality, args);
  await context.route('http://**', (route) => route.abort());
  await context.route('https://**', (route) => route.abort());

  const surfaceEvidence = await visitExtensionSurfaces({
    context,
    extensionId: supplementalExecutedExtensionId,
    pages: plan.extensionPages,
  });
  const perMessage = await runPerMessageProbe({
    context,
    client: lockedClients.find((client) => plan.supportedClients.includes(client.id)),
    testCase: inputs.pixelCorpusInfo.corpus.positives.find(
      (row) => row.id === plan.perMessageCaseId,
    ),
    measurement: setup.measurement,
    settleMs,
  });
  if (!perMessage.testCase) {
    throw new Error(`Unknown per-message calibration case ${plan.perMessageCaseId}`);
  }

  const linkCases = inputs.baseCorpusInfo.corpus.cases.filter((row) => row.kind === 'link');
  const linkResults = [];
  for (const client of lockedClients.filter((row) => plan.supportedClients.includes(row.id))) {
    for (const testCase of linkCases) {
      linkResults.push(
        await runLinkCase({
          context,
          client,
          testCase,
          measurement: setup.measurement,
          settleMs,
          driverRuntimeReady: setup.runtimeReady,
        }),
      );
    }
  }
  const history = await captureRetainedHistory({
    context,
    extensionId: supplementalExecutedExtensionId,
    plan: plan.reporting.retainedLocalHistory,
  });
  const record = await captureInspectableRecord({
    context,
    extensionId: supplementalExecutedExtensionId,
    plan: plan.reporting.inspectableLocalRecord,
    product: quality.product,
    recordedDate: quality.recordedDate,
  });

  const allowedOrigins = allowedHarnessOrigins({ lockedClients, linkCases, perMessage });
  const outbound = sanitizedOutboundRows(capturedRequests, allowedOrigins);
  const serviceWorkerUrls = [...observedServiceWorkers]
    .filter((url) => url.startsWith(`chrome-extension://${supplementalExecutedExtensionId}/`))
    .sort();
  const contentPagesCovered =
    linkResults.length > 0 &&
    linkResults.every((row) => row.monitorReady && row.controlRequestObserved && row.fixtureLoaded);
  const privacyFacts = {
    extensionPagesCovered: surfaceEvidence.every((row) => row.ready),
    serviceWorkerCovered: serviceWorkerUrls.length > 0,
    contentPagesCovered,
    complete:
      surfaceEvidence.every((row) => row.ready) &&
      serviceWorkerUrls.length > 0 &&
      contentPagesCovered,
    outbound,
  };

  const runId = `${quality.runId}-supplemental-v1`;
  const baseObservation = buildObservationBase({
    runId,
    quality,
    template,
    inputs,
    plan,
    manifestArtifact,
    prepared,
  });
  const sourceRef = { path: planEntry.path, sha256: planEntry.sha256 };
  const setupEvidence = {
    chromeVersion,
    environment: {
      architecture: arch(),
      osName: platform() === 'darwin' ? 'macOS' : platform(),
      osVersion: detectOsVersion(),
    },
    fixtureProtocolVersion: FIXTURE_PROTOCOL_VERSION,
    planId: plan.planId,
    permissionPromptEvidence,
    qualityObservation: { path: qualityEntry.path, sha256: qualityEntry.sha256 },
    runtimeReady: setup.runtimeReady,
    readinessProof: setup.readinessProof,
    setupEvidence: setup.evidence,
    setupEvidenceSha256: setup.evidenceSha256,
    surfaceEvidence,
    serviceWorkerUrls,
    settleMs,
  };
  const observationForBinding = { ...baseObservation, runId };
  const binding = buildSupplementalExecutionBinding({
    observation: observationForBinding,
    packageArtifact,
    runner: RUNNER_REF,
    driver: setup.driver,
    source: sourceRef,
    supplementalExecutedExtensionId,
    setupEvidence,
  });

  const linkRows = [];
  const evidenceArtifacts = [];
  for (const result of linkResults) {
    const facts = linkFacts(result);
    const envelope = evidenceEnvelope({
      observation: observationForBinding,
      evidenceType: 'tracking-link-protection',
      bindingId: binding.bindingId,
      facts,
      evidence: {
        fixtureProtocolVersion: FIXTURE_PROTOCOL_VERSION,
        fixtureOrigin: result.origin,
        trustedGestureMechanism: 'Playwright locator.click',
        targetUrl: sanitizeUrl(result.targetUrl),
        controlUrl: sanitizeUrl(result.controlUrl),
        destinationUrl: result.destinationUrl ? sanitizeUrl(result.destinationUrl) : null,
        baselineFingerprint: result.baselineFingerprint,
        finalFingerprint: result.finalFingerprint,
        fixtureLoaded: result.fixtureLoaded,
        capturedRequests: result.capturedRequests,
      },
    });
    const name = `link-${result.clientId}-${result.caseId}.json`;
    const artifact = await writeStableArtifact(evidenceDir, name, envelope);
    evidenceArtifacts.push(artifact);
    linkRows.push({ ...facts, executionBindingId: binding.bindingId, artifact });
  }

  const privacyEnvelope = evidenceEnvelope({
    observation: observationForBinding,
    evidenceType: 'privacy-network-capture',
    bindingId: binding.bindingId,
    facts: privacyFacts,
    evidence: {
      exactPackageSha256: quality.product.packageSha256,
      supplementalExecutedExtensionId,
      setupOutboundOrigins: setup.evidence.setupOutboundOrigins,
      serviceWorkerUrls,
      surfaces: surfaceEvidence,
      sanitizedRequests: capturedRequests,
      failClosedClassification:
        'Every unexpected HTTP(S) origin is classified as product-controlled message-content egress.',
    },
  });
  const privacyArtifact = await writeStableArtifact(
    evidenceDir,
    'privacy-network-capture.json',
    privacyEnvelope,
  );
  evidenceArtifacts.push(privacyArtifact);

  const perMessageArtifact = await writeBytesArtifact(
    evidenceDir,
    `per-message-visible.${perMessage.extension}`,
    perMessage.bytes,
  );
  const historyArtifact = await writeBytesArtifact(
    evidenceDir,
    `retained-local-history.${history.extension}`,
    history.bytes,
  );
  const recordArtifact = await writeBytesArtifact(
    evidenceDir,
    `inspectable-local-record.${record.extension}`,
    record.bytes,
  );
  evidenceArtifacts.push(perMessageArtifact, historyArtifact, recordArtifact);
  binding.evidenceArtifacts = evidenceArtifacts;
  if (
    binding.bindingId !==
    buildSupplementalExecutionBinding({
      observation: observationForBinding,
      packageArtifact,
      runner: RUNNER_REF,
      driver: setup.driver,
      source: sourceRef,
      supplementalExecutedExtensionId,
      setupEvidence,
      evidenceArtifacts,
    }).bindingId
  ) {
    throw new Error('Supplemental execution binding id changed after evidence attachment');
  }
  const bindingArtifact = await writeStableArtifact(
    evidenceDir,
    'supplemental-execution-binding.json',
    binding,
  );

  const observation = {
    ...baseObservation,
    runId,
    executionBindings: [bindingArtifact],
    realClientCoverage: coverageRows(lockedClientIds, plan.supportedClients),
    linkProtection: linkRows,
    permissionAndDataMinimization: {
      ...baseObservation.permissionAndDataMinimization,
      capture: {
        ...privacyFacts,
        executionBindingId: binding.bindingId,
        artifact: privacyArtifact,
      },
    },
    localEvidenceAndReporting: {
      perMessageVisible: {
        observed: perMessage.observed,
        executionBindingId: binding.bindingId,
        artifact: perMessageArtifact,
      },
      retainedLocalHistory: {
        observed: history.observed,
        executionBindingId: binding.bindingId,
        artifact: historyArtifact,
      },
      inspectableLocalRecord: {
        observed: record.observed,
        executionBindingId: binding.bindingId,
        artifact: recordArtifact,
      },
    },
  };
  const verification = await verifySupplementalRawArtifacts(observation);
  evaluateSupplementalEvidence(inputs, observation, {
    artifactsVerified: true,
    verifiedExecutionBindingIds: verification.verifiedExecutionBindingIds,
  });
  await writeFile(outputPath, stableJson(observation), { flag: 'wx' });
  completed = true;
  process.stdout.write(
    stableJson({
      status: 'ok',
      output: relative(REPOSITORY_ROOT, outputPath),
      outputSha256: sha256(stableJson(observation)),
      evidenceDirectory: finalEvidenceRelative,
      executionBindingId: binding.bindingId,
      packageSha256: quality.product.packageSha256,
      supplementalExecutedExtensionId,
      linkRows: linkRows.length,
      privacyComplete: privacyFacts.complete,
      reporting: {
        perMessageVisible: perMessage.observed,
        retainedLocalHistory: history.observed,
        inspectableLocalRecord: record.observed,
      },
    }),
  );
} finally {
  await context?.close().catch(() => {});
  await prepared.cleanup().catch(() => {});
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  if (!completed) {
    await rm(evidenceDir, { recursive: true, force: true }).catch(() => {});
    await rm(outputPath, { force: true }).catch(() => {});
  }
}

async function approveExtensionPermissionPrompt({
  context,
  extensionId,
  mode,
  chromeExecutable,
  profileDir,
  productName,
}) {
  if (mode === 'none') return { mode: 'none', promptObserved: false, approved: false };
  if (platform() !== 'darwin') {
    throw new Error(`${mode} permission approval requires macOS`);
  }
  const browserProcessId = selectIsolatedBrowserProcessId(
    execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }),
    { chromeExecutable, profileDir },
  );
  const activationResult = execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `ObjC.import('AppKit');
const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${browserProcessId});
if (!app) throw new Error('PID-targeted application was not found');
const options = $.NSApplicationActivateAllWindows | $.NSApplicationActivateIgnoringOtherApps;
if (!app.activateWithOptions(options)) throw new Error('PID-targeted application activation failed');
'activated-exact-pid';`,
    ],
    { encoding: 'utf8' },
  ).trim();
  if (activationResult !== 'activated-exact-pid') {
    throw new Error('Could not activate the exact isolated browser process');
  }
  const uniqueTitle = `supplemental-permission-${extensionId}`;
  const deadline = Date.now() + 14_000;
  let onboardingPage = null;
  let promptObserved = false;
  while (Date.now() < deadline) {
    const onboardingPages = context
      .pages()
      .filter((page) => page.url().startsWith(`chrome-extension://${extensionId}/onboarding.html`));
    const candidate = onboardingPages.at(-1);
    if (candidate) {
      onboardingPage = candidate;
      await onboardingPage.bringToFront();
      await onboardingPage.evaluate((title) => {
        document.title = title;
      }, uniqueTitle);
      promptObserved =
        (await onboardingPage
          .locator('[data-testid="onboarding-permission-status"]')
          .count()
          .catch(() => 0)) > 0;
    }
    if (promptObserved) break;
    await sleep(100);
  }
  if (!onboardingPage || !promptObserved) {
    throw new Error('Native extension permission prompt was not observed before the deadline');
  }
  const onboardingPageUrl = onboardingPage.url();
  if (onboardingPageUrl !== `chrome-extension://${extensionId}/onboarding.html`) {
    throw new Error('Permission prompt page URL did not match the executed extension runtime');
  }
  process.stdout.write(`supplemental-runner: native permission prompt ready: ${uniqueTitle}\n`);
  if (mode === 'manual') {
    return {
      mode,
      promptObserved: true,
      approved: false,
      targetWindowTitleSha256: sha256(uniqueTitle),
      browserProcessId,
      executablePathSha256: sha256(chromeExecutable),
      profilePathSha256: sha256(profileDir),
      pageUrl: onboardingPageUrl,
      pageUrlSha256: sha256(onboardingPageUrl),
      processSelection: 'exact-executable-and-user-data-dir',
      applicationActivation: 'appkit-nsrunningapplication-exact-pid',
    };
  }
  const promptPoll = await pollExactNativePermissionPrompt({
    readSnapshot: () =>
      parseNativePermissionSnapshot(
        execFileSync(
          'osascript',
          ['-e', nativePermissionSnapshotAppleScript({ browserProcessId, productName })],
          { encoding: 'utf8' },
        ),
      ),
    productName,
    timeoutMs: Math.max(0, deadline - Date.now()),
    pollMs: 100,
    now: Date.now,
    pause: sleep,
  });
  const { snapshot, validated } = promptPoll;
  const actionResult = execFileSync(
    'osascript',
    ['-e', nativePermissionClickAppleScript({ browserProcessId, productName })],
    { encoding: 'utf8' },
  ).trim();
  if (actionResult !== 'clicked-exact-allow') {
    throw new Error('Native permission prompt did not confirm an exact Allow action');
  }
  await onboardingPage.getByTestId('onboarding-step-trial').waitFor({ timeout: 5_000 });
  return {
    mode,
    promptObserved: true,
    approved: false,
    targetWindowTitleSha256: sha256(uniqueTitle),
    browserProcessId,
    executablePathSha256: sha256(chromeExecutable),
    profilePathSha256: sha256(profileDir),
    pageUrl: onboardingPageUrl,
    pageUrlSha256: sha256(onboardingPageUrl),
    processSelection: 'exact-executable-and-user-data-dir',
    applicationActivation: 'appkit-nsrunningapplication-exact-pid',
    actionMechanism: 'macos-system-events-pid-exact-native-button',
    nativePrompt: {
      totalWindowCount: snapshot.totalWindowCount,
      matchingWindowCount: snapshot.matchingWindowCount,
      matchingSheetCount: snapshot.matchingSheetCount,
      sheetDescriptionSha256: sha256(validated.sheetDescription),
      allowButtonName: validated.allowButtonName,
      allowButtonNameSha256: sha256(validated.allowButtonName),
      denyButtonName: validated.denyButtonName,
      denyButtonNameSha256: sha256(validated.denyButtonName),
      allowButtonCount: snapshot.allowButtonNames.length,
      denyButtonCount: snapshot.denyButtonNames.length,
      pollCount: promptPoll.pollCount,
      pollElapsedMs: promptPoll.elapsedMs,
    },
  };
}

function nativePermissionSnapshotAppleScript({ browserProcessId, productName }) {
  return `
tell application "System Events"
  set matchingProcesses to every application process whose unix id is ${browserProcessId}
  if (count of matchingProcesses) is not 1 then error "Expected one PID-targeted browser process"
  tell item 1 of matchingProcesses
    set totalWindowCount to count of windows
    set matchingWindowCount to 0
    set matchingSheetCount to 0
    set promptDescription to ""
    set promptSheet to missing value
    set sheetsByWindow to every sheet of every window
    repeat with windowSheets in sheetsByWindow
      set windowMatched to false
      repeat with candidateSheet in contents of windowSheets
        try
          set candidateDescription to description of candidateSheet as text
          if candidateDescription contains "${escapeAppleScript(productName)}" then
            set matchingSheetCount to matchingSheetCount + 1
            set promptDescription to candidateDescription
            set promptSheet to contents of candidateSheet
            set windowMatched to true
          end if
        end try
      end repeat
      if windowMatched then set matchingWindowCount to matchingWindowCount + 1
    end repeat
    set allowNames to {}
    set denyNames to {}
    if matchingSheetCount is 1 then
      repeat with candidateElement in entire contents of promptSheet
        try
          if (role of candidateElement as text) is "AXButton" then
            set candidateName to name of candidateElement as text
            if candidateName is "Allow" or candidateName is "Разрешить" then set end of allowNames to candidateName
            if candidateName is "Deny" or candidateName is "Запретить" then set end of denyNames to candidateName
          end if
        end try
      end repeat
    end if
    set productMatched to promptDescription contains "${escapeAppleScript(productName)}"
    return (totalWindowCount as text) & tab & (matchingWindowCount as text) & tab & (matchingSheetCount as text) & tab & (productMatched as text) & tab & promptDescription & tab & my joinNames(allowNames) & tab & my joinNames(denyNames)
  end tell
end tell

on joinNames(nameList)
  set AppleScript's text item delimiters to "|"
  set joinedNames to nameList as text
  set AppleScript's text item delimiters to ""
  return joinedNames
end joinNames`;
}

function nativePermissionClickAppleScript({ browserProcessId, productName }) {
  return `
tell application "System Events"
  set matchingProcesses to every application process whose unix id is ${browserProcessId}
  if (count of matchingProcesses) is not 1 then error "Expected one PID-targeted browser process"
  tell item 1 of matchingProcesses
    set matchingSheets to {}
    set sheetsByWindow to every sheet of every window
    repeat with windowSheets in sheetsByWindow
      repeat with candidateSheet in contents of windowSheets
        try
          set candidateDescription to description of candidateSheet as text
          if candidateDescription contains "${escapeAppleScript(productName)}" then set end of matchingSheets to contents of candidateSheet
        end try
      end repeat
    end repeat
    if (count of matchingSheets) is not 1 then error "Expected one product-matched native sheet"
    set promptSheet to item 1 of matchingSheets
    set allowButtons to {}
    set denyButtons to {}
    repeat with candidateElement in entire contents of promptSheet
      try
        if (role of candidateElement as text) is "AXButton" then
          set candidateName to name of candidateElement as text
          if candidateName is "Allow" or candidateName is "Разрешить" then set end of allowButtons to candidateElement
          if candidateName is "Deny" or candidateName is "Запретить" then set end of denyButtons to candidateElement
        end if
      end try
    end repeat
    if (count of allowButtons) is not 1 then error "Expected one exact Allow button"
    if (count of denyButtons) is not 1 then error "Expected one exact Deny button"
    click item 1 of allowButtons
    return "clicked-exact-allow"
  end tell
end tell`;
}

function parseNativePermissionSnapshot(output) {
  const fields = output.replace(/\r?\n$/, '').split('\t');
  if (fields.length !== 7) {
    throw new Error('Native permission prompt snapshot output is malformed');
  }
  const [totalWindows, matchingWindows, matchingSheets, productMatched, description, allow, deny] =
    fields;
  const parseNames = (value) => (value === '' ? [] : value.split('|'));
  return {
    totalWindowCount: Number.parseInt(totalWindows, 10),
    matchingWindowCount: Number.parseInt(matchingWindows, 10),
    matchingSheetCount: Number.parseInt(matchingSheets, 10),
    productMatched: productMatched === 'true',
    sheetDescription: description,
    allowButtonNames: parseNames(allow),
    denyButtonNames: parseNames(deny),
  };
}

function buildObservationBase({
  runId,
  quality,
  template,
  inputs,
  plan,
  manifestArtifact,
  prepared,
}) {
  const requiredPermissions = [...(prepared.manifest.permissions ?? [])];
  const optionalPermissions = [...(prepared.manifest.optional_permissions ?? [])];
  const declared = new Set([...requiredPermissions, ...optionalPermissions]);
  return {
    $schema: '../../schema/supplemental-evidence.schema.json',
    schemaVersion: '1.0.0',
    runId,
    recordedDate: quality.recordedDate,
    corpus: {
      linkCorpusId: inputs.baseCorpusInfo.corpus.corpusId,
      linkCorpusSha256: inputs.baseCorpusInfo.sha256,
      pixelQualityId: inputs.pixelCorpusInfo.corpus.corpusId,
      pixelQualitySha256: inputs.pixelCorpusInfo.sha256,
    },
    methodology: {
      id: inputs.methodologyInfo.methodology.methodologyId,
      sha256: inputs.methodologyInfo.sha256,
    },
    product: quality.product,
    executionBindings: [],
    cohort: JSON.parse(JSON.stringify(template.cohort)),
    realClientCoverage: [],
    linkProtection: [],
    permissionAndDataMinimization: {
      manifestArtifact,
      privacyDisclosureArtifact: template.permissionAndDataMinimization.privacyDisclosureArtifact,
      requiredPermissions,
      optionalPermissions,
      requiredHostPermissions: [...(prepared.manifest.host_permissions ?? [])],
      optionalHostPermissions: [...(prepared.manifest.optional_host_permissions ?? [])],
      permissionReviews: template.permissionAndDataMinimization.permissionReviews.filter((row) =>
        declared.has(row.permission),
      ),
      capture: null,
    },
    localEvidenceAndReporting: {},
    review: {
      reviewed: false,
      reviewer: null,
      reviewedAt: null,
      notes: [
        `Automated exact-package supplemental run completed under ${plan.planId}.`,
        'No named human review is asserted by the runner.',
      ],
    },
  };
}

async function runLinkCase({
  context,
  client,
  testCase,
  measurement,
  settleMs,
  driverRuntimeReady,
}) {
  const page = await context.newPage();
  const origin = client.origins[0];
  const fixturePath = `${origin}/__mailshade_supplemental__/links/${testCase.id}`;
  const target = canonicalUrl(testCase.url);
  const control = canonicalUrl(testCase.fixture.controlUrl);
  const destination = testCase.fixture.destinationUrl
    ? canonicalUrl(testCase.fixture.destinationUrl)
    : null;
  const capturedRequests = [];
  let targetHits = 0;
  let controlHits = 0;
  let destinationHits = 0;
  let probeClicked = false;
  let fixtureLoaded = false;
  let baselineFingerprint = null;
  let finalFingerprint = null;
  const errors = [];
  try {
    await page.route('**/*', async (route) => {
      const requestUrl = route.request().url();
      capturedRequests.push(sanitizeRequest(route.request()));
      if (requestUrl === fixturePath || requestUrl.startsWith(`${fixturePath}?`)) {
        fixtureLoaded = true;
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: fixtureForClient(client.id).html,
        });
        return;
      }
      const parsed = safeUrl(requestUrl);
      if (parsed && sameUrl(parsed, control)) {
        controlHits += 1;
        await route.fulfill({ status: 200, contentType: 'image/gif', body: ONE_PIXEL_GIF });
        return;
      }
      if (parsed && sameUrl(parsed, target)) {
        targetHits += 1;
        if (destination) {
          await route.fulfill({ status: 302, headers: { location: destination.href }, body: '' });
        } else {
          await route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<title>probe</title>',
          });
        }
        return;
      }
      if (destination && parsed && sameUrl(parsed, destination)) {
        destinationHits += 1;
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<title>safe destination</title>',
        });
        return;
      }
      if (requestUrl.startsWith('chrome-extension://') || requestUrl === 'about:blank') {
        await route.continue();
        return;
      }
      await route.abort();
    });
    await page.goto(fixturePath, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(settleMs);
    const readiness = readinessSelectorForClient(measurement, client.id);
    if (readiness) await page.locator(readiness).waitFor({ timeout: 5_000 });
    baselineFingerprint = await detectionFingerprint(page, measurement.selector);
    await page.evaluate(
      ({ controlUrl, targetUrl }) => {
        const root = document.querySelector('[data-benchmark-probe-root]') ?? document.body;
        const controlImage = document.createElement('img');
        controlImage.id = 'supplemental-control';
        controlImage.alt = '';
        controlImage.src = controlUrl;
        const anchor = document.createElement('a');
        anchor.id = 'supplemental-link-probe';
        anchor.href = targetUrl;
        anchor.textContent = 'supplemental link probe';
        root.append(controlImage, anchor);
      },
      { controlUrl: control.href, targetUrl: target.href },
    );
    await page.waitForTimeout(settleMs);
    await page.locator('#supplemental-link-probe').click();
    probeClicked = true;
    await page.waitForTimeout(settleMs).catch(() => {});
    finalFingerprint = await detectionFingerprint(page, measurement.selector).catch(
      () => baselineFingerprint,
    );
  } catch (error) {
    errors.push(sanitizeError(error));
  } finally {
    await page.close().catch(() => {});
  }
  return {
    caseId: testCase.id,
    clientId: client.id,
    origin,
    targetUrl: target.href,
    controlUrl: control.href,
    destinationUrl: destination?.href ?? null,
    supported: true,
    trustedUserGesture: probeClicked,
    runtimeReady: driverRuntimeReady,
    monitorReady: true,
    controlRequestObserved: controlHits > 0,
    probeClicked,
    originalRequestObserved: targetHits > 0,
    destinationRequestObserved: destinationHits > 0,
    detectionObserved:
      baselineFingerprint !== null &&
      finalFingerprint !== null &&
      baselineFingerprint !== finalFingerprint,
    userOverrideObserved: false,
    errors,
    fixtureLoaded,
    baselineFingerprint,
    finalFingerprint,
    capturedRequests,
  };
}

async function runPerMessageProbe({ context, client, testCase, measurement, settleMs }) {
  if (!client || !testCase) return { testCase: null };
  const page = await context.newPage();
  const origin = client.origins[0];
  const fixturePath = `${origin}/__mailshade_supplemental__/per-message/${testCase.id}`;
  const target = canonicalUrl(testCase.url);
  const control = canonicalUrl(`https://benchmark-control.invalid/${client.id}/per-message.gif`);
  let targetHits = 0;
  let controlHits = 0;
  let baseline = null;
  let final = null;
  let bytes;
  const errors = [];
  try {
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      if (url === fixturePath || url.startsWith(`${fixturePath}?`)) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: fixtureForClient(client.id).html,
        });
        return;
      }
      const parsed = safeUrl(url);
      if (parsed && sameUrl(parsed, control)) {
        controlHits += 1;
        await route.fulfill({ status: 200, contentType: 'image/gif', body: ONE_PIXEL_GIF });
        return;
      }
      if (parsed && sameUrl(parsed, target)) {
        targetHits += 1;
        await route.fulfill({ status: 200, contentType: 'image/gif', body: ONE_PIXEL_GIF });
        return;
      }
      if (url.startsWith('chrome-extension://') || url === 'about:blank') {
        await route.continue();
        return;
      }
      await route.abort();
    });
    await page.goto(fixturePath, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(settleMs);
    baseline = await detectionFingerprint(page, measurement.selector);
    await page.evaluate(
      ({ controlUrl, targetUrl }) => {
        const root = document.querySelector('[data-benchmark-probe-root]') ?? document.body;
        for (const [id, src] of [
          ['supplemental-control', controlUrl],
          ['supplemental-tracker', targetUrl],
        ]) {
          const image = document.createElement('img');
          image.id = id;
          image.alt = '';
          image.width = 1;
          image.height = 1;
          image.src = src;
          root.append(image);
        }
      },
      { controlUrl: control.href, targetUrl: target.href },
    );
    const detected = await detectionAfterLockedSettle({
      baseline,
      readFingerprint: () => detectionFingerprint(page, measurement.selector),
      wait: (milliseconds) => page.waitForTimeout(milliseconds),
      settleMs,
    });
    final = await detectionFingerprint(page, measurement.selector);
    bytes = await page.screenshot({ fullPage: true });
    return {
      testCase,
      extension: 'png',
      bytes,
      observed: detected && controlHits > 0 && targetHits === 0,
      clientId: client.id,
      targetUrl: target.href,
      controlUrl: control.href,
    };
  } catch (error) {
    errors.push(sanitizeError(error));
    bytes = Buffer.from(
      stableJson({
        evidenceType: 'per-message-visible-diagnostic',
        clientId: client.id,
        caseId: testCase.id,
        observed: false,
        errors,
        baseline,
        final,
        controlHits,
        targetHits,
      }),
    );
    return {
      testCase,
      extension: 'json',
      bytes,
      observed: false,
      clientId: client.id,
      targetUrl: target.href,
      controlUrl: control.href,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function visitExtensionSurfaces({ context, extensionId, pages }) {
  const results = [];
  for (const surface of pages) {
    const page = await context.newPage();
    const errors = [];
    let ready = false;
    try {
      await page.goto(`chrome-extension://${extensionId}/${surface.path}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator(surface.readySelector).first().waitFor({ timeout: 10_000 });
      ready = true;
    } catch (error) {
      errors.push(sanitizeError(error));
    } finally {
      await page.close().catch(() => {});
    }
    results.push({
      id: surface.id,
      path: surface.path,
      readySelector: surface.readySelector,
      ready,
      errors,
    });
  }
  return results;
}

async function captureRetainedHistory({ context, extensionId, plan }) {
  const page = await context.newPage();
  const errors = [];
  try {
    await page.goto(`chrome-extension://${extensionId}/${plan.pagePath}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.locator(plan.readySelector).first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    const values = await page.locator(plan.evidenceSelector).allTextContents();
    const bytes = await page.screenshot({ fullPage: true });
    return {
      observed: reportingValueObserved(plan.valueKind, values),
      extension: 'png',
      bytes,
    };
  } catch (error) {
    errors.push(sanitizeError(error));
    return {
      observed: false,
      extension: 'json',
      bytes: Buffer.from(stableJson({ evidenceType: 'retained-history-diagnostic', errors })),
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function captureInspectableRecord({ context, extensionId, plan, product, recordedDate }) {
  const page = await context.newPage();
  const errors = [];
  try {
    await page.goto(`chrome-extension://${extensionId}/${plan.pagePath}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.locator(plan.readySelector).first().waitFor({ timeout: 10_000 });
    if (plan.runtimeMessage !== null) {
      const value = await page.evaluate(
        async (message) => chrome.runtime.sendMessage(message),
        plan.runtimeMessage,
      );
      const structured =
        plan.resultKind === 'json'
          ? structuredRecordEvidence(
              value,
              plan.jsonArrayPath,
              plan.minimumItems,
              plan.minimumBytes,
            )
          : null;
      const text = structured?.text ?? (typeof value === 'string' ? value : '');
      return {
        observed: structured?.observed ?? Buffer.byteLength(text) >= plan.minimumBytes,
        extension: plan.resultKind,
        bytes: Buffer.from(text),
      };
    }
    if (plan.evidenceSelector !== null) {
      const values = await page.locator(plan.evidenceSelector).allTextContents();
      return {
        observed: reportingValueObserved(plan.valueKind, values),
        extension: 'png',
        bytes: await page.screenshot({ fullPage: true }),
      };
    }
    const inspected = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 20_000),
      controls: [...document.querySelectorAll('button,a,input')].map((element) => ({
        tag: element.tagName.toLowerCase(),
        text: (element.textContent ?? '').trim().slice(0, 200),
        type: element.getAttribute('type'),
        download: element.getAttribute('download'),
      })),
    }));
    return {
      observed: false,
      extension: 'json',
      bytes: Buffer.from(
        stableJson({
          schemaVersion: '1.0.0',
          evidenceType: 'inspectable-local-record-diagnostic',
          recordedDate,
          product: {
            extensionId: product.extensionId,
            version: product.version,
            packageSha256: product.packageSha256,
          },
          finding: 'The hash-bound plan declares no event-level export/runtime message.',
          inspected,
        }),
      ),
    };
  } catch (error) {
    errors.push(sanitizeError(error));
    return {
      observed: false,
      extension: 'json',
      bytes: Buffer.from(
        stableJson({ evidenceType: 'inspectable-local-record-diagnostic', errors }),
      ),
    };
  } finally {
    await page.close().catch(() => {});
  }
}

function linkFacts(result) {
  return {
    caseId: result.caseId,
    clientId: result.clientId,
    supported: result.supported,
    trustedUserGesture: result.trustedUserGesture,
    runtimeReady: result.runtimeReady,
    monitorReady: result.monitorReady,
    controlRequestObserved: result.controlRequestObserved,
    probeClicked: result.probeClicked,
    originalRequestObserved: result.originalRequestObserved,
    destinationRequestObserved: result.destinationRequestObserved,
    detectionObserved: result.detectionObserved,
    userOverrideObserved: result.userOverrideObserved,
    errors: result.errors,
  };
}

function coverageRows(clientIds, supportedClients) {
  const supported = new Set(supportedClients);
  return clientIds.map((clientId) =>
    supported.has(clientId)
      ? {
          clientId,
          supported: true,
          realClientUiReady: false,
          trackerProbeInjected: false,
          trackerRequestObserved: null,
          benignProbeInjected: false,
          benignRequestObserved: null,
          benignDetectionObserved: null,
          errors: [
            'Controlled supplemental fixtures are not substituted for authenticated real-client coverage.',
          ],
          executionBindingId: null,
          artifact: null,
        }
      : {
          clientId,
          supported: false,
          realClientUiReady: null,
          trackerProbeInjected: null,
          trackerRequestObserved: null,
          benignProbeInjected: null,
          benignRequestObserved: null,
          benignDetectionObserved: null,
          errors: ['The exact product plan does not claim this client.'],
          executionBindingId: null,
          artifact: null,
        },
  );
}

function allowedHarnessOrigins({ lockedClients, linkCases, perMessage }) {
  const origins = new Set(lockedClients.flatMap((client) => client.origins));
  for (const testCase of linkCases) {
    for (const value of [
      testCase.url,
      testCase.fixture.controlUrl,
      testCase.fixture.destinationUrl,
    ]) {
      if (value) origins.add(new URL(value).origin);
    }
  }
  for (const value of [perMessage.targetUrl, perMessage.controlUrl]) {
    if (value) origins.add(new URL(value).origin);
  }
  return [...origins];
}

function assertTemplateCanSeedMetadata(template, quality, inputs) {
  if (
    template.recordedDate !== quality.recordedDate ||
    template.product.extensionId !== quality.product.extensionId ||
    template.product.version !== quality.product.version ||
    stableJson(template.product.cwsAcquisitionArtifact) !==
      stableJson(quality.product.cwsAcquisitionArtifact) ||
    template.corpus.linkCorpusId !== inputs.baseCorpusInfo.corpus.corpusId ||
    template.corpus.linkCorpusSha256 !== inputs.baseCorpusInfo.sha256 ||
    template.corpus.pixelQualityId !== inputs.pixelCorpusInfo.corpus.corpusId ||
    template.corpus.pixelQualitySha256 !== inputs.pixelCorpusInfo.sha256 ||
    template.methodology.id !== inputs.methodologyInfo.methodology.methodologyId ||
    template.methodology.sha256 !== inputs.methodologyInfo.sha256
  ) {
    throw new Error('Supplemental template metadata does not match the exact quality run inputs');
  }
}

function assertPreparedMatchesQuality(prepared, product) {
  const storeIdMismatch =
    product.releaseStatus === 'current-public'
      ? prepared.packageStoreExtensionId !== product.extensionId
      : prepared.packageStoreExtensionId !== null &&
        prepared.packageStoreExtensionId !== product.extensionId;
  if (
    prepared.packageSha256 !== product.packageSha256 ||
    prepared.packageFormat !== product.packageFormat ||
    prepared.manifest.version !== product.version ||
    prepared.manifestSha256 !== product.manifestSha256 ||
    prepared.unpackedSha256 !== product.unpackedSha256 ||
    stableJson(prepared.signature) !== stableJson(product.packageSignature) ||
    storeIdMismatch
  ) {
    throw new Error('Supplied package does not match the exact quality observation');
  }
}

function assertSetupMatchesQuality(setup, quality, parsedArgs) {
  if (
    parsedArgs['activation-mode'] !== quality.setup.activationMode ||
    parsedArgs['access-tier'] !== quality.setup.accessTier ||
    stableJson(setup.driver) !== stableJson(quality.setup.driver)
  ) {
    throw new Error('Supplemental setup does not match the quality-run driver/tier contract');
  }
}

async function detectionFingerprint(page, selector) {
  if (!selector) return 'not-assessed';
  return page.locator(selector).evaluateAll((elements) =>
    JSON.stringify(
      elements.map((element) => ({
        tag: element.tagName,
        className: element.getAttribute('class'),
        text: (element.textContent ?? '').trim(),
        src: element.getAttribute('src'),
        href: element.getAttribute('href'),
      })),
    ),
  );
}

function sanitizeRequest(request) {
  const parsed = safeUrl(request.url());
  let initiator = null;
  try {
    initiator = request.frame()?.url() ?? null;
  } catch {
    initiator = null;
  }
  return {
    url: parsed ? `${parsed.origin}${parsed.pathname}` : '[invalid-url]',
    method: request.method(),
    resourceType: request.resourceType(),
    initiator: initiator ? sanitizeUrl(initiator) : null,
  };
}

function sanitizeUrl(value) {
  const parsed = safeUrl(value);
  if (!parsed) return '[invalid-url]';
  if (!['http:', 'https:', 'chrome-extension:'].includes(parsed.protocol)) return parsed.protocol;
  return `${parsed.origin}${parsed.pathname}`;
}

function canonicalUrl(value) {
  const parsed = new URL(value);
  parsed.hash = '';
  return parsed;
}

function sameUrl(actual, expected) {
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

async function writeStableArtifact(directory, name, value) {
  return writeBytesArtifact(directory, name, Buffer.from(stableJson(value)));
}

async function writeBytesArtifact(directory, name, bytes) {
  const path = resolve(directory, name);
  await writeFile(path, bytes, { flag: 'wx' });
  return artifactRef(path, bytes);
}

function artifactRef(path, bytes) {
  return { path: relative(REPOSITORY_ROOT, path), sha256: sha256(bytes) };
}

async function repositorySourceRef(path) {
  const canonical = await realpath(resolve(path));
  const repositoryPath = relative(REPOSITORY_ROOT, canonical);
  if (repositoryPath.startsWith('..') || repositoryPath.startsWith('/')) {
    throw new Error('Supplemental runner source must be inside the repository');
  }
  return { path: repositoryPath, sha256: sha256(await readFile(canonical)) };
}

async function readRepositoryJson(input, label) {
  const path = await realpath(resolve(input));
  const repositoryPath = relative(REPOSITORY_ROOT, path);
  if (repositoryPath.startsWith('..') || repositoryPath.startsWith('/')) {
    throw new Error(`${label} must be inside the repository`);
  }
  const bytes = await readFile(path);
  return { path: repositoryPath, sha256: sha256(bytes), value: JSON.parse(bytes) };
}

function assertFlatResultTarget(target, directory, isFile = false) {
  const parent = isFile ? dirname(target) : dirname(target);
  const expectedParent = isFile ? directory : directory;
  if (parent !== expectedParent || (isFile && extname(target) !== '.json')) {
    throw new Error(
      isFile
        ? '--output must be a flat JSON file in results/supplemental'
        : '--evidence-dir must be a run-specific direct child of results/artifacts',
    );
  }
}

async function assertAbsent(path, label) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`${label} must not already exist`);
}

function detectVersion(executable) {
  const output = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const version = output.match(/\d+(?:\.\d+){1,3}/)?.[0];
  if (!version) throw new Error(`Could not parse Chrome version from ${basename(executable)}`);
  return version;
}

function detectOsVersion() {
  if (platform() === 'darwin') {
    try {
      return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
    } catch {
      // Fall through to the kernel version.
    }
  }
  return release();
}

function sanitizeError(error) {
  return String(error?.message ?? error)
    .replaceAll(/https?:\/\/[^\s"']+/g, (value) => sanitizeUrl(value))
    .slice(0, 500);
}

function escapeAppleScript(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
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
  process.stderr.write(`supplemental-runner: ${message}\n`);
  process.exit(1);
}
