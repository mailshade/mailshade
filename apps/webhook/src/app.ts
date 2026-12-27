import { Hono, type Context } from 'hono';
import { isIP } from 'node:net';
import { verifyPolarSignature } from './signature.js';
import { FounderCounter, FounderCounterCorruptionError } from './founderCounter.js';
import {
  LemonBilling,
  LemonBillingError,
  withLemonDeadline,
  type LemonBillingConfig,
} from './lemonBilling.js';

export interface AppConfig {
  lemon?: LemonBillingConfig;
  secret: string;
  founderProductId: string;
  polarProductIds?: Partial<Record<BillingPlanId, string>>;
  polarAccessToken?: string;
  polarOrganizationId?: string;
  polarLicenseBenefitId?: string;
  polarApiBaseUrl?: string;
  /** Hard deadline for each Polar API request. Default 10 seconds. */
  polarRequestTimeoutMs?: number;
  polarPublicPortalUrl?: string;
  polarCheckoutSuccessUrl?: string;
  polarFetch?: typeof fetch;
  checkoutLicenseAllowedOrigins?: readonly string[];
  replayWindowSeconds?: number;
  counter: FounderCounter;
  now?: () => number;
  /** Injectable rate-limit store for testing. Defaults to a module-level in-memory store. */
  rateLimitStore?: RateLimitStore;
}

/**
 * Minimal sliding-window rate limit store.
 * Tracks per-key request timestamps within a rolling window.
 */
export interface RateLimitStore {
  /** Record a hit and return how many hits occurred within windowMs. */
  hit(key: string, windowMs: number): number;
}

/**
 * Polar event shape (only the bits we care about). The real payload is much larger;
 * we extract just `type`, order/subscription ids, product ids, and a timestamp
 * for the ledger.
 */
interface PolarEvent {
  type?: string;
  data?: {
    id?: string;
    order_id?: string;
    orderId?: string;
    product_id?: string;
    productId?: string;
    created_at?: string;
    [key: string]: unknown;
  };
}

interface PolarCheckout {
  id?: string;
  status?: string;
  order_id?: string | null;
  customer_id?: string | null;
  product_id?: string | null;
  metadata?: Record<string, unknown> | null;
  product?: {
    id?: string;
    name?: string | null;
  } | null;
}

interface PolarCheckoutCreateResponse {
  id?: string;
  url?: string;
}

interface PolarOrder {
  id?: string;
  status?: string;
  paid?: boolean;
  customer_id?: string | null;
  product_id?: string | null;
  checkout_id?: string | null;
  product?: {
    id?: string;
    name?: string | null;
  } | null;
}

interface PolarLicenseKey {
  id?: string;
  customer_id?: string | null;
  benefit_id?: string | null;
  key?: string;
  display_key?: string;
  status?: string;
  expires_at?: string | null;
}

interface PolarCustomerSession {
  customer_portal_url?: string;
}

interface PolarListResponse<T> {
  items?: T[];
  pagination?: {
    max_page?: number;
  };
}

const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000;

/**
 * Bounded in-process sliding-window store.
 *
 * Expired buckets are pruned periodically and the oldest active bucket is
 * evicted at the hard cap. This prevents arbitrary client IPs from growing a
 * process-lifetime Map without bound while retaining the simple single-node
 * deployment model used by the webhook service.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { hits: number[]; lastSeen: number }>();
  private calls = 0;

  constructor(
    private readonly maxKeys = DEFAULT_RATE_LIMIT_MAX_KEYS,
    private readonly now: () => number = Date.now,
  ) {}

  hit(key: string, windowMs: number): number {
    const now = this.now();
    const cutoff = now - windowMs;
    const current = this.buckets.get(key);
    const hits = (current?.hits ?? []).filter((ts) => ts > cutoff);
    hits.push(now);

    // Refresh insertion order so the first entry remains the least recently
    // used bucket when the hard cap is reached.
    if (current) this.buckets.delete(key);
    this.buckets.set(key, { hits, lastSeen: now });

    this.calls += 1;
    if (this.calls % 256 === 0 || this.buckets.size > this.maxKeys) {
      this.prune(cutoff);
    }
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value as string | undefined;
      if (!oldest) break;
      this.buckets.delete(oldest);
    }
    return hits.length;
  }

  /** Exposed for deterministic unit tests and process health metrics. */
  get size(): number {
    return this.buckets.size;
  }

  private prune(cutoff: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.lastSeen <= cutoff) this.buckets.delete(key);
    }
  }
}

