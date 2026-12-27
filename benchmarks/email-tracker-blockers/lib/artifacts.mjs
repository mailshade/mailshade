/* global URL */

import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, extname, relative, resolve } from 'node:path';
import { BENCHMARK_ROOT, REPOSITORY_ROOT, sha256, stableJson } from './common.mjs';
import { prepareExtensionPackage } from './browser-package.mjs';
import { validateLiveCoverageEvidenceEnvelope } from './live-client-coverage.mjs';
import {
  compareQualityReports,
  evaluateQualityObservation,
  qualityReportCsv,
} from './quality-matrix.mjs';
import {
  comparisonReviewArtifactRefs,
  evaluateSupplementalEvidence,
  productKey,
  supplementalArtifactRefs,
} from './supplemental.mjs';
import {
  assertPreparedPackageMatchesExecutionBinding,
  executionBindingRefs,
  supplementalExecutionClaims,
  validateSupplementalExecutionClaimBindings,
  validateSupplementalExecutionBinding,
} from './supplemental-execution.mjs';

const OBSERVED_DIR = resolve(BENCHMARK_ROOT, 'results', 'observed');
const SUPPLEMENTAL_DIR = resolve(BENCHMARK_ROOT, 'results', 'supplemental');
const REVIEW_DIR = resolve(BENCHMARK_ROOT, 'results', 'reviews');
const REPORT_DIR = resolve(BENCHMARK_ROOT, 'results', 'reports');
const ARTIFACT_DIR = resolve(BENCHMARK_ROOT, 'results', 'artifacts');
const INVALIDATED_ARCHIVE_DIR = resolve(BENCHMARK_ROOT, 'archive', 'invalidated-holdout-runs');
const INVALIDATED_SUPPLEMENTAL_ARCHIVE_DIR = resolve(
  BENCHMARK_ROOT,
  'archive',
  'invalidated-supplemental-runs',
);
export const ACTIVE_RUN_ROSTER_PATH = resolve(BENCHMARK_ROOT, 'results', 'active-run-roster.json');
const ACTIVE_RUN_ROSTER_SCHEMA = '../schema/active-run-roster.schema.json';
const ROOT_ARTIFACT_PLACEHOLDER = relative(REPOSITORY_ROOT, resolve(ARTIFACT_DIR, '.gitkeep'));
const RESULT_PLACEHOLDERS = [
  resolve(OBSERVED_DIR, '.gitkeep'),
  resolve(SUPPLEMENTAL_DIR, '.gitkeep'),
  resolve(REVIEW_DIR, '.gitkeep'),
  resolve(REPORT_DIR, '.gitkeep'),
  resolve(ARTIFACT_DIR, '.gitkeep'),
];

export async function verifyGeneratedArtifacts(inputs) {
  await Promise.all(RESULT_PLACEHOLDERS.map(assertExactResultPlaceholder));
  const invalidatedArchives = await verifyInvalidatedRunArchives();
  const invalidatedSupplementalArchives = await verifyInvalidatedSupplementalArchives();
  const observations = [];
  const expectedReportNames = new Set();
  const referencedArtifactPaths = new Set();
  for (const name of await jsonFiles(OBSERVED_DIR)) {
    const path = resolve(OBSERVED_DIR, name);
    const raw = await readFile(path);
    const observation = JSON.parse(raw.toString('utf8'));
    const verification = await verifyQualityRawArtifacts(observation);
    addArtifactPaths(referencedArtifactPaths, verification.refs);
    const report = evaluateQualityObservation(
      inputs.corpusInfo,
      inputs.methodologyInfo,
      observation,
      { artifactsVerified: true, packageBindingVerified: true },
    );
    const stem = basename(name, extname(name));
    const reportName = `${stem}.report.json`;
    const csvName = `${stem}.csv`;
    await assertExactFile(resolve(REPORT_DIR, reportName), stableJson(report));
    await assertExactFile(resolve(REPORT_DIR, csvName), qualityReportCsv(report));
    expectedReportNames.add(reportName);
    expectedReportNames.add(csvName);
    observations.push({
      path: relative(REPOSITORY_ROOT, path),
      sha256: sha256(raw),
      observation,
      report,
    });
  }

  const supplements = [];
  for (const name of await jsonFiles(SUPPLEMENTAL_DIR)) {
    const path = resolve(SUPPLEMENTAL_DIR, name);
    const raw = await readFile(path);
    const observation = JSON.parse(raw.toString('utf8'));
    const { refs, verifiedExecutionBindingIds } = await verifySupplementalRawArtifacts(observation);
    addArtifactPaths(referencedArtifactPaths, refs);
    const report = evaluateSupplementalEvidence(inputs, observation, {
      artifactsVerified: true,
      verifiedExecutionBindingIds,
    });
    const reportName = `${basename(name, extname(name))}.supplemental.report.json`;
    await assertExactFile(resolve(REPORT_DIR, reportName), stableJson(report));
    expectedReportNames.add(reportName);
    supplements.push({
      path: relative(REPOSITORY_ROOT, path),
      sha256: sha256(raw),
      observation,
      report,
    });
  }

  const comparisonReviews = [];
  const reviewFiles = await jsonFiles(REVIEW_DIR);
  for (const name of reviewFiles) {
    const path = resolve(REVIEW_DIR, name);
    const raw = await readFile(path);
    const comparisonReview = JSON.parse(raw.toString('utf8'));
    const { refs } = await verifyComparisonReviewArtifacts(comparisonReview);
    addArtifactPaths(referencedArtifactPaths, refs);
    comparisonReviews.push({
      path: relative(REPOSITORY_ROOT, path),
      sha256: sha256(raw),
      review: comparisonReview,
    });
  }

  const active = await loadActiveRunRoster({ observations, supplements, comparisonReviews });
  if (active !== null) {
    const cross = compareQualityReports(
      active.observations.map((row) => row.report),
      {
        supplements: active.supplements.map((row) => row.report),
        comparisonReview: active.comparisonReview?.review ?? null,
        inputs,
        comparisonArtifactsVerified: active.comparisonReview !== null,
        activeRunRoster: active.binding,
        activeRunRosterVerified: true,
      },
    );
    const crossName = 'cross-product.report.json';
    await assertExactFile(resolve(REPORT_DIR, crossName), stableJson(cross));
    expectedReportNames.add(crossName);
  }

  const actualReports = (await listFlatResultFiles(REPORT_DIR)).filter(
    (name) => name !== '.gitkeep',
  );
  const orphans = actualReports.filter((name) => !expectedReportNames.has(name));
  if (orphans.length > 0) {
    throw new Error(`Orphan or stale generated reports: ${orphans.join(', ')}`);
  }
  const actualArtifacts = await listRecursiveArtifactFiles(ARTIFACT_DIR);
  const orphanArtifacts = unreferencedArtifactPaths(actualArtifacts, referencedArtifactPaths);
  if (orphanArtifacts.length > 0) {
    throw new Error(`Orphan or unreferenced raw artifacts: ${orphanArtifacts.join(', ')}`);
  }
  const missingArtifacts = [...referencedArtifactPaths].filter(
    (path) => !actualArtifacts.includes(path),
  );
  if (missingArtifacts.length > 0) {
    throw new Error(
      `Referenced artifacts are outside the raw artifact roster: ${missingArtifacts.join(', ')}`,
    );
  }
  return {
    qualityObservations: observations.length,
    supplementalObservations: supplements.length,
    comparisonReviews: comparisonReviews.length,
    activeRunRoster: active !== null,
    invalidatedArchives,
    invalidatedSupplementalArchives,
    generatedArtifacts: expectedReportNames.size,
  };
}

