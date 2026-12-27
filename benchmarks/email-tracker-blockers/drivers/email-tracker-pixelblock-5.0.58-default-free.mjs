/* global chrome */

export const driverId = 'email-tracker-pixelblock-5.0.58-default-free-v2';
export const activationMode = 'default';
export const accessTier = 'free';
export const measurement = {
  mode: 'selector-fingerprint',
  selector: '.emailtracker_detector_icon, .emailtracker_detector_icon_popover_container',
  readinessSelector: null,
  readinessSelectorsByClient: {
    gmail: 'html[data-emailtracker-initialized="1"]',
    outlook: 'html[data-emailtracker-initialized="1"]',
    microsoft365: 'html[data-emailtracker-initialized="1"]',
    superhuman: null,
    yahoo: 'html[data-emailtracker-initialized="1"]',
    protonmail: null,
  },
  requirePositiveCalibration: true,
};

export async function configureExtension({ context, extensionId, manifest }) {
  if (manifest.version !== '5.0.58') {
    throw new Error(`Expected Email Tracker + Pixelblock 5.0.58, got ${manifest.version}`);
  }
  if (!extensionId) throw new Error('Extension runtime id was not observed');
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/${manifest.action.default_popup}`);
    const evidence = await poll(page, async () =>
      page.evaluate(async () => ({
        dynamicRuleCount: (await chrome.declarativeNetRequest.getDynamicRules()).length,
        enabledStaticRulesets: await chrome.declarativeNetRequest.getEnabledRulesets(),
        permissions: await chrome.permissions.getAll(),
      })),
    );
    if (evidence.dynamicRuleCount !== 1) {
      throw new Error(`Expected one default/free dynamic rule, got ${evidence.dynamicRuleCount}`);
    }
    if (evidence.enabledStaticRulesets.length < 1) {
      throw new Error('Expected the packaged static ruleset to be enabled');
    }
    return {
      runtimeReady: true,
      readinessProof:
        'Extension-page DNR API returned one dynamic rule and an enabled static ruleset',
      qualifiers: [
        'Current public 5.0.58 default/free state; the paid blocking setting was not enabled',
        'Default/free rule state is asserted by this versioned driver before any probe',
        'DOM readiness is required on the packaged Gmail, Microsoft and Yahoo content-script clients; Superhuman and Proton Mail remain explicit runtime-only matrix clients while selector fingerprinting and positive calibration stay enabled',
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
    if (value.dynamicRuleCount === 1 && value.enabledStaticRulesets.length >= 1) return value;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  return value;
}