/** Default store shared across app instances in this process. */
const DEFAULT_RATE_LIMIT_STORE: RateLimitStore = new InMemoryRateLimitStore();

const BILLING_RATE_LIMIT_MAX = 10;
const BILLING_RATE_LIMIT_WINDOW_MS = 60_000;

const INCREMENT_EVENTS = new Set(['order.created', 'order.paid', 'subscription.created']);
const DECREMENT_EVENTS = new Set([
  'order.refunded',
  'refund.created',
  'subscription.canceled',
  'subscription.revoked',
]);
type BillingPlanId = 'founders' | 'lifetime' | 'annual' | 'monthly';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_POLAR_API_BASE_URL = 'https://api.polar.sh';
const DEFAULT_POLAR_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_POLAR_PUBLIC_PORTAL_URL = 'https://polar.sh/mailshade/portal';
const DEFAULT_CHECKOUT_SUCCESS_URL = 'https://mailshade.org/upgrade-success/';
const DEFAULT_CHECKOUT_LICENSE_ALLOWED_ORIGINS = ['https://mailshade.org'];
const DEFAULT_CUSTOMER_SESSION_RETURN_URL = 'https://mailshade.org/';
const ACTIVATION_TOKEN_METADATA_KEY = 'mailshade_activation_token';
const PLAN_METADATA_KEY = 'mailshade_plan';

function logOperationalFailure(code: string): void {
  // Upstream errors can contain customer, checkout, product, or license data.
  // Keep production logs useful for alert routing without echoing those values.
  console.error(`[mailshade-webhook] ${code}`);
}

