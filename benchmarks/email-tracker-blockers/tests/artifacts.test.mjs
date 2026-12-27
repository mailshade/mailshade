import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertExactResultPlaceholder,
  listFlatResultFiles,
  listRecursiveArtifactFiles,
  unreferencedArtifactPaths,
  validateActiveRunRosterDocument,
  validateInvalidatedArchiveManifest,
  validateInvalidatedSupplementalArchiveManifest,
  verifyInvalidatedRunArchives,
  verifyInvalidatedSupplementalArchives,
} from '../lib/artifacts.mjs';

function activeRunRosterDocument() {
  return {
    $schema: '../schema/active-run-roster.schema.json',
    schemaVersion: '1.0.0',
    rosterId: '2026-08-16-chrome148-v2',
    recordedDate: '2026-08-16',
    observations: [
      {
        path: 'benchmarks/email-tracker-blockers/results/observed/alpha.json',
        sha256: 'a'.repeat(64),
      },
      {
        path: 'benchmarks/email-tracker-blockers/results/observed/beta.json',
        sha256: 'b'.repeat(64),
      },
    ],
    supplemental: [],
    comparisonReview: null,
  };
}

test('active-run roster document is exact and rejects duplicate selected paths', () => {
  const valid = activeRunRosterDocument();
  assert.doesNotThrow(() => validateActiveRunRosterDocument(valid));

  const duplicate = structuredClone(valid);
  duplicate.observations[1] = structuredClone(duplicate.observations[0]);
  assert.throws(
    () => validateActiveRunRosterDocument(duplicate),
    /observations must use unique paths/,
  );
});

test('active-run roster document rejects unknown keys and invalid hashes', () => {
  const extra = activeRunRosterDocument();
  extra.failOpen = true;
  assert.throws(() => validateActiveRunRosterDocument(extra), /malformed/);

  const invalidHash = activeRunRosterDocument();
  invalidHash.observations[0].sha256 = 'not-a-sha';
  assert.throws(() => validateActiveRunRosterDocument(invalidHash), /malformed/);
});

