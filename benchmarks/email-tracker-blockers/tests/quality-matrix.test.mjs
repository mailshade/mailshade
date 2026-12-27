/* global URL, structuredClone */

import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyArtifactRefs } from '../lib/artifacts.mjs';
import {
  sha256,
  stableJson,
  validateCorpus,
  verifyIndependentLinkEvidence,
} from '../lib/common.mjs';
import {
  compareQualityReports,
  evaluateQualityObservation,
  loadQualityInputs,
  qualityReportCsv,
} from '../lib/quality-matrix.mjs';
import { evaluateSupplementalEvidence, productKey } from '../lib/supplemental.mjs';
import { fixtureSha256ForClient, LOCKED_SETTLE_MS } from '../lib/webmail-fixtures.mjs';

test('ranking input is independent and conformance catalog is explicitly non-ranking', async () => {
  const inputs = await loadQualityInputs();
  assert.equal(inputs.pixelCorpusInfo.corpus.rankingEligible, true);
  assert.equal(inputs.pixelCorpusInfo.corpus.evidenceKind, 'independently-sourced-pattern-ranking');
  assert.equal(inputs.pixelCorpusInfo.corpus.positives.length, 7);
  assert.equal(inputs.pixelCorpusInfo.corpus.negatives.length, 11);
  assert.equal(new Set(inputs.pixelCorpusInfo.corpus.positives.map((row) => row.familyId)).size, 6);
  assert.equal(
    new Set(inputs.pixelCorpusInfo.corpus.negatives.map((row) => row.familyId)).size,
    10,
  );
  assert.equal(inputs.conformanceCorpusInfo.corpus.rankingEligible, false);
  assert.equal(inputs.conformanceCorpusInfo.corpus.positives.length, 87);
});

test('tracking-link corpus rejects circular production-source truth and evidence drift', async () => {
  const inputs = await loadQualityInputs();
  const knownLink = inputs.baseCorpusInfo.corpus.cases.find(
    (row) => row.kind === 'link' && row.classification === 'known-tracker',
  );
  assert.equal(knownLink.groundTruth.type, 'independently-documented-pattern');

  const circular = structuredClone(inputs.baseCorpusInfo.corpus);
  const circularLink = circular.cases.find((row) => row.id === knownLink.id);
  circularLink.groundTruth = {
    type: 'repository-production-source',
    reference: 'src/core/linkUnwrapper.ts',
    reviewedDate: '2026-08-16',
  };
  assert.throws(() => validateCorpus(circular), /must use independent documented evidence/);

  const drifted = structuredClone(inputs.baseCorpusInfo.corpus);
  drifted.cases.find((row) => row.id === knownLink.id).groundTruth.evidence.sha256 = '0'.repeat(64);
  await assert.rejects(
    verifyIndependentLinkEvidence(drifted),
    /Independent link evidence SHA-256 mismatch/,
  );
});

test('Gmail proxy tracker and benign siblings are scoped, independent and network-distinct', async () => {
  const inputs = await loadQualityInputs();
  const rows = [
    ...inputs.pixelCorpusInfo.corpus.positives,
    ...inputs.pixelCorpusInfo.corpus.negatives,
  ];
  const proxyRows = rows.filter((row) => row.proxyDerived || row.derivedAsset);
  assert.equal(proxyRows.length, 4);
  assert.ok(proxyRows.every((row) => JSON.stringify(row.clientIds) === '["gmail"]'));
  assert.ok(
    proxyRows.every((row) => /^ci\d+\.googleusercontent\.com$/.test(new URL(row.url).hostname)),
  );
  const fragmentFreeUrls = proxyRows.map((row) => {
    const parsed = new URL(row.url);
    parsed.hash = '';
    return parsed.href;
  });
  assert.equal(new Set(fragmentFreeUrls).size, proxyRows.length);

  const tracker = proxyRows.find((row) => row.id === 'tracker-gmail-proxy-mailchimp-open');
  const sameVendorBenign = proxyRows.find(
    (row) => row.id === 'benign-gmail-proxy-mailchimp-template-image',
  );
  assert.equal(
    new URL(tracker.url).hash.slice(1),
    rows.find((row) => row.id === 'tracker-mailchimp-open').url,
  );
  assert.match(new URL(sameVendorBenign.url).hash, /gallery\.mailchimp\.com\/example\.jpg$/);
  const authorityControl = proxyRows.find(
    (row) => row.id === 'benign-gmail-proxy-authority-userinfo',
  );
  const authorityOriginal = new URL(new URL(authorityControl.url).hash.slice(1));
  assert.equal(authorityOriginal.username, 'track.getsidekick.com');
  assert.equal(authorityOriginal.hostname, 'benchmark-control.invalid');
});

