import {
  CdpConnection,
  clickTestId,
  closePage,
  createPage,
  discoverExtensionId,
  ensureCheckboxChecked,
  pollValue,
} from './lib/cdp.mjs';
import {
  canonicalSha256,
  findCalibration,
  normalizePermissions,
  produceReadinessArtifact,
} from './lib/evidence.mjs';

export const EXPECTED_VERSION = '1.0.8';
export const CLIENT_IDS = ['gmail', 'outlook', 'office365', 'superhuman', 'yahoo', 'protonmail'];
export const EXPECTED_ORIGINS = [
  'https://mail.google.com/*',
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://mail.superhuman.com/*',
  'https://mail.yahoo.com/*',
  'https://mail.proton.me/*',
];

function sameStrings(left, right) {
  return (
    Array.isArray(left) &&
    left.length === right.length &&
    [...left].sort().every((value, index) => value === [...right].sort()[index])
  );
}

function isBlockTemplate(rule) {
  return (
    Number.isInteger(rule?.id) &&
    rule.id > 0 &&
    rule.id < 5_000 &&
    rule.action?.type === 'block' &&
    typeof rule.condition?.urlFilter === 'string'
  );
}

function supportsGmailProxy(filter) {
  if (!filter.startsWith('||')) return false;
  let body = filter.slice(2);
  if (body.endsWith('^')) body = body.slice(0, -1);
  const slash = body.indexOf('/');
  const host = (slash === -1 ? body : body.slice(0, slash)).toLowerCase();
  return (
    host.length > 0 &&
    !host.startsWith('.') &&
    !host.endsWith('.') &&
    !host.includes('..') &&
    /^[a-z0-9.-]+$/.test(host)
  );
}

function assertMailshadeRuntimeRuleShape({
  template,
  direct,
  proxy,
  expectedInitiators,
  expectsProxy,
}) {
  const expectedPriority = template.priority ?? 1;
  const expectedCaseSensitivity = template.condition.isUrlFilterCaseSensitive ?? false;
  const expectedDirectResourceTypes = template.condition.resourceTypes?.length
    ? template.condition.resourceTypes
    : ['image', 'ping'];
  if (
    direct?.id !== 10_000 + template.id ||
    direct.priority !== expectedPriority ||
    direct.action?.type !== 'block' ||
    direct.condition?.urlFilter !== template.condition.urlFilter ||
    direct.condition?.isUrlFilterCaseSensitive !== expectedCaseSensitivity ||
    !sameStrings(direct.condition?.resourceTypes, expectedDirectResourceTypes) ||
    !sameStrings(direct.condition?.initiatorDomains, expectedInitiators)
  ) {
    throw new Error(`Runtime direct rule does not match packaged template ${template.id}`);
  }
  if (!expectsProxy) {
    if (proxy !== undefined) {
      throw new Error(`Unexpected runtime Gmail proxy rule for packaged template ${template.id}`);
    }
    return;
  }
  if (
    proxy?.id !== 15_000 + template.id ||
    proxy.priority !== expectedPriority ||
    proxy.action?.type !== 'block' ||
    typeof proxy.condition?.regexFilter !== 'string' ||
    proxy.condition.regexFilter.length === 0 ||
    proxy.condition?.isUrlFilterCaseSensitive !== expectedCaseSensitivity ||
    !sameStrings(proxy.condition?.requestDomains, ['googleusercontent.com']) ||
    !sameStrings(proxy.condition?.resourceTypes, ['image']) ||
    !sameStrings(proxy.condition?.initiatorDomains, ['mail.google.com'])
  ) {
    throw new Error(`Runtime Gmail proxy rule does not match packaged template ${template.id}`);
  }
}

