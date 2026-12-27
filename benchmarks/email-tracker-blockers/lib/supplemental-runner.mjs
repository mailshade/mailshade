/* global Buffer */

import { sha256, stableJson } from './common.mjs';
import {
  SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
  supplementalExecutionBindingId,
} from './supplemental-execution.mjs';

const PLAN_KEYS = [
  'extensionPages',
  'perMessageCaseId',
  'planId',
  'product',
  'reporting',
  'supportedClients',
];

export function selectSupplementalRunPlan(document, planId, lockedClientIds) {
  assertExactKeys(document, ['plans', 'schemaVersion'], 'Supplemental run plan document');
  if (document.schemaVersion !== '1.0.0' || !Array.isArray(document.plans)) {
    throw new Error('Supplemental run plan document is invalid');
  }
  const ids = new Set();
  for (const plan of document.plans) {
    validatePlan(plan, lockedClientIds);
    if (ids.has(plan.planId)) throw new Error(`Duplicate supplemental plan ${plan.planId}`);
    ids.add(plan.planId);
  }
  const selected = document.plans.find((plan) => plan.planId === planId);
  if (!selected) throw new Error(`Unknown supplemental plan ${planId}`);
  return JSON.parse(JSON.stringify(selected));
}

export function assertSupplementalPlanMatchesProduct(plan, product) {
  if (
    plan.product.extensionId !== product.extensionId ||
    plan.product.version !== product.version
  ) {
    throw new Error('Supplemental run plan does not match the exact product identity');
  }
}

export function reportingValueObserved(valueKind, values) {
  if (!Array.isArray(values) || values.length === 0) return false;
  if (valueKind === 'non-empty') return values.some((value) => value.trim() !== '');
  if (valueKind === 'positive-number') {
    return values.some((value) => {
      const number = Number.parseFloat(value.replaceAll(/[^0-9.+-]/g, ''));
      return Number.isFinite(number) && number > 0;
    });
  }
  throw new Error(`Unknown reporting value kind ${valueKind}`);
}

export function structuredRecordEvidence(value, jsonArrayPath, minimumItems, minimumBytes) {
  const text = stableJson(value);
  const items = valueAtJsonPath(value, jsonArrayPath);
  return {
    text,
    observed:
      Buffer.byteLength(text) >= minimumBytes &&
      Array.isArray(items) &&
      items.length >= minimumItems,
  };
}

