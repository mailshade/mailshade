import { Buffer } from 'node:buffer';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { assertExactKeys, canonicalStringify, sha256Bytes, sleep } from './canonical.mjs';
import { normalizePermissions, validateCanonicalExtensionUrl } from './setup-gate.mjs';

const EXTENSION_ID_RE = /^[a-p]{32}$/;
const HOST_PATTERN_RE = /^(\*|http|https):\/\/(\*|\*\.[^/*]+|[^/*]+)\/\*$/;
const MANIFEST_HOST_PATTERN_RE = /^(?:\*|[a-z][a-z0-9+.-]*):\/\//i;
const GRANT_TIMEOUT_MS = 15000;
const retainedObservationPages = new WeakMap();

function sortedManifestStrings(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0)) throw new Error(`${label} must be a string array`);
  return [...new Set(value)].sort();
}

function isManifestHostPattern(value) {
  return value === '<all_urls>' || MANIFEST_HOST_PATTERN_RE.test(value);
}

export function permissionContractFromManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || ![2, 3].includes(manifest.manifest_version) || typeof manifest.version !== 'string' || manifest.version.length === 0) throw new Error('candidate manifest identity is invalid');
  const permissions = sortedManifestStrings(manifest.permissions, 'manifest permissions');
  const optionalPermissions = sortedManifestStrings(manifest.optional_permissions, 'manifest optional permissions');
  const requiredHostPermissions = sortedManifestStrings(manifest.host_permissions, 'manifest host permissions');
  const optionalHostPermissions = sortedManifestStrings(manifest.optional_host_permissions, 'manifest optional host permissions');
  const contentScriptMatches = [];
  if (manifest.content_scripts !== undefined) {
    if (!Array.isArray(manifest.content_scripts) || manifest.content_scripts.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new Error('manifest content_scripts must be an object array');
    for (const [index, entry] of manifest.content_scripts.entries()) {
      contentScriptMatches.push(...sortedManifestStrings(entry.matches, `manifest content_scripts[${index}].matches`));
    }
  }
  return {
    manifest_version: manifest.manifest_version,
    extension_version: manifest.version,
    required_host_permissions: [...new Set([...requiredHostPermissions, ...permissions.filter(isManifestHostPattern), ...contentScriptMatches])].sort(),
    optional_host_permissions: [...new Set([...optionalHostPermissions, ...optionalPermissions.filter(isManifestHostPattern)])].sort(),
    required_api_permissions: permissions.filter((value) => !isManifestHostPattern(value)).sort(),
    optional_api_permissions: optionalPermissions.filter((value) => !isManifestHostPattern(value)).sort()
  };
}

export function candidateManifestEvidenceFromBytes(bytes) {
  const manifestBytes = Buffer.from(bytes);
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new Error('candidate manifest is not valid JSON'); }
  const payload = {
    schema_version: 'mailshade.candidate-manifest-evidence.v1',
    manifest_file_bytes: manifestBytes.length,
    manifest_file_sha256: sha256Bytes(manifestBytes),
    ...permissionContractFromManifest(manifest)
  };
  return { ...payload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')) };
}

async function browserOwnedCandidateInventory(context, candidateIdentity, expectedRuntime) {
  if (!candidateIdentity || typeof candidateIdentity !== 'object' || Array.isArray(candidateIdentity) || typeof candidateIdentity.root !== 'string' || !path.isAbsolute(candidateIdentity.root)) throw new Error('candidate runtime observation requires its canonical staged root');
  const manifest = validateCandidateManifestEvidence(candidateIdentity.manifest_evidence);
  const expectedRoot = await realpath(path.resolve(candidateIdentity.root));
  const webui = await context.newPage();
  let unpacked;
  try {
    await bounded(webui.goto('chrome://extensions/', { waitUntil: 'domcontentloaded', timeout: GRANT_TIMEOUT_MS }), 'Chrome extension inventory navigation');
    unpacked = await bounded(webui.evaluate(() => new Promise((resolve, reject) => {
      chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, (items) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(items.filter((item) => item.location === 'UNPACKED').map((item) => ({ id: item.id, location: item.location, state: item.state, type: item.type, path: item.path, version: item.version })));
      });
    })), 'Chrome browser-owned extension inventory');
  } finally {
    await webui.close().catch(() => {});
  }
  if (!Array.isArray(unpacked) || unpacked.length !== 1) throw new Error('browser inventory must contain exactly one unpacked extension');
  const candidate = unpacked[0];
  if (!EXTENSION_ID_RE.test(candidate.id) || candidate.location !== 'UNPACKED' || candidate.state !== 'ENABLED' || candidate.type !== 'EXTENSION' || candidate.version !== manifest.extension_version || typeof candidate.path !== 'string' || !path.isAbsolute(candidate.path)) throw new Error('browser inventory candidate identity/state is invalid');
  const observedRoot = await realpath(path.resolve(candidate.path));
  if (observedRoot !== expectedRoot) throw new Error('browser inventory unpacked path differs from the exact staged candidate root');
  if (expectedRuntime && candidate.id !== expectedRuntime.extension_id) throw new Error('browser inventory candidate ID changed');
  const inventoryPayload = {
    schema_version: 'mailshade.browser-extension-inventory.v1',
    unpacked_extension_count: 1,
    candidate: {
      extension_id: candidate.id,
      location: candidate.location,
      state: candidate.state,
      type: candidate.type,
      version: candidate.version,
      manifest_version: manifest.manifest_version,
      staged_path_sha256: sha256Bytes(Buffer.from(observedRoot, 'utf8'))
    }
  };
  return { extension_id: candidate.id, inventory: { ...inventoryPayload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(inventoryPayload), 'utf8')) } };
}

function validateBrowserExtensionInventory(value, manifest, expectedExtensionId = null) {
  assertExactKeys(value, ['schema_version', 'unpacked_extension_count', 'candidate', 'evidence_sha256'], 'browser extension inventory');
  const { evidence_sha256: reportedHash, ...payload } = value;
  if (reportedHash !== sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'))) throw new Error('browser extension inventory hash mismatch');
  if (payload.schema_version !== 'mailshade.browser-extension-inventory.v1' || payload.unpacked_extension_count !== 1) throw new Error('browser extension inventory cardinality is invalid');
  assertExactKeys(payload.candidate, ['extension_id', 'location', 'state', 'type', 'version', 'manifest_version', 'staged_path_sha256'], 'browser extension inventory candidate');
  const candidate = payload.candidate;
  if (!EXTENSION_ID_RE.test(candidate.extension_id) || (expectedExtensionId && candidate.extension_id !== expectedExtensionId) || candidate.location !== 'UNPACKED' || candidate.state !== 'ENABLED' || candidate.type !== 'EXTENSION' || candidate.version !== manifest.extension_version || candidate.manifest_version !== manifest.manifest_version || !/^[0-9a-f]{64}$/.test(candidate.staged_path_sha256)) throw new Error('browser extension inventory candidate binding is invalid');
  return value;
}

async function retainedObservationPage(context, extensionId) {
  const exactUrl = `chrome-extension://${extensionId}/manifest.json`;
  const retained = retainedObservationPages.get(context);
  if (retained) {
    if (retained.extension_id !== extensionId || retained.page.isClosed() || retained.page.url() !== exactUrl) throw new Error('runner-owned candidate observation page changed or disappeared');
    return retained.page;
  }
  const page = await context.newPage();
  try {
    await bounded(page.goto(exactUrl, { waitUntil: 'domcontentloaded', timeout: GRANT_TIMEOUT_MS }), 'runner-owned candidate manifest observation page');
    if (page.url() !== exactUrl) throw new Error('runner-owned candidate observation page URL changed');
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
  retainedObservationPages.set(context, { extension_id: extensionId, page });
  return page;
}

export function getRetainedCandidateObservationPage(context) {
  const retained = retainedObservationPages.get(context);
  if (!retained || retained.page.isClosed()) throw new Error('runner-owned candidate observation page is unavailable');
  return retained.page;
}

export async function resetRetainedCandidateObservationPage(context) {
  const retained = retainedObservationPages.get(context);
  retainedObservationPages.delete(context);
  if (retained && !retained.page.isClosed()) await retained.page.close({ runBeforeUnload: false }).catch(() => {});
}

function declaredOptionalHostPatterns(manifest) {
  return permissionContractFromManifest(manifest).optional_host_permissions;
}

function patternCoversOrigin(pattern, origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) throw new Error('locked setup origin is not canonical HTTPS');
  if (pattern === '<all_urls>') return true;
  const match = HOST_PATTERN_RE.exec(pattern);
  if (!match) return false;
  const [, scheme, hostPattern] = match;
  if (scheme !== '*' && `${scheme}:` !== url.protocol) return false;
  const hostname = url.hostname.toLowerCase();
  const declaredHost = hostPattern.toLowerCase();
  if (declaredHost === '*') return true;
  if (declaredHost.startsWith('*.')) {
    const suffix = declaredHost.slice(2);
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  }
  return hostname === declaredHost;
}

function exactOriginPattern(origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) throw new Error('locked setup origin is not canonical HTTPS');
  return `${url.origin}/*`;
}

async function evaluateRuntime(target, clientPatterns) {
  return target.evaluate(async (origins) => {
    const manifest = chrome.runtime.getManifest();
    const contains = {};
    for (const origin of origins) contains[origin] = await chrome.permissions.contains({ origins: [origin] });
    return {
      runtime: {
        extension_id: chrome.runtime.id,
        extension_version: manifest.version,
        manifest_version: manifest.manifest_version,
        target_url: globalThis.location.href
      },
      manifest: {
        manifest_version: manifest.manifest_version,
        version: manifest.version,
        permissions: manifest.permissions ?? [],
        host_permissions: manifest.host_permissions ?? [],
        optional_host_permissions: manifest.optional_host_permissions ?? [],
        optional_permissions: manifest.optional_permissions ?? []
      },
      permissions: await chrome.permissions.getAll(),
      contains
    };
  }, clientPatterns);
}

export async function observeCandidateRuntime(context, setupOrigins, expectedRuntime = null, candidateIdentity = null) {
  if (!Array.isArray(setupOrigins) || setupOrigins.length === 0) throw new Error('locked setup-origin list is empty');
  const clientPatterns = setupOrigins.map(({ origin }) => exactOriginPattern(origin));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const owned = await browserOwnedCandidateInventory(context, candidateIdentity, expectedRuntime);
      const page = await retainedObservationPage(context, owned.extension_id);
      const observed = await evaluateRuntime(page, clientPatterns);
      if (!EXTENSION_ID_RE.test(observed.runtime.extension_id) || observed.runtime.extension_id !== owned.extension_id) throw new Error('candidate runtime ID is invalid');
      if (![2, 3].includes(observed.runtime.manifest_version) || typeof observed.runtime.extension_version !== 'string' || observed.runtime.extension_version.length === 0) throw new Error('candidate runtime manifest identity is invalid');
      const targetUrl = `chrome-extension://${owned.extension_id}/manifest.json`;
      validateCanonicalExtensionUrl(targetUrl, owned.extension_id, 'runner-owned runtime target URL');
      const permissions = normalizePermissions(observed.permissions);
      const contains = Object.fromEntries(clientPatterns.map((origin) => [origin, observed.contains[origin] === true]));
      return {
        runtime: { ...observed.runtime, target_url: targetUrl, target_kind: 'extension_page' },
        browser_extension_inventory: owned.inventory,
        declared_optional_host_permissions: declaredOptionalHostPatterns(observed.manifest),
        permissions,
        contains
      };
    } catch (error) {
      if (Date.now() + 100 >= deadline) throw error;
      await sleep(100);
    }
  }
  throw new Error('exactly one browser-owned candidate extension did not become observable');
}

function assertSameRuntime(before, after) {
  if (canonicalStringify(before.runtime) !== canonicalStringify(after.runtime)) throw new Error('candidate extension runtime changed during browser pregrant');
  if (canonicalStringify(before.browser_extension_inventory) !== canonicalStringify(after.browser_extension_inventory)) throw new Error('browser extension inventory changed during browser pregrant');
  if (canonicalStringify(before.declared_optional_host_permissions) !== canonicalStringify(after.declared_optional_host_permissions)) throw new Error('candidate optional host declaration changed during browser pregrant');
}

function permissionDelta(before, after) {
  const beforePermissions = new Set(before.permissions);
  const beforeOrigins = new Set(before.origins);
  if (before.permissions.some((value) => !after.permissions.includes(value)) || before.origins.some((value) => !after.origins.includes(value))) throw new Error('browser pregrant removed an existing candidate permission');
  return {
    permissions: after.permissions.filter((value) => !beforePermissions.has(value)),
    origins: after.origins.filter((value) => !beforeOrigins.has(value))
  };
}

async function bounded(promise, label) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`${label} timed out`)), GRANT_TIMEOUT_MS); })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export function validateCandidateManifestEvidence(evidence) {
  assertExactKeys(evidence, [
    'schema_version', 'manifest_file_bytes', 'manifest_file_sha256', 'manifest_version', 'extension_version',
    'required_host_permissions', 'optional_host_permissions', 'required_api_permissions', 'optional_api_permissions',
    'evidence_sha256'
  ], 'candidate manifest evidence');
  const { evidence_sha256: reportedHash, ...payload } = evidence;
  if (!/^[0-9a-f]{64}$/.test(reportedHash) || reportedHash !== sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'))) throw new Error('candidate manifest evidence hash mismatch');
  if (payload.schema_version !== 'mailshade.candidate-manifest-evidence.v1' || !Number.isInteger(payload.manifest_file_bytes) || payload.manifest_file_bytes <= 0 || !/^[0-9a-f]{64}$/.test(payload.manifest_file_sha256) || ![2, 3].includes(payload.manifest_version) || typeof payload.extension_version !== 'string' || payload.extension_version.length === 0) throw new Error('candidate manifest evidence identity is invalid');
  const requiredHosts = sortedUniqueStrings(payload.required_host_permissions, 'candidate required host permissions');
  const optionalHosts = sortedUniqueStrings(payload.optional_host_permissions, 'candidate optional host permissions');
  const requiredApis = sortedUniqueStrings(payload.required_api_permissions, 'candidate required API permissions');
  const optionalApis = sortedUniqueStrings(payload.optional_api_permissions, 'candidate optional API permissions');
  if ([...requiredHosts, ...optionalHosts].some((value) => !isManifestHostPattern(value))) throw new Error('candidate manifest host permission evidence is invalid');
  if ([...requiredApis, ...optionalApis].some(isManifestHostPattern)) throw new Error('candidate manifest API permission evidence is invalid');
  return payload;
}

export function createPregrantBaselineEvidence(before, setupOrigins, candidateManifestEvidence, nonce) {
  const manifest = validateCandidateManifestEvidence(candidateManifestEvidence);
  if (!/^[0-9a-f]{64}$/.test(nonce)) throw new Error('pregrant baseline nonce is invalid');
  const lockedPatterns = setupOrigins.map(({ origin }) => exactOriginPattern(origin)).sort();
  if (before.runtime.extension_version !== manifest.extension_version || before.runtime.manifest_version !== manifest.manifest_version || canonicalStringify(before.declared_optional_host_permissions) !== canonicalStringify(manifest.optional_host_permissions)) throw new Error('live runtime differs from extracted candidate manifest before pregrant');
  const payload = {
    schema_version: 'mailshade.browser-pregrant-baseline.v1',
    nonce,
    fresh_profile: true,
    captured_before_browser_pregrant: true,
    candidate_extension_id: before.runtime.extension_id,
    candidate_manifest_evidence_sha256: candidateManifestEvidence.evidence_sha256,
    locked_setup_origin_patterns: lockedPatterns,
    runtime: before.runtime,
    browser_extension_inventory: before.browser_extension_inventory,
    declared_optional_host_permissions: before.declared_optional_host_permissions,
    permissions: before.permissions,
    contains: before.contains
  };
  const evidence = { ...payload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')) };
  validatePregrantBaselineEvidence(evidence, setupOrigins, candidateManifestEvidence, nonce);
  return evidence;
}

export function validatePregrantBaselineEvidence(evidence, setupOrigins, candidateManifestEvidence, nonce) {
  assertExactKeys(evidence, [
    'schema_version', 'nonce', 'fresh_profile', 'captured_before_browser_pregrant', 'candidate_extension_id',
    'candidate_manifest_evidence_sha256', 'locked_setup_origin_patterns', 'runtime',
    'browser_extension_inventory', 'declared_optional_host_permissions', 'permissions', 'contains', 'evidence_sha256'
  ], 'browser pregrant baseline');
  const { evidence_sha256: reportedHash, ...payload } = evidence;
  if (!/^[0-9a-f]{64}$/.test(reportedHash) || reportedHash !== sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'))) throw new Error('browser pregrant baseline hash mismatch');
  const manifest = validateCandidateManifestEvidence(candidateManifestEvidence);
  if (payload.schema_version !== 'mailshade.browser-pregrant-baseline.v1' || payload.nonce !== nonce || payload.fresh_profile !== true || payload.captured_before_browser_pregrant !== true || payload.candidate_manifest_evidence_sha256 !== candidateManifestEvidence.evidence_sha256) throw new Error('browser pregrant baseline binding is invalid');
  if (!payload.runtime || typeof payload.runtime !== 'object' || Array.isArray(payload.runtime)) throw new Error('browser pregrant baseline runtime is invalid');
  assertExactKeys(payload.runtime, ['extension_id', 'extension_version', 'manifest_version', 'target_url', 'target_kind'], 'browser pregrant baseline runtime');
  if (!EXTENSION_ID_RE.test(payload.candidate_extension_id) || payload.runtime.extension_id !== payload.candidate_extension_id || payload.runtime.extension_version !== manifest.extension_version || payload.runtime.manifest_version !== manifest.manifest_version || payload.runtime.target_kind !== 'extension_page' || payload.runtime.target_url !== `chrome-extension://${payload.candidate_extension_id}/manifest.json`) throw new Error('browser pregrant baseline runtime identity mismatch');
  validateCanonicalExtensionUrl(payload.runtime.target_url, payload.candidate_extension_id, 'browser pregrant baseline runtime URL');
  validateBrowserExtensionInventory(payload.browser_extension_inventory, manifest, payload.candidate_extension_id);
  const lockedPatterns = setupOrigins.map(({ origin }) => exactOriginPattern(origin)).sort();
  if (canonicalStringify(sortedUniqueStrings(payload.locked_setup_origin_patterns, 'baseline locked setup origins')) !== canonicalStringify(lockedPatterns)) throw new Error('browser pregrant baseline setup-origin binding mismatch');
  const declared = sortedUniqueStrings(payload.declared_optional_host_permissions, 'baseline declared optional host permissions');
  if (canonicalStringify(declared) !== canonicalStringify(manifest.optional_host_permissions)) throw new Error('browser pregrant baseline declaration differs from extracted candidate manifest');
  const permissions = validatePermissionSnapshot(payload.permissions, 'browser pregrant baseline permissions');
  validatePermissionSnapshotAgainstManifest(permissions, manifest, 'browser pregrant baseline permissions');
  validateContainsMap(payload.contains, lockedPatterns, permissions, 'browser pregrant baseline contains');
  for (const { origin, pattern } of setupOrigins.map(({ origin }) => ({ origin, pattern: exactOriginPattern(origin) }))) {
    const requiredAtFreshInstall = manifest.required_host_permissions.some((candidate) => patternCoversOrigin(candidate, origin));
    if (payload.contains[pattern] !== requiredAtFreshInstall) throw new Error(`fresh-profile pregrant baseline is inconsistent with required manifest hosts: ${pattern}`);
  }
  return payload;
}

export async function browserPregrantOptionalHosts(context, setupOrigins, before, baselineEvidence, candidateIdentity) {
  if (!baselineEvidence || !/^[0-9a-f]{64}$/.test(baselineEvidence.evidence_sha256)) throw new Error('browser pregrant baseline evidence is required');
  const { evidence_sha256: baselineHash, ...baselinePayload } = baselineEvidence;
  if (baselineHash !== sha256Bytes(Buffer.from(canonicalStringify(baselinePayload), 'utf8')) || baselineEvidence.candidate_extension_id !== before.runtime.extension_id || canonicalStringify(baselineEvidence.runtime) !== canonicalStringify(before.runtime) || canonicalStringify(baselineEvidence.declared_optional_host_permissions) !== canonicalStringify(before.declared_optional_host_permissions) || canonicalStringify(baselineEvidence.permissions) !== canonicalStringify(before.permissions) || canonicalStringify(baselineEvidence.contains) !== canonicalStringify(before.contains)) throw new Error('browser pregrant baseline evidence differs from live pregrant state');
  const permitted = setupOrigins.map(({ id, origin }) => ({ id, origin, pattern: exactOriginPattern(origin) }));
  const declared = before.declared_optional_host_permissions;
  const requested = permitted.filter(({ origin, pattern }) => !before.contains[pattern] && declared.some((candidate) => patternCoversOrigin(candidate, origin)));
  const requestedOrigins = requested.map(({ pattern }) => pattern).sort();
  const alreadyContainedOrigins = permitted.filter(({ pattern }) => before.contains[pattern]).map(({ pattern }) => pattern).sort();
  const unsupportedOrigins = permitted.filter(({ pattern }) => !before.contains[pattern] && !requestedOrigins.includes(pattern)).map(({ pattern }) => pattern).sort();
  const base = {
    schema_version: 'mailshade.browser-pregrant-evidence.v1',
    environment_label: 'browser-pregranted test environment',
    native_onboarding_prompt_tested: false,
    mechanism: 'chrome-developer-private-runtime-grant-then-public-permissions-request.v1',
    browser_mode: 'headed-unattended',
    candidate_extension_id: before.runtime.extension_id,
    baseline_evidence_sha256: baselineEvidence?.evidence_sha256 ?? null,
    locked_setup_origin_patterns: permitted.map(({ pattern }) => pattern).sort(),
    declared_optional_host_permissions: declared,
    requested_origins: requestedOrigins,
    already_contained_origins: alreadyContainedOrigins,
    unsupported_origins: unsupportedOrigins,
    before: { permissions: before.permissions, contains: before.contains }
  };
  if (requestedOrigins.length === 0) {
    const after = await observeCandidateRuntime(context, setupOrigins, before.runtime, candidateIdentity);
    assertSameRuntime(before, after);
    if (canonicalStringify(after.permissions) !== canonicalStringify(before.permissions) || canonicalStringify(after.contains) !== canonicalStringify(before.contains)) throw new Error('candidate permission state changed during an empty browser pregrant');
    const payload = {
      ...base,
      status: 'not_required',
      webui_runtime_grant: null,
      public_optional_request: null,
      after: { permissions: after.permissions, contains: after.contains },
      exact_delta: { permissions: [], origins: [] },
      limitation: 'This gate prepares host-permission state only; it does not test native onboarding UI, product settings, rules, or blocking.'
    };
    return { ...payload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')) };
  }

  const webui = await context.newPage();
  let webuiResult;
  try {
    await bounded(webui.goto('chrome://extensions/', { waitUntil: 'domcontentloaded', timeout: GRANT_TIMEOUT_MS }), 'chrome extensions WebUI navigation');
    webuiResult = await bounded(webui.evaluate(async ({ extensionId, origins }) => {
      if (typeof chrome?.developerPrivate?.addHostPermission !== 'function') return { api_available: false, applied_origins: [] };
      const applied = [];
      for (const origin of origins) {
        await chrome.developerPrivate.addHostPermission(extensionId, origin);
        applied.push(origin);
      }
      return { api_available: true, applied_origins: applied };
    }, { extensionId: before.runtime.extension_id, origins: requestedOrigins }), 'Chrome WebUI runtime host grant');
  } finally {
    await webui.close().catch(() => {});
  }
  if (webuiResult?.api_available !== true || canonicalStringify(webuiResult.applied_origins) !== canonicalStringify(requestedOrigins)) throw new Error('Chrome WebUI runtime host grant was unavailable or incomplete');

  const intermediate = await observeCandidateRuntime(context, setupOrigins, before.runtime, candidateIdentity);
  assertSameRuntime(before, intermediate);
  if (canonicalStringify(intermediate.permissions) !== canonicalStringify(before.permissions) || requestedOrigins.some((origin) => intermediate.contains[origin])) {
    throw new Error('private WebUI runtime grant alone unexpectedly activated optional host permission');
  }

  const permissionPage = await context.newPage();
  let publicResult;
  try {
    await bounded(permissionPage.goto(`chrome-extension://${before.runtime.extension_id}/manifest.json`, { waitUntil: 'domcontentloaded', timeout: GRANT_TIMEOUT_MS }), 'extension permission document navigation');
    const session = await context.newCDPSession(permissionPage);
    try {
      const response = await bounded(session.send('Runtime.evaluate', {
        expression: `(async()=>{const origins=${JSON.stringify(requestedOrigins)};const granted=await chrome.permissions.request({origins});return {granted,contains:await chrome.permissions.contains({origins}),permissions:await chrome.permissions.getAll()};})()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
      }), 'public optional host permission request');
      if (response.exceptionDetails || response.result?.subtype === 'error' || !response.result?.value) throw new Error('public optional host permission request raised an exception');
      publicResult = response.result.value;
    } finally {
      await session.detach().catch(() => {});
    }
  } finally {
    await permissionPage.close().catch(() => {});
  }
  if (publicResult.granted !== true || publicResult.contains !== true) throw new Error('public optional host permission request was not granted');
  publicResult.permissions = normalizePermissions(publicResult.permissions);

  const after = await observeCandidateRuntime(context, setupOrigins, before.runtime, candidateIdentity);
  assertSameRuntime(before, after);
  const delta = permissionDelta(before.permissions, after.permissions);
  if (delta.permissions.length !== 0 || canonicalStringify(delta.origins) !== canonicalStringify(requestedOrigins)) throw new Error('browser pregrant permission delta is not the exact requested origin set');
  if (requestedOrigins.some((origin) => !after.contains[origin])) throw new Error('candidate runtime does not contain every browser-pregranted origin');
  if (canonicalStringify(publicResult.permissions) !== canonicalStringify(after.permissions)) throw new Error('public request result disagrees with independent candidate runtime permission state');

  const payload = {
    ...base,
    status: 'granted',
    webui_runtime_grant: {
      api_available: webuiResult.api_available,
      applied_origins: webuiResult.applied_origins,
      permissions_after_private_api: intermediate.permissions,
      contains_after_private_api: Object.fromEntries(requestedOrigins.map((origin) => [origin, intermediate.contains[origin]]))
    },
    public_optional_request: {
      document_url: `chrome-extension://${before.runtime.extension_id}/manifest.json`,
      cdp_user_gesture: true,
      granted: publicResult.granted,
      contains: publicResult.contains,
      permissions: publicResult.permissions
    },
    after: { permissions: after.permissions, contains: after.contains },
    exact_delta: delta,
    limitation: 'This gate prepares host-permission state only; it does not test native onboarding UI, product settings, rules, or blocking.'
  };
  return { ...payload, evidence_sha256: sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8')) };
}

function sortedUniqueStrings(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error(`${label} must be a string array`);
  const normalized = [...new Set(value)].sort();
  if (canonicalStringify(value) !== canonicalStringify(normalized)) throw new Error(`${label} must be sorted and unique`);
  return normalized;
}

function permissionsContainOrigin(permissions, origin) {
  const url = new URL(origin.slice(0, -2));
  return permissions.origins.some((pattern) => patternCoversOrigin(pattern, url.origin));
}

function validatePermissionSnapshot(value, label) {
  const normalized = normalizePermissions(value);
  if (canonicalStringify(value) !== canonicalStringify(normalized)) throw new Error(`${label} must be sorted and unique`);
  return normalized;
}

function validatePermissionSnapshotAgainstManifest(permissions, manifest, label, allowedOptionalOrigins = []) {
  if (canonicalStringify(permissions.permissions) !== canonicalStringify(manifest.required_api_permissions)) throw new Error(`${label} API permissions differ from the exact required manifest declaration`);
  const expectedOrigins = [...new Set([...manifest.required_host_permissions, ...allowedOptionalOrigins])].sort();
  if (canonicalStringify(permissions.origins) !== canonicalStringify(expectedOrigins)) throw new Error(`${label} origins differ from the exact required-plus-pregranted manifest contract`);
  const allowedOptional = new Set(allowedOptionalOrigins);
  for (const origin of permissions.origins) {
    if (allowedOptional.has(origin)) {
      if (!HOST_PATTERN_RE.test(origin)) throw new Error(`${label} contains an invalid pregranted setup-origin pattern: ${origin}`);
      continue;
    }
    if (!manifest.required_host_permissions.includes(origin)) throw new Error(`${label} contains an origin outside the exact required manifest declaration: ${origin}`);
  }
}

function validateContainsMap(value, permittedOrigins, permissions, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  if (canonicalStringify(Object.keys(value).sort()) !== canonicalStringify(permittedOrigins)) throw new Error(`${label} keys do not match permitted origins`);
  for (const origin of permittedOrigins) {
    if (typeof value[origin] !== 'boolean' || value[origin] !== permissionsContainOrigin(permissions, origin)) throw new Error(`${label}.${origin} disagrees with permission origins`);
  }
}

export function validateBrowserPregrantEvidence(evidence, setupOrigins, independentlyObserved, baselineEvidence, candidateManifestEvidence, nonce) {
  assertExactKeys(evidence, [
    'schema_version', 'environment_label', 'native_onboarding_prompt_tested', 'mechanism', 'browser_mode',
    'candidate_extension_id', 'baseline_evidence_sha256', 'locked_setup_origin_patterns', 'declared_optional_host_permissions', 'requested_origins',
    'already_contained_origins', 'unsupported_origins', 'before', 'status', 'webui_runtime_grant',
    'public_optional_request', 'after', 'exact_delta', 'limitation', 'evidence_sha256'
  ], 'browser pregrant evidence');
  const { evidence_sha256: reportedHash, ...payload } = evidence;
  if (!/^[0-9a-f]{64}$/.test(reportedHash) || reportedHash !== sha256Bytes(Buffer.from(canonicalStringify(payload), 'utf8'))) throw new Error('browser pregrant evidence hash mismatch');
  if (payload.schema_version !== 'mailshade.browser-pregrant-evidence.v1' || payload.environment_label !== 'browser-pregranted test environment' || payload.native_onboarding_prompt_tested !== false || payload.browser_mode !== 'headed-unattended' || payload.mechanism !== 'chrome-developer-private-runtime-grant-then-public-permissions-request.v1') throw new Error('browser pregrant environment or mechanism label is invalid');
  if (payload.limitation !== 'This gate prepares host-permission state only; it does not test native onboarding UI, product settings, rules, or blocking.') throw new Error('browser pregrant limitation disclosure is missing');
  const manifest = validateCandidateManifestEvidence(candidateManifestEvidence);
  const baseline = validatePregrantBaselineEvidence(baselineEvidence, setupOrigins, candidateManifestEvidence, nonce);
  if (payload.baseline_evidence_sha256 !== baselineEvidence.evidence_sha256) throw new Error('browser pregrant baseline artifact binding mismatch');
  if (!independentlyObserved?.runtime || payload.candidate_extension_id !== independentlyObserved.runtime.extension_id || payload.candidate_extension_id !== baseline.candidate_extension_id || !EXTENSION_ID_RE.test(payload.candidate_extension_id)) throw new Error('browser pregrant candidate runtime ID binding mismatch');
  if (independentlyObserved.runtime.extension_version !== manifest.extension_version || independentlyObserved.runtime.manifest_version !== manifest.manifest_version) throw new Error('independently observed runtime differs from extracted candidate manifest');
  validateBrowserExtensionInventory(independentlyObserved.browser_extension_inventory, manifest, payload.candidate_extension_id);
  if (canonicalStringify(independentlyObserved.browser_extension_inventory) !== canonicalStringify(baseline.browser_extension_inventory)) throw new Error('browser extension inventory changed after baseline');
  if (!['granted', 'not_required'].includes(payload.status)) throw new Error('browser pregrant did not complete');

  const permittedRecords = setupOrigins.map(({ origin }) => ({ origin, pattern: exactOriginPattern(origin) }));
  const permitted = permittedRecords.map(({ pattern }) => pattern).sort();
  if (canonicalStringify(sortedUniqueStrings(payload.locked_setup_origin_patterns, 'browser pregrant locked setup origins')) !== canonicalStringify(permitted)) throw new Error('browser pregrant locked setup-origin binding mismatch');
  const declared = sortedUniqueStrings(payload.declared_optional_host_permissions, 'declared optional host permissions');
  for (const pattern of declared) if (!isManifestHostPattern(pattern)) throw new Error('invalid declared optional host pattern in browser pregrant evidence');
  if (canonicalStringify(declared) !== canonicalStringify(manifest.optional_host_permissions) || canonicalStringify(declared) !== canonicalStringify(independentlyObserved.declared_optional_host_permissions)) throw new Error('browser pregrant declaration differs from manifest or independent runtime');
  const requested = sortedUniqueStrings(payload.requested_origins, 'browser pregrant requested origins');
  const alreadyContained = sortedUniqueStrings(payload.already_contained_origins, 'browser pregrant already-contained origins');
  const unsupported = sortedUniqueStrings(payload.unsupported_origins, 'browser pregrant unsupported origins');

  assertExactKeys(payload.before, ['permissions', 'contains'], 'browser pregrant before');
  const beforePermissions = validatePermissionSnapshot(payload.before.permissions, 'browser pregrant before permissions');
  validatePermissionSnapshotAgainstManifest(beforePermissions, manifest, 'browser pregrant before permissions');
  validateContainsMap(payload.before.contains, permitted, beforePermissions, 'browser pregrant before contains');
  if (canonicalStringify(beforePermissions) !== canonicalStringify(baseline.permissions) || canonicalStringify(payload.before.contains) !== canonicalStringify(baseline.contains)) throw new Error('browser pregrant before state differs from the runner baseline artifact');
  const expectedRequested = permittedRecords.filter(({ origin, pattern }) => !payload.before.contains[pattern] && declared.some((candidate) => patternCoversOrigin(candidate, origin))).map(({ pattern }) => pattern).sort();
  const expectedAlready = permitted.filter((pattern) => payload.before.contains[pattern]).sort();
  const expectedUnsupported = permitted.filter((pattern) => !payload.before.contains[pattern] && !expectedRequested.includes(pattern)).sort();
  if (canonicalStringify(requested) !== canonicalStringify(expectedRequested) || canonicalStringify(alreadyContained) !== canonicalStringify(expectedAlready) || canonicalStringify(unsupported) !== canonicalStringify(expectedUnsupported)) throw new Error('browser pregrant origin partition is inconsistent');

  assertExactKeys(payload.after, ['permissions', 'contains'], 'browser pregrant after');
  const afterPermissions = validatePermissionSnapshot(payload.after.permissions, 'browser pregrant after permissions');
  validatePermissionSnapshotAgainstManifest(afterPermissions, manifest, 'browser pregrant after permissions', requested);
  validateContainsMap(payload.after.contains, permitted, afterPermissions, 'browser pregrant after contains');
  assertExactKeys(payload.exact_delta, ['permissions', 'origins'], 'browser pregrant exact delta');
  const deltaPermissions = sortedUniqueStrings(payload.exact_delta.permissions, 'browser pregrant API delta');
  const deltaOrigins = sortedUniqueStrings(payload.exact_delta.origins, 'browser pregrant origin delta');
  const recomputedDelta = permissionDelta(beforePermissions, afterPermissions);
  if (deltaPermissions.length !== 0 || canonicalStringify(deltaPermissions) !== canonicalStringify(recomputedDelta.permissions) || canonicalStringify(deltaOrigins) !== canonicalStringify(recomputedDelta.origins) || canonicalStringify(deltaOrigins) !== canonicalStringify(requested)) throw new Error('browser pregrant exact permission delta is invalid');
  const finalPermissions = validatePermissionSnapshot(independentlyObserved.permissions, 'independently observed setup permissions');
  validatePermissionSnapshotAgainstManifest(finalPermissions, manifest, 'independently observed setup permissions', requested);
  if (canonicalStringify(afterPermissions) !== canonicalStringify(finalPermissions)) throw new Error('browser pregrant final permissions differ from independently observed setup permissions');
  validateContainsMap(independentlyObserved.contains, permitted, finalPermissions, 'independently observed setup contains');
  if (canonicalStringify(payload.after.contains) !== canonicalStringify(independentlyObserved.contains)) throw new Error('browser pregrant final contains differs from independently observed setup state');

  if (payload.status === 'not_required') {
    if (requested.length !== 0 || payload.webui_runtime_grant !== null || payload.public_optional_request !== null || canonicalStringify(afterPermissions) !== canonicalStringify(beforePermissions) || canonicalStringify(payload.after.contains) !== canonicalStringify(payload.before.contains)) throw new Error('not-required browser pregrant branch is inconsistent');
  } else {
    if (requested.length === 0) throw new Error('granted browser pregrant branch has no requested origins');
    assertExactKeys(payload.webui_runtime_grant, ['api_available', 'applied_origins', 'permissions_after_private_api', 'contains_after_private_api'], 'browser WebUI runtime grant');
    if (payload.webui_runtime_grant.api_available !== true || canonicalStringify(sortedUniqueStrings(payload.webui_runtime_grant.applied_origins, 'browser WebUI applied origins')) !== canonicalStringify(requested)) throw new Error('browser WebUI runtime grant did not apply the exact requested origins');
    const intermediatePermissions = validatePermissionSnapshot(payload.webui_runtime_grant.permissions_after_private_api, 'browser WebUI intermediate permissions');
    validatePermissionSnapshotAgainstManifest(intermediatePermissions, manifest, 'browser WebUI intermediate permissions');
    if (canonicalStringify(intermediatePermissions) !== canonicalStringify(beforePermissions)) throw new Error('private WebUI API alone unexpectedly changed public extension permissions');
    if (!payload.webui_runtime_grant.contains_after_private_api || typeof payload.webui_runtime_grant.contains_after_private_api !== 'object' || Array.isArray(payload.webui_runtime_grant.contains_after_private_api) || canonicalStringify(Object.keys(payload.webui_runtime_grant.contains_after_private_api).sort()) !== canonicalStringify(requested) || requested.some((origin) => payload.webui_runtime_grant.contains_after_private_api[origin] !== false)) throw new Error('private WebUI API alone negative control failed');
    assertExactKeys(payload.public_optional_request, ['document_url', 'cdp_user_gesture', 'granted', 'contains', 'permissions'], 'public optional permission request');
    if (payload.public_optional_request.document_url !== `chrome-extension://${payload.candidate_extension_id}/manifest.json` || payload.public_optional_request.cdp_user_gesture !== true || payload.public_optional_request.granted !== true || payload.public_optional_request.contains !== true) throw new Error('public optional permission request evidence is invalid');
    const publicPermissions = validatePermissionSnapshot(payload.public_optional_request.permissions, 'public optional request permissions');
    validatePermissionSnapshotAgainstManifest(publicPermissions, manifest, 'public optional request permissions', requested);
    if (canonicalStringify(publicPermissions) !== canonicalStringify(afterPermissions) || requested.some((origin) => payload.after.contains[origin] !== true)) throw new Error('public optional request disagrees with final independent permission state');
  }
  return payload;
}
