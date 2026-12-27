// @vitest-environment node
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { assertProductionBillingConfig } from '../public-billing-config';

const production = parseEnv(
  readFileSync(new URL('../../.env.production', import.meta.url), 'utf8'),
);

describe('public production billing configuration', () => {
  it('ships only public coordinates and the selected billing provider', () => {
    expect(Object.keys(production).sort()).toEqual([
      'VITE_BILLING_API_BASE',
      'VITE_BILLING_PROVIDER',
      'VITE_POLAR_API_BASE',
      'VITE_POLAR_ORG_ID',
    ]);
    expect(production.VITE_POLAR_ORG_ID).toBe('b824d739-287b-4020-817d-00aeb7645302');
    expect(production.VITE_BILLING_PROVIDER).toBe('lemonsqueezy');
    expect(() => assertProductionBillingConfig(production)).not.toThrow();
  });

  it('rejects a mistyped provider instead of silently releasing Polar checkout', () => {
    expect(() =>
      assertProductionBillingConfig({ ...production, VITE_BILLING_PROVIDER: 'lemon-squeezy' }),
    ).toThrow('VITE_BILLING_PROVIDER');
  });

  it.each([undefined, '', ' ', 'org_mailshade_e2e', 'not-an-organization-id'])(
    'rejects a missing or malformed organization (%s)',
    (organization) => {
      expect(() =>
        assertProductionBillingConfig({ ...production, VITE_POLAR_ORG_ID: organization }),
      ).toThrow('VITE_POLAR_ORG_ID');
    },
  );

  it.each([
    'https://sandbox-api.polar.sh/v1',
    'http://api.polar.sh/v1',
    'https://other.invalid/v1',
    '',
  ])('rejects a non-production Polar origin (%s)', (apiBase) => {
    expect(() =>
      assertProductionBillingConfig({ ...production, VITE_POLAR_API_BASE: apiBase }),
    ).toThrow('Production billing must use');
  });

  it.each(['http://localhost:3001', 'https://other.invalid', ''])(
    'rejects a non-production auth origin (%s)',
    (apiBase) => {
      expect(() =>
        assertProductionBillingConfig({ ...production, VITE_BILLING_API_BASE: apiBase }),
      ).toThrow('Production billing must use');
    },
  );
});
