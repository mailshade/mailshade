/**
 * Polar license-key validation + 7-day offline grace cache.
 *
 * Polar endpoint:
 *   POST https://api.polar.sh/v1/customer-portal/license-keys/validate
 *   body: { key, organization_id }
 *
 * Design intent (docs/09-edge-cases-risks.md row "License re-check"):
 *   - < 24h since last validation → trust cache, no network call.
 *   - 24h–7d since last validation → revalidate; on network failure
 *     keep treating the user as Pro (offline grace).
 *   - > 7d AND revalidation fails → revoke (set licenseRevoked=true)
 *     so featureGate.isPro flips false.
 *
 * validateLicense NEVER throws — callers always get a usable result
 * (a new LicenseState patch, or null if the env / network is broken).
 */

import type { LicenseState } from './types';
import { hasActiveLicense } from './featureGate';
import { historyRetentionGraceEndsAtFrom } from './historyRetention';
import { getStoredLicense, setLicense, updateStoredLicenseForKey } from './license';
import { runWithNetworkTimeout } from './network';
import { checkoutProvider } from './billingCheckout';
import type { CheckoutProvider } from './checkoutActivation';

const DEFAULT_POLAR_API_BASE_URL = 'https://api.polar.sh/v1';
const POLAR_VALIDATE_PATH = '/customer-portal/license-keys/validate';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const REVALIDATE_AFTER_MS = 24 * HOUR_MS;
const GRACE_PERIOD_MS = 7 * DAY_MS;

interface PolarValidateResponse {
  provider?: 'lemonsqueezy';
  id?: string;
  status?: 'granted' | 'revoked' | 'disabled' | string;
  customer_id?: string;
  benefit_id?: string;
  expires_at?: string | null;
  // Some product responses include the product directly:
  product?: { id?: string };
  product_id?: string;
  // Founder flag is custom metadata on Mailshade products.
  meta?: { founder?: boolean; lifetime?: boolean };
  metadata?: { founder?: boolean; lifetime?: boolean };
}

function getOrgId(): string | undefined {
  // Test override: tests stub VITE_POLAR_ORG_ID via vi.stubEnv, which
  // mutates import.meta.env. We also accept a globalThis override so
  // non-Vite hosts (e.g. raw vitest with the env field missing) can
  // inject a value without reaching into import.meta.
  const g = globalThis as unknown as { __MAILSHADE_POLAR_ORG_ID__?: string };
  if (typeof g.__MAILSHADE_POLAR_ORG_ID__ === 'string') {
    return g.__MAILSHADE_POLAR_ORG_ID__ || undefined;
  }
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_POLAR_ORG_ID || undefined;
  } catch {
    return undefined;
  }
}

function getPolarApiBaseUrl(): string {
  const g = globalThis as unknown as { __MAILSHADE_POLAR_API_BASE_URL__?: string };
  if (typeof g.__MAILSHADE_POLAR_API_BASE_URL__ === 'string') {
    return normalizePolarApiBaseUrl(g.__MAILSHADE_POLAR_API_BASE_URL__);
  }
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return normalizePolarApiBaseUrl(env?.VITE_POLAR_API_BASE || DEFAULT_POLAR_API_BASE_URL);
  } catch {
    return DEFAULT_POLAR_API_BASE_URL;
  }
}

function normalizePolarApiBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

function parseExpiresAt(value: string | null | undefined): number | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function patchFromResponse(
  key: string,
  body: PolarValidateResponse,
  now: number,
  previous: LicenseState | null,
  provider: 'polar' | 'lemonsqueezy' = 'polar',
): Partial<LicenseState> {
  const productId = body.product?.id ?? body.product_id;
  const expires = parseExpiresAt(body.expires_at);
  const meta = body.meta ?? body.metadata ?? {};
  const isLifetime = Boolean(meta.lifetime) || expires === null;
  // A syntactically successful response is not enough: subscriptions need a
  // usable future expiry, while lifetime products need an explicit lifetime
  // marker. This prevents malformed `status: granted` payloads from replacing
  // a working trial/license with a non-entitling state.
  const granted =
    body.status === 'granted' && (isLifetime || (typeof expires === 'number' && expires > now));
  const revoked = !granted;
  // Polar can omit display metadata that checkout previously established.
  // Preserve it only for the same active key and unchanged supplied identity.
  // Expiry and lifetime are deliberately never taken from the previous state.
  const previousMetadata =
    granted &&
    previous?.licenseKey === key &&
    hasActiveLicense(previous, now) &&
    (productId === undefined || productId === previous.licenseProductId) &&
    (body.customer_id === undefined || body.customer_id === previous.licenseCustomerId)
      ? previous
      : undefined;
  const isFounder =
    meta.founder === undefined
      ? previousMetadata?.licenseIsFounder === true
      : meta.founder === true;
  const entitlementEndedAt = typeof expires === 'number' && expires <= now ? expires : now;
  return {
    licenseProvider: provider === 'lemonsqueezy' ? 'lemonsqueezy' : undefined,
    licenseKey: key,
    licenseProductId: productId ?? previousMetadata?.licenseProductId,
    licenseCustomerId: body.customer_id ?? previousMetadata?.licenseCustomerId,
    licenseActivatedAt: granted ? now : undefined,
    licenseLastValidatedAt: now,
    licenseExpiresAt: expires,
    licenseIsLifetime: granted && isLifetime,
    licenseIsFounder: granted && isFounder,
    licenseRevoked: revoked,
    historyRetentionGraceEndsAt: revoked
      ? historyRetentionGraceEndsAtFrom(entitlementEndedAt)
      : undefined,
  };
}

