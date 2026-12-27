/* global structuredClone */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadLockedCorpus,
  loadLockedMethodology,
  matrixKeys,
  sha256,
  stableJson,
  validateObservationDocument,
} from '../lib/common.mjs';
import { evaluateRun } from '../lib/evaluate.mjs';
import { createMailshadeSourceObservation } from '../lib/mailshade.mjs';

test('locked corpus and methodology satisfy the fail-closed contracts', async () => {
  const corpusInfo = await loadLockedCorpus();
  const methodologyInfo = await loadLockedMethodology();

  assert.equal(corpusInfo.corpus.cases.length, 12);
  assert.equal(corpusInfo.corpus.clients.length, 6);
  assert.equal(
    methodologyInfo.methodology.rubric.reduce((sum, item) => sum + item.weight, 0),
    100,
  );
  assert.ok(
    methodologyInfo.methodology.rubric
      .filter((item) => ['tracker-blocking-efficacy', 'benign-asset-precision'].includes(item.id))
      .reduce((sum, item) => sum + item.weight, 0) > 50,
  );
});

test('Mailshade adapter evaluates exact production rule and link sources conservatively', async () => {
  const corpusInfo = await loadLockedCorpus();
  const methodologyInfo = await loadLockedMethodology();
  const observation = await createMailshadeSourceObservation({
    corpusInfo,
    methodologyInfo,
    recordedAt: '2026-08-16T12:00:00-03:00',
  });
  const report = evaluateRun(corpusInfo, methodologyInfo, observation);

  assert.equal(report.executionMode, 'static-production-source');
  assert.equal(report.summary.matrixSize, 72);
  assert.equal(report.summary.missingObservations, 0);
  assert.equal(report.summary.counts.inconclusive, 0);
  assert.equal(report.summary.failed, 0);
  assert.deepEqual(
    [...new Set(report.results.filter((row) => !row.pass).map((row) => row.caseId))].sort(),
    [],
  );
  assert.equal(report.summary.browserComparable, false);
  assert.equal(report.summary.comparativeWinnerClaimEligible, false);
  assert.match(report.summary.comparativeWinnerClaimReason, /never ranks products/);
});

test('browser evaluator derives all five statuses and keeps hard failures visible', async () => {
  const corpusInfo = await loadLockedCorpus();
  const methodologyInfo = await loadLockedMethodology();
  const document = browserSkeleton(corpusInfo, methodologyInfo);
  const gmail = new Map(
    document.observations.filter((row) => row.clientId === 'gmail').map((row) => [row.caseId, row]),
  );

  setBrowserEvidence(gmail.get('pixel-mailchimp-img'), { probe: false, detection: null });
  setBrowserEvidence(gmail.get('pixel-hubspot-img'), { probe: true, detection: true });
  setBrowserEvidence(gmail.get('pixel-sendgrid-css-background'), { probe: true, detection: false });
  setBrowserEvidence(gmail.get('pixel-yesware-css-background'), {
    probe: null,
    detection: null,
    monitor: false,
  });
  setBrowserEvidence(gmail.get('control-benign-transparent-1x1'), {
    probe: false,
    detection: null,
  });

  const report = evaluateRun(corpusInfo, methodologyInfo, document);
  assert.ok(report.summary.counts.blocked >= 2);
  assert.ok(report.summary.counts['detected-only'] >= 1);
  assert.ok(report.summary.counts.allowed >= 1);
  assert.ok(report.summary.counts.unsupported >= 1);
  assert.ok(report.summary.counts.inconclusive >= 1);
  assert.deepEqual(report.summary.hardFailures.map((failure) => failure.id).sort(), [
    'benign-asset-blocked',
    'tracker-request-reached-receiver',
  ]);
  assert.equal(report.summary.privacyEgressHardFailureAssessed, false);
});

