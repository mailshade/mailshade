import type { CheckoutPlanId, CheckoutProvider } from './checkoutActivation';
import { runWithNetworkTimeout } from './network';

const DEFAULT_BILLING_API_BASE = 'https://auth.mailshade.org';

export function checkoutProvider(): CheckoutProvider {
  const config = globalThis as unknown as { __MAILSHADE_BILLING_PROVIDER__?: string };
  const provider = config.__MAILSHADE_BILLING_PROVIDER__ ?? import.meta.env.VITE_BILLING_PROVIDER;
  return provider === 'lemonsqueezy' ? 'lemonsqueezy' : 'polar';
}

export type CreateCheckoutResult =
  | { ok: true; url: string; checkoutId?: string; provider: CheckoutProvider; httpStatus: number }
  | { ok: false; error: string; httpStatus?: number };

export interface CheckoutPrice {
  amount: number;
  currency: string;
}

export const BILLING_COUNTRIES =
  'AE AT AU BE BG BR CA CH CL CN CO CY CZ DE DK EE ES FI FR GB GR HK HR HU ID IE IL IN IT JP KR LT LU LV MT MX MY NL NO NZ PH PL PT RO SA SE SG SI SK TH TR TW US ZA'.split(
    ' ',
  );

type CheckoutPrices = Partial<Record<CheckoutPlanId, CheckoutPrice>>;
export type CheckoutPricing =
  | { status: 'polar'; prices: CheckoutPrices }
  | { status: 'lemon' | 'unavailable' };
const CHECKOUT_PLANS = ['founders', 'lifetime', 'annual', 'monthly'] as const;

export interface ActivateCheckoutResult {
  ok: boolean;
  key?: string;
  displayKey?: string;
  productId?: string;
  productName?: string;
  expiresAt?: string | null;
  pending?: boolean;
  error?: string;
  httpStatus?: number;
}

interface CreateCheckoutResponse {
  ok?: boolean;
  url?: unknown;
  checkoutId?: unknown;
  provider?: unknown;
  error?: unknown;
}

interface ActivateCheckoutResponse {
  ok?: boolean;
  key?: unknown;
  displayKey?: unknown;
  productId?: unknown;
  productName?: unknown;
  expiresAt?: unknown;
  error?: unknown;
}

function resolveFetch(fetchImpl?: typeof fetch): typeof fetch {
  const f = fetchImpl ?? globalThis.fetch;
  if (typeof f !== 'function') throw new Error('fetch is not available');
  return f.bind(globalThis);
}

function getBillingApiBase(): string {
  const g = globalThis as unknown as { __MAILSHADE_BILLING_API_BASE_URL__?: string };
  if (typeof g.__MAILSHADE_BILLING_API_BASE_URL__ === 'string') {
    return normalizeBillingApiBase(g.__MAILSHADE_BILLING_API_BASE_URL__);
  }
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return normalizeBillingApiBase(env?.VITE_BILLING_API_BASE || DEFAULT_BILLING_API_BASE);
  } catch {
    return DEFAULT_BILLING_API_BASE;
  }
}

function normalizeBillingApiBase(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

async function readJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function readCheckoutPrices(
  country: string,
  fetchImpl?: typeof fetch,
): Promise<CheckoutPricing> {
  const query = BILLING_COUNTRIES.includes(country) ? `?country=${country}` : '';
  try {
    return await runWithNetworkTimeout(async (signal) => {
      const response = await resolveFetch(fetchImpl)(
        `${getBillingApiBase()}/billing/checkout${query}`,
        { credentials: 'omit', cache: 'no-store', signal },
      );
      if (!response.ok) return { status: 'unavailable' };
      const data = await readJson<{
        available?: boolean;
        prices?: Partial<Record<CheckoutPlanId, Partial<CheckoutPrice> | null>>;
      }>(response);
      if (data?.available === false) return { status: 'lemon' };
      if (data?.available !== true) return { status: 'unavailable' };

      const prices: CheckoutPrices = {};
      for (const plan of CHECKOUT_PLANS) {
        const price = data.prices?.[plan];
        const { amount, currency } = price ?? {};
        if (
          typeof amount === 'number' &&
          Number.isSafeInteger(amount) &&
          amount > 0 &&
          typeof currency === 'string' &&
          /^[a-z]{3}$/.test(currency)
        ) {
          prices[plan] = { amount, currency };
        }
      }
      return { status: 'polar', prices };
    });
  } catch {
    return { status: 'unavailable' };
  }
}

export function formatCheckoutPrice(price: CheckoutPrice, locale: string): string {
  const { amount, currency } = price;
  // Polar uses whole currency units for these three prices in the catalog.
  const minorUnits = currency === 'jpy' || currency === 'krw' || currency === 'clp' ? 1 : 100;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    minimumFractionDigits: 0,
  }).format(amount / minorUnits);
}

