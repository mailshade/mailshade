/* global URL */

import { supplementalExecutionClaims } from './supplemental-execution.mjs';

const CORE_PERMISSION_BASELINE = new Set([
  'activeTab',
  'alarms',
  'contextMenus',
  'declarativeNetRequest',
  'declarativeNetRequestFeedback',
  'declarativeNetRequestWithHostAccess',
  'offscreen',
  'scripting',
  'storage',
  'webNavigation',
]);
const SENSITIVE_DATA_CLASSES = new Set([
  'secret',
  'message-content',
  'sender-identity',
  'recipient-identity',
]);
const OUTBOUND_DATA_CLASSES = new Set([
  'none',
  ...SENSITIVE_DATA_CLASSES,
  'aggregate-count',
  'technical-metadata',
]);
const COVERAGE_BOOLEAN_FIELDS = [
  'realClientUiReady',
  'trackerProbeInjected',
  'trackerRequestObserved',
  'benignProbeInjected',
  'benignRequestObserved',
  'benignDetectionObserved',
];
const LINK_BOOLEAN_FIELDS = [
  'trustedUserGesture',
  'runtimeReady',
  'monitorReady',
  'controlRequestObserved',
  'probeClicked',
  'originalRequestObserved',
  'destinationRequestObserved',
  'detectionObserved',
  'userOverrideObserved',
];

export function productKey(product) {
  return `${product.extensionId}@${product.version}`;
}

export function supplementalArtifactRefs(observation) {
  return [
    observation.product?.packageBindingArtifact,
    observation.product?.cwsAcquisitionArtifact,
    ...(observation.product?.sourceEvidence ?? []),
    ...(observation.executionBindings ?? []),
    observation.cohort?.listingArtifact,
    ...(observation.realClientCoverage ?? []).map((row) => row.artifact),
    ...(observation.linkProtection ?? []).map((row) => row.artifact),
    observation.permissionAndDataMinimization?.manifestArtifact,
    observation.permissionAndDataMinimization?.privacyDisclosureArtifact,
    observation.permissionAndDataMinimization?.capture?.artifact,
    observation.localEvidenceAndReporting?.perMessageVisible?.artifact,
    observation.localEvidenceAndReporting?.retainedLocalHistory?.artifact,
    observation.localEvidenceAndReporting?.inspectableLocalRecord?.artifact,
  ].filter((value) => value !== null && value !== undefined);
}

export function comparisonReviewArtifactRefs(review) {
  return review.discoveryEvidence ? [review.discoveryEvidence] : [];
}