export async function verifyInvalidatedRunArchives() {
  const rootEntries = await directoryEntries(INVALIDATED_ARCHIVE_DIR);
  let archives = 0;
  for (const rootEntry of rootEntries) {
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw new Error(
        `Invalidated archive root may contain only non-symlink directories: ${rootEntry.name}`,
      );
    }
    const archiveDir = resolve(INVALIDATED_ARCHIVE_DIR, rootEntry.name);
    const archiveRelative = relative(REPOSITORY_ROOT, archiveDir);
    const entries = await directoryEntries(archiveDir);
    if (entries.some((entry) => entry.isSymbolicLink() || !entry.isFile())) {
      throw new Error(
        `Invalidated archive must be a flat non-symlink file roster: ${archiveRelative}`,
      );
    }
    const manifestPath = resolve(archiveDir, 'manifest.json');
    const readmePath = resolve(archiveDir, 'README.md');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    validateInvalidatedArchiveManifest(manifest, archiveRelative, rootEntry.name);

    const readmeHash = sha256(await readFile(readmePath));
    if (readmeHash !== manifest.readmeSha256) {
      throw new Error(`Invalidated archive README SHA-256 mismatch: ${archiveRelative}`);
    }
    const refs = manifest.files.map((file) => ({
      path: file.archivedPath,
      sha256: file.sha256,
    }));
    await verifyArtifactRefs(refs);
    const expectedNames = new Set([
      'README.md',
      'manifest.json',
      ...manifest.files.map((file) => basename(file.archivedPath)),
    ]);
    const actualNames = entries.map((entry) => entry.name);
    if (
      actualNames.length !== expectedNames.size ||
      actualNames.some((name) => !expectedNames.has(name))
    ) {
      throw new Error(
        `Invalidated archive contains an unmanifested or missing file: ${archiveRelative}`,
      );
    }
    for (const file of manifest.files) {
      try {
        await lstat(resolveRepositoryArtifact(file.originalPath));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new Error(`Invalidated file reappeared in active results: ${file.originalPath}`);
    }
    archives += 1;
  }
  return archives;
}

