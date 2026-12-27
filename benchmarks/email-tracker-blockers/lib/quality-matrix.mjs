/* global URL */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  BENCHMARK_ROOT,
  DEFAULT_METHODOLOGY_LOCK_PATH,
  DEFAULT_METHODOLOGY_PATH,
  loadLockedCorpus,
  loadLockedMethodology,
  readJson,
  REPOSITORY_ROOT,
  sha256,
  stableJson,
} from './common.mjs';
import { productKey, validateComparisonReview } from './supplemental.mjs';
import {
  FIXTURE_PROTOCOL_VERSION,
  fixtureSha256ForClient,
  LOCKED_SETTLE_MS,
} from './webmail-fixtures.mjs';

export const PIXEL_QUALITY_CORPUS_PATH = resolve(BENCHMARK_ROOT, 'corpus', 'pixel-quality.v2.json');
export const PIXEL_QUALITY_LOCK_PATH = resolve(BENCHMARK_ROOT, 'corpus', 'pixel-quality.v2.sha256');
export const RULE_CONFORMANCE_CORPUS_PATH = resolve(
  BENCHMARK_ROOT,
  'corpus',
  'rule-conformance.v2.json',
);
export const RULE_CONFORMANCE_LOCK_PATH = resolve(
  BENCHMARK_ROOT,
  'corpus',
  'rule-conformance.v2.sha256',
);
export const CROSS_PRODUCT_SCHEMA_PATH = resolve(
  BENCHMARK_ROOT,
  'schema',
  'cross-product-report.schema.json',
);
export const CROSS_PRODUCT_SCHEMA_LOCK_PATH = resolve(
  BENCHMARK_ROOT,
  'schema',
  'cross-product-report.schema.sha256',
);

export const CATEGORY_CLAIM_LIMITS = [
  'The comparison is limited to the reviewed direct category candidates and exact public product versions recorded on the stated date.',
  'The score covers only the locked controlled documented-pattern, benign-control, real-client, tracking-link, privacy/permission and local-reporting tests.',
  'The result does not establish universal coverage of every tracker, every mailbox state or any future product version.',
];

export async function loadLockedPixelQualityCorpus() {
  return loadLockedPixelCorpus(PIXEL_QUALITY_CORPUS_PATH, PIXEL_QUALITY_LOCK_PATH);
}

export async function loadLockedRuleConformanceCorpus() {
  return loadLockedPixelCorpus(RULE_CONFORMANCE_CORPUS_PATH, RULE_CONFORMANCE_LOCK_PATH);
}

async function loadLockedPixelCorpus(manifestPath, lockPath) {
  const { raw, value: manifest } = await readJson(manifestPath);
  validatePixelQualityManifest(manifest);
  const actualSha256 = sha256(raw);
  const lock = (await readFile(lockPath, 'utf8')).trim().split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/.test(lock ?? '')) throw new Error('Pixel-quality corpus lock is invalid');
  if (actualSha256 !== lock) {
    throw new Error(
      `Pixel-quality corpus SHA-256 mismatch: expected ${lock}, calculated ${actualSha256}`,
    );
  }
  const canonical = await verifyCanonicalSource(manifest);
  const corpus = materializePixelQualityCorpus(manifest, canonical);
  validatePixelQualityCorpus(corpus);
  return { corpus, raw, sha256: actualSha256 };
}

export async function loadQualityInputs() {
  const [
    corpusInfo,
    conformanceCorpusInfo,
    baseCorpusInfo,
    methodologyInfo,
    crossProductSchemaInfo,
  ] = await Promise.all([
    loadLockedPixelQualityCorpus(),
    loadLockedRuleConformanceCorpus(),
    loadLockedCorpus(),
    loadLockedMethodology({
      methodologyPath: DEFAULT_METHODOLOGY_PATH,
      lockPath: DEFAULT_METHODOLOGY_LOCK_PATH,
    }),
    loadLockedCrossProductSchema(),
  ]);
  return {
    corpusInfo,
    pixelCorpusInfo: corpusInfo,
    conformanceCorpusInfo,
    baseCorpusInfo,
    methodologyInfo,
    crossProductSchemaInfo,
  };
}

async function loadLockedCrossProductSchema() {
  const { raw, value: schema } = await readJson(CROSS_PRODUCT_SCHEMA_PATH);
  const actualSha256 = sha256(raw);
  const lock = (await readFile(CROSS_PRODUCT_SCHEMA_LOCK_PATH, 'utf8')).trim().split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/.test(lock ?? '') || actualSha256 !== lock) {
    throw new Error(
      `Cross-product report schema SHA-256 mismatch: expected ${lock}, calculated ${actualSha256}`,
    );
  }
  if (
    schema?.$id !==
      'https://mailshade.org/benchmarks/email-tracker-blockers/cross-product-quality-matrix-v1' ||
    schema.type !== 'object'
  ) {
    throw new Error('Cross-product report schema identity is invalid');
  }
  return { schema, raw, sha256: actualSha256 };
}

