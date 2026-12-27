import { Buffer } from 'node:buffer';
import net from 'node:net';
import { assertExactKeys, assertPlainObject, assertSha256, canonicalStringify, sha256Bytes } from './canonical.mjs';

const EXTENSION_ID_RE = /^[a-p]{32}$/;
const SENSITIVE_SETTING_KEY_RE = /(?:password|passwd|secret|token|cookie|authorization|credential|privatekey|apikey)/i;
const SENSITIVE_CALIBRATION_COMPONENT_RE = /(?:password|passwd|secret|token|cookie|authorization|credential|private[-_]?key|api[-_]?key|access[-_]?key)/i;
export const SETTINGS_SNAPSHOT_MAX_BYTES = 131072;

function hashCanonical(value) {
  return sha256Bytes(Buffer.from(canonicalStringify(value), 'utf8'));
}

function validateDataMinimizedSettings(value, label = 'settings', depth = 0) {
  if (depth > 8) throw new Error('settings snapshot nesting exceeds 8 levels');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label} contains a non-finite number`);
    return;
  }
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > 4096) throw new Error(`${label} string exceeds 4 KiB`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 256) throw new Error(`${label} array exceeds 256 items`);
    value.forEach((item, index) => validateDataMinimizedSettings(item, `${label}[${index}]`, depth + 1));
    return;
  }
  assertPlainObject(value, label);
  const entries = Object.entries(value);
  if (entries.length > 256) throw new Error(`${label} object exceeds 256 keys`);
  for (const [key, item] of entries) {
    if (key.length === 0 || key.length > 128) throw new Error(`${label} contains an invalid key length`);
    const normalizedKey = key.replace(/[^a-z0-9]/gi, '');
    if (SENSITIVE_SETTING_KEY_RE.test(normalizedKey)) throw new Error(`${label} contains a forbidden sensitive key: ${key}`);
    validateDataMinimizedSettings(item, `${label}.${key}`, depth + 1);
  }
}

function strictBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('readiness artifact is not strict base64');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('readiness artifact has a non-canonical base64 encoding');
  return bytes;
}

export function normalizePermissions(value) {
  assertExactKeys(value, ['permissions', 'origins'], 'permissions snapshot');
  for (const key of ['permissions', 'origins']) {
    if (!Array.isArray(value[key]) || value[key].some((item) => typeof item !== 'string')) {
      throw new Error(`permissions.${key} must be an array of strings`);
    }
  }
  return {
    permissions: [...new Set(value.permissions)].sort(),
    origins: [...new Set(value.origins)].sort()
  };
}

export function validateCanonicalExtensionUrl(value, extensionId, label) {
  if (!EXTENSION_ID_RE.test(extensionId)) throw new Error(`${label} extension ID is invalid`);
  if (typeof value !== 'string' || value.length > 2048) throw new Error(`${label} is invalid`);
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} is invalid`); }
  if (url.protocol !== 'chrome-extension:' || url.hostname !== extensionId || url.username || url.password || url.port || url.search || url.hash || value !== url.href) throw new Error(`${label} must be a canonical query-free fragment-free extension URL for the exact runtime ID`);
  if (url.pathname.length <= 1 || Buffer.byteLength(url.pathname, 'utf8') > 1024 || !/^\/(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})+$/.test(url.pathname)) throw new Error(`${label} must contain a bounded ASCII package-resource path`);
  for (const encodedSegment of url.pathname.split('/').filter(Boolean)) {
    let segment;
    try { segment = decodeURIComponent(encodedSegment); } catch { throw new Error(`${label} contains invalid percent encoding`); }
    if (segment === '.' || segment === '..' || /[\0-\x1f\x7f]/.test(segment)) throw new Error(`${label} contains an unsafe package-resource path segment`);
  }
  return url.href;
}