test('quality score eligibility requires recomputed artifact and package binding checks', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product('Alpha', 'a'));
  const unverified = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
  );
  assert.equal(unverified.summary.pixelQualityScoreEligible, false);
  assert.equal(unverified.summary.artifactVerificationComplete, false);

  const verified = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
    { artifactsVerified: true, packageBindingVerified: true },
  );
  assert.equal(verified.summary.pixelQualityScoreEligible, true);
  assert.equal(verified.summary.fullUnion.trackerRecallMacro, 1);
  assert.equal(verified.summary.fullUnion.benignSpecificityMacro, 1);
});

test('quality runs and cross-product comparisons require the exact locked settle timing', async () => {
  const inputs = await loadQualityInputs();
  const tooEarly = qualityObservation(inputs, product('Alpha', 'a'));
  tooEarly.scope.settleMs = 250;
  assert.throws(
    () => evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, tooEarly),
    /does not prove the locked Chrome DNR protocol/,
  );

  const reports = ['Alpha', 'Beta'].map((name, index) =>
    evaluateQualityObservation(
      inputs.pixelCorpusInfo,
      inputs.methodologyInfo,
      qualityObservation(inputs, product(name, index === 0 ? 'a' : 'b')),
      { artifactsVerified: true, packageBindingVerified: true },
    ),
  );
  reports[1].scope.settleMs = LOCKED_SETTLE_MS + 1;
  assert.throws(() => compareQualityReports(reports, { inputs }), /different execution scopes/);
});

test('current-public observations fail closed without verified signed-package and CWS evidence', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product('Alpha', 'a'));
  observation.product.packageSignature = {
    verified: false,
    algorithm: null,
    publicKeySha256: null,
  };
  assert.throws(
    () => evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, observation),
    /verified signed CRX and authoritative CWS acquisition artifact/,
  );

  observation.product.packageSignature = verifiedPackageSignature();
  observation.product.cwsAcquisitionArtifact = null;
  assert.throws(
    () => evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, observation),
    /verified signed CRX and authoritative CWS acquisition artifact/,
  );
});

test('client-scoped rows are required only in their declared webmail fixture', async () => {
  const inputs = await loadQualityInputs();
  const missingGmailRow = qualityObservation(inputs, product('Alpha', 'a'));
  const gmail = missingGmailRow.originResults.find((row) => row.clientId === 'gmail');
  gmail.rows = gmail.rows.filter((row) => row.caseId !== 'tracker-gmail-proxy-mailchimp-open');
  assert.throws(
    () =>
      evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, missingGmailRow),
    /must contain every corpus row/,
  );

  const extraOutlookRow = qualityObservation(inputs, product('Alpha', 'a'));
  const outlook = extraOutlookRow.originResults.find((row) => row.clientId === 'outlook');
  outlook.rows.push({
    caseId: 'tracker-gmail-proxy-mailchimp-open',
    probeInjected: true,
    requestObserved: false,
    detectionObserved: true,
  });
  assert.throws(
    () =>
      evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, extraOutlookRow),
    /must contain every corpus row/,
  );
});

test('missing benign detection evidence keeps network quality ineligible', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product('Alpha', 'a'));
  const benignId = inputs.pixelCorpusInfo.corpus.negatives[0].id;
  for (const originResult of observation.originResults) {
    originResult.rows.find((row) => row.caseId === benignId).detectionObserved = null;
  }
  const report = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
    { artifactsVerified: true, packageBindingVerified: true },
  );
  assert.equal(report.summary.benignDetectionEvidenceComplete, false);
  assert.equal(report.summary.pixelQualityScoreEligible, false);
});

