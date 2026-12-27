import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';

const expectedBillingProvider =
  process.env.VITE_BILLING_PROVIDER ??
  parseEnv(await fs.readFile(new URL('../.env.production', import.meta.url), 'utf8'))
    .VITE_BILLING_PROVIDER;

const LICENSE_KEY = 'MAILSHADE-PACKED-OFFLINE-VALID-0001';
const REJECTED_KEY = 'MAILSHADE-PACKED-OFFLINE-REJECTED-0001';
const LICENSE_STORAGE_KEY = 'mailshade.license';
const VALIDATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/validate';
const LEMON_VALIDATE_URL = 'https://auth.mailshade.org/billing/license/validate';
const PORTAL_URL = 'https://auth.mailshade.org/billing/portal';
const PORTAL_FIXTURE_URL = 'https://polar.sh/mailshade/portal?mailshade_packaged_fixture=1';
const OPERATION_TIMEOUT_MS = 15_000;

async function bounded(operation, label) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`packed billing timed out: ${label}`)),
          OPERATION_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function snapshotTree(root) {
  const entries = [];
  async function walk(relative = '') {
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) await walk(name);
      else {
        assert(entry.isFile(), `packed billing rejects a non-regular artifact: ${name}`);
        entries.push([
          name,
          createHash('sha256')
            .update(await fs.readFile(path.join(root, name)))
            .digest('hex'),
        ]);
      }
    }
  }
  await walk();
  entries.sort(([a], [b]) => a.localeCompare(b));
  return entries;
}

async function send(page, message) {
  return bounded(
    page.evaluate((payload) => chrome.runtime.sendMessage(payload), message),
    message.type,
  );
}

async function storedLicense(page) {
  return bounded(
    page.evaluate(
      async (key) => (await chrome.storage.local.get(key))[key] ?? null,
      LICENSE_STORAGE_KEY,
    ),
    'read persisted license',
  );
}

function assertPaid(license, label) {
  assert.equal(license?.licenseKey, LICENSE_KEY, `${label}: expected validated key`);
  assert.equal(license?.licenseRevoked, false, `${label}: license must not be revoked`);
  assert.equal(license?.licenseIsLifetime, true, `${label}: expected lifetime entitlement`);
  assert.equal(license?.licenseExpiresAt, null, `${label}: expected lifetime expiry`);
  assert.equal(
    license?.licenseProvider,
    expectedBillingProvider === 'lemonsqueezy' ? 'lemonsqueezy' : undefined,
    `${label}: expected the provider selected by the build`,
  );
  assert(
    Number.isFinite(license?.licenseLastValidatedAt),
    `${label}: validation timestamp missing`,
  );
  assert(Number.isFinite(license?.licenseActivatedAt), `${label}: activation timestamp missing`);
}

async function installOfflineTransport(worker, expectedOrganizationId) {
  return bounded(
    worker.evaluate(
      ({
        organizationId,
        validKey,
        rejectedKey,
        validateUrl,
        lemonValidateUrl,
        portalUrl,
        portalFixtureUrl,
      }) => {
        if (Object.hasOwn(globalThis, '__MAILSHADE_POLAR_ORG_ID__')) {
          throw new Error('packed billing forbids a runtime organization override');
        }
        if (Object.hasOwn(globalThis, '__MAILSHADE_POLAR_API_BASE_URL__')) {
          throw new Error('packed billing forbids a runtime Polar API override');
        }
        if (Object.hasOwn(globalThis, '__MAILSHADE_BILLING_API_BASE_URL__')) {
          throw new Error('packed billing forbids a runtime billing API override');
        }
        const evidence = {
          validationRequests: 0,
          acceptedResponses: 0,
          rejectedResponses: 0,
          portalRequests: 0,
          violations: [],
        };
        // Diagnostic state is not configuration or entitlement. The only
        // production dependency replaced here is the external HTTP transport.
        globalThis.__MAILSHADE_PACKED_BILLING_EVIDENCE__ = evidence;
        const originalFetch = globalThis.fetch.bind(globalThis);
        const violation = (message) => {
          evidence.violations.push(message);
          throw new Error(message);
        };
        globalThis.fetch = async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.startsWith('chrome-extension://')) return originalFetch(input, init);
          if (url !== validateUrl && url !== lemonValidateUrl && url !== portalUrl)
            return violation('unexpected external worker URL');
          if (init?.method !== 'POST') return violation('billing request must use POST');
          let body;
          try {
            body = JSON.parse(init.body);
          } catch {
            return violation('billing request must contain JSON');
          }
          const respond = (json, status = 200) =>
            new globalThis.Response(JSON.stringify(json), {
              status,
              headers: { 'content-type': 'application/json' },
            });
          if (url === portalUrl) {
            evidence.portalRequests += 1;
            if (body.licenseKey !== validKey)
              return violation('portal must use the persisted validated key');
            return respond({ ok: true, portalUrl: portalFixtureUrl });
          }
          evidence.validationRequests += 1;
          if (url === validateUrl && body.organization_id !== organizationId)
            return violation(
              'compiled production organization does not match the verified organization',
            );
          if (body.key === rejectedKey) {
            evidence.rejectedResponses += 1;
            return respond({ detail: 'Synthetic offline key not found' }, 404);
          }
          if (body.key !== validKey) return violation('unexpected license key in isolated fixture');
          evidence.acceptedResponses += 1;
          return respond({
            ...(url === lemonValidateUrl ? { provider: 'lemonsqueezy' } : {}),
            id: 'license_packed_offline_fixture',
            status: 'granted',
            customer_id: 'customer_packed_offline_fixture',
            product_id: 'product_packed_offline_fixture',
            expires_at: null,
            metadata: { lifetime: true, founder: false },
          });
        };
      },
      {
        organizationId: expectedOrganizationId,
        validKey: LICENSE_KEY,
        rejectedKey: REJECTED_KEY,
        validateUrl: VALIDATE_URL,
        lemonValidateUrl: LEMON_VALIDATE_URL,
        portalUrl: PORTAL_URL,
        portalFixtureUrl: PORTAL_FIXTURE_URL,
      },
    ),
    'install isolated HTTP transport',
  );
}

