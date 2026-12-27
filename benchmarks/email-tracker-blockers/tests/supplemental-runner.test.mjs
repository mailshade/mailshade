import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { resolve } from 'node:path';
import { BENCHMARK_ROOT } from '../lib/common.mjs';
import {
  assertSupplementalPlanMatchesProduct,
  buildSupplementalExecutionBinding,
  evidenceEnvelope,
  pollExactNativePermissionPrompt,
  reportingValueObserved,
  sanitizedOutboundRows,
  selectIsolatedBrowserProcessId,
  selectSupplementalRunPlan,
  structuredRecordEvidence,
  validateNativePermissionPromptSnapshot,
} from '../lib/supplemental-runner.mjs';

const clientIds = ['gmail', 'outlook', 'microsoft365', 'superhuman', 'yahoo', 'protonmail'];
const planDocument = JSON.parse(
  await readFile(resolve(BENCHMARK_ROOT, 'config', 'supplemental-run-plans.v1.json'), 'utf8'),
);

test('selects strict product-specific supplemental execution plans', () => {
  const mailshade = selectSupplementalRunPlan(
    planDocument,
    'mailshade-1.0.8-supplemental-v1',
    clientIds,
  );
  assert.equal(mailshade.product.extensionId, 'opdjbaphkkfkngiaafcdaommanebfamn');
  assert.deepEqual(mailshade.supportedClients, clientIds);
  assert.equal(
    mailshade.extensionPages.find((page) => page.id === 'report').readySelector,
    '[data-testid="filter-bar"]',
  );
  assert.deepEqual(mailshade.reporting.inspectableLocalRecord, {
    pagePath: 'options.html',
    readySelector: '[data-testid="export-data-btn"]',
    evidenceSelector: null,
    valueKind: null,
    runtimeMessage: { type: 'data:export' },
    minimumBytes: 32,
    jsonArrayPath: 'mailshade.events',
    minimumItems: 1,
    resultKind: 'json',
  });
  assertSupplementalPlanMatchesProduct(mailshade, {
    extensionId: 'opdjbaphkkfkngiaafcdaommanebfamn',
    version: '1.0.8',
  });
  assert.throws(
    () =>
      assertSupplementalPlanMatchesProduct(mailshade, {
        extensionId: 'b'.repeat(32),
        version: '1.0.8',
      }),
    /does not match/,
  );
});

test('rejects duplicate, unknown and broadened plan rosters', () => {
  const duplicate = JSON.parse(JSON.stringify(planDocument));
  duplicate.plans.push(JSON.parse(JSON.stringify(duplicate.plans[0])));
  assert.throws(
    () => selectSupplementalRunPlan(duplicate, duplicate.plans[0].planId, clientIds),
    /Duplicate/,
  );

  const broadened = JSON.parse(JSON.stringify(planDocument));
  broadened.plans[0].supportedClients.push('invented-client');
  assert.throws(
    () => selectSupplementalRunPlan(broadened, broadened.plans[0].planId, clientIds),
    /invalid client roster/,
  );
  assert.throws(
    () => selectSupplementalRunPlan(planDocument, 'missing-plan', clientIds),
    /Unknown supplemental plan/,
  );

  const selfAttestedRecord = JSON.parse(JSON.stringify(planDocument));
  selfAttestedRecord.plans[0].reporting.inspectableLocalRecord.jsonArrayPath = null;
  assert.throws(
    () =>
      selectSupplementalRunPlan(selfAttestedRecord, selfAttestedRecord.plans[0].planId, clientIds),
    /invalid record probe/,
  );
});

test('binding id is fixed-point safe but setup and package bound', () => {
  const inputs = bindingInputs();
  const first = buildSupplementalExecutionBinding(inputs);
  const withEvidence = buildSupplementalExecutionBinding({
    ...inputs,
    evidenceArtifacts: [artifact('results/artifacts/evidence.json', 'b')],
  });
  assert.equal(first.bindingId, withEvidence.bindingId);
  assert.notEqual(
    first.bindingId,
    buildSupplementalExecutionBinding({
      ...inputs,
      setupEvidence: { runtimeReady: true, nonce: 'changed' },
    }).bindingId,
  );
  const changedObservation = JSON.parse(JSON.stringify(inputs.observation));
  changedObservation.product.packageSha256 = 'e'.repeat(64);
  assert.notEqual(
    first.bindingId,
    buildSupplementalExecutionBinding({ ...inputs, observation: changedObservation }).bindingId,
  );
});