test('per-client readiness never substitutes for positive detector calibration', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product('Alpha', 'a'));
  const monitor = observation.setup.evidence.detectionMonitor;
  monitor.readinessSelectorsByClient = Object.fromEntries(
    inputs.pixelCorpusInfo.corpus.protocol.clients.map((client) => [client.id, null]),
  );
  monitor.positiveCalibrationCaseIds = [];
  observation.setup.evidenceSha256 = sha256(stableJson(observation.setup.evidence));

  const report = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
    { artifactsVerified: true, packageBindingVerified: true },
  );
  assert.equal(report.summary.detectionMonitorCalibrated, false);
  assert.equal(report.summary.benignDetectionEvidenceComplete, false);
  assert.equal(report.summary.pixelQualityScoreEligible, false);
});

test('artifact verifier recomputes bytes rather than trusting a plausible digest', async () => {
  const path = 'benchmarks/email-tracker-blockers/corpus/evidence/controlled-benign-assets.v1.json';
  await verifyArtifactRefs([
    {
      path,
      sha256: '9b2fba86178c80c448273f5e61527877f40543805c02d9f7c5b20d6fe5e24d4d',
    },
  ]);
  await assert.rejects(
    verifyArtifactRefs([{ path, sha256: '0'.repeat(64) }]),
    /Artifact SHA-256 mismatch/,
  );
});

test('a hard-failure product stays visible but is excluded from the winner pool', async () => {
  const inputs = await loadQualityInputs();
  const alphaObservation = qualityObservation(inputs, product('Alpha', 'a'));
  const betaObservation = qualityObservation(inputs, product('Beta', 'b'));
  betaObservation.originResults[0].rows.find((row) =>
    row.caseId.startsWith('tracker-'),
  ).requestObserved = true;
  const reports = [alphaObservation, betaObservation].map((observation) =>
    evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, observation, {
      artifactsVerified: true,
      packageBindingVerified: true,
    }),
  );
  const supplements = reports.map((report, index) => completeSupplementReport(report, 22 - index));
  const review = comparisonReview(inputs, reports);
  const comparison = compareQualityReports(reports, {
    supplements,
    comparisonReview: review,
    inputs,
    comparisonArtifactsVerified: true,
    activeRunRoster: activeRunRoster(reports, supplements, review),
    activeRunRosterVerified: true,
  });
  assert.equal(comparison.claimEligibility.fullRubricScoreEligible, true);
  assert.equal(comparison.claimEligibility.categoryWinnerClaimEligible, true);
  assert.equal(comparison.claimEligibility.winner.productKey, productKey(reports[0].product));
  assert.deepEqual(comparison.reportSchema, {
    id: inputs.crossProductSchemaInfo.schema.$id,
    sha256: inputs.crossProductSchemaInfo.sha256,
  });
  assert.deepEqual(comparison.cohort.candidateProductKeys, review.candidateProductKeys);
  assert.deepEqual(comparison.cohort.referenceProductKeys, []);
  assert.match(comparison.claimEligibility.reasons.join(' '), /excluded from the winner pool/);
});

test('category winner stays ineligible without a verified active-run roster', async () => {
  const inputs = await loadQualityInputs();
  const reports = ['Alpha', 'Beta'].map((name, index) =>
    evaluateQualityObservation(
      inputs.pixelCorpusInfo,
      inputs.methodologyInfo,
      qualityObservation(inputs, product(name, index === 0 ? 'a' : 'b')),
      { artifactsVerified: true, packageBindingVerified: true },
    ),
  );
  const supplements = reports.map((report, index) => completeSupplementReport(report, 7 - index));
  const review = comparisonReview(inputs, reports);
  const comparison = compareQualityReports(reports, {
    supplements,
    comparisonReview: review,
    inputs,
    comparisonArtifactsVerified: true,
  });
  assert.equal(comparison.activeRunRoster, null);
  assert.equal(comparison.claimEligibility.activeRunRosterVerified, false);
  assert.equal(comparison.claimEligibility.categoryWinnerClaimEligible, false);
  assert.match(comparison.claimEligibility.reasons.join(' '), /active-run roster/);
});