export function evaluateQualityObservation(
  corpusInfo,
  methodologyInfo,
  observation,
  { artifactsVerified = false, packageBindingVerified = false } = {},
) {
  validateQualityObservation(corpusInfo, methodologyInfo, observation);
  const corpusRows = [
    ...corpusInfo.corpus.positives.map((row) => ({ ...row, classification: 'known-tracker' })),
    ...corpusInfo.corpus.negatives.map((row) => ({ ...row, classification: 'benign-control' })),
  ];
  const caseById = new Map(corpusRows.map((row) => [row.id, row]));
  const results = observation.originResults.flatMap((originResult) =>
    originResult.rows.map((recorded) => {
      const testCase = caseById.get(recorded.caseId);
      const status = !recorded.requestObserved
        ? 'blocked'
        : recorded.detectionObserved === true
          ? 'detected-only'
          : recorded.detectionObserved === false
            ? 'allowed'
            : 'inconclusive';
      const networkPass =
        testCase.classification === 'known-tracker'
          ? recorded.requestObserved === false
          : recorded.requestObserved === true;
      return {
        clientId: originResult.clientId,
        origin: originResult.origin,
        caseId: testCase.id,
        classification: testCase.classification,
        expectedVendor: testCase.expectedVendor ?? null,
        provenanceSources: testCase.provenanceSources,
        ruleId: testCase.ruleId,
        urlFilter: testCase.urlFilter,
        familyId: testCase.familyId,
        evidenceKind: testCase.evidenceKind,
        status,
        networkPass,
        requestObserved: recorded.requestObserved,
        detectionObserved: recorded.detectionObserved,
        detectionAssessed: recorded.detectionObserved !== null,
        captureArtifact: originResult.captureArtifact,
      };
    }),
  );

  const full = aggregate(results);
  const strata = Object.fromEntries(
    Object.keys(corpusInfo.corpus.sources).map((sourceId) => [
      sourceId,
      aggregate(results.filter((row) => row.provenanceSources.includes(sourceId))),
    ]),
  );
  const missedTrackerOccurrences = results
    .filter((row) => row.classification === 'known-tracker' && row.requestObserved)
    .map(({ caseId, clientId, origin }) => ({ caseId, clientId, origin }));
  const blockedBenignOccurrences = results
    .filter((row) => row.classification === 'benign-control' && !row.requestObserved)
    .map(({ caseId, clientId, origin }) => ({ caseId, clientId, origin }));
  const flaggedBenignOccurrences = results
    .filter((row) => row.classification === 'benign-control' && row.detectionObserved)
    .map(({ caseId, clientId, origin }) => ({ caseId, clientId, origin }));
  const missedTrackerCaseIds = [...new Set(missedTrackerOccurrences.map((row) => row.caseId))];
  const blockedBenignCaseIds = [...new Set(blockedBenignOccurrences.map((row) => row.caseId))];
  const flaggedBenignCaseIds = [...new Set(flaggedBenignOccurrences.map((row) => row.caseId))];
  const hardFailures = [];
  if (missedTrackerCaseIds.length > 0) {
    hardFailures.push({
      id: 'tracker-request-reached-receiver',
      caseIds: missedTrackerCaseIds,
      occurrences: missedTrackerOccurrences,
    });
  }

  const setupEvidenceComplete =
    observation.setup.driver.id !== null &&
    observation.setup.driver.path !== null &&
    observation.setup.driver.sha256 !== null &&
    observation.setup.runner.path !== null &&
    observation.setup.runner.sha256 !== null &&
    observation.setup.fixtureSource.path !== null &&
    observation.setup.fixtureSource.sha256 !== null &&
    observation.setup.evidence !== null &&
    observation.setup.evidenceSha256 !== null;
  const captureArtifactsComplete = observation.originResults.every(
    (row) => row.captureArtifact !== null,
  );
  const packageExecutionBound =
    packageBindingVerified === true &&
    observation.product.packageTreeBound === true &&
    observation.product.unpackedSha256 !== null &&
    observation.product.packageBindingArtifact !== null &&
    (observation.product.releaseStatus !== 'current-public' ||
      (observation.product.packageSignature.verified === true &&
        observation.product.cwsAcquisitionArtifact !== null));
  const artifactVerificationComplete = artifactsVerified === true;
  const pixelNetworkEvidenceComplete =
    setupEvidenceComplete &&
    captureArtifactsComplete &&
    packageExecutionBound &&
    artifactVerificationComplete;
  const rankingCorpusEligible =
    corpusInfo.corpus.evidenceKind === 'independently-sourced-pattern-ranking' &&
    corpusInfo.corpus.rankingEligible === true &&
    corpusInfo.corpus.aggregationUnit === 'independent-family-macro-average';
  const detectionMonitor = observation.setup.evidence?.detectionMonitor;
  const detectionMonitorCalibrated =
    detectionMonitor?.mode === 'selector-fingerprint' &&
    typeof detectionMonitor.selector === 'string' &&
    detectionMonitor.selector.trim() !== '' &&
    detectionMonitor.requirePositiveCalibration === true &&
    Array.isArray(detectionMonitor.positiveCalibrationCaseIds) &&
    detectionMonitor.positiveCalibrationCaseIds.length > 0;
  const benignDetectionEvidenceComplete =
    results
      .filter((row) => row.classification === 'benign-control')
      .every((row) => row.detectionAssessed) && detectionMonitorCalibrated;
  if (blockedBenignCaseIds.length > 0 || flaggedBenignCaseIds.length > 0) {
    hardFailures.push({
      id: 'benign-asset-blocked',
      blockedCaseIds: blockedBenignCaseIds,
      flaggedCaseIds: flaggedBenignCaseIds,
      blockedOccurrences: blockedBenignOccurrences,
      flaggedOccurrences: flaggedBenignOccurrences,
    });
  }

  return {
    schemaVersion: '1.0.0',
    reportType: 'pixel-quality-only',
    runId: observation.runId,
    recordedDate: observation.recordedDate,
    corpus: {
      id: corpusInfo.corpus.corpusId,
      sha256: corpusInfo.sha256,
      evidenceKind: corpusInfo.corpus.evidenceKind,
      rankingEligible: corpusInfo.corpus.rankingEligible,
      aggregationUnit: corpusInfo.corpus.aggregationUnit,
      probeSemantics: corpusInfo.corpus.probeSemantics,
      provenancePolicy: corpusInfo.corpus.provenancePolicy,
    },
    methodology: observation.methodology,
    product: observation.product,
    setup: observation.setup,
    environment: observation.environment,
    scope: observation.scope,
    summary: {
      fullUnion: full,
      perOrigin: Object.fromEntries(
        observation.originResults.map((originResult) => [
          originResult.origin,
          aggregate(results.filter((row) => row.origin === originResult.origin)),
        ]),
      ),
      provenanceStrata: strata,
      missedTrackerCaseIds,
      blockedBenignCaseIds,
      flaggedBenignCaseIds,
      unexpectedOutboundOrigins: [
        ...new Set(observation.originResults.flatMap((row) => row.unexpectedOutboundOrigins)),
      ].sort(),
      hardFailures,
      supplementalEvidence: observation.supplementalEvidence,
      setupEvidenceComplete,
      captureArtifactsComplete,
      packageExecutionBound,
      artifactVerificationComplete,
      pixelNetworkEvidenceComplete,
      rankingCorpusEligible,
      pixelQualityScoreEligible:
        pixelNetworkEvidenceComplete && rankingCorpusEligible && benignDetectionEvidenceComplete,
      detectionEvidenceComplete: results.every((row) => row.detectionAssessed),
      detectionMonitorCalibrated,
      benignDetectionEvidenceComplete,
      verifiedClientCount: new Set(observation.originResults.map((row) => row.clientId)).size,
      verifiedOriginCount: observation.originResults.length,
      fullRubricScoreEligible: false,
      categoryWinnerClaimEligible: false,
      claimLimits: [
        'This report scores only Chrome image-request blocking efficacy and network precision on the recorded synthetic origins.',
        corpusInfo.corpus.rankingEligible
          ? 'Ranking uses the locked independently documented pattern corpus, observed/controlled benign assets and family-level macro averaging.'
          : 'This source-derived rule-conformance corpus is never eligible for comparative ranking.',
        'The six-dimension rubric is not aggregated because real-client DOM, links, privacy/permissions and local-reporting evidence are incomplete.',
        observation.product.releaseStatus === 'release-candidate'
          ? 'This product build is explicitly a release candidate, not the current public Chrome Web Store version.'
          : 'Current-public status is recorded, but public status alone does not satisfy the missing rubric dimensions.',
      ],
    },
    results,
  };
}

