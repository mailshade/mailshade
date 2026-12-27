import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CATEGORY_CLAIM_LIMITS,
  loadQualityInputs,
} from '../../benchmarks/email-tracker-blockers/lib/quality-matrix.mjs';
import { comparisonFreeformCopySha256, validatePage } from './seo-merge.mjs';

const SOURCE_A = 'https://example.com/mailshade-v1';
const SOURCE_B = 'https://example.com/rival-v2';
const RAW_RESULTS =
  'https://mailshade.org/benchmarks/email-tracker-blockers/2026-08-16/results.json';
const CANONICAL_METHOD_URL = 'https://mailshade.org/guide/how-to-audit-an-email-tracker-blocker/';
const LOCKED_INPUTS = await loadQualityInputs();
const METHOD_ID = LOCKED_INPUTS.methodologyInfo.methodology.methodologyId;
const METHOD_SHA256 = LOCKED_INPUTS.methodologyInfo.sha256;

function validComparePage() {
  const page = {
    slug: 'mailshade-vs-example',
    title: 'Mailshade and Example: an evidence-led comparison',
    description:
      'Compare Mailshade and Example using dated product versions, linked primary sources, a disclosed methodology and an explicit result status.',
    h1: 'Mailshade and Example compared',
    lead: 'A'.repeat(500),
    body: '<p>' + 'B'.repeat(220) + '</p>',
    faq: Array.from({ length: 4 }, (_, i) => ({
      q: `Question ${i + 1}?`,
      a: `Answer ${i + 1}.`,
    })),
    vsName: 'Example',
    lastModified: '2026-08-16',
    audit: {
      reviewedAt: '2026-08-16',
      copySha256: '0'.repeat(64),
      testedAt: null,
      productVersions: [
        { name: 'Mailshade', version: '1.0.7', sourceUrl: SOURCE_A },
        { name: 'Example', version: '2.0.0', sourceUrl: SOURCE_B },
      ],
      methodology: {
        url: 'https://example.com/methodology',
        summary:
          'A pinned browser, clean profiles and a shared fixture corpus are used before any comparative result is published.',
      },
      result: {
        status: 'pending',
        summary:
          'No comparative result is claimed until the complete corpus and raw machine-readable results are published.',
      },
      sources: [
        {
          title: 'Mailshade version',
          publisher: 'Mailshade',
          url: SOURCE_A,
          accessedAt: '2026-08-16',
        },
        {
          title: 'Example version',
          publisher: 'Example',
          url: SOURCE_B,
          accessedAt: '2026-08-16',
        },
      ],
      evidence: [
        {
          claim: 'Mailshade version is recorded from its release source.',
          status: 'verified',
          sourceUrls: [SOURCE_A],
        },
        {
          claim: 'Cross-product protection efficacy remains to be tested.',
          status: 'pending',
          sourceUrls: [],
        },
      ],
      disclosure: {
        relationship: 'publisher-is-mailshade-developer',
        statement:
          "This comparison is published by Mailshade's developer; competitor facts use linked first-party sources and performance remains unclaimed.",
      },
    },
  };
  page.audit.copySha256 = comparisonFreeformCopySha256(page);
  return page;
}