export function validateInvalidatedArchiveManifest(manifest, archiveRelative, recordedDate) {
  const exactKeys = [
    '$schema',
    'activeRunEligible',
    'archiveId',
    'files',
    'publicClaimEligible',
    'readmeSha256',
    'reason',
    'reasonCode',
    'recordedDate',
    'schemaVersion',
    'scoringEligible',
    'status',
  ];
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    stableJson(Object.keys(manifest).sort()) !== stableJson(exactKeys.sort()) ||
    manifest.$schema !== '../../../schema/invalidated-run-archive.schema.json' ||
    manifest.schemaVersion !== '1.0.0' ||
    !/^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(manifest.archiveId ?? '') ||
    manifest.recordedDate !== recordedDate ||
    !isIsoDate(manifest.recordedDate) ||
    manifest.status !== 'invalidated-diagnostic-only' ||
    manifest.reasonCode !== 'missing-product-setup-driver-readiness-calibration' ||
    typeof manifest.reason !== 'string' ||
    manifest.reason.trim() === '' ||
    manifest.scoringEligible !== false ||
    manifest.activeRunEligible !== false ||
    manifest.publicClaimEligible !== false ||
    !/^[a-f0-9]{64}$/.test(manifest.readmeSha256 ?? '') ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  ) {
    throw new Error(`Invalidated archive manifest is malformed: ${archiveRelative}`);
  }
  const roles = new Set();
  const originalPaths = new Set();
  const archivedPaths = new Set();
  for (const file of manifest.files) {
    const expectedOriginalPrefix =
      file?.role === 'observation'
        ? 'benchmarks/email-tracker-blockers/results/observed/'
        : file?.role === 'derived-report'
          ? 'benchmarks/email-tracker-blockers/results/reports/'
          : null;
    if (
      !file ||
      typeof file !== 'object' ||
      Array.isArray(file) ||
      stableJson(Object.keys(file).sort()) !==
        stableJson(['archivedPath', 'originalPath', 'role', 'sha256']) ||
      expectedOriginalPrefix === null ||
      !file.originalPath.startsWith(expectedOriginalPrefix) ||
      file.originalPath.slice(expectedOriginalPrefix.length).includes('/') ||
      !file.archivedPath.startsWith(`${archiveRelative}/`) ||
      file.archivedPath.slice(archiveRelative.length + 1).includes('/') ||
      !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
      roles.has(file.role) ||
      originalPaths.has(file.originalPath) ||
      archivedPaths.has(file.archivedPath)
    ) {
      throw new Error(`Invalidated archive file roster is malformed: ${archiveRelative}`);
    }
    roles.add(file.role);
    originalPaths.add(file.originalPath);
    archivedPaths.add(file.archivedPath);
  }
  if (!roles.has('observation')) {
    throw new Error(`Invalidated archive must preserve its raw observation: ${archiveRelative}`);
  }
}

export async function verifyInvalidatedSupplementalArchives() {
  const rootEntries = await directoryEntries(INVALIDATED_SUPPLEMENTAL_ARCHIVE_DIR);
  let archives = 0;
  for (const rootEntry of rootEntries) {
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw new Error(
        `Invalidated supplemental archive root may contain only non-symlink directories: ${rootEntry.name}`,
      );
    }
    const archiveDir = resolve(INVALIDATED_SUPPLEMENTAL_ARCHIVE_DIR, rootEntry.name);
    const archiveRelative = relative(REPOSITORY_ROOT, archiveDir);
    const entries = await directoryEntries(archiveDir);
    if (entries.some((entry) => entry.isSymbolicLink() || !entry.isFile())) {
      throw new Error(
        `Invalidated supplemental archive must be a flat non-symlink file roster: ${archiveRelative}`,
      );
    }
    const manifest = JSON.parse(await readFile(resolve(archiveDir, 'manifest.json'), 'utf8'));
    validateInvalidatedSupplementalArchiveManifest(manifest, archiveRelative);
    if (sha256(await readFile(resolve(archiveDir, 'README.md'))) !== manifest.readmeSha256) {
      throw new Error(
        `Invalidated supplemental archive README SHA-256 mismatch: ${archiveRelative}`,
      );
    }
    await verifyArtifactRefs(
      manifest.files.map((file) => ({ path: file.archivedPath, sha256: file.sha256 })),
    );
    const expectedNames = new Set([
      'README.md',
      'manifest.json',
      ...manifest.files.map((file) => basename(file.archivedPath)),
    ]);
    const actualNames = entries.map((entry) => entry.name);
    if (
      actualNames.length !== expectedNames.size ||
      actualNames.some((name) => !expectedNames.has(name))
    ) {
      throw new Error(
        `Invalidated supplemental archive contains an unmanifested or missing file: ${archiveRelative}`,
      );
    }
    for (const file of manifest.files) {
      try {
        await lstat(resolveRepositoryArtifact(file.originalPath));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new Error(`Invalidated supplemental file reappeared: ${file.originalPath}`);
    }
    archives += 1;
  }
  return archives;
}