async function fetchValidationPatch(
  key: string,
  now: number,
  provider?: 'polar' | 'lemonsqueezy',
  allowFallback = true,
): Promise<Partial<LicenseState> | null> {
  const previous = await getStoredLicense();
  const sameKey = previous?.licenseKey === key;
  const preferred =
    provider ?? (sameKey ? (previous?.licenseProvider ?? 'polar') : checkoutProvider());
  const organizationId = getOrgId();
  if (preferred === 'polar' && !organizationId) return null;
  let response: Response;
  let body: PolarValidateResponse | undefined;
  try {
    ({ response, body } = await runWithNetworkTimeout(async (signal) => {
      const base = import.meta.env.VITE_BILLING_API_BASE || 'https://auth.mailshade.org';
      const globals = globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string };
      const url =
        preferred === 'lemonsqueezy'
          ? `${(globals.__MAILSHADE_BILLING_API_BASE_URL__ || base).replace(/\/+$/, '')}/billing/license/validate`
          : `${getPolarApiBaseUrl()}${POLAR_VALIDATE_PATH}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          preferred === 'lemonsqueezy' ? { key } : { key, organization_id: organizationId },
        ),
        signal,
      });
      if (!response.ok) return { response, body: undefined };
      try {
        return { response, body: (await response.json()) as PolarValidateResponse };
      } catch {
        return { response, body: undefined };
      }
    }));
  } catch {
    return null;
  }
  if (!response.ok) {
    if (response.status === 404 || response.status === 410) {
      // A new manual key can belong to either provider. Existing keys keep
      // their proven provider, so a refund cannot become a fallback grant.
      if (allowFallback && !sameKey) {
        return fetchValidationPatch(
          key,
          now,
          preferred === 'polar' ? 'lemonsqueezy' : 'polar',
          false,
        );
      }
      return {
        licenseKey: key,
        licenseLastValidatedAt: now,
        licenseRevoked: true,
        licenseProductId: undefined,
        licenseCustomerId: undefined,
        licenseIsFounder: false,
        historyRetentionGraceEndsAt: historyRetentionGraceEndsAtFrom(now),
      };
    }
    if (preferred === 'lemonsqueezy' && response.status === 403) {
      return {
        licenseKey: key,
        licenseRevoked: true,
        licenseLastValidatedAt: now,
        historyRetentionGraceEndsAt: historyRetentionGraceEndsAtFrom(now),
      };
    }
    return null;
  }
  if (preferred === 'lemonsqueezy' && body?.provider !== 'lemonsqueezy') return null;
  return body ? patchFromResponse(key, body, now, await getStoredLicense(), preferred) : null;
}

async function rejectedActivationPreview(
  patch: Partial<LicenseState>,
  now: number,
): Promise<LicenseState> {
  const current = await getStoredLicense();
  return {
    ...(current ?? {
      installedAt: now,
      trialEndsAt: now - 1,
      trialMinDaysSeen: 0,
    }),
    ...patch,
  };
}

/**
 * Validate `key` with its issuing provider and persist a granted paid
 * entitlement. Rejected keys return a non-persisted
 * preview so the input can distinguish revoked/invalid from a transient
 * network/configuration failure without replacing the current entitlement.
 * Returns null when validation could not be attempted.
 *
 * Never throws.
 */
export async function validateLicense(
  key: string,
  now: number = Date.now(),
  verifiedProvider?: CheckoutProvider,
): Promise<LicenseState | null> {
  // A checkout identifies the issuing provider. Manual and older activations
  // without that evidence retain provider discovery.
  const patch = await fetchValidationPatch(
    key,
    now,
    verifiedProvider,
    verifiedProvider === undefined,
  );
  if (!patch) return null;
  return patch.licenseRevoked ? rejectedActivationPreview(patch, now) : setLicense(patch);
}

async function revalidateStoredKey(
  license: LicenseState,
  now: number,
): Promise<LicenseState | null> {
  const key = license.licenseKey;
  if (!key) return license;
  const patch = await fetchValidationPatch(key, now);
  if (!patch) return null;
  return updateStoredLicenseForKey(key, patch, now);
}

/**
 * Read the current license and revalidate if the cached state is older
 * than 24h. Honours the 7-day offline-grace window described in the
 * module header.
 */
export async function revalidateIfStale(
  license: LicenseState,
  now: number = Date.now(),
): Promise<LicenseState> {
  // No key → nothing to revalidate.
  if (!license.licenseKey) return license;

  const lastValidatedAt = license.licenseLastValidatedAt;
  // Never validated yet — try once.
  if (lastValidatedAt === undefined) {
    const validated = await revalidateStoredKey(license, now);
    return validated ?? license;
  }

  const age = now - lastValidatedAt;
  const expired = typeof license.licenseExpiresAt === 'number' && license.licenseExpiresAt <= now;
  if (age < REVALIDATE_AFTER_MS && !expired) return license; // fresh, unexpired cache

  const validated = await revalidateStoredKey(license, now);
  if (validated) return validated;

  // Network failure — fall back to cache or revoke depending on grace.
  if (age <= GRACE_PERIOD_MS) {
    return license; // still within 7-day offline window
  }
  // 7 days of offline → revoke.
  return (
    (await updateStoredLicenseForKey(
      license.licenseKey,
      {
        licenseRevoked: true,
        licenseLastValidatedAt: now,
        licenseProductId: undefined,
        licenseCustomerId: undefined,
        licenseIsFounder: false,
        historyRetentionGraceEndsAt: historyRetentionGraceEndsAtFrom(now),
      },
      now,
    )) ?? license
  );
}

/**
 * Convenience wrapper used by the background alarm handler: read the
 * stored license, revalidate if stale, and return the resulting state.
 */
export async function refreshStoredLicense(now: number = Date.now()): Promise<LicenseState | null> {
  const license = await getStoredLicense();
  if (!license) return null;
  return revalidateIfStale(license, now);
}