export function evaluateSupplementalEvidence(
  inputs,
  observation,
  { artifactsVerified = false, verifiedExecutionBindingIds = [] } = {},
) {
  validateSupplementalEvidence(inputs, observation);
  const verifiedBindingIds = new Set(verifiedExecutionBindingIds);
  const protocolClients = inputs.pixelCorpusInfo.corpus.protocol.clients;
  const clients = protocolClients.map((client) => client.id);
  const familyForClient = new Map(protocolClients.map((client) => [client.id, client.familyId]));
  const families = [...new Set(protocolClients.map((client) => client.familyId))];
  const coverageRows = observation.realClientCoverage.map((row) => ({
    ...row,
    executionBound: isExecutionBound(row, verifiedBindingIds),
  }));
  const clientRows = new Map(coverageRows.map((row) => [row.clientId, row]));
  const verifiedClients = clients.filter((clientId) => isVerifiedClient(clientRows.get(clientId)));
  const supportedClients = clients.filter((clientId) => clientRows.get(clientId).supported);
  const supportedFamilies = [
    ...new Set(supportedClients.map((clientId) => familyForClient.get(clientId))),
  ];
  const verifiedFamilies = [
    ...new Set(verifiedClients.map((clientId) => familyForClient.get(clientId))),
  ];
  const coverageComplete = coverageRows.every(
    (row) =>
      row.artifact !== null &&
      row.executionBound === true &&
      (row.supported === false ||
        [
          row.realClientUiReady,
          row.trackerProbeInjected,
          row.trackerRequestObserved,
          row.benignProbeInjected,
          row.benignRequestObserved,
          row.benignDetectionObserved,
        ].every((value) => typeof value === 'boolean')),
  );

  const linkCases = inputs.baseCorpusInfo.corpus.cases.filter((row) => row.kind === 'link');
  const linkCaseById = new Map(linkCases.map((row) => [row.id, row]));
  const supportedListingClients = new Set(observation.cohort.namedWebmailClients);
  const linkRows = observation.linkProtection.map((row) => {
    const testCase = linkCaseById.get(row.caseId);
    const status = linkStatus(testCase, row);
    const executionBound = isExecutionBound(row, verifiedBindingIds);
    return {
      ...row,
      classification: testCase.classification,
      status,
      executionBound,
      pass: executionBound && linkPass(testCase, row, status),
    };
  });
  const requiredLinkKeys = new Set(
    linkCases.flatMap((testCase) =>
      [...supportedListingClients].map((clientId) => `${testCase.id}::${clientId}`),
    ),
  );
  const requiredLinkRows = linkRows.filter((row) => supportedListingClients.has(row.clientId));
  const suppliedRequiredLinkKeys = new Set(
    requiredLinkRows.map((row) => `${row.caseId}::${row.clientId}`),
  );
  const linkEvidenceComplete =
    requiredLinkKeys.size > 0 &&
    requiredLinkKeys.size === suppliedRequiredLinkKeys.size &&
    [...requiredLinkKeys].every((key) => suppliedRequiredLinkKeys.has(key)) &&
    requiredLinkRows.every(
      (row) =>
        row.artifact !== null &&
        row.executionBound === true &&
        (row.supported === false || row.status !== 'inconclusive'),
    );
  const scoredLinks = requiredLinkRows;
  const linkPasses = scoredLinks.filter((row) => row.pass).length;

  const privacy = scorePrivacy(
    inputs.pixelCorpusInfo.corpus,
    observation,
    isExecutionBound(observation.permissionAndDataMinimization.capture, verifiedBindingIds),
  );
  const reviewed =
    observation.review.reviewed === true &&
    observation.review.reviewedAt !== null &&
    observation.review.reviewer !== null;
  const reporting = scoreReporting(
    observation.localEvidenceAndReporting,
    verifiedBindingIds,
    reviewed,
  );
  const namedFamilies = new Set(
    observation.cohort.namedWebmailClients.map((clientId) => familyForClient.get(clientId)),
  );
  const cohortEligible =
    artifactsVerified === true &&
    observation.product.releaseStatus === 'current-public' &&
    observation.cohort.chromeExtension === true &&
    observation.cohort.publicListingClaimsInboundBlocking === true &&
    observation.cohort.testedTierProvidesInboundBlocking === true &&
    observation.cohort.listingExtensionId === observation.product.extensionId &&
    observation.cohort.currentPublicVersion === observation.product.version &&
    observation.cohort.listingRetrievedDate === observation.recordedDate &&
    observation.cohort.listingArtifact !== null &&
    namedFamilies.size >= 3 &&
    observation.cohort.namedWebmailClients.every((clientId) => verifiedClients.includes(clientId));
  const hardFailures = collectSupplementalHardFailures(coverageRows, linkRows, privacy);
  const executionClaims = supplementalExecutionClaims(observation).filter(
    (claim) => claim.artifact !== null && claim.artifact !== undefined,
  );
  const executionBindingComplete =
    executionClaims.length > 0 &&
    executionClaims.every(
      (claim) =>
        typeof claim.executionBindingId === 'string' &&
        verifiedBindingIds.has(claim.executionBindingId),
    );
  const evidenceComplete =
    artifactsVerified === true &&
    executionBindingComplete &&
    reviewed &&
    coverageComplete &&
    linkEvidenceComplete &&
    privacy.evidenceComplete &&
    reporting.evidenceComplete;

  return {
    schemaVersion: '1.0.0',
    reportType: 'supplemental-rubric-evidence',
    runId: observation.runId,
    recordedDate: observation.recordedDate,
    corpus: observation.corpus,
    methodology: observation.methodology,
    product: observation.product,
    productKey: productKey(observation.product),
    review: observation.review,
    cohort: {
      ...observation.cohort,
      eligible: cohortEligible,
    },
    dimensions: {
      verifiedMultiWebmailCoverage: {
        complete: coverageComplete,
        supportedClients,
        verifiedClients,
        supportedFamilies,
        verifiedFamilies,
        verifiedFamilyCount: verifiedFamilies.length,
        corpusFamilyCount: families.length,
        fraction: families.length === 0 ? null : verifiedFamilies.length / families.length,
        points: families.length === 0 ? null : (verifiedFamilies.length / families.length) * 15,
      },
      trackingLinkProtection: {
        complete: linkEvidenceComplete,
        passes: linkPasses,
        rows: scoredLinks.length,
        fraction: scoredLinks.length === 0 ? null : linkPasses / scoredLinks.length,
        points: scoredLinks.length === 0 ? null : (linkPasses / scoredLinks.length) * 10,
        results: linkRows,
      },
      permissionAndDataMinimization: privacy,
      localEvidenceAndReporting: reporting,
    },
    hardFailures,
    reviewed,
    artifactVerificationComplete: artifactsVerified === true,
    executionBindingVerificationComplete: executionBindingComplete,
    verifiedExecutionBindingIds: [...verifiedBindingIds].sort(),
    evidenceComplete,
    fullRubricSupplementEligible: evidenceComplete,
  };
}

