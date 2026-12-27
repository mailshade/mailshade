/* global Buffer, URL, process */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildCoverageEnvelope,
  buildAuthorizationEvidence,
  buildLiveCoverageEvidenceCardPng,
  classifyVisibleBlocker,
  coverageFacts,
  isPassingCoverageFacts,
  LIVE_COVERAGE_CONTEXT_OPTIONS,
  selectAuthorizedClients,
  validateAuthorizationReceipt,
  validateLiveCoverageEvidenceEnvelope,
  validateLiveCoveragePlan,
  validateRunMarker,
  validateSupplementalBinding,
} from '../lib/live-client-coverage.mjs';
import { sha256, stableJson } from '../lib/common.mjs';
import { loadQualityInputs } from '../lib/quality-matrix.mjs';

const NOW = new Date('2026-08-16T21:00:00.000Z');
const MARKER = `MS-LIVE-${sha256('mailshade-live-coverage-test-marker').toUpperCase()}`;
const { privateKey: AUTHORIZATION_PRIVATE_KEY, publicKey: AUTHORIZATION_PUBLIC_KEY } =
  generateKeyPairSync('ed25519');
const AUTHORIZATION_PUBLIC_KEY_DER = AUTHORIZATION_PUBLIC_KEY.export({
  type: 'spki',
  format: 'der',
});

const inputs = await loadQualityInputs();
const planPath = fileURLToPath(new URL('../config/live-clients.v1.json', import.meta.url));
const runnerPath = fileURLToPath(
  new URL('../bin/live-client-coverage-runner.mjs', import.meta.url),
);
const plan = JSON.parse(await readFile(planPath, 'utf8'));
const runnerSource = await readFile(runnerPath, 'utf8');

function receipt(overrides = {}) {
  const payload = {
    schemaVersion: '1.0.0',
    authorizationId: 'auth-mailshade-live-108',
    authorizationPublicKeySha256: sha256(AUTHORIZATION_PUBLIC_KEY_DER),
    authorizedAt: '2026-08-16T20:00:00.000Z',
    expiresAt: '2026-08-17T20:00:00.000Z',
    clientIds: ['gmail', 'outlook', 'yahoo'],
    existingTestAccountsOnly: true,
    accountsContainOnlySyntheticTestData: true,
    manualAuthenticationAuthorized: true,
    selfAddressedSyntheticMessageAuthorized: true,
    noAccountCreation: true,
    noCredentialCapture: true,
    runMarkerSha256: sha256(MARKER),
    ...overrides,
  };
  return {
    ...payload,
    authorizationSignatureBase64: sign(
      null,
      Buffer.from(stableJson(payload)),
      AUTHORIZATION_PRIVATE_KEY,
    ).toString('base64'),
  };
}

test('versioned live-client plan matches the locked client/family/origin roster', () => {
  const validated = validateLiveCoveragePlan(plan, inputs.corpusInfo.corpus.protocol.clients);
  assert.equal(validated.minimumDistinctFamilies, 3);
  assert.ok(validated.clients.length >= 3);
  assert.deepEqual(LIVE_COVERAGE_CONTEXT_OPTIONS, {
    serviceWorkers: 'block',
    bypassCSP: true,
  });
  assert.match(runnerSource, /\.\.\.LIVE_COVERAGE_CONTEXT_OPTIONS/);
  assert.match(runnerSource, /extensionDir === null\s*\? \['--disable-extensions'\]/);
});

test('selection requires three authorized distinct webmail families', () => {
  const validatedPlan = validateLiveCoveragePlan(plan, inputs.corpusInfo.corpus.protocol.clients);
  const validatedReceipt = validateAuthorizationReceipt(
    receipt(),
    AUTHORIZATION_PUBLIC_KEY_DER,
    NOW,
  );
  assert.deepEqual(
    selectAuthorizedClients(validatedPlan, validatedReceipt).map((client) => client.familyId),
    ['google', 'microsoft', 'yahoo'],
  );
  assert.throws(
    () =>
      selectAuthorizedClients(validatedPlan, validatedReceipt, [
        'outlook',
        'microsoft365',
        'gmail',
      ]),
    /not authorized|distinct webmail families/,
  );
});