test('unexpected outbound origins are classified fail closed', () => {
  assert.deepEqual(
    sanitizedOutboundRows(
      [
        { url: 'https://fixture.invalid/message' },
        { url: 'https://telemetry.example/collect?message=secret' },
        { url: 'https://telemetry.example/again' },
      ],
      ['https://fixture.invalid'],
    ),
    [
      {
        origin: 'https://telemetry.example',
        productControlled: true,
        dataClasses: ['message-content'],
        strictlyRequired: false,
        disclosed: false,
      },
    ],
  );
});

test('reporting probes and evidence envelopes remain fail closed', () => {
  assert.equal(reportingValueObserved('positive-number', ['0', ' 2 blocked']), true);
  assert.equal(reportingValueObserved('positive-number', ['0', 'none']), false);
  assert.equal(reportingValueObserved('non-empty', ['', ' activity ']), true);
  assert.equal(
    structuredRecordEvidence(
      { mailshade: { events: [{ id: 'controlled-event' }] } },
      'mailshade.events',
      1,
      32,
    ).observed,
    true,
  );
  for (const value of [
    { mailshade: { events: [] } },
    { mailshade: { events: 'self-attested' } },
    { mailshade: { wrong: [{ id: 'controlled-event' }] } },
  ]) {
    assert.equal(structuredRecordEvidence(value, 'mailshade.events', 1, 1).observed, false);
  }
  const inputs = bindingInputs();
  const binding = buildSupplementalExecutionBinding(inputs);
  const facts = { observed: true };
  const envelope = evidenceEnvelope({
    observation: inputs.observation,
    evidenceType: 'tracking-link-protection',
    bindingId: binding.bindingId,
    facts,
    evidence: { controlRequestObserved: true },
  });
  assert.equal(envelope.executionBindingId, binding.bindingId);
  assert.equal(envelope.product.packageSha256, 'a'.repeat(64));
  assert.deepEqual(envelope.facts, facts);
});

test('selects exactly one main browser process by executable and isolated profile', () => {
  const executable =
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  const profileDir = '/private/tmp/supplemental-run-profile-abc';
  const main = ` 123 ${executable} --user-data-dir=${profileDir} --no-first-run`;
  const helper = ` 124 ${executable} --type=renderer --user-data-dir=${profileDir}`;
  assert.equal(
    selectIsolatedBrowserProcessId(`${main}\n${helper}\n`, {
      chromeExecutable: executable,
      profileDir,
    }),
    123,
  );
  assert.throws(
    () => selectIsolatedBrowserProcessId(helper, { chromeExecutable: executable, profileDir }),
    /observed 0/,
  );
  assert.throws(
    () =>
      selectIsolatedBrowserProcessId(`${main}\n${main.replace('123', '125')}`, {
        chromeExecutable: executable,
        profileDir,
      }),
    /observed 2/,
  );
  assert.throws(
    () =>
      selectIsolatedBrowserProcessId(main, {
        chromeExecutable: executable,
        profileDir: '/private/tmp/wrong-profile',
      }),
    /observed 0/,
  );
});

