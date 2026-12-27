/* global URL, chrome, fetch */

export const driverId = 'mailshade-1.0.8-candidate-free-v2';
export const activationMode = 'configured';
export const accessTier = 'free';
export const measurement = {
  mode: 'selector-fingerprint',
  selector: '.mailshade-banner',
  readinessSelector: null,
  requirePositiveCalibration: true,
};

const CLIENTS = {
  gmail: true,
  outlook: true,
  office365: true,
  superhuman: true,
  yahoo: true,
  protonmail: true,
};
const EXPECTED_ORIGINS = [
  'https://mail.google.com/*',
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://mail.superhuman.com/*',
  'https://mail.yahoo.com/*',
  'https://mail.proton.me/*',
];

export async function configureExtension({ context, extensionId, manifest }) {
  if (manifest.version !== '1.0.8')
    throw new Error(`Expected Mailshade 1.0.8, got ${manifest.version}`);
  if (!extensionId) throw new Error('Mailshade runtime extension id was not observed');
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/onboarding.html`);
    await page.getByTestId('onboarding-cta-get-started').click();
    for (const client of Object.keys(CLIENTS)) {
      await page.getByTestId(`onboarding-client-checkbox-${client}`).check();
    }
    await page.getByTestId('onboarding-continue').click();
    await page.getByTestId('onboarding-step-trial').waitFor({ timeout: 15_000 });
    const evidence = await poll(page, async () =>
      page.evaluate(async () => {
        const templateResponse = await fetch(chrome.runtime.getURL('rules/pixels.json'));
        if (!templateResponse.ok) {
          throw new Error(`Packaged pixel rules returned HTTP ${templateResponse.status}`);
        }
        return {
          dynamicRules: await chrome.declarativeNetRequest.getDynamicRules(),
          enabledStaticRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
          permissions: await chrome.permissions.getAll(),
          settings: await chrome.runtime.sendMessage({ type: 'settings:get' }),
          pixelTemplates: await templateResponse.json(),
        };
      }),
    );
    if (
      !Object.entries(CLIENTS).every(([id, enabled]) => evidence.settings.clients[id] === enabled)
    ) {
      throw new Error('Mailshade onboarding did not persist every locked client');
    }
    for (const origin of EXPECTED_ORIGINS) {
      if (!evidence.permissions.origins.includes(origin)) {
        throw new Error(`Mailshade candidate package lacks configured origin grant ${origin}`);
      }
    }
    const templates = evidence.pixelTemplates.filter(isBlockTemplate);
    const expectedDirectIds = new Set(templates.map((rule) => 10_000 + rule.id));
    const expectedProxyIds = new Set(
      templates
        .filter((rule) => supportsGmailProxy(rule.condition.urlFilter))
        .map((rule) => 15_000 + rule.id),
    );
    const expectedIds = new Set([...expectedDirectIds, ...expectedProxyIds]);
    const actualIds = new Set(evidence.dynamicRules.map((rule) => rule.id));
    if (expectedIds.size !== actualIds.size || [...expectedIds].some((id) => !actualIds.has(id))) {
      throw new Error(
        `Package-derived Mailshade dynamic rule ids do not match runtime: expected ${expectedIds.size}, got ${actualIds.size}`,
      );
    }
    const expectedInitiators = EXPECTED_ORIGINS.map((origin) => new URL(origin).hostname).sort();
    for (const template of templates) {
      const direct = evidence.dynamicRules.find((rule) => rule.id === 10_000 + template.id);
      const proxy = evidence.dynamicRules.find((rule) => rule.id === 15_000 + template.id);
      assertMailshadeRuntimeRuleShape({
        template,
        direct,
        proxy,
        expectedInitiators,
        expectsProxy: expectedProxyIds.has(15_000 + template.id),
      });
    }
    if (evidence.enabledStaticRulesets.length !== 0) {
      throw new Error('Mailshade packaged templates must remain disabled after dynamic activation');
    }
    return {
      runtimeReady: true,
      readinessProof: `Chrome APIs proved seven granted webmail origins and the exact package-derived ${expectedDirectIds.size} direct plus ${expectedProxyIds.size} Gmail-proxy dynamic rules; product settings were checked only as a secondary consistency signal`,
      qualifiers: [
        'Release-candidate 1.0.8 package; seven optional webmail origins were granted in the fresh profile through the normal onboarding interaction',
        'The production onboarding UI requested all client permissions from a Playwright trusted click and persisted all six enabled client keys before any probe',
        'Runtime DNR ids, direct filters, initiator domains and Gmail-proxy rule coverage were derived from and matched against the exact packaged pixels.json rather than a hard-coded count',
        'This driver never treats the candidate package as the current public Chrome Web Store version',
      ],
      evidence,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

export function assertMailshadeRuntimeRuleShape({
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

async function poll(page, read) {
  const deadline = Date.now() + 10_000;
  let value;
  do {
    value = await read();
    if (Array.isArray(value.dynamicRules) && value.dynamicRules.length > 0) return value;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  return value;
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

function sameStrings(left, right) {
  return (
    Array.isArray(left) &&
    left.length === right.length &&
    [...left].sort().every((value, index) => value === right[index])
  );
}