export async function createCheckout(
  args: {
    plan: CheckoutPlanId;
    activationToken: string;
    provider?: CheckoutProvider;
    retry?: boolean;
    requirePolarQuote?: boolean;
    expectedCheckoutId?: string;
    currency?: string;
    expectedAmount?: number;
  },
  fetchImpl?: typeof fetch,
): Promise<CreateCheckoutResult> {
  const requestedProvider = args.provider ?? checkoutProvider();
  let response: Response;
  let body: CreateCheckoutResponse | null;
  try {
    ({ response, body } = await runWithNetworkTimeout(async (signal) => {
      const response = await resolveFetch(fetchImpl)(`${getBillingApiBase()}/billing/checkout`, {
        method: args.retry ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          plan: args.plan,
          activationToken: args.activationToken,
          ...(requestedProvider === 'lemonsqueezy' ? { provider: requestedProvider } : {}),
          acceptsCheckoutProvider: true,
          ...(args.requirePolarQuote ? { requirePolarQuote: true } : {}),
          ...(args.expectedCheckoutId ? { expectedCheckoutId: args.expectedCheckoutId } : {}),
          ...(args.currency ? { currency: args.currency } : {}),
          ...(args.expectedAmount === undefined ? {} : { expectedAmount: args.expectedAmount }),
        }),
        signal,
      });
      return { response, body: await readJson<CreateCheckoutResponse>(response) };
    }));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (!response.ok || body?.ok !== true || typeof body.url !== 'string') {
    return {
      ok: false,
      error: typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`,
      httpStatus: response.status,
    };
  }

  // A previous server ignores the capability and uses our requested issuer.
  const provider = body.provider === undefined ? requestedProvider : body.provider;
  if (provider !== 'polar' && provider !== 'lemonsqueezy') {
    return { ok: false, error: 'invalid-checkout-provider', httpStatus: response.status };
  }

  return {
    ok: true,
    url: body.url,
    ...(typeof body.checkoutId === 'string' ? { checkoutId: body.checkoutId } : {}),
    provider,
    httpStatus: response.status,
  };
}

export async function activateCheckout(
  args: {
    checkoutId: string;
    activationToken: string;
    provider?: CheckoutProvider;
  },
  fetchImpl?: typeof fetch,
): Promise<ActivateCheckoutResult> {
  let response: Response;
  let body: ActivateCheckoutResponse | null;
  try {
    ({ response, body } = await runWithNetworkTimeout(async (signal) => {
      const response = await resolveFetch(fetchImpl)(`${getBillingApiBase()}/billing/activate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          checkoutId: args.checkoutId,
          activationToken: args.activationToken,
          provider: args.provider,
        }),
        signal,
      });
      return { response, body: await readJson<ActivateCheckoutResponse>(response) };
    }));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (response.ok && body?.ok === true && typeof body.key === 'string') {
    return {
      ok: true,
      key: body.key,
      ...(typeof body.displayKey === 'string' ? { displayKey: body.displayKey } : {}),
      ...(typeof body.productId === 'string' ? { productId: body.productId } : {}),
      ...(typeof body.productName === 'string' ? { productName: body.productName } : {}),
      ...(typeof body.expiresAt === 'string' || body.expiresAt === null
        ? { expiresAt: body.expiresAt }
        : {}),
      httpStatus: response.status,
    };
  }

  return {
    ok: false,
    pending: response.status === 202,
    error: typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`,
    httpStatus: response.status,
  };
}
