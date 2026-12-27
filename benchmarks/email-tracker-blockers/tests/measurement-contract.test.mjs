import assert from 'node:assert/strict';
import test from 'node:test';
import { measurement as hybridMeasurement } from '../drivers/email-tracker-pixelblock-5.0.58-default-free.mjs';
import {
  assertMeasurementClientRoster,
  normalizeMeasurementContract,
  readinessSelectorForClient,
} from '../lib/browser-package.mjs';

const CLIENTS = ['gmail', 'outlook', 'microsoft365', 'superhuman', 'yahoo', 'protonmail'];
const READY = 'html[data-emailtracker-initialized="1"]';

test('hybrid driver binds readiness to packaged content-script clients without disabling calibration', () => {
  const contract = normalizeMeasurementContract(hybridMeasurement);
  assert.doesNotThrow(() => assertMeasurementClientRoster(contract, CLIENTS));
  assert.equal(contract.requirePositiveCalibration, true);
  assert.equal(contract.selector.includes('.emailtracker_detector_icon'), true);
  for (const clientId of ['gmail', 'outlook', 'microsoft365', 'yahoo']) {
    assert.equal(readinessSelectorForClient(contract, clientId), READY);
  }
  for (const clientId of ['superhuman', 'protonmail']) {
    assert.equal(readinessSelectorForClient(contract, clientId), null);
  }
});

test('per-client readiness fails closed on missing, extra or duplicate roster entries', () => {
  const contract = normalizeMeasurementContract(hybridMeasurement);
  assert.throws(
    () =>
      assertMeasurementClientRoster(
        contract,
        CLIENTS.filter((id) => id !== 'protonmail'),
      ),
    /must exactly match/,
  );
  assert.throws(
    () => assertMeasurementClientRoster(contract, [...CLIENTS, 'invented-client']),
    /must exactly match/,
  );
  assert.throws(
    () => assertMeasurementClientRoster(contract, [...CLIENTS, 'gmail']),
    /must exactly match/,
  );
  assert.throws(
    () => readinessSelectorForClient(contract, 'invented-client'),
    /no readiness contract/,
  );
});

test('measurement contract rejects ambiguous global/per-client readiness and malformed selectors', () => {
  assert.throws(
    () =>
      normalizeMeasurementContract({
        ...hybridMeasurement,
        readinessSelector: READY,
      }),
    /invalid measurement contract/,
  );
  assert.throws(
    () =>
      normalizeMeasurementContract({
        ...hybridMeasurement,
        readinessSelectorsByClient: { ...hybridMeasurement.readinessSelectorsByClient, gmail: '' },
      }),
    /invalid measurement contract/,
  );
  assert.throws(
    () => normalizeMeasurementContract({ ...hybridMeasurement, unboundField: true }),
    /invalid measurement contract/,
  );
});

test('legacy global readiness normalizes to an explicit null per-client map', () => {
  const contract = normalizeMeasurementContract({
    mode: 'selector-fingerprint',
    selector: '.global-detector',
    readinessSelector: 'html[data-ready="1"]',
    requirePositiveCalibration: true,
  });
  assert.equal(contract.readinessSelectorsByClient, null);
  assert.equal(readinessSelectorForClient(contract, 'any-client'), 'html[data-ready="1"]');
  assert.doesNotThrow(() => assertMeasurementClientRoster(contract, CLIENTS));
});
