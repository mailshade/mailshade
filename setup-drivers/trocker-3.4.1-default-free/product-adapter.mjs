import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CdpConnection,
  closePage,
  createPage,
  discoverExtensionId,
  pollValue,
} from './lib/cdp.mjs';
import {
  canonicalSha256,
  findCalibration,
  normalizePermissions,
  produceReadinessArtifact,
} from './lib/evidence.mjs';

export const EXPECTED_VERSION = '3.4.1';
export const EXPECTED_DYNAMIC_RULE_COUNT = 103;
export const EXPECTED_STATIC_RULESET_COUNT = 2;

async function readCandidateManifest(candidateExtension) {
  const root = path.resolve(candidateExtension);
  const manifestPath = path.join(root, 'manifest.json');
  if (!manifestPath.startsWith(`${root}${path.sep}`)) {
    throw new Error('candidate manifest path escaped the extracted extension');
  }
  const bytes = await readFile(manifestPath);
  if (bytes.length === 0 || bytes.length > 1_048_576) {
    throw new Error('candidate manifest exceeds its byte bounds');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('candidate manifest is malformed');
  }
  return manifest;
}

function validateOptionsPage(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\')) {
    throw new Error('Trocker options page is missing');
  }
  const normalized = path.posix.normalize(value);
  if (normalized.startsWith('../') || normalized.startsWith('/') || normalized === '..') {
    throw new Error('Trocker options page escapes the extension root');
  }
  return normalized;
}

function validatePermittedClients(value) {
  return value.map((client) => {
    if (!client || typeof client.id !== 'string' || typeof client.origin !== 'string') {
      throw new Error('permitted client binding is malformed');
    }
    const origin = new URL(client.origin);
    if (origin.protocol !== 'https:' || origin.origin === 'null') {
      throw new Error(`permitted client ${client.id} is not an HTTPS origin`);
    }
    return { id: client.id, origin: origin.origin };
  });
}

export function validateTrockerRuntime(value) {
  if (!value || typeof value !== 'object') throw new Error('Trocker runtime evidence is missing');
  if (!Array.isArray(value.dynamicRules)) throw new Error('Trocker dynamic rules are malformed');
  if (value.dynamicRules.length !== EXPECTED_DYNAMIC_RULE_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_DYNAMIC_RULE_COUNT} Trocker dynamic rules, got ${value.dynamicRules.length}`,
    );
  }
  if (!Array.isArray(value.enabledStaticRulesets)) {
    throw new Error('Trocker enabled static rulesets are malformed');
  }
  if (value.enabledStaticRulesets.length !== EXPECTED_STATIC_RULESET_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_STATIC_RULESET_COUNT} Trocker static rulesets, got ${value.enabledStaticRulesets.length}`,
    );
  }
  if (new Set(value.enabledStaticRulesets).size !== value.enabledStaticRulesets.length) {
    throw new Error('Trocker enabled static rulesets contain duplicates');
  }
  const ids = value.dynamicRules.map((rule) => rule?.id);
  if (ids.some((id) => !Number.isInteger(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Trocker dynamic rule ids are invalid or duplicated');
  }
  return { permissions: normalizePermissions(value.permissions) };
}

export function buildSettingsSnapshot(value) {
  return {
    dynamic_rules: [...value.dynamicRules].sort((left, right) => left.id - right.id),
    enabled_static_rulesets: [...value.enabledStaticRulesets].sort(),
  };
}

export async function setup(request) {
  const candidateManifest = await readCandidateManifest(request.candidate_extension);
  if (candidateManifest.version !== EXPECTED_VERSION) {
    throw new Error(`Expected Trocker ${EXPECTED_VERSION}, got ${candidateManifest.version}`);
  }
  if (![2, 3].includes(candidateManifest.manifest_version)) {
    throw new Error(`Unsupported Trocker manifest version ${candidateManifest.manifest_version}`);
  }
  const optionsPage = validateOptionsPage(candidateManifest.options_ui?.page);
  const cdp = await CdpConnection.connect(request.cdp_endpoint);
  let page;
  try {
    const extensionId = await discoverExtensionId(cdp, EXPECTED_VERSION);
    page = await createPage(cdp, `chrome-extension://${extensionId}/${optionsPage}`);
    const runtimeManifest = await cdp.evaluate(page.sessionId, 'chrome.runtime.getManifest()');
    if (
      runtimeManifest?.version !== EXPECTED_VERSION ||
      runtimeManifest.manifest_version !== candidateManifest.manifest_version
    ) {
      throw new Error('Trocker runtime manifest does not match the extracted candidate manifest');
    }

    const runtimeEvidence = await pollValue(
      cdp,
      page.sessionId,
      `(async () => {
        const value = {
          dynamicRules: await chrome.declarativeNetRequest.getDynamicRules(),
          enabledStaticRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
          permissions: await chrome.permissions.getAll()
        };
        return value.dynamicRules.length === ${EXPECTED_DYNAMIC_RULE_COUNT} &&
          value.enabledStaticRulesets.length === ${EXPECTED_STATIC_RULESET_COUNT}
          ? value
          : null;
      })()`,
      { timeoutMs: 10_000 },
    );
    const { permissions } = validateTrockerRuntime(runtimeEvidence);
    const settings = buildSettingsSnapshot(runtimeEvidence);
    const permissionsSha256 = canonicalSha256(permissions);
    const settingsSha256 = canonicalSha256(settings);
    const permittedClients = validatePermittedClients(request.permitted_clients);
    const calibration = await findCalibration(
      cdp,
      page.sessionId,
      runtimeEvidence.dynamicRules,
      permittedClients,
      request.nonce,
    );
    const readiness = await produceReadinessArtifact(
      cdp,
      page.sessionId,
      {
        schema_version: 'mailshade.extension-readiness.v1',
        nonce: request.nonce,
        extension_id: extensionId,
        extension_version: runtimeManifest.version,
        candidate_package_sha256: request.candidate_package_sha256,
        permissions_sha256: permissionsSha256,
        settings_sha256: settingsSha256,
        ready: true,
      },
      extensionId,
    );

    return {
      schema_version: 'mailshade.setup-evidence.v2',
      status: 'ready',
      nonce: request.nonce,
      candidate_package_sha256: request.candidate_package_sha256,
      candidate_extension_tree_sha256: request.candidate_extension_tree_sha256,
      setup_driver_sha256: request.setup_driver_sha256,
      runtime: {
        extension_id: extensionId,
        extension_version: runtimeManifest.version,
        manifest_version: runtimeManifest.manifest_version,
      },
      permissions,
      permissions_sha256: permissionsSha256,
      settings,
      settings_sha256: settingsSha256,
      ...readiness,
      calibration,
    };
  } finally {
    await closePage(cdp, page);
    cdp.close();
  }
}