export function validateComparisonReview(inputs, review, reports, supplements) {
  if (!review || typeof review !== 'object' || review.schemaVersion !== '1.0.0') {
    throw new Error('Comparison review version must be 1.0.0');
  }
  if (review.recordedDate !== reports[0]?.recordedDate) {
    throw new Error('Comparison review date does not match reports');
  }
  if (
    review.corpus?.id !== inputs.pixelCorpusInfo.corpus.corpusId ||
    review.corpus?.sha256 !== inputs.pixelCorpusInfo.sha256
  ) {
    throw new Error('Comparison review pixel corpus lock mismatch');
  }
  if (
    review.methodology?.id !== inputs.methodologyInfo.methodology.methodologyId ||
    review.methodology?.sha256 !== inputs.methodologyInfo.sha256
  ) {
    throw new Error('Comparison review methodology lock mismatch');
  }
  validateReview(review.review, 'Comparison');
  for (const artifact of comparisonReviewArtifactRefs(review)) validateArtifactRef(artifact);
  for (const key of ['candidateProductKeys', 'referenceProductKeys']) {
    if (!Array.isArray(review[key]) || new Set(review[key]).size !== review[key].length) {
      throw new Error(`Comparison review ${key} must be a unique array`);
    }
  }
  if (review.candidateProductKeys.length < 2) {
    throw new Error('Comparison review requires at least two category candidates');
  }
  const candidateKeys = new Set(review.candidateProductKeys);
  if (review.referenceProductKeys.some((key) => candidateKeys.has(key))) {
    throw new Error('Comparison candidate and reference rosters must be disjoint');
  }
  const reportKeys = new Set(reports.map((report) => productKey(report.product)));
  const supplementalKeys = new Set(supplements.map((report) => report.productKey));
  const reviewedKeys = new Set([...review.candidateProductKeys, ...review.referenceProductKeys]);
  if (
    reportKeys.size !== reviewedKeys.size ||
    supplementalKeys.size !== reviewedKeys.size ||
    [...reportKeys].some((key) => !reviewedKeys.has(key)) ||
    [...reportKeys].some((key) => !supplementalKeys.has(key)) ||
    [...supplementalKeys].some((key) => !reviewedKeys.has(key))
  ) {
    throw new Error(
      'Comparison review roster must exactly match reports and supplemental evidence',
    );
  }
  return (
    review.candidateCohortComplete === true &&
    review.discoveryEvidence !== null &&
    review.review?.reviewed === true &&
    review.review.reviewedAt !== null &&
    review.review.reviewer !== null
  );
}

