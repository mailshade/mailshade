import { useEffect, useState } from 'react';
import type { LicenseState } from '../core/types';

const MAX_TIMEOUT_MS = 2_147_000_000;

/**
 * Re-render at entitlement time boundaries without polling or network I/O.
 * A bounded timeout also copes with subscription expiries beyond the
 * platform's maximum setTimeout delay. Returning to a visible tab forces a
 * fresh Date.now()-based render in case timers were throttled while hidden.
 */
export function useEntitlementClock(license: LicenseState | null): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const now = Date.now();
    const boundaries = [
      license && !license.licenseRevoked ? license.trialEndsAt + 1 : undefined,
      license?.licenseKey &&
      !license.licenseRevoked &&
      !license.licenseIsLifetime &&
      typeof license.licenseExpiresAt === 'number'
        ? license.licenseExpiresAt
        : undefined,
    ].filter(
      (boundary): boundary is number =>
        typeof boundary === 'number' && Number.isFinite(boundary) && boundary > now,
    );
    const nextBoundary = boundaries.length > 0 ? Math.min(...boundaries) : undefined;
    const timeout =
      nextBoundary === undefined
        ? undefined
        : setTimeout(
            () => setRevision((current) => current + 1),
            Math.min(MAX_TIMEOUT_MS, Math.max(0, nextBoundary - now)),
          );
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        setRevision((current) => current + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (timeout !== undefined) clearTimeout(timeout);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [license, revision]);

  return revision;
}
