#!/usr/bin/env node
/* global process */

import { readFile } from 'node:fs/promises';
import { arch, platform, release } from 'node:os';
import { resolve } from 'node:path';
import {
  BENCHMARK_ROOT,
  loadLockedCorpus,
  loadLockedMethodology,
  readJson,
  stableJson,
} from '../lib/common.mjs';
import { evaluateRun } from '../lib/evaluate.mjs';
import { createMailshadeSourceObservation } from '../lib/mailshade.mjs';
import { verifyGeneratedArtifacts } from '../lib/artifacts.mjs';
import { loadQualityInputs } from '../lib/quality-matrix.mjs';

const [command, ...rawArgs] = process.argv.slice(2);
const args = parseArgs(rawArgs);

try {
  if (command === 'check') {
    const corpusInfo = await loadLockedCorpus();
    const methodologyInfo = await loadLockedMethodology();
    const qualityInputs = await loadQualityInputs();
    for (const schema of [
      'corpus.schema.json',
      'methodology.schema.json',
      'observation.schema.json',
      'pixel-quality-corpus.schema.json',
      'pixel-quality-observation.schema.json',
      'supplemental-evidence.schema.json',
      'supplemental-execution-binding.schema.json',
      'supplemental-run-plan.schema.json',
      'invalidated-run-archive.schema.json',
      'invalidated-supplemental-archive.schema.json',
      'comparison-review.schema.json',
      'active-run-roster.schema.json',
      'cws-acquisition.schema.json',
      'link-pattern-evidence.schema.json',
      'cross-product-report.schema.json',
    ]) {
      await readJson(resolve(BENCHMARK_ROOT, 'schema', schema));
    }
    const generatedArtifacts = await verifyGeneratedArtifacts(qualityInputs);
    process.stdout.write(
      stableJson({
        status: 'ok',
        corpus: {
          id: corpusInfo.corpus.corpusId,
          sha256: corpusInfo.sha256,
          cases: corpusInfo.corpus.cases.length,
          clients: corpusInfo.corpus.clients.length,
        },
        methodology: {
          id: methodologyInfo.methodology.methodologyId,
          sha256: methodologyInfo.sha256,
          weightTotal: methodologyInfo.methodology.rubric.reduce(
            (total, dimension) => total + dimension.weight,
            0,
          ),
        },
        qualityCorpus: {
          id: qualityInputs.corpusInfo.corpus.corpusId,
          sha256: qualityInputs.corpusInfo.sha256,
          evidenceKind: qualityInputs.corpusInfo.corpus.evidenceKind,
          rankingEligible: qualityInputs.corpusInfo.corpus.rankingEligible,
          positives: qualityInputs.corpusInfo.corpus.positives.length,
          negatives: qualityInputs.corpusInfo.corpus.negatives.length,
        },
        conformanceCorpus: {
          id: qualityInputs.conformanceCorpusInfo.corpus.corpusId,
          sha256: qualityInputs.conformanceCorpusInfo.sha256,
          rankingEligible: qualityInputs.conformanceCorpusInfo.corpus.rankingEligible,
          positives: qualityInputs.conformanceCorpusInfo.corpus.positives.length,
          negatives: qualityInputs.conformanceCorpusInfo.corpus.negatives.length,
        },
        generatedArtifacts,
      }),
    );
  } else if (command === 'mailshade-source') {
    const corpusInfo = await loadLockedCorpus();
    const methodologyInfo = await loadLockedMethodology();
    const document = await createMailshadeSourceObservation({
      corpusInfo,
      methodologyInfo,
      recordedAt: args['recorded-at'] ?? new Date().toISOString(),
    });
    process.stdout.write(stableJson(document));
  } else if (command === 'evaluate') {
    if (!args.input) throw new Error('evaluate requires --input <observation.json>');
    const corpusInfo = await loadLockedCorpus();
    const methodologyInfo = await loadLockedMethodology();
    const document = JSON.parse(await readFile(resolve(args.input), 'utf8'));
    process.stdout.write(stableJson(evaluateRun(corpusInfo, methodologyInfo, document)));
  } else if (command === 'scaffold') {
    if (!args.name || !args.version) {
      throw new Error('scaffold requires --name <extension> --version <version>');
    }
    const corpusInfo = await loadLockedCorpus();
    const methodologyInfo = await loadLockedMethodology();
    const recordedAt = args['recorded-at'] ?? new Date().toISOString();
    const document = scaffoldObservation({ corpusInfo, methodologyInfo, args, recordedAt });
    process.stdout.write(stableJson(document));
  } else {
    usage();
    process.exitCode = 1;
  }
} catch (error) {
  process.stderr.write(`benchmark: ${error.message}\n`);
  process.exitCode = 1;
}

function scaffoldObservation({ corpusInfo, methodologyInfo, args, recordedAt }) {
  return {
    $schema: '../schema/observation.schema.json',
    schemaVersion: '1.0.0',
    runId: `${slug(args.name)}-${recordedAt.slice(0, 10)}-unrecorded`,
    recordedAt,
    executionMode: 'browser-network',
    corpus: { id: corpusInfo.corpus.corpusId, sha256: corpusInfo.sha256 },
    methodology: {
      id: methodologyInfo.methodology.methodologyId,
      sha256: methodologyInfo.sha256,
    },
    setup: {
      profile: 'fresh-temporary',
      activationMode: args['activation-mode'] ?? 'unknown',
      accessTier: args['access-tier'] ?? 'unknown',
      qualifiers: [args['setup-qualifier'] ?? 'Setup evidence not recorded'],
      readinessProof: args['readiness-proof'] ?? 'Readiness evidence not recorded',
      runtimeReady: null,
      driver: null,
      evidence: null,
      evidenceSha256: null,
    },
    extension: {
      name: args.name,
      version: args.version,
      extensionId: args['extension-id'] ?? null,
      packageSha256: args['package-sha256'] ?? null,
      packageFormat: null,
      packageTreeBound: null,
      executedExtensionId: null,
      sourceRevision: null,
      sourceBundleSha256: null,
      sourceDirty: null,
      acquisition: args.acquisition ?? null,
    },
    environment: {
      chromeVersion: args['chrome-version'] ?? null,
      osName: args['os-name'] ?? (platform() === 'darwin' ? 'macOS' : platform()),
      osVersion: args['os-version'] ?? release(),
      architecture: args.architecture ?? arch(),
    },
    observations: corpusInfo.corpus.cases.flatMap((testCase) =>
      corpusInfo.corpus.clients.map((client) => ({
        caseId: testCase.id,
        clientId: client.id,
        supported: null,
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
      })),
    ),
  };
}

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const key = values[index];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument ${key}`);
    const value = values[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    parsed[key.slice(2)] = value;
    index += 1;
  }
  return parsed;
}

function slug(value) {
  return (
    value
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-|-$/g, '') || 'extension'
  );
}

function usage() {
  process.stderr.write(`Usage:
  node benchmarks/email-tracker-blockers/bin/benchmark.mjs check
  node benchmarks/email-tracker-blockers/bin/benchmark.mjs mailshade-source [--recorded-at ISO]
  node benchmarks/email-tracker-blockers/bin/benchmark.mjs evaluate --input observation.json
  node benchmarks/email-tracker-blockers/bin/benchmark.mjs scaffold --name NAME --version VERSION [metadata flags]
`);
}
