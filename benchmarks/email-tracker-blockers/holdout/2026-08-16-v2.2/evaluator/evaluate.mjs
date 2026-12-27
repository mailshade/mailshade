#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { cp, copyFile, lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertExactKeys,
  assertSha256,
  canonicalStringify,
  isPathInside,
  parseCli,
  readJson,
  sha256Bytes,
  sha256File
} from '../lib/canonical.mjs';
import { hashBrowserBundle } from '../lib/browser-bundle.mjs';
import { loadCorpus, lockedSetupOrigins } from '../lib/corpus.mjs';
import { scoresEqual, validateAndScoreRows } from '../lib/evaluation.mjs';
import { validateExternalInputBindings } from '../lib/external-bindings.mjs';
import { safeUrlRecordHasOverflow, validateSafeUrlRecord } from '../lib/network-evidence.mjs';
import {
  benchmarkScopeRootFor,
  assertExternalTreeOutsideBenchmark,
  PINNED_BROWSER_BUNDLE_DIRECTORIES,
  PINNED_BROWSER_BUNDLE_FILE_BYTES,
  PINNED_BROWSER_BUNDLE_REGULAR_FILES,
  PINNED_BROWSER_BUNDLE_ROOT,
  PINNED_BROWSER_BUNDLE_SHA256,
  PINNED_BROWSER_BUNDLE_SYMLINKS,
  PINNED_BROWSER_EXECUTABLE,
  PINNED_BROWSER_REVISION,
  PINNED_BROWSER_SHA256,
  PINNED_BROWSER_VERSION
} from '../lib/isolation.mjs';
import {
  candidateManifestEvidenceFromBytes,
  validateBrowserPregrantEvidence,
  validateCandidateManifestEvidence,
  validatePregrantBaselineEvidence
} from '../lib/browser-pregrant.mjs';
import { verifySeal } from '../lib/seal.mjs';
import { validateSetupEvidence } from '../lib/setup-gate.mjs';
import { hashTree } from '../lib/tree-hash.mjs';
import { extractExtensionZip } from '../lib/zip.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmarkScopeRoot = benchmarkScopeRootFor(packageRoot);

function decodeStrictBase64(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error(`${label} is not strict base64`);
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error(`${label} is not canonical base64`);
  return bytes;
}

function validateDomRecord(value, expectedUrl, label) {
  assertExactKeys(value, ['present', 'src_attribute_matches_expected', 'src_attribute_utf8_bytes_capped', 'src_attribute_oversize', 'current_src_matches_expected', 'current_src_utf8_bytes_capped', 'current_src_oversize', 'complete', 'natural_width', 'natural_height'], label);
  for (const key of ['present', 'src_attribute_matches_expected', 'src_attribute_oversize', 'current_src_matches_expected', 'current_src_oversize', 'complete']) if (typeof value[key] !== 'boolean') throw new Error(`${label}.${key} must be boolean`);
  for (const prefix of ['src_attribute', 'current_src']) {
    const bytes = value[`${prefix}_utf8_bytes_capped`];
    const oversize = value[`${prefix}_oversize`];
    if (!Number.isInteger(bytes) || bytes < 0 || bytes > 4097 || oversize !== (bytes === 4097)) throw new Error(`${label}.${prefix} bounded length is invalid`);
    if (value[`${prefix}_matches_expected`] && (oversize || bytes !== Buffer.byteLength(expectedUrl, 'utf8'))) throw new Error(`${label}.${prefix} exact-match evidence is inconsistent`);
  }
  for (const key of ['natural_width', 'natural_height']) if (!Number.isFinite(value[key]) || value[key] < 0) throw new Error(`${label}.${key} is invalid`);
}

async function validateRegularFile(value, label, { executable = false } = {}) {
  const requested = path.resolve(value);
  const stat = await lstat(requested);
  if (!stat.isFile() || stat.isSymbolicLink() || (executable && (stat.mode & 0o111) === 0)) throw new Error(`${label} must be a non-symlink regular${executable ? ' executable' : ''} file`);
  return realpath(requested);
}