function benchmarkReport({ mode = 'eligible' } = {}) {
  const complete = mode !== 'incomplete';
  const eligible = mode === 'eligible';
  const products = [
    {
      productKey: 'mailshade@1.0.7',
      name: 'Mailshade',
      version: '1.0.7',
      releaseStatus: 'current-public',
      setup: {},
      perOrigin: {},
      confusion: {},
      trackerRecall: 1,
      benignSpecificity: 1,
      missedTrackerCaseIds: [],
      blockedBenignCaseIds: [],
      provenanceStrata: {},
      hardFailures: [],
      hardFailureFree: true,
      pixelQualityScoreEligible: true,
      cohortEligible: true,
      fullRubricScoreEligible: complete,
      dimensions: complete
        ? {
            trackerBlockingEfficacy: 35,
            benignAssetPrecision: 25,
            verifiedMultiWebmailCoverage: 15,
            trackingLinkProtection: 10,
            permissionAndDataMinimization: 8,
            localEvidenceAndReporting: 5,
          }
        : {
            trackerBlockingEfficacy: null,
            benignAssetPrecision: null,
            verifiedMultiWebmailCoverage: null,
            trackingLinkProtection: null,
            permissionAndDataMinimization: null,
            localEvidenceAndReporting: null,
          },
      aggregateScore: complete ? 98 : null,
    },
    {
      productKey: 'example@2.0.0',
      name: 'Example',
      version: '2.0.0',
      releaseStatus: 'current-public',
      setup: {},
      perOrigin: {},
      confusion: {},
      trackerRecall: 1,
      benignSpecificity: 1,
      missedTrackerCaseIds: [],
      blockedBenignCaseIds: [],
      provenanceStrata: {},
      hardFailures: [],
      hardFailureFree: true,
      pixelQualityScoreEligible: true,
      cohortEligible: true,
      fullRubricScoreEligible: complete,
      dimensions: complete
        ? {
            trackerBlockingEfficacy: eligible ? 30 : 35,
            benignAssetPrecision: 25,
            verifiedMultiWebmailCoverage: 15,
            trackingLinkProtection: 10,
            permissionAndDataMinimization: 8,
            localEvidenceAndReporting: eligible ? 2 : 5,
          }
        : {
            trackerBlockingEfficacy: null,
            benignAssetPrecision: null,
            verifiedMultiWebmailCoverage: null,
            trackingLinkProtection: null,
            permissionAndDataMinimization: null,
            localEvidenceAndReporting: null,
          },
      aggregateScore: complete ? (eligible ? 90 : 98) : null,
    },
  ];
  return {
    schemaVersion: '1.0.0',
    reportType: 'cross-product-quality-matrix',
    reportSchema: {
      id: LOCKED_INPUTS.crossProductSchemaInfo.schema.$id,
      sha256: LOCKED_INPUTS.crossProductSchemaInfo.sha256,
    },
    recordedDate: '2026-08-16',
    corpus: {
      id: LOCKED_INPUTS.pixelCorpusInfo.corpus.corpusId,
      sha256: LOCKED_INPUTS.pixelCorpusInfo.sha256,
      evidenceKind: LOCKED_INPUTS.pixelCorpusInfo.corpus.evidenceKind,
      rankingEligible: true,
      aggregationUnit: 'independent-family-macro-average',
      probeSemantics: LOCKED_INPUTS.pixelCorpusInfo.corpus.probeSemantics,
      provenancePolicy: LOCKED_INPUTS.pixelCorpusInfo.corpus.provenancePolicy,
    },
    methodology: { id: METHOD_ID, sha256: METHOD_SHA256 },
    environment: {
      chromeVersion: '148.0.7778.96',
      osName: 'macOS',
      osVersion: '26.5.2',
      architecture: 'arm64',
    },
    scope: {},
    activeRunRoster: {
      rosterId: 'unit-test-roster',
      recordedDate: '2026-08-16',
      manifest: {
        path: 'benchmarks/email-tracker-blockers/results/active-run-roster.json',
        sha256: '1'.repeat(64),
      },
      observations: products.map((product, index) => ({
        path: `benchmarks/email-tracker-blockers/results/observed/run-${index}.json`,
        sha256: String(index + 2).repeat(64),
        runId: `quality-run-${index}`,
        productKey: product.productKey,
      })),
      supplemental: products.map((product, index) => ({
        path: `benchmarks/email-tracker-blockers/results/supplemental/run-${index}.json`,
        sha256: String(index + 4).repeat(64),
        runId: `supplemental-run-${index}`,
        productKey: product.productKey,
      })),
      comparisonReview: {
        path: 'benchmarks/email-tracker-blockers/results/reviews/review.json',
        sha256: '6'.repeat(64),
      },
    },
    cohort: {
      candidateProductKeys: products.map((product) => product.productKey),
      referenceProductKeys: [],
      candidateCohortComplete: true,
      discoveryEvidence: {
        path: 'benchmarks/email-tracker-blockers/results/artifacts/test/discovery.json',
        sha256: 'a'.repeat(64),
      },
      review: {
        reviewed: true,
        reviewedAt: '2026-08-16T15:00:00.000Z',
        reviewer: 'unit-test',
        notes: [],
      },
    },
    products,
    claimLimits: [...CATEGORY_CLAIM_LIMITS],
    claimEligibility: {
      status: eligible ? 'eligible' : 'incomplete',
      pixelQualityComparisonEligible: true,
      fullRubricScoreEligible: complete,
      comparisonReviewComplete: true,
      activeRunRosterVerified: true,
      categoryWinnerClaimEligible: eligible,
      winner: eligible
        ? {
            productKey: 'mailshade@1.0.7',
            name: 'Mailshade',
            version: '1.0.7',
            aggregateScore: 98,
          }
        : null,
      canBecomeEligibleWithReviewedSupplementalEvidence: !complete,
      missingEvidenceLayers: complete ? [] : ['verified-multi-webmail-coverage'],
      reasons: [],
    },
  };
}