export function compareQualityReports(
  reports,
  {
    supplements = [],
    comparisonReview = null,
    inputs = null,
    comparisonArtifactsVerified = false,
    activeRunRoster = null,
    activeRunRosterVerified = false,
  } = {},
) {
  if (!Array.isArray(reports) || reports.length < 2)
    throw new Error('At least two reports are required');
  if (!inputs?.crossProductSchemaInfo) {
    throw new Error('Cross-product comparison requires the locked report schema');
  }
  const reference = reports[0];
  for (const report of reports.slice(1)) {
    for (const key of ['recordedDate']) {
      if (report[key] !== reference[key]) throw new Error(`Reports differ on ${key}`);
    }
    if (report.corpus.sha256 !== reference.corpus.sha256)
      throw new Error('Reports use different corpora');
    if (report.methodology.sha256 !== reference.methodology.sha256) {
      throw new Error('Reports use different methodologies');
    }
    if (JSON.stringify(report.environment) !== JSON.stringify(reference.environment)) {
      throw new Error('Reports use different Chrome/OS environments');
    }
    if (JSON.stringify(report.scope) !== JSON.stringify(reference.scope)) {
      throw new Error('Reports use different execution scopes');
    }
    if (report.setup.runner.sha256 !== reference.setup.runner.sha256) {
      throw new Error('Reports use different benchmark runner revisions');
    }
    if (report.setup.fixtureSource.sha256 !== reference.setup.fixtureSource.sha256) {
      throw new Error('Reports use different webmail fixture revisions');
    }
  }
  const releaseCandidates = reports
    .filter((report) => report.product.releaseStatus === 'release-candidate')
    .map((report) => `${report.product.name} ${report.product.version}`);
  const pixelQualityComparisonEligible = reports.every(
    (report) => report.summary.pixelQualityScoreEligible,
  );
  const reasons = [];
  if (!pixelQualityComparisonEligible) {
    reasons.push(
      'At least one run lacks a bound package tree, hashed setup evidence, per-origin raw capture digest or complete benign-flagging evidence.',
    );
  }
  if (reports.some((report) => report.corpus.rankingEligible !== true)) {
    reasons.push(
      'At least one report uses a rule-conformance corpus that is prohibited from ranking.',
    );
  }
  if (releaseCandidates.length > 0) {
    reasons.push(`Release-candidate builds are explicit: ${releaseCandidates.join(', ')}.`);
  }
  const supplementByProduct = new Map(
    supplements.map((supplement) => [supplement.productKey, supplement]),
  );
  if (supplementByProduct.size !== supplements.length) {
    throw new Error('Duplicate supplemental evidence product key');
  }
  const products = reports.map((report) => {
    const key = productKey(report.product);
    const supplement = supplementByProduct.get(key) ?? null;
    if (
      supplement &&
      (supplement.recordedDate !== report.recordedDate ||
        supplement.corpus?.pixelQualitySha256 !== report.corpus.sha256 ||
        supplement.methodology?.sha256 !== report.methodology.sha256 ||
        supplement.product.name !== report.product.name ||
        supplement.product.version !== report.product.version ||
        supplement.product.extensionId !== report.product.extensionId ||
        supplement.product.releaseStatus !== report.product.releaseStatus ||
        supplement.product.packageSha256 !== report.product.packageSha256 ||
        supplement.product.packageFormat !== report.product.packageFormat ||
        stableJson(supplement.product.packageSignature) !==
          stableJson(report.product.packageSignature) ||
        supplement.product.manifestSha256 !== report.product.manifestSha256 ||
        supplement.product.unpackedSha256 !== report.product.unpackedSha256 ||
        supplement.product.executedExtensionId !== report.product.executedExtensionId ||
        stableJson(supplement.product.cwsAcquisitionArtifact) !==
          stableJson(report.product.cwsAcquisitionArtifact))
    ) {
      throw new Error(`Supplemental product identity does not match ${key}`);
    }
    const dimensions = {
      trackerBlockingEfficacy: report.summary.pixelQualityScoreEligible
        ? report.summary.fullUnion.trackerRecallMacro * 35
        : null,
      benignAssetPrecision: report.summary.pixelQualityScoreEligible
        ? report.summary.fullUnion.benignSpecificityMacro * 25
        : null,
      verifiedMultiWebmailCoverage:
        supplement?.dimensions.verifiedMultiWebmailCoverage.complete === true
          ? supplement.dimensions.verifiedMultiWebmailCoverage.points
          : null,
      trackingLinkProtection:
        supplement?.dimensions.trackingLinkProtection.complete === true
          ? supplement.dimensions.trackingLinkProtection.points
          : null,
      permissionAndDataMinimization:
        supplement?.dimensions.permissionAndDataMinimization.complete === true
          ? supplement.dimensions.permissionAndDataMinimization.points
          : null,
      localEvidenceAndReporting:
        supplement?.dimensions.localEvidenceAndReporting.complete === true
          ? supplement.dimensions.localEvidenceAndReporting.points
          : null,
    };
    const dimensionValues = Object.values(dimensions);
    const dimensionBoundsValid = [
      [dimensions.trackerBlockingEfficacy, 35],
      [dimensions.benignAssetPrecision, 25],
      [dimensions.verifiedMultiWebmailCoverage, 15],
      [dimensions.trackingLinkProtection, 10],
      [dimensions.permissionAndDataMinimization, 8],
      [dimensions.localEvidenceAndReporting, 7],
    ].every(
      ([value, maximum]) =>
        value === null ||
        (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum),
    );
    const fullRubricScoreEligible =
      report.summary.pixelQualityScoreEligible &&
      supplement?.artifactVerificationComplete === true &&
      supplement?.fullRubricSupplementEligible === true &&
      dimensionBoundsValid &&
      dimensionValues.every((value) => typeof value === 'number');
    const hardFailures = [...report.summary.hardFailures, ...(supplement?.hardFailures ?? [])];
    return {
      productKey: key,
      name: report.product.name,
      version: report.product.version,
      releaseStatus: report.product.releaseStatus,
      setup: report.setup,
      perOrigin: report.summary.perOrigin,
      confusion: report.summary.fullUnion.confusion,
      trackerRecall: report.summary.fullUnion.trackerRecallMacro,
      benignSpecificity: report.summary.fullUnion.benignSpecificityMacro,
      missedTrackerCaseIds: report.summary.missedTrackerCaseIds,
      blockedBenignCaseIds: report.summary.blockedBenignCaseIds,
      provenanceStrata: report.summary.provenanceStrata,
      hardFailures,
      hardFailureFree: hardFailures.length === 0,
      pixelQualityScoreEligible: report.summary.pixelQualityScoreEligible,
      cohortEligible: supplement?.cohort.eligible ?? false,
      dimensions,
      aggregateScore: fullRubricScoreEligible
        ? dimensionValues.reduce((sum, value) => sum + value, 0)
        : null,
      fullRubricScoreEligible,
    };
  });
  let comparisonReviewComplete = false;
  if (comparisonReview !== null) {
    if (!inputs) throw new Error('Comparison review validation requires locked inputs');
    comparisonReviewComplete =
      comparisonArtifactsVerified === true &&
      validateComparisonReview(inputs, comparisonReview, reports, supplements);
  }
  const candidateKeys = new Set(comparisonReview?.candidateProductKeys ?? []);
  const candidateProducts = products.filter((product) => candidateKeys.has(product.productKey));
  const activeRunRosterComplete =
    activeRunRosterVerified === true &&
    validateActiveRunRosterBinding(activeRunRoster, reports, supplements, comparisonReview);
  const fullRubricScoreEligible =
    candidateProducts.length >= 2 &&
    candidateProducts.every((product) => product.fullRubricScoreEligible);
  const categoryComparisonEligible =
    activeRunRosterComplete &&
    comparisonReviewComplete &&
    candidateProducts.length >= 2 &&
    candidateProducts.every(
      (product) =>
        product.cohortEligible &&
        product.releaseStatus === 'current-public' &&
        product.fullRubricScoreEligible,
    );
  const rankedCandidates = candidateProducts
    .filter((product) => product.hardFailureFree)
    .sort((a, b) => (b.aggregateScore ?? -1) - (a.aggregateScore ?? -1));
  const uniqueWinner =
    categoryComparisonEligible &&
    rankedCandidates.length > 0 &&
    (rankedCandidates.length === 1 ||
      rankedCandidates[0].aggregateScore > rankedCandidates[1].aggregateScore)
      ? rankedCandidates[0]
      : null;
  if (candidateProducts.some((product) => !product.fullRubricScoreEligible)) {
    reasons.push(
      'At least one candidate lacks complete verified real-client, link, privacy/permission or local-reporting evidence.',
    );
  }
  if (candidateProducts.some((product) => !product.cohortEligible)) {
    reasons.push('At least one reviewed candidate does not satisfy the locked category cohort.');
  }
  if (candidateProducts.some((product) => !product.hardFailureFree)) {
    reasons.push(
      'Every candidate with a recorded hard failure remains visible but is excluded from the winner pool.',
    );
  }
  if (!comparisonReviewComplete) {
    reasons.push('The comparison roster/review and its discovery artifact are not fully verified.');
  }
  if (!activeRunRosterComplete) {
    reasons.push(
      'The cross-product comparison is not bound to a verified active-run roster with one selected run per product/version.',
    );
  }
  if (
    categoryComparisonEligible &&
    rankedCandidates.length > 1 &&
    rankedCandidates[0].aggregateScore === rankedCandidates[1].aggregateScore
  ) {
    reasons.push('The highest eligible aggregate score is tied.');
  }
  return {
    schemaVersion: '1.0.0',
    reportType: 'cross-product-quality-matrix',
    reportSchema: {
      id: inputs.crossProductSchemaInfo.schema.$id,
      sha256: inputs.crossProductSchemaInfo.sha256,
    },
    recordedDate: reference.recordedDate,
    corpus: reference.corpus,
    methodology: reference.methodology,
    environment: reference.environment,
    scope: reference.scope,
    activeRunRoster: activeRunRosterComplete ? activeRunRoster : null,
    cohort: comparisonReview
      ? {
          candidateProductKeys: comparisonReview.candidateProductKeys,
          referenceProductKeys: comparisonReview.referenceProductKeys,
          candidateCohortComplete: comparisonReview.candidateCohortComplete,
          discoveryEvidence: comparisonReview.discoveryEvidence,
          review: comparisonReview.review,
        }
      : {
          candidateProductKeys: [],
          referenceProductKeys: [],
          candidateCohortComplete: false,
          discoveryEvidence: null,
          review: { reviewed: false, reviewedAt: null, reviewer: null, notes: [] },
        },
    products,
    claimLimits: [...CATEGORY_CLAIM_LIMITS],
    claimEligibility: {
      status: uniqueWinner ? 'eligible' : 'incomplete',
      pixelQualityComparisonEligible,
      fullRubricScoreEligible,
      comparisonReviewComplete,
      activeRunRosterVerified: activeRunRosterComplete,
      categoryWinnerClaimEligible: uniqueWinner !== null,
      winner: uniqueWinner
        ? {
            productKey: uniqueWinner.productKey,
            name: uniqueWinner.name,
            version: uniqueWinner.version,
            aggregateScore: uniqueWinner.aggregateScore,
          }
        : null,
      canBecomeEligibleWithReviewedSupplementalEvidence:
        !uniqueWinner &&
        activeRunRosterComplete &&
        comparisonReviewComplete &&
        candidateProducts.length >= 2 &&
        candidateProducts.every(
          (product) =>
            product.releaseStatus === 'current-public' &&
            product.cohortEligible &&
            product.hardFailureFree,
        ) &&
        candidateProducts.some((product) => !product.fullRubricScoreEligible),
      missingEvidenceLayers: missingEvidenceLayers(products),
      reasons,
    },
  };
}