export function validateInvalidatedSupplementalArchiveManifest(manifest, archiveRelative) {
  const exactKeys = [
    '$schema',
    'activeRunEligible',
    'archiveId',
    'files',
    'publicClaimEligible',
    'readmeSha256',
    'reason',
    'reasonCode',
    'recordedDate',
    'schemaVersion',
    'scoringEligible',
    'status',
  ];
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    stableJson(Object.keys(manifest).sort()) !== stableJson(exactKeys.sort()) ||
    manifest.$schema !== '../../../schema/invalidated-supplemental-archive.schema.json' ||
    manifest.schemaVersion !== '1.0.0' ||
    !/^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(manifest.archiveId ?? '') ||
    !isIsoDate(manifest.recordedDate) ||
    manifest.status !== 'invalidated-diagnostic-only' ||
    manifest.reasonCode !== 'superseded-measurement-plan-or-runner' ||
    typeof manifest.reason !== 'string' ||
    manifest.reason.trim() === '' ||
    manifest.scoringEligible !== false ||
    manifest.activeRunEligible !== false ||
    manifest.publicClaimEligible !== false ||
    !/^[a-f0-9]{64}$/.test(manifest.readmeSha256 ?? '') ||
    !Array.isArray(manifest.files) ||
    manifest.files.length < 2
  ) {
    throw new Error(`Invalidated supplemental archive manifest is malformed: ${archiveRelative}`);
  }
  const roles = new Set();
  const originalPaths = new Set();
  const archivedPaths = new Set();
  for (const file of manifest.files) {
    const originalIsValid =
      (file?.role === 'supplemental-observation' &&
        isFlatResultPath(file.originalPath, 'supplemental')) ||
      (file?.role === 'derived-report' && isFlatResultPath(file.originalPath, 'reports')) ||
      (file?.role === 'evidence-artifact' && isRunArtifactPath(file.originalPath));
    if (
      !file ||
      typeof file !== 'object' ||
      Array.isArray(file) ||
      stableJson(Object.keys(file).sort()) !==
        stableJson(['archivedPath', 'originalPath', 'role', 'sha256']) ||
      !originalIsValid ||
      !file.archivedPath.startsWith(`${archiveRelative}/`) ||
      file.archivedPath.slice(archiveRelative.length + 1).includes('/') ||
      !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
      originalPaths.has(file.originalPath) ||
      archivedPaths.has(file.archivedPath)
    ) {
      throw new Error(
        `Invalidated supplemental archive file roster is malformed: ${archiveRelative}`,
      );
    }
    roles.add(file.role);
    originalPaths.add(file.originalPath);
    archivedPaths.add(file.archivedPath);
  }
  if (!roles.has('supplemental-observation') || !roles.has('evidence-artifact')) {
    throw new Error(
      `Invalidated supplemental archive must preserve its observation and evidence: ${archiveRelative}`,
    );
  }
}

function isFlatResultPath(path, resultKind) {
  const prefix = `benchmarks/email-tracker-blockers/results/${resultKind}/`;
  return (
    typeof path === 'string' &&
    path.startsWith(prefix) &&
    path.endsWith('.json') &&
    !path.slice(prefix.length).includes('/')
  );
}

function isRunArtifactPath(path) {
  const prefix = 'benchmarks/email-tracker-blockers/results/artifacts/';
  if (typeof path !== 'string' || !path.startsWith(prefix)) return false;
  const parts = path.slice(prefix.length).split('/');
  return parts.length === 2 && parts.every((part) => part.length > 0 && part !== '..');
}

export async function loadActiveRunRoster({ observations, supplements, comparisonReviews }) {
  let raw;
  try {
    const metadata = await lstat(ACTIVE_RUN_ROSTER_PATH);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error('Active run roster must be a regular non-symlink file');
    }
    raw = await readFile(ACTIVE_RUN_ROSTER_PATH);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const manifest = JSON.parse(raw.toString('utf8'));
  validateActiveRunRosterDocument(manifest);
  const manifestRef = {
    path: relative(REPOSITORY_ROOT, ACTIVE_RUN_ROSTER_PATH),
    sha256: sha256(raw),
  };
  const observationByPath = new Map(observations.map((row) => [row.path, row]));
  const supplementByPath = new Map(supplements.map((row) => [row.path, row]));
  const reviewByPath = new Map(comparisonReviews.map((row) => [row.path, row]));
  const selectedObservations = selectRosterEntries(
    manifest.observations,
    observationByPath,
    OBSERVED_DIR,
    'observation',
  );
  const selectedSupplements = selectRosterEntries(
    manifest.supplemental,
    supplementByPath,
    SUPPLEMENTAL_DIR,
    'supplemental observation',
  );
  const selectedReview =
    manifest.comparisonReview === null
      ? null
      : selectRosterEntries(
          [manifest.comparisonReview],
          reviewByPath,
          REVIEW_DIR,
          'comparison review',
        )[0];
  const selectedProductKeys = selectedObservations.map((row) =>
    productKey(row.observation.product),
  );
  if (new Set(selectedProductKeys).size !== selectedProductKeys.length) {
    throw new Error('Active run roster must select exactly one observation per product/version');
  }
  const selectedSupplementKeys = selectedSupplements.map((row) =>
    productKey(row.observation.product),
  );
  if (new Set(selectedSupplementKeys).size !== selectedSupplementKeys.length) {
    throw new Error('Active run roster must select at most one supplement per product/version');
  }
  if (selectedSupplementKeys.some((key) => !selectedProductKeys.includes(key))) {
    throw new Error('Active run roster supplemental products must be selected observations');
  }
  if (
    selectedObservations.some((row) => row.observation.recordedDate !== manifest.recordedDate) ||
    selectedSupplements.some((row) => row.observation.recordedDate !== manifest.recordedDate) ||
    (selectedReview !== null && selectedReview.review.recordedDate !== manifest.recordedDate)
  ) {
    throw new Error('Active run roster date must match every selected input');
  }
  return {
    observations: selectedObservations,
    supplements: selectedSupplements,
    comparisonReview: selectedReview,
    binding: {
      rosterId: manifest.rosterId,
      recordedDate: manifest.recordedDate,
      manifest: manifestRef,
      observations: selectedObservations.map((row) => ({
        path: row.path,
        sha256: row.sha256,
        runId: row.observation.runId,
        productKey: productKey(row.observation.product),
      })),
      supplemental: selectedSupplements.map((row) => ({
        path: row.path,
        sha256: row.sha256,
        runId: row.observation.runId,
        productKey: productKey(row.observation.product),
      })),
      comparisonReview:
        selectedReview === null
          ? null
          : { path: selectedReview.path, sha256: selectedReview.sha256 },
    },
  };
}

