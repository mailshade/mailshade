/**
 * Polar customer-portal helper for paid users.
 *
 * The extension never sends an email address to restore/manage billing.
 * It sends only the locally stored license key to Mailshade auth, which
 * resolves the Polar customer server-side and returns a short-lived portal URL.
 */

import type { LicenseState } from './types';
import { runWithNetworkTimeout } from './network';
import { checkoutProvider } from './billingCheckout';

const DEFAULT_BILLING_API_BASE = 'https://auth.mailshade.org';
export const POLAR_PUBLIC_PORTAL_URL = 'https://polar.sh/mailshade/portal';

export interface BillingPortalResult {
  ok: boolean;
  url: string;
  usedFallback: boolean;
  error?: string;
}

interface BillingPortalResponse {
  ok?: boolean;
  portalUrl?: string;
  fallbackUrl?: string;
  error?: string;
}

function fallback(error: string, url = POLAR_PUBLIC_PORTAL_URL): BillingPortalResult {
  return { ok: false, url, usedFallback: true, error };
}

function getBillingPortalUrl(): string {
  const g = globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string };
  if (typeof g.__MAILSHADE_BILLING_API_BASE_URL__ === 'string') {
    return `${normalizeBillingApiBase(g.__MAILSHADE_BILLING_API_BASE_URL__)}/billing/portal`;
  }
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return `${normalizeBillingApiBase(env?.VITE_BILLING_API_BASE || DEFAULT_BILLING_API_BASE)}/billing/portal`;
  } catch {
    return `${DEFAULT_BILLING_API_BASE}/billing/portal`;
  }
}

function normalizeBillingApiBase(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export async function createBillingPortalUrl(
  license: LicenseState | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<BillingPortalResult> {
  const licenseKey = license?.licenseKey?.trim();
  const defaultPortal =
    license?.licenseProvider === 'lemonsqueezy' ||
    (!license && checkoutProvider() === 'lemonsqueezy')
      ? 'https://app.lemonsqueezy.com/my-orders'
      : POLAR_PUBLIC_PORTAL_URL;
  if (!licenseKey || license?.licenseRevoked)
    return fallback('missing-active-license', defaultPortal);

  let response: Response;
  let body: BillingPortalResponse;
  try {
    ({ response, body } = await runWithNetworkTimeout(async (signal) => {
      const response = await fetchImpl(getBillingPortalUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey,
          ...(license?.licenseProvider === 'lemonsqueezy' ? { provider: 'lemonsqueezy' } : {}),
        }),
        signal,
      });
      let body: BillingPortalResponse = {};
      try {
        body = (await response.json()) as BillingPortalResponse;
      } catch {
        // keep empty body; handled by fallback below
      }
      return { response, body };
    }));
  } catch {
    return fallback('network-error', defaultPortal);
  }

  const fallbackUrl = body.fallbackUrl || defaultPortal;
  if (response.ok && body.ok && body.portalUrl) {
    return { ok: true, url: body.portalUrl, usedFallback: false };
  }

  return fallback(body.error || `http-${response.status}`, fallbackUrl);
}