function expectedOutcomeClaim(report) {
  const winner = report.claimEligibility.winner;
  if (!winner) return undefined;
  const candidates = report.cohort.candidateProductKeys
    .map((key) => report.products.find((product) => product.productKey === key))
    .map((product) => `${product.name} ${product.version}`)
    .join('; ');
  return `${winner.name} ${winner.version} is the best-tested multi-webmail tracker blocker among the reviewed eligible candidates [${candidates}] as of ${report.recordedDate}, with an aggregate score of ${winner.aggregateScore}/100 in Chrome ${report.environment.chromeVersion} on ${report.environment.osName} ${report.environment.osVersion} (${report.environment.architecture}), using ranking corpus ${report.corpus.id} SHA-256 ${report.corpus.sha256} and methodology ${report.methodology.id} SHA-256 ${report.methodology.sha256}; raw report: ${RAW_RESULTS}; limits: ${report.claimLimits.join(' ')}`;
}

async function attachArtifact(t, page, report, { status } = {}) {
  const projectRoot = await mkdtemp(join(tmpdir(), 'mailshade-seo-gate-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const publicDir = join(projectRoot, 'public');
  const artifactDir = join(publicDir, 'benchmarks', 'email-tracker-blockers', '2026-08-16');
  await mkdir(artifactDir, { recursive: true });
  const bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(artifactDir, 'results.json'), bytes);
  const canonicalReportPath = join(projectRoot, 'cross-product.report.json');
  await writeFile(canonicalReportPath, bytes);

  page.audit.testedAt = '2026-08-16';
  page.audit.methodology.url = CANONICAL_METHOD_URL;
  page.audit.methodology.id = METHOD_ID;
  page.audit.methodology.sha256 = METHOD_SHA256;
  page.audit.result.status =
    status ?? (report.claimEligibility.categoryWinnerClaimEligible ? 'verified' : 'inconclusive');
  if (report.claimEligibility.categoryWinnerClaimEligible) {
    page.audit.result.outcomeClaim = expectedOutcomeClaim(report);
  }
  page.audit.result.rawResultsUrl = RAW_RESULTS;
  page.audit.result.rawResultsSha256 = createHash('sha256').update(bytes).digest('hex');
  page.audit.sources.push({
    title: 'Published benchmark method',
    publisher: 'Mailshade benchmark',
    url: CANONICAL_METHOD_URL,
    accessedAt: '2026-08-16',
  });
  page.audit.sources.push({
    title: 'Raw benchmark results',
    publisher: 'Mailshade benchmark',
    url: RAW_RESULTS,
    accessedAt: '2026-08-16',
  });
  page.audit.evidence = [
    {
      claim: 'The comparative result is supported by public raw data.',
      status: page.audit.result.status,
      sourceUrls: [RAW_RESULTS],
    },
    {
      claim: 'The pinned product versions are included in the executed benchmark.',
      status: page.audit.result.status,
      sourceUrls: [SOURCE_A, SOURCE_B],
    },
  ];
  page.audit.copySha256 = comparisonFreeformCopySha256(page);
  return {
    publicDir,
    projectRoot,
    requireTrackedArtifact: false,
    canonicalReportPath,
    verifyCanonicalGeneration: false,
  };
}

test('accepts a fully sourced pending comparison without a raw artifact', async () => {
  await assert.doesNotReject(validatePage(validComparePage(), 'fixture.json', 'compare'));
});

test('rejects free-form copy that differs from the separately reviewed lock', async () => {
  await assert.rejects(
    validatePage(validComparePage(), 'fixture.json', 'compare', {
      approvedCopySha256: '0'.repeat(64),
    }),
    /does not match the separately reviewed copy lock/,
  );
});

test('rejects a comparison without the audit block', async () => {
  const page = validComparePage();
  delete page.audit;
  await assert.rejects(validatePage(page, 'fixture.json', 'compare'), /requires an audit object/);
});

test('rejects a pending result with a test date', async () => {
  const page = validComparePage();
  page.audit.testedAt = '2026-08-16';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /pending result requires audit\.testedAt=null/,
  );
});

test('rejects a verified result without raw results and a locked method', async () => {
  const page = validComparePage();
  page.audit.testedAt = '2026-08-16';
  page.audit.result.status = 'verified';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /verified result requires audit\.result\.rawResultsUrl/,
  );
});

