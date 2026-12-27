import type { LicenseState } from './types';

export const HISTORY_RETENTION_GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_RETENTION_GRACE_MS = HISTORY_RETENTION_GRACE_DAYS * DAY_MS;

/**
 * Physical retention is deliberately separate from feature entitlement.
 * Expired users remain on the Free seven-day report immediately, while local
 * rows get a short recovery/export window before scheduled maintenance can
 * permanently remove history outside that visible range.
 */
export function historyRetentionGraceEndsAtFrom(entitlementEndedAt: number): number {
  return entitlementEndedAt + HISTORY_RETENTION_GRACE_MS;
}

export function historyRetentionGraceEndsAt(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (!license) return undefined;

  const explicit = finiteTimestamp(license.historyRetentionGraceEndsAt);
  if (license.licenseRevoked) {
    if (explicit !== undefined) return explicit;
    const revokedAt = finiteTimestamp(license.licenseLastValidatedAt);
    if (revokedAt !== undefined) return historyRetentionGraceEndsAtFrom(revokedAt);
  }

  const entitlementEnds: number[] = [];
  const trialEndsAt = finiteTimestamp(license.trialEndsAt);
  if (trialEndsAt !== undefined) entitlementEnds.push(trialEndsAt);

  if (license.licenseKey && !license.licenseIsLifetime) {
    const paidEndsAt = finiteTimestamp(license.licenseExpiresAt);
    if (paidEndsAt !== undefined) entitlementEnds.push(paidEndsAt);
  } else if (!license.licenseKey && explicit !== undefined) {
    // Explicit deactivation removes the paid fields, so retain its fixed
    // transition timestamp alongside any later trial boundary.
    entitlementEnds.push(explicit - HISTORY_RETENTION_GRACE_MS);
  }

  const latestEntitlementEnd = entitlementEnds.length
    ? Math.max(...entitlementEnds.filter((value) => value <= now))
    : Number.NEGATIVE_INFINITY;
  if (!Number.isFinite(latestEntitlementEnd)) return undefined;
  return historyRetentionGraceEndsAtFrom(latestEntitlementEnd);
}

export function isHistoryRetentionGraceActive(
  license: LicenseState | null | undefined,
  now: number = Date.now(),
): boolean {
  const graceEndsAt = historyRetentionGraceEndsAt(license, now);
  return graceEndsAt !== undefined && now <= graceEndsAt;
}

function finiteTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