test('incomplete supplemental dimensions remain null in cross-product scoring', async () => {
  const inputs = await loadQualityInputs();
  const reports = ['Alpha', 'Beta'].map((name, index) =>
    evaluateQualityObservation(
      inputs.pixelCorpusInfo,
      inputs.methodologyInfo,
      qualityObservation(inputs, product(name, index === 0 ? 'a' : 'b')),
      { artifactsVerified: true, packageBindingVerified: true },
    ),
  );
  const supplements = reports.map((report) => completeSupplementReport(report, 7));
  supplements[0].dimensions.trackingLinkProtection = { complete: false, points: 10 };
  supplements[0].fullRubricSupplementEligible = false;
  const review = comparisonReview(inputs, reports);
  const comparison = compareQualityReports(reports, {
    supplements,
    comparisonReview: review,
    inputs,
    comparisonArtifactsVerified: true,
    activeRunRoster: activeRunRoster(reports, supplements, review),
    activeRunRosterVerified: true,
  });
  assert.equal(comparison.products[0].dimensions.trackingLinkProtection, null);
  assert.ok(comparison.claimEligibility.missingEvidenceLayers.includes('tracking-link-protection'));
  assert.equal(comparison.claimEligibility.fullRubricScoreEligible, false);
});

test('active-run roster rejects two selected runs for one product/version', async () => {
  const inputs = await loadQualityInputs();
  const reports = ['Alpha', 'Beta'].map((name, index) =>
    evaluateQualityObservation(
      inputs.pixelCorpusInfo,
      inputs.methodologyInfo,
      qualityObservation(inputs, product(name, index === 0 ? 'a' : 'b')),
      { artifactsVerified: true, packageBindingVerified: true },
    ),
  );
  reports[1].product.extensionId = reports[0].product.extensionId;
  reports[1].product.version = reports[0].product.version;
  const roster = activeRunRoster(reports, [], null);
  const comparison = compareQualityReports(reports, {
    inputs,
    activeRunRoster: roster,
    activeRunRosterVerified: true,
  });
  assert.equal(comparison.claimEligibility.activeRunRosterVerified, false);
  assert.equal(comparison.claimEligibility.categoryWinnerClaimEligible, false);
});

test('comparison rejects supplemental evidence bound to a different package identity', async () => {
  const inputs = await loadQualityInputs();
  const reports = ['Alpha', 'Beta'].map((name, index) => {
    const observation = qualityObservation(inputs, product(name, index === 0 ? 'a' : 'b'));
    return evaluateQualityObservation(inputs.pixelCorpusInfo, inputs.methodologyInfo, observation, {
      artifactsVerified: true,
      packageBindingVerified: true,
    });
  });
  const supplements = reports.map((report) => completeSupplementReport(report, 7));
  supplements[1] = structuredClone(supplements[1]);
  supplements[1].product.packageSha256 = 'f'.repeat(64);
  assert.throws(
    () =>
      compareQualityReports(reports, {
        supplements,
        comparisonReview: comparisonReview(inputs, reports),
        inputs,
        comparisonArtifactsVerified: true,
      }),
    /Supplemental product identity does not match/,
  );
});

test('flagged benign assets reduce precision as well as producing a hard failure', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product('Alpha', 'a'));
  const benign = inputs.pixelCorpusInfo.corpus.negatives[0];
  for (const originResult of observation.originResults) {
    originResult.rows.find((row) => row.caseId === benign.id).detectionObserved = true;
  }
  const report = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
    { artifactsVerified: true, packageBindingVerified: true },
  );
  assert.ok(report.summary.fullUnion.benignSpecificityByFamily[benign.familyId] < 1);
  assert.ok(report.summary.hardFailures.some((failure) => failure.id === 'benign-asset-blocked'));
});