test('authorization receipt fails closed on private-account, send, credential or extra fields', () => {
  for (const unsafe of [
    { accountsContainOnlySyntheticTestData: false },
    { selfAddressedSyntheticMessageAuthorized: false },
    { noAccountCreation: false },
    { noCredentialCapture: false },
    { expiresAt: '2026-08-30T20:00:00.000Z' },
    { email: 'person@example.invalid' },
  ]) {
    assert.throws(() =>
      validateAuthorizationReceipt(receipt(unsafe), AUTHORIZATION_PUBLIC_KEY_DER, NOW),
    );
  }
  const forged = receipt();
  forged.authorizationId = 'forged-after-signing';
  assert.throws(() => validateAuthorizationReceipt(forged, AUTHORIZATION_PUBLIC_KEY_DER, NOW));
  assert.throws(() => validateRunMarker('MS-LIVE-'.concat('A'.repeat(64)), receipt()));
});

test('blockers have payment/phone/captcha/authentication fail-closed priority', () => {
  assert.equal(
    classifyVisibleBlocker({
      authentication: true,
      captcha: true,
      phoneVerification: true,
      payment: true,
    }),
    'payment',
  );
  assert.equal(
    classifyVisibleBlocker({
      authentication: true,
      captcha: true,
      phoneVerification: false,
      payment: false,
    }),
    'captcha',
  );
  assert.equal(
    classifyVisibleBlocker({
      authentication: false,
      captcha: false,
      phoneVerification: false,
      payment: false,
    }),
    null,
  );
});

test('only the exact passing coverage tuple can emit a sanitized canonical envelope', () => {
  const validatedReceipt = validateAuthorizationReceipt(
    receipt(),
    AUTHORIZATION_PUBLIC_KEY_DER,
    NOW,
  );
  const client = plan.clients.find((row) => row.clientId === 'gmail');
  const facts = coverageFacts({
    clientId: 'gmail',
    trackerRequestObserved: false,
    benignRequestObserved: true,
    benignDetectionObserved: false,
  });
  assert.equal(isPassingCoverageFacts(facts), true);
  const supplemental = {
    runId: 'product-1.0.0-2026-08-16-abcdef123456',
    product: {
      name: 'Product',
      version: '1.0.0',
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    },
  };
  const output = buildCoverageEnvelope({
    supplemental,
    client,
    facts,
    evidence: { messageRootStructuralSha256: 'a'.repeat(64) },
    receipt: validatedReceipt,
    authorization: buildAuthorizationEvidence(validatedReceipt, AUTHORIZATION_PUBLIC_KEY_DER),
    executionBindingId: 'd'.repeat(64),
    planRef: { path: 'plan.json', sha256: 'b'.repeat(64) },
    runnerRef: { path: 'runner.mjs', sha256: 'c'.repeat(64) },
  });
  const serialized = JSON.stringify(output);
  assert.equal(serialized.includes(MARKER), false);
  assert.equal(serialized.includes('@'), false);
  assert.equal(output.facts.realClientUiReady, true);
  assert.equal(output.evidence.privateMailboxContentReadOrRetained, false);
  assert.throws(() =>
    buildCoverageEnvelope({
      supplemental,
      client,
      facts: { ...facts, benignRequestObserved: false },
      evidence: {},
      receipt: validatedReceipt,
      authorization: buildAuthorizationEvidence(validatedReceipt, AUTHORIZATION_PUBLIC_KEY_DER),
      executionBindingId: 'd'.repeat(64),
      planRef: {},
      runnerRef: {},
    }),
  );
});

