import type { ActivateCheckoutResult } from './billingCheckout';
import type { PendingCheckoutActivation } from './checkoutActivation';
import { hasActiveLicense } from './featureGate';
import type { LicenseState } from './types';

function parseExpiresAt(value: string | null | undefined): number | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Checkout completion must prove a paid entitlement for the exact key returned
 * by the auth service. An active trial alone is not checkout success.
 */
export function acceptsCheckoutLicenseValidation(
  expectedKey: string,
  validated: LicenseState | null,
  now: number = Date.now(),
): validated is LicenseState {
  return Boolean(
    validated && validated.licenseKey === expectedKey && hasActiveLicense(validated, now),
  );
}

export function checkoutLicensePatch(
  pending: PendingCheckoutActivation,
  activation: ActivateCheckoutResult,
  validated: LicenseState,
): Partial<LicenseState> {
  const patch: Partial<LicenseState> = {};
  const expiresAt = parseExpiresAt(activation.expiresAt);
  const productName = activation.productName?.toLowerCase() ?? '';

  if (activation.productId && activation.productId !== validated.licenseProductId) {
    patch.licenseProductId = activation.productId;
  }

  if (expiresAt !== undefined && expiresAt !== validated.licenseExpiresAt) {
    patch.licenseExpiresAt = expiresAt;
  }

  if (pending.plan === 'founders' || productName.includes('founder')) {
    patch.licenseIsFounder = true;
    patch.licenseIsLifetime = true;
  } else if (pending.plan === 'lifetime') {
    patch.licenseIsLifetime = true;
  }

  return patch;
}
