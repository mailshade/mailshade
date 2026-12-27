/**
 * UpgradePricingCard — React render.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { UpgradePricingCard, polarCheckoutUrl } from '../UpgradePricingCard';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

describe('UpgradePricingCard', () => {
  it('renders title, price, features, and Polar checkout CTA when productId is provided', () => {
    render(
      <UpgradePricingCard
        id="founders"
        title="Founders Lifetime"
        priceLabel="$19"
        features={['One', 'Two']}
        productId="prod_abc"
        ctaLabel="Get it"
        comingSoonLabel="Coming soon"
        featured
      />,
    );
    const card = container.querySelector('[data-testid="pricing-card-founders"]')!;
    expect(card.textContent).toContain('Founders Lifetime');
    expect(container.querySelector('[data-testid="pricing-price-founders"]')!.textContent).toBe(
      '$19',
    );
    const cta = container.querySelector(
      '[data-testid="pricing-cta-founders"]',
    ) as HTMLAnchorElement;
    expect(cta).not.toBeNull();
    expect(cta.href).toBe('https://polar.sh/checkout/prod_abc');
    expect(cta.target).toBe('_blank');
    expect(cta.rel).toContain('noopener');
    expect(card.getAttribute('data-coming-soon')).toBe('false');
    expect(card.getAttribute('data-featured')).toBe('true');
  });

  it('renders Coming soon when productId is undefined', () => {
    render(
      <UpgradePricingCard
        id="monthly"
        title="Monthly"
        priceLabel="$3.99"
        features={['One']}
        ctaLabel="Get it"
        comingSoonLabel="Coming soon"
      />,
    );
    const card = container.querySelector('[data-testid="pricing-card-monthly"]')!;
    expect(card.getAttribute('data-coming-soon')).toBe('true');
    expect(container.querySelector('[data-testid="pricing-cta-monthly"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="pricing-coming-soon-monthly"]')!.textContent,
    ).toBe('Coming soon');
  });

  it('renders a billing-proxy button when onCheckout is provided', () => {
    const onCheckout = vi.fn();
    render(
      <UpgradePricingCard
        id="annual"
        title="Annual"
        priceLabel="$29"
        features={[]}
        onCheckout={onCheckout}
        ctaLabel="Get started"
        comingSoonLabel="Soon"
      />,
    );
    const cta = container.querySelector('[data-testid="pricing-cta-annual"]') as HTMLButtonElement;
    expect(cta.tagName).toBe('BUTTON');
    expect(cta.textContent).toBe('Get started');
    act(() => cta.click());
    expect(onCheckout).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="pricing-card-annual"]')!
        .getAttribute('data-coming-soon'),
    ).toBe('false');
  });

  it('renders the badge slot when provided', () => {
    render(
      <UpgradePricingCard
        id="founders"
        title="Founders"
        priceLabel="$19"
        features={[]}
        productId="x"
        ctaLabel="Buy"
        comingSoonLabel="Soon"
        badge="First 500 only"
      />,
    );
    const badge = container.querySelector('[data-testid="pricing-badge-founders"]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe('First 500 only');
  });

  it('uses a direct Polar Checkout Link URL when provided', () => {
    render(
      <UpgradePricingCard
        id="annual"
        title="Annual"
        priceLabel="$29"
        features={[]}
        productId="prod_annual"
        checkoutUrl="https://buy.polar.sh/polar_cl_annual"
        ctaLabel="Buy"
        comingSoonLabel="Soon"
      />,
    );
    const cta = container.querySelector('[data-testid="pricing-cta-annual"]') as HTMLAnchorElement;
    expect(cta.href).toBe('https://buy.polar.sh/polar_cl_annual');
  });

  it('treats an empty string productId as missing (Coming soon)', () => {
    render(
      <UpgradePricingCard
        id="empty"
        title="Empty"
        priceLabel="$0"
        features={[]}
        productId=""
        ctaLabel="Buy"
        comingSoonLabel="Soon"
      />,
    );
    expect(
      container
        .querySelector('[data-testid="pricing-card-empty"]')!
        .getAttribute('data-coming-soon'),
    ).toBe('true');
  });
});

describe('polarCheckoutUrl', () => {
  it('builds https://polar.sh/checkout/<id> for product-id fallback values', () => {
    expect(polarCheckoutUrl('prod_xyz')).toBe('https://polar.sh/checkout/prod_xyz');
  });

  it('returns direct Polar Checkout Link URLs unchanged', () => {
    expect(polarCheckoutUrl('https://buy.polar.sh/polar_cl_founders')).toBe(
      'https://buy.polar.sh/polar_cl_founders',
    );
  });
});