test('accepts an eligible checked artifact and its structured outcome claim', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  const options = await attachArtifact(t, page, report);
  await assert.doesNotReject(validatePage(page, 'fixture.json', 'compare', options));
  for (const required of [
    report.environment.chromeVersion,
    report.environment.osName,
    report.corpus.sha256,
    report.methodology.sha256,
    'Mailshade 1.0.7; Example 2.0.0',
    RAW_RESULTS,
    ...CATEGORY_CLAIM_LIMITS,
  ]) {
    assert.match(
      page.audit.result.outcomeClaim,
      new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
  }
});

test('rejects free-form winner copy outside the structured outcome field', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.h1 = 'Mailshade 1.0.7 is the best-tested option here';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /only the exact audit\.result\.outcomeClaim template is allowed/,
  );
});

test('rejects a free-form outcome claim naming a losing cohort product', async (t) => {
  const page = validComparePage();
  page.audit.productVersions[1] = {
    name: 'Trocker',
    version: '3.4.1',
    sourceUrl: SOURCE_B,
  };
  const report = benchmarkReport();
  report.products[1].productKey = 'trocker@3.4.1';
  report.products[1].name = 'Trocker';
  report.products[1].version = '3.4.1';
  report.cohort.candidateProductKeys[1] = 'trocker@3.4.1';
  report.activeRunRoster.observations[1].productKey = 'trocker@3.4.1';
  report.activeRunRoster.supplemental[1].productKey = 'trocker@3.4.1';
  const options = await attachArtifact(t, page, report);
  page.h1 = 'Trocker is the best-tested tracker blocker here';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /only the exact audit\.result\.outcomeClaim template is allowed/,
  );
});

test('rejects a structured winner claim naming a different product version', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.result.outcomeClaim = page.audit.result.outcomeClaim.replace('1.0.7', '1.0.6');
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /must exactly match the machine-derived winner, versions, date, score, environment, input hashes, raw report URL and limits/,
  );
});

test('rejects a declared winner with a recorded hard failure', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.products[0].hardFailures = [{ id: 'tracker-request-reached-receiver' }];
  report.products[0].hardFailureFree = false;
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /winner must exactly match|winner must be hard-failure-free/,
  );
});

test('rejects hardFailureFree when it disagrees with hardFailures', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.products[0].hardFailures = [{ id: 'benign-asset-blocked' }];
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /hardFailureFree must exactly reflect hardFailures/,
  );
});

test('rejects a winner when any reviewed candidate is cohort-ineligible', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.products[1].cohortEligible = false;
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /categoryWinnerClaimEligible disagrees with the reviewed candidate cohort/,
  );
});

test('rejects an unlocked report schema or cohort roster', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.reportSchema.sha256 = 'f'.repeat(64);
  report.cohort.candidateProductKeys = [report.products[0].productKey];
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /locked cross-product schema|cohort roster/,
  );
});

test('rejects a winner report without a verified active-run roster', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.activeRunRoster = null;
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /activeRunRosterVerified disagrees|categoryWinnerClaimEligible disagrees/,
  );
});

test('rejects an active-run roster whose selected observation cohort differs from products', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.activeRunRoster.observations[1].productKey = 'unreviewed@9.9.9';
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /activeRunRoster must bind one unique active observation per product\/version/,
  );
});

test('rejects a public claim report with altered claim limits', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.claimLimits[2] = 'No limits apply.';
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /claimLimits must exactly match the locked public claim limits/,
  );
});

test('rejects a raw result attached to a non-canonical methodology URL', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.methodology.url = 'https://example.com/methodology';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /methodology\.url must be the canonical published benchmark method URL/,
  );
});

test('requires the canonical methodology URL in the verified source roster', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.sources = page.audit.sources.filter((source) => source.url !== CANONICAL_METHOD_URL);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /audit\.sources must include the canonical published benchmark method URL/,
  );
});

test('rejects a public report that is not byte-identical to the canonical report', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  await writeFile(options.canonicalReportPath, '{}\n');
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /byte-identical to the regenerated canonical report/,
  );
});

test('rejects evidence that cites an undeclared source', async () => {
  const page = validComparePage();
  page.audit.evidence[0].sourceUrls = ['https://example.com/not-declared'];
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /must also appear in audit\.sources/,
  );
});

