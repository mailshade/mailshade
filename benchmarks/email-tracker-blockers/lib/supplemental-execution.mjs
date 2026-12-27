import { sha256, stableJson } from './common.mjs';

export const SUPPLEMENTAL_EXECUTION_SCHEMA_ID =
  'https://mailshade.org/benchmarks/email-tracker-blockers/supplemental-execution-binding.schema.json';

const BINDING_KEYS = [
  '$schema',
  'bindingId',
  'evidenceArtifacts',
  'evidenceType',
  'packageArtifact',
  'producer',
  'product',
  'recordedDate',
  'runId',
  'runtime',
  'schemaVersion',
  'setupEvidence',
  'setupEvidenceSha256',
];
const PRODUCT_KEYS = [
  'extensionId',
  'manifestSha256',
  'packageFormat',
  'packageSha256',
  'packageSignature',
  'unpackedSha256',
  'version',
];
const PRODUCER_KEYS = ['driver', 'runner', 'source'];
const RUNTIME_KEYS = [
  'observationMethod',
  'sourceExecutedExtensionId',
  'supplementalExecutedExtensionId',
];

export function supplementalExecutionBindingId(binding) {
  const payload = JSON.parse(JSON.stringify(binding));
  delete payload.$schema;
  delete payload.bindingId;
  // Evidence envelopes contain this id, so their byte hashes cannot participate
  // in the id preimage. The binding sidecar itself and every evidence ref are
  // still independently hash-verified by the artifact verifier.
  delete payload.evidenceArtifacts;
  return sha256(stableJson(payload));
}

export function supplementalExecutionClaims(observation) {
  return [
    ...(observation.realClientCoverage ?? []).map((row) => ({
      scope: `real-client-coverage:${row.clientId}`,
      artifact: row.artifact,
      executionBindingId: row.executionBindingId,
      envelopeType: 'real-client-coverage',
    })),
    ...(observation.linkProtection ?? []).map((row) => ({
      scope: `tracking-link-protection:${row.clientId}:${row.caseId}`,
      artifact: row.artifact,
      executionBindingId: row.executionBindingId,
      envelopeType: 'tracking-link-protection',
    })),
    {
      scope: 'privacy-network-capture',
      artifact: observation.permissionAndDataMinimization?.capture?.artifact,
      executionBindingId: observation.permissionAndDataMinimization?.capture?.executionBindingId,
      envelopeType: 'privacy-network-capture',
    },
    ...['perMessageVisible', 'retainedLocalHistory', 'inspectableLocalRecord'].map((id) => ({
      scope: `local-evidence-and-reporting:${id}`,
      artifact: observation.localEvidenceAndReporting?.[id]?.artifact,
      executionBindingId: observation.localEvidenceAndReporting?.[id]?.executionBindingId,
      envelopeType: null,
    })),
  ];
}

export function validateSupplementalExecutionBinding(binding, observation) {
  assertExactKeys(binding, BINDING_KEYS, 'Supplemental execution binding');
  if (
    binding.$schema !== SUPPLEMENTAL_EXECUTION_SCHEMA_ID ||
    binding.schemaVersion !== '1.0.0' ||
    binding.evidenceType !== 'supplemental-execution-binding' ||
    !isSha256(binding.bindingId) ||
    binding.bindingId !== supplementalExecutionBindingId(binding) ||
    binding.runId !== observation.runId ||
    binding.recordedDate !== observation.recordedDate
  ) {
    throw new Error('Supplemental execution binding header or content digest is invalid');
  }

  assertExactKeys(binding.product, PRODUCT_KEYS, 'Supplemental execution product');
  const expectedProduct = {
    extensionId: observation.product.extensionId,
    manifestSha256: observation.product.manifestSha256,
    packageFormat: observation.product.packageFormat,
    packageSha256: observation.product.packageSha256,
    packageSignature: observation.product.packageSignature,
    unpackedSha256: observation.product.unpackedSha256,
    version: observation.product.version,
  };
  if (stableJson(binding.product) !== stableJson(expectedProduct)) {
    throw new Error('Supplemental execution binding product does not match the observation');
  }

  assertExactKeys(binding.runtime, RUNTIME_KEYS, 'Supplemental execution runtime');
  if (
    binding.runtime.observationMethod !== 'chrome-extension-runtime-url' ||
    binding.runtime.sourceExecutedExtensionId !== observation.product.executedExtensionId ||
    !isExtensionId(binding.runtime.supplementalExecutedExtensionId)
  ) {
    throw new Error('Supplemental execution runtime identity is invalid');
  }

  assertExactKeys(binding.producer, PRODUCER_KEYS, 'Supplemental execution producer');
  validateSourceRef(binding.producer.runner, 'runner');
  validateSourceRef(binding.producer.source, 'source');
  assertExactKeys(
    binding.producer.driver,
    ['id', 'path', 'sha256'],
    'Supplemental execution driver',
  );
  if (typeof binding.producer.driver.id !== 'string' || binding.producer.driver.id.trim() === '') {
    throw new Error('Supplemental execution driver id is invalid');
  }
  validateSourceRef(
    { path: binding.producer.driver.path, sha256: binding.producer.driver.sha256 },
    'driver',
  );

  validateResultArtifactRef(binding.packageArtifact, 'package');
  if (binding.packageArtifact.sha256 !== binding.product.packageSha256) {
    throw new Error('Supplemental execution package artifact digest is not the product package');
  }
  if (
    !binding.setupEvidence ||
    typeof binding.setupEvidence !== 'object' ||
    Array.isArray(binding.setupEvidence) ||
    Object.keys(binding.setupEvidence).length === 0 ||
    !isSha256(binding.setupEvidenceSha256) ||
    binding.setupEvidenceSha256 !== sha256(stableJson(binding.setupEvidence))
  ) {
    throw new Error('Supplemental execution setup evidence digest is invalid');
  }
  if (!Array.isArray(binding.evidenceArtifacts) || binding.evidenceArtifacts.length === 0) {
    throw new Error('Supplemental execution binding must name produced evidence artifacts');
  }
  for (const artifact of binding.evidenceArtifacts) {
    validateResultArtifactRef(artifact, 'evidence');
  }
  const evidencePaths = binding.evidenceArtifacts.map((artifact) => artifact.path);
  if (new Set(evidencePaths).size !== evidencePaths.length) {
    throw new Error('Supplemental execution evidence artifacts must use unique paths');
  }
  const nonEvidencePaths = new Set([
    binding.packageArtifact.path,
    binding.producer.runner.path,
    binding.producer.driver.path,
    binding.producer.source.path,
  ]);
  if (evidencePaths.some((path) => nonEvidencePaths.has(path))) {
    throw new Error('Supplemental execution evidence artifacts must be distinct from inputs');
  }
  return binding;
}

