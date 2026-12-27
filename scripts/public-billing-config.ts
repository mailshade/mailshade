/** Validate public release coordinates; loading remains WXT/Vite's responsibility. */
export function assertProductionBillingConfig(env: Record<string, string | undefined>): void {
  if (
    env.VITE_BILLING_PROVIDER !== undefined &&
    !['polar', 'lemonsqueezy'].includes(env.VITE_BILLING_PROVIDER)
  ) {
    throw new Error('Production billing requires a supported VITE_BILLING_PROVIDER.');
  }
  if (
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      env.VITE_POLAR_ORG_ID ?? '',
    )
  ) {
    throw new Error(
      'Production billing requires a valid VITE_POLAR_ORG_ID. Refusing to build an extension that cannot activate Pro.',
    );
  }
  if ((env.VITE_POLAR_API_BASE ?? '').replace(/\/+$/, '') !== 'https://api.polar.sh/v1') {
    throw new Error(
      'Production billing must use https://api.polar.sh/v1. Use --mode sandbox for sandbox builds.',
    );
  }
  if ((env.VITE_BILLING_API_BASE ?? '').replace(/\/+$/, '') !== 'https://auth.mailshade.org') {
    throw new Error(
      'Production billing must use https://auth.mailshade.org. Use an explicit non-production mode for local tests.',
    );
  }
}