async function transportEvidence(worker) {
  const evidence = await bounded(
    worker.evaluate(() => globalThis.__MAILSHADE_PACKED_BILLING_EVIDENCE__),
    'read HTTP evidence',
  );
  assert(evidence, 'packed billing worker restarted unexpectedly and lost its HTTP fixture');
  assert.deepEqual(evidence.violations, [], 'packed billing request contract violations');
  return evidence;
}

/**
 * Offline behavioral regression of the exact extracted production package.
 * No package bytes, compiled configuration, message handler, or paid storage
 * state are replaced. Only remote HTTP responses are fixtures. This does not
 * prove a live payment, provider entitlement, or native permission-prompt UX.
 */
export async function checkPackedBilling({ chromium, extensionDir, expectedOrganizationId }) {
  assert.match(expectedOrganizationId ?? '', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  const artifactDir = path.resolve(extensionDir);
  const originalFiles = await snapshotTree(artifactDir);
  const beforeHash = createHash('sha256').update(JSON.stringify(originalFiles)).digest('hex');
  const manifest = JSON.parse(await fs.readFile(path.join(artifactDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.service_worker, 'background.js');
  assert(manifest.optional_host_permissions?.includes('https://api.polar.sh/*'));
  assert(manifest.optional_host_permissions?.includes('https://auth.mailshade.org/*'));
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'mailshade-packed-billing-'));
  const profile = path.join(scratch, 'profile');
  const runtimeDir = path.join(scratch, 'extension');
  const deniedPageRequests = new Set();
  const phases = [];
  let context;
  let extensionId;
  let worker;
  let page;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      headless: false,
      timeout: OPERATION_TIMEOUT_MS,
      args: [
        `--disable-extensions-except=${runtimeDir}`,
        `--load-extension=${runtimeDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>',
      ],
    });
    context.setDefaultTimeout(OPERATION_TIMEOUT_MS);
    context.setDefaultNavigationTimeout(OPERATION_TIMEOUT_MS);
    // The dead loopback proxy blocks external connections from startup,
    // including service-worker requests that Playwright routing cannot see.
    await context.route(/^https?:\/\//, async (route) => {
      if (route.request().url() === PORTAL_FIXTURE_URL) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<title>Offline billing portal fixture</title>',
        });
      } else {
        const url = new URL(route.request().url());
        deniedPageRequests.add(`${url.origin}${url.pathname}`);
        await route.abort('blockedbyclient');
      }
    });
    worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: OPERATION_TIMEOUT_MS }));
    const currentId = new URL(worker.url()).host;
    if (extensionId) assert.equal(currentId, extensionId, 'extension identity changed on restart');
    else extensionId = currentId;
    await installOfflineTransport(worker, expectedOrganizationId);
    page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html#upgrade`);
    await page
      .getByTestId('upgrade-restore-copy')
      .or(page.getByTestId('upgrade-active-panel'))
      .waitFor();
  }
  const exportMessage = { type: 'export:csv', filter: { from: 0, to: Date.now() } };
  try {
    // Chromium writes its own indexed DNR cache next to an unpacked extension.
    // Give it an exact byte-identical copy, not the caller's extracted artifact.
    await fs.cp(artifactDir, runtimeDir, { recursive: true });
    assert.deepEqual(
      await snapshotTree(runtimeDir),
      originalFiles,
      'runtime copy must match every artifact byte',
    );
    await launch();
    // The only license fixture written by the harness is an expired unpaid
    // trial. All subsequent paid state must be written by production handlers.
    await bounded(
      page.evaluate(async (storageKey) => {
        const now = Date.now();
        await chrome.storage.local.set({
          [storageKey]: {
            installedAt: now - 15 * 86_400_000,
            trialEndsAt: now - 86_400_000,
            trialMinDaysSeen: 0,
          },
        });
      }, LICENSE_STORAGE_KEY),
      'expire unpaid trial',
    );
    const unpaid = await storedLicense(page);
    assert.deepEqual(
      await send(page, exportMessage),
      { error: 'pro-required' },
      'expired trial must not grant Pro',
    );

    const rejected = await send(page, { type: 'license:activate', key: REJECTED_KEY });
    const firstRequest = await transportEvidence(worker);
    assert.equal(
      firstRequest.validationRequests,
      2,
      `packed license:activate must reject the unknown key at both providers; runtime error: ${rejected?.error ?? 'none'}`,
    );
    assert.equal(
      rejected?.licenseRevoked,
      true,
      'rejected key must reach the real validation handler',
    );
    assert.deepEqual(
      await storedLicense(page),
      unpaid,
      'rejected activation must not persist paid state',
    );

    const activated = await send(page, { type: 'license:activate', key: LICENSE_KEY });
    assertPaid(activated, 'activation response');
    const paid = await storedLicense(page);
    assertPaid(paid, 'persisted activation');
    assert.equal(typeof (await send(page, exportMessage)), 'string', 'paid CSV gate must open');
    await page.reload();
    await page.getByTestId('upgrade-active-panel').waitFor();

    const invalidReplacement = await send(page, { type: 'license:activate', key: REJECTED_KEY });
    assert.equal(invalidReplacement?.licenseRevoked, true);
    assert.deepEqual(
      await storedLicense(page),
      paid,
      'invalid replacement must preserve the working entitlement',
    );
    phases.push(await transportEvidence(worker));
    assert.equal(phases[0].validationRequests, 5);
    assert.equal(phases[0].acceptedResponses, 1);
    assert.equal(phases[0].rejectedResponses, 4);

    await bounded(context.close(), 'close first browser');
    context = null;
    await launch();
    assert.deepEqual(
      await storedLicense(page),
      paid,
      'paid entitlement must persist across browser restart',
    );
    assert.equal(
      typeof (await send(page, exportMessage)),
      'string',
      'persisted entitlement must still unlock Pro',
    );
    await page.getByTestId('upgrade-active-panel').waitFor();

    await send(page, { type: 'license:deactivate' });
    assert.equal(
      (await storedLicense(page))?.licenseKey,
      undefined,
      'local deactivation must remove the key',
    );
    assert.deepEqual(
      await send(page, exportMessage),
      { error: 'pro-required' },
      'deactivation must restore the Free gate',
    );
    const restored = await send(page, { type: 'license:activate', key: LICENSE_KEY });
    assertPaid(restored, 'restore response');
    assertPaid(await storedLicense(page), 'persisted restore');
    assert.equal(
      typeof (await send(page, exportMessage)),
      'string',
      'restored entitlement must reopen the Pro gate',
    );

    const [portalPage, portal] = await Promise.all([
      context.waitForEvent('page', { timeout: OPERATION_TIMEOUT_MS }),
      send(page, { type: 'billing:portal' }),
    ]);
    assert.deepEqual(portal, { ok: true, url: PORTAL_FIXTURE_URL, usedFallback: false });
    await portalPage.waitForURL(PORTAL_FIXTURE_URL);
    await portalPage.waitForLoadState('domcontentloaded');
    assert.equal(await portalPage.title(), 'Offline billing portal fixture');
    await portalPage.close();
    phases.push(await transportEvidence(worker));
    assert.equal(phases[1].validationRequests, 1);
    assert.equal(phases[1].acceptedResponses, 1);
    assert.equal(phases[1].portalRequests, 1);

    assert.deepEqual(
      await snapshotTree(artifactDir),
      originalFiles,
      'packed artifact bytes changed during billing QA',
    );
    const originalNames = new Set(originalFiles.map(([name]) => name));
    const runtimeFiles = (await snapshotTree(runtimeDir)).filter(
      ([name]) =>
        originalNames.has(name) ||
        !/^_metadata\/generated_indexed_rulesets\/_ruleset\d+$/.test(name),
    );
    assert.deepEqual(
      runtimeFiles,
      originalFiles,
      'runtime must preserve every original package byte',
    );
    return {
      mode: 'offline-http-fixtures-real-packed-runtime',
      packageVersion: manifest.version,
      artifactTreeSha256: beforeHash,
      expectedOrganizationId,
      manifestUnmodified: true,
      rejectedKeyPreservesUnpaidState: true,
      activationPersists: true,
      invalidReplacementPreservesEntitlement: true,
      entitlementSurvivesBrowserRestart: true,
      deactivationAndRestore: true,
      proFeatureGateVerified: true,
      portal: 'mocked-response-and-isolated-tab',
      validationRequests: phases.reduce((sum, phase) => sum + phase.validationRequests, 0),
      portalRequests: phases.reduce((sum, phase) => sum + phase.portalRequests, 0),
      unexpectedWorkerRequests: 0,
      deniedPageRequestPaths: [...deniedPageRequests].sort(),
      actualProviderCalls: 0,
      nativePermissionPrompts: 'not-exercised',
      realPurchase: 'not-exercised',
    };
  } finally {
    if (context) await bounded(context.close(), 'cleanup browser').catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
