import { checkoutProvider } from './billingCheckout';
import type { CheckoutProvider } from './checkoutActivation';
const DEFAULT_POLAR_API_BASE_URL = 'https://api.polar.sh/v1';
const DEFAULT_BILLING_API_BASE_URL = 'https://auth.mailshade.org';
const CHECKOUT_SUCCESS_HOST_PERMISSION = 'https://mailshade.org/*';

export type PaidPermissionPurpose = 'checkout' | 'license' | 'portal';

interface PermissionsLike {
  request(
    options: { origins: string[] },
    callback?: (granted: boolean) => void,
  ): void | Promise<boolean>;
}

function configuredBaseUrl(globalKey: string, envKey: string, fallback: string): string {
  const globals = globalThis as unknown as Record<string, unknown>;
  const override = globals[globalKey];
  if (typeof override === 'string' && override.trim()) return override;
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return env?.[envKey] || fallback;
  } catch {
    return fallback;
  }
}

function hostPattern(value: string, fallback: string): string {
  try {
    const parsed = new URL(value);
    // Chrome match patterns are origin-like but never contain a port. URL#host
    // would retain :3001 and make the local billing sandbox permission invalid.
    const hostname = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
    return `${parsed.protocol}//${hostname}/*`;
  } catch {
    return fallback;
  }
}

export function paidHostPatterns(
  purpose: PaidPermissionPurpose,
  provider?: CheckoutProvider,
): string[] {
  const billing = hostPattern(
    configuredBaseUrl(
      '__MAILSHADE_BILLING_API_BASE_URL__',
      'VITE_BILLING_API_BASE',
      DEFAULT_BILLING_API_BASE_URL,
    ),
    'https://auth.mailshade.org/*',
  );
  const polar = hostPattern(
    configuredBaseUrl(
      '__MAILSHADE_POLAR_API_BASE_URL__',
      'VITE_POLAR_API_BASE',
      DEFAULT_POLAR_API_BASE_URL,
    ),
    'https://api.polar.sh/*',
  );

  if (purpose === 'license') {
    if (provider) return [provider === 'lemonsqueezy' ? billing : polar];
    return checkoutProvider() === 'lemonsqueezy' ? [billing, polar] : [polar];
  }
  if (purpose === 'portal') return [billing];
  // Checkout completion exchanges the checkout id through Mailshade auth
  // and then validates the resulting key with Polar, so request both while
  // the user is explicitly starting the paid flow.
  return [billing, polar, CHECKOUT_SUCCESS_HOST_PERMISSION];
}

/** Request paid-service origins only from the user's paid-action gesture. */
export async function requestPaidPermissions(
  purpose: PaidPermissionPurpose,
  provider?: CheckoutProvider,
): Promise<boolean> {
  const permissions =
    typeof chrome !== 'undefined'
      ? (chrome as unknown as { permissions?: PermissionsLike }).permissions
      : undefined;
  if (!permissions?.request) return false;
  const origins = paidHostPatterns(purpose, provider);
  return new Promise<boolean>((resolve) => {
    try {
      const ret = permissions.request({ origins }, (granted) => resolve(Boolean(granted)));
      if (ret && typeof (ret as Promise<boolean>).then === 'function') {
        (ret as Promise<boolean>).then(
          (granted) => resolve(Boolean(granted)),
          () => resolve(false),
        );
      }
    } catch {
      resolve(false);
    }
  });
}
