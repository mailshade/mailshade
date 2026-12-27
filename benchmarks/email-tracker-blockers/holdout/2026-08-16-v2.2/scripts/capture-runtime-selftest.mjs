#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { canonicalStringify, sha256Bytes } from '../lib/canonical.mjs';
import { PINNED_BROWSER_BUNDLE_SHA256, PINNED_BROWSER_EXECUTABLE, PINNED_BROWSER_SHA256 } from '../lib/isolation.mjs';

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(new URL('..', import.meta.url).pathname);
const outputPath = path.join(packageRoot, 'evidence', 'runtime-isolation-selftest.json');
const inputs = [
  'scripts/capture-runtime-selftest.mjs',
  'tests/runtime-isolation-selftest.mjs',
  'corpus/corpus.json',
  'runner/run.mjs',
  'evaluator/evaluate.mjs',
  'lib/canonical.mjs',
  'lib/browser-bundle.mjs',
  'lib/isolation.mjs',
  'lib/browser-pregrant.mjs',
  'lib/corpus.mjs',
  'lib/driver-process.mjs',
  'lib/evaluation.mjs',
  'lib/external-bindings.mjs',
  'lib/network-evidence.mjs',
  'lib/route-policy.mjs',
  'lib/seal.mjs',
  'lib/setup-gate.mjs',
  'lib/tree-hash.mjs',
  'lib/zip.mjs',
  'schema/corpus.schema.json',
  'schema/observation.schema.json',
  'schema/setup-driver-request.schema.json',
  'schema/setup-evidence.schema.json',
  'tests/fixtures/adversarial-driver/run.mjs',
  'tests/fixtures/neutral-setup-driver/driver.json',
  'tests/fixtures/neutral-setup-driver/run.mjs',
  'tests/fixtures/runtime-extension/manifest.json',
  'tests/fixtures/runtime-extension/worker.js',
  'tests/fixtures/blindness-sentinel.txt'
];

try {
  const { stdout, stderr } = await execFileAsync(process.execPath, [
    path.join(packageRoot, 'tests', 'runtime-isolation-selftest.mjs'),
    '--browser-executable', PINNED_BROWSER_EXECUTABLE,
    '--browser-executable-sha256', PINNED_BROWSER_SHA256,
    '--browser-bundle-sha256', PINNED_BROWSER_BUNDLE_SHA256
  ], { cwd: packageRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 180000 });
  if (stderr !== '') throw new Error(`runtime self-test wrote stderr: ${stderr}`);
  const runtime = JSON.parse(stdout);
  if (runtime.status !== 'pass') throw new Error('runtime self-test did not pass');
  const inputEvidence = [];
  for (const relative of inputs) {
    const bytes = await readFile(path.join(packageRoot, relative));
    inputEvidence.push({ path: relative, bytes: bytes.length, sha256: sha256Bytes(bytes) });
  }
  const [{ stdout: productVersion }, { stdout: buildVersion }] = await Promise.all([
    execFileAsync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }),
    execFileAsync('/usr/bin/sw_vers', ['-buildVersion'], { encoding: 'utf8' })
  ]);
  const evidence = {
    schema_version: 'mailshade.holdout-runtime-isolation-evidence.v2',
    executed_at: runtime.tested_at,
    status: runtime.status,
    environment: {
      node_version: process.version,
      macos_product_version: productVersion.trim(),
      macos_build_version: buildVersion.trim()
    },
    browser: runtime.browser,
    inputs: inputEvidence,
    browser_arguments: runtime.browser_arguments,
    synthetic_extension_runtime: runtime.extension_runtime,
    optional_permission: runtime.optional_permission,
    neutral_setup_driver_contract: runtime.neutral_setup_driver_contract,
    isolation: runtime.isolation,
    scope: 'Product-neutral synthetic extension, correct neutral setup driver, and adversarial driver only. Browser-pregranted host state is efficacy setup evidence, not native onboarding UI, candidate efficacy, or ranking evidence.'
  };
  await writeFile(outputPath, `${canonicalStringify(evidence)}\n`, { encoding: 'utf8', mode: 0o444, flag: 'wx' });
  process.stdout.write(`${canonicalStringify({ status: 'captured', output: outputPath, sha256: sha256Bytes(Buffer.from(canonicalStringify(evidence), 'utf8')) })}\n`);
} catch (error) {
  process.stderr.write(`capture-runtime-selftest: ${error.message}\n`);
  process.exit(1);
}