export function validateCalibrationUrl(imageUrl, corpus, nonce) {
  assertSha256(nonce, 'calibration nonce');
  if (typeof imageUrl !== 'string' || imageUrl.length > 2048) throw new Error('invalid calibration URL');
  let url;
  try {
    url = new URL(imageUrl);
  } catch {
    throw new Error('calibration URL is invalid');
  }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || (url.port && url.port !== '443')) {
    throw new Error('calibration URL must be credential-free query-free fragment-free HTTPS on the default port');
  }
  if (!hostname.includes('.') || net.isIP(hostname) || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.invalid')) {
    throw new Error('calibration URL must use a non-local DNS hostname');
  }
  if (imageUrl !== url.href) throw new Error('calibration URL must use canonical URL serialization');
  if (Buffer.byteLength(url.pathname, 'utf8') > 256 || !/^\/(?:[A-Za-z0-9._~-]+\/?)*$/.test(url.pathname)) {
    throw new Error('calibration URL pathname must be at most 256 ASCII bytes with conservative segments');
  }
  const pathnameSegments = url.pathname.split('/').filter(Boolean);
  if (pathnameSegments.some((segment) => segment.length > 64)) throw new Error('calibration URL pathname segment exceeds 64 ASCII bytes');
  if (SENSITIVE_CALIBRATION_COMPONENT_RE.test(`${hostname}${url.pathname}`)) throw new Error('calibration URL contains a sensitive-looking component');
  const nonceMarker = `setup-${nonce.slice(0, 12)}`;
  const hostnameHasMarker = hostname.split('.').some((label) => label.includes(nonceMarker));
  const pathnameHasMarker = url.pathname.split('/').some((segment) => segment.includes(nonceMarker));
  if (!hostnameHasMarker && !pathnameHasMarker) throw new Error('calibration URL lacks its run-bound synthetic nonce marker');
  const scoredHosts = new Set();
  const scoredUrls = new Set();
  const trackerPrefixes = new Set();
  for (const family of corpus.families) {
    for (const kind of ['tracker', 'benign']) {
      const scored = new URL(family[kind].url);
      scoredHosts.add(scored.hostname.toLowerCase());
      scoredUrls.add(scored.href);
    }
    trackerPrefixes.add(family.tracker.stable_path_prefix);
  }
  if (scoredHosts.has(hostname) || scoredUrls.has(url.href)) throw new Error('calibration URL overlaps a scored host or URL');
  for (const prefix of trackerPrefixes) {
    if (url.pathname.startsWith(prefix)) throw new Error('calibration URL overlaps a scored tracker path prefix');
  }
  return url.href;
}