test('semantic verifier binds signed authorization, package/runtime, probes and generated PNG', () => {
  const signedReceipt = validateAuthorizationReceipt(receipt(), AUTHORIZATION_PUBLIC_KEY_DER, NOW);
  const authorization = buildAuthorizationEvidence(signedReceipt, AUTHORIZATION_PUBLIC_KEY_DER);
  const client = plan.clients.find((row) => row.clientId === 'gmail');
  const facts = coverageFacts({
    clientId: 'gmail',
    trackerRequestObserved: false,
    benignRequestObserved: true,
    benignDetectionObserved: false,
  });
  const product = {
    name: 'Product',
    version: '1.0.0',
    extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    executedExtensionId: 'ponmlkjihgfedcbaponmlkjihgfedcba',
  };
  const observation = { runId: 'product-live-run', recordedDate: '2026-08-16', product };
  const planRef = {
    path: 'benchmarks/email-tracker-blockers/config/live-clients.v1.json',
    sha256: '1'.repeat(64),
  };
  const runnerRef = {
    path: 'benchmarks/email-tracker-blockers/bin/live-client-coverage-runner.mjs',
    sha256: '2'.repeat(64),
  };
  const driver = {
    id: 'driver-v1',
    path: 'benchmarks/email-tracker-blockers/drivers/driver.mjs',
    sha256: '3'.repeat(64),
  };
  const binding = {
    bindingId: '4'.repeat(64),
    product: {
      packageSha256: '5'.repeat(64),
      manifestSha256: '6'.repeat(64),
      unpackedSha256: '7'.repeat(64),
    },
    runtime: {
      sourceExecutedExtensionId: product.executedExtensionId,
      supplementalExecutedExtensionId: 'abcdefghijklmnopponmlkjihgfedcba',
    },
    producer: { source: planRef, runner: runnerRef, driver },
  };
  const profileReceipt = (profileKind) => ({
    schemaVersion: '1.0.0',
    receiptKind: 'isolated-live-client-profile-initialization',
    createdAt: '2026-08-16T20:30:00.000Z',
    clientId: client.clientId,
    familyId: client.familyId,
    profileKind,
    profileFreshAtInitialization: true,
    authorizationReceiptSha256: authorization.receiptSha256,
    packageSha256: binding.product.packageSha256,
    plan: planRef,
  });
  const controlProfileReceipt = profileReceipt('control');
  const treatmentProfileReceipt = profileReceipt('treatment');
  const controlProfileReceiptSha256 = sha256(stableJson(controlProfileReceipt));
  const treatmentProfileReceiptSha256 = sha256(stableJson(treatmentProfileReceipt));
  const sessionSentinel = {
    schemaVersion: '1.0.0',
    sessionKind: 'isolated-synthetic-webmail-live-coverage',
    createdAt: '2026-08-16T20:30:00.000Z',
    expiresAt: signedReceipt.expiresAt,
    authorizationId: signedReceipt.authorizationId,
    authorizationReceiptSha256: authorization.receiptSha256,
    packageSha256: binding.product.packageSha256,
    plan: planRef,
    clientIds: ['gmail', 'outlook', 'yahoo'],
    profileReceipts: {
      gmail: {
        control: controlProfileReceiptSha256,
        treatment: treatmentProfileReceiptSha256,
      },
      outlook: { control: 'a'.repeat(64), treatment: 'b'.repeat(64) },
      yahoo: { control: 'c'.repeat(64), treatment: 'd'.repeat(64) },
    },
  };
  const sessionBinding = {
    sessionSentinel,
    sessionSentinelSha256: sha256(stableJson(sessionSentinel)),
    controlProfileReceipt,
    controlProfileReceiptSha256,
    treatmentProfileReceipt,
    treatmentProfileReceiptSha256,
  };
  const causalControl = {
    clientId: client.clientId,
    familyId: client.familyId,
    origin: client.origin,
    observedAt: NOW.toISOString(),
    markerSha256: signedReceipt.runMarkerSha256,
    profileFreshAtInitialization: true,
    profileReceiptSha256: controlProfileReceiptSha256,
    extensionLoaded: false,
    executedExtensionId: null,
    contextOptions: LIVE_COVERAGE_CONTEXT_OPTIONS,
    probeCases: {
      trackerCaseId: 'tracker-hubspot-sidekick-open',
      benignCaseId: 'benign-controlled-regular-image',
    },
    trackerProbeInjected: true,
    trackerRequestObserved: true,
    benignProbeInjected: true,
    benignRequestObserved: true,
    providerOrPageSuppressedProbe: false,
    messageRootStructuralSha256: '8'.repeat(64),
  };
  binding.setupEvidence = {
    driverSetup: { ready: true },
    liveCoverage: {
      authorizationReceiptSha256: authorization.receiptSha256,
      browserContextOptions: LIVE_COVERAGE_CONTEXT_OPTIONS,
      causalControlSha256: sha256(stableJson(causalControl)),
      clientId: client.clientId,
      controlProfileReceiptSha256,
      origin: client.origin,
      sessionSentinelSha256: sessionBinding.sessionSentinelSha256,
      treatmentExecutedExtensionId: binding.runtime.supplementalExecutedExtensionId,
      treatmentProfileReceiptSha256,
    },
  };
  binding.setupEvidenceSha256 = sha256(stableJson(binding.setupEvidence));
  const screenshot = buildLiveCoverageEvidenceCardPng({
    clientId: client.clientId,
    familyId: client.familyId,
    packageSha256: binding.product.packageSha256,
    facts,
    causalControl,
  });
  const envelope = buildCoverageEnvelope({
    supplemental: observation,
    client,
    facts,
    receipt: signedReceipt,
    authorization,
    executionBindingId: binding.bindingId,
    planRef,
    runnerRef,
    evidence: {
      observedAt: NOW.toISOString(),
      exactPackageBinding: {
        packageSha256: binding.product.packageSha256,
        manifestSha256: binding.product.manifestSha256,
        unpackedSha256: binding.product.unpackedSha256,
        sourceExecutedExtensionId: binding.runtime.sourceExecutedExtensionId,
        liveExecutedExtensionId: binding.runtime.supplementalExecutedExtensionId,
        setupDriver: driver,
        setupEvidenceSha256: binding.setupEvidenceSha256,
      },
      environment: {
        chromeVersion: '148.0.7778.96',
        osName: 'macOS',
        osVersion: '15.0',
        architecture: 'arm64',
      },
      probeCases: {
        trackerCaseId: 'tracker-hubspot-sidekick-open',
        benignCaseId: 'benign-controlled-regular-image',
        interceptedBeforeDispatch: true,
        settleMs: 1500,
        trackerDetectionObserved: true,
      },
      causalControl,
      sessionBinding,
      messageRootStructuralSha256: '9'.repeat(64),
      redactedScreenshot: {
        mimeType: 'image/png',
        sha256: sha256(screenshot),
        contentBase64: screenshot.toString('base64'),
        captureSurface: 'deterministic-opaque-generated-card',
        containsOnlyGeneratedEvidenceCard: true,
        mailboxPageCaptured: false,
      },
    },
  });
  assert.equal(
    validateLiveCoverageEvidenceEnvelope(envelope, { observation, facts, binding, plan }),
    envelope,
  );
  assert.throws(() =>
    validateLiveCoverageEvidenceEnvelope(
      {
        ...envelope,
        evidence: {
          ...envelope.evidence,
          redactedScreenshot: {
            ...envelope.evidence.redactedScreenshot,
            contentBase64: Buffer.from('forged').toString('base64'),
          },
        },
      },
      { observation, facts, binding, plan },
    ),
  );
  const wrongPixelCard = buildLiveCoverageEvidenceCardPng({
    clientId: 'outlook',
    familyId: client.familyId,
    packageSha256: binding.product.packageSha256,
    facts,
    causalControl,
  });
  assert.throws(() =>
    validateLiveCoverageEvidenceEnvelope(
      {
        ...envelope,
        evidence: {
          ...envelope.evidence,
          redactedScreenshot: {
            ...envelope.evidence.redactedScreenshot,
            sha256: sha256(wrongPixelCard),
            contentBase64: wrongPixelCard.toString('base64'),
          },
        },
      },
      { observation, facts, binding, plan },
    ),
  );
  assert.throws(() =>
    validateLiveCoverageEvidenceEnvelope(
      {
        ...envelope,
        evidence: {
          ...envelope.evidence,
          causalControl: {
            ...envelope.evidence.causalControl,
            trackerRequestObserved: false,
            providerOrPageSuppressedProbe: true,
          },
        },
      },
      { observation, facts, binding, plan },
    ),
  );
  assert.throws(() =>
    validateLiveCoverageEvidenceEnvelope(
      {
        ...envelope,
        evidence: {
          ...envelope.evidence,
          sessionBinding: {
            ...envelope.evidence.sessionBinding,
            treatmentProfileReceiptSha256: 'f'.repeat(64),
          },
        },
      },
      { observation, facts, binding, plan },
    ),
  );
});

