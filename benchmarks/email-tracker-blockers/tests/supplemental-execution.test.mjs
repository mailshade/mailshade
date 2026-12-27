import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { verifySupplementalExecutionBindings } from '../lib/artifacts.mjs';
import {
  assertPreparedPackageMatchesExecutionBinding,
  supplementalExecutionBindingId,
  supplementalExecutionClaims,
  SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
  validateSupplementalExecutionClaimBindings,
  validateSupplementalExecutionBinding,
} from '../lib/supplemental-execution.mjs';
import { sha256, stableJson } from '../lib/common.mjs';

test('README semantic-envelope JSON example remains parseable', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const examples = [...readme.matchAll(/```json\n([\s\S]*?)\n```/g)];
  assert.ok(examples.length > 0);
  for (const example of examples) assert.doesNotThrow(() => JSON.parse(example[1]));
});

test('binding id covers package, runtime, producer and setup identity', () => {
  const observation = observationFixture();
  const binding = bindingFixture(observation);
  assert.equal(validateSupplementalExecutionBinding(binding, observation), binding);

  for (const mutate of [
    (value) => {
      value.product.packageSha256 = '9'.repeat(64);
    },
    (value) => {
      value.runtime.supplementalExecutedExtensionId = 'd'.repeat(32);
    },
    (value) => {
      value.producer.runner.sha256 = '8'.repeat(64);
    },
    (value) => {
      value.producer.driver.sha256 = '7'.repeat(64);
    },
    (value) => {
      value.producer.source.sha256 = '6'.repeat(64);
    },
    (value) => {
      value.setupEvidence.runtimeReady = false;
    },
  ]) {
    const tampered = deepClone(binding);
    mutate(tampered);
    assert.throws(
      () => validateSupplementalExecutionBinding(tampered, observation),
      /content digest|product|setup evidence|package artifact/,
    );
  }
});

test('binding id deliberately excludes evidence hashes to avoid an envelope fixed-point cycle', () => {
  const observation = observationFixture();
  const binding = bindingFixture(observation);
  const originalId = binding.bindingId;
  binding.evidenceArtifacts[0].sha256 = '5'.repeat(64);
  assert.equal(supplementalExecutionBindingId(binding), originalId);
});

test('recomputed binding id still rejects a mismatched product or setup digest', () => {
  const observation = observationFixture();
  const wrongProduct = bindingFixture(observation);
  wrongProduct.product.manifestSha256 = '9'.repeat(64);
  wrongProduct.bindingId = supplementalExecutionBindingId(wrongProduct);
  assert.throws(
    () => validateSupplementalExecutionBinding(wrongProduct, observation),
    /product does not match/,
  );

  const wrongSetup = bindingFixture(observation);
  wrongSetup.setupEvidence.runtimeReady = false;
  wrongSetup.bindingId = supplementalExecutionBindingId(wrongSetup);
  assert.throws(
    () => validateSupplementalExecutionBinding(wrongSetup, observation),
    /setup evidence digest/,
  );

  const emptySetup = bindingFixture(observation);
  emptySetup.setupEvidence = {};
  emptySetup.setupEvidenceSha256 = sha256(stableJson(emptySetup.setupEvidence));
  emptySetup.bindingId = supplementalExecutionBindingId(emptySetup);
  assert.throws(
    () => validateSupplementalExecutionBinding(emptySetup, observation),
    /setup evidence digest/,
  );

  const roleCollision = bindingFixture(observation);
  roleCollision.evidenceArtifacts[0] = roleCollision.packageArtifact;
  assert.throws(
    () => validateSupplementalExecutionBinding(roleCollision, observation),
    /distinct from inputs/,
  );
});

test('retained package verification recomputes every exact identity component', () => {
  const observation = observationFixture();
  const binding = bindingFixture(observation);
  const prepared = preparedFixture(binding);
  assert.doesNotThrow(() => assertPreparedPackageMatchesExecutionBinding(binding, prepared));

  for (const [field, value] of [
    ['packageSha256', '9'.repeat(64)],
    ['manifestSha256', '8'.repeat(64)],
    ['unpackedSha256', '7'.repeat(64)],
  ]) {
    assert.throws(
      () =>
        assertPreparedPackageMatchesExecutionBinding(binding, {
          ...prepared,
          [field]: value,
        }),
      /Retained supplemental package does not match/,
    );
  }
  assert.throws(
    () =>
      assertPreparedPackageMatchesExecutionBinding(binding, {
        ...prepared,
        manifest: { version: '9.9.9' },
      }),
    /Retained supplemental package does not match/,
  );
});

test('unknown binding ids fail and nested evidence self-attestation is ignored', async () => {
  const observation = observationFixture();
  const claim = observation.realClientCoverage[0];
  claim.executionBindingId = 'a'.repeat(64);
  claim.evidence = {
    exactPackageBinding: {
      packageSha256: observation.product.packageSha256,
      supplementalExecutedExtensionId: 'd'.repeat(32),
    },
  };
  assert.equal(supplementalExecutionClaims(observation)[0].executionBindingId, 'a'.repeat(64));
  await assert.rejects(
    verifySupplementalExecutionBindings(observation),
    /Unknown supplemental execution binding/,
  );

  delete claim.executionBindingId;
  assert.equal(supplementalExecutionClaims(observation)[0].executionBindingId, undefined);
  const unbound = await verifySupplementalExecutionBindings(observation);
  assert.deepEqual(unbound.refs, []);
  assert.deepEqual(unbound.verifiedExecutionBindingIds, []);
  assert.equal(unbound.bindingsById.size, 0);
});