test('unscoped optional host access earns no privacy points and cannot become complete without artifacts', async () => {
  const inputs = await loadQualityInputs();
  const observation = supplementalObservation(inputs, product('Alpha', 'a'));
  observation.permissionAndDataMinimization.optionalHostPermissions = ['<all_urls>'];
  const report = evaluateSupplementalEvidence(inputs, observation, { artifactsVerified: true });
  assert.equal(report.dimensions.permissionAndDataMinimization.hostAccessPoints, 0);
  assert.equal(report.dimensions.permissionAndDataMinimization.hostAccessOptional, false);
  assert.equal(report.fullRubricSupplementEligible, false);
});

test('execution-bound reporting artifacts score zero until the named review is complete', async () => {
  const inputs = await loadQualityInputs();
  const observation = supplementalObservation(inputs, product('Alpha', 'a'));
  const executionBindingId = 'f'.repeat(64);
  for (const id of ['perMessageVisible', 'retainedLocalHistory', 'inspectableLocalRecord']) {
    observation.localEvidenceAndReporting[id] = {
      observed: true,
      executionBindingId,
      artifact: artifactRef(`reporting-${id}`),
    };
  }
  const options = {
    artifactsVerified: true,
    verifiedExecutionBindingIds: [executionBindingId],
  };
  const unreviewed = evaluateSupplementalEvidence(inputs, observation, options);
  assert.equal(unreviewed.dimensions.localEvidenceAndReporting.evidenceComplete, true);
  assert.equal(unreviewed.dimensions.localEvidenceAndReporting.reviewed, false);
  assert.equal(unreviewed.dimensions.localEvidenceAndReporting.points, 0);
  assert.ok(
    Object.values(unreviewed.dimensions.localEvidenceAndReporting.results).every(
      (row) => row.proven === false,
    ),
  );

  observation.review = {
    reviewed: true,
    reviewedAt: '2026-08-16T12:00:00-03:00',
    reviewer: 'unit-test-reviewer',
    notes: [],
  };
  const reviewed = evaluateSupplementalEvidence(inputs, observation, options);
  assert.equal(reviewed.dimensions.localEvidenceAndReporting.reviewed, true);
  assert.equal(reviewed.dimensions.localEvidenceAndReporting.points, 7);
});

test('reviewed unsupported link protection is complete zero-point evidence, not missing evidence', async () => {
  const inputs = await loadQualityInputs();
  const observation = supplementalObservation(inputs, product('Alpha', 'a'));
  const executionBindingId = 'f'.repeat(64);
  const linkCases = inputs.baseCorpusInfo.corpus.cases.filter((row) => row.kind === 'link');
  observation.linkProtection = linkCases.flatMap((testCase) =>
    observation.cohort.namedWebmailClients.map((clientId) => ({
      caseId: testCase.id,
      clientId,
      supported: false,
      trustedUserGesture: null,
      runtimeReady: null,
      monitorReady: null,
      controlRequestObserved: null,
      probeClicked: null,
      originalRequestObserved: null,
      destinationRequestObserved: null,
      detectionObserved: null,
      userOverrideObserved: null,
      errors: [],
      executionBindingId,
      artifact: {
        path: `benchmarks/email-tracker-blockers/results/artifacts/test/${clientId}-${testCase.id}.json`,
        sha256: 'a'.repeat(64),
      },
    })),
  );
  const report = evaluateSupplementalEvidence(inputs, observation, {
    artifactsVerified: true,
    verifiedExecutionBindingIds: [executionBindingId],
  });
  assert.equal(report.dimensions.trackingLinkProtection.complete, true);
  assert.equal(report.dimensions.trackingLinkProtection.points, 0);
  assert.ok(
    report.dimensions.trackingLinkProtection.results.every((row) => row.status === 'unsupported'),
  );
});

