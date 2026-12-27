/* global URL */
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BENCHMARK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPOSITORY_ROOT = resolve(BENCHMARK_ROOT, '..', '..');
export const DEFAULT_CORPUS_PATH = resolve(BENCHMARK_ROOT, 'corpus', 'corpus.v1.json');
export const DEFAULT_CORPUS_LOCK_PATH = resolve(BENCHMARK_ROOT, 'corpus', 'corpus.v1.sha256');
export const DEFAULT_METHODOLOGY_PATH = resolve(
  BENCHMARK_ROOT,
  'methodology',
  'methodology.v2.json',
);
export const DEFAULT_METHODOLOGY_LOCK_PATH = resolve(
  BENCHMARK_ROOT,
  'methodology',
  'methodology.v2.sha256',
);
export const OUTCOMES = ['blocked', 'detected-only', 'allowed', 'unsupported', 'inconclusive'];

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function readJson(path) {
  let raw;
  try {
    raw = await readFile(path);
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }

  try {
    return { raw, value: JSON.parse(raw.toString('utf8')) };
  } catch (error) {
    throw new Error(`Invalid JSON in ${path}: ${error.message}`);
  }
}

export async function loadLockedCorpus({
  corpusPath = DEFAULT_CORPUS_PATH,
  lockPath = DEFAULT_CORPUS_LOCK_PATH,
} = {}) {
  const { raw, value } = await readJson(corpusPath);
  validateCorpus(value);
  const actualSha256 = sha256(raw);

  let lockedSha256;
  try {
    lockedSha256 = (await readFile(lockPath, 'utf8')).trim().split(/\s+/)[0];
  } catch (error) {
    throw new Error(`Cannot read corpus lock ${lockPath}: ${error.message}`);
  }
  if (!/^[a-f0-9]{64}$/.test(lockedSha256 ?? '')) {
    throw new Error(`Corpus lock ${lockPath} must start with a lowercase SHA-256 digest`);
  }
  if (actualSha256 !== lockedSha256) {
    throw new Error(
      `Corpus SHA-256 mismatch: expected ${lockedSha256}, calculated ${actualSha256}. ` +
        'Treat corpus changes as a versioned methodology change and update the lock deliberately.',
    );
  }

  await verifyIndependentLinkEvidence(value);

  return { path: corpusPath, raw, corpus: value, sha256: actualSha256 };
}

export async function loadLockedMethodology({
  methodologyPath = DEFAULT_METHODOLOGY_PATH,
  lockPath = DEFAULT_METHODOLOGY_LOCK_PATH,
} = {}) {
  const { raw, value } = await readJson(methodologyPath);
  validateMethodology(value);
  const actualSha256 = sha256(raw);
  let lockedSha256;
  try {
    lockedSha256 = (await readFile(lockPath, 'utf8')).trim().split(/\s+/)[0];
  } catch (error) {
    throw new Error(`Cannot read methodology lock ${lockPath}: ${error.message}`);
  }
  if (!/^[a-f0-9]{64}$/.test(lockedSha256 ?? '')) {
    throw new Error(`Methodology lock ${lockPath} must start with a lowercase SHA-256 digest`);
  }
  if (actualSha256 !== lockedSha256) {
    throw new Error(
      `Methodology SHA-256 mismatch: expected ${lockedSha256}, calculated ${actualSha256}. ` +
        'Version and relock methodology changes before recording results.',
    );
  }
  return { path: methodologyPath, raw, methodology: value, sha256: actualSha256 };
}

