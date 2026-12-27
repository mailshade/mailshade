import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_DYNAMIC_RULE_COUNT,
  buildSettingsSnapshot,
  validateTrockerRuntime,
} from '../product-adapter.mjs';
import {
  calibrationCandidates,
  calibrationAttempts,
  canonicalJson,
  canonicalSha256,
  normalizePermissions,
  assertSafeCalibrationUrl,
} from '../lib/evidence.mjs';

test('descriptor names the sealed package schema and local entrypoint', async () => {
  const descriptor = JSON.parse(
    await readFile(fileURLToPath(new URL('../driver.json', import.meta.url)), 'utf8'),
  );
  assert.deepEqual(descriptor, {
    schema_version: 'mailshade.setup-driver-package.v2',
    entrypoint: 'run.mjs',
  });
});

test('canonical JSON recursively sorts object keys but preserves array order', () => {
  assert.equal(canonicalJson({ z: 1, a: { y: 2, b: [3, 1] } }), '{"a":{"b":[3,1],"y":2},"z":1}');
  assert.match(canonicalSha256({ b: true, a: false }), /^[0-9a-f]{64}$/);
});

test('permission snapshot is complete, deduplicated, and JavaScript-sorted', () => {
  assert.deepEqual(
    normalizePermissions({
      permissions: ['storage', 'alarms', 'storage'],
      origins: ['https://z.example/*', 'https://a.example/*', 'https://a.example/*'],
    }),
    {
      origins: ['https://a.example/*', 'https://z.example/*'],
      permissions: ['alarms', 'storage'],
    },
  );
});

test('calibration candidates use only compatible permitted clients', () => {
  const attempts = calibrationAttempts(
    [
      {
        id: 7,
        action: { type: 'block' },
        condition: {
          urlFilter: '||tracker.example^',
          resourceTypes: ['image'],
          initiatorDomains: ['mail.google.com'],
        },
      },
    ],
    [
      { id: 'gmail', origin: 'https://mail.google.com' },
      { id: 'outlook', origin: 'https://outlook.live.com' },
    ],
    'b'.repeat(64),
  );
  assert.ok(attempts.length > 0);
  assert.ok(attempts.every((attempt) => attempt.client.id === 'gmail'));
  assert.ok(
    attempts.every((attempt) => new URL(attempt.imageUrl).hostname.endsWith('tracker.example')),
  );
});

test('calibration excludes synthetic URLs under scored client hosts', () => {
  const attempts = calibrationAttempts(
    [
      {
        id: 8,
        action: { type: 'block' },
        condition: { urlFilter: '||mail.google.com^', resourceTypes: ['image'] },
      },
    ],
    [{ id: 'gmail-web', origin: 'https://mail.google.com' }],
    'e'.repeat(64),
  );
  assert.deepEqual(attempts, []);
});

test('regex-only DNR rules yield HTTPS calibration candidates without network access', () => {
  const candidates = calibrationCandidates(
    {
      condition: { regexFilter: '^https?://tracker\\.example/(?:open|pixel)\\.gif$' },
    },
    'c'.repeat(64),
  );
  assert.ok(
    candidates.includes(
      `https://setup-${'c'.repeat(12)}.tracker.example/setup-${'c'.repeat(12)}.gif`,
    ),
  );
});

test('calibration URLs bind the nonce and reject noncanonical components', () => {
  const nonce = 'd'.repeat(64);
  const url = `https://setup-${nonce.slice(0, 12)}.tracker.example/setup-${nonce.slice(0, 12)}.gif`;
  assert.equal(assertSafeCalibrationUrl(url, nonce), url);
  assert.throws(() => assertSafeCalibrationUrl(`${url}?token=value`, nonce));
  assert.throws(() => assertSafeCalibrationUrl('https://tracker.example/open.gif', nonce));
});

test('Trocker validation preserves exact default/free DNR counts without mutation', () => {
  const dynamicRules = Array.from({ length: EXPECTED_DYNAMIC_RULE_COUNT }, (_, index) => ({
    id: index + 1,
    action: { type: 'block' },
    condition: { urlFilter: `||tracker-${index + 1}.example^`, resourceTypes: ['image'] },
  }));
  const runtime = {
    dynamicRules: [...dynamicRules].reverse(),
    enabledStaticRulesets: ['ruleset-two', 'ruleset-one'],
    permissions: {
      permissions: ['declarativeNetRequest', 'storage'],
      origins: ['https://mail.google.com/*'],
    },
  };
  assert.deepEqual(validateTrockerRuntime(runtime).permissions.permissions, [
    'declarativeNetRequest',
    'storage',
  ]);
  const settings = buildSettingsSnapshot(runtime);
  assert.equal(settings.dynamic_rules.length, EXPECTED_DYNAMIC_RULE_COUNT);
  assert.equal(settings.dynamic_rules[0].id, 1);
  assert.deepEqual(settings.enabled_static_rulesets, ['ruleset-one', 'ruleset-two']);
});