export function validateActiveRunRosterDocument(manifest) {
  const exactKeys = [
    '$schema',
    'schemaVersion',
    'rosterId',
    'recordedDate',
    'observations',
    'supplemental',
    'comparisonReview',
  ];
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    stableJson(Object.keys(manifest).sort()) !== stableJson(exactKeys.sort()) ||
    manifest.$schema !== ACTIVE_RUN_ROSTER_SCHEMA ||
    manifest.schemaVersion !== '1.0.0' ||
    !/^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(manifest.rosterId ?? '') ||
    !isIsoDate(manifest.recordedDate) ||
    !Array.isArray(manifest.observations) ||
    manifest.observations.length < 2 ||
    !Array.isArray(manifest.supplemental) ||
    ![...manifest.observations, ...manifest.supplemental].every(isFileRef) ||
    !(manifest.comparisonReview === null || isFileRef(manifest.comparisonReview))
  ) {
    throw new Error('Active run roster is malformed');
  }
  for (const [refs, label] of [
    [manifest.observations, 'observations'],
    [manifest.supplemental, 'supplemental'],
  ]) {
    const paths = refs.map((ref) => ref.path);
    if (new Set(paths).size !== paths.length) {
      throw new Error(`Active run roster ${label} must use unique paths`);
    }
  }
}

function selectRosterEntries(refs, entriesByPath, directory, label) {
  const prefix = `${relative(REPOSITORY_ROOT, directory)}/`;
  return refs.map((ref) => {
    if (
      !ref.path.startsWith(prefix) ||
      ref.path.slice(prefix.length).includes('/') ||
      !ref.path.endsWith('.json')
    ) {
      throw new Error(`Active run roster ${label} path is outside its flat input directory`);
    }
    const entry = entriesByPath.get(ref.path);
    if (!entry) throw new Error(`Active run roster references missing ${label}: ${ref.path}`);
    if (entry.sha256 !== ref.sha256) {
      throw new Error(`Active run roster SHA-256 mismatch for ${ref.path}`);
    }
    return entry;
  });
}

function isFileRef(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    stableJson(Object.keys(value).sort()) === stableJson(['path', 'sha256']) &&
    typeof value.path === 'string' &&
    value.path !== '' &&
    !value.path.startsWith('/') &&
    !value.path.split('/').includes('..') &&
    /^[a-f0-9]{64}$/.test(value.sha256 ?? '')
  );
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function unreferencedArtifactPaths(
  actualArtifacts,
  referencedArtifactPaths,
  rootArtifactPlaceholder = ROOT_ARTIFACT_PLACEHOLDER,
) {
  return actualArtifacts.filter((path) => {
    if (path === rootArtifactPlaceholder) return false;
    if (path.endsWith('/.gitkeep')) return true;
    return !referencedArtifactPaths.has(path);
  });
}

export async function assertExactResultPlaceholder(path) {
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    throw new Error(`Missing benchmark result placeholder ${path}: ${error.message}`);
  }
  if (bytes.length !== 1 || bytes[0] !== 0x0a) {
    throw new Error(`Benchmark result placeholder must contain exactly one LF byte: ${path}`);
  }
}