test('rejects a comparative outcome claim anywhere in rendered pending audit copy', async () => {
  const page = validComparePage();
  page.audit.productVersions[0].note = 'Mailshade is the best-tested product.';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /audit\.productVersions\[0\]\.note contains an unverified comparative outcome claim/,
  );
});

test('decodes decimal, hex, named and recursively encoded entities before claim scanning', async () => {
  const attacks = [
    'Mailshade is the b&#101;st-tested tracker blocker.',
    'Mailshade is the b&#x65;st-tested tracker blocker.',
    'Mailshade is better&Tab;than Trocker.',
    'Mailshade is the b&amp;#101;st-tested tracker blocker.',
  ];
  for (const attack of attacks) {
    const page = validComparePage();
    page.body = `<p>${attack}</p><p>${'B'.repeat(220)}</p>`;
    await assert.rejects(
      validatePage(page, 'fixture.json', 'compare'),
      /body contains an unverified comparative outcome claim/,
      attack,
    );
  }
});

test('normalizes inline tags and comments that split superiority keywords', async () => {
  const attacks = [
    'Mailshade is the b<em>est</em>-tested tracker blocker.',
    'Mailshade is the b<span>est</span> tracker blocker.',
    'Mailshade is the b<!-- split -->est tracker blocker.',
  ];
  for (const attack of attacks) {
    const page = validComparePage();
    page.body = `<p>${attack}</p><p>${'B'.repeat(220)}</p>`;
    await assert.rejects(
      validatePage(page, 'fixture.json', 'compare'),
      /body contains an unverified comparative outcome claim/,
      attack,
    );
  }
});

test('does not let unrelated or contradictory negation exempt a superiority clause', async () => {
  const attacks = [
    'No caveat changes the result; Mailshade is the best-tested tracker blocker.',
    'No product has been excluded, and Mailshade is the category leader.',
    'We do not hesitate to claim Mailshade is the best-tested blocker.',
    'No winner is claimed;<span hidden>Mailshade is the best-tested tracker blocker.</span>',
  ];
  for (const attack of attacks) {
    const page = validComparePage();
    page.body = `<p>${attack}</p><p>${'B'.repeat(220)}</p>`;
    await assert.rejects(
      validatePage(page, 'fixture.json', 'compare'),
      /body contains an unverified comparative outcome claim/,
      attack,
    );
  }
});

test('rejects free-form comparative performance, rank and score assertions while pending', async () => {
  const attacks = [
    'Trocker is worse than Mailshade.',
    'Mailshade surpasses Trocker.',
    'Mailshade has the edge over Trocker.',
    'Mailshade delivers superior protection to Trocker.',
    'Mailshade performs better than Trocker.',
    'Mailshade offers better tracker blocking than Trocker.',
    'Mailshade blocked more trackers than Trocker.',
    'Mailshade scored 100 while Trocker scored 90.',
    'Mailshade has the highest tracker recall.',
    'Mailshade ranked above Trocker.',
    'Mailshade led Trocker on tracker recall.',
    'Mailshade had superior recall.',
    'Mailshade was first on benign specificity.',
    'Mailshade achieved 100% recall; Trocker achieved 67%.',
    'Mailshade tracker recall was 100%, compared with 67% for Trocker.',
    'Mailshade 100%; Trocker 67%.',
    'Mailshade achieved 35/35; Trocker achieved 28/35.',
    'Mailshade blocked 7 cases; Trocker blocked 6 cases.',
    'Mailshade is our recommended blocker based on the benchmark.',
    'Mailshade prevented 7/7 vs Trocker at 6/7.',
    'Mailshade points exceed Trocker points.',
    'Mailshade finished ahead of Trocker.',
    'Mailshade prevailed over Trocker.',
    'Mailshade defeated Trocker.',
    'Mailshade eclipsed Trocker.',
    'Mailshade trounced Trocker.',
    'Mailshade left Trocker behind.',
    'Mailshade took first place.',
    'Mailshade emerged on top.',
    'Trocker trails Mailshade.',
    'Mailshade has a 10-point advantage.',
    'Benchmark ranking: 1. Mailshade; 2. Trocker.',
    'Mailshade: 100; Trocker: 90.',
    '<table><tbody><tr><td>Mailshade</td><td>100</td></tr><tr><td>Trocker</td><td>90</td></tr></tbody></table>',
    'Mailshade was the sole product to block every tracker.',
    'Trocker failed one tracker. Mailshade failed none.',
    'Mailshade is best? Absolutely.',
    'Mailshade won? Yes.',
  ];
  for (const attack of attacks) {
    const page = validComparePage();
    page.audit.productVersions[1].name = 'Trocker';
    page.body = `<section>${attack}</section><p>${'B'.repeat(220)}</p>`;
    await assert.rejects(
      validatePage(page, 'fixture.json', 'compare'),
      /body contains an unverified comparative outcome claim/,
      attack,
    );
  }
});

