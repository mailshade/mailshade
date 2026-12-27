import {
  activateLicense,
  createCheckout,
  getCustomer,
  getLicenseKey,
  getOrder,
  lemonSqueezySetup,
  listLicenseKeys,
  listSubscriptionInvoices,
  listSubscriptions,
  validateLicense,
} from '@lemonsqueezy/lemonsqueezy.js';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { FounderCounter } from './founderCounter.js';

export type LemonPlan = 'monthly' | 'annual' | 'lifetime' | 'founders';
export interface LemonBillingConfig {
  apiKey: string;
  storeId: string;
  testMode: boolean;
  webhookSecret: string;
  products: Record<LemonPlan, string>;
  variants: Record<LemonPlan, string>;
  /** Explicit rollout switch; configuring validation does not switch old checkouts. */
  checkoutEnabled?: boolean;
}

interface PendingCheckout {
  tokenHash: string;
  plan: LemonPlan;
  createdAt: number;
  orderId?: string;
}
interface CheckoutState {
  version: 1;
  checkouts: Record<string, PendingCheckout>;
}
export class LemonBillingError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 400 | 401 | 403 | 404 | 409 | 502 | 503 = 502,
  ) {
    super(code);
  }
}

const TTL = 48 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const plans: LemonPlan[] = ['monthly', 'annual', 'lifetime', 'founders'];

export async function withLemonDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LemonBillingError('lemon-upstream-timeout')), 15_000);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Official provider SDK over Mailshade's existing checkout/activation contract. */
export class LemonBilling {
  private readonly file: string;
  constructor(
    public readonly config: LemonBillingConfig,
    private readonly counter: FounderCounter,
    private readonly now: () => number = Date.now,
  ) {
    if (
      !config.apiKey ||
      !config.webhookSecret ||
      !/^\d+$/.test(config.storeId) ||
      !plans.every(
        (plan) => /^\d+$/.test(config.products[plan]) && /^\d+$/.test(config.variants[plan]),
      )
    ) {
      throw new Error('invalid-lemon-billing-config');
    }
    lemonSqueezySetup({ apiKey: config.apiKey });
    this.file = path.join(path.dirname(counter.getFilePath()), 'lemon-checkouts.json');
    if (!existsSync(this.file)) {
      writeFileSync(this.file, JSON.stringify({ version: 1, checkouts: {} }), { mode: 0o600 });
    }
  }

