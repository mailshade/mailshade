#!/usr/bin/env node
/* global process */

import { readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { REPOSITORY_ROOT, sha256, stableJson } from '../lib/common.mjs';
import {
  compareQualityReports,
  evaluateQualityObservation,
  loadQualityInputs,
  qualityReportCsv,
} from '../lib/quality-matrix.mjs';
import { evaluateSupplementalEvidence } from '../lib/supplemental.mjs';
import {
  ACTIVE_RUN_ROSTER_PATH,
  loadActiveRunRoster,
  verifyComparisonReviewArtifacts,
  verifyQualityRawArtifacts,
  verifySupplementalRawArtifacts,
} from '../lib/artifacts.mjs';

const [command, ...values] = process.argv.slice(2);
const args = parseArgs(values);

try {
  const inputs = await loadQualityInputs();
  const { corpusInfo, methodologyInfo } = inputs;
  if (command === 'check') {
    await emit(
      {
        status: 'ok',
        corpus: {
          id: corpusInfo.corpus.corpusId,
          sha256: corpusInfo.sha256,
          positives: corpusInfo.corpus.positives.length,
          negatives: corpusInfo.corpus.negatives.length,
          benignLinks: corpusInfo.corpus.linkBenignNegatives.length,
          familyCount: new Set(
            [...corpusInfo.corpus.positives, ...corpusInfo.corpus.negatives].map(
              (row) => row.familyId,
            ),
          ).size,
        },
        conformanceCorpus: {
          id: inputs.conformanceCorpusInfo.corpus.corpusId,
          sha256: inputs.conformanceCorpusInfo.sha256,
          rankingEligible: inputs.conformanceCorpusInfo.corpus.rankingEligible,
          positives: inputs.conformanceCorpusInfo.corpus.positives.length,
          negatives: inputs.conformanceCorpusInfo.corpus.negatives.length,
        },
      },
      args.output,
    );
  } else if (command === 'evaluate') {
    if (!args.input) throw new Error('evaluate requires --input');
    const observation = JSON.parse(await readFile(resolve(args.input), 'utf8'));
    const verification = await verifyQualityRawArtifacts(observation);
    await emit(
      evaluateQualityObservation(corpusInfo, methodologyInfo, observation, {
        artifactsVerified: true,
        packageBindingVerified: verification.packageBindingVerified,
      }),
      args.output,
    );
  } else if (command === 'csv') {
    if (!args.input) throw new Error('csv requires --input observation.json');
    const observation = JSON.parse(await readFile(resolve(args.input), 'utf8'));
    const verification = await verifyQualityRawArtifacts(observation);
    const report = evaluateQualityObservation(corpusInfo, methodologyInfo, observation, {
      artifactsVerified: true,
      packageBindingVerified: verification.packageBindingVerified,
    });
    const csv = qualityReportCsv(report);
    if (args.output) await writeFile(resolve(args.output), csv);
    else process.stdout.write(csv);
  } else if (command === 'supplemental') {
    if (!args.input) throw new Error('supplemental requires --input evidence.json');
    const observation = JSON.parse(await readFile(resolve(args.input), 'utf8'));
    const verification = await verifySupplementalRawArtifacts(observation);
    await emit(
      evaluateSupplementalEvidence(inputs, observation, {
        artifactsVerified: true,
        verifiedExecutionBindingIds: verification.verifiedExecutionBindingIds,
      }),
      args.output,
    );
  } else if (command === 'compare') {
    if (!args.inputs)
      throw new Error('compare requires --inputs observation-a.json,observation-b.json');
    const observationEntries = await Promise.all(
      args.inputs
        .split(',')
        .map((path) => path.trim())
        .filter(Boolean)
        .map(async (path) => {
          const absolute = resolve(path);
          const raw = await readFile(absolute);
          const observation = JSON.parse(raw.toString('utf8'));
          const verification = await verifyQualityRawArtifacts(observation);
          return {
            path: relative(REPOSITORY_ROOT, absolute),
            sha256: sha256(raw),
            observation,
            report: evaluateQualityObservation(corpusInfo, methodologyInfo, observation, {
              artifactsVerified: true,
              packageBindingVerified: verification.packageBindingVerified,
            }),
          };
        }),
    );
    const supplementEntries = args['supplemental-inputs']
      ? await Promise.all(
          args['supplemental-inputs']
            .split(',')
            .map((path) => path.trim())
            .filter(Boolean)
            .map(async (path) => {
              const absolute = resolve(path);
              const raw = await readFile(absolute);
              const observation = JSON.parse(raw.toString('utf8'));
              const verification = await verifySupplementalRawArtifacts(observation);
              return {
                path: relative(REPOSITORY_ROOT, absolute),
                sha256: sha256(raw),
                observation,
                report: evaluateSupplementalEvidence(inputs, observation, {
                  artifactsVerified: true,
                  verifiedExecutionBindingIds: verification.verifiedExecutionBindingIds,
                }),
              };
            }),
        )
      : [];
    let comparisonReviewEntry = null;
    if (args['comparison-review']) {
      const absolute = resolve(args['comparison-review']);
      const raw = await readFile(absolute);
      const review = JSON.parse(raw.toString('utf8'));
      await verifyComparisonReviewArtifacts(review);
      comparisonReviewEntry = {
        path: relative(REPOSITORY_ROOT, absolute),
        sha256: sha256(raw),
        review,
      };
    }
    let active = null;
    if (args['active-run-roster']) {
      if (resolve(args['active-run-roster']) !== ACTIVE_RUN_ROSTER_PATH) {
        throw new Error(
          'compare --active-run-roster must use benchmarks/email-tracker-blockers/results/active-run-roster.json',
        );
      }
      active = await loadActiveRunRoster({
        observations: observationEntries,
        supplements: supplementEntries,
        comparisonReviews: comparisonReviewEntry === null ? [] : [comparisonReviewEntry],
      });
      if (active === null) throw new Error('Active run roster is missing');
    }
    const reports = (active?.observations ?? observationEntries).map((row) => row.report);
    const supplements = (active?.supplements ?? supplementEntries).map((row) => row.report);
    const comparisonReview =
      active?.comparisonReview?.review ?? comparisonReviewEntry?.review ?? null;
    await emit(
      compareQualityReports(reports, {
        supplements,
        comparisonReview,
        inputs,
        comparisonArtifactsVerified: comparisonReview !== null,
        activeRunRoster: active?.binding ?? null,
        activeRunRosterVerified: active !== null,
      }),
      args.output,
    );
  } else {
    throw new Error('Use check, evaluate, csv, supplemental or compare');
  }
} catch (error) {
  process.stderr.write(`quality-matrix: ${error.message}\n`);
  process.exitCode = 1;
}

async function emit(value, output) {
  const serialized = stableJson(value);
  if (output) await writeFile(resolve(output), serialized);
  else process.stdout.write(serialized);
}

function parseArgs(tokens) {
  const result = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index];
    const value = tokens[index + 1];
    if (!key?.startsWith('--') || !value) throw new Error(`Invalid argument ${key ?? ''}`);
    result[key.slice(2)] = value;
  }
  return result;
}