test('allows explicit non-claims and comparative questions while pending', async () => {
  const page = validComparePage();
  page.body = `<h2>No winner yet</h2><p>Neither product is proven superior. ${'B'.repeat(220)}</p>`;
  page.faq[0].q = 'Which product is better for a narrow workflow?';
  page.audit.copySha256 = comparisonFreeformCopySha256(page);
  await assert.doesNotReject(validatePage(page, 'fixture.json', 'compare'));
});

test('rejects any unreviewed free-form copy change even outside the lexical defense', async () => {
  const page = validComparePage();
  page.body = `<p>Mailshade annihilated every rival in the run.</p><p>${'B'.repeat(220)}</p>`;
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /audit\.copySha256 does not match the rendered free-form comparison copy/,
  );
});

test('reviewed copy lock covers rendered product names and versions', async () => {
  const mutations = [
    ['name', 'Mailshade — all trackers blocked'],
    ['name', 'flawless in every test'],
    ['name', 'zero-miss blocker'],
    ['name', 'Mailshade champion'],
    ['name', '7/7 tracker blocks'],
    ['version', '1.0.8 — all trackers blocked'],
    ['version', 'flawless result'],
    ['version', '100 points'],
    ['version', 'zero misses'],
  ];
  for (const [field, value] of mutations) {
    const page = validComparePage();
    page.audit.productVersions[0][field] = value;
    assert.notEqual(comparisonFreeformCopySha256(page), page.audit.copySha256, value);
    await assert.rejects(
      validatePage(page, 'fixture.json', 'compare'),
      /unverified comparative outcome claim|audit\.copySha256 does not match/,
      value,
    );
  }
});

test('does not let a negative heading mask a later winner claim', async () => {
  const page = validComparePage();
  page.body = `<h2>No winner yet</h2><p>Mailshade is the category leader.</p><p>${'B'.repeat(220)}</p>`;
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /body contains an unverified comparative outcome claim/,
  );
});

test('rejects an arbitrary verified raw-results URL', async () => {
  const page = validComparePage();
  page.audit.testedAt = '2026-08-16';
  page.audit.methodology.id = METHOD_ID;
  page.audit.methodology.sha256 = METHOD_SHA256;
  page.audit.result.status = 'verified';
  page.audit.result.rawResultsUrl = 'https://example.com/arbitrary.json';
  page.audit.result.rawResultsSha256 = 'a'.repeat(64);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare'),
    /public Mailshade benchmark JSON URL/,
  );
});

test('rejects a raw artifact whose bytes do not match the declared hash', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.result.rawResultsSha256 = 'a'.repeat(64);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /does not match the checked-in raw benchmark artifact/,
  );
});

test('rejects a raw artifact whose recorded date differs from the page', async (t) => {
  const page = validComparePage();
  const report = benchmarkReport();
  report.recordedDate = '2026-08-15';
  const options = await attachArtifact(t, page, report);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /testedAt must exactly match raw benchmark recordedDate/,
  );
});

test('rejects a raw artifact whose locked method differs from the page', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.methodology.sha256 = 'c'.repeat(64);
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /methodology\.sha256 must exactly match/,
  );
});

test('rejects a page cohort that differs from the raw product/version cohort', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  page.audit.productVersions[1].version = '2.0.1';
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /must exactly match the raw benchmark product\/version cohort/,
  );
});

test('derives inconclusive status from an incomplete raw report', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport({ mode: 'incomplete' }), {
    status: 'verified',
  });
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /disagrees with machine-derived raw benchmark status inconclusive/,
  );
});

test('requires category winner eligibility for superiority copy', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport({ mode: 'tie' }), {
    status: 'verified',
  });
  page.body = `<h2>Mailshade is the best-tested product</h2><p>${'B'.repeat(220)}</p>`;
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /categoryWinnerClaimEligible=false/,
  );
});

test('requires the public raw artifact to be checked in', async (t) => {
  const page = validComparePage();
  const options = await attachArtifact(t, page, benchmarkReport());
  options.requireTrackedArtifact = true;
  await assert.rejects(
    validatePage(page, 'fixture.json', 'compare', options),
    /must be checked in before a comparison can use it/,
  );
});