  private async state<T>(operation: (state: CheckoutState) => T): Promise<T> {
    return this.counter.withDataLock(async () => {
      const state = JSON.parse(await fs.readFile(this.file, 'utf8')) as CheckoutState;
      if (
        state.version !== 1 ||
        !state.checkouts ||
        typeof state.checkouts !== 'object' ||
        Array.isArray(state.checkouts) ||
        !Object.entries(state.checkouts).every(
          ([id, row]) =>
            /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) &&
            row &&
            /^[a-f0-9]{64}$/.test(row.tokenHash) &&
            plans.includes(row.plan) &&
            Number.isFinite(row.createdAt) &&
            row.createdAt > 0 &&
            (row.orderId === undefined || /^[0-9]+$/.test(row.orderId)),
        )
      ) {
        throw new LemonBillingError('checkout-state-unavailable', 503);
      }
      for (const [id, row] of Object.entries(state.checkouts)) {
        if (this.now() - row.createdAt > TTL) delete state.checkouts[id];
      }
      const result = operation(state);
      const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(state));
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await fs.rename(temporary, this.file);
      } finally {
        await fs.rm(temporary, { force: true });
      }
      return result;
    });
  }

  async hasCheckout(id: string): Promise<boolean> {
    return this.state((state) => Boolean(state.checkouts[id]));
  }

  async checkout(plan: LemonPlan, activationToken: string) {
    if (!this.config.checkoutEnabled)
      throw new LemonBillingError('lemon-checkout-not-enabled', 503);
    if (plan === 'founders' && (await this.counter.snapshot()).remaining === 0) {
      throw new LemonBillingError('founders-sold-out', 409);
    }
    const id = randomUUID();
    await this.state((state) => {
      if (Object.keys(state.checkouts).length >= 2000)
        throw new LemonBillingError('checkout-capacity', 503);
      state.checkouts[id] = { plan, tokenHash: sha256(activationToken), createdAt: this.now() };
    });
    const result = await createCheckout(this.config.storeId, this.config.variants[plan], {
      testMode: this.config.testMode,
      expiresAt: new Date(this.now() + TTL).toISOString(),
      productOptions: {
        enabledVariants: [Number(this.config.variants[plan])],
        redirectUrl: `https://mailshade.org/upgrade-success/?checkout_id=${id}`,
        receiptButtonText: 'Activate Mailshade Pro',
        receiptLinkUrl: `https://mailshade.org/upgrade-success/?checkout_id=${id}`,
      },
      checkoutData: { custom: { mailshade_checkout_id: id, activation_token: activationToken } },
    });
    if (
      result.error ||
      !result.data?.data.attributes.url ||
      String(result.data.data.attributes.store_id) !== this.config.storeId ||
      String(result.data.data.attributes.variant_id) !== this.config.variants[plan] ||
      result.data.data.attributes.test_mode !== this.config.testMode
    ) {
      throw new LemonBillingError('lemon-upstream-error');
    }
    return { ok: true, checkoutId: id, url: result.data.data.attributes.url };
  }

  private async order(id: string) {
    const result = await getOrder(id);
    if (result.error || !result.data) throw new LemonBillingError('lemon-upstream-error');
    const order = result.data.data.attributes;
    const item = order.first_order_item;
    const plan = plans.find(
      (p) =>
        String(item.product_id) === this.config.products[p] &&
        String(item.variant_id) === this.config.variants[p],
    );
    if (
      String(order.store_id) !== this.config.storeId ||
      order.test_mode !== this.config.testMode ||
      !plan
    ) {
      throw new LemonBillingError('license-product-mismatch', 403);
    }
    const refunded =
      order.status === 'refunded' || (order.refunded && order.refunded_amount >= order.total);
    return { order, plan, refunded };
  }

  async activate(id: string, token: string) {
    const pending = await this.state((state) => state.checkouts[id]);
    if (!pending) throw new LemonBillingError('checkout-not-found', 404);
    if (sha256(token) !== pending.tokenHash)
      throw new LemonBillingError('activation-token-mismatch', 403);
    if (!pending.orderId)
      return { ok: false, state: 'pending', reason: 'order-not-ready' } as const;
    const { order, plan, refunded } = await this.order(pending.orderId);
    if (plan !== pending.plan) throw new LemonBillingError('license-product-mismatch', 403);
    if (order.status !== 'paid' || refunded) throw new LemonBillingError('license-not-active', 403);
    const keys = await listLicenseKeys({
      filter: { storeId: this.config.storeId, orderId: pending.orderId },
      page: { size: 100 },
    });
    if (keys.error || !keys.data) throw new LemonBillingError('lemon-upstream-error');
    const key = keys.data.data.find(
      (row) =>
        String(row.attributes.order_id) === pending.orderId &&
        String(row.attributes.store_id) === this.config.storeId &&
        row.attributes.test_mode === this.config.testMode &&
        String(row.attributes.product_id) === this.config.products[plan] &&
        row.attributes.order_item_id === order.first_order_item.id,
    );
    if (!key) return { ok: false, state: 'pending', reason: 'license-not-ready' } as const;
    const license = await this.validate(key.attributes.key);
    if (license.status !== 'granted') throw new LemonBillingError('license-not-active', 403);
    return {
      ok: true,
      checkoutId: id,
      orderId: pending.orderId,
      key: key.attributes.key,
      displayKey: key.attributes.key_short,
      productId: license.product_id,
      productName: `Mailshade ${plan}`,
      expiresAt: license.expires_at,
    } as const;
  }

  async validate(key: string) {
    const checked = await validateLicense(key);
    if (checked.error || !checked.data?.license_key || !checked.data.meta) {
      if (
        [400, 404, 422].includes(checked.statusCode ?? 0) ||
        (checked.statusCode === 200 && checked.data?.error)
      )
        throw new LemonBillingError('license-not-found', 404);
      throw new LemonBillingError('lemon-upstream-error');
    }
    const native = checked.data.license_key;
    const meta = checked.data.meta;
    const { order, plan, refunded } = await this.order(String(meta.order_id));
    if (
      String(meta.store_id) !== this.config.storeId ||
      String(meta.product_id) !== this.config.products[plan] ||
      String(meta.variant_id) !== this.config.variants[plan] ||
      meta.order_item_id !== order.first_order_item.id ||
      meta.customer_email.toLowerCase() !== order.user_email.toLowerCase()
    ) {
      throw new LemonBillingError('license-product-mismatch', 403);
    }
    const fresh = await getLicenseKey(native.id);
    if (fresh.error || !fresh.data) throw new LemonBillingError('lemon-upstream-error');
    const current = fresh.data.data.attributes;
    if (
      current.key.toLowerCase() !== key.toLowerCase() ||
      String(current.order_id) !== String(meta.order_id) ||
      String(current.store_id) !== this.config.storeId ||
      current.test_mode !== this.config.testMode ||
      String(current.product_id) !== this.config.products[plan] ||
      current.order_item_id !== meta.order_item_id
    ) {
      throw new LemonBillingError('license-product-mismatch', 403);
    }
    let granted =
      order.status === 'paid' &&
      !refunded &&
      !current.disabled &&
      ['active', 'inactive'].includes(current.status);
    let expiresAt = current.expires_at;
    const lifetime = plan === 'lifetime' || plan === 'founders';
    if (!lifetime) {
      const subs = await listSubscriptions({
        filter: {
          storeId: this.config.storeId,
          orderId: meta.order_id,
          variantId: this.config.variants[plan],
        },
        page: { size: 100 },
      });
      if (subs.error || !subs.data) throw new LemonBillingError('lemon-upstream-error');
      const subscription = subs.data.data.find(
        (row) =>
          row.attributes.test_mode === this.config.testMode &&
          String(row.attributes.store_id) === this.config.storeId &&
          String(row.attributes.order_id) === String(meta.order_id) &&
          String(row.attributes.product_id) === this.config.products[plan] &&
          String(row.attributes.variant_id) === this.config.variants[plan],
      );
      if (!subscription) throw new LemonBillingError('license-not-ready', 409);
      const sub = subscription.attributes;
      if (sub.status === 'cancelled') expiresAt = sub.ends_at;
      else if (['active', 'paused', 'on_trial'].includes(sub.status)) {
        expiresAt = sub.status === 'on_trial' ? sub.trial_ends_at : sub.renews_at;
      } else granted = false;
      if (
        !expiresAt ||
        !Number.isFinite(Date.parse(expiresAt)) ||
        Date.parse(expiresAt) <= this.now()
      )
        granted = false;
      const invoices = await listSubscriptionInvoices({
        filter: { subscriptionId: subscription.id },
        page: { size: 100 },
      });
      if (invoices.error || !invoices.data) throw new LemonBillingError('lemon-upstream-error');
      const latest = invoices.data.data
        .filter(
          (row) =>
            row.attributes.test_mode === this.config.testMode &&
            String(row.attributes.subscription_id) === subscription.id,
        )
        .sort(
          (a, b) => Date.parse(b.attributes.created_at) - Date.parse(a.attributes.created_at),
        )[0];
      if (!latest) throw new LemonBillingError('license-not-ready', 409);
      if (
        latest.attributes.status !== 'paid' ||
        (latest.attributes.refunded && latest.attributes.refunded_amount >= latest.attributes.total)
      )
        granted = false;
    } else if (
      expiresAt &&
      (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= this.now())
    )
      granted = false;
    if (granted && current.status === 'inactive') {
      const active = await activateLicense(key, 'Mailshade');
      if (active.error || !active.data?.activated || active.data.license_key?.id !== native.id) {
        throw new LemonBillingError('license-activation-failed', 409);
      }
    }
    return {
      provider: 'lemonsqueezy' as const,
      status: granted ? 'granted' : 'revoked',
      customer_id: String(order.customer_id),
      product_id: this.config.products[plan],
      expires_at: lifetime ? expiresAt : (expiresAt ?? new Date(this.now()).toISOString()),
      meta: { lifetime, founder: plan === 'founders' },
    };
  }

  async portal(key: string) {
    const license = await this.validate(key);
    if (license.status !== 'granted') throw new LemonBillingError('license-not-active', 403);
    const result = await getCustomer(license.customer_id);
    if (
      result.error ||
      !result.data ||
      String(result.data.data.attributes.store_id) !== this.config.storeId ||
      result.data.data.attributes.test_mode !== this.config.testMode ||
      !result.data.data.attributes.urls.customer_portal
    ) {
      throw new LemonBillingError('lemon-upstream-error');
    }
    return {
      ok: true,
      portalUrl: result.data.data.attributes.urls.customer_portal,
      fallbackUrl: 'https://app.lemonsqueezy.com/my-orders',
    };
  }

  async webhook(raw: string, signature: string | undefined) {
    if (
      !signature ||
      !/^[a-f0-9]{64}$/i.test(signature) ||
      raw.length > 1_000_000 ||
      !timingSafeEqual(
        Buffer.from(signature, 'hex'),
        createHmac('sha256', this.config.webhookSecret).update(raw).digest(),
      )
    ) {
      throw new LemonBillingError('invalid-signature', 401);
    }
    const event = JSON.parse(raw) as {
      meta?: { event_name?: string; custom_data?: Record<string, unknown> };
      data?: {
        id?: string;
        type?: string;
        attributes?: { store_id?: number; test_mode?: boolean };
      };
    };
    if (!['order_created', 'order_refunded'].includes(event.meta?.event_name ?? ''))
      return { ok: true };
    if (
      event.data?.type !== 'orders' ||
      !event.data.id ||
      String(event.data.attributes?.store_id) !== this.config.storeId ||
      event.data.attributes?.test_mode !== this.config.testMode
    )
      throw new LemonBillingError('webhook-store-mismatch', 400);
    const { order, plan, refunded } = await this.order(event.data.id);
    const custom = event.meta?.custom_data;
    if (
      typeof custom?.mailshade_checkout_id === 'string' &&
      typeof custom.activation_token === 'string'
    ) {
      await this.state((state) => {
        const pending = state.checkouts[custom.mailshade_checkout_id as string];
        if (
          pending &&
          pending.plan === plan &&
          pending.tokenHash === sha256(custom.activation_token as string) &&
          (!pending.orderId || pending.orderId === event.data!.id)
        )
          pending.orderId = event.data!.id;
      });
    }
    if (plan === 'founders' && (order.status === 'paid' || refunded)) {
      const timestamp = Date.parse(order.updated_at);
      if (!Number.isFinite(timestamp)) throw new LemonBillingError('invalid-order-timestamp', 400);
      await this.counter.apply({
        orderId: `lemon:${event.data.id}`,
        productId: this.config.products.founders,
        ts: Math.floor(timestamp / 1000),
        delta: refunded ? -1 : 1,
        eventType: `lemon:${event.meta!.event_name}`,
      });
    }
    return { ok: true };
  }
}