test('generated report traversal rejects nested directories instead of hiding stale artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailshade-benchmark-reports-'));
  try {
    await writeFile(join(root, 'expected.json'), '{}');
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, 'nested', 'orphan.json'), '{}');
    await assert.rejects(
      listFlatResultFiles(root),
      /Nested directories are not allowed in generated benchmark reports/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('raw artifact traversal includes nested files so they cannot evade orphan checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailshade-benchmark-artifacts-'));
  try {
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, 'nested', 'orphan.json'), '{}');
    const files = await listRecursiveArtifactFiles(root);
    assert.equal(files.length, 1);
    assert.match(files[0], /\/nested\/orphan\.json$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('only the exact root artifact placeholder is exempt from orphan detection', () => {
  const root = 'benchmarks/email-tracker-blockers/results/artifacts/.gitkeep';
  const nested = 'benchmarks/email-tracker-blockers/results/artifacts/run/.gitkeep';
  assert.deepEqual(unreferencedArtifactPaths([root, nested], new Set([nested])), [nested]);
});

test('result placeholders must contain exactly one LF byte', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailshade-benchmark-placeholder-'));
  try {
    const placeholder = join(root, '.gitkeep');
    await writeFile(placeholder, '\n');
    await assert.doesNotReject(assertExactResultPlaceholder(placeholder));
    await writeFile(placeholder, '{"hidden":"artifact"}\n');
    await assert.rejects(
      assertExactResultPlaceholder(placeholder),
      /must contain exactly one LF byte/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('invalidated holdout archive is hash-checked outside active result namespaces', async () => {
  assert.ok((await verifyInvalidatedRunArchives()) >= 1);
});

test('invalidated archive manifest cannot become scoring, active-run or public-claim eligible', () => {
  const archiveRelative =
    'benchmarks/email-tracker-blockers/archive/invalidated-holdout-runs/2026-08-16';
  const manifest = {
    $schema: '../../../schema/invalidated-run-archive.schema.json',
    schemaVersion: '1.0.0',
    archiveId: 'mailshade-invalidated-v1',
    recordedDate: '2026-08-16',
    status: 'invalidated-diagnostic-only',
    reasonCode: 'missing-product-setup-driver-readiness-calibration',
    reason: 'Required product setup proof was absent.',
    scoringEligible: false,
    activeRunEligible: false,
    publicClaimEligible: false,
    readmeSha256: 'a'.repeat(64),
    files: [
      {
        role: 'observation',
        originalPath:
          'benchmarks/email-tracker-blockers/results/observed/mailshade-invalidated.json',
        archivedPath: `${archiveRelative}/mailshade-invalidated.observation.json`,
        sha256: 'b'.repeat(64),
      },
    ],
  };
  assert.doesNotThrow(() =>
    validateInvalidatedArchiveManifest(manifest, archiveRelative, '2026-08-16'),
  );
  for (const field of ['scoringEligible', 'activeRunEligible', 'publicClaimEligible']) {
    const unsafe = JSON.parse(JSON.stringify(manifest));
    unsafe[field] = true;
    assert.throws(
      () => validateInvalidatedArchiveManifest(unsafe, archiveRelative, '2026-08-16'),
      /manifest is malformed/,
    );
  }
});

test('invalidated supplemental archives are hash-checked outside active results', async () => {
  assert.ok((await verifyInvalidatedSupplementalArchives()) >= 1);
});

test('supplemental archive manifest is diagnostic-only and preserves raw evidence', () => {
  const archiveRelative =
    'benchmarks/email-tracker-blockers/archive/invalidated-supplemental-runs/runtime-v1';
  const manifest = {
    $schema: '../../../schema/invalidated-supplemental-archive.schema.json',
    schemaVersion: '1.0.0',
    archiveId: 'runtime-v1',
    recordedDate: '2026-08-16',
    status: 'invalidated-diagnostic-only',
    reasonCode: 'superseded-measurement-plan-or-runner',
    reason: 'The measurement plan and producer were superseded.',
    scoringEligible: false,
    activeRunEligible: false,
    publicClaimEligible: false,
    readmeSha256: 'a'.repeat(64),
    files: [
      {
        role: 'supplemental-observation',
        originalPath: 'benchmarks/email-tracker-blockers/results/supplemental/runtime-v1.json',
        archivedPath: `${archiveRelative}/runtime-v1.observation.json`,
        sha256: 'b'.repeat(64),
      },
      {
        role: 'evidence-artifact',
        originalPath:
          'benchmarks/email-tracker-blockers/results/artifacts/runtime-v1/evidence.json',
        archivedPath: `${archiveRelative}/runtime-v1.evidence.json`,
        sha256: 'c'.repeat(64),
      },
    ],
  };
  assert.doesNotThrow(() =>
    validateInvalidatedSupplementalArchiveManifest(manifest, archiveRelative),
  );
  for (const field of ['scoringEligible', 'activeRunEligible', 'publicClaimEligible']) {
    const unsafe = structuredClone(manifest);
    unsafe[field] = true;
    assert.throws(
      () => validateInvalidatedSupplementalArchiveManifest(unsafe, archiveRelative),
      /manifest is malformed/,
    );
  }
  const missingEvidence = structuredClone(manifest);
  missingEvidence.files = missingEvidence.files.filter((file) => file.role !== 'evidence-artifact');
  assert.throws(
    () => validateInvalidatedSupplementalArchiveManifest(missingEvidence, archiveRelative),
    /manifest is malformed|must preserve/,
  );
  const pathEscape = structuredClone(manifest);
  pathEscape.files[1].originalPath =
    'benchmarks/email-tracker-blockers/results/artifacts/runtime-v1/nested/evidence.json';
  assert.throws(
    () => validateInvalidatedSupplementalArchiveManifest(pathEscape, archiveRelative),
    /file roster is malformed/,
  );
});