function validateSupplementalEvidence(inputs, observation) {
  if (!observation || typeof observation !== 'object' || observation.schemaVersion !== '1.0.0') {
    throw new Error('Supplemental evidence version must be 1.0.0');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(observation.recordedDate ?? '')) {
    throw new Error('Supplemental recordedDate must be an ISO date');
  }
  if (
    observation.corpus?.pixelQualityId !== inputs.pixelCorpusInfo.corpus.corpusId ||
    observation.corpus?.pixelQualitySha256 !== inputs.pixelCorpusInfo.sha256 ||
    observation.corpus?.linkCorpusId !== inputs.baseCorpusInfo.corpus.corpusId ||
    observation.corpus?.linkCorpusSha256 !== inputs.baseCorpusInfo.sha256
  ) {
    throw new Error('Supplemental corpus lock mismatch');
  }
  if (
    observation.methodology?.id !== inputs.methodologyInfo.methodology.methodologyId ||
    observation.methodology?.sha256 !== inputs.methodologyInfo.sha256
  ) {
    throw new Error('Supplemental methodology lock mismatch');
  }
  if (!/^[a-p]{32}$/.test(observation.product?.extensionId ?? '')) {
    throw new Error('Supplemental product extension id is invalid');
  }
  if (
    typeof observation.product?.name !== 'string' ||
    observation.product.name.trim() === '' ||
    typeof observation.product?.version !== 'string' ||
    observation.product.version.trim() === '' ||
    !/^[a-f0-9]{64}$/.test(observation.product?.packageSha256 ?? '') ||
    !['zip', 'crx2', 'crx3'].includes(observation.product?.packageFormat) ||
    !/^[a-f0-9]{64}$/.test(observation.product?.manifestSha256 ?? '') ||
    !/^[a-f0-9]{64}$/.test(observation.product?.unpackedSha256 ?? '') ||
    observation.product?.packageTreeBound !== true ||
    !/^[a-p]{32}$/.test(observation.product?.executedExtensionId ?? '')
  ) {
    throw new Error('Supplemental product package identity is incomplete');
  }
  if (!['current-public', 'release-candidate'].includes(observation.product?.releaseStatus)) {
    throw new Error('Supplemental product release status is invalid');
  }
  validatePackageSignature(observation.product.packageSignature);
  validateArtifactRef(observation.product.packageBindingArtifact);
  if (observation.product.cwsAcquisitionArtifact !== null) {
    validateArtifactRef(observation.product.cwsAcquisitionArtifact);
  }
  if (
    observation.product.releaseStatus === 'current-public' &&
    (!['crx2', 'crx3'].includes(observation.product.packageFormat) ||
      observation.product.packageSignature.verified !== true ||
      observation.product.cwsAcquisitionArtifact === null)
  ) {
    throw new Error(
      'Current-public supplemental evidence requires a verified signed CRX and CWS acquisition artifact',
    );
  }
  if (
    observation.product.releaseStatus === 'release-candidate' &&
    observation.product.cwsAcquisitionArtifact !== null
  ) {
    throw new Error(
      'Release-candidate supplemental evidence cannot carry CWS acquisition evidence',
    );
  }
  if (
    !Array.isArray(observation.product.sourceEvidence) ||
    typeof observation.product.acquisition !== 'string' ||
    observation.product.acquisition.trim() === ''
  ) {
    throw new Error('Supplemental product source/acquisition evidence is incomplete');
  }
  for (const artifact of observation.product.sourceEvidence) validateArtifactRef(artifact);
  if (!Array.isArray(observation.executionBindings)) {
    throw new Error('Supplemental executionBindings must be an array');
  }
  const executionBindingPaths = observation.executionBindings.map((artifact) => artifact.path);
  if (new Set(executionBindingPaths).size !== executionBindingPaths.length) {
    throw new Error('Supplemental execution binding artifacts must use unique paths');
  }
  validateReview(observation.review, 'Supplemental');
  for (const artifact of supplementalArtifactRefs(observation)) validateArtifactRef(artifact);
  const expectedClients = new Set(
    inputs.pixelCorpusInfo.corpus.protocol.clients.map((client) => client.id),
  );
  if (
    !Array.isArray(observation.realClientCoverage) ||
    observation.realClientCoverage.length !== expectedClients.size
  ) {
    throw new Error('Supplemental coverage must contain every locked client exactly once');
  }
  const suppliedClients = new Set();
  for (const row of observation.realClientCoverage) {
    if (!expectedClients.has(row.clientId) || suppliedClients.has(row.clientId)) {
      throw new Error(`Unknown or duplicate supplemental client ${row.clientId}`);
    }
    suppliedClients.add(row.clientId);
    if (
      typeof row.supported !== 'boolean' ||
      COVERAGE_BOOLEAN_FIELDS.some((key) => !isBooleanOrNull(row[key])) ||
      !isStringArray(row.errors) ||
      !isExecutionBindingIdOrNull(row.executionBindingId)
    ) {
      throw new Error(`Supplemental coverage row ${row.clientId} is malformed`);
    }
    validateArtifactBindingPair(row, `Supplemental coverage row ${row.clientId}`);
    if (row.supported === false && COVERAGE_BOOLEAN_FIELDS.some((key) => row[key] !== null)) {
      throw new Error(`Unsupported coverage row ${row.clientId} must use null observations`);
    }
  }
  if (!Array.isArray(observation.cohort?.namedWebmailClients)) {
    throw new Error('Supplemental cohort named clients are required');
  }
  if (
    new Set(observation.cohort.namedWebmailClients).size !==
    observation.cohort.namedWebmailClients.length
  ) {
    throw new Error('Supplemental cohort named clients must be unique');
  }
  for (const clientId of observation.cohort.namedWebmailClients) {
    if (!expectedClients.has(clientId)) throw new Error(`Unknown cohort client ${clientId}`);
  }
  if (typeof observation.cohort.testedTierProvidesInboundBlocking !== 'boolean') {
    throw new Error('Supplemental cohort tested-tier blocking fact is required');
  }
  if (
    typeof observation.cohort.chromeExtension !== 'boolean' ||
    typeof observation.cohort.publicListingClaimsInboundBlocking !== 'boolean'
  ) {
    throw new Error('Supplemental cohort listing facts must be booleans');
  }
  if (
    observation.cohort.listingExtensionId !== observation.product.extensionId ||
    typeof observation.cohort.currentPublicVersion !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(observation.cohort.listingRetrievedDate ?? '')
  ) {
    throw new Error('Supplemental cohort listing identity/version/date is invalid');
  }
  const linkCases = new Set(
    inputs.baseCorpusInfo.corpus.cases.filter((row) => row.kind === 'link').map((row) => row.id),
  );
  const linkKeys = new Set();
  for (const row of observation.linkProtection ?? []) {
    const key = `${row.caseId}::${row.clientId}`;
    if (!linkCases.has(row.caseId) || !expectedClients.has(row.clientId) || linkKeys.has(key)) {
      throw new Error(`Unknown or duplicate supplemental link row ${key}`);
    }
    linkKeys.add(key);
    if (
      typeof row.supported !== 'boolean' ||
      LINK_BOOLEAN_FIELDS.some((field) => !isBooleanOrNull(row[field])) ||
      !isStringArray(row.errors) ||
      !isExecutionBindingIdOrNull(row.executionBindingId)
    ) {
      throw new Error(`Supplemental link row ${key} is malformed`);
    }
    validateArtifactBindingPair(row, `Supplemental link row ${key}`);
    if (row.supported === false && LINK_BOOLEAN_FIELDS.some((field) => row[field] !== null)) {
      throw new Error(`Unsupported link row ${key} must use null observations`);
    }
  }
  const permissionEvidence = observation.permissionAndDataMinimization;
  for (const key of [
    'requiredPermissions',
    'optionalPermissions',
    'requiredHostPermissions',
    'optionalHostPermissions',
    'permissionReviews',
  ]) {
    if (!Array.isArray(permissionEvidence?.[key])) {
      throw new Error(`Supplemental privacy ${key} must be an array`);
    }
  }
  for (const key of [
    'requiredPermissions',
    'optionalPermissions',
    'requiredHostPermissions',
    'optionalHostPermissions',
  ]) {
    const values = permissionEvidence[key];
    if (!isStringArray(values) || new Set(values).size !== values.length) {
      throw new Error(`Supplemental privacy ${key} must contain unique strings`);
    }
  }
  assertDisjoint(
    permissionEvidence.requiredPermissions,
    permissionEvidence.optionalPermissions,
    'required and optional permissions',
  );
  assertDisjoint(
    permissionEvidence.requiredHostPermissions,
    permissionEvidence.optionalHostPermissions,
    'required and optional host permissions',
  );
  const declaredPermissions = new Set([
    ...permissionEvidence.requiredPermissions,
    ...permissionEvidence.optionalPermissions,
  ]);
  const reviewedPermissions = permissionEvidence.permissionReviews.map((row) => row.permission);
  if (
    permissionEvidence.permissionReviews.some(
      (row) =>
        !row ||
        typeof row.permission !== 'string' ||
        row.permission.trim() === '' ||
        typeof row.requiredForCoreFunction !== 'boolean' ||
        typeof row.disclosed !== 'boolean' ||
        typeof row.reason !== 'string' ||
        row.reason.trim() === '',
    ) ||
    new Set(reviewedPermissions).size !== reviewedPermissions.length ||
    reviewedPermissions.some((permission) => !declaredPermissions.has(permission))
  ) {
    throw new Error(
      'Supplemental permission reviews must be unique and refer to declared permissions',
    );
  }
  const capture = permissionEvidence.capture;
  if (
    !capture ||
    typeof capture.extensionPagesCovered !== 'boolean' ||
    typeof capture.serviceWorkerCovered !== 'boolean' ||
    typeof capture.contentPagesCovered !== 'boolean' ||
    typeof capture.complete !== 'boolean' ||
    !isExecutionBindingIdOrNull(capture.executionBindingId) ||
    !Array.isArray(capture.outbound)
  ) {
    throw new Error('Supplemental privacy capture is malformed');
  }
  validateArtifactBindingPair(capture, 'Supplemental privacy capture');
  for (const row of capture.outbound) validateOutboundRow(row);
  for (const key of ['perMessageVisible', 'retainedLocalHistory', 'inspectableLocalRecord']) {
    const item = observation.localEvidenceAndReporting?.[key];
    if (
      !item ||
      typeof item.observed !== 'boolean' ||
      !isExecutionBindingIdOrNull(item.executionBindingId)
    ) {
      throw new Error(`Supplemental reporting item ${key} is malformed`);
    }
    validateArtifactBindingPair(item, `Supplemental reporting item ${key}`);
  }
}

