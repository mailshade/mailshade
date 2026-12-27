/**
 * Single pricing card on the Upgrade section.
 *
 * Renders one of four products (Founders Lifetime $19 / Lifetime $59 /
 * Annual $29 / Monthly $3.99). New builds pass `onCheckout` so the
 * background worker can create a token-bound checkout through auth.
 * `checkoutUrl` / `productId` are kept as direct-link fallbacks for older
 * builds and tests; when all checkout targets are undefined the card shows
 * a 'Coming soon' state.
 *
 * Direct checkout links use target=_blank rel=noopener so Polar opens in a
 * new tab without giving it window.opener access.
 */

import type { ReactNode } from 'react';

export interface PricingCardProps {
  id: string;
  title: string;
  /** Price string, already formatted (e.g. "$19", "$3.99/mo"). */
  priceLabel: string;
  /** Short bulleted feature list — keep to ≤4 entries to fit the card. */
  features: ReadonlyArray<string>;
  /** Polar product id; when undefined → 'Coming soon' state. */
  productId?: string;
  /** Direct Polar Checkout Link URL; preferred over productId when set. */
  checkoutUrl?: string;
  /** Billing-proxy checkout action. Preferred for new builds. */
  onCheckout?: () => void;
  busy?: boolean;
  ctaLabel: string;
  comingSoonLabel: string;
  badge?: string;
  /** When true, highlights the card (Founders is the lead offer). */
  featured?: boolean;
  children?: ReactNode;
  checkoutActions?: ReactNode;
}

const POLAR_CHECKOUT_BASE = 'https://polar.sh/checkout/';
const POLAR_CHECKOUT_LINK_PREFIX = 'https://buy.polar.sh/';

export function polarCheckoutUrl(checkoutLinkOrProductId: string): string {
  const value = checkoutLinkOrProductId.trim();
  if (value.startsWith(POLAR_CHECKOUT_LINK_PREFIX)) {
    return value;
  }
  return `${POLAR_CHECKOUT_BASE}${encodeURIComponent(value)}`;
}

export function UpgradePricingCard({
  id,
  title,
  priceLabel,
  features,
  productId,
  checkoutUrl,
  onCheckout,
  busy,
  ctaLabel,
  comingSoonLabel,
  badge,
  featured,
  children,
  checkoutActions,
}: PricingCardProps) {
  const checkoutTarget = checkoutUrl || productId;
  const hasProduct =
    typeof onCheckout === 'function' ||
    (typeof checkoutTarget === 'string' && checkoutTarget.trim().length > 0);
  return (
    <article
      data-testid={`pricing-card-${id}`}
      data-featured={featured ? 'true' : 'false'}
      data-coming-soon={hasProduct ? 'false' : 'true'}
      className={
        'flex flex-col rounded-lg border p-4 transition-colors ' +
        (featured ? 'border-accent bg-accent/5' : 'border-border-subtle bg-bg-elevated')
      }
    >
      {badge ? (
        <span
          data-testid={`pricing-badge-${id}`}
          className="mb-2 inline-block self-start rounded bg-accent px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-on-accent)]"
        >
          {badge}
        </span>
      ) : null}
      <h3 className="text-base font-semibold text-text-primary">{title}</h3>
      <p className="mt-1 text-xl font-bold text-text-primary" data-testid={`pricing-price-${id}`}>
        {priceLabel}
      </p>
      <ul className="mt-3 space-y-1 text-xs text-text-secondary">
        {features.map((f) => (
          <li key={f} className="flex items-start gap-1.5">
            <span aria-hidden="true">✓</span>
            <span>{f}</span>
          </li>
        ))}
      </ul>
      {children ? <div className="mt-3">{children}</div> : null}
      <div className="mt-auto pt-4">
        {checkoutActions ??
          (typeof onCheckout === 'function' ? (
            <button
              type="button"
              id={`mailshade-upgrade-checkout-${id}`}
              data-testid={`pricing-cta-${id}`}
              disabled={busy}
              onClick={onCheckout}
              className={
                'inline-flex w-full items-center justify-center rounded px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ' +
                (featured
                  ? 'bg-accent text-[var(--text-on-accent)] hover:bg-accent-hover'
                  : 'border border-accent text-accent hover:bg-accent/10')
              }
            >
              {ctaLabel}
            </button>
          ) : hasProduct ? (
            <a
              href={polarCheckoutUrl(checkoutTarget!)}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`pricing-cta-${id}`}
              className={
                'inline-flex w-full items-center justify-center rounded px-3 py-2 text-sm font-semibold transition-colors ' +
                (featured
                  ? 'bg-accent text-[var(--text-on-accent)] hover:bg-accent-hover'
                  : 'border border-accent text-accent hover:bg-accent/10')
              }
            >
              {ctaLabel}
            </a>
          ) : (
            <span
              data-testid={`pricing-coming-soon-${id}`}
              className="inline-flex w-full items-center justify-center rounded border border-dashed border-border-strong px-3 py-2 text-sm text-text-secondary"
            >
              {comingSoonLabel}
            </span>
          ))}
      </div>
    </article>
  );
}