async function validateSetupDriver(driverRoot, expectedSha256) {
  const tree = await hashTree(driverRoot, { rejectEmptyDirectories: true });
  if (tree.sha256 !== expectedSha256) throw new Error('externally supplied setup-driver tree SHA-256 mismatch');
  const { parsed: descriptor } = await readJson(path.join(tree.root, 'driver.json'));
  assertExactKeys(descriptor, ['schema_version', 'entrypoint'], 'setup-driver descriptor');
  if (descriptor.schema_version !== 'mailshade.setup-driver-package.v2' || typeof descriptor.entrypoint !== 'string' || descriptor.entrypoint.length === 0 || path.isAbsolute(descriptor.entrypoint)) throw new Error('invalid setup-driver descriptor');
  const entrypoint = path.resolve(tree.root, descriptor.entrypoint);
  if (!isPathInside(tree.root, entrypoint)) throw new Error('setup-driver entrypoint escapes its package');
  await validateRegularFile(entrypoint, 'setup-driver entrypoint', { executable: true });
  return tree;
}

let evaluationWorkspace;

try {
  const args = parseCli(process.argv.slice(2));
  const requiredArgs = ['expected-package-sha256', 'observation', 'candidate-package', 'candidate-package-sha256', 'setup-driver', 'setup-driver-sha256', 'browser-executable', 'browser-executable-sha256', 'browser-bundle-sha256'];
  if (Object.keys(args).length !== requiredArgs.length || requiredArgs.some((name) => !args[name])) {
    throw new Error('usage: node evaluator/evaluate.mjs --expected-package-sha256 FULL_SHA256 --observation /absolute/observation.json --candidate-package /absolute/frozen-extension.zip --candidate-package-sha256 FULL_SHA256 --setup-driver /absolute/frozen-driver-directory --setup-driver-sha256 FULL_SHA256 --browser-executable /absolute/pinned-chrome --browser-executable-sha256 FULL_SHA256 --browser-bundle-sha256 FULL_SHA256');
  }
  assertSha256(args['expected-package-sha256'], 'expected package SHA-256');
  assertSha256(args['candidate-package-sha256'], 'expected candidate package SHA-256');
  assertSha256(args['setup-driver-sha256'], 'expected setup-driver SHA-256');
  assertSha256(args['browser-executable-sha256'], 'expected browser executable SHA-256');
  assertSha256(args['browser-bundle-sha256'], 'expected browser bundle SHA-256');
  if (args['browser-executable-sha256'] !== PINNED_BROWSER_SHA256) throw new Error('expected browser executable SHA-256 differs from the sealed pin');
  if (args['browser-bundle-sha256'] !== PINNED_BROWSER_BUNDLE_SHA256) throw new Error('expected browser bundle SHA-256 differs from the sealed pin');
  await verifySeal(packageRoot, args['expected-package-sha256']);
  const corpus = await loadCorpus(packageRoot);
  const setupOrigins = lockedSetupOrigins(corpus);
  const toolchain = JSON.parse(await readFile(path.join(packageRoot, 'evidence', 'toolchain.json'), 'utf8'));
  const observationBytes = await readFile(path.resolve(args.observation));
  if (observationBytes.length > 8388608) throw new Error('observation exceeds 8 MiB');
  let observation;
  try { observation = JSON.parse(observationBytes.toString('utf8')); } catch { throw new Error('observation is not valid JSON'); }
  assertExactKeys(observation, ['schema_version', 'status', 'created_at', 'package_sha256', 'corpus_id', 'bindings', 'setup', 'candidate_manifest', 'browser_pregrant_baseline', 'browser_pregrant', 'calibration', 'network', 'rows', 'scores'], 'observation');
  if (observation.schema_version !== 'mailshade.email-tracker-holdout-observation.v2.2') throw new Error('unexpected observation schema');
  if (observation.status !== 'complete') throw new Error('no efficacy evaluation is permitted for a non-complete observation');
  if (observation.package_sha256 !== args['expected-package-sha256'] || observation.corpus_id !== corpus.corpus_id) throw new Error('observation package/corpus binding mismatch');
  if (!Number.isFinite(Date.parse(observation.created_at))) throw new Error('invalid observation timestamp');

  assertExactKeys(observation.bindings, ['nonce', 'candidate_package_sha256', 'candidate_extension_tree_sha256', 'setup_driver_sha256', 'setup_driver_staged_tree_sha256', 'browser_executable_path', 'browser_executable_sha256', 'browser_bundle_root', 'browser_bundle_sha256', 'browser_version_observed'], 'observation bindings');
  assertSha256(observation.bindings.nonce, 'observation nonce');
  for (const name of ['candidate_package_sha256', 'candidate_extension_tree_sha256', 'setup_driver_sha256', 'setup_driver_staged_tree_sha256', 'browser_executable_sha256', 'browser_bundle_sha256']) assertSha256(observation.bindings[name], name);
  if (observation.bindings.setup_driver_staged_tree_sha256 !== observation.bindings.setup_driver_sha256) throw new Error('staged setup-driver tree does not match the frozen driver package');
  if (toolchain.playwright_core.version !== '1.60.0' || toolchain.pinned_browser_metadata.revision !== PINNED_BROWSER_REVISION || toolchain.pinned_browser_metadata.executable_path !== PINNED_BROWSER_EXECUTABLE || toolchain.pinned_browser_metadata.executable_sha256 !== PINNED_BROWSER_SHA256 || toolchain.pinned_browser_metadata.bundle_root !== PINNED_BROWSER_BUNDLE_ROOT || toolchain.pinned_browser_metadata.bundle_tree_sha256 !== PINNED_BROWSER_BUNDLE_SHA256 || toolchain.pinned_browser_metadata.bundle_regular_files !== PINNED_BROWSER_BUNDLE_REGULAR_FILES || toolchain.pinned_browser_metadata.bundle_symlinks !== PINNED_BROWSER_BUNDLE_SYMLINKS || toolchain.pinned_browser_metadata.bundle_directories !== PINNED_BROWSER_BUNDLE_DIRECTORIES || toolchain.pinned_browser_metadata.bundle_file_bytes !== PINNED_BROWSER_BUNDLE_FILE_BYTES || toolchain.pinned_browser_metadata.browser_version !== PINNED_BROWSER_VERSION) throw new Error('sealed toolchain evidence does not match the required complete Chrome 148 environment');
  if (observation.bindings.browser_executable_path !== PINNED_BROWSER_EXECUTABLE || observation.bindings.browser_executable_sha256 !== PINNED_BROWSER_SHA256 || observation.bindings.browser_bundle_root !== PINNED_BROWSER_BUNDLE_ROOT || observation.bindings.browser_bundle_sha256 !== PINNED_BROWSER_BUNDLE_SHA256 || observation.bindings.browser_version_observed !== PINNED_BROWSER_VERSION) throw new Error('observation browser does not match the exact sealed Chrome 148 executable, bundle, and version pins');

  const browserPath = await validateRegularFile(args['browser-executable'], 'browser executable', { executable: true });
  const externalBrowserSha256 = await sha256File(browserPath);
  const externalBrowserBundle = await hashBrowserBundle(PINNED_BROWSER_BUNDLE_ROOT);
  if (externalBrowserBundle.sha256 !== args['browser-bundle-sha256'] || externalBrowserBundle.regular_files !== PINNED_BROWSER_BUNDLE_REGULAR_FILES || externalBrowserBundle.symlinks !== PINNED_BROWSER_BUNDLE_SYMLINKS || externalBrowserBundle.directories !== PINNED_BROWSER_BUNDLE_DIRECTORIES || externalBrowserBundle.file_bytes !== PINNED_BROWSER_BUNDLE_FILE_BYTES) throw new Error('externally supplied browser bundle tree or inventory mismatch');
  const candidatePackagePath = await validateRegularFile(args['candidate-package'], 'candidate package');
  const sourceCandidateSha256 = await sha256File(candidatePackagePath);
  if (sourceCandidateSha256 !== args['candidate-package-sha256']) throw new Error('externally supplied candidate package SHA-256 mismatch');
  const requestedDriverRoot = path.resolve(args['setup-driver']);
  if (requestedDriverRoot === benchmarkScopeRoot || isPathInside(benchmarkScopeRoot, requestedDriverRoot) || isPathInside(requestedDriverRoot, benchmarkScopeRoot)) throw new Error('setup-driver package must be external to the entire benchmark scope');
  const sourceDriverTree = await hashTree(requestedDriverRoot, { rejectEmptyDirectories: true });
  if (sourceDriverTree.sha256 !== args['setup-driver-sha256']) throw new Error('externally supplied setup-driver tree SHA-256 mismatch');
  assertExternalTreeOutsideBenchmark(benchmarkScopeRoot, sourceDriverTree.root);
  evaluationWorkspace = await mkdtemp(path.join(os.tmpdir(), 'mailshade-holdout-v2.2-evaluator-'));
  const stagedCandidatePackage = path.join(evaluationWorkspace, 'candidate-package.zip');
  await copyFile(candidatePackagePath, stagedCandidatePackage);
  const externalCandidateSha256 = await sha256File(stagedCandidatePackage);
  if (externalCandidateSha256 !== args['candidate-package-sha256']) throw new Error('staged candidate package SHA-256 mismatch');
  const stagedDriverRoot = path.join(evaluationWorkspace, 'setup-driver-stage');
  await cp(sourceDriverTree.root, stagedDriverRoot, { recursive: true, dereference: false, errorOnExist: true, force: false, preserveTimestamps: false });
  const externalDriverTree = await validateSetupDriver(stagedDriverRoot, args['setup-driver-sha256']);
  const externalCandidateRoot = await extractExtensionZip(stagedCandidatePackage, path.join(evaluationWorkspace, 'candidate'));
  const externalCandidateTree = await hashTree(externalCandidateRoot, { rejectEmptyDirectories: true });
  validateExternalInputBindings(observation.bindings, {
    candidate_package_sha256: args['candidate-package-sha256'],
    setup_driver_sha256: args['setup-driver-sha256'],
    browser_bundle_sha256: args['browser-bundle-sha256']
  }, {
    candidate_package_sha256: externalCandidateSha256,
    candidate_extension_tree_sha256: externalCandidateTree.sha256,
    setup_driver_sha256: externalDriverTree.sha256,
    browser_executable_path: browserPath,
    browser_executable_sha256: externalBrowserSha256,
    browser_bundle_root: externalBrowserBundle.root,
    browser_bundle_sha256: externalBrowserBundle.sha256
  });
  const externalCandidateManifest = candidateManifestEvidenceFromBytes(await readFile(path.join(externalCandidateRoot, 'manifest.json')));
  validateCandidateManifestEvidence(observation.candidate_manifest);
  if (canonicalStringify(observation.candidate_manifest) !== canonicalStringify(externalCandidateManifest)) throw new Error('observation candidate manifest differs from the externally supplied candidate ZIP');
  validatePregrantBaselineEvidence(observation.browser_pregrant_baseline, setupOrigins, externalCandidateManifest, observation.bindings.nonce);

  assertExactKeys(observation.setup, ['status', 'driver_process', 'evidence_bytes', 'evidence_sha256', 'evidence_base64', 'evidence', 'independently_observed'], 'setup observation');
  if (observation.setup.status !== 'ready') throw new Error('setup was not ready');
  assertExactKeys(observation.setup.driver_process, ['code', 'signal', 'timed_out', 'elapsed_ms', 'output_overflow', 'stdout_bytes', 'stderr_bytes', 'stdout_sha256', 'stderr_sha256'], 'driver process evidence');
  const processEvidence = observation.setup.driver_process;
  if (processEvidence.code !== 0 || processEvidence.signal !== null || processEvidence.timed_out !== false || processEvidence.output_overflow !== false) throw new Error('setup driver process was not clean');
  if (!Number.isInteger(processEvidence.elapsed_ms) || processEvidence.elapsed_ms < 0 || processEvidence.elapsed_ms > 90000) throw new Error('invalid setup-driver elapsed time');
  if (!Number.isInteger(processEvidence.stdout_bytes) || processEvidence.stdout_bytes < 0 || !Number.isInteger(processEvidence.stderr_bytes) || processEvidence.stderr_bytes < 0) throw new Error('invalid setup-driver output sizes');
  assertSha256(processEvidence.stdout_sha256, 'setup-driver stdout SHA-256');
  assertSha256(processEvidence.stderr_sha256, 'setup-driver stderr SHA-256');
  assertSha256(observation.setup.evidence_sha256, 'setup evidence SHA-256');
  const evidenceBytes = decodeStrictBase64(observation.setup.evidence_base64, 'setup evidence');
  if (evidenceBytes.length !== observation.setup.evidence_bytes || sha256Bytes(evidenceBytes) !== observation.setup.evidence_sha256) throw new Error('setup evidence byte binding mismatch');
  let decodedEvidence;
  try { decodedEvidence = JSON.parse(evidenceBytes.toString('utf8')); } catch { throw new Error('embedded setup evidence is not JSON'); }
  if (canonicalStringify(decodedEvidence) !== canonicalStringify(observation.setup.evidence)) throw new Error('parsed setup evidence differs from exact embedded bytes');
  assertExactKeys(observation.setup.independently_observed, ['runtime', 'browser_extension_inventory', 'declared_optional_host_permissions', 'permissions', 'contains'], 'independently observed setup state');
  validateSetupEvidence(
    observation.setup.evidence,
    {
      nonce: observation.bindings.nonce,
      candidate_package_sha256: observation.bindings.candidate_package_sha256,
      candidate_extension_tree_sha256: observation.bindings.candidate_extension_tree_sha256,
      setup_driver_sha256: observation.bindings.setup_driver_sha256
    },
    corpus,
    observation.setup.independently_observed
  );
  validateBrowserPregrantEvidence(observation.browser_pregrant, setupOrigins, observation.setup.independently_observed, observation.browser_pregrant_baseline, externalCandidateManifest, observation.bindings.nonce);

  assertExactKeys(observation.calibration, ['status', 'client_id', 'image_url', 'request_reached', 'fulfilled_from_response_id', 'expected_request_count', 'expected_request_count_overflow', 'expected_request_failure_count', 'expected_request_failure_overflow', 'unknown_http_attempts_delta', 'websocket_attempts_delta', 'dom', 'runtime_present_after'], 'calibration observation');
  if (observation.calibration.status !== 'pass' || observation.calibration.request_reached !== false || observation.calibration.fulfilled_from_response_id !== null || observation.calibration.expected_request_count !== 0 || observation.calibration.expected_request_count_overflow !== false || !Number.isInteger(observation.calibration.expected_request_failure_count) || observation.calibration.expected_request_failure_count < 0 || observation.calibration.expected_request_failure_count > 1000 || observation.calibration.expected_request_failure_overflow !== false || observation.calibration.unknown_http_attempts_delta !== 0 || observation.calibration.websocket_attempts_delta !== 0 || observation.calibration.runtime_present_after !== true) throw new Error('blocking calibration did not pass');
  if (observation.calibration.client_id !== observation.setup.evidence.calibration.client_id || observation.calibration.image_url !== observation.setup.evidence.calibration.image_url) throw new Error('calibration declaration binding mismatch');
  validateDomRecord(observation.calibration.dom, observation.calibration.image_url, 'calibration DOM evidence');

  assertExactKeys(observation.network, ['policy_version', 'browser_external_outbound_denied', 'setup_driver_external_outbound_denied', 'owned_proxy_sink_fail_closed', 'route_fulfillment_only', 'browser_network_sandbox', 'setup_driver_network_sandbox', 'browser_proxy_sink', 'browser_proxy_sink_listening_at_final_gate', 'browser_proxy_sink_connections_at_final_gate', 'browser_proxy_sink_forwarded_connections', 'repository_read_write_denied_to_browser', 'repository_read_write_denied_to_setup_driver', 'result_output_parent_read_write_denied_to_browser', 'result_output_parent_read_write_denied_to_setup_driver', 'setup_driver_staged_outside_benchmark', 'setup_driver_environment_allowlisted', 'setup_driver_process_fork_denied', 'setup_driver_exited_before_calibration_and_rows', 'setup_origin_storage_cleared_after_setup', 'candidate_staged_outside_benchmark', 'exact_extension_load_arguments', 'service_workers', 'route_continue_calls', 'websocket_connect_to_server_calls', 'local_fulfillments', 'unknown_http_attempts', 'unknown_http_overflow', 'websocket_attempts', 'websocket_overflow'], 'network evidence');
  if (observation.network.policy_version !== 'mailshade.holdout-local-network-policy.v2.2' || observation.network.browser_external_outbound_denied !== true || observation.network.setup_driver_external_outbound_denied !== true || observation.network.owned_proxy_sink_fail_closed !== true || observation.network.route_fulfillment_only !== true || observation.network.browser_network_sandbox !== 'macos-sandbox-exec-owned-loopback-sink-port-only' || observation.network.setup_driver_network_sandbox !== 'macos-sandbox-exec-exact-cdp-port-only' || observation.network.browser_proxy_sink !== 'runner-owned-loopback-accept-destroy-no-forward.v1' || observation.network.browser_proxy_sink_listening_at_final_gate !== true || !Number.isInteger(observation.network.browser_proxy_sink_connections_at_final_gate) || observation.network.browser_proxy_sink_connections_at_final_gate < 0 || observation.network.browser_proxy_sink_forwarded_connections !== 0 || observation.network.repository_read_write_denied_to_browser !== true || observation.network.repository_read_write_denied_to_setup_driver !== true || observation.network.result_output_parent_read_write_denied_to_browser !== true || observation.network.result_output_parent_read_write_denied_to_setup_driver !== true || observation.network.setup_driver_staged_outside_benchmark !== true || observation.network.setup_driver_environment_allowlisted !== true || observation.network.setup_driver_process_fork_denied !== true || observation.network.setup_driver_exited_before_calibration_and_rows !== true || observation.network.setup_origin_storage_cleared_after_setup !== true || observation.network.candidate_staged_outside_benchmark !== true || observation.network.exact_extension_load_arguments !== true || observation.network.service_workers !== 'allow-for-extension-runtime' || observation.network.route_continue_calls !== 0 || observation.network.websocket_connect_to_server_calls !== 0 || observation.network.unknown_http_overflow !== 0 || observation.network.websocket_overflow !== 0) {
    throw new Error('network was not fail-closed or evidence was incomplete');
  }
  const expectedLocalFulfillments = 49 + observation.calibration.expected_request_count + observation.rows.reduce((total, row) => total + row.expected_request_count, 0);
  if (!Number.isInteger(observation.network.local_fulfillments) || observation.network.local_fulfillments !== expectedLocalFulfillments || !Array.isArray(observation.network.unknown_http_attempts) || !Array.isArray(observation.network.websocket_attempts)) throw new Error('invalid local fulfillment or network attempt evidence');
  if (observation.network.unknown_http_attempts.length > 1000 || observation.network.websocket_attempts.length > 1000) throw new Error('network attempt evidence exceeds its package limit');
  for (const [index, attempt] of observation.network.unknown_http_attempts.entries()) {
    assertExactKeys(attempt, ['phase', 'method_class', 'resource_type_class', 'url'], `unknown HTTP attempt ${index}`);
    if (typeof attempt.phase !== 'string' || attempt.phase.length > 160) throw new Error(`unknown HTTP attempt ${index}.phase is invalid`);
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER'].includes(attempt.method_class)) throw new Error(`unknown HTTP attempt ${index}.method_class is invalid`);
    if (!['document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch', 'eventsource', 'websocket', 'manifest', 'other'].includes(attempt.resource_type_class)) throw new Error(`unknown HTTP attempt ${index}.resource_type_class is invalid`);
    validateSafeUrlRecord(attempt.url, `unknown HTTP attempt ${index}.url`);
    if (safeUrlRecordHasOverflow(attempt.url)) throw new Error(`unknown HTTP attempt ${index} exceeded bounded URL metadata`);
  }
  for (const [index, attempt] of observation.network.websocket_attempts.entries()) {
    assertExactKeys(attempt, ['phase', 'url'], `WebSocket attempt ${index}`);
    if (typeof attempt.phase !== 'string' || attempt.phase.length > 160) throw new Error(`WebSocket attempt ${index}.phase is invalid`);
    validateSafeUrlRecord(attempt.url, `WebSocket attempt ${index}.url`);
    if (safeUrlRecordHasOverflow(attempt.url)) throw new Error(`WebSocket attempt ${index} exceeded bounded URL metadata`);
  }

  if (observation.network.unknown_http_attempts.filter((attempt) => attempt.phase === 'calibration').length !== observation.calibration.unknown_http_attempts_delta || observation.network.websocket_attempts.filter((attempt) => attempt.phase === 'calibration').length !== observation.calibration.websocket_attempts_delta) throw new Error('calibration unknown-network delta differs from the bounded attempt log');
  for (const row of observation.rows) {
    const phase = `scored:${row.row_id}`;
    if (observation.network.unknown_http_attempts.filter((attempt) => attempt.phase === phase).length !== row.unknown_http_attempts_delta || observation.network.websocket_attempts.filter((attempt) => attempt.phase === phase).length !== row.websocket_attempts_delta) throw new Error(`row unknown-network delta differs from the bounded attempt log at ${row.row_id}`);
  }

  const recalculated = validateAndScoreRows(corpus, observation.rows);
  if (!scoresEqual(recalculated, observation.scores)) throw new Error('reported scores differ from independently recomputed scores');
  if (await sha256File(candidatePackagePath) !== args['candidate-package-sha256']) throw new Error('original candidate package changed during evaluation');
  const finalSourceDriverTree = await hashTree(requestedDriverRoot, { rejectEmptyDirectories: true });
  if (finalSourceDriverTree.sha256 !== args['setup-driver-sha256']) throw new Error('original setup-driver package changed during evaluation');
  if (await sha256File(browserPath) !== args['browser-executable-sha256']) throw new Error('browser executable changed during evaluation');
  const finalBrowserBundle = await hashBrowserBundle(PINNED_BROWSER_BUNDLE_ROOT);
  if (finalBrowserBundle.sha256 !== args['browser-bundle-sha256']) throw new Error('browser bundle changed during evaluation');
  process.stdout.write(`${canonicalStringify({ status: 'evaluated', package_sha256: observation.package_sha256, candidate_package_sha256: observation.bindings.candidate_package_sha256, candidate_extension_tree_sha256: observation.bindings.candidate_extension_tree_sha256, candidate_manifest_file_sha256: externalCandidateManifest.manifest_file_sha256, setup_driver_sha256: externalDriverTree.sha256, setup_driver_staged_tree_sha256: observation.bindings.setup_driver_staged_tree_sha256, browser_executable_path: browserPath, browser_executable_sha256: observation.bindings.browser_executable_sha256, browser_bundle_root: finalBrowserBundle.root, browser_bundle_sha256: finalBrowserBundle.sha256, browser_version_observed: observation.bindings.browser_version_observed, metric_scope: { benign_specificity: 'network-allowance-for-source-backed-vendor-associated-different-host-controls-only', excludes: ['same-host-path-precision', 'product-ui-false-positive-or-unflagged-state'] }, scores: recalculated })}\n`);
} catch (error) {
  process.stderr.write(`evaluate: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (evaluationWorkspace) await rm(evaluationWorkspace, { recursive: true, force: true }).catch(() => {});
}