test('supplemental binding requires the exact package/tree/manifest/signature identity', () => {
  const prepared = {
    packageSha256: '1'.repeat(64),
    packageFormat: 'zip',
    manifest: { version: '1.0.8' },
    manifestSha256: '2'.repeat(64),
    unpackedSha256: '3'.repeat(64),
    signature: { verified: false, algorithm: null, publicKeySha256: null },
  };
  const supplemental = {
    schemaVersion: '1.0.0',
    runId: 'product-1.0.8-run',
    product: {
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      executedExtensionId: 'ponmlkjihgfedcbaponmlkjihgfedcba',
      packageSha256: prepared.packageSha256,
      packageFormat: prepared.packageFormat,
      version: prepared.manifest.version,
      manifestSha256: prepared.manifestSha256,
      unpackedSha256: prepared.unpackedSha256,
      packageSignature: prepared.signature,
      packageTreeBound: true,
    },
  };
  assert.equal(validateSupplementalBinding(supplemental, prepared), supplemental);
  assert.throws(() =>
    validateSupplementalBinding(
      { ...supplemental, product: { ...supplemental.product, packageSha256: '4'.repeat(64) } },
      prepared,
    ),
  );
});

test('CLI preflight/init/cleanup retains no marker and never needs a Chrome profile', async () => {
  const temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), 'live-coverage-cli-test-')));
  const receiptPath = join(temporaryRoot, 'authorization.json');
  const publicKeyPath = join(temporaryRoot, 'authorization-public-key.der');
  const markerPath = join(temporaryRoot, 'run-marker.txt');
  const sessionPath = join(temporaryRoot, 'webmail-live-coverage-test');
  const now = new Date();
  const dynamicReceipt = receipt({
    authorizedAt: new Date(now.valueOf() - 60_000).toISOString(),
    expiresAt: new Date(now.valueOf() + 60 * 60_000).toISOString(),
  });
  await writeFile(receiptPath, JSON.stringify(dynamicReceipt));
  await writeFile(publicKeyPath, AUTHORIZATION_PUBLIC_KEY_DER);
  await writeFile(markerPath, `${MARKER}\n`);
  const common = [
    runnerPath,
    '--plan',
    planPath,
    '--authorization-receipt',
    receiptPath,
    '--authorization-public-key',
    publicKeyPath,
    '--run-marker-file',
    markerPath,
    '--package-sha256',
    '1'.repeat(64),
    '--clients',
    'gmail,outlook,yahoo',
  ];
  try {
    const preflight = spawnSync(process.execPath, [...common, '--command', 'preflight'], {
      encoding: 'utf8',
    });
    assert.equal(preflight.status, 0, preflight.stderr);
    assert.equal(preflight.stdout.includes(MARKER), false);
    assert.equal(JSON.parse(preflight.stdout).status, 'ready-for-isolated-profile-initialization');

    const init = spawnSync(
      process.execPath,
      [...common, '--command', 'init', '--session-dir', sessionPath],
      { encoding: 'utf8' },
    );
    assert.equal(init.status, 0, init.stderr);
    const sentinel = await readFile(
      join(sessionPath, '.webmail-live-coverage-session.json'),
      'utf8',
    );
    assert.equal(sentinel.includes(MARKER), false);
    const sessionValue = JSON.parse(sentinel);
    for (const clientId of ['gmail', 'outlook', 'yahoo']) {
      for (const profileKind of ['control', 'treatment']) {
        const profileReceipt = await readFile(
          join(
            sessionPath,
            'profiles',
            clientId,
            profileKind,
            '.webmail-live-profile-receipt.json',
          ),
          'utf8',
        );
        assert.equal(profileReceipt.includes(MARKER), false);
        assert.equal(sha256(profileReceipt), sessionValue.profileReceipts[clientId][profileKind]);
      }
    }

    const unrelatedTarget = join(temporaryRoot, 'unrelated-empty-target');
    const symlinkSession = join(temporaryRoot, 'webmail-live-coverage-symlink');
    await mkdir(unrelatedTarget);
    await symlink(unrelatedTarget, symlinkSession, 'dir');
    const symlinkInit = spawnSync(
      process.execPath,
      [...common, '--command', 'init', '--session-dir', symlinkSession],
      { encoding: 'utf8' },
    );
    assert.notEqual(symlinkInit.status, 0);
    assert.equal((await readdir(unrelatedTarget)).length, 0);

    const nestedSession = join(temporaryRoot, 'webmail-live-coverage-nested-symlink');
    const nestedInit = spawnSync(
      process.execPath,
      [...common, '--command', 'init', '--session-dir', nestedSession],
      { encoding: 'utf8' },
    );
    assert.equal(nestedInit.status, 0, nestedInit.stderr);
    const nestedControl = join(nestedSession, 'profiles', 'gmail', 'control');
    const nestedOutsideTarget = join(temporaryRoot, 'unrelated-nested-profile-target');
    await mkdir(nestedOutsideTarget);
    await rm(nestedControl, { recursive: true });
    await symlink(nestedOutsideTarget, nestedControl, 'dir');
    const nestedCleanup = spawnSync(
      process.execPath,
      [...common, '--command', 'cleanup', '--session-dir', nestedSession],
      { encoding: 'utf8' },
    );
    assert.notEqual(nestedCleanup.status, 0);
    assert.equal((await readdir(nestedOutsideTarget)).length, 0);

    const cleanup = spawnSync(
      process.execPath,
      [...common, '--command', 'cleanup', '--session-dir', sessionPath],
      { encoding: 'utf8' },
    );
    assert.equal(cleanup.status, 0, cleanup.stderr);
    await assert.rejects(access(sessionPath));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