export async function verifyQualityRawArtifacts(observation) {
  const refs = [
    observation.product?.packageBindingArtifact,
    observation.product?.cwsAcquisitionArtifact,
    observation.setup?.driver
      ? { path: observation.setup.driver.path, sha256: observation.setup.driver.sha256 }
      : null,
    observation.setup?.runner ?? null,
    observation.setup?.fixtureSource ?? null,
    ...(observation.product?.sourceEvidence ?? []),
    ...(observation.originResults ?? []).map((row) => row.captureArtifact),
  ].filter(Boolean);
  await verifyArtifactRefs(refs);
  await verifyCwsAcquisitionArtifact(observation.product, observation.recordedDate, {
    chromeVersion: observation.environment?.chromeVersion,
  });

  const bindingRef = observation.product?.packageBindingArtifact;
  if (bindingRef) {
    const binding = JSON.parse(await readFile(resolveRepositoryArtifact(bindingRef.path), 'utf8'));
    const storeIdentityMismatch =
      observation.product.releaseStatus === 'current-public'
        ? binding.packageStoreExtensionId !== observation.product.extensionId
        : binding.packageStoreExtensionId !== null &&
          binding.packageStoreExtensionId !== observation.product.extensionId;
    if (
      binding.schemaVersion !== '1.0.0' ||
      binding.recordedDate !== observation.recordedDate ||
      binding.productName !== observation.product.name ||
      binding.packageSha256 !== observation.product.packageSha256 ||
      binding.unpackedSha256 !== observation.product.unpackedSha256 ||
      binding.manifestVersion !== observation.product.version ||
      storeIdentityMismatch ||
      binding.packageFormat !== observation.product.packageFormat ||
      stableJson(binding.signature) !== stableJson(observation.product.packageSignature) ||
      stableJson(binding.cwsAcquisitionArtifact) !==
        stableJson(observation.product.cwsAcquisitionArtifact) ||
      binding.manifestSha256 !== observation.product.manifestSha256 ||
      binding.executedExtensionId !== observation.product.executedExtensionId ||
      stableJson(binding.runner) !== stableJson(observation.setup.runner) ||
      stableJson(binding.fixtureSource) !== stableJson(observation.setup.fixtureSource) ||
      binding.setupEvidenceSha256 !== observation.setup.evidenceSha256 ||
      stableJson(binding.setupDriver) !== stableJson(observation.setup.driver) ||
      binding.settleMs !== observation.scope.settleMs
    ) {
      throw new Error(`Package binding artifact does not match observation ${observation.runId}`);
    }
  }
  for (const originResult of observation.originResults ?? []) {
    if (!originResult.captureArtifact) continue;
    const capture = JSON.parse(
      await readFile(resolveRepositoryArtifact(originResult.captureArtifact.path), 'utf8'),
    );
    const expectedMeasurement = { ...observation.setup.evidence.detectionMonitor };
    delete expectedMeasurement.positiveCalibrationCaseIds;
    if (
      capture.clientId !== originResult.clientId ||
      capture.origin !== originResult.origin ||
      capture.runtimeReady !== originResult.runtimeReady ||
      capture.controlRequestObserved !== originResult.controlRequestObserved ||
      capture.probeSemantics !== observation.scope.probeSemantics ||
      capture.fixtureProtocolVersion !== observation.scope.fixtureProtocolVersion ||
      capture.settleMs !== observation.scope.settleMs ||
      capture.fixtureSha256 !== originResult.fixtureSha256 ||
      stableJson(capture.measurement) !== stableJson(expectedMeasurement) ||
      stableJson(capture.unexpectedOutboundOrigins) !==
        stableJson(originResult.unexpectedOutboundOrigins) ||
      stableJson(capture.rows) !== stableJson(originResult.rows)
    ) {
      throw new Error(`Network capture does not match ${observation.runId} ${originResult.origin}`);
    }
  }
  return { refs, packageBindingVerified: bindingRef !== null && bindingRef !== undefined };
}

export async function verifySupplementalRawArtifacts(observation) {
  const refs = supplementalArtifactRefs(observation);
  await verifyArtifactRefs(refs);
  const executionVerification = await verifySupplementalExecutionBindings(observation);
  refs.push(...executionVerification.refs);
  const planByRef = new Map();
  await verifyCwsAcquisitionArtifact(observation.product, observation.recordedDate);
  if (observation.cohort.listingArtifact !== null) {
    const listing = await readJsonArtifact(observation.cohort.listingArtifact);
    if (
      listing.schemaVersion !== '1.0.0' ||
      listing.evidenceType !== 'public-listing' ||
      listing.recordedDate !== observation.recordedDate ||
      listing.extensionId !== observation.cohort.listingExtensionId ||
      listing.currentPublicVersion !== observation.cohort.currentPublicVersion ||
      listing.publicListingClaimsInboundBlocking !==
        observation.cohort.publicListingClaimsInboundBlocking ||
      listing.testedTierProvidesInboundBlocking !==
        observation.cohort.testedTierProvidesInboundBlocking ||
      stableJson(listing.namedWebmailClients) !==
        stableJson(observation.cohort.namedWebmailClients) ||
      typeof listing.sourceUrl !== 'string' ||
      !listing.sourceUrl.startsWith('https://')
    ) {
      throw new Error(`Public-listing artifact does not match ${observation.runId}`);
    }
  }
  const privacy = observation.permissionAndDataMinimization;
  if (privacy.manifestArtifact !== null) {
    if (privacy.manifestArtifact.sha256 !== observation.product.manifestSha256) {
      throw new Error(
        `Manifest artifact is not the package-bound manifest for ${observation.runId}`,
      );
    }
    const manifest = await readJsonArtifact(privacy.manifestArtifact);
    if (
      manifest.version !== observation.product.version ||
      !sameStringSet(manifest.permissions ?? [], privacy.requiredPermissions) ||
      !sameStringSet(manifest.optional_permissions ?? [], privacy.optionalPermissions) ||
      !sameStringSet(manifest.host_permissions ?? [], privacy.requiredHostPermissions) ||
      !sameStringSet(manifest.optional_host_permissions ?? [], privacy.optionalHostPermissions)
    ) {
      throw new Error(
        `Manifest artifact does not match supplemental evidence ${observation.runId}`,
      );
    }
  }
  if (privacy.capture.artifact !== null) {
    await verifyEvidenceEnvelope(
      privacy.capture.artifact,
      'privacy-network-capture',
      observation,
      {
        extensionPagesCovered: privacy.capture.extensionPagesCovered,
        serviceWorkerCovered: privacy.capture.serviceWorkerCovered,
        contentPagesCovered: privacy.capture.contentPagesCovered,
        complete: privacy.capture.complete,
        outbound: privacy.capture.outbound,
      },
      privacy.capture.executionBindingId,
    );
  }
  for (const row of observation.realClientCoverage) {
    if (row.artifact === null) continue;
    const envelope = await verifyEvidenceEnvelope(
      row.artifact,
      'real-client-coverage',
      observation,
      withoutArtifactAndExecutionBinding(row),
      row.executionBindingId,
    );
    if (row.executionBindingId !== null && row.executionBindingId !== undefined) {
      const binding = executionVerification.bindingsById.get(row.executionBindingId);
      const sourceKey = stableJson(binding.producer.source);
      let plan = planByRef.get(sourceKey);
      if (plan === undefined) {
        plan = await readJsonArtifact(binding.producer.source);
        planByRef.set(sourceKey, plan);
      }
      validateLiveCoverageEvidenceEnvelope(envelope, {
        observation,
        facts: withoutArtifactAndExecutionBinding(row),
        binding,
        plan,
      });
    }
  }
  for (const row of observation.linkProtection) {
    if (row.artifact === null) continue;
    await verifyEvidenceEnvelope(
      row.artifact,
      'tracking-link-protection',
      observation,
      withoutArtifactAndExecutionBinding(row),
      row.executionBindingId,
    );
  }
  return {
    refs,
    verifiedExecutionBindingIds: executionVerification.verifiedExecutionBindingIds,
  };
}

