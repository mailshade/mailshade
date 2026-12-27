#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setup } from './product-adapter.mjs';

const REQUEST_KEYS = [
  'browser_bundle_sha256',
  'browser_executable_sha256',
  'candidate_extension',
  'candidate_extension_tree_sha256',
  'candidate_package_sha256',
  'cdp_endpoint',
  'fresh_profile',
  'nonce',
  'permitted_clients',
  'run_workspace',
  'schema_version',
  'setup_driver_sha256',
].sort();

const EXPECTED_CLIENTS = [
  { id: 'gmail-web', origin: 'https://mail.google.com' },
  { id: 'outlook-consumer-web', origin: 'https://outlook.live.com' },
  { id: 'm365-outlook-web', origin: 'https://outlook.office.com' },
  { id: 'superhuman-web', origin: 'https://mail.superhuman.com' },
  { id: 'yahoo-mail-web', origin: 'https://mail.yahoo.com' },
  { id: 'proton-mail-web', origin: 'https://mail.proton.me' },
];

function parseCli(argv) {
  if (argv.length !== 4 || argv[0] !== '--request' || argv[2] !== '--output') {
    throw new Error(
      'usage: run.mjs --request ABSOLUTE_REQUEST_JSON --output ABSOLUTE_EVIDENCE_JSON',
    );
  }
  const request = path.resolve(argv[1]);
  const output = path.resolve(argv[3]);
  if (!path.isAbsolute(argv[1]) || !path.isAbsolute(argv[3]) || request === output) {
    throw new Error('request and output must be distinct absolute paths');
  }
  return { request, output };
}

function validateRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('request must be an object');
  }
  const keys = Object.keys(value).sort();
  if (JSON.stringify(keys) !== JSON.stringify(REQUEST_KEYS)) {
    throw new Error('request keys differ from setup-driver-request.v2');
  }
  if (value.schema_version !== 'mailshade.setup-driver-request.v2') {
    throw new Error('unexpected request schema');
  }
  if (!/^[0-9a-f]{64}$/.test(value.nonce)) throw new Error('invalid request nonce');
  for (const name of [
    'candidate_package_sha256',
    'candidate_extension_tree_sha256',
    'setup_driver_sha256',
    'browser_executable_sha256',
    'browser_bundle_sha256',
  ]) {
    if (!/^[0-9a-f]{64}$/.test(value[name])) throw new Error(`invalid ${name}`);
  }
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(value.cdp_endpoint)) {
    throw new Error('CDP must be loopback-only');
  }
  for (const name of ['fresh_profile', 'run_workspace', 'candidate_extension']) {
    if (typeof value[name] !== 'string' || !path.isAbsolute(value[name])) {
      throw new Error(`${name} must be absolute`);
    }
  }
  if (
    !Array.isArray(value.permitted_clients) ||
    value.permitted_clients.length !== EXPECTED_CLIENTS.length
  ) {
    throw new Error('permitted_clients is invalid');
  }
  const clientIds = new Set();
  const clientOrigins = new Set();
  for (const client of value.permitted_clients) {
    if (
      !client ||
      typeof client !== 'object' ||
      Array.isArray(client) ||
      Object.keys(client).sort().join(',') !== 'id,origin' ||
      clientIds.has(client.id) ||
      clientOrigins.has(client.origin)
    ) {
      throw new Error('permitted_clients entries must have unique exact keys');
    }
    const origin = new URL(client.origin);
    if (
      origin.protocol !== 'https:' ||
      origin.origin !== client.origin ||
      origin.username ||
      origin.password ||
      origin.port ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    ) {
      throw new Error('permitted_clients origins must be canonical HTTPS origins');
    }
    clientIds.add(client.id);
    clientOrigins.add(client.origin);
  }
  if (JSON.stringify(value.permitted_clients) !== JSON.stringify(EXPECTED_CLIENTS)) {
    throw new Error('permitted_clients differs from the exact six-client contract');
  }
  return value;
}

try {
  const cli = parseCli(process.argv.slice(2));
  const requestBytes = await readFile(cli.request);
  if (requestBytes.length === 0 || requestBytes.length > 1048576) {
    throw new Error('request exceeds its byte bounds');
  }
  const request = validateRequest(JSON.parse(requestBytes.toString('utf8')));
  const evidence = await setup(Object.freeze(request));
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new Error('adapter did not return an evidence object');
  }
  await writeFile(cli.output, `${JSON.stringify(evidence)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
} catch (error) {
  process.stderr.write(`setup-driver: ${error.message}\n`);
  process.exit(1);
}