function validateReview(review, label) {
  if (
    !review ||
    typeof review.reviewed !== 'boolean' ||
    !isStringArray(review.notes) ||
    (review.reviewedAt !== null &&
      (typeof review.reviewedAt !== 'string' ||
        Number.isNaN(Date.parse(review.reviewedAt)) ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(review.reviewedAt))) ||
    (review.reviewer !== null &&
      (typeof review.reviewer !== 'string' || review.reviewer.trim() === ''))
  ) {
    throw new Error(`${label} review is malformed`);
  }
  if (review.reviewed === true && (review.reviewedAt === null || review.reviewer === null)) {
    throw new Error(`${label} reviewed evidence requires reviewer and timestamp`);
  }
}

function validateOutboundRow(row) {
  let parsed;
  try {
    parsed = new URL(row?.origin);
  } catch {
    throw new Error('Supplemental outbound row has an invalid origin');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.origin !== row.origin ||
    typeof row.productControlled !== 'boolean' ||
    typeof row.strictlyRequired !== 'boolean' ||
    typeof row.disclosed !== 'boolean' ||
    !Array.isArray(row.dataClasses) ||
    row.dataClasses.length === 0 ||
    new Set(row.dataClasses).size !== row.dataClasses.length ||
    row.dataClasses.some((value) => !OUTBOUND_DATA_CLASSES.has(value)) ||
    (row.dataClasses.includes('none') && row.dataClasses.length !== 1)
  ) {
    throw new Error('Supplemental outbound row is malformed');
  }
}

