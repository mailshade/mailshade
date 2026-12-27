import { describe, expect, it } from 'vitest';

import { acceptsCheckoutLicenseValidation, checkoutLicensePatch } from '../checkoutLicensePatch';

const NOW = 1_700_000_000_000;

describe('acceptsCheckoutLicenseValidation', () => {
  it('accepts an active paid entitlement for the exact checkout key', () => {
    expect(
      acceptsCheckoutLicenseValidation(
        'KEY-PAID',
        {
          installedAt: 1,
          trialEndsAt: 2,
          licenseKey: 'KEY-PAID',
          licenseIsLifetime: true,
          licenseRevoked: false,
        },
        NOW,
      ),
    ).toBe(true);
  });

  it('does not treat an active trial as successful checkout validation', () => {
    expect(
      acceptsCheckoutLicenseValidation(
        'KEY-UNPROVEN',
        {
          installedAt: NOW,
          trialEndsAt: NOW + 14 * 86_400_000,
          trialMinDaysSeen: 14,
          licenseKey: 'KEY-UNPROVEN',
          licenseRevoked: false,
        },
        NOW,
      ),
    ).toBe(false);
  });

  it('rejects revoked and mismatched paid entitlements', () => {
    expect(
      acceptsCheckoutLicenseValidation(
        'KEY-EXPECTED',
        {
          installedAt: 1,
          trialEndsAt: 2,
          licenseKey: 'KEY-EXPECTED',
          licenseIsLifetime: true,
          licenseRevoked: true,
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      acceptsCheckoutLicenseValidation(
        'KEY-EXPECTED',
        {
          installedAt: 1,
          trialEndsAt: 2,
          licenseKey: 'KEY-OTHER',
          licenseExpiresAt: NOW + 86_400_000,
          licenseRevoked: false,
        },
        NOW,
      ),
    ).toBe(false);
  });
});

describe('checkoutLicensePatch', () => {
  it('preserves Founders entitlement when Polar validation omits product metadata', () => {
    const patch = checkoutLicensePatch(
      {
        activationToken: 'token',
        checkoutId: 'checkout_1',
        plan: 'founders',
        createdAt: 1,
      },
      {
        ok: true,
        key: 'KEY-1',
        productId: 'prod_founders',
        productName: 'Mailshade Founders Lifetime',
        expiresAt: null,
      },
      {
        installedAt: 1,
        trialEndsAt: 2,
        licenseKey: 'KEY-1',
        licenseIsLifetime: true,
        licenseIsFounder: false,
        licenseRevoked: false,
      },
    );

    expect(patch).toEqual({
      licenseProductId: 'prod_founders',
      licenseExpiresAt: null,
      licenseIsFounder: true,
      licenseIsLifetime: true,
    });
  });

  it('marks lifetime purchases without granting Founder status', () => {
    const patch = checkoutLicensePatch(
      {
        activationToken: 'token',
        checkoutId: 'checkout_2',
        plan: 'lifetime',
        createdAt: 1,
      },
      {
        ok: true,
        key: 'KEY-2',
        productId: 'prod_lifetime',
        productName: 'Mailshade Lifetime',
        expiresAt: null,
      },
      {
        installedAt: 1,
        trialEndsAt: 2,
        licenseKey: 'KEY-2',
        licenseIsLifetime: false,
        licenseIsFounder: false,
        licenseRevoked: false,
      },
    );

    expect(patch).toEqual({
      licenseProductId: 'prod_lifetime',
      licenseExpiresAt: null,
      licenseIsLifetime: true,
    });
  });

  it('does not change subscription tier flags from checkout plan alone', () => {
    const patch = checkoutLicensePatch(
      {
        activationToken: 'token',
        checkoutId: 'checkout_3',
        plan: 'annual',
        createdAt: 1,
      },
      {
        ok: true,
        key: 'KEY-3',
        productId: 'prod_annual',
        productName: 'Mailshade Annual',
        expiresAt: '2027-05-27T00:00:00.000Z',
      },
      {
        installedAt: 1,
        trialEndsAt: 2,
        licenseKey: 'KEY-3',
        licenseIsLifetime: false,
        licenseIsFounder: false,
        licenseRevoked: false,
      },
    );

    expect(patch).toEqual({
      licenseProductId: 'prod_annual',
      licenseExpiresAt: Date.parse('2027-05-27T00:00:00.000Z'),
    });
  });
});