export function validateMailshadeRuntime(value) {
  if (!value || typeof value !== 'object') throw new Error('Mailshade runtime evidence is missing');
  for (const id of CLIENT_IDS) {
    if (value.settings?.clients?.[id] !== true) {
      throw new Error(`Mailshade onboarding did not persist enabled client ${id}`);
    }
  }
  const permissions = normalizePermissions(value.permissions);
  for (const origin of EXPECTED_ORIGINS) {
    if (!permissions.origins.includes(origin)) {
      throw new Error(`Mailshade candidate package lacks configured origin grant ${origin}`);
    }
  }
  if (!Array.isArray(value.dynamicRules) || !Array.isArray(value.pixelTemplates)) {
    throw new Error('Mailshade DNR evidence is malformed');
  }
  if (!Array.isArray(value.enabledStaticRulesets) || value.enabledStaticRulesets.length !== 0) {
    throw new Error('Mailshade packaged templates must remain disabled after dynamic activation');
  }
  const templates = value.pixelTemplates.filter(isBlockTemplate);
  if (templates.length === 0) throw new Error('Mailshade package exposes no blocking templates');
  const expectedDirectIds = new Set(templates.map((rule) => 10_000 + rule.id));
  const expectedProxyIds = new Set(
    templates
      .filter((rule) => supportsGmailProxy(rule.condition.urlFilter))
      .map((rule) => 15_000 + rule.id),
  );
  const expectedIds = new Set([...expectedDirectIds, ...expectedProxyIds]);
  const actualIds = new Set(value.dynamicRules.map((rule) => rule.id));
  if (expectedIds.size !== actualIds.size || [...expectedIds].some((id) => !actualIds.has(id))) {
    throw new Error(
      `Package-derived Mailshade dynamic rule ids do not match runtime: expected ${expectedIds.size}, got ${actualIds.size}`,
    );
  }
  const expectedInitiators = EXPECTED_ORIGINS.map((origin) => new URL(origin).hostname).sort();
  for (const template of templates) {
    assertMailshadeRuntimeRuleShape({
      template,
      direct: value.dynamicRules.find((rule) => rule.id === 10_000 + template.id),
      proxy: value.dynamicRules.find((rule) => rule.id === 15_000 + template.id),
      expectedInitiators,
      expectsProxy: expectedProxyIds.has(15_000 + template.id),
    });
  }
  return { permissions, templates };
}

export function buildSettingsSnapshot(value) {
  return {
    dnr: {
      dynamic_rules: [...value.dynamicRules].sort((left, right) => left.id - right.id),
      enabled_static_rulesets: [...value.enabledStaticRulesets].sort(),
      packaged_pixel_templates: [...value.pixelTemplates].sort((left, right) => left.id - right.id),
    },
    product_settings: value.settings,
  };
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

export async function setup(request) {
  const cdp = await CdpConnection.connect(request.cdp_endpoint);
  let page;
  try {
    const extensionId = await discoverExtensionId(cdp, EXPECTED_VERSION);
    page = await createPage(cdp, `chrome-extension://${extensionId}/onboarding.html`);
    const manifest = await cdp.evaluate(page.sessionId, 'chrome.runtime.getManifest()');
    if (manifest?.version !== EXPECTED_VERSION) {
      throw new Error(`Expected Mailshade ${EXPECTED_VERSION}, got ${manifest?.version}`);
    }
    if (![2, 3].includes(manifest.manifest_version)) {
      throw new Error(`Unsupported Mailshade manifest version ${manifest.manifest_version}`);
    }

    await clickTestId(cdp, page.sessionId, 'onboarding-cta-get-started');
    for (const clientId of CLIENT_IDS) {
      await ensureCheckboxChecked(cdp, page.sessionId, `onboarding-client-checkbox-${clientId}`);
    }
    await clickTestId(cdp, page.sessionId, 'onboarding-continue');
    await pollValue(
      cdp,
      page.sessionId,
      'document.querySelector(\'[data-testid="onboarding-step-trial"]\') !== null',
      { timeoutMs: 15_000 },
    );

    const runtimeEvidence = await pollValue(
      cdp,
      page.sessionId,
      `(async () => {
        const templateResponse = await fetch(chrome.runtime.getURL('rules/pixels.json'));
        if (!templateResponse.ok) throw new Error('packaged pixel rules were unreadable');
        const value = {
          dynamicRules: await chrome.declarativeNetRequest.getDynamicRules(),
          enabledStaticRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
          permissions: await chrome.permissions.getAll(),
          settings: await chrome.runtime.sendMessage({ type: 'settings:get' }),
          pixelTemplates: await templateResponse.json()
        };
        return value.dynamicRules.length > 0 ? value : null;
      })()`,
      { timeoutMs: 10_000 },
    );
    const { permissions } = validateMailshadeRuntime(runtimeEvidence);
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
        extension_version: manifest.version,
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
        extension_version: manifest.version,
        manifest_version: manifest.manifest_version,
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
