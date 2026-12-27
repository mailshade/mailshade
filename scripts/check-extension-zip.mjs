#!/usr/bin/env node
/**
 * scripts/check-extension-zip.mjs
 *
 * Preflight smoke test: extract the built .zip → load into chromium via
 * launchPersistentContext → assert SW boots + zero errors in
 * chrome://extensions. Catches the class of launch bugs that slip through
 * unit tests (chrome API mocked) and Playwright e2e (--load-extension=.output
 * bypasses the zip packaging round-trip).
 *
 * Usage:
 *   node scripts/check-extension-zip.mjs
 *   pnpm check:zip
 *
 * Exit 0 on pass, exit 1 on failure.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkInboxAdRules } from './check-inbox-ad-rules.mjs';
import { checkPackedBilling } from './check-packed-billing.mjs';

// ---------------------------------------------------------------------------
// 0. Resolve repo root and playwright import
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..');

// @playwright/test is a devDep — resolve via the project node_modules.
// We use @playwright/test (not `playwright` bare) because pnpm only
// symlinks @playwright/test into node_modules, not the bare `playwright`
// package. Both expose the same chromium browser object.
const playwrightPkg = path.join(REPO_ROOT, 'node_modules', '@playwright', 'test');
const { chromium } = await import(path.join(playwrightPkg, 'index.mjs').replace(/\\/g, '/'));

// ---------------------------------------------------------------------------
// 1. Find zip
// ---------------------------------------------------------------------------

const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const zipRelative = `.output/mailshade-${version}-chrome.zip`;
const zipPath = path.join(REPO_ROOT, zipRelative);

if (!fs.existsSync(zipPath)) {
  process.stderr.write(
    `missing zip — run pnpm build && pnpm zip first\n  expected: ${zipRelative}\n`,
  );
  process.exit(1);
}

const zipSizeKb = Math.round(fs.statSync(zipPath).size / 1024);

// ---------------------------------------------------------------------------
// 2. Extract zip into temp dir
// ---------------------------------------------------------------------------

const runStamp = Date.now();
const extractedDir = path.join(os.tmpdir(), `mailshade-zip-smoke-${runStamp}`);
const profileDir = path.join(os.tmpdir(), `mailshade-zip-smoke-profile-${runStamp}`);

fs.mkdirSync(extractedDir, { recursive: true });

try {
  execSync(`unzip -q "${zipPath}" -d "${extractedDir}"`, { stdio: 'pipe' });
} catch (err) {
  process.stderr.write(`unzip failed: ${err.message}\n`);
  process.exit(1);
}

// Verify critical files exist in the extracted dir
const required = ['manifest.json', 'background.js', 'rules/pixels.json'];
const missing = required.filter((f) => !fs.existsSync(path.join(extractedDir, f)));
if (missing.length > 0) {
  process.stderr.write(
    `zip is missing required files: ${missing.join(', ')}\n  extracted to: ${extractedDir}\n`,
  );
  process.exit(1);
}

const fileCount = execSync(`find "${extractedDir}" -type f | wc -l`, {
  encoding: 'utf8',
})
  .trim()
  .replace(/\s+/g, '');

const manifestPath = path.join(extractedDir, 'manifest.json');
const packedManifestText = fs.readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(packedManifestText);
let inboxAdContract;
try {
  inboxAdContract = checkInboxAdRules(extractedDir);
} catch (error) {
  process.stderr.write(`packed Inbox Shield contract failed: ${error.message}\n`);
  process.exit(1);
}
const inboxAdRulesetIds = (manifest.declarative_net_request?.rule_resources || [])
  .map((entry) => entry.id)
  .filter((id) => typeof id === 'string' && id.startsWith('inbox-ads-'))
  .sort();
const gmailInboxAdRules = JSON.parse(
  fs.readFileSync(path.join(extractedDir, 'rules', 'inbox-ads-gmail.json'), 'utf8'),
);
const inboxAdMatchDomain = gmailInboxAdRules[0]?.condition?.requestDomains?.[0];
if (typeof inboxAdMatchDomain !== 'string' || inboxAdMatchDomain.length === 0) {
  process.stderr.write('packed Gmail Inbox Shield ruleset has no testable request domain\n');
  process.exit(1);
}
const packedPixelRules = JSON.parse(
  fs.readFileSync(path.join(extractedDir, 'rules', 'pixels.json'), 'utf8'),
);
if (!Array.isArray(packedPixelRules) || packedPixelRules.length === 0) {
  process.stderr.write('packed rules/pixels.json must be a non-empty array\n');
  process.exit(1);
}
const expectedPixelRuleCount = packedPixelRules.length;
const expectedGmailBlockRuleCount = expectedPixelRuleCount * 2;
const requiredPermissions = new Set(manifest.permissions || []);
const optionalHosts = new Set(manifest.optional_host_permissions || []);
const privacyViolations = [];
if (requiredPermissions.has('declarativeNetRequestFeedback')) {
  privacyViolations.push('debug-only declarativeNetRequestFeedback is required');
}
if (!requiredPermissions.has('declarativeNetRequest')) {
  privacyViolations.push('declarativeNetRequest is required for third-party tracker blocking');
}
if (
  requiredPermissions.has('webNavigation') ||
  (manifest.optional_permissions || []).includes('webNavigation')
) {
  privacyViolations.push('unused webNavigation permission must not be requested');
}
const requiredHosts = new Set(manifest.host_permissions || []);
if (
  requiredHosts.has('https://auth.mailshade.org/*') ||
  !optionalHosts.has('https://auth.mailshade.org/*')
) {
  privacyViolations.push('https://auth.mailshade.org/* must be an optional host permission');
}
if (requiredHosts.has('https://mailshade.org/*') || !optionalHosts.has('https://mailshade.org/*')) {
  privacyViolations.push('https://mailshade.org/* must be an optional host permission');
}
if (
  (manifest.content_scripts || []).some((entry) =>
    (entry.matches || []).some((match) => match.startsWith('https://mailshade.org/')),
  )
) {
  privacyViolations.push('the checkout-success bridge must not be statically registered');
}
const polarHosts = [...optionalHosts].filter((origin) =>
  /^https:\/\/(?:sandbox-)?api\.polar\.sh\/\*$/.test(origin),
);
if (polarHosts.length !== 1 || [...requiredHosts].some((origin) => /api\.polar\.sh/.test(origin))) {
  privacyViolations.push('the configured Polar API origin must be optional, not required');
}
if (
  (manifest.web_accessible_resources || []).some((entry) =>
    (entry.matches || []).includes('<all_urls>'),
  )
) {
  privacyViolations.push('web_accessible_resources contains <all_urls>');
}
const pixelRuleset = (manifest.declarative_net_request?.rule_resources || []).find(
  (entry) => entry.id === 'pixels',
);
if (!pixelRuleset || pixelRuleset.enabled !== false) {
  privacyViolations.push('pixels static ruleset must be a disabled template');
}
if (privacyViolations.length > 0) {
  process.stderr.write(`packed manifest privacy contract failed:\n`);
  for (const violation of privacyViolations) process.stderr.write(`  - ${violation}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 3. Launch chromium with the extracted extension
// ---------------------------------------------------------------------------

console.log(`=== extension-zip smoke ===`);
console.log(`version:   ${version}`);
console.log(`zip:       ${zipRelative} (${zipSizeKb} KB)`);
console.log(`extracted: ${extractedDir}  (${fileCount} files)`);
console.log(
  `Inbox Shield: ${inboxAdRulesetIds.length} disabled rulesets × ${inboxAdContract.rulesPerRuleset} scoped rules`,
);

const launchOptions = {
  // Playwright's API accepts a boolean here. MV3 extension loading requires a
  // headed browser, so Linux CI wraps this command in xvfb-run.
  headless: false,
  args: [
    `--disable-extensions-except=${extractedDir}`,
    `--load-extension=${extractedDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
  ],
};

let context;
const errors = [];
let swId = null;
let swBootMs = null;
let intentWithoutGrantClean = null;
let dynamicRulesClean = null;
let optionalGrantClean = null;
let gmailProxyNetworkClean = null;
let revokeClean = null;
let inboxAdIntentWithoutGrantClean = null;
let inboxAdOptionalGrantClean = null;
let inboxAdOffClean = null;
let inboxAdReenabledClean = null;
let inboxAdMatchOutcomeClean = null;
const swErrors = [];
const diagnosedWorkers = new WeakSet();
const SW_TIMEOUT = 10_000; // ms
const GMAIL_ORIGIN = 'https://mail.google.com/*';

function attachWorkerDiagnostics(worker) {
  if (diagnosedWorkers.has(worker)) return;
  diagnosedWorkers.add(worker);
  worker.on('console', (msg) => {
    if (msg.type() === 'error') swErrors.push(`[SW] ${msg.text()}`);
  });
}

async function launchPackedExtension() {
  const launched = await chromium.launchPersistentContext(profileDir, launchOptions);
  launched.on('serviceworker', attachWorkerDiagnostics);
  launched.serviceWorkers().forEach(attachWorkerDiagnostics);

  const findWorker = () =>
    launched.serviceWorkers().find((worker) => worker.url().includes('chrome-extension://'));
  let worker = findWorker();
  if (!worker) {
    worker = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SW timeout')), SW_TIMEOUT);
      launched.on('serviceworker', (candidate) => {
        if (candidate.url().includes('chrome-extension://')) {
          clearTimeout(timer);
          resolve(candidate);
        }
      });
    }).catch(() => null);
  }
  if (worker) attachWorkerDiagnostics(worker);
  if (!worker) {
    await launched.close();
    throw new Error(`SW did not load within ${SW_TIMEOUT}ms`);
  }
  return { launched, worker };
}

async function readDynamicRulesWhen(worker, expectedBlockCount) {
  return worker.evaluate(async (expected) => {
    const deadline = Date.now() + 5_000;
    let current = await chrome.declarativeNetRequest.getDynamicRules();
    while (Date.now() < deadline) {
      const blocks = current.filter((rule) => rule.action.type === 'block');
      const gmailScoped = blocks.every(
        (rule) =>
          JSON.stringify([...(rule.condition.initiatorDomains || [])].sort()) ===
          JSON.stringify(['mail.google.com']),
      );
      if (blocks.length === expected && gmailScoped) return current;
      await new Promise((resolve) => setTimeout(resolve, 100));
      current = await chrome.declarativeNetRequest.getDynamicRules();
    }
    return current;
  }, expectedBlockCount);
}

async function readInboxAdRulesetsWhen(worker, expectedIds) {
  return worker.evaluate(
    async ({ expected, prefix }) => {
      const wanted = [...expected].sort();
      const deadline = Date.now() + 5_000;
      let current = [];
      while (Date.now() < deadline) {
        current = (await chrome.declarativeNetRequest.getEnabledRulesets())
          .filter((id) => id.startsWith(prefix))
          .sort();
        if (JSON.stringify(current) === JSON.stringify(wanted)) return current;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return current;
    },
    { expected: expectedIds, prefix: 'inbox-ads-' },
  );
}

function hasExpectedInboxAdRulesets(actual, expected) {
  return JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());
}

async function updatePackedSettings(browserContext, extensionId, patch) {
  const page = await browserContext.newPage();
  page.on('pageerror', (error) => errors.push(`[options page] ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[options page] ${msg.text()}`);
  });
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const result = await page.evaluate(
      (settingsPatch) =>
        chrome.runtime.sendMessage({ type: 'settings:update', patch: settingsPatch }),
      patch,
    );
    if (result?.error) throw new Error(`settings:update failed: ${result.error}`);
    return result;
  } finally {
    await page.close();
  }
}

async function testInboxAdMatchOutcome(worker, requestDomain) {
  return worker.evaluate(async (domain) => {
    const test = chrome.declarativeNetRequest.testMatchOutcome;
    if (typeof test !== 'function') return { supported: false };

    const run = async (url) => {
      const result = await test({
        url,
        initiator: 'https://mail.google.com',
        type: 'image',
      });
      return Array.isArray(result) ? result : result?.matchedRules || [];
    };
    const [adMatches, benignMatches] = await Promise.all([
      run(`https://${domain}/mailshade-packed-inbox-ad.png`),
      run('https://mailshade-packed-benign.invalid/control.png'),
    ]);
    const inboxMatches = (matches) =>
      matches.filter((match) => String(match?.rulesetId || '').startsWith('inbox-ads-'));
    return {
      supported: true,
      adMatches: inboxMatches(adMatches),
      benignMatches: inboxMatches(benignMatches),
    };
  }, requestDomain);
}

function hasExpectedGmailRules(rules, expectedBlockCount) {
  const blocks = rules.filter((rule) => rule.action.type === 'block');
  if (
    blocks.length !== expectedBlockCount ||
    !blocks.every(
      (rule) =>
        JSON.stringify([...(rule.condition.initiatorDomains || [])].sort()) ===
        JSON.stringify(['mail.google.com']),
    )
  ) {
    return false;
  }
  if (expectedBlockCount === 0) return true;

  const templateIds = new Set(packedPixelRules.map((rule) => rule.id));
  const direct = blocks.filter((rule) => rule.id > 10_000 && rule.id < 15_000);
  const proxy = blocks.filter((rule) => rule.id > 15_000 && rule.id < 20_000);
  return (
    direct.length === expectedPixelRuleCount &&
    proxy.length === expectedPixelRuleCount &&
    direct.every(
      (rule) =>
        templateIds.has(rule.id - 10_000) &&
        typeof rule.condition.urlFilter === 'string' &&
        rule.condition.regexFilter === undefined,
    ) &&
    proxy.every(
      (rule) =>
        templateIds.has(rule.id - 15_000) &&
        typeof rule.condition.regexFilter === 'string' &&
        rule.condition.urlFilter === undefined &&
        JSON.stringify(rule.condition.requestDomains || []) ===
          JSON.stringify(['googleusercontent.com']) &&
        JSON.stringify(rule.condition.resourceTypes || []) === JSON.stringify(['image']),
    )
  );
}

const PROXY_ORIGIN = 'https://ci5.googleusercontent.com';
const PROXY_FIXTURE_URL = 'https://mail.google.com/mailshade-packed-proxy-contract';
const PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

async function verifyPackedGmailProxyNetworkContract(browserContext) {
  const page = await browserContext.newPage();
  const routeHits = [];
  const urls = {
    tracker:
      `${PROXY_ORIGIN}/proxy/packed-tracker=s0-d-e1-ft` +
      '#https://list-manage.com/track/open.php?u=fixture&id=recipient',
    ordinary:
      `${PROXY_ORIGIN}/proxy/packed-ordinary=s0-d-e1-ft` +
      '#https://cdn.example.test/newsletter-logo.png',
    sameHost:
      `${PROXY_ORIGIN}/proxy/packed-same-host=s0-d-e1-ft` +
      '#https://list-manage.com/images/brand-logo.png',
    authority:
      `${PROXY_ORIGIN}/proxy/packed-authority=s0-d-e1-ft` +
      '#https://track.getsidekick.com@benchmark-control.invalid/logo.png',
  };
  try {
    await page.route(`${PROXY_ORIGIN}/**`, async (route) => {
      routeHits.push(route.request().url());
      await route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL_GIF });
    });
    await page.route(PROXY_FIXTURE_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: proxyFixtureHtml(urls),
      }),
    );
    await page.goto(PROXY_FIXTURE_URL, { waitUntil: 'domcontentloaded' });
    const statuses = await waitForImageStatuses(page, Object.keys(urls));
    const hit = (name) => routeHits.some((url) => url.includes(`/proxy/packed-${name}=`));
    return {
      clean:
        statuses.tracker === 'blocked' &&
        statuses.ordinary === 'loaded' &&
        statuses.sameHost === 'loaded' &&
        statuses.authority === 'loaded' &&
        !hit('tracker') &&
        hit('ordinary') &&
        hit('same-host') &&
        hit('authority'),
      statuses,
      routeHits,
    };
  } finally {
    await page.close();
  }
}

function proxyFixtureHtml(urls) {
  const image = (id, src) =>
    `<img id="${id}" data-status="pending" ` +
    `onload="this.dataset.status='loaded'" onerror="this.dataset.status='blocked'" ` +
    `src="${src.replaceAll('&', '&amp;')}" alt="">`;
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>Packed Gmail proxy contract</title></head><body>' +
    Object.entries(urls)
      .map(([id, url]) => image(id, url))
      .join('') +
    '</body></html>'
  );
}

async function waitForImageStatuses(page, ids) {
  const deadline = Date.now() + 5_000;
  let statuses = {};
  while (Date.now() < deadline) {
    statuses = await page.evaluate((imageIds) => {
      const result = {};
      for (const id of imageIds) {
        result[id] = document.getElementById(id)?.dataset.status ?? null;
      }
      return result;
    }, ids);
    if (ids.every((id) => statuses[id] !== 'pending' && statuses[id] !== null)) return statuses;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return statuses;
}

async function hasGmailPermission(worker) {
  return worker.evaluate(
    (origin) => chrome.permissions.contains({ origins: [origin] }),
    GMAIL_ORIGIN,
  );
}

try {
  // Exercise the extracted production bytes before any temporary inbox grant
  // fixture. HTTP responses are offline fixtures, never the activation handler
  // or the compiled organization. The helper owns a separate browser/profile.
  const packedBilling = await checkPackedBilling({
    chromium,
    extensionDir: extractedDir,
    expectedOrganizationId: 'b824d739-287b-4020-817d-00aeb7645302',
  });
  console.log(`packed billing (offline HTTP, real handlers): ${JSON.stringify(packedBilling)}`);
  const t0 = Date.now();
  let launched = await launchPackedExtension();
  context = launched.launched;

  // ---------------------------------------------------------------------------
  // 4. Find extension ID via service workers
  // ---------------------------------------------------------------------------

  let sw = launched.worker;

  swBootMs = Date.now() - t0;
  const swUrl = sw.url(); // chrome-extension://<id>/background.js
  const match = swUrl.match(/chrome-extension:\/\/([a-z]+)\//);
  swId = match ? match[1] : null;
  if (!swId) throw new Error(`could not parse extension id from service worker URL: ${swUrl}`);

  console.log(`extension ID: ${swId ?? '(unknown)'}`);
  console.log(`SW boot:      OK (${swBootMs}ms)`);

  // Exercise the packed background's production settings → dynamic-DNR path.
  // Synced client intent is deliberately insufficient on its own: this clean
  // profile has no Gmail optional host grant, so enabling Gmail must keep DNR
  // empty.
  await updatePackedSettings(context, swId, {
    adBlockingMode: 'webmail',
    clients: {
      gmail: true,
      outlook: false,
      office365: false,
      superhuman: false,
      yahoo: false,
      protonmail: false,
    },
  });
  const [ungrantedRules, ungrantedInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, 0),
    readInboxAdRulesetsWhen(sw, []),
  ]);
  const initiallyGranted = await hasGmailPermission(sw);
  intentWithoutGrantClean = !initiallyGranted && hasExpectedGmailRules(ungrantedRules, 0);
  inboxAdIntentWithoutGrantClean =
    !initiallyGranted && hasExpectedInboxAdRulesets(ungrantedInboxAdRulesets, []);
  if (!intentWithoutGrantClean) {
    errors.push(
      `[DNR] synced Gmail intent without a local grant must have 0 block rules; permission=${initiallyGranted}, rules=${ungrantedRules.filter((rule) => rule.action.type === 'block').length}`,
    );
  }
  if (!inboxAdIntentWithoutGrantClean) {
    errors.push(
      `[Inbox Shield] webmail mode + Gmail intent without a local grant must keep all packed inbox-ads rulesets disabled; permission=${initiallyGranted}, enabled=${JSON.stringify(ungrantedInboxAdRulesets)}`,
    );
  }

  // chrome.permissions.request displays browser chrome that Playwright cannot
  // drive reliably in CI. Bootstrap the same profile with a safe, temporary
  // extracted-only manifest in which Gmail is required, then restore the exact
  // packed manifest. Chrome retains that origin as an optional local grant;
  // the assertions below run only after the original manifest is restored.
  await context.close();
  context = null;
  const grantFixtureManifest = JSON.parse(packedManifestText);
  grantFixtureManifest.host_permissions = [
    ...new Set([...(grantFixtureManifest.host_permissions || []), GMAIL_ORIGIN]),
  ];
  grantFixtureManifest.optional_host_permissions = (
    grantFixtureManifest.optional_host_permissions || []
  ).filter((origin) => origin !== GMAIL_ORIGIN);
  fs.writeFileSync(manifestPath, `${JSON.stringify(grantFixtureManifest, null, 2)}\n`);

  launched = await launchPackedExtension();
  context = launched.launched;
  sw = launched.worker;
  const fixtureId = new URL(sw.url()).host;
  if (fixtureId !== swId) {
    errors.push(`[permission fixture] extension ID changed from ${swId} to ${fixtureId}`);
  }
  const fixturePermission = await hasGmailPermission(sw);
  const [fixtureRules, fixtureInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, expectedGmailBlockRuleCount),
    readInboxAdRulesetsWhen(sw, ['inbox-ads-gmail']),
  ]);
  if (
    !fixturePermission ||
    !hasExpectedGmailRules(fixtureRules, expectedGmailBlockRuleCount) ||
    !hasExpectedInboxAdRulesets(fixtureInboxAdRulesets, ['inbox-ads-gmail'])
  ) {
    errors.push(
      `[permission fixture] expected a Gmail grant, ${expectedGmailBlockRuleCount} direct/proxy rules, and only inbox-ads-gmail; permission=${fixturePermission}, rules=${fixtureRules.filter((rule) => rule.action.type === 'block').length}, inboxAds=${JSON.stringify(fixtureInboxAdRulesets)}`,
    );
  }

  await context.close();
  context = null;
  fs.writeFileSync(manifestPath, packedManifestText);

  launched = await launchPackedExtension();
  context = launched.launched;
  sw = launched.worker;
  const restoredId = new URL(sw.url()).host;
  if (restoredId !== swId) {
    errors.push(`[permission fixture] restored extension ID changed from ${swId} to ${restoredId}`);
  }
  const optionalPermission = await hasGmailPermission(sw);
  const [dynamicRules, restoredInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, expectedGmailBlockRuleCount),
    readInboxAdRulesetsWhen(sw, ['inbox-ads-gmail']),
  ]);
  dynamicRulesClean = hasExpectedGmailRules(dynamicRules, expectedGmailBlockRuleCount);
  optionalGrantClean = optionalPermission && dynamicRulesClean;
  inboxAdOptionalGrantClean =
    optionalPermission && hasExpectedInboxAdRulesets(restoredInboxAdRulesets, ['inbox-ads-gmail']);
  if (!optionalGrantClean) {
    errors.push(
      `[DNR] restored optional Gmail grant must produce ${expectedGmailBlockRuleCount} Gmail-scoped direct/proxy rules; permission=${optionalPermission}, rules=${dynamicRules.filter((rule) => rule.action.type === 'block').length}`,
    );
  }
  if (!inboxAdOptionalGrantClean) {
    errors.push(
      `[Inbox Shield] restored optional Gmail grant in webmail mode must enable only inbox-ads-gmail; permission=${optionalPermission}, enabled=${JSON.stringify(restoredInboxAdRulesets)}`,
    );
  }

  if (optionalGrantClean) {
    const proxyProof = await verifyPackedGmailProxyNetworkContract(context);
    gmailProxyNetworkClean = proxyProof.clean;
    if (!proxyProof.clean) {
      errors.push(
        `[DNR] packed Gmail proxy network contract failed; statuses=${JSON.stringify(proxyProof.statuses)}, routeHits=${JSON.stringify(proxyProof.routeHits)}`,
      );
    }
  } else {
    gmailProxyNetworkClean = false;
  }

  // The ad preference owns only static inbox-ads rulesets. Turning it off must
  // not disturb the independently generated Gmail tracker dynamic rules.
  await updatePackedSettings(context, swId, { adBlockingMode: 'off' });
  const [offDynamicRules, offInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, expectedGmailBlockRuleCount),
    readInboxAdRulesetsWhen(sw, []),
  ]);
  inboxAdOffClean =
    hasExpectedGmailRules(offDynamicRules, expectedGmailBlockRuleCount) &&
    hasExpectedInboxAdRulesets(offInboxAdRulesets, []);
  if (!inboxAdOffClean) {
    errors.push(
      `[Inbox Shield] off mode must disable all inbox-ads rulesets while preserving ${expectedGmailBlockRuleCount} Gmail tracker rules; trackerRules=${offDynamicRules.filter((rule) => rule.action.type === 'block').length}, inboxAds=${JSON.stringify(offInboxAdRulesets)}`,
    );
  }

  await updatePackedSettings(context, swId, { adBlockingMode: 'webmail' });
  const [reenabledDynamicRules, reenabledInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, expectedGmailBlockRuleCount),
    readInboxAdRulesetsWhen(sw, ['inbox-ads-gmail']),
  ]);
  inboxAdReenabledClean =
    hasExpectedGmailRules(reenabledDynamicRules, expectedGmailBlockRuleCount) &&
    hasExpectedInboxAdRulesets(reenabledInboxAdRulesets, ['inbox-ads-gmail']);
  if (!inboxAdReenabledClean) {
    errors.push(
      `[Inbox Shield] restoring webmail mode must re-enable only inbox-ads-gmail and preserve tracker rules; trackerRules=${reenabledDynamicRules.filter((rule) => rule.action.type === 'block').length}, inboxAds=${JSON.stringify(reenabledInboxAdRulesets)}`,
    );
  }

  if (inboxAdReenabledClean) {
    try {
      const matchOutcome = await testInboxAdMatchOutcome(sw, inboxAdMatchDomain);
      inboxAdMatchOutcomeClean =
        matchOutcome.supported &&
        matchOutcome.adMatches.length === 1 &&
        matchOutcome.adMatches[0]?.rulesetId === 'inbox-ads-gmail' &&
        matchOutcome.benignMatches.length === 0;
      if (!inboxAdMatchOutcomeClean) {
        errors.push(
          `[Inbox Shield] testMatchOutcome must match the pinned ad domain only in inbox-ads-gmail and allow the benign control; outcome=${JSON.stringify(matchOutcome)}`,
        );
      }
    } catch (error) {
      inboxAdMatchOutcomeClean = false;
      errors.push(`[Inbox Shield] testMatchOutcome failed: ${error.message}`);
    }
  } else {
    inboxAdMatchOutcomeClean = false;
  }

  const removed = await sw.evaluate(
    (origin) => chrome.permissions.remove({ origins: [origin] }),
    GMAIL_ORIGIN,
  );
  const [revokedRules, revokedInboxAdRulesets] = await Promise.all([
    readDynamicRulesWhen(sw, 0),
    readInboxAdRulesetsWhen(sw, []),
  ]);
  const grantedAfterRemoval = await hasGmailPermission(sw);
  revokeClean =
    removed &&
    !grantedAfterRemoval &&
    hasExpectedGmailRules(revokedRules, 0) &&
    hasExpectedInboxAdRulesets(revokedInboxAdRulesets, []);
  if (!revokeClean) {
    errors.push(
      `[DNR] revoking the local Gmail grant must return to 0 tracker rules and 0 inbox-ads rulesets; removed=${removed}, permission=${grantedAfterRemoval}, rules=${revokedRules.filter((rule) => rule.action.type === 'block').length}, inboxAds=${JSON.stringify(revokedInboxAdRulesets)}`,
    );
  }

  // ---------------------------------------------------------------------------
  // 5. Collect SW console errors (boot-time window)
  // ---------------------------------------------------------------------------

  // Give SW a moment to emit any deferred boot errors
  await new Promise((r) => setTimeout(r, 3000));

  errors.push(...swErrors);

  // ---------------------------------------------------------------------------
  // 6. Check chrome://extensions errors page
  // ---------------------------------------------------------------------------

  if (swId) {
    const extPage = await context.newPage();

    try {
      await extPage.goto(`chrome://extensions/?id=${swId}`, {
        waitUntil: 'domcontentloaded',
        timeout: 10_000,
      });
      await extPage.waitForTimeout(2000);

      const extErrors = await extPage.evaluate(() => {
        function walk(root, out) {
          if (!root) return;
          // extensions-error-page shadow DOM contains the error list
          root.querySelectorAll('extensions-error-page').forEach((ep) => {
            const sr = ep.shadowRoot;
            if (!sr) return;
            sr.querySelectorAll('.error-item').forEach((item) => {
              const text = item.textContent?.trim();
              if (text) out.push(text);
            });
            // fallback: grab all text if no .error-item
            if (out.length === 0) {
              const text = sr.textContent?.trim();
              if (text && text.length > 0 && text.length < 2000) {
                // Only add if it looks like an error (non-empty, not just whitespace)
                const lines = text
                  .split('\n')
                  .map((l) => l.trim())
                  .filter(Boolean);
                out.push(...lines.slice(0, 20));
              }
            }
          });
          // Walk deeper shadow roots
          root.querySelectorAll('*').forEach((el) => {
            if (el.shadowRoot) walk(el.shadowRoot, out);
          });
        }
        const found = [];
        walk(document, found);
        return found;
      });

      // Filter noise: deduplicate and remove empty
      const unique = [...new Set(extErrors)].filter(Boolean);
      errors.push(...unique.map((e) => `[extensions page] ${e}`));
    } catch (e) {
      // This is a release gate: if Chromium will not expose its extension
      // error surface we cannot honestly claim the packed build is clean.
      errors.push(`[extensions page] inspection failed: ${e.message}`);
    } finally {
      await extPage.close();
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Report
  // ---------------------------------------------------------------------------

  const extErrorCount = errors.length;
  const hasErrors = errors.length > 0;

  console.log(`chrome://extensions errors: ${extErrorCount}${extErrorCount === 0 ? '  ✓' : '  ✗'}`);
  console.log(
    `packed DNR (intent, no grant): ${intentWithoutGrantClean ? '0 rules  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed Inbox Shield (intent, no grant): ${inboxAdIntentWithoutGrantClean ? 'all rulesets disabled  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed DNR (intent + local grant): ${optionalGrantClean ? `${expectedGmailBlockRuleCount} Gmail-only direct/proxy rules  ✓` : 'invalid  ✗'}`,
  );
  console.log(
    `packed Inbox Shield (webmail + local grant): ${inboxAdOptionalGrantClean ? 'only inbox-ads-gmail enabled  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed DNR (Gmail proxy network): ${gmailProxyNetworkClean ? 'tracker blocked, 3 benign controls allowed  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed Inbox Shield (off): ${inboxAdOffClean ? 'ad rulesets disabled, tracker DNR preserved  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed Inbox Shield (webmail restored): ${inboxAdReenabledClean ? 'only inbox-ads-gmail enabled, tracker DNR preserved  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed Inbox Shield (synthetic match): ${inboxAdMatchOutcomeClean ? 'pinned ad blocked, benign control allowed  ✓' : 'invalid  ✗'}`,
  );
  console.log(
    `packed DNR (grant revoked): ${revokeClean ? '0 tracker rules, all inbox-ads disabled  ✓' : 'invalid  ✗'}`,
  );

  if (hasErrors) {
    console.log('');
    console.log(`✗ FAIL — ${errors.length} error(s) detected:`);
    for (const e of errors) {
      console.log(`  ${e}`);
    }
    process.stderr.write(
      `  extracted dir preserved for debug: ${extractedDir}\n  profile dir preserved: ${profileDir}\n`,
    );
    process.exitCode = 1;
  } else {
    console.log('');
    console.log('✓ PASS');
  }
} finally {
  // Never leave the diagnostic bootstrap manifest behind, including on a
  // failed run where the extracted directory is intentionally preserved.
  if (fs.existsSync(manifestPath)) {
    fs.writeFileSync(manifestPath, packedManifestText);
  }
  // Cleanup on success; on failure we already exited above preserving dirs
  if (context) {
    await context.close().catch(() => {});
  }
  if (errors.length === 0) {
    // Remove temp dirs on clean pass
    fs.rmSync(extractedDir, { recursive: true, force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
}