test('accepts only one product-matched native sheet with exact Allow and Deny buttons', () => {
  const snapshot = {
    totalWindowCount: 2,
    matchingWindowCount: 1,
    matchingSheetCount: 1,
    productMatched: true,
    sheetDescription: 'Приложение "Mailshade" запросило дополнительные разрешения.',
    allowButtonNames: ['Разрешить'],
    denyButtonNames: ['Запретить'],
  };
  assert.equal(
    validateNativePermissionPromptSnapshot(snapshot, 'Mailshade').allowButtonName,
    'Разрешить',
  );
  for (const mutate of [
    (value) => ({ ...value, totalWindowCount: 0 }),
    (value) => ({ ...value, matchingWindowCount: 0 }),
    (value) => ({ ...value, matchingWindowCount: 2 }),
    (value) => ({ ...value, matchingSheetCount: 0 }),
    (value) => ({ ...value, matchingSheetCount: 2 }),
    (value) => ({ ...value, sheetDescription: 'Another extension' }),
    (value) => ({ ...value, allowButtonNames: [] }),
    (value) => ({ ...value, allowButtonNames: ['Allow', 'Allow'] }),
    (value) => ({ ...value, allowButtonNames: ['Continue'] }),
    (value) => ({ ...value, denyButtonNames: [] }),
  ]) {
    assert.throws(
      () => validateNativePermissionPromptSnapshot(mutate(snapshot), 'Mailshade'),
      /exact isolated Allow\/Deny sheet/,
    );
  }
});

test('bounded prompt poll accepts delayed appearance and rejects no-window or ambiguity', async () => {
  const ready = {
    totalWindowCount: 1,
    matchingWindowCount: 1,
    matchingSheetCount: 1,
    productMatched: true,
    sheetDescription: 'Mailshade requested additional permissions.',
    allowButtonNames: ['Allow'],
    denyButtonNames: ['Deny'],
  };
  const absent = {
    totalWindowCount: 0,
    matchingWindowCount: 0,
    matchingSheetCount: 0,
    productMatched: false,
    sheetDescription: '',
    allowButtonNames: [],
    denyButtonNames: [],
  };
  let clock = 0;
  let index = 0;
  const delayed = await pollExactNativePermissionPrompt({
    readSnapshot: () => [absent, { ...ready, allowButtonNames: [] }, ready][index++],
    productName: 'Mailshade',
    timeoutMs: 500,
    pollMs: 100,
    now: () => clock,
    pause: async (milliseconds) => {
      clock += milliseconds;
    },
  });
  assert.equal(delayed.pollCount, 3);
  assert.equal(delayed.elapsedMs, 200);

  clock = 0;
  await assert.rejects(
    pollExactNativePermissionPrompt({
      readSnapshot: () => absent,
      productName: 'Mailshade',
      timeoutMs: 200,
      pollMs: 100,
      now: () => clock,
      pause: async (milliseconds) => {
        clock += milliseconds;
      },
    }),
    /within 200ms/,
  );
  await assert.rejects(
    pollExactNativePermissionPrompt({
      readSnapshot: () => ({ ...ready, matchingWindowCount: 2 }),
      productName: 'Mailshade',
      timeoutMs: 200,
      pollMs: 100,
      now: () => 0,
      pause: async () => assert.fail('ambiguity must fail before sleeping'),
    }),
    /ambiguous/,
  );
});

function bindingInputs() {
  return {
    observation: {
      runId: 'product-1.0.0-supplemental-v1',
      recordedDate: '2026-08-16',
      product: {
        extensionId: 'a'.repeat(32),
        executedExtensionId: 'b'.repeat(32),
        version: '1.0.0',
        packageSha256: 'a'.repeat(64),
        packageFormat: 'zip',
        packageSignature: { verified: false, algorithm: null, publicKeySha256: null },
        manifestSha256: 'b'.repeat(64),
        unpackedSha256: 'c'.repeat(64),
      },
    },
    packageArtifact: artifact('results/artifacts/package.zip', 'a'),
    runner: artifact('bin/supplemental-runner.mjs', 'b'),
    driver: { id: 'driver-v1', ...artifact('drivers/product.mjs', 'c') },
    source: artifact('config/supplemental-run-plans.v1.json', 'd'),
    supplementalExecutedExtensionId: 'c'.repeat(32),
    setupEvidence: { runtimeReady: true },
  };
}

function artifact(suffix, fill) {
  return {
    path: `benchmarks/email-tracker-blockers/${suffix}`,
    sha256: fill.repeat(64),
  };
}