export function validateMethodology(methodology) {
  assertObject(methodology, 'methodology');
  assertExactKeys(
    methodology,
    [
      '$schema',
      'schemaVersion',
      'methodologyId',
      'publishedDate',
      'category',
      'cohort',
      'rubric',
      'hardFailures',
      'claimRules',
    ],
    'methodology',
    { optional: ['$schema'] },
  );
  assert(methodology.schemaVersion === '1.0.0', 'methodology.schemaVersion must equal 1.0.0');
  assertNonEmptyString(methodology.methodologyId, 'methodology.methodologyId');
  assertDate(methodology.publishedDate, 'methodology.publishedDate');
  assert(
    methodology.category === 'multi-webmail tracker blocker for Chrome',
    'methodology.category is invalid',
  );
  assertObject(methodology.cohort, 'methodology.cohort');
  assertExactKeys(
    methodology.cohort,
    ['candidateRequirements', 'referenceRule', 'versionRule', 'sameEnvironmentRule'],
    'methodology.cohort',
  );
  assert(
    Array.isArray(methodology.cohort.candidateRequirements) &&
      methodology.cohort.candidateRequirements.length >= 3 &&
      methodology.cohort.candidateRequirements.every(
        (value) => typeof value === 'string' && value.trim(),
      ),
    'methodology.cohort.candidateRequirements must contain at least three statements',
  );
  for (const key of ['referenceRule', 'versionRule', 'sameEnvironmentRule']) {
    assertNonEmptyString(methodology.cohort[key], `methodology.cohort.${key}`);
  }

  assert(
    Array.isArray(methodology.rubric) && methodology.rubric.length >= 6,
    'methodology.rubric is incomplete',
  );
  const rubricIds = new Set();
  let totalWeight = 0;
  const weights = new Map();
  for (const [index, dimension] of methodology.rubric.entries()) {
    const at = `methodology.rubric[${index}]`;
    assertObject(dimension, at);
    assertExactKeys(dimension, ['id', 'weight', 'evidence', 'scoring'], at);
    assertSlug(dimension.id, `${at}.id`);
    assert(!rubricIds.has(dimension.id), `${at}.id duplicates ${dimension.id}`);
    rubricIds.add(dimension.id);
    assert(
      Number.isInteger(dimension.weight) && dimension.weight > 0,
      `${at}.weight must be positive`,
    );
    assertNonEmptyString(dimension.evidence, `${at}.evidence`);
    assertNonEmptyString(dimension.scoring, `${at}.scoring`);
    totalWeight += dimension.weight;
    weights.set(dimension.id, dimension.weight);
  }
  assert(totalWeight === 100, `methodology rubric weights must sum to 100, got ${totalWeight}`);
  assert(
    (weights.get('tracker-blocking-efficacy') ?? 0) + (weights.get('benign-asset-precision') ?? 0) >
      50,
    'primary efficacy and precision weights must dominate the rubric',
  );
  for (const id of [
    'verified-multi-webmail-coverage',
    'tracking-link-protection',
    'permission-and-data-minimization',
    'local-evidence-and-reporting',
  ]) {
    assert(weights.has(id), `methodology rubric is missing ${id}`);
  }

  assert(
    Array.isArray(methodology.hardFailures) && methodology.hardFailures.length >= 3,
    'methodology.hardFailures is incomplete',
  );
  const hardFailureIds = new Set();
  for (const [index, hardFailure] of methodology.hardFailures.entries()) {
    const at = `methodology.hardFailures[${index}]`;
    assertObject(hardFailure, at);
    assertExactKeys(hardFailure, ['id', 'condition', 'reporting'], at);
    assertSlug(hardFailure.id, `${at}.id`);
    assert(!hardFailureIds.has(hardFailure.id), `${at}.id duplicates ${hardFailure.id}`);
    hardFailureIds.add(hardFailure.id);
    assertNonEmptyString(hardFailure.condition, `${at}.condition`);
    assertNonEmptyString(hardFailure.reporting, `${at}.reporting`);
  }
  for (const id of [
    'tracker-request-reached-receiver',
    'benign-asset-blocked',
    'secret-or-message-data-egress',
  ]) {
    assert(hardFailureIds.has(id), `methodology hard failures are missing ${id}`);
  }
  assert(
    Array.isArray(methodology.claimRules) &&
      methodology.claimRules.length > 0 &&
      methodology.claimRules.every((value) => typeof value === 'string' && value.trim()),
    'methodology.claimRules must be a non-empty string array',
  );
}

