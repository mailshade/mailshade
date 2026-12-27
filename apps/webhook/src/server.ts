import { serve } from '@hono/node-server';
import path from 'node:path';
import { buildApp, type AppConfig } from './app.js';
import { FounderCounter } from './founderCounter.js';

function readConfigFromEnv(): AppConfig {
  const secret = process.env.POLAR_WEBHOOK_SECRET;
  const founderProductId = process.env.POLAR_PRODUCT_FOUNDERS_ID;
  if (!secret) {
    throw new Error('POLAR_WEBHOOK_SECRET is required');
  }
  if (!founderProductId) {
    throw new Error('POLAR_PRODUCT_FOUNDERS_ID is required');
  }
  const dataDir = path.resolve(process.cwd(), process.env.DATA_DIR ?? './data');
  const replayWindow = process.env.WEBHOOK_REPLAY_WINDOW_SECONDS
    ? Number(process.env.WEBHOOK_REPLAY_WINDOW_SECONDS)
    : 300;
  const founderLimit = process.env.FOUNDER_LIMIT ? Number(process.env.FOUNDER_LIMIT) : 1000;
  const polarRequestTimeoutMs = process.env.POLAR_REQUEST_TIMEOUT_MS
    ? Number(process.env.POLAR_REQUEST_TIMEOUT_MS)
    : undefined;
  if (
    polarRequestTimeoutMs !== undefined &&
    (!Number.isFinite(polarRequestTimeoutMs) || polarRequestTimeoutMs <= 0)
  ) {
    throw new Error('POLAR_REQUEST_TIMEOUT_MS must be a positive number');
  }
  return {
    secret,
    founderProductId,
    polarProductIds: {
      founders: process.env.POLAR_PRODUCT_FOUNDERS_ID,
      lifetime: process.env.POLAR_PRODUCT_LIFETIME_ID,
      annual: process.env.POLAR_PRODUCT_ANNUAL_ID,
      monthly: process.env.POLAR_PRODUCT_MONTHLY_ID,
    },
    polarAccessToken: process.env.POLAR_ACCESS_TOKEN,
    polarOrganizationId: process.env.POLAR_ORG_ID,
    polarLicenseBenefitId: process.env.POLAR_BENEFIT_LICENSE_KEYS_ID,
    polarApiBaseUrl: process.env.POLAR_API_BASE,
    polarRequestTimeoutMs,
    polarPublicPortalUrl: process.env.POLAR_PUBLIC_PORTAL_URL,
    polarCheckoutSuccessUrl: process.env.POLAR_CHECKOUT_SUCCESS_URL,
    replayWindowSeconds: replayWindow,
    counter: new FounderCounter({ dataDir, limit: founderLimit }),
    ...(process.env.LEMON_API_KEY
      ? {
          lemon: {
            apiKey: process.env.LEMON_API_KEY,
            storeId: process.env.LEMON_STORE_ID ?? '',
            webhookSecret: process.env.LEMON_WEBHOOK_SECRET ?? '',
            testMode: process.env.LEMON_TEST_MODE === 'true',
            checkoutEnabled: process.env.LEMON_CHECKOUT_ENABLED === 'true',
            products: {
              monthly: process.env.LEMON_MONTHLY_PRODUCT_ID ?? '',
              annual: process.env.LEMON_ANNUAL_PRODUCT_ID ?? '',
              lifetime: process.env.LEMON_LIFETIME_PRODUCT_ID ?? '',
              founders: process.env.LEMON_FOUNDERS_PRODUCT_ID ?? '',
            },
            variants: {
              monthly: process.env.LEMON_MONTHLY_VARIANT_ID ?? '',
              annual: process.env.LEMON_ANNUAL_VARIANT_ID ?? '',
              lifetime: process.env.LEMON_LIFETIME_VARIANT_ID ?? '',
              founders: process.env.LEMON_FOUNDERS_VARIANT_ID ?? '',
            },
          },
        }
      : {}),
  };
}

async function main() {
  const config = readConfigFromEnv();
  const app = buildApp(config);
  const port = Number(process.env.PORT ?? 3001);
  const hostname = process.env.HOST ?? '127.0.0.1';
  serve({ fetch: app.fetch, port, hostname }, (info) => {
    // eslint-disable-next-line no-console
    console.log(`[mailshade-webhook] listening on http://${info.address}:${info.port}`);
  });
}

// Run main only when invoked directly (allows tests to import without booting a listener).
const invokedDirectly =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(path.basename(process.argv[1]));

if (invokedDirectly) {
  main().catch(() => {
    // Startup errors can include environment or upstream values. Emit only a
    // stable operation code; deployment diagnostics can key off this marker.
    console.error('[mailshade-webhook] fatal-startup-error');
    process.exit(1);
  });
}
