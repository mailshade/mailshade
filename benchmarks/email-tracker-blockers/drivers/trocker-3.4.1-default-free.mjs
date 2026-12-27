/* global chrome */

export const driverId = 'trocker-3.4.1-default-free-v1';
export const activationMode = 'default';
export const accessTier = 'free';
export const measurement = {
  mode: 'selector-fingerprint',
  selector: 'img.trsgn',
  readinessSelector: null,
  requirePositiveCalibration: true,
};

export async function configureExtension({ context, extensionId, manifest }) {
  if (manifest.version !== '3.4.1')
    throw new Error(`Expected Trocker 3.4.1, got ${manifest.version}`);
  if (!extensionId) throw new Error('Trocker runtime extension id was not observed');
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/${manifest.options_ui.page}`);
    const evidence = await poll(page, async () =>
      page.evaluate(async () => ({
        dynamicRuleCount: (await chrome.declarativeNetRequest.getDynamicRules()).length,
        enabledStaticRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
        permissions: await chrome.permissions.getAll(),
      })),
    );
    if (evidence.dynamicRuleCount !== 103) {
      throw new Error(`Expected 103 Trocker dynamic rules, got ${evidence.dynamicRuleCount}`);
    }
    if (evidence.enabledStaticRulesets.length !== 2) {
      throw new Error(
        `Expected two Trocker static rulesets, got ${evidence.enabledStaticRulesets.length}`,
      );
    }
    return {
      runtimeReady: true,
      readinessProof:
        'Extension-page DNR API returned 103 dynamic rules and two enabled static rulesets',
      qualifiers: [
        'Current public Trocker 3.4.1 default/free state; no setting was changed',
        'Rule counts are asserted by this versioned driver before any probe',
      ],
      evidence,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function poll(page, read) {
  const deadline = Date.now() + 10_000;
  let value;
  do {
    value = await read();
    if (value.dynamicRuleCount === 103 && value.enabledStaticRulesets.length === 2) return value;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  return value;
}