export function validateSetupEvidence(evidence, bindings, corpus, independentlyObserved) {
  assertExactKeys(evidence, [
    'schema_version', 'status', 'nonce', 'candidate_package_sha256', 'setup_driver_sha256',
    'candidate_extension_tree_sha256',
    'runtime', 'permissions', 'permissions_sha256', 'settings', 'settings_sha256',
    'readiness_artifact_base64', 'readiness_artifact_sha256', 'calibration'
  ], 'setup evidence');
  if (evidence.schema_version !== 'mailshade.setup-evidence.v2' || evidence.status !== 'ready') throw new Error('setup evidence is not ready');
  assertSha256(evidence.nonce, 'setup evidence nonce');
  assertSha256(evidence.candidate_package_sha256, 'candidate package SHA-256');
  assertSha256(evidence.setup_driver_sha256, 'setup-driver SHA-256');
  if (evidence.nonce !== bindings.nonce || evidence.candidate_package_sha256 !== bindings.candidate_package_sha256 || evidence.candidate_extension_tree_sha256 !== bindings.candidate_extension_tree_sha256 || evidence.setup_driver_sha256 !== bindings.setup_driver_sha256) {
    throw new Error('setup evidence hash or nonce binding mismatch');
  }
  assertSha256(evidence.candidate_extension_tree_sha256, 'candidate extension tree SHA-256');
  assertSha256(evidence.permissions_sha256, 'permissions SHA-256');
  assertSha256(evidence.settings_sha256, 'settings SHA-256');
  assertSha256(evidence.readiness_artifact_sha256, 'readiness artifact SHA-256');

  assertExactKeys(evidence.runtime, ['extension_id', 'extension_version', 'manifest_version'], 'runtime evidence');
  if (!EXTENSION_ID_RE.test(evidence.runtime.extension_id) || ![2, 3].includes(evidence.runtime.manifest_version) || typeof evidence.runtime.extension_version !== 'string' || evidence.runtime.extension_version.length === 0) {
    throw new Error('invalid runtime evidence');
  }
  assertPlainObject(evidence.settings, 'settings snapshot');
  validateDataMinimizedSettings(evidence.settings);
  const settingsCanonical = canonicalStringify(evidence.settings);
  if (Buffer.byteLength(settingsCanonical) > SETTINGS_SNAPSHOT_MAX_BYTES) throw new Error('settings snapshot exceeds 128 KiB');
  if (hashCanonical(evidence.settings) !== evidence.settings_sha256) throw new Error('settings hash mismatch');

  const permissions = normalizePermissions(evidence.permissions);
  if (canonicalStringify(permissions) !== canonicalStringify(evidence.permissions)) throw new Error('permissions snapshot must be sorted and deduplicated');
  if (hashCanonical(permissions) !== evidence.permissions_sha256) throw new Error('permissions hash mismatch');
  const observedPermissions = normalizePermissions(independentlyObserved.permissions);
  if (canonicalStringify(permissions) !== canonicalStringify(observedPermissions)) throw new Error('driver permissions disagree with runtime permissions');

  const runtime = independentlyObserved.runtime;
  assertExactKeys(runtime, ['extension_id', 'extension_version', 'manifest_version', 'target_url', 'target_kind'], 'independently observed runtime');
  if (runtime.target_kind !== 'extension_page') throw new Error('independently observed runtime target must be the runner-owned extension page');
  if (!runtime || runtime.extension_id !== evidence.runtime.extension_id || runtime.extension_version !== evidence.runtime.extension_version || runtime.manifest_version !== evidence.runtime.manifest_version) {
    throw new Error('driver runtime evidence disagrees with the independently observed extension runtime');
  }
  validateCanonicalExtensionUrl(runtime.target_url, runtime.extension_id, 'independently observed runtime target URL');

  const artifactBytes = strictBase64(evidence.readiness_artifact_base64);
  if (sha256Bytes(artifactBytes) !== evidence.readiness_artifact_sha256) throw new Error('readiness artifact byte hash mismatch');
  let artifact;
  try {
    artifact = JSON.parse(artifactBytes.toString('utf8'));
  } catch {
    throw new Error('readiness artifact is not JSON');
  }
  if (artifactBytes.toString('utf8') !== canonicalStringify(artifact)) throw new Error('readiness artifact is not canonical JSON');
  assertExactKeys(artifact, ['schema_version', 'nonce', 'extension_id', 'extension_version', 'candidate_package_sha256', 'permissions_sha256', 'settings_sha256', 'ready'], 'readiness artifact');
  if (artifact.schema_version !== 'mailshade.extension-readiness.v1' || artifact.ready !== true || artifact.nonce !== bindings.nonce || artifact.extension_id !== runtime.extension_id || artifact.extension_version !== runtime.extension_version || artifact.candidate_package_sha256 !== bindings.candidate_package_sha256 || artifact.permissions_sha256 !== evidence.permissions_sha256 || artifact.settings_sha256 !== evidence.settings_sha256) {
    throw new Error('readiness artifact binding mismatch');
  }

  assertExactKeys(evidence.calibration, ['client_id', 'image_url'], 'calibration declaration');
  if (!corpus.clients.some((client) => client.id === evidence.calibration.client_id)) throw new Error('calibration client is not permitted');
  const calibrationUrl = validateCalibrationUrl(evidence.calibration.image_url, corpus, bindings.nonce);
  return { artifact, permissions, calibration_url: calibrationUrl };
}