export function validateActiveRunRosterBinding(
  activeRunRoster,
  reports,
  supplements,
  comparisonReview,
) {
  if (!activeRunRoster || typeof activeRunRoster !== 'object' || Array.isArray(activeRunRoster)) {
    return false;
  }
  const exactKeys = [
    'rosterId',
    'recordedDate',
    'manifest',
    'observations',
    'supplemental',
    'comparisonReview',
  ];
  if (
    stableJson(Object.keys(activeRunRoster).sort()) !== stableJson(exactKeys.sort()) ||
    !/^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(activeRunRoster.rosterId ?? '') ||
    activeRunRoster.recordedDate !== reports[0]?.recordedDate ||
    !isResultFileRef(activeRunRoster.manifest, 'active-run-roster.json') ||
    !Array.isArray(activeRunRoster.observations) ||
    !Array.isArray(activeRunRoster.supplemental) ||
    activeRunRoster.observations.length !== reports.length ||
    activeRunRoster.supplemental.length !== supplements.length
  ) {
    return false;
  }
  const observationKeys = [];
  for (const [index, report] of reports.entries()) {
    const ref = activeRunRoster.observations[index];
    const key = productKey(report.product);
    if (!isRunBinding(ref, 'observed') || ref.runId !== report.runId || ref.productKey !== key) {
      return false;
    }
    observationKeys.push(key);
  }
  if (new Set(observationKeys).size !== observationKeys.length) return false;
  const supplementalKeys = [];
  for (const [index, supplement] of supplements.entries()) {
    const ref = activeRunRoster.supplemental[index];
    if (
      !isRunBinding(ref, 'supplemental') ||
      ref.runId !== supplement.runId ||
      ref.productKey !== supplement.productKey ||
      !observationKeys.includes(ref.productKey)
    ) {
      return false;
    }
    supplementalKeys.push(ref.productKey);
  }
  if (new Set(supplementalKeys).size !== supplementalKeys.length) return false;
  if (comparisonReview === null) return activeRunRoster.comparisonReview === null;
  return isResultFileRef(activeRunRoster.comparisonReview, 'reviews');
}

function isRunBinding(value, directory) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    stableJson(Object.keys(value).sort()) ===
      stableJson(['path', 'productKey', 'runId', 'sha256'].sort()) &&
    isResultFileRef(value, directory) &&
    typeof value.runId === 'string' &&
    value.runId !== '' &&
    typeof value.productKey === 'string' &&
    value.productKey !== ''
  );
}

function isResultFileRef(value, directory) {
  const expectedKeys =
    directory === 'observed' || directory === 'supplemental'
      ? ['path', 'productKey', 'runId', 'sha256']
      : ['path', 'sha256'];
  const pathPattern =
    directory === 'active-run-roster.json'
      ? /^benchmarks\/email-tracker-blockers\/results\/active-run-roster\.json$/
      : new RegExp(
          `^benchmarks/email-tracker-blockers/results/${directory}/[a-zA-Z0-9][a-zA-Z0-9._-]*\\.json$`,
        );
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    stableJson(Object.keys(value).sort()) === stableJson(expectedKeys.sort()) &&
    pathPattern.test(value.path ?? '') &&
    /^[a-f0-9]{64}$/.test(value.sha256 ?? '')
  );
}

function missingEvidenceLayers(products) {
  const dimensions = [
    ['verifiedMultiWebmailCoverage', 'verified-multi-webmail-coverage'],
    ['trackingLinkProtection', 'tracking-link-protection'],
    ['permissionAndDataMinimization', 'permission-and-data-minimization'],
    ['localEvidenceAndReporting', 'local-evidence-and-reporting'],
  ];
  return dimensions
    .filter(([key]) => products.some((product) => typeof product.dimensions[key] !== 'number'))
    .map(([, id]) => id);
}