export function selectIsolatedBrowserProcessId(psOutput, { chromeExecutable, profileDir }) {
  if (
    typeof psOutput !== 'string' ||
    !isNonEmptyString(chromeExecutable) ||
    !isNonEmptyString(profileDir)
  ) {
    throw new Error('Isolated browser process selection inputs are invalid');
  }
  const profileArgument = `--user-data-dir=${profileDir}`;
  const matches = psOutput
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*(\d+)\s+(.+)$/))
    .filter(Boolean)
    .map((match) => ({ pid: Number.parseInt(match[1], 10), command: match[2] }))
    .filter(({ command }) => {
      const exactExecutable =
        command === chromeExecutable || command.startsWith(`${chromeExecutable} `);
      return (
        exactExecutable &&
        command.split(/\s+/).includes(profileArgument) &&
        !/(?:^|\s)--type(?:=|\s|$)/.test(command)
      );
    });
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly one isolated browser process for the exact executable/profile; observed ${matches.length}`,
    );
  }
  return matches[0].pid;
}

export function validateNativePermissionPromptSnapshot(snapshot, productName) {
  assertExactKeys(
    snapshot,
    [
      'allowButtonNames',
      'denyButtonNames',
      'matchingSheetCount',
      'matchingWindowCount',
      'productMatched',
      'sheetDescription',
      'totalWindowCount',
    ],
    'Native permission prompt snapshot',
  );
  const allowedNames = new Set(['Allow', 'Разрешить']);
  const deniedNames = new Set(['Deny', 'Запретить']);
  if (
    !isNonEmptyString(productName) ||
    !Number.isInteger(snapshot.totalWindowCount) ||
    snapshot.totalWindowCount < 1 ||
    snapshot.matchingWindowCount !== 1 ||
    snapshot.matchingSheetCount !== 1 ||
    snapshot.productMatched !== true ||
    !isNonEmptyString(snapshot.sheetDescription) ||
    !snapshot.sheetDescription.includes(productName) ||
    !Array.isArray(snapshot.allowButtonNames) ||
    snapshot.allowButtonNames.length !== 1 ||
    !allowedNames.has(snapshot.allowButtonNames[0]) ||
    !Array.isArray(snapshot.denyButtonNames) ||
    snapshot.denyButtonNames.length !== 1 ||
    !deniedNames.has(snapshot.denyButtonNames[0])
  ) {
    throw new Error('Native permission prompt snapshot is not an exact isolated Allow/Deny sheet');
  }
  return {
    sheetDescription: snapshot.sheetDescription,
    allowButtonName: snapshot.allowButtonNames[0],
    denyButtonName: snapshot.denyButtonNames[0],
  };
}

export async function pollExactNativePermissionPrompt({
  readSnapshot,
  productName,
  timeoutMs,
  pollMs,
  now,
  pause,
}) {
  if (
    typeof readSnapshot !== 'function' ||
    typeof now !== 'function' ||
    typeof pause !== 'function' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 0 ||
    !Number.isInteger(pollMs) ||
    pollMs < 1
  ) {
    throw new Error('Native permission prompt poll inputs are invalid');
  }
  const startedAt = now();
  let pollCount = 0;
  while (true) {
    pollCount += 1;
    const snapshot = await readSnapshot();
    if (
      snapshot?.matchingWindowCount > 1 ||
      snapshot?.matchingSheetCount > 1 ||
      snapshot?.allowButtonNames?.length > 1 ||
      snapshot?.denyButtonNames?.length > 1
    ) {
      throw new Error('Native permission prompt state is ambiguous');
    }
    try {
      const validated = validateNativePermissionPromptSnapshot(snapshot, productName);
      return { snapshot, validated, pollCount, elapsedMs: now() - startedAt };
    } catch (error) {
      const pending =
        snapshot?.matchingWindowCount === 0 ||
        snapshot?.matchingSheetCount === 0 ||
        snapshot?.allowButtonNames?.length === 0 ||
        snapshot?.denyButtonNames?.length === 0;
      const elapsedMs = now() - startedAt;
      if (!pending) throw error;
      if (elapsedMs >= timeoutMs) {
        throw new Error(
          `Native permission prompt did not reach one exact Allow/Deny sheet within ${timeoutMs}ms; last=${stableJson(
            {
              totalWindowCount: snapshot?.totalWindowCount,
              matchingWindowCount: snapshot?.matchingWindowCount,
              matchingSheetCount: snapshot?.matchingSheetCount,
              productMatched: snapshot?.productMatched,
              allowButtonNames: snapshot?.allowButtonNames,
              denyButtonNames: snapshot?.denyButtonNames,
            },
          )}`,
        );
      }
      await pause(Math.min(pollMs, timeoutMs - elapsedMs));
    }
  }
}

export function buildSupplementalExecutionBinding({
  observation,
  packageArtifact,
  runner,
  driver,
  source,
  supplementalExecutedExtensionId,
  setupEvidence,
  evidenceArtifacts = [],
}) {
  const binding = {
    $schema: SUPPLEMENTAL_EXECUTION_SCHEMA_ID,
    bindingId: '',
    evidenceArtifacts,
    evidenceType: 'supplemental-execution-binding',
    packageArtifact,
    producer: { driver, runner, source },
    product: {
      extensionId: observation.product.extensionId,
      manifestSha256: observation.product.manifestSha256,
      packageFormat: observation.product.packageFormat,
      packageSha256: observation.product.packageSha256,
      packageSignature: observation.product.packageSignature,
      unpackedSha256: observation.product.unpackedSha256,
      version: observation.product.version,
    },
    recordedDate: observation.recordedDate,
    runId: observation.runId,
    runtime: {
      observationMethod: 'chrome-extension-runtime-url',
      sourceExecutedExtensionId: observation.product.executedExtensionId,
      supplementalExecutedExtensionId,
    },
    schemaVersion: '1.0.0',
    setupEvidence,
    setupEvidenceSha256: sha256(stableJson(setupEvidence)),
  };
  binding.bindingId = supplementalExecutionBindingId(binding);
  return binding;
}

export function evidenceEnvelope({ observation, evidenceType, bindingId, facts, evidence }) {
  return {
    schemaVersion: '1.0.0',
    evidenceType,
    executionBindingId: bindingId,
    runId: observation.runId,
    product: observation.product,
    facts,
    evidence,
  };
}

export function sanitizedOutboundRows(requests, allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  const byOrigin = new Map();
  for (const request of requests) {
    let parsed;
    try {
      parsed = new URL(request.url);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || allowed.has(parsed.origin)) continue;
    byOrigin.set(parsed.origin, {
      origin: parsed.origin,
      productControlled: true,
      dataClasses: ['message-content'],
      strictlyRequired: false,
      disclosed: false,
    });
  }
  return [...byOrigin.values()].sort((left, right) => left.origin.localeCompare(right.origin));
}

function validatePlan(plan, lockedClientIds) {
  assertExactKeys(plan, PLAN_KEYS, 'Supplemental run plan');
  assertExactKeys(plan.product, ['extensionId', 'version'], 'Supplemental plan product');
  if (
    !/^[a-z0-9]+(?:[a-z0-9._-]*[a-z0-9])?$/.test(plan.planId ?? '') ||
    !/^[a-p]{32}$/.test(plan.product.extensionId ?? '') ||
    typeof plan.product.version !== 'string' ||
    plan.product.version.trim() === '' ||
    typeof plan.perMessageCaseId !== 'string' ||
    plan.perMessageCaseId.trim() === ''
  ) {
    throw new Error('Supplemental run plan header is invalid');
  }
  const locked = new Set(lockedClientIds);
  if (
    !Array.isArray(plan.supportedClients) ||
    plan.supportedClients.length === 0 ||
    new Set(plan.supportedClients).size !== plan.supportedClients.length ||
    plan.supportedClients.some((clientId) => !locked.has(clientId))
  ) {
    throw new Error(`Supplemental plan ${plan.planId} has an invalid client roster`);
  }
  if (!Array.isArray(plan.extensionPages) || plan.extensionPages.length === 0) {
    throw new Error(`Supplemental plan ${plan.planId} must cover extension pages`);
  }
  const pageIds = new Set();
  for (const page of plan.extensionPages) {
    assertExactKeys(page, ['id', 'path', 'readySelector'], 'Supplemental extension page');
    if (
      !/^[a-z][a-z0-9-]*$/.test(page.id ?? '') ||
      !isSafePackagePath(page.path) ||
      typeof page.readySelector !== 'string' ||
      page.readySelector.trim() === '' ||
      pageIds.has(page.id)
    ) {
      throw new Error(`Supplemental plan ${plan.planId} has an invalid extension page`);
    }
    pageIds.add(page.id);
  }
  assertExactKeys(
    plan.reporting,
    ['inspectableLocalRecord', 'retainedLocalHistory'],
    'Supplemental reporting plan',
  );
  const history = plan.reporting.retainedLocalHistory;
  assertExactKeys(
    history,
    ['evidenceSelector', 'pagePath', 'readySelector', 'valueKind'],
    'Supplemental history plan',
  );
  if (
    !isSafePackagePath(history.pagePath) ||
    !['non-empty', 'positive-number'].includes(history.valueKind) ||
    [history.readySelector, history.evidenceSelector].some(
      (value) => typeof value !== 'string' || value.trim() === '',
    )
  ) {
    throw new Error(`Supplemental plan ${plan.planId} has an invalid history probe`);
  }
  const record = plan.reporting.inspectableLocalRecord;
  assertExactKeys(
    record,
    [
      'evidenceSelector',
      'jsonArrayPath',
      'minimumBytes',
      'minimumItems',
      'pagePath',
      'readySelector',
      'resultKind',
      'runtimeMessage',
      'valueKind',
    ],
    'Supplemental record plan',
  );
  if (
    !isSafePackagePath(record.pagePath) ||
    typeof record.readySelector !== 'string' ||
    record.readySelector.trim() === '' ||
    !(record.evidenceSelector === null || isNonEmptyString(record.evidenceSelector)) ||
    !(
      ['non-empty', 'positive-number', null].includes(record.valueKind) &&
      (record.evidenceSelector === null) === (record.valueKind === null)
    ) ||
    !(record.runtimeMessage === null || isJsonObject(record.runtimeMessage)) ||
    !Number.isInteger(record.minimumBytes) ||
    record.minimumBytes < 0 ||
    !(record.jsonArrayPath === null || isJsonPath(record.jsonArrayPath)) ||
    !Number.isInteger(record.minimumItems) ||
    record.minimumItems < 0 ||
    !['csv', 'json', 'png', 'diagnostic-json'].includes(record.resultKind) ||
    (record.resultKind === 'csv' &&
      (record.runtimeMessage === null ||
        record.evidenceSelector !== null ||
        record.jsonArrayPath !== null ||
        record.minimumItems !== 0)) ||
    (record.resultKind === 'json' &&
      (record.runtimeMessage === null ||
        record.evidenceSelector !== null ||
        record.jsonArrayPath === null ||
        record.minimumItems < 1)) ||
    (record.resultKind === 'png' &&
      (record.runtimeMessage !== null ||
        record.evidenceSelector === null ||
        record.jsonArrayPath !== null ||
        record.minimumItems !== 0)) ||
    (record.resultKind === 'diagnostic-json' &&
      (record.runtimeMessage !== null ||
        record.evidenceSelector !== null ||
        record.jsonArrayPath !== null ||
        record.minimumItems !== 0))
  ) {
    throw new Error(`Supplemental plan ${plan.planId} has an invalid record probe`);
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isJsonPath(value) {
  return /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/.test(value ?? '');
}

function valueAtJsonPath(value, path) {
  if (!isJsonPath(path)) return undefined;
  return path.split('.').reduce((current, key) => {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    return current[key];
  }, value);
}

function isSafePackagePath(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.startsWith('/') &&
    !value.split('/').includes('..') &&
    /^[A-Za-z0-9._/-]+$/.test(value)
  );
}

function isJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertExactKeys(value, expected, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    stableJson(Object.keys(value).sort()) !== stableJson([...expected].sort())
  ) {
    throw new Error(`${label} has unexpected or missing fields`);
  }
}