export function buildApp(config: AppConfig) {
  const app = new Hono();
  const nowInSeconds = config.now;
  const lemon = config.lemon
    ? new LemonBilling(
        config.lemon,
        config.counter,
        nowInSeconds ? () => nowInSeconds() * 1000 : Date.now,
      )
    : undefined;
  const store = config.rateLimitStore ?? DEFAULT_RATE_LIMIT_STORE;

  app.onError((error, c) => {
    if (error instanceof LemonBillingError)
      return c.json({ ok: false, error: error.code }, error.status);
    if (error instanceof FounderCounterCorruptionError) {
      // Fail closed and ask Polar to retry later. Never acknowledge a founder
      // purchase/refund while the durable idempotency ledger is unreadable.
      logOperationalFailure('founder-ledger-unavailable');
      return c.json({ ok: false, error: 'founder-ledger-unavailable' }, 503);
    }
    logOperationalFailure('unhandled-request-error');
    return c.json({ ok: false, error: 'internal-error' }, 500);
  });

  /** Rate-limit middleware for /billing/* — 10 req/min per IP. */
  const billingRateLimit = async (
    c: Context,
    next: () => Promise<void>,
  ): Promise<Response | void> => {
    const ip = buyerIpFromContext(c) ?? 'unknown';
    const hits = store.hit(ip, BILLING_RATE_LIMIT_WINDOW_MS);
    if (hits > BILLING_RATE_LIMIT_MAX) {
      return c.json(
        {
          ok: false,
          error: 'rate-limited',
          retry_after: Math.ceil(BILLING_RATE_LIMIT_WINDOW_MS / 1000),
        },
        429,
      );
    }
    await next();
  };

  app.get('/healthz', (c) => c.json({ status: 'ok' }, 200));

  app.get('/polar/founder-quota', async (c) => {
    const snap = await config.counter.snapshot();
    c.header('Access-Control-Allow-Origin', '*');
    return c.json(snap, 200);
  });

  app.options('/polar/checkout-license', (c) => {
    applyCheckoutLicenseCors(c, config);
    return c.body(null, 204);
  });

  app.get('/polar/checkout-license', async (c) => {
    applyCheckoutLicenseCors(c, config);
    c.header('Cache-Control', 'no-store');

    const checkoutId = c.req.query('checkout_id')?.trim() ?? '';
    if (!UUID_RE.test(checkoutId)) {
      return c.json(
        {
          ok: false,
          error: 'invalid-checkout-id',
        },
        400,
      );
    }

    return c.json(
      {
        ok: false,
        error: 'checkout-license-replaced-by-billing-activate',
      },
      410,
    );
  });

  app.options('/billing/checkout', (c) => {
    applyBillingCors(c);
    return c.body(null, 204);
  });

  app.post('/billing/checkout', billingRateLimit, async (c) => {
    applyBillingCors(c);
    c.header('Cache-Control', 'no-store');

    let body: {
      plan?: unknown;
      activationToken?: unknown;
      activation_token?: unknown;
      provider?: unknown;
    };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json({ ok: false, error: 'invalid-json' }, 400);
    }

    const plan = normalizePlan(body.plan);
    if (!plan) return c.json({ ok: false, error: 'invalid-plan' }, 400);

    const activationToken = normalizeActivationToken(body.activationToken ?? body.activation_token);
    if (!activationToken) {
      return c.json({ ok: false, error: 'invalid-activation-token' }, 400);
    }

    // Old releases keep the Polar contract: do not charge them through a
    // provider their license validator cannot activate.
    if (body.provider === 'lemonsqueezy') {
      if (!lemon) throw new LemonBillingError('lemon-not-configured', 503);
      return c.json(await withLemonDeadline(lemon.checkout(plan, activationToken)), 200);
    }

    if (!isPolarCheckoutConfigured(config, plan)) {
      return c.json({ ok: false, error: 'polar-checkout-not-configured' }, 503);
    }

    try {
      const checkout = await createPolarCheckout(
        config,
        plan,
        activationToken,
        buyerIpFromRequest(c),
      );
      if (!checkout.url) return c.json({ ok: false, error: 'checkout-url-missing' }, 502);
      return c.json(
        {
          ok: true,
          url: checkout.url,
          ...(checkout.id ? { checkoutId: checkout.id } : {}),
        },
        200,
      );
    } catch {
      logOperationalFailure('checkout-create-failed');
      return c.json({ ok: false, error: 'polar-upstream-error' }, 502);
    }
  });

  app.options('/billing/activate', (c) => {
    applyBillingCors(c);
    return c.body(null, 204);
  });

  app.post('/billing/activate', billingRateLimit, async (c) => {
    applyBillingCors(c);
    c.header('Cache-Control', 'no-store');

    let body: {
      checkoutId?: unknown;
      checkout_id?: unknown;
      activationToken?: unknown;
      activation_token?: unknown;
      provider?: unknown;
    };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json({ ok: false, error: 'invalid-json' }, 400);
    }

    const checkoutId = normalizeCheckoutId(body.checkoutId ?? body.checkout_id);
    if (!checkoutId) return c.json({ ok: false, error: 'invalid-checkout-id' }, 400);

    const activationToken = normalizeActivationToken(body.activationToken ?? body.activation_token);
    if (!activationToken) {
      return c.json({ ok: false, error: 'invalid-activation-token' }, 400);
    }

    const provider = body.provider;
    if (provider !== undefined && provider !== 'lemonsqueezy' && provider !== 'polar') {
      return c.json({ ok: false, error: 'invalid-provider' }, 400);
    }

    // Only older requests need the local checkout binding to infer a provider.
    if (
      provider === 'lemonsqueezy' ||
      (provider === undefined && lemon && (await lemon.hasCheckout(checkoutId)))
    ) {
      if (!lemon) throw new LemonBillingError('lemon-not-configured', 503);
      const result = await withLemonDeadline(lemon.activate(checkoutId, activationToken));
      return c.json(result, result.ok ? 200 : 202);
    }

    if (!isPolarCheckoutLicenseConfigured(config)) {
      return c.json({ ok: false, error: 'polar-license-lookup-not-configured' }, 503);
    }

    try {
      const checkout = await polarFetchJson<PolarCheckout | null>(
        config,
        `/v1/checkouts/${encodeURIComponent(checkoutId)}`,
      );
      if (!checkout) return c.json({ ok: false, error: 'checkout-not-found' }, 404);
      if (checkout.status !== 'succeeded') {
        return c.json(
          {
            ok: false,
            state: 'pending',
            reason: 'checkout-not-paid',
            checkoutStatus: checkout.status,
          },
          202,
        );
      }

      const metadata = checkout.metadata ?? {};
      if (metadata[ACTIVATION_TOKEN_METADATA_KEY] !== activationToken) {
        return c.json({ ok: false, error: 'activation-token-mismatch' }, 403);
      }

      const result = await resolveCheckoutLicense(config, checkoutId, checkout);
      if (result.kind === 'not-found') {
        return c.json({ ok: false, error: 'checkout-not-found' }, 404);
      }
      if (result.kind === 'pending') {
        return c.json(
          {
            ok: false,
            state: 'pending',
            reason: result.reason,
            checkoutStatus: result.checkoutStatus,
          },
          202,
        );
      }

      return c.json(
        {
          ok: true,
          checkoutId,
          orderId: result.orderId,
          productId: result.productId,
          productName: result.productName,
          key: result.license.key,
          displayKey: result.license.display_key,
          expiresAt: result.license.expires_at,
        },
        200,
      );
    } catch {
      logOperationalFailure('checkout-activate-failed');
      return c.json({ ok: false, error: 'polar-upstream-error' }, 502);
    }
  });

  app.options('/billing/portal', (c) => {
    applyBillingCors(c);
    return c.body(null, 204);
  });

  app.post('/billing/portal', billingRateLimit, async (c) => {
    applyBillingCors(c);
    c.header('Cache-Control', 'no-store');
    const fallbackUrl = config.polarPublicPortalUrl ?? DEFAULT_POLAR_PUBLIC_PORTAL_URL;

    let body: { licenseKey?: unknown; provider?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json({ ok: false, error: 'invalid-json', fallbackUrl }, 400);
    }

    const licenseKey =
      typeof body.licenseKey === 'string' ? body.licenseKey.trim().toUpperCase() : '';
    if (!/^[A-Z0-9-]{8,}$/.test(licenseKey)) {
      return c.json({ ok: false, error: 'invalid-license-key', fallbackUrl }, 400);
    }

    if (body.provider === 'lemonsqueezy') {
      if (!lemon) throw new LemonBillingError('lemon-not-configured', 503);
      return c.json(await withLemonDeadline(lemon.portal(licenseKey)), 200);
    }

    if (!isPolarPortalConfigured(config)) {
      return c.json({ ok: false, error: 'polar-portal-not-configured', fallbackUrl }, 503);
    }

    try {
      const license = await findLicenseKeyByKey(config, licenseKey);
      if (!license) {
        return c.json({ ok: false, error: 'license-not-found', fallbackUrl }, 404);
      }
      if (license.status !== 'granted') {
        return c.json({ ok: false, error: 'license-not-active', fallbackUrl }, 403);
      }
      if (!license.customer_id) {
        return c.json({ ok: false, error: 'license-customer-not-ready', fallbackUrl }, 409);
      }

      const session = await createCustomerPortalSession(config, license.customer_id);
      if (!session.customer_portal_url) {
        return c.json({ ok: false, error: 'polar-portal-url-missing', fallbackUrl }, 502);
      }

      return c.json(
        {
          ok: true,
          portalUrl: session.customer_portal_url,
          fallbackUrl,
        },
        200,
      );
    } catch {
      logOperationalFailure('billing-portal-lookup-failed');
      return c.json({ ok: false, error: 'polar-upstream-error', fallbackUrl }, 502);
    }
  });

  app.options('/billing/license/validate', (c) => {
    applyBillingCors(c);
    return c.body(null, 204);
  });
  app.post('/billing/license/validate', billingRateLimit, async (c) => {
    applyBillingCors(c);
    c.header('Cache-Control', 'no-store');
    if (!lemon) throw new LemonBillingError('lemon-not-configured', 503);
    let key: unknown;
    try {
      key = ((await c.req.json()) as { key?: unknown }).key;
    } catch {
      return c.json({ ok: false, error: 'invalid-json' }, 400);
    }
    if (typeof key !== 'string' || !/^[A-Z0-9-]{8,200}$/i.test(key.trim())) {
      return c.json({ ok: false, error: 'invalid-license-key' }, 400);
    }
    return c.json(await withLemonDeadline(lemon.validate(key.trim())), 200);
  });
  app.post('/lemonsqueezy/webhook', async (c) => {
    if (!lemon) throw new LemonBillingError('lemon-not-configured', 503);
    return c.json(
      await withLemonDeadline(lemon.webhook(await c.req.text(), c.req.header('X-Signature'))),
      200,
    );
  });

  app.post('/polar/webhook', async (c) => {
    const raw = await c.req.text();
    const verifyResult = verifyPolarSignature(
      raw,
      {
        signature: c.req.header('webhook-signature') ?? c.req.header('Webhook-Signature') ?? null,
        timestamp: c.req.header('webhook-timestamp') ?? c.req.header('Webhook-Timestamp') ?? null,
        id: c.req.header('webhook-id') ?? c.req.header('Webhook-Id') ?? null,
      },
      {
        secret: config.secret,
        replayWindowSeconds: config.replayWindowSeconds,
        ...(config.now ? { now: config.now } : {}),
      },
    );

    if (!verifyResult.ok) {
      return c.json({ ok: false, error: verifyResult.reason }, 401);
    }

    let event: PolarEvent;
    try {
      event = JSON.parse(raw) as PolarEvent;
    } catch {
      return c.json({ ok: false, error: 'invalid-json' }, 400);
    }

    const eventType = event.type ?? '';
    const orderId = event.data?.order_id ?? event.data?.orderId ?? event.data?.id ?? '';
    const inlineProductId = event.data?.product_id ?? event.data?.productId ?? '';
    const ts = parseTs(event.data?.created_at) ?? (config.now ? config.now() : nowSec());

    if (!eventType) {
      return c.json({ ok: true, ignored: true, eventType }, 200);
    }

    const isIncrement = INCREMENT_EVENTS.has(eventType);
    const isDecrement = DECREMENT_EVENTS.has(eventType);

    if (!isIncrement && !isDecrement) {
      return c.json({ ok: true, ignored: true, eventType }, 200);
    }

    const productId = await resolveProductId({
      counter: config.counter,
      founderProductId: config.founderProductId,
      inlineProductId,
      isDecrement,
      orderId,
    });

    if (productId !== config.founderProductId) {
      // A product-less refund can arrive before its purchase. Preserve an
      // order tombstone without claiming it was a founder event. If a delayed
      // founder purchase later identifies this order, the terminal refund
      // wins and the quota remains unchanged.
      if (isDecrement && !inlineProductId && orderId) {
        await config.counter.apply({
          ts,
          orderId,
          productId: '',
          delta: -1,
          eventType,
        });
      }
      // Recognised event type but not the Founders product — we acknowledge it
      // (so Polar doesn't retry) but we don't touch the counter.
      const body: Record<string, unknown> = {
        ok: true,
        eventType,
        founderCounted: false,
      };
      if (isDecrement) {
        body.license = { revoked: true };
      }
      return c.json(body, 200);
    }

    if (!orderId) {
      // Founders event with no id — refuse rather than corrupt the ledger.
      return c.json({ ok: false, error: 'missing-order-id', eventType }, 400);
    }

    const delta: 1 | -1 = isIncrement ? 1 : -1;
    const result = await config.counter.apply({
      ts,
      orderId,
      productId,
      delta,
      eventType,
    });

    const body: Record<string, unknown> = {
      ok: true,
      eventType,
      founderCount: result.state.count,
      founderApplied: result.applied,
    };
    if (result.deactivate) {
      body.deactivate = true;
    }
    if (isDecrement) {
      body.license = { revoked: true };
    }
    return c.json(body, 200);
  });

  return app;
}