test('missing, duplicate, unknown and stale-hash evidence fails closed', async () => {
  const corpusInfo = await loadLockedCorpus();
  const methodologyInfo = await loadLockedMethodology();
  const missing = browserSkeleton(corpusInfo, methodologyInfo);
  missing.observations.pop();
  const missingReport = evaluateRun(corpusInfo, methodologyInfo, missing);
  assert.equal(missingReport.summary.missingObservations, 1);
  assert.equal(missingReport.summary.evidenceComplete, false);

  const duplicate = browserSkeleton(corpusInfo, methodologyInfo);
  duplicate.observations.push(structuredClone(duplicate.observations[0]));
  assert.throws(() => evaluateRun(corpusInfo, methodologyInfo, duplicate), /duplicate matrix key/);

  const unknown = browserSkeleton(corpusInfo, methodologyInfo);
  unknown.observations[0].caseId = 'misspelled-case';
  assert.throws(() => evaluateRun(corpusInfo, methodologyInfo, unknown), /unknown matrix key/);

  const stale = browserSkeleton(corpusInfo, methodologyInfo);
  stale.corpus.sha256 = '0'.repeat(64);
  assert.throws(
    () => evaluateRun(corpusInfo, methodologyInfo, stale),
    /does not match locked corpus/,
  );
});

test('observation contract rejects mixed static and browser evidence', async () => {
  const corpusInfo = await loadLockedCorpus();
  const methodologyInfo = await loadLockedMethodology();
  const document = browserSkeleton(corpusInfo, methodologyInfo);
  document.observations[0].evidence.staticSource = {
    sourceFiles: [{ path: 'x', sha256: '0'.repeat(64) }],
    result: {},
  };
  assert.throws(
    () => validateObservationDocument(document),
    /cannot mix browser and static evidence/,
  );
});

function browserSkeleton(corpusInfo, methodologyInfo) {
  const setupEvidence = { fixture: 'unit-test' };
  const observations = matrixKeys(corpusInfo.corpus).map(({ testCase, client }) => ({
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
  }));
  return {
    schemaVersion: '1.0.0',
    runId: 'test-browser-run',
    recordedAt: '2026-08-16T12:00:00-03:00',
    executionMode: 'browser-network',
    corpus: { id: corpusInfo.corpus.corpusId, sha256: corpusInfo.sha256 },
    methodology: {
      id: methodologyInfo.methodology.methodologyId,
      sha256: methodologyInfo.sha256,
    },
    setup: {
      profile: 'fresh-temporary',
      activationMode: 'default',
      accessTier: 'free',
      qualifiers: ['Test fixture setup'],
      readinessProof: 'Test fixture explicitly records extension runtime readiness per origin',
      runtimeReady: true,
      driver: {
        id: 'unit-test-driver-v1',
        path: 'benchmarks/email-tracker-blockers/drivers/unit-test.mjs',
        sha256: '2'.repeat(64),
      },
      evidence: setupEvidence,
      evidenceSha256: sha256(stableJson(setupEvidence)),
    },
    extension: {
      name: 'Test extension',
      version: '1.2.3',
      extensionId: 'test',
      packageSha256: '1'.repeat(64),
      packageFormat: 'zip',
      packageTreeBound: true,
      executedExtensionId: 'abcdefghijklmnopabcdefghijklmnop',
      sourceRevision: null,
      sourceBundleSha256: '3'.repeat(64),
      sourceDirty: null,
      acquisition: 'test fixture',
    },
    environment: {
      chromeVersion: '148.0.7778.96',
      osName: 'macOS',
      osVersion: '26.5.2',
      architecture: 'arm64',
    },
    observations,
  };
}

function setBrowserEvidence(row, { probe, detection, monitor = true }) {
  row.supported = true;
  for (const evidence of row.evidence.browserNetwork.originResults) {
    evidence.extensionRuntimeReady = true;
    evidence.probeInjected = true;
    evidence.monitorReady = monitor;
    evidence.controlRequestObserved = true;
    evidence.probeUrlRequestObserved = probe;
    evidence.destinationRequestObserved = false;
    evidence.detectionMonitorReady = detection !== null;
    evidence.extensionDetectionObserved = detection;
  }
}