export async function verifySupplementalExecutionBindings(observation) {
  const bindingRefs = observation.executionBindings ?? [];
  const bindings = [];
  const refs = [];
  const claims = supplementalExecutionClaims(observation);

  for (const bindingRef of bindingRefs) {
    const binding = await readJsonArtifact(bindingRef);
    validateSupplementalExecutionBinding(binding, observation);
    const bindingRefsToVerify = executionBindingRefs(binding);
    await verifyArtifactRefs(bindingRefsToVerify);
    refs.push(...bindingRefsToVerify);

    const prepared = await prepareExtensionPackage(
      resolveRepositoryArtifact(binding.packageArtifact.path),
      binding.product.packageSha256,
    );
    try {
      assertPreparedPackageMatchesExecutionBinding(binding, prepared);
    } finally {
      await prepared.cleanup();
    }

    bindings.push(binding);
  }

  return {
    refs,
    verifiedExecutionBindingIds: validateSupplementalExecutionClaimBindings(bindings, claims),
    bindingsById: new Map(bindings.map((binding) => [binding.bindingId, binding])),
  };
}

async function verifyCwsAcquisitionArtifact(product, recordedDate, { chromeVersion = null } = {}) {
  const ref = product.cwsAcquisitionArtifact;
  if (product.releaseStatus !== 'current-public') {
    if (ref !== null) {
      throw new Error('Release-candidate product cannot carry CWS current-public evidence');
    }
    return;
  }
  if (ref === null) throw new Error('Current-public product is missing CWS acquisition evidence');
  const evidence = await readJsonArtifact(ref);
  let requestUrl;
  let finalUrl;
  try {
    requestUrl = new URL(evidence.requestUrl);
    finalUrl = new URL(evidence.finalUrl);
  } catch {
    throw new Error('CWS acquisition evidence contains an invalid URL');
  }
  const retrievedAt = new Date(evidence.retrievedAt);
  if (
    evidence.schemaVersion !== '1.0.0' ||
    evidence.evidenceType !== 'chrome-web-store-current-public-acquisition' ||
    evidence.sourceAuthority !== 'chrome-web-store-update-service' ||
    evidence.recordedDate !== recordedDate ||
    Number.isNaN(retrievedAt.valueOf()) ||
    evidence.retrievedAt !== retrievedAt.toISOString() ||
    evidence.retrievedAt.slice(0, 10) !== recordedDate ||
    requestUrl.protocol !== 'https:' ||
    requestUrl.hostname !== 'clients2.google.com' ||
    requestUrl.pathname !== '/service/update2/crx' ||
    requestUrl.searchParams.get('response') !== 'redirect' ||
    requestUrl.searchParams.get('acceptformat') !== 'crx2,crx3' ||
    requestUrl.searchParams.get('x') !== `id=${product.extensionId}&uc` ||
    !requestUrl.searchParams.get('prodversion') ||
    (chromeVersion !== null && requestUrl.searchParams.get('prodversion') !== chromeVersion) ||
    finalUrl.protocol !== 'https:' ||
    !['clients2.google.com', 'clients2.googleusercontent.com'].includes(finalUrl.hostname) ||
    evidence.responseStatus !== 200 ||
    !['application/x-chrome-extension', 'application/octet-stream'].includes(
      evidence.responseHeaders?.contentType,
    ) ||
    !isNullableString(evidence.responseHeaders?.etag) ||
    !isNullableString(evidence.responseHeaders?.lastModified) ||
    evidence.extensionId !== product.extensionId ||
    evidence.version !== product.version ||
    evidence.packageSha256 !== product.packageSha256 ||
    evidence.packageFormat !== product.packageFormat ||
    stableJson(evidence.signature) !== stableJson(product.packageSignature) ||
    evidence.signature?.verified !== true
  ) {
    throw new Error(`CWS acquisition artifact does not match ${product.name} ${product.version}`);
  }
}