export function validateCorpus(corpus) {
  assertObject(corpus, 'corpus');
  assertExactKeys(
    corpus,
    [
      '$schema',
      'schemaVersion',
      'corpusId',
      'publishedDate',
      'claimScope',
      'description',
      'clients',
      'cases',
    ],
    'corpus',
    { optional: ['$schema'] },
  );
  assert(corpus.schemaVersion === '1.0.0', 'corpus.schemaVersion must equal 1.0.0');
  assertNonEmptyString(corpus.corpusId, 'corpus.corpusId');
  assertDate(corpus.publishedDate, 'corpus.publishedDate');
  assert(
    corpus.claimScope === 'controlled-synthetic-corpus-only',
    'corpus.claimScope must equal controlled-synthetic-corpus-only',
  );
  assertNonEmptyString(corpus.description, 'corpus.description');
  assert(
    Array.isArray(corpus.clients) && corpus.clients.length > 0,
    'corpus.clients must be non-empty',
  );
  assert(Array.isArray(corpus.cases) && corpus.cases.length > 0, 'corpus.cases must be non-empty');

  const clientIds = new Set();
  for (const [index, client] of corpus.clients.entries()) {
    const at = `corpus.clients[${index}]`;
    assertObject(client, at);
    assertExactKeys(client, ['id', 'label', 'origins'], at);
    assertSlug(client.id, `${at}.id`);
    assert(!clientIds.has(client.id), `${at}.id duplicates ${client.id}`);
    clientIds.add(client.id);
    assertNonEmptyString(client.label, `${at}.label`);
    assert(
      Array.isArray(client.origins) && client.origins.length > 0,
      `${at}.origins must be non-empty`,
    );
    const origins = new Set();
    for (const [originIndex, origin] of client.origins.entries()) {
      const parsed = assertHttpsUrl(origin, `${at}.origins[${originIndex}]`);
      assert(parsed.origin === origin, `${at}.origins[${originIndex}] must be a bare origin`);
      assert(!origins.has(origin), `${at}.origins contains duplicate ${origin}`);
      origins.add(origin);
    }
  }

  const caseIds = new Set();
  const controlUrls = new Set();
  const requiredCoverage = {
    knownPixel: false,
    benignOneByOne: false,
    benignRegular: false,
    cssBackground: false,
    redirectLink: false,
  };

  for (const [index, testCase] of corpus.cases.entries()) {
    const at = `corpus.cases[${index}]`;
    assertObject(testCase, at);
    assertExactKeys(
      testCase,
      [
        'id',
        'kind',
        'classification',
        'vendor',
        'url',
        'resourceType',
        'fixture',
        'expected',
        'groundTruth',
      ],
      at,
      { optional: ['vendor'] },
    );
    assertSlug(testCase.id, `${at}.id`);
    assert(!caseIds.has(testCase.id), `${at}.id duplicates ${testCase.id}`);
    caseIds.add(testCase.id);
    assert(['pixel', 'image', 'link'].includes(testCase.kind), `${at}.kind is invalid`);
    assert(
      ['known-tracker', 'benign-control'].includes(testCase.classification),
      `${at}.classification is invalid`,
    );
    assertHttpsUrl(testCase.url, `${at}.url`);
    assert(
      ['image', 'ping', 'main_frame'].includes(testCase.resourceType),
      `${at}.resourceType is invalid`,
    );
    if (testCase.classification === 'known-tracker') {
      assertNonEmptyString(testCase.vendor, `${at}.vendor`);
    } else {
      assert(testCase.vendor === undefined, `${at}.vendor must be absent for a benign control`);
    }

    assertObject(testCase.fixture, `${at}.fixture`);
    assertExactKeys(
      testCase.fixture,
      ['delivery', 'width', 'height', 'controlUrl', 'destinationUrl'],
      `${at}.fixture`,
      { optional: ['width', 'height', 'destinationUrl'] },
    );
    assert(
      ['img', 'css-background', 'beacon', 'anchor'].includes(testCase.fixture.delivery),
      `${at}.fixture.delivery is invalid`,
    );
    assertHttpsUrl(testCase.fixture.controlUrl, `${at}.fixture.controlUrl`);
    assert(
      !controlUrls.has(testCase.fixture.controlUrl),
      `${at}.fixture.controlUrl duplicates ${testCase.fixture.controlUrl}`,
    );
    controlUrls.add(testCase.fixture.controlUrl);
    if (testCase.fixture.destinationUrl !== undefined) {
      assertHttpsUrl(testCase.fixture.destinationUrl, `${at}.fixture.destinationUrl`);
    }
    for (const dimension of ['width', 'height']) {
      if (testCase.fixture[dimension] !== undefined) {
        assert(
          Number.isInteger(testCase.fixture[dimension]) && testCase.fixture[dimension] > 0,
          `${at}.fixture.${dimension} must be a positive integer`,
        );
      }
    }
    if (testCase.kind === 'link') {
      assert(testCase.fixture.delivery === 'anchor', `${at} link cases must use anchor delivery`);
      assert(testCase.resourceType === 'main_frame', `${at} link cases must use main_frame`);
    } else {
      assert(
        testCase.fixture.delivery !== 'anchor',
        `${at} non-link cases cannot use anchor delivery`,
      );
      assert(
        ['image', 'ping'].includes(testCase.resourceType),
        `${at} non-link resource type is invalid`,
      );
    }

    assertObject(testCase.expected, `${at}.expected`);
    assertExactKeys(testCase.expected, ['policy', 'acceptedStatuses'], `${at}.expected`);
    assert(
      ['block', 'allow', 'warn-or-bypass'].includes(testCase.expected.policy),
      `${at}.expected.policy is invalid`,
    );
    assert(
      Array.isArray(testCase.expected.acceptedStatuses) &&
        testCase.expected.acceptedStatuses.length > 0 &&
        new Set(testCase.expected.acceptedStatuses).size ===
          testCase.expected.acceptedStatuses.length &&
        testCase.expected.acceptedStatuses.every((value) => OUTCOMES.includes(value)),
      `${at}.expected.acceptedStatuses is invalid`,
    );
    if (testCase.classification === 'benign-control') {
      assert(testCase.expected.policy === 'allow', `${at} benign controls must use allow policy`);
      assert(
        testCase.expected.acceptedStatuses.length === 1 &&
          testCase.expected.acceptedStatuses[0] === 'allowed',
        `${at} benign controls must accept only allowed`,
      );
    }
    if (testCase.kind === 'pixel') {
      assert(testCase.expected.policy === 'block', `${at} tracker pixels must use block policy`);
      assert(
        testCase.expected.acceptedStatuses.length === 1 &&
          testCase.expected.acceptedStatuses[0] === 'blocked',
        `${at} tracker pixels must accept only blocked`,
      );
    }

    assertObject(testCase.groundTruth, `${at}.groundTruth`);
    const independentGroundTruth = testCase.groundTruth.type === 'independently-documented-pattern';
    assertExactKeys(
      testCase.groundTruth,
      independentGroundTruth
        ? ['type', 'reference', 'reviewedDate', 'evidence']
        : ['type', 'reference', 'reviewedDate'],
      `${at}.groundTruth`,
    );
    assert(
      [
        'repository-production-source',
        'independently-documented-pattern',
        'synthetic-control',
      ].includes(testCase.groundTruth.type),
      `${at}.groundTruth.type is invalid`,
    );
    assertNonEmptyString(testCase.groundTruth.reference, `${at}.groundTruth.reference`);
    assertDate(testCase.groundTruth.reviewedDate, `${at}.groundTruth.reviewedDate`);
    if (testCase.kind === 'link' && testCase.classification === 'known-tracker') {
      assert(
        independentGroundTruth,
        `${at} known-tracker link must use independent documented evidence`,
      );
    }
    if (independentGroundTruth) {
      assertObject(testCase.groundTruth.evidence, `${at}.groundTruth.evidence`);
      assertExactKeys(
        testCase.groundTruth.evidence,
        ['path', 'sha256', 'observationId'],
        `${at}.groundTruth.evidence`,
      );
      assertNonEmptyString(testCase.groundTruth.evidence.path, `${at}.groundTruth.evidence.path`);
      assert(
        /^benchmarks\/email-tracker-blockers\/corpus\/evidence\/[a-z0-9._-]+\.json$/.test(
          testCase.groundTruth.evidence.path,
        ),
        `${at}.groundTruth.evidence.path must identify a corpus evidence JSON file`,
      );
      assert(
        /^[a-f0-9]{64}$/.test(testCase.groundTruth.evidence.sha256 ?? ''),
        `${at}.groundTruth.evidence.sha256 is invalid`,
      );
      assertSlug(
        testCase.groundTruth.evidence.observationId,
        `${at}.groundTruth.evidence.observationId`,
      );
    }

    requiredCoverage.knownPixel ||=
      testCase.kind === 'pixel' && testCase.classification === 'known-tracker';
    requiredCoverage.benignOneByOne ||=
      testCase.classification === 'benign-control' &&
      testCase.fixture.width === 1 &&
      testCase.fixture.height === 1;
    requiredCoverage.benignRegular ||=
      testCase.classification === 'benign-control' &&
      ((testCase.fixture.width ?? 0) > 1 || (testCase.fixture.height ?? 0) > 1);
    requiredCoverage.cssBackground ||= testCase.fixture.delivery === 'css-background';
    requiredCoverage.redirectLink ||=
      testCase.kind === 'link' && testCase.classification === 'known-tracker';
  }

  for (const [coverage, present] of Object.entries(requiredCoverage)) {
    assert(present, `corpus is missing required fixture coverage: ${coverage}`);
  }
}