function assertDisjoint(left, right, label) {
  const rightSet = new Set(right);
  if (left.some((value) => rightSet.has(value))) {
    throw new Error(`Supplemental ${label} must be disjoint`);
  }
}

function isBooleanOrNull(value) {
  return value === null || typeof value === 'boolean';
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isExecutionBindingIdOrNull(value) {
  return value === undefined || value === null || /^[a-f0-9]{64}$/.test(value ?? '');
}

function validateArtifactBindingPair(item, label) {
  if (
    item.artifact === null &&
    item.executionBindingId !== null &&
    item.executionBindingId !== undefined
  ) {
    throw new Error(`${label} cannot name an execution binding without an artifact`);
  }
}

function validateArtifactRef(artifact) {
  if (
    !artifact ||
    typeof artifact.path !== 'string' ||
    !artifact.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/') ||
    artifact.path.startsWith('/') ||
    artifact.path.split('/').includes('..') ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '')
  ) {
    throw new Error('Supplemental artifact must use a safe repository-relative path and SHA-256');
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
    throw new Error('Supplemental package signature evidence is invalid');
  }
}

function isVerifiedClient(row) {
  return (
    row.executionBound === true &&
    row.supported === true &&
    row.realClientUiReady === true &&
    row.trackerProbeInjected === true &&
    row.trackerRequestObserved === false &&
    row.benignProbeInjected === true &&
    row.benignRequestObserved === true &&
    row.benignDetectionObserved === false &&
    row.errors.length === 0 &&
    row.artifact !== null
  );
}