type CheckoutLicenseResult =
  | { kind: 'not-found' }
  | { kind: 'pending'; reason: string; checkoutStatus?: string }
  | {
      kind: 'ready';
      orderId: string;
      productId?: string;
      productName?: string;
      license: PolarLicenseKey & { key: string };
    };

function isPolarCheckoutLicenseConfigured(config: AppConfig): boolean {
  return Boolean(
    config.polarAccessToken && config.polarOrganizationId && config.polarLicenseBenefitId,
  );
}

function isPolarCheckoutConfigured(config: AppConfig, plan: BillingPlanId): boolean {
  return Boolean(config.polarAccessToken && productIdForPlan(config, plan));
}

function isPolarPortalConfigured(config: AppConfig): boolean {
  return isPolarCheckoutLicenseConfigured(config);
}

function normalizePlan(raw: unknown): BillingPlanId | undefined {
  return raw === 'founders' || raw === 'lifetime' || raw === 'annual' || raw === 'monthly'
    ? raw
    : undefined;
}

function normalizeActivationToken(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const token = raw.trim();
  return /^[A-Za-z0-9_-]{24,160}$/.test(token) ? token : '';
}

function normalizeCheckoutId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const id = raw.trim();
  return UUID_RE.test(id) ? id : '';
}

function productIdForPlan(config: AppConfig, plan: BillingPlanId): string | undefined {
  if (plan === 'founders') return config.polarProductIds?.founders ?? config.founderProductId;
  return config.polarProductIds?.[plan];
}