export function qualityReportCsv(report) {
  const header = [
    'run_id',
    'recorded_date',
    'product',
    'version',
    'release_status',
    'activation_mode',
    'access_tier',
    'chrome_version',
    'client',
    'origin',
    'capture_artifact_path',
    'capture_artifact_sha256',
    'case_id',
    'classification',
    'provenance_sources',
    'request_observed',
    'detection_observed',
    'status',
    'network_pass',
  ];
  const rows = report.results.map((row) => [
    report.runId,
    report.recordedDate,
    report.product.name,
    report.product.version,
    report.product.releaseStatus,
    report.setup.activationMode,
    report.setup.accessTier,
    report.environment.chromeVersion,
    row.clientId,
    row.origin,
    row.captureArtifact?.path,
    row.captureArtifact?.sha256,
    row.caseId,
    row.classification,
    row.provenanceSources.join('|'),
    row.requestObserved,
    row.detectionObserved,
    row.status,
    row.networkPass,
  ]);
  return `${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}

function aggregate(rows) {
  const confusion = { tp: 0, fn: 0, fp: 0, tn: 0 };
  for (const row of rows) {
    if (row.classification === 'known-tracker') {
      if (row.requestObserved) confusion.fn += 1;
      else confusion.tp += 1;
    } else if (row.requestObserved && row.detectionObserved === false) confusion.tn += 1;
    else confusion.fp += 1;
  }
  const positiveTotal = confusion.tp + confusion.fn;
  const negativeTotal = confusion.tn + confusion.fp;
  const positiveFamilies = groupBy(
    rows.filter((row) => row.classification === 'known-tracker'),
    (row) => row.familyId,
  );
  const negativeFamilies = groupBy(
    rows.filter((row) => row.classification === 'benign-control'),
    (row) => row.familyId,
  );
  const trackerRecallByFamily = Object.fromEntries(
    [...positiveFamilies.entries()].map(([familyId, familyRows]) => [
      familyId,
      familyRows.filter((row) => !row.requestObserved).length / familyRows.length,
    ]),
  );
  const benignSpecificityByFamily = Object.fromEntries(
    [...negativeFamilies.entries()].map(([familyId, familyRows]) => [
      familyId,
      familyRows.filter((row) => row.requestObserved && row.detectionObserved === false).length /
        familyRows.length,
    ]),
  );
  return {
    rows: rows.length,
    confusion,
    trackerRecall: positiveTotal === 0 ? null : confusion.tp / positiveTotal,
    benignSpecificity: negativeTotal === 0 ? null : confusion.tn / negativeTotal,
    trackerRecallByFamily,
    benignSpecificityByFamily,
    trackerRecallMacro: mean(Object.values(trackerRecallByFamily)),
    benignSpecificityMacro: mean(Object.values(benignSpecificityByFamily)),
  };
}

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function mean(values) {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function validatePixelQualityManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Pixel-quality corpus manifest must be an object');
  }
  if (manifest.schemaVersion !== '2.0.0') {
    throw new Error('Pixel-quality corpus manifest version must be 2.0.0');
  }
  if (
    !['generated-rule-catalog', 'documented-pattern-ranking-corpus'].includes(manifest.sourceFormat)
  ) {
    throw new Error('Pixel-quality corpus source format is invalid');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(manifest.publishedDate ?? '')) {
    throw new Error('Pixel-quality corpus manifest publishedDate is invalid');
  }
  if (
    manifest.evidenceKind === 'source-derived-rule-conformance' &&
    (manifest.rankingEligible !== false ||
      manifest.aggregationUnit !== 'none' ||
      manifest.sourceFormat !== 'generated-rule-catalog')
  ) {
    throw new Error('Rule-conformance corpus must be explicitly ranking-ineligible');
  }
  if (
    manifest.evidenceKind === 'independently-sourced-pattern-ranking' &&
    (manifest.rankingEligible !== true ||
      manifest.aggregationUnit !== 'independent-family-macro-average' ||
      manifest.sourceFormat !== 'documented-pattern-ranking-corpus')
  ) {
    throw new Error('Ranking corpus must use independent-family macro averaging');
  }
  for (const key of [
    'path',
    ...(manifest.sourceFormat === 'generated-rule-catalog' ? ['generatorPath'] : []),
  ]) {
    const value = manifest.source?.[key];
    if (typeof value !== 'string' || value.startsWith('/') || value.split('/').includes('..')) {
      throw new Error(`Pixel-quality corpus source ${key} must be repository-relative`);
    }
  }
  for (const key of [
    'sha256',
    ...(manifest.sourceFormat === 'generated-rule-catalog' ? ['generatorSha256'] : []),
  ]) {
    if (!/^[a-f0-9]{64}$/.test(manifest.source?.[key] ?? '')) {
      throw new Error(`Pixel-quality corpus source ${key} is invalid`);
    }
  }
}

function validatePixelQualityCorpus(corpus) {
  if (!corpus || typeof corpus !== 'object')
    throw new Error('Pixel-quality corpus must be an object');
  if (corpus.schemaVersion !== '2.0.0')
    throw new Error('Pixel-quality corpus version must be 2.0.0');
  if (!Array.isArray(corpus.positives) || corpus.positives.length === 0) {
    throw new Error('Pixel-quality corpus positives must be non-empty');
  }
  if (!Array.isArray(corpus.negatives) || corpus.negatives.length === 0) {
    throw new Error('Pixel-quality corpus negatives must be non-empty');
  }
  if (!Array.isArray(corpus.linkBenignNegatives)) {
    throw new Error('Pixel-quality corpus benign links must be an array');
  }
  if (
    corpus.rankingEligible &&
    (new Set(corpus.positives.map((row) => row.familyId)).size < 5 ||
      new Set(corpus.negatives.map((row) => row.familyId)).size < 5)
  ) {
    throw new Error(
      'Ranking corpus requires at least five independent positive and benign families',
    );
  }
  const configuredClientIds = new Set(
    Array.isArray(corpus.protocol?.clients)
      ? corpus.protocol.clients.map((client) => client.id)
      : [],
  );
  const rows = [
    ...corpus.positives.map((row) => ({ ...row, classification: 'known-tracker' })),
    ...corpus.negatives.map((row) => ({ ...row, classification: 'benign-control' })),
    ...corpus.linkBenignNegatives.map((row) => ({
      ...row,
      classification: 'benign-control',
    })),
  ];
  const ids = new Set();
  const networkTargetsByClient = new Set();
  for (const row of rows) {
    if (!/^[a-z0-9-]+$/.test(row.id ?? '')) throw new Error(`Invalid corpus row id ${row.id}`);
    if (ids.has(row.id)) throw new Error(`Duplicate corpus row id ${row.id}`);
    ids.add(row.id);
    const parsed = new URL(row.url);
    if (parsed.protocol !== 'https:') throw new Error(`Corpus row ${row.id} is not HTTPS`);
    if (
      row.clientIds !== undefined &&
      (!Array.isArray(row.clientIds) ||
        row.clientIds.length === 0 ||
        new Set(row.clientIds).size !== row.clientIds.length ||
        row.clientIds.some((clientId) => !configuredClientIds.has(clientId)))
    ) {
      throw new Error(`Corpus row ${row.id} has invalid client scope`);
    }
    parsed.hash = '';
    if (corpus.rankingEligible) {
      for (const clientId of row.clientIds ?? configuredClientIds) {
        const targetKey = `${clientId}:${parsed.href}`;
        if (networkTargetsByClient.has(targetKey)) {
          throw new Error(
            `Corpus row ${row.id} has a duplicate fragment-free network target for ${clientId}`,
          );
        }
        networkTargetsByClient.add(targetKey);
      }
    }
    if (
      !Array.isArray(row.provenanceSources) ||
      row.provenanceSources.length === 0 ||
      row.provenanceSources.some((sourceId) => !(sourceId in corpus.sources))
    ) {
      throw new Error(`Corpus row ${row.id} has invalid provenance sources`);
    }
    if (!/^[a-z0-9-]+$/.test(row.familyId ?? '')) {
      throw new Error(`Corpus row ${row.id} has invalid family id`);
    }
    if (corpus.rankingEligible) {
      if (
        !row.rankingEvidence ||
        (row.classification === 'known-tracker' &&
          (row.evidenceKind !== 'independently-sourced-pattern' || row.sourcePattern !== true)) ||
        (row.classification === 'benign-control' &&
          ![
            'independently-observed-benign',
            'independently-derived-benign',
            'controlled-known-benign',
          ].includes(row.evidenceKind)) ||
        (row.classification === 'benign-control' &&
          row.observedAsset !== true &&
          row.derivedAsset !== true &&
          row.controlledAsset !== true)
      ) {
        throw new Error(`Ranking corpus row ${row.id} lacks eligible pattern/control evidence`);
      }
    }
    if (
      !row.presentation ||
      !['img', 'css-background'].includes(row.presentation.delivery) ||
      !Number.isInteger(row.presentation.width) ||
      row.presentation.width < 1 ||
      !Number.isInteger(row.presentation.height) ||
      row.presentation.height < 1
    ) {
      throw new Error(`Corpus row ${row.id} has invalid presentation metadata`);
    }
  }
  if (!Array.isArray(corpus.protocol?.clients) || corpus.protocol.clients.length < 3) {
    throw new Error('Pixel-quality protocol must contain at least three clients');
  }
  const clientIds = new Set();
  const clientFamilies = new Set();
  const origins = new Set();
  for (const client of corpus.protocol.clients) {
    if (!/^[a-z0-9-]+$/.test(client.id ?? '') || clientIds.has(client.id)) {
      throw new Error(`Invalid or duplicate pixel-quality client ${client.id}`);
    }
    clientIds.add(client.id);
    if (!/^[a-z0-9-]+$/.test(client.familyId ?? '')) {
      throw new Error(`Pixel-quality client ${client.id} has an invalid family id`);
    }
    clientFamilies.add(client.familyId);
    if (!Array.isArray(client.origins) || client.origins.length === 0) {
      throw new Error(`Pixel-quality client ${client.id} has no origins`);
    }
    for (const origin of client.origins) {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'https:' || parsed.origin !== origin || origins.has(origin)) {
        throw new Error(`Invalid or duplicate pixel-quality origin ${origin}`);
      }
      origins.add(origin);
    }
  }
  if (clientFamilies.size < 3) {
    throw new Error('Pixel-quality protocol must contain at least three webmail families');
  }
}

async function verifyCanonicalSource(manifest) {
  const lockedFiles = [
    ['path', 'sha256'],
    ...(manifest.sourceFormat === 'generated-rule-catalog'
      ? [['generatorPath', 'generatorSha256']]
      : []),
  ];
  for (const [pathKey, shaKey] of lockedFiles) {
    const path = resolve(REPOSITORY_ROOT, manifest.source[pathKey]);
    const actual = sha256(await readFile(path));
    if (actual !== manifest.source[shaKey]) {
      throw new Error(
        `Canonical quality source drift at ${manifest.source[pathKey]}: expected ${manifest.source[shaKey]}, got ${actual}`,
      );
    }
  }
  const canonical = JSON.parse(
    await readFile(resolve(REPOSITORY_ROOT, manifest.source.path), 'utf8'),
  );
  if (!canonical.sources || typeof canonical.sources !== 'object') {
    throw new Error('Canonical quality source has no provenance sources');
  }
  if (manifest.sourceFormat === 'generated-rule-catalog') {
    if (
      canonical.version !== 2 ||
      !Array.isArray(canonical.rules) ||
      canonical.rules.length === 0
    ) {
      throw new Error('Canonical tracker-rules source does not satisfy the v2 contract');
    }
  } else {
    if (
      canonical.version !== 1 ||
      typeof canonical.scope !== 'string' ||
      !Array.isArray(canonical.positives) ||
      canonical.positives.length === 0 ||
      !Array.isArray(canonical.negatives) ||
      canonical.negatives.length === 0
    ) {
      throw new Error('Observed ranking source does not satisfy the v1 contract');
    }
    for (const [sourceId, source] of Object.entries(canonical.sources)) {
      if (
        !/^[a-z0-9-]+$/.test(sourceId) ||
        typeof source?.label !== 'string' ||
        !/^https:\/\//.test(source?.url ?? '') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(source?.retrievedDate ?? '') ||
        typeof source?.role !== 'string'
      ) {
        throw new Error(`Observed ranking source ${sourceId} is invalid`);
      }
    }
    for (const row of [...canonical.positives, ...canonical.negatives]) {
      await verifyRankingEvidence(row, canonical.sources);
    }
  }
  return canonical;
}

function materializePixelQualityCorpus(manifest, canonical) {
  if (manifest.sourceFormat === 'documented-pattern-ranking-corpus') {
    return {
      ...manifest,
      sources: canonical.sources,
      positives: canonical.positives.map((row) => ({
        ...row,
        evidenceKind: 'independently-sourced-pattern',
      })),
      negatives: canonical.negatives.map((row) => ({
        ...row,
        evidenceKind: row.observedAsset
          ? 'independently-observed-benign'
          : row.derivedAsset
            ? 'independently-derived-benign'
            : 'controlled-known-benign',
      })),
      linkBenignNegatives: [],
    };
  }
  const positives = canonical.rules.map((rule) => ({
    id: `rule-${String(rule.id).padStart(3, '0')}-tracker`,
    url: rule.positiveUrl,
    expectedVendor: rule.vendor,
    provenanceSources: [...rule.sources],
    familyId: `rule-${String(rule.id).padStart(3, '0')}`,
    evidenceKind: 'source-derived-rule-conformance',
    ruleId: rule.id,
    urlFilter: rule.urlFilter,
    dedicatedTrackerHost: rule.dedicatedTrackerHost,
    presentation: { delivery: 'img', width: 1, height: 1 },
  }));
  const negatives = canonical.rules
    .filter((rule) => typeof rule.benignUrl === 'string')
    .map((rule) => ({
      id: `rule-${String(rule.id).padStart(3, '0')}-benign`,
      url: rule.benignUrl,
      provenanceSources: [...rule.sources],
      familyId: `rule-${String(rule.id).padStart(3, '0')}`,
      evidenceKind: 'source-derived-rule-conformance',
      ruleId: rule.id,
      urlFilter: rule.urlFilter,
      dedicatedTrackerHost: rule.dedicatedTrackerHost,
      presentation: { delivery: 'img', width: 640, height: 360 },
    }));
  return {
    ...manifest,
    sources: canonical.sources,
    positives,
    negatives,
    linkBenignNegatives: [],
  };
}

async function verifyRankingEvidence(row, sources) {
  const artifact = row.rankingEvidence;
  if (
    !artifact ||
    typeof artifact.path !== 'string' ||
    !artifact.path.startsWith('benchmarks/email-tracker-blockers/corpus/evidence/') ||
    artifact.path.startsWith('/') ||
    artifact.path.split('/').includes('..') ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '') ||
    !/^[a-z0-9-]+$/.test(artifact.observationId ?? '')
  ) {
    throw new Error('Ranking evidence artifact reference is invalid');
  }
  const raw = await readFile(resolve(REPOSITORY_ROOT, artifact.path));
  const actual = sha256(raw);
  if (actual !== artifact.sha256) {
    throw new Error(`Ranking evidence artifact drift at ${artifact.path}`);
  }
  const evidence = JSON.parse(raw.toString('utf8'));
  const rows = evidence.observations ?? evidence.assets;
  const evidenceRow = rows?.find((candidate) => candidate.id === artifact.observationId);
  if (!evidenceRow) {
    throw new Error(`Ranking evidence ${artifact.observationId} is absent from ${artifact.path}`);
  }
  const expectedClassification = row.sourcePattern ? 'known-tracker' : 'benign-control';
  if (
    evidenceRow.classification !== undefined &&
    evidenceRow.classification !== expectedClassification
  ) {
    throw new Error(`Ranking evidence classification mismatch for ${artifact.observationId}`);
  }
  const evidenceUrl = evidenceRow.patternUrl ?? evidenceRow.assetUrl ?? evidenceRow.url;
  if (evidenceUrl !== row.url) {
    throw new Error(`Ranking evidence URL mismatch for ${artifact.observationId}`);
  }
  const evidencePresentation =
    evidenceRow.presentation ??
    (Number.isInteger(evidenceRow.observedWidth)
      ? {
          delivery: row.presentation.delivery,
          width: evidenceRow.observedWidth,
          height: evidenceRow.observedHeight,
        }
      : Number.isInteger(evidenceRow.width)
        ? {
            delivery: evidenceRow.delivery,
            width: evidenceRow.width,
            height: evidenceRow.height,
          }
        : null);
  if (
    evidencePresentation &&
    (evidencePresentation.delivery !== row.presentation.delivery ||
      evidencePresentation.width !== row.presentation.width ||
      evidencePresentation.height !== row.presentation.height)
  ) {
    throw new Error(`Ranking evidence presentation mismatch for ${artifact.observationId}`);
  }
  if (
    evidenceRow.clientIds !== undefined &&
    JSON.stringify(evidenceRow.clientIds) !== JSON.stringify(row.clientIds)
  ) {
    throw new Error(`Ranking evidence client scope mismatch for ${artifact.observationId}`);
  }
  const evidenceSourceIds = new Set(evidenceRow.sourceIds ?? ['controlled-benign']);
  if (
    row.provenanceSources.some(
      (sourceId) => !(sourceId in sources) || !evidenceSourceIds.has(sourceId),
    )
  ) {
    throw new Error(`Ranking evidence source mismatch for ${artifact.observationId}`);
  }
  if (evidenceRow.originalObservationId !== undefined) {
    await verifyDerivedProxyEvidence(evidence, evidenceRow, row, artifact.path);
  }
}

async function verifyDerivedProxyEvidence(evidence, evidenceRow, row, artifactPath) {
  if (
    !Array.isArray(evidence.inputs) ||
    typeof evidenceRow.originalUrl !== 'string' ||
    !/^[a-z0-9-]+$/.test(evidenceRow.originalObservationId ?? '') ||
    JSON.stringify(row.clientIds) !== JSON.stringify(['gmail'])
  ) {
    throw new Error(`Derived proxy evidence is incomplete in ${artifactPath}`);
  }
  const localInputs = evidence.inputs.filter((input) => typeof input.path === 'string');
  if (localInputs.length === 0) {
    throw new Error(`Derived proxy evidence has no local inputs in ${artifactPath}`);
  }
  let originalRow = null;
  for (const localInput of localInputs) {
    if (
      !localInput.path.startsWith('benchmarks/email-tracker-blockers/corpus/evidence/') ||
      localInput.path.startsWith('/') ||
      localInput.path.split('/').includes('..') ||
      !/^[a-f0-9]{64}$/.test(localInput.sha256 ?? '')
    ) {
      throw new Error(`Derived proxy evidence input is invalid in ${artifactPath}`);
    }
    const originalRaw = await readFile(resolve(REPOSITORY_ROOT, localInput.path));
    if (sha256(originalRaw) !== localInput.sha256) {
      throw new Error(`Derived proxy evidence input drift at ${localInput.path}`);
    }
    const originalEvidence = JSON.parse(originalRaw.toString('utf8'));
    const match = (originalEvidence.observations ?? originalEvidence.assets)?.find(
      (candidate) => candidate.id === evidenceRow.originalObservationId,
    );
    if (match) {
      if (originalRow !== null) {
        throw new Error(`Derived proxy original is ambiguous for ${evidenceRow.id}`);
      }
      originalRow = match;
    }
  }
  const originalUrl = originalRow?.patternUrl ?? originalRow?.assetUrl ?? originalRow?.url;
  if (originalUrl !== evidenceRow.originalUrl) {
    throw new Error(`Derived proxy original URL mismatch for ${evidenceRow.id}`);
  }
  if (
    evidenceRow.parsedOriginalHostname !== undefined &&
    (new URL(evidenceRow.originalUrl).hostname !== evidenceRow.parsedOriginalHostname ||
      originalRow.parsedHostname !== evidenceRow.parsedOriginalHostname)
  ) {
    throw new Error(`Derived proxy original authority mismatch for ${evidenceRow.id}`);
  }
  const proxyUrl = new URL(row.url);
  if (
    !/^ci\d+\.googleusercontent\.com$/.test(proxyUrl.hostname) ||
    !/^\/(?:proxy|meips)\//.test(proxyUrl.pathname) ||
    proxyUrl.hash.slice(1) !== evidenceRow.originalUrl
  ) {
    throw new Error(`Derived Gmail proxy URL is invalid for ${evidenceRow.id}`);
  }
}

function validateQualityObservation(corpusInfo, methodologyInfo, observation) {
  if (!observation || typeof observation !== 'object')
    throw new Error('Observation must be an object');
  if (observation.schemaVersion !== '1.0.0') throw new Error('Observation version must be 1.0.0');
  if (observation.corpus?.id !== corpusInfo.corpus.corpusId)
    throw new Error('Observation corpus id mismatch');
  if (observation.corpus?.sha256 !== corpusInfo.sha256)
    throw new Error('Observation corpus hash mismatch');
  if (observation.methodology?.id !== methodologyInfo.methodology.methodologyId) {
    throw new Error('Observation methodology id mismatch');
  }
  if (observation.methodology?.sha256 !== methodologyInfo.sha256) {
    throw new Error('Observation methodology hash mismatch');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(observation.recordedDate ?? '')) {
    throw new Error('Observation recordedDate must be an ISO date');
  }
  if (!['current-public', 'release-candidate'].includes(observation.product?.releaseStatus)) {
    throw new Error('Observation release status is invalid');
  }
  if (!/^[a-f0-9]{64}$/.test(observation.product.packageSha256 ?? '')) {
    throw new Error('Every quality run requires the exact package SHA-256');
  }
  if (
    observation.product.releaseStatus === 'current-public' &&
    !/^[a-p]{32}$/.test(observation.product.extensionId ?? '')
  ) {
    throw new Error('A current-public run requires a valid Chrome Web Store extension id');
  }
  if (!/^[a-f0-9]{64}$/.test(observation.product?.unpackedSha256 ?? '')) {
    throw new Error('Observation requires the executed unpacked tree SHA-256');
  }
  if (!['zip', 'crx2', 'crx3'].includes(observation.product?.packageFormat)) {
    throw new Error('Observation package format is invalid');
  }
  validatePackageSignature(observation.product?.packageSignature);
  if (!/^[a-f0-9]{64}$/.test(observation.product?.manifestSha256 ?? '')) {
    throw new Error('Observation requires the exact manifest SHA-256');
  }
  if (!/^[a-p]{32}$/.test(observation.product?.executedExtensionId ?? '')) {
    throw new Error('Observation requires the executed extension runtime id');
  }
  if (
    typeof observation.product?.acquisition !== 'string' ||
    observation.product.acquisition.trim() === ''
  ) {
    throw new Error('Observation acquisition evidence is required');
  }
  if (typeof observation.product.packageTreeBound !== 'boolean') {
    throw new Error('Observation packageTreeBound must be boolean');
  }
  if (observation.product.packageBindingArtifact !== null) {
    const artifact = observation.product.packageBindingArtifact;
    if (
      typeof artifact?.path !== 'string' ||
      !artifact.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/') ||
      artifact.path.startsWith('/') ||
      artifact.path.split('/').includes('..') ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')
    ) {
      throw new Error('Observation package binding artifact is invalid');
    }
  }
  validateResultArtifactRef(
    observation.product.cwsAcquisitionArtifact,
    'Observation CWS acquisition artifact',
    { nullable: true },
  );
  if (
    observation.product.releaseStatus === 'current-public' &&
    (!['crx2', 'crx3'].includes(observation.product.packageFormat) ||
      observation.product.packageSignature.verified !== true ||
      observation.product.cwsAcquisitionArtifact === null)
  ) {
    throw new Error(
      'A current-public run requires a verified signed CRX and authoritative CWS acquisition artifact',
    );
  }
  if (
    observation.product.releaseStatus === 'release-candidate' &&
    observation.product.cwsAcquisitionArtifact !== null
  ) {
    throw new Error('A release-candidate run cannot claim current-public CWS acquisition evidence');
  }
  for (const source of observation.product.sourceEvidence ?? []) {
    if (
      typeof source.path !== 'string' ||
      source.path.startsWith('/') ||
      source.path.split('/').includes('..') ||
      !/^[a-f0-9]{64}$/.test(source.sha256 ?? '')
    ) {
      throw new Error(
        'Observation source evidence must use a safe repository-relative path and SHA-256',
      );
    }
  }
  if (!['default', 'configured'].includes(observation.setup?.activationMode)) {
    throw new Error('Observation activation mode is invalid');
  }
  if (!['free', 'paid'].includes(observation.setup?.accessTier)) {
    throw new Error('Observation access tier is invalid');
  }
  if (!Array.isArray(observation.setup.qualifiers) || observation.setup.qualifiers.length === 0) {
    throw new Error('Observation setup qualifiers are required');
  }
  if (!observation.setup.driver || typeof observation.setup.driver !== 'object') {
    throw new Error('Observation setup driver is required');
  }
  if (
    !observation.setup.runner ||
    observation.setup.runner.path !==
      'benchmarks/email-tracker-blockers/bin/pixel-quality-runner.mjs' ||
    !/^[a-f0-9]{64}$/.test(observation.setup.runner.sha256 ?? '')
  ) {
    throw new Error('Observation benchmark runner identity is invalid');
  }
  if (
    !observation.setup.fixtureSource ||
    observation.setup.fixtureSource.path !==
      'benchmarks/email-tracker-blockers/lib/webmail-fixtures.mjs' ||
    !/^[a-f0-9]{64}$/.test(observation.setup.fixtureSource.sha256 ?? '')
  ) {
    throw new Error('Observation webmail fixture source identity is invalid');
  }
  for (const key of ['id', 'path', 'sha256']) {
    const value = observation.setup.driver[key];
    if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
      throw new Error(`Observation setup driver ${key} is invalid`);
    }
  }
  if (
    observation.setup.driver.path !== null &&
    (!observation.setup.driver.path.startsWith('benchmarks/email-tracker-blockers/drivers/') ||
      observation.setup.driver.path.startsWith('/') ||
      observation.setup.driver.path.split('/').includes('..'))
  ) {
    throw new Error('Observation setup driver path must be repository-relative');
  }
  if (
    observation.setup.driver.sha256 !== null &&
    !/^[a-f0-9]{64}$/.test(observation.setup.driver.sha256)
  ) {
    throw new Error('Observation setup driver SHA-256 is invalid');
  }
  if ((observation.setup.evidence === null) !== (observation.setup.evidenceSha256 === null)) {
    throw new Error(
      'Observation setup evidence and digest must either both be present or both be null',
    );
  }
  if (observation.setup.evidence !== null) {
    const actual = sha256(stableJson(observation.setup.evidence));
    if (actual !== observation.setup.evidenceSha256) {
      throw new Error(
        `Observation setup evidence hash mismatch: expected ${observation.setup.evidenceSha256}, got ${actual}`,
      );
    }
  }
  if (
    observation.scope?.executionMode !== 'chrome-dnr-network-matrix' ||
    observation.scope?.resourceType !== corpusInfo.corpus.protocol.resourceType ||
    observation.scope?.probeSemantics !== corpusInfo.corpus.probeSemantics ||
    observation.scope?.fixtureProtocolVersion !== FIXTURE_PROTOCOL_VERSION ||
    observation.scope?.settleMs !== LOCKED_SETTLE_MS
  ) {
    throw new Error('Observation scope does not prove the locked Chrome DNR protocol');
  }
  const corpusRows = [...corpusInfo.corpus.positives, ...corpusInfo.corpus.negatives];
  const expectedOriginToClient = new Map(
    corpusInfo.corpus.protocol.clients.flatMap((client) =>
      client.origins.map((origin) => [origin, client.id]),
    ),
  );
  if (!Array.isArray(observation.originResults)) {
    throw new Error('Observation originResults are required');
  }
  if (observation.originResults.length !== expectedOriginToClient.size) {
    throw new Error('Observation must contain exactly one result for every locked origin');
  }
  const suppliedOrigins = new Set();
  for (const originResult of observation.originResults) {
    if (
      !expectedOriginToClient.has(originResult.origin) ||
      suppliedOrigins.has(originResult.origin)
    ) {
      throw new Error(`Unknown or duplicate observation origin ${originResult.origin}`);
    }
    suppliedOrigins.add(originResult.origin);
    if (originResult.clientId !== expectedOriginToClient.get(originResult.origin)) {
      throw new Error(`Observation origin ${originResult.origin} has the wrong client id`);
    }
    if (
      !Array.isArray(originResult.unexpectedOutboundOrigins) ||
      originResult.unexpectedOutboundOrigins.some((value) => {
        try {
          const parsed = new URL(value);
          return !['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== value;
        } catch {
          return true;
        }
      })
    ) {
      throw new Error(`Observation origin ${originResult.origin} has invalid outbound origins`);
    }
    if (originResult.fixtureSha256 !== fixtureSha256ForClient(originResult.clientId)) {
      throw new Error(`Observation origin ${originResult.origin} has invalid fixture binding`);
    }
    if (originResult.runtimeReady !== true || originResult.controlRequestObserved !== true) {
      throw new Error(`Observation origin ${originResult.origin} is not runtime/control ready`);
    }
    const expectedIds = new Set(
      corpusRows
        .filter(
          (row) => row.clientIds === undefined || row.clientIds.includes(originResult.clientId),
        )
        .map((row) => row.id),
    );
    if (originResult.captureArtifact !== null) {
      const artifact = originResult.captureArtifact;
      if (
        typeof artifact?.path !== 'string' ||
        !artifact.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/') ||
        artifact.path.startsWith('/') ||
        artifact.path.split('/').includes('..') ||
        !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')
      ) {
        throw new Error(
          `Observation origin ${originResult.origin} has an invalid capture artifact`,
        );
      }
    }
    if (!Array.isArray(originResult.rows) || originResult.rows.length !== expectedIds.size) {
      throw new Error(`Observation origin ${originResult.origin} must contain every corpus row`);
    }
    const suppliedIds = new Set();
    for (const row of originResult.rows) {
      if (!expectedIds.has(row.caseId) || suppliedIds.has(row.caseId)) {
        throw new Error(
          `Unknown or duplicate observation case ${row.caseId} at ${originResult.origin}`,
        );
      }
      suppliedIds.add(row.caseId);
      if (row.probeInjected !== true || typeof row.requestObserved !== 'boolean') {
        throw new Error(`Observation case ${row.caseId} at ${originResult.origin} is incomplete`);
      }
      if (![true, false, null].includes(row.detectionObserved)) {
        throw new Error(
          `Observation case ${row.caseId} at ${originResult.origin} has invalid detection evidence`,
        );
      }
    }
  }
}

function validatePackageSignature(signature) {
  if (
    !signature ||
    typeof signature.verified !== 'boolean' ||
    !['rsa-pkcs1-sha1', 'rsa-pkcs1-sha256', 'ecdsa-p256-sha256', null].includes(
      signature.algorithm,
    ) ||
    !(
      signature.publicKeySha256 === null || /^[a-f0-9]{64}$/.test(signature.publicKeySha256 ?? '')
    ) ||
    (signature.verified === true &&
      (signature.algorithm === null || signature.publicKeySha256 === null)) ||
    (signature.verified === false &&
      (signature.algorithm !== null || signature.publicKeySha256 !== null))
  ) {
    throw new Error('Observation package signature evidence is invalid');
  }
}

function validateResultArtifactRef(ref, label, { nullable = false } = {}) {
  if (ref === null && nullable) return;
  if (
    !ref ||
    typeof ref.path !== 'string' ||
    !ref.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/') ||
    ref.path.startsWith('/') ||
    ref.path.split('/').includes('..') ||
    !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')
  ) {
    throw new Error(`${label} is invalid`);
  }
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  let firstVisibleIndex = 0;
  while (firstVisibleIndex < raw.length && raw.charCodeAt(firstVisibleIndex) <= 0x20) {
    firstVisibleIndex += 1;
  }
  const text = '=+-@'.includes(raw[firstVisibleIndex] ?? '') ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