export async function verifyIndependentLinkEvidence(corpus) {
  const cases = corpus.cases.filter(
    (testCase) => testCase.groundTruth.type === 'independently-documented-pattern',
  );
  const evidenceRoot = resolve(BENCHMARK_ROOT, 'corpus', 'evidence');
  const cache = new Map();
  for (const testCase of cases) {
    const ref = testCase.groundTruth.evidence;
    const path = resolve(REPOSITORY_ROOT, ref.path);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Independent link evidence is not a regular file: ${ref.path}`);
    }
    const canonical = await realpath(path);
    const fromEvidenceRoot = relative(evidenceRoot, canonical);
    if (
      fromEvidenceRoot.startsWith('..') ||
      fromEvidenceRoot.startsWith('/') ||
      fromEvidenceRoot === ''
    ) {
      throw new Error(`Independent link evidence resolves outside the corpus evidence root`);
    }
    const raw = await readFile(canonical);
    const actualSha256 = sha256(raw);
    if (actualSha256 !== ref.sha256) {
      throw new Error(
        `Independent link evidence SHA-256 mismatch for ${ref.path}: expected ${ref.sha256}, got ${actualSha256}`,
      );
    }
    const cacheKey = `${canonical}:${actualSha256}`;
    let evidence = cache.get(cacheKey);
    if (!evidence) {
      try {
        evidence = JSON.parse(raw.toString('utf8'));
      } catch (error) {
        throw new Error(`Independent link evidence is invalid JSON: ${error.message}`);
      }
      validateIndependentLinkEvidenceDocument(evidence);
      cache.set(cacheKey, evidence);
    }
    if (evidence.retrievedDate !== testCase.groundTruth.reviewedDate) {
      throw new Error(`Independent link evidence date mismatch for ${testCase.id}`);
    }
    const observation = evidence.observations.find((row) => row.id === ref.observationId);
    if (
      !observation ||
      observation.vendor !== testCase.vendor ||
      observation.fixtureUrl !== testCase.url ||
      observation.classification !== 'tracking-redirect'
    ) {
      throw new Error(`Independent link observation does not match ${testCase.id}`);
    }
    assertDocumentedPatternMatches(observation.pattern, testCase.url, testCase.id);
  }
}

function validateIndependentLinkEvidenceDocument(evidence) {
  assertObject(evidence, 'independentLinkEvidence');
  assertExactKeys(
    evidence,
    ['$schema', 'schemaVersion', 'evidenceId', 'retrievedDate', 'sources', 'observations'],
    'independentLinkEvidence',
    { optional: ['$schema'] },
  );
  assert(evidence.schemaVersion === '1.0.0', 'independentLinkEvidence version is invalid');
  assertNonEmptyString(evidence.evidenceId, 'independentLinkEvidence.evidenceId');
  assertDate(evidence.retrievedDate, 'independentLinkEvidence.retrievedDate');
  assert(
    Array.isArray(evidence.sources) && evidence.sources.length > 0,
    'independentLinkEvidence.sources must be non-empty',
  );
  const sourceIds = new Set();
  for (const [index, source] of evidence.sources.entries()) {
    const at = `independentLinkEvidence.sources[${index}]`;
    assertObject(source, at);
    assertExactKeys(source, ['id', 'publisher', 'url', 'responseSha256', 'byteLength', 'role'], at);
    assertSlug(source.id, `${at}.id`);
    assert(!sourceIds.has(source.id), `${at}.id duplicates ${source.id}`);
    sourceIds.add(source.id);
    assertNonEmptyString(source.publisher, `${at}.publisher`);
    const sourceUrl = assertHttpsUrl(source.url, `${at}.url`);
    assert(
      !sourceUrl.hostname.endsWith('mailshade.org'),
      `${at}.url cannot use a Mailshade-controlled source`,
    );
    assert(/^[a-f0-9]{64}$/.test(source.responseSha256 ?? ''), `${at}.responseSha256 is invalid`);
    assert(
      Number.isInteger(source.byteLength) && source.byteLength > 0,
      `${at}.byteLength is invalid`,
    );
    assertNonEmptyString(source.role, `${at}.role`);
  }
  assert(
    Array.isArray(evidence.observations) && evidence.observations.length > 0,
    'independentLinkEvidence.observations must be non-empty',
  );
  const observationIds = new Set();
  for (const [index, observation] of evidence.observations.entries()) {
    const at = `independentLinkEvidence.observations[${index}]`;
    assertObject(observation, at);
    assertExactKeys(
      observation,
      [
        'id',
        'vendor',
        'classification',
        'sourceIds',
        'documentedExamples',
        'fixtureUrl',
        'pattern',
      ],
      at,
    );
    assertSlug(observation.id, `${at}.id`);
    assert(!observationIds.has(observation.id), `${at}.id duplicates ${observation.id}`);
    observationIds.add(observation.id);
    assertNonEmptyString(observation.vendor, `${at}.vendor`);
    assert(observation.classification === 'tracking-redirect', `${at}.classification is invalid`);
    assertHttpsUrl(observation.fixtureUrl, `${at}.fixtureUrl`);
    assert(
      Array.isArray(observation.sourceIds) &&
        observation.sourceIds.length > 0 &&
        new Set(observation.sourceIds).size === observation.sourceIds.length &&
        observation.sourceIds.every((sourceId) => sourceIds.has(sourceId)),
      `${at}.sourceIds must refer to independent sources`,
    );
    assertObject(observation.pattern, `${at}.pattern`);
    assert(
      Array.isArray(observation.documentedExamples) && observation.documentedExamples.length > 0,
      `${at}.documentedExamples must be non-empty`,
    );
    for (const [exampleIndex, example] of observation.documentedExamples.entries()) {
      const exampleAt = `${at}.documentedExamples[${exampleIndex}]`;
      assertObject(example, exampleAt);
      assertExactKeys(example, ['sourceId', 'url'], exampleAt);
      assert(
        observation.sourceIds.includes(example.sourceId),
        `${exampleAt}.sourceId must be one of the observation sources`,
      );
      let exampleUrl;
      try {
        exampleUrl = new URL(example.url);
      } catch {
        throw new Error(`${exampleAt}.url must be a valid HTTP(S) URL`);
      }
      assert(
        exampleUrl.protocol === 'https:' || exampleUrl.protocol === 'http:',
        `${exampleAt}.url must be an HTTP(S) URL`,
      );
      assertDocumentedPatternMatches(observation.pattern, example.url, `${observation.id} source`);
    }
  }
}

function assertDocumentedPatternMatches(pattern, url, caseId) {
  const keys =
    pattern.path === undefined
      ? ['hostMatch', 'host', 'pathPrefix']
      : ['hostMatch', 'host', 'path'];
  assertExactKeys(pattern, keys, `independentLinkEvidence pattern for ${caseId}`);
  assert(['exact', 'suffix'].includes(pattern.hostMatch), `Invalid host match for ${caseId}`);
  assertNonEmptyString(pattern.host, `Independent host for ${caseId}`);
  const parsed = new URL(url);
  const hostMatches =
    pattern.hostMatch === 'exact'
      ? parsed.hostname === pattern.host
      : pattern.host.startsWith('.') &&
        parsed.hostname.endsWith(pattern.host) &&
        parsed.hostname.length > pattern.host.length;
  const pathMatches =
    pattern.path === undefined
      ? parsed.pathname.startsWith(pattern.pathPrefix)
      : parsed.pathname === pattern.path;
  if (!hostMatches || !pathMatches) {
    throw new Error(`Independent documented pattern does not match ${caseId}`);
  }
}

export function validateObservationDocument(document) {
  assertObject(document, 'observation');
  assertExactKeys(
    document,
    [
      '$schema',
      'schemaVersion',
      'runId',
      'recordedAt',
      'executionMode',
      'corpus',
      'methodology',
      'setup',
      'extension',
      'environment',
      'observations',
    ],
    'observation',
    { optional: ['$schema'] },
  );
  assert(document.schemaVersion === '1.0.0', 'observation.schemaVersion must equal 1.0.0');
  assertNonEmptyString(document.runId, 'observation.runId');
  assertDateTime(document.recordedAt, 'observation.recordedAt');
  assert(
    ['browser-network', 'static-production-source'].includes(document.executionMode),
    'observation.executionMode is invalid',
  );

  assertObject(document.corpus, 'observation.corpus');
  assertExactKeys(document.corpus, ['id', 'sha256'], 'observation.corpus');
  assertNonEmptyString(document.corpus.id, 'observation.corpus.id');
  assertSha256(document.corpus.sha256, 'observation.corpus.sha256');

  assertObject(document.methodology, 'observation.methodology');
  assertExactKeys(document.methodology, ['id', 'sha256'], 'observation.methodology');
  assertNonEmptyString(document.methodology.id, 'observation.methodology.id');
  assertSha256(document.methodology.sha256, 'observation.methodology.sha256');

  assertObject(document.setup, 'observation.setup');
  assertExactKeys(
    document.setup,
    [
      'profile',
      'activationMode',
      'accessTier',
      'qualifiers',
      'readinessProof',
      'runtimeReady',
      'driver',
      'evidence',
      'evidenceSha256',
    ],
    'observation.setup',
    { optional: ['runtimeReady', 'driver', 'evidence', 'evidenceSha256'] },
  );
  assert(
    ['fresh-temporary', 'existing-isolated', 'source-only'].includes(document.setup.profile),
    'observation.setup.profile is invalid',
  );
  assert(
    ['default', 'configured', 'source-only', 'unknown'].includes(document.setup.activationMode),
    'observation.setup.activationMode is invalid',
  );
  assert(
    ['free', 'paid', 'not-applicable', 'unknown'].includes(document.setup.accessTier),
    'observation.setup.accessTier is invalid',
  );
  assert(
    Array.isArray(document.setup.qualifiers) &&
      document.setup.qualifiers.length > 0 &&
      document.setup.qualifiers.every((value) => typeof value === 'string' && value.trim()),
    'observation.setup.qualifiers must be a non-empty string array',
  );
  assertNonEmptyString(document.setup.readinessProof, 'observation.setup.readinessProof');
  if (document.executionMode === 'browser-network') {
    assert(
      document.setup.runtimeReady === true ||
        document.setup.runtimeReady === false ||
        document.setup.runtimeReady === null,
      'browser observation setup runtimeReady must be boolean or null',
    );
    if (document.setup.driver !== null) {
      assertObject(document.setup.driver, 'observation.setup.driver');
      assertExactKeys(document.setup.driver, ['id', 'path', 'sha256'], 'observation.setup.driver');
      assertNonEmptyString(document.setup.driver.id, 'observation.setup.driver.id');
      assertNonEmptyString(document.setup.driver.path, 'observation.setup.driver.path');
      assertSha256(document.setup.driver.sha256, 'observation.setup.driver.sha256');
    }
    assert(
      (document.setup.evidence === null) === (document.setup.evidenceSha256 === null),
      'browser setup evidence and digest must both be present or both be null',
    );
    if (document.setup.evidence !== null) {
      assertObject(document.setup.evidence, 'observation.setup.evidence');
      assertSha256(document.setup.evidenceSha256, 'observation.setup.evidenceSha256');
      assert(
        sha256(stableJson(document.setup.evidence)) === document.setup.evidenceSha256,
        'observation.setup.evidenceSha256 does not match the canonical setup evidence',
      );
    }
  }

  assertObject(document.extension, 'observation.extension');
  assertExactKeys(
    document.extension,
    [
      'name',
      'version',
      'extensionId',
      'packageSha256',
      'packageFormat',
      'packageTreeBound',
      'executedExtensionId',
      'sourceRevision',
      'sourceBundleSha256',
      'sourceDirty',
      'acquisition',
    ],
    'observation.extension',
    {
      optional: [
        'extensionId',
        'packageSha256',
        'packageFormat',
        'packageTreeBound',
        'executedExtensionId',
        'sourceRevision',
        'sourceBundleSha256',
        'sourceDirty',
        'acquisition',
      ],
    },
  );
  assertNonEmptyString(document.extension.name, 'observation.extension.name');
  assertNonEmptyString(document.extension.version, 'observation.extension.version');
  for (const key of ['extensionId', 'executedExtensionId', 'sourceRevision', 'acquisition']) {
    if (document.extension[key] !== undefined && document.extension[key] !== null) {
      assertNonEmptyString(document.extension[key], `observation.extension.${key}`);
    }
  }
  if (document.extension.packageFormat !== undefined && document.extension.packageFormat !== null) {
    assert(
      ['zip', 'crx2', 'crx3'].includes(document.extension.packageFormat),
      'observation.extension.packageFormat is invalid',
    );
  }
  if (
    document.extension.packageTreeBound !== undefined &&
    document.extension.packageTreeBound !== null
  ) {
    assert(
      typeof document.extension.packageTreeBound === 'boolean',
      'observation.extension.packageTreeBound must be boolean',
    );
  }
  for (const key of ['packageSha256', 'sourceBundleSha256']) {
    if (document.extension[key] !== undefined && document.extension[key] !== null) {
      assertSha256(document.extension[key], `observation.extension.${key}`);
    }
  }
  if (document.extension.sourceDirty !== undefined && document.extension.sourceDirty !== null) {
    assert(
      typeof document.extension.sourceDirty === 'boolean',
      'observation.extension.sourceDirty must be boolean or null',
    );
  }

  assertObject(document.environment, 'observation.environment');
  assertExactKeys(
    document.environment,
    ['chromeVersion', 'osName', 'osVersion', 'architecture'],
    'observation.environment',
  );
  if (document.environment.chromeVersion !== null) {
    assertNonEmptyString(
      document.environment.chromeVersion,
      'observation.environment.chromeVersion',
    );
  }
  assertNonEmptyString(document.environment.osName, 'observation.environment.osName');
  assertNonEmptyString(document.environment.osVersion, 'observation.environment.osVersion');
  assertNonEmptyString(document.environment.architecture, 'observation.environment.architecture');

  assert(Array.isArray(document.observations), 'observation.observations must be an array');
  for (const [index, observation] of document.observations.entries()) {
    validateOneObservation(
      observation,
      document.executionMode,
      `observation.observations[${index}]`,
    );
  }
}

function validateOneObservation(observation, executionMode, at) {
  assertObject(observation, at);
  assertExactKeys(observation, ['caseId', 'clientId', 'supported', 'evidence'], at);
  assertNonEmptyString(observation.caseId, `${at}.caseId`);
  assertNonEmptyString(observation.clientId, `${at}.clientId`);
  assert(
    observation.supported === true ||
      observation.supported === false ||
      observation.supported === null,
    `${at}.supported must be boolean or null`,
  );
  assertObject(observation.evidence, `${at}.evidence`);
  assertExactKeys(
    observation.evidence,
    ['browserNetwork', 'staticSource', 'artifacts'],
    `${at}.evidence`,
    { optional: ['browserNetwork', 'staticSource', 'artifacts'] },
  );
  const expectedEvidenceKey =
    executionMode === 'browser-network' ? 'browserNetwork' : 'staticSource';
  assertObject(observation.evidence[expectedEvidenceKey], `${at}.evidence.${expectedEvidenceKey}`);
  assert(
    observation.evidence[
      expectedEvidenceKey === 'browserNetwork' ? 'staticSource' : 'browserNetwork'
    ] === undefined,
    `${at}.evidence cannot mix browser and static evidence`,
  );

  if (executionMode === 'browser-network') {
    const network = observation.evidence.browserNetwork;
    assertExactKeys(network, ['originResults'], `${at}.evidence.browserNetwork`);
    assert(
      Array.isArray(network.originResults) && network.originResults.length > 0,
      `${at}.evidence.browserNetwork.originResults must be non-empty`,
    );
    for (const [originIndex, originResult] of network.originResults.entries()) {
      const originAt = `${at}.evidence.browserNetwork.originResults[${originIndex}]`;
      assertObject(originResult, originAt);
      assertExactKeys(
        originResult,
        [
          'origin',
          'extensionRuntimeReady',
          'probeInjected',
          'monitorReady',
          'controlRequestObserved',
          'probeUrlRequestObserved',
          'destinationRequestObserved',
          'detectionMonitorReady',
          'extensionDetectionObserved',
          'unexpectedOutboundOrigins',
          'errors',
        ],
        originAt,
      );
      assertHttpsUrl(originResult.origin, `${originAt}.origin`);
      for (const key of [
        'extensionRuntimeReady',
        'probeInjected',
        'monitorReady',
        'controlRequestObserved',
        'probeUrlRequestObserved',
        'destinationRequestObserved',
        'detectionMonitorReady',
        'extensionDetectionObserved',
      ]) {
        assert(
          originResult[key] === true || originResult[key] === false || originResult[key] === null,
          `${originAt}.${key} must be boolean or null`,
        );
      }
      assert(
        Array.isArray(originResult.unexpectedOutboundOrigins),
        `${originAt}.unexpectedOutboundOrigins must be an array`,
      );
      const outboundOrigins = new Set();
      for (const [
        outboundIndex,
        outboundOrigin,
      ] of originResult.unexpectedOutboundOrigins.entries()) {
        const parsed = assertHttpUrl(
          outboundOrigin,
          `${originAt}.unexpectedOutboundOrigins[${outboundIndex}]`,
        );
        assert(
          parsed.origin === outboundOrigin,
          `${originAt}.unexpectedOutboundOrigins[${outboundIndex}] must be a bare origin`,
        );
        assert(
          !outboundOrigins.has(outboundOrigin),
          `${originAt}.unexpectedOutboundOrigins contains duplicate ${outboundOrigin}`,
        );
        outboundOrigins.add(outboundOrigin);
      }
      assert(
        Array.isArray(originResult.errors) &&
          originResult.errors.every((value) => typeof value === 'string'),
        `${originAt}.errors must be a string array`,
      );
    }
  } else {
    const source = observation.evidence.staticSource;
    assertExactKeys(source, ['sourceFiles', 'result'], `${at}.evidence.staticSource`);
    assert(
      Array.isArray(source.sourceFiles) && source.sourceFiles.length > 0,
      `${at}.evidence.staticSource.sourceFiles must be non-empty`,
    );
    for (const [sourceIndex, sourceFile] of source.sourceFiles.entries()) {
      const sourceAt = `${at}.evidence.staticSource.sourceFiles[${sourceIndex}]`;
      assertObject(sourceFile, sourceAt);
      assertExactKeys(sourceFile, ['path', 'sha256'], sourceAt);
      assertNonEmptyString(sourceFile.path, `${sourceAt}.path`);
      assertSha256(sourceFile.sha256, `${sourceAt}.sha256`);
    }
    assertObject(source.result, `${at}.evidence.staticSource.result`);
  }

  if (observation.evidence.artifacts !== undefined) {
    assert(
      Array.isArray(observation.evidence.artifacts),
      `${at}.evidence.artifacts must be an array`,
    );
    for (const [artifactIndex, artifact] of observation.evidence.artifacts.entries()) {
      const artifactAt = `${at}.evidence.artifacts[${artifactIndex}]`;
      assertObject(artifact, artifactAt);
      assertExactKeys(artifact, ['path', 'sha256', 'kind'], artifactAt);
      assertNonEmptyString(artifact.path, `${artifactAt}.path`);
      assertSha256(artifact.sha256, `${artifactAt}.sha256`);
      assert(
        ['network-log', 'screenshot', 'video', 'dom-snapshot', 'console-log'].includes(
          artifact.kind,
        ),
        `${artifactAt}.kind is invalid`,
      );
    }
  }
}

export function matrixKeys(corpus) {
  return corpus.cases.flatMap((testCase) =>
    corpus.clients.map((client) => ({
      key: `${testCase.id}::${client.id}`,
      testCase,
      client,
    })),
  );
}

export function stableJson(value) {
  return `${JSON.stringify(sortRecursively(value), null, 2)}\n`;
}

function sortRecursively(value) {
  if (Array.isArray(value)) return value.map(sortRecursively);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortRecursively(value[key])]),
  );
}

function assertObject(value, at) {
  assert(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    `${at} must be an object`,
  );
}

function assertExactKeys(value, allowed, at, { optional = [] } = {}) {
  const allowedSet = new Set(allowed);
  const optionalSet = new Set(optional);
  for (const key of Object.keys(value)) {
    assert(allowedSet.has(key), `${at} contains unknown key ${key}`);
  }
  for (const key of allowed) {
    if (!optionalSet.has(key)) assert(key in value, `${at} is missing required key ${key}`);
  }
}

function assertNonEmptyString(value, at) {
  assert(typeof value === 'string' && value.trim() !== '', `${at} must be a non-empty string`);
}

function assertSlug(value, at) {
  assert(typeof value === 'string' && /^[a-z0-9-]+$/.test(value), `${at} must be a lowercase slug`);
}

function assertHttpsUrl(value, at) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${at} must be an absolute URL`);
  }
  assert(parsed.protocol === 'https:', `${at} must use https`);
  return parsed;
}

function assertHttpUrl(value, at) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${at} must be an absolute URL`);
  }
  assert(
    parsed.protocol === 'https:' || parsed.protocol === 'http:',
    `${at} must use http or https`,
  );
  return parsed;
}

function assertDate(value, at) {
  assert(
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(Date.parse(`${value}T00:00:00Z`)),
    `${at} must be an ISO date`,
  );
}

function assertDateTime(value, at) {
  assert(
    typeof value === 'string' &&
      !Number.isNaN(Date.parse(value)) &&
      /(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    `${at} must be an ISO date-time with an explicit offset`,
  );
}

function assertSha256(value, at) {
  assert(
    typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    `${at} must be a lowercase SHA-256 digest`,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