function checkoutSuccessUrl(config: AppConfig): string {
  return config.polarCheckoutSuccessUrl ?? DEFAULT_CHECKOUT_SUCCESS_URL;
}

function withCheckoutIdParam(base: string): string {
  if (/[?&]checkout_id=/.test(base)) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}checkout_id={CHECKOUT_ID}`;
}

function createPolarCheckout(
  config: AppConfig,
  plan: BillingPlanId,
  activationToken: string,
  customerIpAddress?: string,
): Promise<PolarCheckoutCreateResponse> {
  const productId = productIdForPlan(config, plan);
  if (!productId) throw new Error(`missing product id for ${plan}`);
  return polarFetchJson<PolarCheckoutCreateResponse>(config, '/v1/checkouts/', {
    method: 'POST',
    body: JSON.stringify({
      products: [productId],
      success_url: withCheckoutIdParam(checkoutSuccessUrl(config)),
      ...(customerIpAddress ? { customer_ip_address: customerIpAddress } : {}),
      metadata: {
        [ACTIVATION_TOKEN_METADATA_KEY]: activationToken,
        [PLAN_METADATA_KEY]: plan,
      },
    }),
  });
}

function buyerIpFromRequest(c: Context): string | undefined {
  return buyerIpFromContext(c);
}

function buyerIpFromContext(c: Context): string | undefined {
  // nginx overwrites X-Real-IP with the socket peer address. Prefer that
  // trusted single-hop value over client-controlled X-Forwarded-For. The app
  // binds to localhost in production, so direct public requests cannot bypass
  // this proxy boundary.
  const realIp = normalizeIp(c.req.header('x-real-ip'));
  if (realIp) return realIp;

  const forwarded = c.req.header('x-forwarded-for') ?? '';
  const lastForwarded = forwarded
    .split(',')
    .map((part) => part.trim())
    .reverse()
    .map(normalizeIp)
    .find((value): value is string => Boolean(value));
  return lastForwarded;
}

function normalizeIp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim().replace(/^\[|\]$/g, '');
  return isIP(value) ? value : undefined;
}

async function resolveCheckoutLicense(
  config: AppConfig,
  checkoutId: string,
  knownCheckout?: PolarCheckout,
): Promise<CheckoutLicenseResult> {
  const checkout =
    knownCheckout ??
    (await polarFetchJson<PolarCheckout | null>(
      config,
      `/v1/checkouts/${encodeURIComponent(checkoutId)}`,
    ));
  if (!checkout) return { kind: 'not-found' };

  if (!checkout.order_id && checkout.status !== 'succeeded') {
    return {
      kind: 'pending',
      reason: 'checkout-not-paid',
      checkoutStatus: checkout.status,
    };
  }

  const order = checkout.order_id
    ? await polarFetchJson<PolarOrder | null>(config, `/v1/orders/${checkout.order_id}`)
    : await findPaidOrderForCheckout(config, checkoutId);
  if (!order)
    return { kind: 'pending', reason: 'order-not-ready', checkoutStatus: checkout.status };
  if (!order.paid || order.status !== 'paid') {
    return { kind: 'pending', reason: 'order-not-paid', checkoutStatus: checkout.status };
  }

  const customerId = order.customer_id ?? checkout.customer_id;
  if (!customerId) {
    return { kind: 'pending', reason: 'customer-not-ready', checkoutStatus: checkout.status };
  }

  const license = await findGrantedLicenseKeyForCustomer(config, customerId);
  if (!license?.key) {
    return { kind: 'pending', reason: 'license-not-ready', checkoutStatus: checkout.status };
  }

  return {
    kind: 'ready',
    orderId: order.id ?? checkout.order_id ?? '',
    productId: order.product_id ?? checkout.product_id ?? order.product?.id ?? checkout.product?.id,
    productName: order.product?.name ?? checkout.product?.name ?? undefined,
    license: license as PolarLicenseKey & { key: string },
  };
}

async function findPaidOrderForCheckout(
  config: AppConfig,
  checkoutId: string,
): Promise<PolarOrder | undefined> {
  const params = new URLSearchParams({
    organization_id: config.polarOrganizationId!,
    checkout_id: checkoutId,
    limit: '10',
    sorting: '-created_at',
  });
  const data = await polarFetchJson<PolarListResponse<PolarOrder>>(
    config,
    `/v1/orders?${params.toString()}`,
  );
  return (data.items ?? []).find((item) => item.checkout_id === checkoutId && item.paid);
}

async function findGrantedLicenseKeyForCustomer(
  config: AppConfig,
  customerId: string,
): Promise<PolarLicenseKey | undefined> {
  const params = new URLSearchParams({
    organization_id: config.polarOrganizationId!,
    benefit_id: config.polarLicenseBenefitId!,
    status: 'granted',
    limit: '100',
  });

  for (let page = 1; page <= 20; page += 1) {
    params.set('page', String(page));
    const data = await polarFetchJson<PolarListResponse<PolarLicenseKey>>(
      config,
      `/v1/license-keys/?${params.toString()}`,
    );
    const match = (data.items ?? []).find((item) => item.customer_id === customerId && item.key);
    if (match) return match;
    const maxPage = data.pagination?.max_page ?? page;
    if (page >= maxPage) break;
  }

  return undefined;
}

async function findLicenseKeyByKey(
  config: AppConfig,
  licenseKey: string,
): Promise<PolarLicenseKey | undefined> {
  const normalized = licenseKey.trim().toUpperCase();
  const params = new URLSearchParams({
    organization_id: config.polarOrganizationId!,
    benefit_id: config.polarLicenseBenefitId!,
    limit: '100',
  });

  for (let page = 1; page <= 20; page += 1) {
    params.set('page', String(page));
    const data = await polarFetchJson<PolarListResponse<PolarLicenseKey>>(
      config,
      `/v1/license-keys/?${params.toString()}`,
    );
    const match = (data.items ?? []).find(
      (item) => typeof item.key === 'string' && item.key.trim().toUpperCase() === normalized,
    );
    if (match) return match;
    const maxPage = data.pagination?.max_page ?? page;
    if (page >= maxPage) break;
  }

  return undefined;
}

function createCustomerPortalSession(
  config: AppConfig,
  customerId: string,
): Promise<PolarCustomerSession> {
  return polarFetchJson<PolarCustomerSession>(config, '/v1/customer-sessions', {
    method: 'POST',
    body: JSON.stringify({
      customer_id: customerId,
      return_url: DEFAULT_CUSTOMER_SESSION_RETURN_URL,
    }),
  });
}

async function polarFetchJson<T>(
  config: AppConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const baseUrl = normalizePolarApiBaseUrl(config.polarApiBaseUrl ?? DEFAULT_POLAR_API_BASE_URL);
  const fetchImpl = config.polarFetch ?? fetch;
  const configuredTimeout = config.polarRequestTimeoutMs ?? DEFAULT_POLAR_REQUEST_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout
      : DEFAULT_POLAR_REQUEST_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(`${baseUrl}${path}`, {
    ...init,
    signal,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${config.polarAccessToken}`,
      ...init.headers,
    },
  });
  if (response.status === 404) return null as T;
  if (!response.ok) {
    throw new Error(`Polar API ${path} failed with ${response.status}`);
  }
  return (await response.json()) as T;
}

function normalizePolarApiBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed;
}

function applyCheckoutLicenseCors(c: Context, config: AppConfig): void {
  const origin = c.req.header('Origin') ?? '';
  const allowed = config.checkoutLicenseAllowedOrigins ?? DEFAULT_CHECKOUT_LICENSE_ALLOWED_ORIGINS;
  const allowOrigin = allowed.includes(origin) ? origin : allowed[0];
  c.header('Access-Control-Allow-Origin', allowOrigin);
  c.header('Vary', 'Origin');
  c.header('Access-Control-Allow-Methods', 'GET, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type');
}

const CHROME_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-z]{32}$/;
const BILLING_ALLOWED_ORIGINS = new Set(['https://mailshade.org']);

function applyBillingCors(c: Context): void {
  const origin = c.req.header('Origin') ?? '';
  const isAllowed = BILLING_ALLOWED_ORIGINS.has(origin) || CHROME_EXTENSION_ORIGIN_RE.test(origin);
  if (isAllowed) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
  }
  c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  c.header('Access-Control-Allow-Headers', 'Content-Type');
}

function parseTs(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return undefined;
  return Math.floor(ms / 1000);
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

async function resolveProductId(opts: {
  counter: FounderCounter;
  founderProductId: string;
  inlineProductId: string;
  isDecrement: boolean;
  orderId: string;
}): Promise<string> {
  if (opts.inlineProductId) return opts.inlineProductId;
  if (!opts.isDecrement || !opts.orderId) return '';

  const state = await opts.counter.read();
  const originalPurchase = state.ledger.find(
    (entry) =>
      entry.orderId === opts.orderId &&
      entry.productId === opts.founderProductId &&
      entry.delta === 1,
  );
  return originalPurchase?.productId ?? '';
}