export async function verifyComparisonReviewArtifacts(review) {
  const refs = comparisonReviewArtifactRefs(review);
  await verifyArtifactRefs(refs);
  if (review.discoveryEvidence === null) return { refs };
  const evidence = await readJsonArtifact(review.discoveryEvidence);
  if (
    evidence.schemaVersion !== '1.0.0' ||
    evidence.evidenceType !== 'candidate-discovery' ||
    evidence.recordedDate !== review.recordedDate ||
    stableJson(evidence.candidateProductKeys) !== stableJson(review.candidateProductKeys) ||
    stableJson(evidence.referenceProductKeys) !== stableJson(review.referenceProductKeys)
  ) {
    throw new Error('Candidate discovery artifact does not match the comparison review');
  }
  return { refs };
}

async function verifyEvidenceEnvelope(ref, evidenceType, observation, facts, executionBindingId) {
  const evidence = await readJsonArtifact(ref);
  if (
    evidence.schemaVersion !== '1.0.0' ||
    evidence.evidenceType !== evidenceType ||
    evidence.runId !== observation.runId ||
    stableJson(evidence.product) !== stableJson(observation.product) ||
    stableJson(evidence.facts) !== stableJson(facts) ||
    (executionBindingId === null || executionBindingId === undefined
      ? evidence.executionBindingId !== null && evidence.executionBindingId !== undefined
      : evidence.executionBindingId !== executionBindingId)
  ) {
    throw new Error(
      `${evidenceType} artifact does not match supplemental evidence ${observation.runId}`,
    );
  }
  return evidence;
}

async function readJsonArtifact(ref) {
  if (ref === null || ref === undefined) throw new Error('Required semantic artifact is missing');
  try {
    return JSON.parse(await readFile(resolveRepositoryArtifact(ref.path), 'utf8'));
  } catch (error) {
    throw new Error(`Semantic artifact is not valid JSON (${ref.path}): ${error.message}`);
  }
}

function withoutArtifactAndExecutionBinding(row) {
  const facts = { ...row };
  delete facts.artifact;
  delete facts.executionBindingId;
  return facts;
}

function sameStringSet(left, right) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    stableJson([...new Set(left)].sort()) === stableJson([...new Set(right)].sort())
  );
}

export async function verifyArtifactRefs(refs) {
  for (const ref of refs) {
    const path = resolveRepositoryArtifact(ref.path);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`Artifact is not a regular non-symlink file: ${ref.path}`);
    }
    const canonical = await realpath(path);
    const canonicalRelative = relative(REPOSITORY_ROOT, canonical);
    if (canonicalRelative.startsWith('..') || canonicalRelative.startsWith('/')) {
      throw new Error(`Artifact resolves outside the repository: ${ref.path}`);
    }
    const actual = sha256(await readFile(path));
    if (actual !== ref.sha256) {
      throw new Error(
        `Artifact SHA-256 mismatch for ${ref.path}: expected ${ref.sha256}, got ${actual}`,
      );
    }
  }
}

function addArtifactPaths(target, refs) {
  for (const ref of refs) {
    if (ref.path.startsWith('benchmarks/email-tracker-blockers/results/artifacts/')) {
      if (ref.path.endsWith('/.gitkeep')) {
        throw new Error(`Benchmark placeholder cannot be used as evidence: ${ref.path}`);
      }
      target.add(ref.path);
    }
  }
}

export async function listRecursiveArtifactFiles(directory) {
  const result = [];
  async function visit(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = resolve(current, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(
          `Symlink is not allowed in benchmark artifacts: ${relative(REPOSITORY_ROOT, absolute)}`,
        );
      }
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) result.push(relative(REPOSITORY_ROOT, absolute));
    }
  }
  await visit(directory);
  return result;
}

function resolveRepositoryArtifact(path) {
  if (typeof path !== 'string' || path.startsWith('/') || path.split('/').includes('..')) {
    throw new Error(`Artifact path must be repository-relative: ${path}`);
  }
  return resolve(REPOSITORY_ROOT, path);
}

async function assertExactFile(path, expected) {
  let actual;
  try {
    actual = await readFile(path, 'utf8');
  } catch (error) {
    throw new Error(`Missing generated artifact ${path}: ${error.message}`);
  }
  if (actual !== expected) {
    throw new Error(`Generated artifact is stale: ${path}`);
  }
}

async function jsonFiles(directory) {
  const entries = await directoryEntries(directory);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new Error(
        `Symlink is not allowed in benchmark results: ${resolve(directory, entry.name)}`,
      );
    }
    if (entry.isDirectory()) {
      throw new Error(
        `Nested directories are not allowed in benchmark result inputs: ${resolve(directory, entry.name)}`,
      );
    }
  }
  const unexpectedFiles = entries.filter(
    (entry) => entry.isFile() && entry.name !== '.gitkeep' && !entry.name.endsWith('.json'),
  );
  if (unexpectedFiles.length > 0) {
    throw new Error(
      `Unexpected files in benchmark result inputs: ${unexpectedFiles
        .map((entry) => resolve(directory, entry.name))
        .join(', ')}`,
    );
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
}

export async function listFlatResultFiles(directory) {
  const entries = await directoryEntries(directory);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new Error(
        `Symlink is not allowed in benchmark results: ${resolve(directory, entry.name)}`,
      );
    }
    if (entry.isDirectory()) {
      throw new Error(
        `Nested directories are not allowed in generated benchmark reports: ${resolve(directory, entry.name)}`,
      );
    }
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function isNullableString(value) {
  return value === null || typeof value === 'string';
}

async function directoryEntries(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