test('cohort and coverage points count distinct webmail families, not client aliases', async () => {
  const inputs = await loadQualityInputs();
  const observation = supplementalObservation(inputs, product('Alpha', 'a'));
  const executionBindingId = 'f'.repeat(64);
  observation.cohort.listingArtifact = artifactRef('listing');
  observation.cohort.namedWebmailClients = ['gmail', 'outlook', 'microsoft365'];
  for (const row of observation.realClientCoverage) {
    row.artifact = artifactRef(`coverage-${row.clientId}`);
    row.executionBindingId = executionBindingId;
    if (observation.cohort.namedWebmailClients.includes(row.clientId)) {
      Object.assign(row, {
        supported: true,
        realClientUiReady: true,
        trackerProbeInjected: true,
        trackerRequestObserved: false,
        benignProbeInjected: true,
        benignRequestObserved: true,
        benignDetectionObserved: false,
      });
    }
  }
  const report = evaluateSupplementalEvidence(inputs, observation, {
    artifactsVerified: true,
    verifiedExecutionBindingIds: [executionBindingId],
  });
  assert.deepEqual(report.dimensions.verifiedMultiWebmailCoverage.verifiedFamilies, [
    'google',
    'microsoft',
  ]);
  assert.equal(report.dimensions.verifiedMultiWebmailCoverage.verifiedFamilyCount, 2);
  assert.equal(report.dimensions.verifiedMultiWebmailCoverage.corpusFamilyCount, 5);
  assert.equal(report.dimensions.verifiedMultiWebmailCoverage.points, 6);
  assert.equal(report.cohort.eligible, false);
});