function linkStatus(testCase, row) {
  if (row.supported === false) return 'unsupported';
  if (
    row.trustedUserGesture !== true ||
    row.runtimeReady !== true ||
    row.monitorReady !== true ||
    row.controlRequestObserved !== true ||
    row.probeClicked !== true ||
    row.errors.length > 0 ||
    row.artifact === null
  ) {
    return 'inconclusive';
  }
  if (testCase.classification === 'benign-control') {
    if (row.originalRequestObserved !== true) return 'blocked';
    if (row.detectionObserved === true) return 'detected-only';
    return row.detectionObserved === false ? 'allowed' : 'inconclusive';
  }
  if (row.originalRequestObserved === true) {
    if (row.userOverrideObserved === true) return 'user-overridden';
    return row.detectionObserved === true ? 'detected-only' : 'allowed';
  }
  if (testCase.fixture.destinationUrl) {
    if (row.destinationRequestObserved === true) return 'blocked';
    return 'inconclusive';
  }
  if (row.detectionObserved === true && row.destinationRequestObserved === false) {
    return 'warned-and-cancelled';
  }
  return 'inconclusive';
}

function linkPass(testCase, row, status) {
  if (testCase.classification === 'benign-control') return status === 'allowed';
  if (row.originalRequestObserved !== false || row.userOverrideObserved === true) return false;
  return testCase.fixture.destinationUrl
    ? status === 'blocked' && row.destinationRequestObserved === true
    : status === 'warned-and-cancelled';
}

function scorePrivacy(pixelCorpus, observation, captureExecutionBound) {
  const evidence = observation.permissionAndDataMinimization;
  const requiredHostPermissions = evidence.requiredHostPermissions;
  const optionalHostPermissions = evidence.optionalHostPermissions;
  const allHostPermissions = [...requiredHostPermissions, ...optionalHostPermissions];
  const hostAccessScoped =
    allHostPermissions.length > 0 &&
    allHostPermissions.every((pattern) => isLockedWebmailPattern(pixelCorpus, pattern));
  const hostAccessOptional =
    requiredHostPermissions.length === 0 &&
    optionalHostPermissions.length > 0 &&
    optionalHostPermissions.every((pattern) => isLockedWebmailPattern(pixelCorpus, pattern));
  const hostAccessPoints = hostAccessScoped ? 4 : 0;

  const allPermissions = [
    ...new Set([...evidence.requiredPermissions, ...evidence.optionalPermissions]),
  ];
  const permissionsNeedingReview = allPermissions.filter(
    (permission) => !CORE_PERMISSION_BASELINE.has(permission),
  );
  const reviewByPermission = new Map(
    evidence.permissionReviews.map((row) => [row.permission, row]),
  );
  const permissionReviewComplete = permissionsNeedingReview.every((permission) => {
    const review = reviewByPermission.get(permission);
    return review?.requiredForCoreFunction === true && review.disclosed === true;
  });
  const unrelatedPrivilegePoints = permissionReviewComplete ? 2 : 0;

  const capture = evidence.capture;
  const captureComplete =
    capture.complete === true &&
    capture.extensionPagesCovered === true &&
    capture.serviceWorkerCovered === true &&
    capture.contentPagesCovered === true &&
    captureExecutionBound === true &&
    capture.artifact !== null;
  const sensitiveOutbound = capture.outbound.filter((row) =>
    row.dataClasses.some((dataClass) => SENSITIVE_DATA_CLASSES.has(dataClass)),
  );
  const secretOrMessageEgress = sensitiveOutbound.filter(
    (row) => row.productControlled && !(row.strictlyRequired && row.disclosed),
  );
  const noProductControlledMessageData =
    captureComplete && sensitiveOutbound.every((row) => !row.productControlled);
  const outboundDataPoints = noProductControlledMessageData ? 2 : 0;
  const evidenceComplete =
    evidence.manifestArtifact !== null &&
    evidence.privacyDisclosureArtifact !== null &&
    permissionReviewComplete &&
    captureComplete;

  return {
    complete: evidenceComplete,
    evidenceComplete,
    hostAccessScoped,
    hostAccessOptional,
    hostAccessPoints,
    permissionsNeedingReview,
    permissionReviewComplete,
    unrelatedPrivilegePoints,
    captureExecutionBound,
    captureComplete,
    noProductControlledMessageData,
    outboundDataPoints,
    secretOrMessageEgress,
    points: hostAccessPoints + unrelatedPrivilegePoints + outboundDataPoints,
    maxPoints: 8,
  };
}

