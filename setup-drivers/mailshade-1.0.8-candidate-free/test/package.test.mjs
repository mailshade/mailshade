import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_ORIGINS,
  buildSettingsSnapshot,
  validateMailshadeRuntime,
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

test('calibration candidates remain case-blind and are tied to blocking rules', () => {
  const attempts = calibrationAttempts(
    [
      {
        id: 10_001,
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
    'a'.repeat(64),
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
        id: 10_002,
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

test('Mailshade validation preserves the versioned package-derived rule semantics', () => {
  const template = {
    id: 1,
    action: { type: 'block' },
    condition: { urlFilter: '||tracker.example^', resourceTypes: ['image', 'ping'] },
  };
  const initiators = EXPECTED_ORIGINS.map((origin) => new URL(origin).hostname).sort();
  const productSettings = {
    clients: {
      gmail: true,
      outlook: true,
      office365: true,
      superhuman: true,
      yahoo: true,
      protonmail: true,
    },
  };
  const runtime = {
    permissions: { permissions: ['declarativeNetRequest'], origins: EXPECTED_ORIGINS },
    settings: productSettings,
    enabledStaticRulesets: [],
    pixelTemplates: [template],
    dynamicRules: [
      {
        id: 10_001,
        priority: 1,
        action: { type: 'block' },
        condition: {
          urlFilter: '||tracker.example^',
          isUrlFilterCaseSensitive: false,
          resourceTypes: ['image', 'ping'],
          initiatorDomains: initiators,
        },
      },
      {
        id: 15_001,
        priority: 1,
        action: { type: 'block' },
        condition: {
          regexFilter: '^https://tracker\\.example/',
          isUrlFilterCaseSensitive: false,
          requestDomains: ['googleusercontent.com'],
          resourceTypes: ['image'],
          initiatorDomains: ['mail.google.com'],
        },
      },
    ],
  };
  assert.equal(validateMailshadeRuntime(runtime).templates.length, 1);
  const snapshot = buildSettingsSnapshot(runtime);
  assert.deepEqual(snapshot.product_settings, productSettings);
  assert.equal(snapshot.dnr.dynamic_rules.length, 2);
});