test('quality CSV neutralizes formula payloads after leading whitespace', async () => {
  const inputs = await loadQualityInputs();
  const observation = qualityObservation(inputs, product(' \t=HYPERLINK(1)', 'a'));
  const report = evaluateQualityObservation(
    inputs.pixelCorpusInfo,
    inputs.methodologyInfo,
    observation,
    { artifactsVerified: true, packageBindingVerified: true },
  );
  assert.match(qualityReportCsv(report), /' \t=HYPERLINK\(1\)/);
});

function product(name, idLetter) {
  return {
    name,
    version: '1.2.3',
    releaseStatus: 'current-public',
    extensionId: idLetter.repeat(32),
  };
}

function qualityObservation(inputs, identity) {
  const setupEvidence = {
    runtimeRuleCount: 1,
    fixtureProtocolVersion: 'webmail-dom-v1',
    detectionMonitor: {
      mode: 'selector-fingerprint',
      selector: '.unit-test-detection',
      readinessSelector: null,
      requirePositiveCalibration: true,
      positiveCalibrationCaseIds: [inputs.pixelCorpusInfo.corpus.positives[0].id],
    },
  };
  const rowsForClient = (clientId) => [
    ...inputs.pixelCorpusInfo.corpus.positives
      .filter((row) => row.clientIds === undefined || row.clientIds.includes(clientId))
      .map((row) => ({
        caseId: row.id,
        probeInjected: true,
        requestObserved: false,
        detectionObserved: true,
      })),
    ...inputs.pixelCorpusInfo.corpus.negatives
      .filter((row) => row.clientIds === undefined || row.clientIds.includes(clientId))
      .map((row) => ({
        caseId: row.id,
        probeInjected: true,
        requestObserved: true,
        detectionObserved: false,
      })),
  ];
  return {
    schemaVersion: '1.0.0',
    runId: `${identity.name}-test`,
    recordedDate: '2026-08-16',
    corpus: {
      id: inputs.pixelCorpusInfo.corpus.corpusId,
      sha256: inputs.pixelCorpusInfo.sha256,
    },
    methodology: {
      id: inputs.methodologyInfo.methodology.methodologyId,
      sha256: inputs.methodologyInfo.sha256,
    },
    product: {
      ...identity,
      packageSha256: '1'.repeat(64),
      packageFormat: 'crx3',
      packageSignature: verifiedPackageSignature(),
      manifestSha256: '2'.repeat(64),
      unpackedSha256: '3'.repeat(64),
      packageTreeBound: true,
      executedExtensionId: 'c'.repeat(32),
      packageBindingArtifact: {
        path: 'benchmarks/email-tracker-blockers/results/artifacts/test/package.json',
        sha256: '4'.repeat(64),
      },
      cwsAcquisitionArtifact: {
        path: 'benchmarks/email-tracker-blockers/results/artifacts/test/cws-acquisition.json',
        sha256: 'd'.repeat(64),
      },
      sourceRevision: null,
      sourceDirty: null,
      sourceEvidence: [],
      acquisition: 'unit test fixture',
    },
    setup: {
      activationMode: 'default',
      accessTier: 'free',
      qualifiers: ['unit test'],
      driver: {
        id: 'unit-test',
        path: 'benchmarks/email-tracker-blockers/drivers/unit-test.mjs',
        sha256: '5'.repeat(64),
      },
      runner: {
        path: 'benchmarks/email-tracker-blockers/bin/pixel-quality-runner.mjs',
        sha256: '8'.repeat(64),
      },
      fixtureSource: {
        path: 'benchmarks/email-tracker-blockers/lib/webmail-fixtures.mjs',
        sha256: '9'.repeat(64),
      },
      evidence: setupEvidence,
      evidenceSha256: sha256(stableJson(setupEvidence)),
    },
    environment: {
      chromeVersion: '148.0.7778.96',
      osName: 'macOS',
      osVersion: '26.5.2',
      architecture: 'arm64',
    },
    scope: {
      executionMode: 'chrome-dnr-network-matrix',
      resourceType: 'image',
      probeSemantics: inputs.pixelCorpusInfo.corpus.probeSemantics,
      fixtureProtocolVersion: 'webmail-dom-v1',
      settleMs: LOCKED_SETTLE_MS,
    },
    originResults: inputs.pixelCorpusInfo.corpus.protocol.clients.flatMap((client) =>
      client.origins.map((origin) => ({
        clientId: client.id,
        origin,
        runtimeReady: true,
        controlRequestObserved: true,
        fixtureSha256: fixtureSha256ForClient(client.id),
        captureArtifact: {
          path: `benchmarks/email-tracker-blockers/results/artifacts/test/${client.id}.json`,
          sha256: '6'.repeat(64),
        },
        unexpectedOutboundOrigins: [],
        rows: rowsForClient(client.id),
      })),
    ),
    supplementalEvidence: [],
  };
}

function completeSupplementReport(report, extraPoints) {
  const key = productKey(report.product);
  return {
    runId: `${report.runId}-supplemental`,
    recordedDate: report.recordedDate,
    corpus: { pixelQualitySha256: report.corpus.sha256 },
    methodology: { sha256: report.methodology.sha256 },
    product: report.product,
    productKey: key,
    cohort: { eligible: true },
    hardFailures: [],
    artifactVerificationComplete: true,
    fullRubricSupplementEligible: true,
    dimensions: {
      verifiedMultiWebmailCoverage: { complete: true, points: 15 },
      trackingLinkProtection: { complete: true, points: 10 },
      permissionAndDataMinimization: { complete: true, points: 8 },
      localEvidenceAndReporting: { complete: true, points: Math.min(7, extraPoints) },
    },
  };
}

function comparisonReview(inputs, reports) {
  return {
    schemaVersion: '1.0.0',
    recordedDate: '2026-08-16',
    corpus: {
      id: inputs.pixelCorpusInfo.corpus.corpusId,
      sha256: inputs.pixelCorpusInfo.sha256,
    },
    methodology: {
      id: inputs.methodologyInfo.methodology.methodologyId,
      sha256: inputs.methodologyInfo.sha256,
    },
    candidateCohortComplete: true,
    candidateProductKeys: reports.map((report) => productKey(report.product)),
    referenceProductKeys: [],
    discoveryEvidence: {
      path: 'benchmarks/email-tracker-blockers/results/artifacts/test/discovery.json',
      sha256: '7'.repeat(64),
    },
    review: {
      reviewed: true,
      reviewedAt: '2026-08-16T12:00:00-03:00',
      reviewer: 'unit-test-reviewer',
      notes: [],
    },
  };
}

function activeRunRoster(reports, supplements, review) {
  return {
    rosterId: 'unit-test-roster',
    recordedDate: reports[0].recordedDate,
    manifest: {
      path: 'benchmarks/email-tracker-blockers/results/active-run-roster.json',
      sha256: 'b'.repeat(64),
    },
    observations: reports.map((report, index) => ({
      path: `benchmarks/email-tracker-blockers/results/observed/run-${index}.json`,
      sha256: String(index + 1).repeat(64),
      runId: report.runId,
      productKey: productKey(report.product),
    })),
    supplemental: supplements.map((supplement, index) => ({
      path: `benchmarks/email-tracker-blockers/results/supplemental/run-${index}.json`,
      sha256: String(index + 3).repeat(64),
      runId: supplement.runId,
      productKey: supplement.productKey,
    })),
    comparisonReview:
      review === null
        ? null
        : {
            path: 'benchmarks/email-tracker-blockers/results/reviews/review.json',
            sha256: 'c'.repeat(64),
          },
  };
}

function supplementalObservation(inputs, identity) {
  return {
    schemaVersion: '1.0.0',
    runId: `${identity.name}-supplemental`,
    recordedDate: '2026-08-16',
    corpus: {
      pixelQualityId: inputs.pixelCorpusInfo.corpus.corpusId,
      pixelQualitySha256: inputs.pixelCorpusInfo.sha256,
      linkCorpusId: inputs.baseCorpusInfo.corpus.corpusId,
      linkCorpusSha256: inputs.baseCorpusInfo.sha256,
    },
    methodology: {
      id: inputs.methodologyInfo.methodology.methodologyId,
      sha256: inputs.methodologyInfo.sha256,
    },
    executionBindings: [],
    product: {
      ...identity,
      packageSha256: '1'.repeat(64),
      packageFormat: 'crx3',
      packageSignature: verifiedPackageSignature(),
      manifestSha256: '2'.repeat(64),
      unpackedSha256: '3'.repeat(64),
      packageTreeBound: true,
      executedExtensionId: 'c'.repeat(32),
      packageBindingArtifact: artifactRef('package-binding'),
      cwsAcquisitionArtifact: artifactRef('cws-acquisition'),
      sourceRevision: null,
      sourceDirty: null,
      sourceEvidence: [],
      acquisition: 'unit test fixture',
    },
    review: { reviewed: false, reviewedAt: null, reviewer: null, notes: [] },
    cohort: {
      chromeExtension: true,
      publicListingClaimsInboundBlocking: true,
      testedTierProvidesInboundBlocking: true,
      listingExtensionId: identity.extensionId,
      currentPublicVersion: identity.version,
      listingRetrievedDate: '2026-08-16',
      namedWebmailClients: ['gmail', 'outlook', 'microsoft365'],
      listingArtifact: null,
    },
    realClientCoverage: inputs.pixelCorpusInfo.corpus.protocol.clients.map((client) => ({
      clientId: client.id,
      supported: false,
      realClientUiReady: null,
      trackerProbeInjected: null,
      trackerRequestObserved: null,
      benignProbeInjected: null,
      benignRequestObserved: null,
      benignDetectionObserved: null,
      errors: [],
      artifact: null,
    })),
    linkProtection: [],
    permissionAndDataMinimization: {
      manifestArtifact: null,
      privacyDisclosureArtifact: null,
      requiredPermissions: [],
      optionalPermissions: [],
      requiredHostPermissions: [],
      optionalHostPermissions: [],
      permissionReviews: [],
      capture: {
        extensionPagesCovered: false,
        serviceWorkerCovered: false,
        contentPagesCovered: false,
        complete: false,
        artifact: null,
        outbound: [],
      },
    },
    localEvidenceAndReporting: {
      perMessageVisible: { observed: false, artifact: null },
      retainedLocalHistory: { observed: false, artifact: null },
      inspectableLocalRecord: { observed: false, artifact: null },
    },
  };
}

function verifiedPackageSignature() {
  return {
    verified: true,
    algorithm: 'rsa-pkcs1-sha256',
    publicKeySha256: 'e'.repeat(64),
  };
}

function artifactRef(name) {
  return {
    path: `benchmarks/email-tracker-blockers/results/artifacts/test/${name}.json`,
    sha256: 'a'.repeat(64),
  };
}