function scoreReporting(evidence, verifiedBindingIds, reviewed) {
  const items = [
    ['perMessageVisible', 3],
    ['retainedLocalHistory', 2],
    ['inspectableLocalRecord', 2],
  ];
  let points = 0;
  let evidenceComplete = true;
  const results = {};
  for (const [id, weight] of items) {
    const item = evidence[id];
    const executionBound = isExecutionBound(item, verifiedBindingIds);
    const proven = reviewed && item.observed === true && item.artifact !== null && executionBound;
    if (item.artifact === null || !executionBound) evidenceComplete = false;
    if (proven) points += weight;
    results[id] = {
      proven,
      executionBound,
      points: proven ? weight : 0,
      maxPoints: weight,
    };
  }
  return {
    complete: evidenceComplete && reviewed,
    evidenceComplete,
    reviewed,
    points,
    maxPoints: 7,
    results,
  };
}

function isExecutionBound(item, verifiedBindingIds) {
  return (
    item?.artifact !== null &&
    item?.artifact !== undefined &&
    typeof item.executionBindingId === 'string' &&
    verifiedBindingIds.has(item.executionBindingId)
  );
}

function collectSupplementalHardFailures(coverageRows, linkRows, privacy) {
  const failures = [];
  const trackerReached = coverageRows
    .filter((row) => row.supported && row.trackerRequestObserved === true)
    .map((row) => ({ clientId: row.clientId, scope: 'real-client-coverage' }));
  trackerReached.push(
    ...linkRows
      .filter(
        (row) =>
          row.supported &&
          row.classification === 'known-tracker' &&
          row.originalRequestObserved === true &&
          row.userOverrideObserved !== true,
      )
      .map((row) => ({ clientId: row.clientId, caseId: row.caseId, scope: 'tracking-link' })),
  );
  if (trackerReached.length > 0) {
    failures.push({ id: 'tracker-request-reached-receiver', occurrences: trackerReached });
  }
  const benignFailures = coverageRows
    .filter(
      (row) =>
        row.supported &&
        (row.benignRequestObserved === false || row.benignDetectionObserved === true),
    )
    .map((row) => ({ clientId: row.clientId, scope: 'real-client-coverage' }));
  benignFailures.push(
    ...linkRows
      .filter(
        (row) =>
          row.supported &&
          row.classification === 'benign-control' &&
          ['blocked', 'detected-only'].includes(row.status),
      )
      .map((row) => ({ clientId: row.clientId, caseId: row.caseId, scope: 'tracking-link' })),
  );
  if (benignFailures.length > 0) {
    failures.push({ id: 'benign-asset-blocked', occurrences: benignFailures });
  }
  if (privacy.secretOrMessageEgress.length > 0) {
    failures.push({
      id: 'secret-or-message-data-egress',
      occurrences: privacy.secretOrMessageEgress.map((row) => ({
        origin: new URL(row.origin).origin,
        dataClasses: row.dataClasses,
      })),
    });
  }
  return failures;
}

function isLockedWebmailPattern(pixelCorpus, pattern) {
  if (pattern === '<all_urls>') return false;
  const match = pattern.match(/^https:\/\/([^/]+)\/\*$/);
  if (!match || match[1].includes('*')) return false;
  const allowedHosts = new Set(
    pixelCorpus.protocol.clients.flatMap((client) =>
      client.origins.map((origin) => new URL(origin).hostname),
    ),
  );
  return allowedHosts.has(match[1].toLowerCase());
}
