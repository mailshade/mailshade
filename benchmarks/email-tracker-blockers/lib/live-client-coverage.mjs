/* global Buffer, URL */

import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { sha256, stableJson } from './common.mjs';

const PLAN_KEYS = [
  'causalControl',
  'clients',
  'minimumDistinctFamilies',
  'planId',
  'schemaVersion',
  'settleMs',
];
const CAUSAL_CONTROL_PLAN_KEYS = [
  'bypassCsp',
  'profileKinds',
  'requireBothRequestsObserved',
  'serviceWorkers',
];
const CLIENT_KEYS = [
  'blockerSelectors',
  'clientId',
  'entryUrl',
  'familyId',
  'messageRootSelectors',
  'origin',
];
const BLOCKER_KEYS = ['authentication', 'captcha', 'payment', 'phoneVerification'];
const RECEIPT_KEYS = [
  'accountsContainOnlySyntheticTestData',
  'authorizationId',
  'authorizationPublicKeySha256',
  'authorizationSignatureBase64',
  'authorizedAt',
  'clientIds',
  'expiresAt',
  'existingTestAccountsOnly',
  'manualAuthenticationAuthorized',
  'noAccountCreation',
  'noCredentialCapture',
  'runMarkerSha256',
  'schemaVersion',
  'selfAddressedSyntheticMessageAuthorized',
];
const ENVELOPE_KEYS = [
  'evidence',
  'evidenceType',
  'executionBindingId',
  'facts',
  'product',
  'runId',
  'schemaVersion',
];
const EVIDENCE_KEYS = [
  'authenticatedLiveWebmailUiExercised',
  'authorization',
  'causalControl',
  'clientId',
  'environment',
  'exactPackageBinding',
  'familyId',
  'markerSha256',
  'messageRootStructuralSha256',
  'observedAt',
  'origin',
  'plan',
  'privateMailboxContentReadOrRetained',
  'probeCases',
  'protocolVersion',
  'redactedScreenshot',
  'runner',
  'sessionBinding',
  'syntheticSelfAddressedMessageAttested',
];
const AUTHORIZATION_EVIDENCE_KEYS = [
  'publicKeySha256',
  'publicKeySpkiBase64',
  'receipt',
  'receiptSha256',
];
const PACKAGE_BINDING_KEYS = [
  'liveExecutedExtensionId',
  'manifestSha256',
  'packageSha256',
  'setupDriver',
  'setupEvidenceSha256',
  'sourceExecutedExtensionId',
  'unpackedSha256',
];
const ENVIRONMENT_KEYS = ['architecture', 'chromeVersion', 'osName', 'osVersion'];
const PROBE_KEYS = [
  'benignCaseId',
  'interceptedBeforeDispatch',
  'settleMs',
  'trackerCaseId',
  'trackerDetectionObserved',
];
const SCREENSHOT_KEYS = [
  'captureSurface',
  'containsOnlyGeneratedEvidenceCard',
  'contentBase64',
  'mailboxPageCaptured',
  'mimeType',
  'sha256',
];
const CONTEXT_OPTIONS_KEYS = ['bypassCSP', 'serviceWorkers'];
const CONTROL_PROBE_KEYS = ['benignCaseId', 'trackerCaseId'];
const CAUSAL_CONTROL_KEYS = [
  'benignProbeInjected',
  'benignRequestObserved',
  'clientId',
  'contextOptions',
  'executedExtensionId',
  'extensionLoaded',
  'familyId',
  'markerSha256',
  'messageRootStructuralSha256',
  'observedAt',
  'origin',
  'probeCases',
  'profileFreshAtInitialization',
  'profileReceiptSha256',
  'providerOrPageSuppressedProbe',
  'trackerProbeInjected',
  'trackerRequestObserved',
];
const SESSION_BINDING_KEYS = [
  'controlProfileReceipt',
  'controlProfileReceiptSha256',
  'sessionSentinel',
  'sessionSentinelSha256',
  'treatmentProfileReceipt',
  'treatmentProfileReceiptSha256',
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
const LIVE_COVERAGE_SETUP_BINDING_KEYS = [
  'authorizationReceiptSha256',
  'browserContextOptions',
  'causalControlSha256',
  'clientId',
  'controlProfileReceiptSha256',
  'origin',
  'sessionSentinelSha256',
  'treatmentExecutedExtensionId',
  'treatmentProfileReceiptSha256',
];

export const LIVE_COVERAGE_PROTOCOL_VERSION = 'authenticated-synthetic-message-v2';
export const LIVE_COVERAGE_SETTLE_MS = 1_500;
export const LIVE_COVERAGE_CONTEXT_OPTIONS = Object.freeze({
  serviceWorkers: 'block',
  bypassCSP: true,
});
const EVIDENCE_CARD_WIDTH = 256;
const EVIDENCE_CARD_HEIGHT = 128;

export function validateLiveCoveragePlan(plan, lockedClients) {
  assertExactKeys(plan, PLAN_KEYS, 'live-client plan');
  assertExactKeys(plan.causalControl, CAUSAL_CONTROL_PLAN_KEYS, 'live-client causal control');
  if (
    plan.schemaVersion !== '1.0.0' ||
    !isOpaqueId(plan.planId) ||
    plan.settleMs !== LIVE_COVERAGE_SETTLE_MS ||
    !Number.isInteger(plan.minimumDistinctFamilies) ||
    plan.minimumDistinctFamilies < 3 ||
    !Array.isArray(plan.clients) ||
    plan.clients.length < 3 ||
    plan.causalControl.bypassCsp !== true ||
    plan.causalControl.serviceWorkers !== 'block' ||
    plan.causalControl.requireBothRequestsObserved !== true ||
    stableJson(plan.causalControl.profileKinds) !== stableJson(['control', 'treatment'])
  ) {
    throw new Error('Live-client plan header is invalid');
  }
  const locked = new Map(
    lockedClients.map((client) => [
      client.id,
      { familyId: client.familyId, origins: client.origins },
    ]),
  );
  const seen = new Set();
  for (const client of plan.clients) {
    assertExactKeys(client, CLIENT_KEYS, `live-client plan row ${client?.clientId ?? 'unknown'}`);
    assertExactKeys(
      client.blockerSelectors,
      BLOCKER_KEYS,
      `live-client blocker selectors ${client?.clientId ?? 'unknown'}`,
    );
    const lockedClient = locked.get(client.clientId);
    if (
      !lockedClient ||
      seen.has(client.clientId) ||
      client.familyId !== lockedClient.familyId ||
      !lockedClient.origins.includes(client.origin) ||
      new URL(client.entryUrl).origin !== client.origin ||
      !isSelectorArray(client.messageRootSelectors) ||
      BLOCKER_KEYS.some((key) => !isSelectorArray(client.blockerSelectors[key]))
    ) {
      throw new Error(`Live-client plan row ${client.clientId} is invalid or not corpus-locked`);
    }
    seen.add(client.clientId);
  }
  const families = new Set(plan.clients.map((client) => client.familyId));
  if (families.size < plan.minimumDistinctFamilies) {
    throw new Error('Live-client plan does not contain the required distinct webmail families');
  }
  return plan;
}

export function validateAuthorizationReceipt(receipt, publicKeyInput, now = new Date()) {
  assertExactKeys(receipt, RECEIPT_KEYS, 'live-client authorization receipt');
  const authorizedAt = new Date(receipt.authorizedAt);
  const expiresAt = new Date(receipt.expiresAt);
  if (
    receipt.schemaVersion !== '1.0.0' ||
    !isOpaqueId(receipt.authorizationId) ||
    Number.isNaN(authorizedAt.valueOf()) ||
    Number.isNaN(expiresAt.valueOf()) ||
    receipt.authorizedAt !== authorizedAt.toISOString() ||
    receipt.expiresAt !== expiresAt.toISOString() ||
    authorizedAt > now ||
    expiresAt <= now ||
    expiresAt.valueOf() - authorizedAt.valueOf() > 7 * 24 * 60 * 60 * 1_000 ||
    !Array.isArray(receipt.clientIds) ||
    receipt.clientIds.length < 3 ||
    new Set(receipt.clientIds).size !== receipt.clientIds.length ||
    receipt.clientIds.some((clientId) => !isOpaqueId(clientId)) ||
    receipt.existingTestAccountsOnly !== true ||
    receipt.accountsContainOnlySyntheticTestData !== true ||
    receipt.manualAuthenticationAuthorized !== true ||
    receipt.selfAddressedSyntheticMessageAuthorized !== true ||
    receipt.noAccountCreation !== true ||
    receipt.noCredentialCapture !== true ||
    !isSha256(receipt.runMarkerSha256) ||
    !isSha256(receipt.authorizationPublicKeySha256) ||
    !isCanonicalEd25519Signature(receipt.authorizationSignatureBase64)
  ) {
    throw new Error('Live-client authorization receipt is invalid, expired, or unsafe');
  }
  const key = parseAuthorizationPublicKey(publicKeyInput);
  const payload = structuredClone(receipt);
  delete payload.authorizationSignatureBase64;
  if (
    sha256(key.der) !== receipt.authorizationPublicKeySha256 ||
    !verifySignature(
      null,
      Buffer.from(stableJson(payload)),
      key.keyObject,
      Buffer.from(receipt.authorizationSignatureBase64, 'base64'),
    )
  ) {
    throw new Error('Live-client authorization receipt signature or public-key binding is invalid');
  }
  return receipt;
}

export function validateRunMarker(marker, receipt) {
  if (typeof marker !== 'string' || !/^MS-LIVE-[A-F0-9]{64}$/.test(marker)) {
    throw new Error('Live-client run marker must contain 256 bits in canonical uppercase hex form');
  }
  const token = marker.slice('MS-LIVE-'.length);
  if (new Set(token).size < 12 || isRepeatedPattern(token)) {
    throw new Error('Live-client run marker does not satisfy the high-entropy shape policy');
  }
  if (sha256(marker) !== receipt.runMarkerSha256) {
    throw new Error('Live-client run marker does not match the signed authorization receipt');
  }
  return marker;
}

export function buildAuthorizationEvidence(receipt, publicKeyInput) {
  const key = parseAuthorizationPublicKey(publicKeyInput);
  return {
    receipt,
    receiptSha256: sha256(stableJson(receipt)),
    publicKeySha256: sha256(key.der),
    publicKeySpkiBase64: key.der.toString('base64'),
  };
}

export function selectAuthorizedClients(plan, receipt, requestedClientIds = receipt.clientIds) {
  if (
    !Array.isArray(requestedClientIds) ||
    requestedClientIds.length < 3 ||
    new Set(requestedClientIds).size !== requestedClientIds.length
  ) {
    throw new Error('At least three unique clients must be selected');
  }
  const authorized = new Set(receipt.clientIds);
  const byId = new Map(plan.clients.map((client) => [client.clientId, client]));
  const selected = requestedClientIds.map((clientId) => {
    if (!authorized.has(clientId)) throw new Error(`Client ${clientId} is not authorized`);
    const client = byId.get(clientId);
    if (!client) throw new Error(`Client ${clientId} is not present in the locked plan`);
    return client;
  });
  if (new Set(selected.map((client) => client.familyId)).size < plan.minimumDistinctFamilies) {
    throw new Error('Selected clients do not span the required distinct webmail families');
  }
  return selected;
}

export function markerSha256(receipt) {
  return receipt.runMarkerSha256;
}

export function classifyVisibleBlocker(visibleByKind) {
  for (const kind of ['payment', 'phoneVerification', 'captcha', 'authentication']) {
    if (visibleByKind[kind] === true) return kind;
  }
  return null;
}

export function coverageFacts({
  clientId,
  trackerRequestObserved,
  benignRequestObserved,
  benignDetectionObserved,
}) {
  return {
    clientId,
    supported: true,
    realClientUiReady: true,
    trackerProbeInjected: true,
    trackerRequestObserved,
    benignProbeInjected: true,
    benignRequestObserved,
    benignDetectionObserved,
    errors: [],
  };
}

export function buildLiveCoverageEvidenceCardPng({
  clientId,
  familyId,
  packageSha256,
  facts,
  causalControl,
}) {
  const scanlines = generatedEvidenceCardScanlines({
    clientId,
    familyId,
    packageSha256,
    facts,
    causalControl,
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(EVIDENCE_CARD_WIDTH, 0);
  ihdr.writeUInt32BE(EVIDENCE_CARD_HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function isPassingCoverageFacts(facts) {
  return (
    facts.realClientUiReady === true &&
    facts.trackerProbeInjected === true &&
    facts.trackerRequestObserved === false &&
    facts.benignProbeInjected === true &&
    facts.benignRequestObserved === true &&
    facts.benignDetectionObserved === false &&
    facts.errors.length === 0
  );
}

export function buildCoverageEnvelope({
  supplemental,
  client,
  facts,
  evidence,
  receipt,
  authorization,
  executionBindingId,
  planRef,
  runnerRef,
}) {
  if (!isPassingCoverageFacts(facts)) {
    throw new Error(`Client ${client.clientId} did not pass; no canonical sidecar may be emitted`);
  }
  if (!isSha256(executionBindingId)) {
    throw new Error('Canonical live coverage evidence requires an execution binding id');
  }
  return {
    schemaVersion: '1.0.0',
    evidenceType: 'real-client-coverage',
    executionBindingId,
    runId: supplemental.runId,
    product: supplemental.product,
    facts,
    evidence: {
      protocolVersion: LIVE_COVERAGE_PROTOCOL_VERSION,
      authenticatedLiveWebmailUiExercised: true,
      syntheticSelfAddressedMessageAttested: true,
      privateMailboxContentReadOrRetained: false,
      clientId: client.clientId,
      familyId: client.familyId,
      origin: client.origin,
      markerSha256: markerSha256(receipt),
      authorization,
      plan: planRef,
      runner: runnerRef,
      ...evidence,
    },
  };
}

export function validateLiveCoverageEvidenceEnvelope(
  envelope,
  { observation, facts, binding, plan },
) {
  assertExactKeys(envelope, ENVELOPE_KEYS, 'live coverage envelope');
  if (
    envelope.schemaVersion !== '1.0.0' ||
    envelope.evidenceType !== 'real-client-coverage' ||
    envelope.executionBindingId !== binding?.bindingId ||
    envelope.runId !== observation?.runId ||
    stableJson(envelope.product) !== stableJson(observation?.product) ||
    stableJson(envelope.facts) !== stableJson(facts) ||
    !isPassingCoverageFacts(envelope.facts)
  ) {
    throw new Error('Live coverage envelope header, facts or execution binding is invalid');
  }

  const evidence = envelope.evidence;
  assertExactKeys(evidence, EVIDENCE_KEYS, 'live coverage semantic evidence');
  assertExactKeys(
    evidence.authorization,
    AUTHORIZATION_EVIDENCE_KEYS,
    'live authorization evidence',
  );
  assertExactKeys(evidence.exactPackageBinding, PACKAGE_BINDING_KEYS, 'live package binding');
  assertExactKeys(evidence.environment, ENVIRONMENT_KEYS, 'live environment');
  assertExactKeys(evidence.probeCases, PROBE_KEYS, 'live probe evidence');
  assertExactKeys(evidence.redactedScreenshot, SCREENSHOT_KEYS, 'live screenshot evidence');
  assertExactKeys(evidence.causalControl, CAUSAL_CONTROL_KEYS, 'live causal control evidence');
  assertExactKeys(evidence.sessionBinding, SESSION_BINDING_KEYS, 'live session binding');
  assertExactKeys(
    evidence.causalControl.contextOptions,
    CONTEXT_OPTIONS_KEYS,
    'live causal control context options',
  );
  assertExactKeys(
    evidence.causalControl.probeCases,
    CONTROL_PROBE_KEYS,
    'live causal control probe cases',
  );

  const client = plan?.clients?.find((row) => row.clientId === evidence.clientId);
  if (
    !client ||
    evidence.protocolVersion !== LIVE_COVERAGE_PROTOCOL_VERSION ||
    evidence.authenticatedLiveWebmailUiExercised !== true ||
    evidence.syntheticSelfAddressedMessageAttested !== true ||
    evidence.privateMailboxContentReadOrRetained !== false ||
    envelope.facts.clientId !== client.clientId ||
    evidence.familyId !== client.familyId ||
    evidence.origin !== client.origin ||
    stableJson(evidence.plan) !== stableJson(binding.producer?.source) ||
    stableJson(evidence.runner) !== stableJson(binding.producer?.runner) ||
    evidence.plan.path !== 'benchmarks/email-tracker-blockers/config/live-clients.v1.json' ||
    evidence.runner.path !==
      'benchmarks/email-tracker-blockers/bin/live-client-coverage-runner.mjs' ||
    !isSha256(evidence.messageRootStructuralSha256) ||
    !isSha256(evidence.markerSha256)
  ) {
    throw new Error('Live coverage client, plan, runner or privacy evidence is invalid');
  }

  const authorization = evidence.authorization;
  const publicKeyDer = canonicalBase64Bytes(authorization.publicKeySpkiBase64);
  if (
    sha256(publicKeyDer) !== authorization.publicKeySha256 ||
    sha256(stableJson(authorization.receipt)) !== authorization.receiptSha256
  ) {
    throw new Error('Live authorization evidence digest is invalid');
  }
  validateAuthorizationReceipt(authorization.receipt, publicKeyDer, new Date(evidence.observedAt));
  if (
    authorization.receipt.runMarkerSha256 !== evidence.markerSha256 ||
    !authorization.receipt.clientIds.includes(client.clientId)
  ) {
    throw new Error('Live authorization receipt does not authorize this marker/client');
  }
  const observedAt = new Date(evidence.observedAt);
  if (
    Number.isNaN(observedAt.valueOf()) ||
    evidence.observedAt !== observedAt.toISOString() ||
    evidence.observedAt.slice(0, 10) !== observation.recordedDate
  ) {
    throw new Error('Live coverage observation time is invalid');
  }

  const expectedBinding = {
    packageSha256: binding.product?.packageSha256,
    manifestSha256: binding.product?.manifestSha256,
    unpackedSha256: binding.product?.unpackedSha256,
    sourceExecutedExtensionId: binding.runtime?.sourceExecutedExtensionId,
    liveExecutedExtensionId: binding.runtime?.supplementalExecutedExtensionId,
    setupDriver: binding.producer?.driver,
    setupEvidenceSha256: binding.setupEvidenceSha256,
  };
  if (stableJson(evidence.exactPackageBinding) !== stableJson(expectedBinding)) {
    throw new Error('Live coverage package/runtime binding is invalid');
  }
  const control = evidence.causalControl;
  const controlObservedAt = new Date(control.observedAt);
  if (
    control.clientId !== client.clientId ||
    control.familyId !== client.familyId ||
    control.origin !== client.origin ||
    control.extensionLoaded !== false ||
    control.executedExtensionId !== null ||
    control.profileFreshAtInitialization !== true ||
    control.profileReceiptSha256 !== evidence.sessionBinding.controlProfileReceiptSha256 ||
    control.markerSha256 !== evidence.markerSha256 ||
    stableJson(control.contextOptions) !== stableJson(LIVE_COVERAGE_CONTEXT_OPTIONS) ||
    control.probeCases.trackerCaseId !== 'tracker-hubspot-sidekick-open' ||
    control.probeCases.benignCaseId !== 'benign-controlled-regular-image' ||
    control.trackerProbeInjected !== true ||
    control.trackerRequestObserved !== true ||
    control.benignProbeInjected !== true ||
    control.benignRequestObserved !== true ||
    control.providerOrPageSuppressedProbe !== false ||
    !isSha256(control.messageRootStructuralSha256) ||
    Number.isNaN(controlObservedAt.valueOf()) ||
    control.observedAt !== controlObservedAt.toISOString() ||
    control.observedAt.slice(0, 10) !== observation.recordedDate ||
    controlObservedAt > observedAt ||
    new Date(evidence.sessionBinding.sessionSentinel.createdAt) > controlObservedAt ||
    plan.causalControl?.bypassCsp !== true ||
    plan.causalControl?.serviceWorkers !== 'block' ||
    plan.causalControl?.requireBothRequestsObserved !== true
  ) {
    throw new Error('Extension-disabled causal control did not prove both requests dispatch');
  }
  validateSessionBinding(evidence.sessionBinding, {
    authorization,
    binding,
    client,
    planRef: evidence.plan,
  });
  const liveCoverageSetup = binding.setupEvidence?.liveCoverage;
  assertExactKeys(
    liveCoverageSetup,
    LIVE_COVERAGE_SETUP_BINDING_KEYS,
    'live coverage execution setup binding',
  );
  const expectedLiveCoverageSetup = {
    authorizationReceiptSha256: authorization.receiptSha256,
    browserContextOptions: LIVE_COVERAGE_CONTEXT_OPTIONS,
    causalControlSha256: sha256(stableJson(control)),
    clientId: client.clientId,
    controlProfileReceiptSha256: evidence.sessionBinding.controlProfileReceiptSha256,
    origin: client.origin,
    sessionSentinelSha256: evidence.sessionBinding.sessionSentinelSha256,
    treatmentExecutedExtensionId: binding.runtime.supplementalExecutedExtensionId,
    treatmentProfileReceiptSha256: evidence.sessionBinding.treatmentProfileReceiptSha256,
  };
  if (stableJson(liveCoverageSetup) !== stableJson(expectedLiveCoverageSetup)) {
    throw new Error('Control/treatment runtimes and session artifacts are not execution-bound');
  }
  if (
    Object.values(evidence.environment).some(
      (value) => typeof value !== 'string' || value.trim() === '',
    ) ||
    evidence.probeCases.trackerCaseId !== 'tracker-hubspot-sidekick-open' ||
    evidence.probeCases.benignCaseId !== 'benign-controlled-regular-image' ||
    evidence.probeCases.interceptedBeforeDispatch !== true ||
    evidence.probeCases.settleMs !== LIVE_COVERAGE_SETTLE_MS ||
    evidence.probeCases.trackerDetectionObserved !== true
  ) {
    throw new Error('Live coverage environment or probe semantics are invalid');
  }

  const screenshot = evidence.redactedScreenshot;
  const screenshotBytes = canonicalBase64Bytes(screenshot.contentBase64);
  if (
    screenshot.mimeType !== 'image/png' ||
    screenshot.sha256 !== sha256(screenshotBytes) ||
    screenshot.captureSurface !== 'deterministic-opaque-generated-card' ||
    screenshot.containsOnlyGeneratedEvidenceCard !== true ||
    screenshot.mailboxPageCaptured !== false ||
    !isPng(screenshotBytes)
  ) {
    throw new Error('Live coverage screenshot is not a hash-bound generated-card PNG');
  }
  validateGeneratedEvidenceCardPng(screenshotBytes, {
    clientId: evidence.clientId,
    familyId: evidence.familyId,
    packageSha256: evidence.exactPackageBinding.packageSha256,
    facts: envelope.facts,
    causalControl: evidence.causalControl,
  });
  return envelope;
}

export function validateSupplementalBinding(supplemental, prepared) {
  if (
    !supplemental ||
    supplemental.schemaVersion !== '1.0.0' ||
    typeof supplemental.runId !== 'string' ||
    supplemental.runId.trim() === '' ||
    supplemental.product?.packageSha256 !== prepared.packageSha256 ||
    supplemental.product?.packageFormat !== prepared.packageFormat ||
    supplemental.product?.version !== prepared.manifest.version ||
    supplemental.product?.manifestSha256 !== prepared.manifestSha256 ||
    supplemental.product?.unpackedSha256 !== prepared.unpackedSha256 ||
    stableJson(supplemental.product?.packageSignature) !== stableJson(prepared.signature) ||
    supplemental.product?.packageTreeBound !== true ||
    !/^[a-p]{32}$/.test(supplemental.product?.extensionId ?? '') ||
    !/^[a-p]{32}$/.test(supplemental.product?.executedExtensionId ?? '')
  ) {
    throw new Error('Exact package does not match the supplemental product binding');
  }
  return supplemental;
}

function assertExactKeys(value, expected, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    stableJson(Object.keys(value).sort()) !== stableJson([...expected].sort())
  ) {
    throw new Error(`${label} has missing or unexpected fields`);
  }
}

function isOpaqueId(value) {
  return typeof value === 'string' && /^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(value);
}

function isSelectorArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((selector) => typeof selector === 'string' && selector.trim() !== '')
  );
}

function parseAuthorizationPublicKey(input) {
  let keyObject;
  try {
    keyObject = createPublicKey(
      Buffer.isBuffer(input) && !input.toString('utf8').includes('BEGIN')
        ? { key: input, format: 'der', type: 'spki' }
        : input,
    );
  } catch (error) {
    throw new Error(`Live-client authorization public key is invalid: ${error.message}`);
  }
  if (keyObject.asymmetricKeyType !== 'ed25519') {
    throw new Error('Live-client authorization public key must be Ed25519');
  }
  return { keyObject, der: keyObject.export({ format: 'der', type: 'spki' }) };
}

function isCanonicalEd25519Signature(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === value;
}

function canonicalBase64Bytes(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Expected non-empty canonical base64 evidence');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('Evidence base64 is not canonical');
  return bytes;
}

function isRepeatedPattern(value) {
  for (let length = 1; length <= value.length / 2; length += 1) {
    if (
      value.length % length === 0 &&
      value === value.slice(0, length).repeat(value.length / length)
    ) {
      return true;
    }
  }
  return false;
}

function isSha256(value) {
  return /^[a-f0-9]{64}$/.test(value ?? '');
}

function isPng(bytes) {
  return (
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0
  );
}

function generatedEvidenceCardScanlines({
  clientId,
  familyId,
  packageSha256,
  facts,
  causalControl,
}) {
  if (
    !isOpaqueId(clientId) ||
    !isOpaqueId(familyId) ||
    !isSha256(packageSha256) ||
    !facts ||
    typeof facts !== 'object' ||
    !causalControl ||
    typeof causalControl !== 'object'
  ) {
    throw new Error('Generated evidence card input is invalid');
  }
  const pixels = Buffer.alloc(EVIDENCE_CARD_WIDTH * EVIDENCE_CARD_HEIGHT * 3, 255);
  const paint = (left, top, width, height, color) => {
    for (let y = top; y < top + height; y += 1) {
      for (let x = left; x < left + width; x += 1) {
        const offset = (y * EVIDENCE_CARD_WIDTH + x) * 3;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      }
    }
  };
  const indigo = [79, 70, 229];
  paint(0, 0, EVIDENCE_CARD_WIDTH, 4, indigo);
  paint(0, EVIDENCE_CARD_HEIGHT - 4, EVIDENCE_CARD_WIDTH, 4, indigo);
  paint(0, 0, 4, EVIDENCE_CARD_HEIGHT, indigo);
  paint(EVIDENCE_CARD_WIDTH - 4, 0, 4, EVIDENCE_CARD_HEIGHT, indigo);

  const statuses = [
    causalControl.trackerRequestObserved === true,
    causalControl.benignRequestObserved === true,
    facts.trackerRequestObserved === false,
    facts.benignRequestObserved === true,
    facts.benignDetectionObserved === false,
  ];
  statuses.forEach((passed, index) => {
    paint(16 + index * 46, 16, 36, 20, passed ? [22, 163, 74] : [220, 38, 38]);
  });

  const digest = Buffer.from(
    sha256(
      stableJson({
        schemaVersion: '1.0.0',
        cardType: 'live-coverage-public-evidence',
        clientId,
        familyId,
        packageSha256,
        facts,
        causalControl,
      }),
    ),
    'hex',
  );
  for (let bit = 0; bit < 256; bit += 1) {
    const enabled = (digest[Math.floor(bit / 8)] & (1 << (7 - (bit % 8)))) !== 0;
    const x = 64 + (bit % 32) * 4;
    const y = 56 + Math.floor(bit / 32) * 6;
    paint(x, y, 3, 5, enabled ? [17, 24, 39] : [209, 213, 219]);
  }

  const scanlines = Buffer.alloc(EVIDENCE_CARD_HEIGHT * (1 + EVIDENCE_CARD_WIDTH * 3));
  for (let y = 0; y < EVIDENCE_CARD_HEIGHT; y += 1) {
    const rowOffset = y * (1 + EVIDENCE_CARD_WIDTH * 3);
    scanlines[rowOffset] = 0;
    pixels.copy(
      scanlines,
      rowOffset + 1,
      y * EVIDENCE_CARD_WIDTH * 3,
      (y + 1) * EVIDENCE_CARD_WIDTH * 3,
    );
  }
  return scanlines;
}

function validateGeneratedEvidenceCardPng(bytes, cardInput) {
  if (bytes.length > 128 * 1_024) {
    throw new Error('Generated evidence card PNG is unexpectedly large');
  }
  const chunks = [];
  let offset = 8;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error('Generated evidence card PNG is truncated');
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error('Generated evidence card PNG chunk is truncated');
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    const type = typeBytes.toString('ascii');
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    if (crc32(Buffer.concat([typeBytes, data])) !== expectedCrc) {
      throw new Error('Generated evidence card PNG chunk checksum is invalid');
    }
    chunks.push({ type, data });
    offset = end;
  }
  if (
    offset !== bytes.length ||
    chunks.length !== 3 ||
    chunks[0].type !== 'IHDR' ||
    chunks[1].type !== 'IDAT' ||
    chunks[2].type !== 'IEND' ||
    chunks[0].data.length !== 13 ||
    chunks[2].data.length !== 0
  ) {
    throw new Error('Generated evidence card PNG structure is not canonical');
  }
  const ihdr = chunks[0].data;
  if (
    ihdr.readUInt32BE(0) !== EVIDENCE_CARD_WIDTH ||
    ihdr.readUInt32BE(4) !== EVIDENCE_CARD_HEIGHT ||
    ihdr[8] !== 8 ||
    ihdr[9] !== 2 ||
    ihdr[10] !== 0 ||
    ihdr[11] !== 0 ||
    ihdr[12] !== 0
  ) {
    throw new Error('Generated evidence card PNG must be fixed-size opaque RGB');
  }
  const expected = generatedEvidenceCardScanlines(cardInput);
  let actual;
  try {
    actual = inflateSync(chunks[1].data, { maxOutputLength: expected.length });
  } catch (error) {
    throw new Error(`Generated evidence card PNG pixels are invalid: ${error.message}`);
  }
  if (!actual.equals(expected)) {
    throw new Error('Generated evidence card PNG contains non-generated pixels');
  }
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const output = Buffer.alloc(12 + data.length);
  output.writeUInt32BE(data.length, 0);
  typeBytes.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return output;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateSessionBinding(sessionBinding, { authorization, binding, client, planRef }) {
  assertExactKeys(sessionBinding.sessionSentinel, SESSION_SENTINEL_KEYS, 'live session sentinel');
  const sentinel = sessionBinding.sessionSentinel;
  const sentinelCreatedAt = new Date(sentinel.createdAt);
  const sentinelExpiresAt = new Date(sentinel.expiresAt);
  if (
    sessionBinding.sessionSentinelSha256 !== sha256(stableJson(sentinel)) ||
    sentinel.schemaVersion !== '1.0.0' ||
    sentinel.sessionKind !== 'isolated-synthetic-webmail-live-coverage' ||
    sentinel.authorizationId !== authorization.receipt.authorizationId ||
    sentinel.authorizationReceiptSha256 !== authorization.receiptSha256 ||
    sentinel.packageSha256 !== binding.product.packageSha256 ||
    stableJson(sentinel.plan) !== stableJson(planRef) ||
    !Array.isArray(sentinel.clientIds) ||
    sentinel.clientIds.length < 3 ||
    new Set(sentinel.clientIds).size !== sentinel.clientIds.length ||
    !sentinel.clientIds.includes(client.clientId) ||
    sentinel.clientIds.some((clientId) => !authorization.receipt.clientIds.includes(clientId)) ||
    Number.isNaN(sentinelCreatedAt.valueOf()) ||
    sentinel.createdAt !== sentinelCreatedAt.toISOString() ||
    Number.isNaN(sentinelExpiresAt.valueOf()) ||
    sentinel.expiresAt !== sentinelExpiresAt.toISOString() ||
    sentinel.expiresAt !== authorization.receipt.expiresAt ||
    sentinelCreatedAt < new Date(authorization.receipt.authorizedAt) ||
    sentinelCreatedAt >= sentinelExpiresAt ||
    !sentinel.profileReceipts ||
    typeof sentinel.profileReceipts !== 'object' ||
    Array.isArray(sentinel.profileReceipts)
  ) {
    throw new Error('Live session sentinel is not bound to authorization/package/plan/client');
  }
  assertExactKeys(sentinel.profileReceipts, sentinel.clientIds, 'live session profile receipt map');
  for (const clientId of sentinel.clientIds) {
    assertExactKeys(
      sentinel.profileReceipts[clientId],
      ['control', 'treatment'],
      `live session profile receipt map for ${clientId}`,
    );
    if (
      !isSha256(sentinel.profileReceipts[clientId].control) ||
      !isSha256(sentinel.profileReceipts[clientId].treatment)
    ) {
      throw new Error(`Live session profile receipt digest is invalid for ${clientId}`);
    }
  }
  for (const [profileKind, receiptKey, digestKey] of [
    ['control', 'controlProfileReceipt', 'controlProfileReceiptSha256'],
    ['treatment', 'treatmentProfileReceipt', 'treatmentProfileReceiptSha256'],
  ]) {
    const receipt = sessionBinding[receiptKey];
    assertExactKeys(receipt, PROFILE_RECEIPT_KEYS, `live ${profileKind} profile receipt`);
    if (
      sessionBinding[digestKey] !== sha256(stableJson(receipt)) ||
      sentinel.profileReceipts?.[client.clientId]?.[profileKind] !== sessionBinding[digestKey] ||
      receipt.schemaVersion !== '1.0.0' ||
      receipt.receiptKind !== 'isolated-live-client-profile-initialization' ||
      receipt.profileKind !== profileKind ||
      receipt.profileFreshAtInitialization !== true ||
      receipt.clientId !== client.clientId ||
      receipt.familyId !== client.familyId ||
      receipt.authorizationReceiptSha256 !== authorization.receiptSha256 ||
      receipt.packageSha256 !== binding.product.packageSha256 ||
      stableJson(receipt.plan) !== stableJson(planRef) ||
      receipt.createdAt !== sentinel.createdAt
    ) {
      throw new Error(`Live ${profileKind} profile receipt is invalid or unbound`);
    }
  }
}