test('claim roster rejects omitted, unrelated, duplicated and unused evidence bindings', () => {
  const observation = observationFixture();
  const binding = bindingFixture(observation);
  observation.realClientCoverage[0].executionBindingId = binding.bindingId;
  const claims = supplementalExecutionClaims(observation);
  assert.deepEqual(validateSupplementalExecutionClaimBindings([binding], claims), [
    binding.bindingId,
  ]);

  const omitted = deepClone(binding);
  omitted.evidenceArtifacts = [];
  assert.throws(
    () => validateSupplementalExecutionClaimBindings([omitted], claims),
    /omits real-client-coverage/,
  );

  const unrelated = deepClone(binding);
  unrelated.evidenceArtifacts[0].path =
    'benchmarks/email-tracker-blockers/results/artifacts/test/unrelated.json';
  assert.throws(
    () => validateSupplementalExecutionClaimBindings([unrelated], claims),
    /claims an unrelated artifact/,
  );

  const duplicatedClaims = [...claims, { ...claims[0], scope: 'duplicate-claim' }];
  assert.throws(
    () => validateSupplementalExecutionClaimBindings([binding], duplicatedClaims),
    /reused by multiple claims/,
  );

  const unreferencedClaims = deepClone(claims);
  delete unreferencedClaims[0].executionBindingId;
  assert.throws(
    () => validateSupplementalExecutionClaimBindings([binding], unreferencedClaims),
    /claims an unrelated artifact|not referenced by any evidence claim/,
  );
});

function observationFixture() {
  const artifact = {
    path: 'benchmarks/email-tracker-blockers/results/artifacts/test/coverage.json',
    sha256: '4'.repeat(64),
  };
  return {
    schemaVersion: '1.0.0',
    runId: 'product-1.2.3-supplemental',
    recordedDate: '2026-08-16',
    product: {
      extensionId: 'a'.repeat(32),
      version: '1.2.3',
      packageSha256: '1'.repeat(64),
      packageFormat: 'zip',
      packageSignature: { verified: false, algorithm: null, publicKeySha256: null },
      manifestSha256: '2'.repeat(64),
      unpackedSha256: '3'.repeat(64),
      executedExtensionId: 'b'.repeat(32),
    },
    executionBindings: [],
    realClientCoverage: [{ clientId: 'gmail', artifact }],
    linkProtection: [],
    permissionAndDataMinimization: { capture: { artifact: null } },
    localEvidenceAndReporting: {
      perMessageVisible: { artifact: null },
      retainedLocalHistory: { artifact: null },
      inspectableLocalRecord: { artifact: null },
    },
  };
}

function bindingFixture(observation) {
  const setupEvidence = { runtimeReady: true, readinessProof: 'runtime URL observed' };
  const binding = {
    $schema: SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
    schemaVersion: '1.0.0',
    evidenceType: 'supplemental-execution-binding',
    bindingId: '',
    runId: observation.runId,
    recordedDate: observation.recordedDate,
    product: {
      extensionId: observation.product.extensionId,
      version: observation.product.version,
      packageSha256: observation.product.packageSha256,
      packageFormat: observation.product.packageFormat,
      packageSignature: observation.product.packageSignature,
      manifestSha256: observation.product.manifestSha256,
      unpackedSha256: observation.product.unpackedSha256,
    },
    packageArtifact: {
      path: 'benchmarks/email-tracker-blockers/results/artifacts/test/package.zip',
      sha256: observation.product.packageSha256,
    },
    runtime: {
      observationMethod: 'chrome-extension-runtime-url',
      sourceExecutedExtensionId: observation.product.executedExtensionId,
      supplementalExecutedExtensionId: 'c'.repeat(32),
    },
    producer: {
      runner: {
        path: 'benchmarks/email-tracker-blockers/bin/supplemental-runner.mjs',
        sha256: 'd'.repeat(64),
      },
      driver: {
        id: 'product-1.2.3-default-free-v1',
        path: 'benchmarks/email-tracker-blockers/drivers/product.mjs',
        sha256: 'e'.repeat(64),
      },
      source: {
        path: 'benchmarks/email-tracker-blockers/lib/supplemental-source.mjs',
        sha256: 'f'.repeat(64),
      },
    },
    setupEvidence,
    setupEvidenceSha256: sha256(stableJson(setupEvidence)),
    evidenceArtifacts: [observation.realClientCoverage[0].artifact],
  };
  binding.bindingId = supplementalExecutionBindingId(binding);
  return binding;
}

function preparedFixture(binding) {
  return {
    packageSha256: binding.product.packageSha256,
    packageFormat: binding.product.packageFormat,
    packageStoreExtensionId: null,
    manifest: { version: binding.product.version },
    manifestSha256: binding.product.manifestSha256,
    unpackedSha256: binding.product.unpackedSha256,
    signature: binding.product.packageSignature,
  };
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}