export function assertPreparedPackageMatchesExecutionBinding(binding, prepared) {
  const storeIdentityMismatch =
    prepared.packageFormat === 'zip'
      ? prepared.packageStoreExtensionId !== null &&
        prepared.packageStoreExtensionId !== binding.product.extensionId
      : prepared.packageStoreExtensionId !== binding.product.extensionId;
  if (
    prepared.packageSha256 !== binding.product.packageSha256 ||
    prepared.packageFormat !== binding.product.packageFormat ||
    prepared.manifest.version !== binding.product.version ||
    prepared.manifestSha256 !== binding.product.manifestSha256 ||
    prepared.unpackedSha256 !== binding.product.unpackedSha256 ||
    stableJson(prepared.signature) !== stableJson(binding.product.packageSignature) ||
    storeIdentityMismatch
  ) {
    throw new Error('Retained supplemental package does not match the execution binding');
  }
}

export function executionBindingRefs(binding) {
  return [
    binding.packageArtifact,
    binding.producer.runner,
    {
      path: binding.producer.driver.path,
      sha256: binding.producer.driver.sha256,
    },
    binding.producer.source,
    ...binding.evidenceArtifacts,
  ];
}

export function validateSupplementalExecutionClaimBindings(bindings, claims) {
  const bindingById = new Map();
  for (const binding of bindings) {
    if (bindingById.has(binding.bindingId)) {
      throw new Error(`Duplicate supplemental execution binding ${binding.bindingId}`);
    }
    bindingById.set(binding.bindingId, binding);
  }

  const claimByArtifactPath = new Map();
  for (const claim of claims) {
    if (claim.artifact === null || claim.artifact === undefined) continue;
    if (claimByArtifactPath.has(claim.artifact.path)) {
      throw new Error(
        `Supplemental evidence artifact is reused by multiple claims: ${claim.artifact.path}`,
      );
    }
    claimByArtifactPath.set(claim.artifact.path, claim);
  }

  const claimedArtifactPaths = new Set();
  for (const binding of bindings) {
    for (const artifact of binding.evidenceArtifacts) {
      if (claimedArtifactPaths.has(artifact.path)) {
        throw new Error(
          `Supplemental evidence artifact is claimed by multiple executions: ${artifact.path}`,
        );
      }
      const claim = claimByArtifactPath.get(artifact.path);
      if (
        !claim ||
        stableJson(claim.artifact) !== stableJson(artifact) ||
        claim.executionBindingId !== binding.bindingId
      ) {
        throw new Error(
          `Supplemental execution binding claims an unrelated artifact: ${artifact.path}`,
        );
      }
      claimedArtifactPaths.add(artifact.path);
    }
  }

  const usedBindingIds = new Set();
  for (const claim of claims) {
    if (claim.executionBindingId === null || claim.executionBindingId === undefined) continue;
    const binding = bindingById.get(claim.executionBindingId);
    if (!binding || claim.artifact === null || claim.artifact === undefined) {
      throw new Error(`Unknown supplemental execution binding for ${claim.scope}`);
    }
    if (!claimedArtifactPaths.has(claim.artifact.path)) {
      throw new Error(`Supplemental execution binding omits ${claim.scope}`);
    }
    usedBindingIds.add(claim.executionBindingId);
  }
  if ([...bindingById.keys()].some((bindingId) => !usedBindingIds.has(bindingId))) {
    throw new Error('Supplemental execution binding is not referenced by any evidence claim');
  }
  return [...bindingById.keys()].sort();
}

function validateSourceRef(ref, label) {
  assertExactKeys(ref, ['path', 'sha256'], `Supplemental execution ${label} ref`);
  if (
    typeof ref.path !== 'string' ||
    !ref.path.startsWith('benchmarks/email-tracker-blockers/') ||
    ref.path.startsWith('/') ||
    ref.path.split('/').includes('..') ||
    !isSha256(ref.sha256)
  ) {
    throw new Error(`Supplemental execution ${label} ref is unsafe or incomplete`);
  }
}

function validateResultArtifactRef(ref, label) {
  validateSourceRef(ref, label);
  if (!ref.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/')) {
    throw new Error(`Supplemental execution ${label} must be a retained result artifact`);
  }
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

function isSha256(value) {
  return /^[a-f0-9]{64}$/.test(value ?? '');
}

function isExtensionId(value) {
  return /^[a-p]{32}$/.test(value ?? '');
}
